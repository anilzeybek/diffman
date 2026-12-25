import { describe, expect, it } from 'vitest';
import {
  extractHunkPreview,
  parseDiffGitHeader,
  parseUnifiedDiff,
  unquoteGitPath,
} from '../src/shared/diffParser';
import { extractCommitMetadata, extractPrMetadataFromHtml } from '../src/shared/githubClient';
import { detectMonacoLanguage } from '../src/shared/languageMap';
import languageMapSrc from '../src/shared/languageMap.ts?raw';
import { encodeRepoPath, parseGitHubUrl } from '../src/shared/urlParser';
import { LoadQueue } from '../src/viewer/loadQueue';
import monacoSetupSrc from '../src/viewer/monacoSetup.ts?raw';

describe('parseGitHubUrl', () => {
  it('parses pull request URLs across tabs', () => {
    expect(parseGitHubUrl('https://github.com/octocat/hello/pull/42')).toEqual({
      kind: 'pull',
      owner: 'octocat',
      repo: 'hello',
      number: 42,
      commitSha: undefined,
      sourceUrl: 'https://github.com/octocat/hello/pull/42',
    });

    expect(parseGitHubUrl('https://github.com/octocat/hello/pull/42/files')).toMatchObject({
      kind: 'pull',
      number: 42,
      commitSha: undefined,
    });

    expect(parseGitHubUrl('https://github.com/octocat/hello/pull/42/changes')).toMatchObject({
      kind: 'pull',
      number: 42,
    });

    const sha = '3775f4505d217dc67c9e9ba7d8613d8aa7170b7d';
    expect(parseGitHubUrl(`https://github.com/octocat/hello/pull/42/commits/${sha}`)).toMatchObject({
      kind: 'pull',
      number: 42,
      commitSha: sha,
    });
  });

  it('parses commit and compare URLs', () => {
    const sha = '7fd1a60b01f91b314f59955a4e4d4e80d8edf11d';
    expect(parseGitHubUrl(`https://github.com/octocat/hello/commit/${sha}`)).toEqual({
      kind: 'commit',
      owner: 'octocat',
      repo: 'hello',
      sha,
      sourceUrl: `https://github.com/octocat/hello/commit/${sha}`,
    });

    expect(parseGitHubUrl('https://github.com/octocat/hello/compare/main...feat/deploy')).toEqual({
      kind: 'compare',
      owner: 'octocat',
      repo: 'hello',
      baseRef: 'main',
      headRef: 'feat/deploy',
      dots: '...',
      sourceUrl: 'https://github.com/octocat/hello/compare/main...feat/deploy',
    });
  });

  it('rejects unsupported URLs', () => {
    expect(parseGitHubUrl('https://github.com/octocat/hello/issues/42')).toBeNull();
    expect(parseGitHubUrl('https://github.com/octocat/hello')).toBeNull();
    expect(parseGitHubUrl('https://example.com/octocat/hello/pull/42')).toBeNull();
    expect(parseGitHubUrl('not a url')).toBeNull();
  });

  it('encodes repo paths preserving slashes', () => {
    expect(encodeRepoPath('src/my folder/file #1.ts')).toBe('src/my%20folder/file%20%231.ts');
  });
});

describe('diffParser', () => {
  it('unquotes git C-quoted UTF-8 paths', () => {
    expect(unquoteGitPath('"docs/caf\\303\\251 notes.md"')).toBe('docs/café notes.md');
    expect(unquoteGitPath('plain/path.ts')).toBe('plain/path.ts');
    expect(unquoteGitPath('"emoji/😀.txt"')).toBe('emoji/😀.txt');
    expect(unquoteGitPath('"')).toBe('"');
  });

  it('parses diff --git headers including spaces and quotes', () => {
    expect(parseDiffGitHeader('diff --git a/src/app.ts b/src/app.ts')).toEqual([
      'src/app.ts',
      'src/app.ts',
    ]);
    expect(parseDiffGitHeader('diff --git a/my folder/a.txt b/my folder/a.txt')).toEqual([
      'my folder/a.txt',
      'my folder/a.txt',
    ]);
    expect(parseDiffGitHeader('diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"')).toEqual([
      'café.md',
      'café.md',
    ]);
  });

  it('parses modified, added, deleted, renamed, and binary files', () => {
    const sample = [
      'diff --git a/AGENTS.md b/AGENTS.md',
      'index 1111111..2222222 100644',
      '--- a/AGENTS.md',
      '+++ b/AGENTS.md',
      '@@ -1,2 +1,3 @@',
      ' line 1',
      '-old line',
      '+new line',
      '+extra line',
      'diff --git a/new.ts b/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.ts',
      '@@ -0,0 +1,2 @@',
      '+export const x = 1;',
      '+export const y = 2;',
      'diff --git a/old.ts b/old.ts',
      'deleted file mode 100644',
      '--- a/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      'diff --git a/before.md b/after.md',
      'similarity index 95%',
      'rename from before.md',
      'rename to after.md',
      'diff --git a/logo.png b/logo.png',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n');

    const files = parseUnifiedDiff(sample);
    expect(files).toHaveLength(5);

    expect(files[0]).toMatchObject({
      oldPath: 'AGENTS.md',
      newPath: 'AGENTS.md',
      displayPath: 'AGENTS.md',
      status: 'modified',
      additions: 2,
      deletions: 1,
      isBinary: false,
    });

    expect(files[1]).toMatchObject({
      oldPath: '',
      newPath: 'new.ts',
      displayPath: 'new.ts',
      status: 'added',
      additions: 2,
      deletions: 0,
    });

    expect(files[2]).toMatchObject({
      oldPath: 'old.ts',
      newPath: '',
      displayPath: 'old.ts',
      status: 'deleted',
      additions: 0,
      deletions: 1,
    });

    expect(files[3]).toMatchObject({
      oldPath: 'before.md',
      newPath: 'after.md',
      displayPath: 'after.md',
      status: 'renamed',
    });

    expect(files[4]).toMatchObject({
      displayPath: 'logo.png',
      isBinary: true,
    });

    const preview = extractHunkPreview(files[0].patch);
    expect(preview.original).toBe('line 1\nold line');
    expect(preview.modified).toBe('line 1\nnew line\nextra line');
  });

  it('counts added ++ and deleted -- lines inside hunks accurately', () => {
    const sample = [
      'diff --git a/a.sql b/a.sql',
      '--- a/a.sql',
      '+++ b/a.sql',
      '@@ -1,2 +1,2 @@',
      '--- old comment',
      '+++i;',
      ' keep',
    ].join('\n');
    const [file] = parseUnifiedDiff(sample);
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
  });
});

describe('metadata extractors', () => {
  it('extracts base/head commit SHAs and clean title from GitHub PR HTML', () => {
    const base = '0c8853fe5d5b5ec65e967daaf026b1f8ea130771';
    const head = '3775f4505d217dc67c9e9ba7d8613d8aa7170b7d';
    const html = `
      <html>
        <head><title>Deploy via GitHub Actions by octocat · Pull Request #2 · octocat/hello-world</title></head>
        <body>
          <a href="/octocat/hello-world/pull/2/files?start_commit_oid=${base}&end_commit_oid=${head}">diff</a>
        </body>
      </html>
    `;

    expect(extractPrMetadataFromHtml(html)).toEqual({
      title: 'Deploy via GitHub Actions',
      baseSha: base,
      headSha: head,
    });
  });

  it('extracts branch labels across long class lists/attributes and avoids double-decoding entities', () => {
    const longClasses = 'c'.repeat(240);
    const longGap = `<svg>${'x'.repeat(1200)}</svg>`;
    const html = `
      <title>Fix &amp;lt;tag&amp;gt; · Pull Request #9 · o/r</title>
      <div class="${longClasses} base-ref" data-pad="${'y'.repeat(100)}">${longGap}<span>main</span></div>
      <div class="${longClasses} head-ref">${longGap}<span>feat/a&amp;b</span></div>
    `;
    const meta = extractPrMetadataFromHtml(html);
    expect(meta.title).toBe('Fix &lt;tag&gt;');
    expect(meta.baseLabel).toBe('main');
    expect(meta.headLabel).toBe('feat/a&b');
  });

  it('extracts commit parent and title from GitHub commit JSON', () => {
    const parent = '553c2077f0edc3d5dc5d17262f6aa498e69d6f8e';
    const head = '7fd1a60b01f91b314f59955a4e4d4e80d8edf11d';
    const meta = extractCommitMetadata(
      {
        meta: { title: 'Add deploy workflow · octocat/hello-world@7fd1a60' },
        payload: {
          commitRoute: {
            commit: {
              oid: head,
              parents: [parent],
            },
          },
        },
      },
      head
    );

    expect(meta).toEqual({
      title: 'Add deploy workflow',
      baseSha: parent,
      headSha: head,
    });
  });
});

describe('detectMonacoLanguage', () => {
  it('detects common languages by extension and filename', () => {
    expect(detectMonacoLanguage('src/viewer/viewer.ts')).toBe('typescript');
    expect(detectMonacoLanguage('package.json')).toBe('json');
    expect(detectMonacoLanguage('.github/workflows/deploy.yml')).toBe('yaml');
    expect(detectMonacoLanguage('AGENTS.md')).toBe('markdown');
    expect(detectMonacoLanguage('backend/Dockerfile.prod')).toBe('dockerfile');
    expect(detectMonacoLanguage('unknown.xyz')).toBe('plaintext');
    expect(detectMonacoLanguage('constructor')).toBe('plaintext');
    expect(detectMonacoLanguage('toString')).toBe('plaintext');
    expect(detectMonacoLanguage('file.__proto__')).toBe('plaintext');
  });

  it('registers every mapped language in monacoSetup.ts', () => {
    const mappedIds = new Set<string>();
    for (const m of languageMapSrc.matchAll(/\['[^']+',\s*'([^']+)'\]/g)) {
      mappedIds.add(m[1]);
    }
    for (const id of mappedIds) {
      if (id === 'json' || id === 'plaintext') continue;
      const expectedModule = id === 'c' ? 'cpp' : id;
      expect(monacoSetupSrc).toContain(`monaco-editor/languages/definitions/${expectedModule}/register`);
    }
  });
});

describe('LoadQueue', () => {
  it('runs priority items LIFO ahead of FIFO normal items and compacts past 64 items', async () => {
    const order: number[] = [];
    const resolvers: (() => void)[] = [];
    const q = new LoadQueue<number>(1, (n) => {
      order.push(n);
      return new Promise<void>((r) => resolvers.push(r));
    });

    q.add(0);
    for (let i = 1; i <= 80; i++) q.add(i);
    q.add(901, true);
    q.add(902, true);

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(order.slice(0, 5)).toEqual([0, 902, 901, 1, 2]);
    expect(order).toHaveLength(83);
    expect(order[order.length - 1]).toBe(80);
  });

  it('respects concurrency limit when clear() is called while jobs are running', async () => {
    let running = 0;
    let maxRunning = 0;
    const resolvers: (() => void)[] = [];
    const ran: number[] = [];
    const q = new LoadQueue<number>(2, (n) => {
      ran.push(n);
      running++;
      maxRunning = Math.max(maxRunning, running);
      return new Promise<void>((r) =>
        resolvers.push(() => {
          running--;
          r();
        })
      );
    });

    q.add(1);
    q.add(2);
    q.add(3);
    q.clear();
    q.add(4);
    expect(ran).toEqual([1, 2]);

    resolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(ran).toEqual([1, 2, 4]);
    expect(maxRunning).toBe(2);

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await Promise.resolve();
      await Promise.resolve();
    }
  });
});
