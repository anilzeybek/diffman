import { describe, expect, it } from 'vitest';
import {
  extractHunkPreview,
  parseUnifiedDiff,
  reverseApplyPatch,
  unquoteGitPath,
} from '../src/shared/diffParser';
import { extractPrMetadataFromHtml } from '../src/shared/githubClient';
import { detectMonacoLanguage } from '../src/shared/languageMap';
import { encodeRepoPath } from '../src/shared/urlParser';
import { LoadQueue } from '../src/viewer/loadQueue';

function measure(name: string, iterations: number, fn: () => void, warmup = 3): number {
  for (let i = 0; i < warmup; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const mean = times.reduce((s, t) => s + t, 0) / times.length;
  console.log(`[BENCH] ${name.padEnd(56)} median=${median.toFixed(3)}ms  mean=${mean.toFixed(3)}ms`);
  return median;
}

function buildLargeDiff(fileCount: number, linesPerFile: number): string {
  const chunks: string[] = [];
  for (let f = 0; f < fileCount; f++) {
    chunks.push(
      `diff --git a/src/module${f % 10}/file${f}.ts b/src/module${f % 10}/file${f}.ts`,
      `index 1111111..2222222 100644`,
      `--- a/src/module${f % 10}/file${f}.ts`,
      `+++ b/src/module${f % 10}/file${f}.ts`,
      `@@ -1,${linesPerFile} +1,${linesPerFile} @@`
    );
    for (let l = 0; l < linesPerFile; l++) {
      if (l % 10 === 0) {
        chunks.push(`-const oldValue_${l} = ${l}; // removed line with some code`);
        chunks.push(`+const newValue_${l} = ${l + 1}; // added line with some code`);
      } else {
        chunks.push(` export function helper_${l}(x: number) { return x + ${l}; }`);
      }
    }
  }
  return chunks.join('\n') + '\n';
}

function buildLargeFileAndPatch(totalLines: number, hunkCount: number): { modified: string; patch: string } {
  const baseLines: string[] = [];
  const modLines: string[] = [];
  const patchLines = ['diff --git a/src/big.ts b/src/big.ts', '--- a/src/big.ts', '+++ b/src/big.ts'];
  const step = Math.floor(totalLines / hunkCount);

  for (let i = 0; i < totalLines; i++) {
    baseLines.push(`export const line_${i} = "value_${i}";`);
    modLines.push(`export const line_${i} = "value_${i}";`);
  }

  for (let h = 0; h < hunkCount; h++) {
    const idx = h * step + 5;
    modLines[idx] = `export const line_${idx} = "UPDATED_${idx}";`;
    patchLines.push(
      `@@ -${idx - 1},5 +${idx - 1},5 @@`,
      ` ${baseLines[idx - 2]}`,
      ` ${baseLines[idx - 1]}`,
      `-${baseLines[idx]}`,
      `+${modLines[idx]}`,
      ` ${baseLines[idx + 1]}`,
      ` ${baseLines[idx + 2]}`
    );
  }

  return { modified: modLines.join('\n') + '\n', patch: patchLines.join('\n') + '\n' };
}

function buildLargePrHtml(sizeBytes: number, includeRefSpans: boolean): string {
  const head = `<!DOCTYPE html><html><head><title>Refactor engine &amp; perf by alice · Pull Request #999 · org/repo</title></head><body>`;
  const refBlock = includeRefSpans
    ? `<div class="base-ref"><span class="css-truncate-target">main</span></div><div class="head-ref"><span class="css-truncate-target">feat/fast</span></div>`
    : '';
  const shaBlock = `<a href="/org/repo/pull/999/files?start_commit_oid=${'a'.repeat(40)}&end_commit_oid=${'b'.repeat(40)}">diff</a>`;
  const fillerUnit = `<div class="blob-code blob-code-context js-file-line"><span class="pl-k">const</span> <span class="pl-c1">value</span> = 123;</div>\n`;
  const repeatCount = Math.max(1, Math.floor(sizeBytes / fillerUnit.length));
  const filler = fillerUnit.repeat(repeatCount);
  return `${head}${refBlock}${filler}${shaBlock}</body></html>`;
}

const largeDiff = buildLargeDiff(100, 300);
const { modified: largeFileMod, patch: largeFilePatch } = buildLargeFileAndPatch(10_000, 12);
const singleHugePatch = buildLargeDiff(1, 3000);
const quotedPaths = Array.from(
  { length: 2000 },
  (_, i) => `"docs/caf\\303\\251/folder ${i}/file\\tname_${i}.md"`
);
const prHtmlClassic = buildLargePrHtml(1_500_000, true);
const prHtmlReactNoRefs = buildLargePrHtml(1_500_000, false);
const samplePaths = Array.from({ length: 2000 }, (_, i) =>
  i % 5 === 0
    ? `packages/app/src/components/Component ${i}/index.tsx`
    : `packages/app/src/utils/helper_${i}.ts`
);

describe('CPU performance benchmarks', () => {
  it('benchmarks diffParser hot paths', () => {
    let parsedCount = 0;
    measure('parseUnifiedDiff (100 files, ~33k lines)', 15, () => {
      parsedCount = parseUnifiedDiff(largeDiff).length;
    });
    expect(parsedCount).toBe(100);

    let lastPath = '';
    measure('unquoteGitPath (2,000 C-quoted UTF-8 paths)', 15, () => {
      for (let i = 0; i < quotedPaths.length; i++) {
        lastPath = unquoteGitPath(quotedPaths[i]);
      }
    });
    expect(lastPath).toContain('café');

    let reversed: string | null = null;
    measure('reverseApplyPatch (10,000-line file, 12 hunks)', 25, () => {
      reversed = reverseApplyPatch(largeFileMod, largeFilePatch);
    });
    expect(reversed).not.toBeNull();

    let previewLen = 0;
    measure('extractHunkPreview (3,000-line patch)', 25, () => {
      previewLen = extractHunkPreview(singleHugePatch).modified.length;
    });
    expect(previewLen).toBeGreaterThan(0);
  });

  it('benchmarks GitHub HTML metadata extraction', () => {
    let meta1 = extractPrMetadataFromHtml(prHtmlClassic);
    measure('extractPrMetadataFromHtml (1.5MB classic PR HTML)', 15, () => {
      meta1 = extractPrMetadataFromHtml(prHtmlClassic);
    });
    expect(meta1.baseSha).toBe('a'.repeat(40));
    expect(meta1.baseLabel).toBe('main');

    let meta2 = extractPrMetadataFromHtml(prHtmlReactNoRefs);
    measure('extractPrMetadataFromHtml (1.5MB React HTML, no refs)', 15, () => {
      meta2 = extractPrMetadataFromHtml(prHtmlReactNoRefs);
    });
    expect(meta2.baseSha).toBe('a'.repeat(40));
    expect(meta2.baseLabel).toBeUndefined();
  });

  it('benchmarks languageMap, urlParser & LoadQueue', async () => {
    let lang = '';
    let encoded = '';
    measure('detectMonacoLanguage + encodeRepoPath (2,000 paths)', 25, () => {
      for (let i = 0; i < samplePaths.length; i++) {
        lang = detectMonacoLanguage(samplePaths[i]);
        encoded = encodeRepoPath(samplePaths[i]);
      }
    });
    expect(lang).toBe('typescript');
    expect(encoded).toContain('helper_');

    const times: number[] = [];
    for (let iter = 0; iter < 15; iter++) {
      const t0 = performance.now();
      let done = 0;
      let resolveAll!: () => void;
      const finished = new Promise<void>((r) => (resolveAll = r));
      const q = new LoadQueue<number>(6, async () => {
        if (++done === 1000) resolveAll();
      });
      for (let i = 0; i < 1000; i++) q.add(i, i % 10 === 0);
      await finished;
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`[BENCH] ${'LoadQueue drain (1,000 items)'.padEnd(56)} median=${median.toFixed(3)}ms`);
  });
});
