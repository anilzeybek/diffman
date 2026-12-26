// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubDiffClient } from '../src/shared/githubClient';
import { parseGitHubUrl } from '../src/shared/urlParser';
import viewerHtml from '../src/viewer/viewer.html?raw';

const metrics = vi.hoisted(() => ({
  createdEditors: 0,
  layoutCalls: 0,
  updateOptionsCalls: 0,
}));

vi.mock('../src/viewer/monacoSetup', () => {
  const disposable = { dispose() {} };
  const codeEditor = () => ({
    updateOptions() {},
    onDidContentSizeChange: () => disposable,
    onDidChangeHiddenAreas: () => disposable,
    getContentHeight: () => 120,
    getTopForLineNumber: (line: number) => line * 21,
    setPosition() {},
    revealLineInCenter() {},
  });
  return {
    DARK_THEME: 'dark',
    LIGHT_THEME: 'light',
    loadEditorFont: async () => {},
    monaco: {
      editor: {
        setTheme() {},
        createModel: () => disposable,
        createDiffEditor: () => {
          metrics.createdEditors++;
          const original = codeEditor();
          const modified = codeEditor();
          const onDiff: (() => void)[] = [];
          return {
            dispose() {},
            layout() {
              metrics.layoutCalls++;
            },
            updateOptions() {
              metrics.updateOptionsCalls++;
            },
            setModel: () => onDiff.forEach((listener) => listener()),
            onDidUpdateDiff: (listener: () => void) => {
              onDiff.push(listener);
              return disposable;
            },
            getOriginalEditor: () => original,
            getModifiedEditor: () => modified,
            getLineChanges: () => [{ modifiedStartLineNumber: 2 }],
          };
        },
      },
    },
  };
});

function buildPrDiff(fileCount: number): string {
  return Array.from({ length: fileCount }, (_, i) =>
    [
      `diff --git a/src/dir${i % 8}/file${i}.ts b/src/dir${i % 8}/file${i}.ts`,
      `--- a/src/dir${i % 8}/file${i}.ts`,
      `+++ b/src/dir${i % 8}/file${i}.ts`,
      '@@ -1,3 +1,3 @@',
      ' line1',
      '-old',
      '+new',
      ' line3',
    ].join('\n')
  ).join('\n') + '\n';
}

describe('performance metrics', () => {
  let listeners: Parameters<typeof window.removeEventListener>[];

  beforeEach(() => {
    localStorage.clear();
    metrics.createdEditors = 0;
    metrics.layoutCalls = 0;
    metrics.updateOptionsCalls = 0;
    listeners = [];
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((...args: Parameters<typeof add>) => {
      listeners.push(args as (typeof listeners)[number]);
      add(...args);
    }) as typeof window.addEventListener);
  });

  afterEach(() => {
    for (const args of listeners) window.removeEventListener(...args);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('measures GitHubDiffClient HTTP requests for a 40-file PR', async () => {
    const fileCount = 40;
    const diff = buildPrDiff(fileCount);
    let rawFetchCount = 0;
    const baseSha = 'a'.repeat(40);
    const headSha = 'b'.repeat(40);

    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/raw/')) rawFetchCount++;
      const body = url.endsWith('.diff')
        ? diff
        : url.includes(`/raw/${baseSha}/`)
          ? 'line1\nold\nline3\n'
          : url.includes(`/raw/${headSha}/`)
            ? 'line1\nnew\nline3\n'
            : `<title>PR</title>start_commit_oid=${baseSha}&end_commit_oid=${headSha}`;
      const res = new Response(body, { headers: { 'content-type': 'text/plain' } });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    });

    const client = new GitHubDiffClient();
    const session = await client.loadSession(parseGitHubUrl('https://github.com/org/repo/pull/10')!);
    const t0 = performance.now();
    const results = await Promise.all(session.files.map((f) => client.loadFileContents(session, f)));
    const elapsed = performance.now() - t0;

    expect(results).toHaveLength(fileCount);
    expect(results[0]).toEqual({ original: 'line1\nold\nline3\n', modified: 'line1\nnew\nline3\n' });
    // Each modified file should fetch head only and reconstruct base from the patch (1 request/file)
    expect(rawFetchCount).toBe(fileCount);
    console.log(`[METRIC] PR 40-file raw HTTP requests: ${rawFetchCount} (${elapsed.toFixed(2)}ms)`);
  });

  it('measures viewer startup, filter, viewed toggle, scroll, and resize overhead on 80 files', async () => {
    const fileCount = 80;
    const diff = buildPrDiff(fileCount);
    const baseSha = 'a'.repeat(40);
    const headSha = 'b'.repeat(40);
    const ioCallbacks: { cb: (entries: unknown[]) => void; targets: Element[] }[] = [];

    vi.stubGlobal('fetch', async (url: string) => {
      const body = url.endsWith('.diff')
        ? diff
        : url.includes(`/raw/${baseSha}/`)
          ? 'line1\nold\nline3\n'
          : url.includes(`/raw/${headSha}/`)
            ? 'line1\nnew\nline3\n'
            : `<title>PR</title>start_commit_oid=${baseSha}&end_commit_oid=${headSha}`;
      const res = new Response(body, { headers: { 'content-type': 'text/plain' } });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    });

    vi.stubGlobal(
      'IntersectionObserver',
      class {
        private entry: { cb: (entries: unknown[]) => void; targets: Element[] };
        constructor(callback: (entries: unknown[]) => void) {
          this.entry = { cb: callback, targets: [] };
          ioCallbacks.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.push(target);
          // Simulate all 80 cards initially becoming visible as user scrolls through them
          queueMicrotask(() => this.entry.cb([{ isIntersecting: true, target }]));
        }
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );

    document.body.innerHTML = viewerHtml.slice(viewerHtml.indexOf('<div id="app">'), viewerHtml.indexOf('<script'));
    const host = document.getElementById('stacked-host')!;
    let scrollTop = 0;
    let rectCalls = 0;
    let cardListCache: HTMLElement[] | null = null;
    const getCards = () => {
      if (!cardListCache || cardListCache.length !== fileCount) {
        cardListCache = [...document.querySelectorAll<HTMLElement>('.stacked-card')];
      }
      return cardListCache;
    };

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      rectCalls++;
      const cards = getCards();
      const idx = cards.indexOf(this);
      if (idx === -1) return { top: 0, bottom: 800 } as DOMRect;
      const top = idx * 200 - scrollTop;
      return { top, bottom: top + 200 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    host.scrollTo = ((opts: ScrollToOptions) => {
      scrollTop = opts.top ?? 0;
    }) as typeof HTMLElement.prototype.scrollTo;

    window.history.replaceState(null, '', '/?url=' + encodeURIComponent('https://github.com/org/repo/pull/10'));

    vi.resetModules();
    const tInit = performance.now();
    await import('../src/viewer/viewer');
    await vi.waitFor(() => expect(document.querySelectorAll('.stacked-card')).toHaveLength(fileCount));
    await vi.waitFor(() => expect(document.querySelectorAll('.stacked-placeholder:not(.hidden)')).toHaveLength(0));
    const initMs = performance.now() - tInit;
    const editorsAfterInit = metrics.createdEditors;

    // Simulate user scrolling past cards 0..74 so only cards 75..79 are visible in viewport
    const cards = getCards();
    for (const io of ioCallbacks) {
      io.cb(cards.slice(0, 75).map((target) => ({ isIntersecting: false, target })));
    }

    // 1. Measure toggleViewed x 20 (count sidebar DOM node creations)
    const fileList = document.getElementById('file-list')!;
    const firstItemBefore = fileList.querySelector('.file-item');
    const tViewed = performance.now();
    for (let i = 0; i < 20; i++) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }));
    }
    const viewedMs = performance.now() - tViewed;
    const sidebarRebuiltOnViewed = fileList.querySelector('.file-item') !== firstItemBefore;

    // 2. Measure scroll sync at bottom of 80-file PR
    rectCalls = 0;
    scrollTop = 75 * 200;
    host.dispatchEvent(new Event('wheel', { bubbles: true }));
    const tScroll = performance.now();
    host.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 30));
    const scrollMs = performance.now() - tScroll;
    const scrollRectCalls = rectCalls;

    // 3. Measure toggling Split/Inline with 80 mounted cards (only 5 visible)
    metrics.layoutCalls = 0;
    metrics.updateOptionsCalls = 0;
    const tToggle = performance.now();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    const toggleMs = performance.now() - tToggle;
    const toggleOptCalls = metrics.updateOptionsCalls;
    const toggleLayoutCalls = metrics.layoutCalls;

    // 4. Measure sidebar resizer drag (20 mousemove events)
    metrics.layoutCalls = 0;
    const resizer = document.getElementById('resizer')!;
    const tResize = performance.now();
    resizer.dispatchEvent(new MouseEvent('mousedown', { clientX: 272, bubbles: true }));
    for (let i = 0; i < 20; i++) {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 280 + i * 5, bubbles: true }));
    }
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    const resizeMs = performance.now() - tResize;
    const resizeLayoutCalls = metrics.layoutCalls;

    console.log(
      [
        `[METRIC] Viewer 80-file init: ${initMs.toFixed(1)}ms, editors created: ${editorsAfterInit} (expected <= ${fileCount})`,
        `[METRIC] toggleViewed x20: ${viewedMs.toFixed(1)}ms, sidebarRebuilt: ${sidebarRebuiltOnViewed}`,
        `[METRIC] scrollSync at file #75: ${scrollMs.toFixed(1)}ms, getBoundingClientRect calls: ${scrollRectCalls}`,
        `[METRIC] toggle Split/Inline (5/80 visible): ${toggleMs.toFixed(1)}ms, updateOptions: ${toggleOptCalls}, layout: ${toggleLayoutCalls}`,
        `[METRIC] sidebar drag x20 moves: ${resizeMs.toFixed(1)}ms, layout calls: ${resizeLayoutCalls}`,
      ].join('\n')
    );

    // Verify all architectural performance invariants:
    // 1. No throwaway single-file diff editor created during stacked-mode startup
    expect(editorsAfterInit).toBe(fileCount);
    // 2. Toggling viewed updates the single sidebar row in-place instead of rebuilding all rows
    expect(sidebarRebuiltOnViewed).toBe(false);
    // 3. Scroll sync uses O(log N) binary search instead of linear O(N) layout queries
    expect(scrollRectCalls).toBeLessThanOrEqual(10);
    // 4. Toggling options only immediately updates visible cards (5), deferring off-screen cards
    expect(toggleOptCalls).toBe(5);
    expect(toggleLayoutCalls).toBe(5);
    // 5. Sidebar drag coalesces mousemove events via rAF and only lays out visible cards
    expect(resizeLayoutCalls).toBeLessThanOrEqual(10);

    // 6. When an off-screen card re-enters the viewport, its deferred options & layout are flushed
    metrics.updateOptionsCalls = 0;
    metrics.layoutCalls = 0;
    for (const io of ioCallbacks) {
      io.cb([{ isIntersecting: true, target: cards[0] }]);
    }
    expect(metrics.updateOptionsCalls).toBe(1);
    expect(metrics.layoutCalls).toBe(1);
  });

  it('measures content script MutationObserver overhead on GitHub DOM churn', async () => {
    vi.resetModules();
    document.body.innerHTML = '<div class="gh-header-actions"></div><div id="feed"></div>';
    vi.stubGlobal('chrome', { runtime: { id: 'abc', sendMessage: vi.fn() } });
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      'https://github.com/o/r/pull/1'
    );

    const anchor = document.querySelector<HTMLElement>('.gh-header-actions')!;
    Object.defineProperty(anchor, 'offsetParent', { configurable: true, get: () => document.body });

    await import('../src/content/content');
    expect(document.getElementById('gh-vscode-diff-btn')).not.toBeNull();

    let qsCalls = 0;
    const origQS = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((sel: string) => {
      qsCalls++;
      return origQS(sel);
    });

    const feed = document.getElementById('feed')!;
    const t0 = performance.now();
    for (let i = 0; i < 30; i++) {
      const div = document.createElement('div');
      feed.appendChild(div);
      await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 30));
    const elapsed = performance.now() - t0;

    console.log(`[METRIC] Content script 30 DOM mutation bursts: querySelector calls=${qsCalls} (${elapsed.toFixed(1)}ms)`);
    expect(qsCalls).toBe(0);
  });
});
