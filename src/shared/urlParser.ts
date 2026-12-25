import type { DiffTarget } from './types';

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const DIGITS_RE = /^\d+$/;
const SAFE_REPO_PATH_RE = /^[A-Za-z0-9\-_.~/]+$/;

/**
 * Parse a GitHub Pull Request, Commit, or Compare URL into a structured DiffTarget.
 * Returns null if the URL is not a supported GitHub diff page.
 */
export function parseGitHubUrl(rawUrl: string): DiffTarget | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
    return null;
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 4) {
    return null;
  }

  const [owner, repo, section, fourth, fifth, sixth] = segments;

  // Pull request: /{owner}/{repo}/pull/{number}[/files|/changes|/commits[/{sha}]]
  if (section === 'pull' && DIGITS_RE.test(fourth)) {
    const number = Number.parseInt(fourth, 10);
    let commitSha: string | undefined;
    if (fifth === 'commits' && sixth && SHA_RE.test(sixth)) {
      commitSha = sixth;
    }
    return {
      kind: 'pull',
      owner,
      repo,
      number,
      commitSha,
      sourceUrl: url.href,
    };
  }

  // Commit: /{owner}/{repo}/commit/{sha}
  if (section === 'commit' && SHA_RE.test(fourth)) {
    return {
      kind: 'commit',
      owner,
      repo,
      sha: fourth,
      sourceUrl: url.href,
    };
  }

  // Compare: /{owner}/{repo}/compare/{base}...{head} or {base}..{head}
  if (section === 'compare') {
    const spec = decodeURIComponent(segments.slice(3).join('/'));
    const threeDot = spec.indexOf('...');
    if (threeDot > 0) {
      const baseRef = spec.slice(0, threeDot);
      const headRef = spec.slice(threeDot + 3);
      if (baseRef && headRef) {
        return {
          kind: 'compare',
          owner,
          repo,
          baseRef,
          headRef,
          dots: '...',
          sourceUrl: url.href,
        };
      }
    }
    const twoDot = spec.indexOf('..');
    if (twoDot > 0) {
      const baseRef = spec.slice(0, twoDot);
      const headRef = spec.slice(twoDot + 2);
      if (baseRef && headRef) {
        return {
          kind: 'compare',
          owner,
          repo,
          baseRef,
          headRef,
          dots: '..',
          sourceUrl: url.href,
        };
      }
    }
  }

  return null;
}

/**
 * Encode a repo-relative file path for GitHub URLs while preserving path separators.
 */
export function encodeRepoPath(filePath: string): string {
  if (SAFE_REPO_PATH_RE.test(filePath)) {
    return filePath;
  }
  return filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}
