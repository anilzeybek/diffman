import { extractHunkPreview, parseUnifiedDiff } from './diffParser';
import type {
  ChangedFile,
  CommitTarget,
  CompareTarget,
  DiffSession,
  DiffTarget,
  FileContents,
  PullTarget,
} from './types';
import { encodeRepoPath } from './urlParser';

export interface PrHtmlMetadata {
  title?: string;
  baseSha?: string;
  headSha?: string;
  baseLabel?: string;
  headLabel?: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

/**
 * Extract PR title and base/head commit SHAs from GitHub PR HTML (/files or /changes).
 */
export function extractPrMetadataFromHtml(html: string): PrHtmlMetadata {
  const meta: PrHtmlMetadata = {};

  // Title from <title> tag
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) {
    const rawTitle = decodeHtmlEntities(titleMatch[1].trim());
    // Typical formats:
    // "Fix foo by alice · Pull Request #42 · owner/repo"
    // "Pull Request #42 · owner/repo"
    meta.title = rawTitle
      .replace(/\s+by\s+[^·]+·\s+Pull Request\s+#\d+.*$/i, '')
      .replace(/\s*·\s*Pull Request\s+#\d+.*$/i, '')
      .replace(/\s*·\s*GitHub$/i, '')
      .trim();
  }

  // 1) Explicit start_commit_oid / base_commit_oid & end_commit_oid (GitHub classic & React PR pages)
  const startMatch =
    html.match(/\bstart_commit_oid=([0-9a-f]{40})\b/i) ??
    html.match(/\bbase_commit_oid=([0-9a-f]{40})\b/i) ??
    html.match(/"(?:start_commit_oid|base_commit_oid|baseCommitOid|baseOid|base_oid)"\s*:\s*"([0-9a-f]{40})"/i);
  const endMatch =
    html.match(/\bend_commit_oid=([0-9a-f]{40})\b/i) ??
    html.match(/\bhead_commit_oid=([0-9a-f]{40})\b/i) ??
    html.match(/"(?:end_commit_oid|head_commit_oid|headCommitOid|headOid|head_oid)"\s*:\s*"([0-9a-f]{40})"/i);

  if (startMatch) meta.baseSha = startMatch[1];
  if (endMatch) meta.headSha = endMatch[1];

  // 2) Fallback: explicit 40-char commit range `<base>..<head>` in PR diff links
  if (!meta.baseSha || !meta.headSha) {
    const rangeMatch = html.match(/\b([0-9a-f]{40})\.\.([0-9a-f]{40})\b/i);
    if (rangeMatch) {
      meta.baseSha ??= rangeMatch[1];
      meta.headSha ??= rangeMatch[2];
    }
  }

  // Optional branch labels
  const baseRefMatch = html.match(/class="[^"]*base-ref[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/i);
  const headRefMatch = html.match(/class="[^"]*head-ref[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/i);
  if (baseRefMatch) meta.baseLabel = decodeHtmlEntities(baseRefMatch[1].trim());
  if (headRefMatch) meta.headLabel = decodeHtmlEntities(headRefMatch[1].trim());

  return meta;
}

/**
 * Extract commit parent SHA and title from GitHub commit JSON or HTML.
 */
export function extractCommitMetadata(
  json: unknown,
  fallbackSha: string
): { title: string; baseSha: string; headSha: string } {
  const fallback = {
    title: `Commit ${fallbackSha.slice(0, 7)}`,
    baseSha: '',
    headSha: fallbackSha,
  };

  if (!json || typeof json !== 'object') {
    return fallback;
  }

  const root = json as Record<string, unknown>;
  const meta = root.meta as Record<string, unknown> | undefined;
  const payload = root.payload as Record<string, unknown> | undefined;
  const commitRoute = payload?.commitRoute as Record<string, unknown> | undefined;
  const commit = commitRoute?.commit as Record<string, unknown> | undefined;

  const headSha = typeof commit?.oid === 'string' ? commit.oid : fallbackSha;
  let baseSha = '';
  if (Array.isArray(commit?.parents) && commit.parents.length > 0) {
    const first = commit.parents[0];
    if (typeof first === 'string') {
      baseSha = first;
    } else if (first && typeof first === 'object' && typeof (first as Record<string, unknown>).oid === 'string') {
      baseSha = (first as Record<string, unknown>).oid as string;
    }
  }

  let title = fallback.title;
  if (typeof commit?.shortMessage === 'string' && commit.shortMessage.trim()) {
    title = commit.shortMessage.trim();
  } else if (typeof meta?.title === 'string' && meta.title.trim()) {
    title = meta.title.replace(/\s*·\s*[^·]+@[0-9a-f]+$/i, '').trim();
  }

  return { title, baseSha, headSha };
}

async function fetchTextWithSession(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    credentials: 'include',
    redirect: 'follow',
    headers,
  });
}

function isLoginRedirect(res: Response): boolean {
  try {
    const finalUrl = new URL(res.url);
    return finalUrl.pathname === '/login' || finalUrl.pathname.startsWith('/sessions/');
  } catch {
    return false;
  }
}

export class GitHubDiffClient {
  private readonly fileCache = new Map<string, Promise<FileContents>>();

  async loadSession(target: DiffTarget): Promise<DiffSession> {
    if (target.kind === 'pull') {
      if (target.commitSha) {
        return this.loadCommit({
          kind: 'commit',
          owner: target.owner,
          repo: target.repo,
          sha: target.commitSha,
          sourceUrl: target.sourceUrl,
        });
      }
      return this.loadPullRequest(target);
    }

    if (target.kind === 'commit') {
      return this.loadCommit(target);
    }

    return this.loadCompare(target);
  }

  private async loadPullRequest(target: PullTarget): Promise<DiffSession> {
    const base = `https://github.com/${target.owner}/${target.repo}/pull/${target.number}`;

    const [filesHtmlRes, diffRes] = await Promise.all([
      fetchTextWithSession(`${base}/files`),
      fetchTextWithSession(`${base}.diff`),
    ]);

    if (isLoginRedirect(filesHtmlRes) || isLoginRedirect(diffRes)) {
      throw new Error(
        'GitHub redirected to sign-in. Make sure you are logged into github.com in this browser (and have authorized SAML SSO if this is an org repo).'
      );
    }

    if (!diffRes.ok) {
      throw new Error(`Failed to fetch PR diff (HTTP ${diffRes.status}).`);
    }

    const [filesHtml, diffText] = await Promise.all([
      filesHtmlRes.ok ? filesHtmlRes.text() : Promise.resolve(''),
      diffRes.text(),
    ]);

    const meta = extractPrMetadataFromHtml(filesHtml);
    const files = parseUnifiedDiff(diffText);

    if (!meta.baseSha || !meta.headSha) {
      // Secondary fallback: check /changes page if /files didn't yield commit SHAs
      const changesRes = await fetchTextWithSession(`${base}/changes`);
      if (changesRes.ok) {
        const changesMeta = extractPrMetadataFromHtml(await changesRes.text());
        meta.baseSha ??= changesMeta.baseSha;
        meta.headSha ??= changesMeta.headSha;
        meta.title ??= changesMeta.title;
      }
    }

    return {
      target,
      title: meta.title || `Pull Request #${target.number}`,
      subtitle: `${target.owner}/${target.repo} #${target.number}`,
      baseSha: meta.baseSha ?? '',
      headSha: meta.headSha ?? '',
      baseLabel: meta.baseLabel,
      headLabel: meta.headLabel,
      files,
    };
  }

  private async loadCommit(target: CommitTarget): Promise<DiffSession> {
    const base = `https://github.com/${target.owner}/${target.repo}/commit/${target.sha}`;

    const [metaRes, diffRes] = await Promise.all([
      fetchTextWithSession(base, { Accept: 'application/json' }),
      fetchTextWithSession(`${base}.diff`),
    ]);

    if (isLoginRedirect(metaRes) || isLoginRedirect(diffRes)) {
      throw new Error(
        'GitHub redirected to sign-in. Make sure you are logged into github.com in this browser.'
      );
    }

    if (!diffRes.ok) {
      throw new Error(`Failed to fetch commit diff (HTTP ${diffRes.status}).`);
    }

    const diffText = await diffRes.text();
    let jsonData: unknown = null;
    if (metaRes.ok) {
      try {
        jsonData = await metaRes.json();
      } catch {
        jsonData = null;
      }
    }

    const meta = extractCommitMetadata(jsonData, target.sha);
    const files = parseUnifiedDiff(diffText);

    return {
      target,
      title: meta.title,
      subtitle: `${target.owner}/${target.repo} @ ${meta.headSha.slice(0, 7)}`,
      baseSha: meta.baseSha,
      headSha: meta.headSha,
      files,
    };
  }

  private async loadCompare(target: CompareTarget): Promise<DiffSession> {
    const spec = `${encodeURIComponent(target.baseRef)}${target.dots}${encodeURIComponent(target.headRef)}`;
    const base = `https://github.com/${target.owner}/${target.repo}/compare/${spec}`;

    const [htmlRes, diffRes] = await Promise.all([
      fetchTextWithSession(base),
      fetchTextWithSession(`${base}.diff`),
    ]);

    if (isLoginRedirect(htmlRes) || isLoginRedirect(diffRes)) {
      throw new Error(
        'GitHub redirected to sign-in. Make sure you are logged into github.com in this browser.'
      );
    }

    if (!diffRes.ok) {
      throw new Error(`Failed to fetch comparison diff (HTTP ${diffRes.status}).`);
    }

    const [html, diffText] = await Promise.all([
      htmlRes.ok ? htmlRes.text() : Promise.resolve(''),
      diffRes.text(),
    ]);

    const meta = extractPrMetadataFromHtml(html);
    const files = parseUnifiedDiff(diffText);

    return {
      target,
      title: `Compare ${target.baseRef}${target.dots}${target.headRef}`,
      subtitle: `${target.owner}/${target.repo}`,
      baseSha: meta.baseSha || target.baseRef,
      headSha: meta.headSha || target.headRef,
      baseLabel: target.baseRef,
      headLabel: target.headRef,
      files,
    };
  }

  /**
   * Fetch full base and head contents for a single file (cached in memory).
   */
  loadFileContents(session: DiffSession, file: ChangedFile): Promise<FileContents> {
    const cacheKey = `${session.baseSha}:${session.headSha}:${file.oldPath}->${file.newPath}`;
    const existing = this.fileCache.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = this.fetchFilePair(session, file);
    this.fileCache.set(cacheKey, promise);
    return promise;
  }

  private async fetchFilePair(session: DiffSession, file: ChangedFile): Promise<FileContents> {
    if (file.isBinary) {
      return {
        original: '',
        modified: '',
        error: 'Binary file — cannot display text diff.',
      };
    }

    const { owner, repo } = session.target;

    // If commit SHAs couldn't be determined, fall back cleanly to patch preview
    if (!session.headSha && file.status !== 'deleted') {
      const preview = extractHunkPreview(file.patch);
      return {
        ...preview,
        fallbackPatchOnly: true,
        error: 'Could not determine commit SHA — showing patch hunks only.',
      };
    }

    try {
      const [original, modified] = await Promise.all([
        file.status === 'added' || !session.baseSha || !file.oldPath
          ? Promise.resolve('')
          : this.fetchRawBlob(owner, repo, session.baseSha, file.oldPath),
        file.status === 'deleted' || !session.headSha || !file.newPath
          ? Promise.resolve('')
          : this.fetchRawBlob(owner, repo, session.headSha, file.newPath),
      ]);

      return { original, modified };
    } catch (err) {
      const preview = extractHunkPreview(file.patch);
      return {
        ...preview,
        fallbackPatchOnly: true,
        error:
          err instanceof Error
            ? `Full file fetch failed (${err.message}) — showing patch hunks instead.`
            : 'Full file fetch failed — showing patch hunks instead.',
      };
    }
  }

  private async fetchRawBlob(
    owner: string,
    repo: string,
    ref: string,
    filePath: string
  ): Promise<string> {
    const encodedPath = encodeRepoPath(filePath);
    const rawUrl = `https://github.com/${owner}/${repo}/raw/${encodeURIComponent(ref)}/${encodedPath}`;

    const rawRes = await fetchTextWithSession(rawUrl);
    if (rawRes.ok && !isLoginRedirect(rawRes)) {
      const contentType = rawRes.headers.get('content-type') ?? '';
      // Guard against unexpected HTML error/login pages masquerading as 200
      if (!contentType.includes('text/html') || filePath.endsWith('.html') || filePath.endsWith('.htm')) {
        return rawRes.text();
      }
    }

    // Fallback: GitHub's same-origin blob JSON endpoint (`payload.blob.rawLines`)
    const blobUrl = `https://github.com/${owner}/${repo}/blob/${encodeURIComponent(ref)}/${encodedPath}`;
    const blobRes = await fetchTextWithSession(blobUrl, { Accept: 'application/json' });
    if (blobRes.ok && !isLoginRedirect(blobRes)) {
      const data = (await blobRes.json()) as {
        payload?: { blob?: { rawLines?: string[] } };
      };
      const rawLines = data?.payload?.blob?.rawLines;
      if (Array.isArray(rawLines)) {
        return rawLines.join('\n');
      }
    }

    if (rawRes.status === 404) {
      return '';
    }

    throw new Error(`HTTP ${rawRes.status} for ${filePath}`);
  }
}
