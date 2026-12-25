import { extractHunkPreview, parseUnifiedDiff, reverseApplyPatch } from './diffParser';
import type {
  ChangedFile,
  CommitTarget,
  CompareTarget,
  DiffSession,
  DiffTarget,
  FileContents,
  PullTarget,
  RepoRef,
} from './types';
import { encodeRepoPath } from './urlParser';

export interface PrHtmlMetadata {
  title?: string;
  baseSha?: string;
  headSha?: string;
  baseLabel?: string;
  headLabel?: string;
}

const HTML_ENTITY_RE = /&(?:amp|lt|gt|quot|#39|#x27);/g;
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
};

const TITLE_RE = /<title[^>]*>([^<]+)<\/title>/i;
const START_OID_PARAM_RE = /\bstart_commit_oid=([0-9a-f]{40})\b/i;
const BASE_OID_PARAM_RE = /\bbase_commit_oid=([0-9a-f]{40})\b/i;
const BASE_OID_JSON_RE = /"(?:start_commit_oid|base_commit_oid|baseCommitOid|baseOid|base_oid)"\s*:\s*"([0-9a-f]{40})"/i;
const END_OID_PARAM_RE = /\bend_commit_oid=([0-9a-f]{40})\b/i;
const HEAD_OID_PARAM_RE = /\bhead_commit_oid=([0-9a-f]{40})\b/i;
const HEAD_OID_JSON_RE = /"(?:end_commit_oid|head_commit_oid|headCommitOid|headOid|head_oid)"\s*:\s*"([0-9a-f]{40})"/i;
const RANGE_RE = /\b([0-9a-f]{40})\.\.([0-9a-f]{40})\b/i;
const BASE_REF_TOKEN_RE = /base-ref/gi;
const HEAD_REF_TOKEN_RE = /head-ref/gi;
const BASE_REF_STICKY_RE = /class="[^"]*base-ref[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/iy;
const HEAD_REF_STICKY_RE = /class="[^"]*head-ref[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/iy;

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(HTML_ENTITY_RE, (m) => HTML_ENTITIES[m] ?? m);
}

/**
 * Use a literal-token regex to locate candidate ref positions and anchor a sticky regex at the
 * preceding `class="` attribute, avoiding scanning thousands of unrelated `class=` attributes
 * without capping class list or span distance.
 */
function matchRefSpan(html: string, tokenRe: RegExp, stickyRe: RegExp): string | undefined {
  tokenRe.lastIndex = 0;
  let tok: RegExpExecArray | null;
  while ((tok = tokenRe.exec(html)) !== null) {
    const classStart = html.lastIndexOf('class="', tok.index);
    if (classStart === -1) continue;
    stickyRe.lastIndex = classStart;
    const m = stickyRe.exec(html);
    if (m) return decodeHtmlEntities(m[1].trim());
  }
  return undefined;
}

/**
 * Extract PR title and base/head commit SHAs from GitHub PR HTML (/files or /changes).
 */
export function extractPrMetadataFromHtml(html: string): PrHtmlMetadata {
  const meta: PrHtmlMetadata = {};

  // Title from <title> tag
  const titleMatch = TITLE_RE.exec(html);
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
    START_OID_PARAM_RE.exec(html) ?? BASE_OID_PARAM_RE.exec(html) ?? BASE_OID_JSON_RE.exec(html);
  const endMatch =
    END_OID_PARAM_RE.exec(html) ?? HEAD_OID_PARAM_RE.exec(html) ?? HEAD_OID_JSON_RE.exec(html);

  if (startMatch) meta.baseSha = startMatch[1];
  if (endMatch) meta.headSha = endMatch[1];

  // 2) Fallback: explicit 40-char commit range `<base>..<head>` in PR diff links
  if (!meta.baseSha || !meta.headSha) {
    const rangeMatch = RANGE_RE.exec(html);
    if (rangeMatch) {
      meta.baseSha ??= rangeMatch[1];
      meta.headSha ??= rangeMatch[2];
    }
  }

  // Optional branch labels (fast-skip on React PR pages that omit classic .base-ref/.head-ref markup)
  const baseLabel = matchRefSpan(html, BASE_REF_TOKEN_RE, BASE_REF_STICKY_RE);
  const headLabel = matchRefSpan(html, HEAD_REF_TOKEN_RE, HEAD_REF_STICKY_RE);
  if (baseLabel) meta.baseLabel = baseLabel;
  if (headLabel) meta.headLabel = headLabel;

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

/**
 * Resolve one side of a compare spec: `branch`, `owner:branch` or `owner:repo:branch`.
 */
export function parseCompareRef(spec: string, target: RepoRef): RepoRef & { ref: string } {
  // Git ref names can't contain ':', so any colon separates the fork from the branch
  const parts = spec.split(':');
  if (parts.length === 3) {
    return { owner: parts[0], repo: parts[1], ref: parts[2] };
  }
  if (parts.length === 2) {
    return { owner: parts[0], repo: target.repo, ref: parts[1] };
  }
  return { owner: target.owner, repo: target.repo, ref: spec };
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

    const [diffText, jsonData] = await Promise.all([
      diffRes.text(),
      metaRes.ok ? metaRes.json().catch(() => null) : Promise.resolve(null),
    ]);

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

    const diffRes = await fetchTextWithSession(`${base}.diff`);

    if (isLoginRedirect(diffRes)) {
      throw new Error(
        'GitHub redirected to sign-in. Make sure you are logged into github.com in this browser.'
      );
    }

    if (!diffRes.ok) {
      throw new Error(`Failed to fetch comparison diff (HTTP ${diffRes.status}).`);
    }

    const head = parseCompareRef(target.headRef, target);

    return {
      target,
      title: `Compare ${target.baseRef}${target.dots}${target.headRef}`,
      subtitle: `${target.owner}/${target.repo}`,
      // The diff starts at the merge base, not at the tip of `baseRef`, and GitHub doesn't expose that commit here
      baseSha: '',
      headSha: head.ref,
      headRepo: { owner: head.owner, repo: head.repo },
      baseLabel: target.baseRef,
      headLabel: target.headRef,
      files: parseUnifiedDiff(await diffRes.text()),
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

    // If commit SHAs couldn't be determined, fall back cleanly to patch preview
    if (!session.headSha && file.status !== 'deleted') {
      const preview = extractHunkPreview(file.patch);
      return {
        ...preview,
        fallbackPatchOnly: true,
        error: 'Could not determine commit SHA — showing patch hunks only.',
      };
    }

    const baseRepo = session.target;
    const headRepo = session.headRepo ?? session.target;

    try {
      if (file.status === 'added') {
        const modified = await this.fetchRawBlob(headRepo, session.headSha, file.newPath);
        return { original: '', modified };
      }

      if (file.status === 'deleted') {
        if (session.baseSha) {
          const original = await this.fetchRawBlob(baseRepo, session.baseSha, file.oldPath);
          return { original, modified: '' };
        }
        const original = reverseApplyPatch('', file.patch);
        if (original === null) {
          throw new Error('the file no longer matches this diff');
        }
        return { original, modified: '' };
      }

      // Modified or renamed: fetch head only and reconstruct base locally from the unified patch.
      // This halves raw GitHub HTTP requests; if the patch has no hunks or doesn't match, fetch base directly.
      const modified = await this.fetchRawBlob(headRepo, session.headSha, file.newPath);

      if (!session.baseSha) {
        const original = reverseApplyPatch(modified, file.patch);
        if (original === null) {
          throw new Error('the file no longer matches this diff');
        }
        return { original, modified };
      }

      if (file.patch.includes('\n@@ ')) {
        const reconstructed = reverseApplyPatch(modified, file.patch);
        if (reconstructed !== null) {
          return { original: reconstructed, modified };
        }
      } else if (
        (file.status === 'renamed' && file.patch.includes('\nsimilarity index 100%')) ||
        (file.patch.includes('\nold mode ') && file.patch.includes('\nnew mode '))
      ) {
        return { original: modified, modified };
      }

      const fetchedOriginal = await this.fetchRawBlob(baseRepo, session.baseSha, file.oldPath);
      return { original: fetchedOriginal, modified };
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
    { owner, repo }: RepoRef,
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

    throw new Error(`HTTP ${rawRes.status} for ${filePath}`);
  }
}
