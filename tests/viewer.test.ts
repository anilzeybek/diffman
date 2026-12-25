// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import viewerHtml from '../src/viewer/viewer.html?raw';

// Runs the real viewer app against a stubbed Monaco and a fake GitHub.
const CHANGES_PER_FILE = 3;
const CARD_HEIGHT = 200;
const HOST_HEIGHT = 500;

vi.mock('../src/viewer/monacoSetup', () => {
  const disposable = { dispose() {} };
  const codeEditor = () => ({
    updateOptions() {},
    onDidContentSizeChange: () => disposable,
    onDidChangeHiddenAreas: () => disposable,
    getContentHeight: () => 100,
    getTopForLineNumber: (line: number) => line,
    setPosition() {},
    revealLineInCenter() {},
  });
  return {
    monaco: {
      editor: {
        setTheme() {},
        createModel: () => disposable,
        createDiffEditor: () => {
          const original = codeEditor();
          const modified = codeEditor();
          const onDiff: (() => void)[] = [];
          return {
            ...disposable,
            layout() {},
            updateOptions() {},
            setModel: () => onDiff.forEach((listener) => listener()),
            onDidUpdateDiff: (listener: () => void) => {
              onDiff.push(listener);
              return disposable;
            },
            getOriginalEditor: () => original,
            getModifiedEditor: () => modified,
            getLineChanges: () =>
              Array.from({ length: CHANGES_PER_FILE }, (_, i) => ({ modifiedStartLineNumber: i * 5 + 1 })),
          };
        },
      },
    },
  };
});

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const host = () => document.getElementById('stacked-host')!;
const position = () =>
  `${document.querySelector<HTMLElement>('.file-item.active')?.dataset.filepath} ` +
  document.getElementById('change-counter')!.textContent;
const pendingCards = () => document.querySelectorAll('.stacked-placeholder:not(.hidden)').length;

function press(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

/** Lay cards out in a column and clamp scrolling, as the browser would. */
function stubLayout(): void {
  const cards = () => [...document.querySelectorAll<HTMLElement>('.stacked-card')];
  let top = 0;
  const scrollTo = (y: number) => {
    const max = Math.max(0, cards().length * CARD_HEIGHT - HOST_HEIGHT);
    top = Math.min(max, Math.max(0, y));
    host().dispatchEvent(new Event('scroll'));
  };
  const rect = (y: number, height: number) => ({ top: y, bottom: y + height }) as DOMRect;

  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const i = cards().indexOf(this);
    return i === -1 ? rect(0, HOST_HEIGHT) : rect(i * CARD_HEIGHT - top, CARD_HEIGHT);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return Math.max(0, cards().indexOf(this)) * CARD_HEIGHT;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HOST_HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    const i = cards().indexOf(this);
    if (i !== -1) scrollTo(i * CARD_HEIGHT);
  };
  host().scrollTo = ((opts: ScrollToOptions) => scrollTo(opts.top ?? 0)) as typeof HTMLElement.prototype.scrollTo;
}

/** Answer file requests only when released, so tests control when loads finish. */
let releaseFiles: () => void;

async function openViewer(fileCount: number, holdFiles = false): Promise<void> {
  const diff = Array.from({ length: fileCount }, (_, i) =>
    [`diff --git a/f${i} b/f${i}`, `--- a/f${i}`, `+++ b/f${i}`, '@@ -1 +1 @@', '-a', '+b'].join('\n')
  ).join('\n');
  const released = new Promise<void>((resolve) => (releaseFiles = resolve));
  if (!holdFiles) releaseFiles();

  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/raw/')) await released;
    const body = url.endsWith('.diff')
      ? diff
      : url.includes('/raw/')
        ? 'text\n'
        : `<title>T</title>start_commit_oid=${'a'.repeat(40)}&end_commit_oid=${'b'.repeat(40)}`;
    const res = new Response(body, { headers: { 'content-type': 'text/plain' } });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  });
  // Report every card as visible, so all of them get queued
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: (entries: unknown[]) => void) {}
      observe(target: Element) {
        queueMicrotask(() => this.callback([{ isIntersecting: true, target }]));
      }
      disconnect() {}
    }
  );
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

  // Only the markup: the page's own stylesheet and script tags would try to load from disk
  document.body.innerHTML = viewerHtml.slice(viewerHtml.indexOf('<div id="app">'), viewerHtml.indexOf('<script'));
  stubLayout();
  window.history.replaceState(null, '', '/?url=' + encodeURIComponent('https://github.com/o/r/pull/1'));

  vi.resetModules();
  await import('../src/viewer/viewer');
  await vi.waitFor(() => expect(document.querySelectorAll('.stacked-card')).toHaveLength(fileCount));
  if (!holdFiles) await vi.waitFor(() => expect(pendingCards()).toBe(0));
  await tick(30);
}

// The app adds listeners to `window` and never removes them, so detach them between tests
let listeners: Parameters<typeof window.removeEventListener>[];
beforeEach(() => {
  localStorage.clear();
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

describe('F7 in stacked view', () => {
  it('visits every change in order and stops at the last one', async () => {
    await openViewer(4);
    const visited = [position()];
    for (let i = 0; i < 12; i++) {
      press('F7');
      await tick(30);
      visited.push(position());
    }
    const all = [0, 1, 2, 3].flatMap((f) => [1, 2, 3].map((c) => `f${f} ${c} / 3`));
    expect(visited).toEqual([...all, 'f3 3 / 3']);
  });

  it('follows the scroll position again once the user scrolls', async () => {
    await openViewer(6);
    press(']');
    press(']');
    await tick(30);
    expect(position()).toBe('f2 1 / 3');

    host().dispatchEvent(new Event('wheel', { bubbles: true }));
    host().scrollTo({ top: 0 });
    await tick(30);
    expect(position()).toBe('f0 1 / 3');
  });

  it('works while an editor that handles F7 itself has focus', async () => {
    await openViewer(2);
    const editor = document.createElement('div');
    document.querySelector('.stacked-editor-mount')!.append(editor);
    const monacoF7 = vi.fn((e: Event) => e.stopPropagation());
    editor.addEventListener('keydown', monacoF7);

    press('F7', editor);
    expect(position()).toBe('f0 2 / 3');
    press('F7', editor, { shiftKey: true });
    expect(position()).toBe('f0 1 / 3');
    expect(monacoF7).not.toHaveBeenCalled();
  });
});

describe('single-key shortcuts', () => {
  it('work after clicking a Viewed checkbox, but not while typing in the filter', async () => {
    await openViewer(2);
    const split = document.getElementById('btn-side-by-side')!;
    expect(split.textContent!.trim()).toBe('Split');
    press('s', document.querySelector('.file-check')!);
    expect(split.textContent).toBe('Inline');
    press('s', document.getElementById('file-filter')!);
    expect(split.textContent).toBe('Inline');
  });
});

describe('stacked loading', () => {
  it('still loads every file after switching views while loads are running', async () => {
    await openViewer(8, true);
    press('t');
    await tick();
    press('t');
    await tick(10);
    expect(pendingCards()).toBe(8);

    releaseFiles();
    await vi.waitFor(() => expect(pendingCards()).toBe(0));
  });
});
