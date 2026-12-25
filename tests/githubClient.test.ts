import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubDiffClient, parseCompareRef } from '../src/shared/githubClient';
import type { DiffSession } from '../src/shared/types';
import { parseGitHubUrl } from '../src/shared/urlParser';

/** Serve fixed bodies by URL; everything else is a 404. Returns the list of requested URLs. */
function stubGitHub(pages: Record<string, string>): string[] {
  const requested: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requested.push(url);
    const body = pages[url];
    const res = new Response(body ?? 'Not Found', {
      status: body === undefined ? 404 : 200,
      headers: { 'content-type': 'text/plain' },
    });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  });
  return requested;
}

afterEach(() => vi.unstubAllGlobals());

const R = 'https://github.com/up/proj';
const DIFF = [
  'diff --git a/f.ts b/f.ts',
  '--- a/f.ts',
  '+++ b/f.ts',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-old',
  '+new',
  '',
].join('\n');

async function loadFirstFile(url: string) {
  const client = new GitHubDiffClient();
  const session = await client.loadSession(parseGitHubUrl(url)!);
  return { session, contents: await client.loadFileContents(session, session.files[0]) };
}

describe('comparisons', () => {
  it('shows the merge base, not the current tip of the base branch', async () => {
    const requested = stubGitHub({
      [`${R}/compare/main...feat%2Fx.diff`]: DIFF,
      [`${R}/raw/feat%2Fx/f.ts`]: 'keep\nnew\nrest\n',
      [`${R}/raw/main/f.ts`]: 'main has moved on\n',
    });
    const { contents } = await loadFirstFile(`${R}/compare/main...feat/x`);
    expect(contents).toEqual({ original: 'keep\nold\nrest\n', modified: 'keep\nnew\nrest\n' });
    expect(requested).not.toContain(`${R}/raw/main/f.ts`);
  });

  it('loads head files from the fork in a cross-fork comparison', async () => {
    stubGitHub({
      [`${R}/compare/main...alice%3Apatch-1.diff`]: DIFF,
      'https://github.com/alice/proj/raw/patch-1/f.ts': 'keep\nnew\n',
    });
    const { contents } = await loadFirstFile(`${R}/compare/main...alice:patch-1`);
    expect(contents).toEqual({ original: 'keep\nold\n', modified: 'keep\nnew\n' });
  });

  it('falls back to the patch when the head branch moved after the diff was fetched', async () => {
    stubGitHub({ [`${R}/compare/a...b.diff`]: DIFF, [`${R}/raw/b/f.ts`]: 'something else\n' });
    const { contents } = await loadFirstFile(`${R}/compare/a...b`);
    expect(contents).toMatchObject({ original: 'keep\nold', modified: 'keep\nnew', fallbackPatchOnly: true });
    expect(contents.error).toContain('no longer matches');
  });

  it('parses branch, owner:branch and owner:repo:branch', () => {
    const target = { owner: 'up', repo: 'proj' };
    expect(parseCompareRef('feat/x', target)).toEqual({ owner: 'up', repo: 'proj', ref: 'feat/x' });
    expect(parseCompareRef('alice:x', target)).toEqual({ owner: 'alice', repo: 'proj', ref: 'x' });
    expect(parseCompareRef('alice:fork:x', target)).toEqual({ owner: 'alice', repo: 'fork', ref: 'x' });
  });
});

describe('files that cannot be fetched', () => {
  const session = (patch: string): DiffSession => ({
    target: { kind: 'commit', owner: 'up', repo: 'proj', sha: 'h'.repeat(40), sourceUrl: '' },
    title: '',
    subtitle: '',
    baseSha: 'b'.repeat(40),
    headSha: 'h'.repeat(40),
    files: [
      {
        oldPath: 'f',
        newPath: 'f',
        displayPath: 'f',
        status: 'modified',
        additions: 1,
        deletions: 1,
        isBinary: false,
        patch,
      },
    ],
  });

  it('shows a submodule update from the patch, with a notice', async () => {
    stubGitHub({});
    const s = session('@@ -1 +1 @@\n-Subproject commit aaa\n+Subproject commit bbb');
    const contents = await new GitHubDiffClient().loadFileContents(s, s.files[0]);
    expect(contents.original).toBe('Subproject commit aaa');
    expect(contents.modified).toBe('Subproject commit bbb');
    expect(contents.error).toContain('HTTP 404');
  });

  it('does not present a file as deleted when only its head version is missing', async () => {
    stubGitHub({ [`${R}/raw/${'b'.repeat(40)}/f`]: 'keep\nold\n' });
    const s = session(DIFF);
    const contents = await new GitHubDiffClient().loadFileContents(s, s.files[0]);
    expect(contents).toMatchObject({ modified: 'keep\nnew', fallbackPatchOnly: true });
  });

  it('reconstructs base from head + patch without fetching base, and falls back to base on mismatch', async () => {
    const baseSha = 'b'.repeat(40);
    const headSha = 'h'.repeat(40);
    const requested = stubGitHub({
      [`${R}/raw/${headSha}/f`]: 'keep\nnew\n',
      [`${R}/raw/${baseSha}/f`]: 'keep\nold\n',
    });
    const s = session(DIFF);
    const contents = await new GitHubDiffClient().loadFileContents(s, s.files[0]);
    expect(contents).toEqual({ original: 'keep\nold\n', modified: 'keep\nnew\n' });
    expect(requested).toEqual([`${R}/raw/${headSha}/f`]);

    // When head does not match the patch, fall back to fetching baseSha directly
    const fallbackRequested = stubGitHub({
      [`${R}/raw/${headSha}/f`]: 'diverged\n',
      [`${R}/raw/${baseSha}/f`]: 'actual base\n',
    });
    const fallbackContents = await new GitHubDiffClient().loadFileContents(s, s.files[0]);
    expect(fallbackContents).toEqual({ original: 'actual base\n', modified: 'diverged\n' });
    expect(fallbackRequested).toEqual([`${R}/raw/${headSha}/f`, `${R}/raw/${baseSha}/f`]);
  });

  it('avoids base fetch for 100% renames and mode-only changes', async () => {
    const headSha = 'h'.repeat(40);
    const requested = stubGitHub({ [`${R}/raw/${headSha}/f`]: 'same content\n' });

    const modeSession = session('diff --git a/f b/f\nold mode 100644\nnew mode 100755');
    const modeContents = await new GitHubDiffClient().loadFileContents(modeSession, modeSession.files[0]);
    expect(modeContents).toEqual({ original: 'same content\n', modified: 'same content\n' });
    expect(requested).toEqual([`${R}/raw/${headSha}/f`]);
  });
});
