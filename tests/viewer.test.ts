// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import viewerHtml from '../src/viewer/viewer.html?raw';

// Runs the real viewer app against a stubbed Monaco and a fake GitHub.
const CHANGES_PER_FILE = 3;
const CARD_HEIGHT = 200;
const HOST_HEIGHT = 500;

/** Editors in creation order, to check which ones are still open. */
const editors = vi.hoisted(() => [] as { disposed: boolean }[]);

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
    DARK_THEME: 'dark',
    LIGHT_THEME: 'light',
    loadEditorFont: async () => {},
    monaco: {
      editor: {
        setTheme() {},
        createModel: () => disposable,
        createDiffEditor: () => {
          const original = codeEditor();
          const modified = codeEditor();
          const onDiff: (() => void)[] = [];
          const state = { disposed: false };
          editors.push(state);
          return {
            dispose: () => (state.disposed = true),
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
  document.getElementById('change-counter')!.textContent!.replace(/^Change (\d+) of (\d+)$/, '$1 / $2');
const pendingCards = () => document.querySelectorAll('.stacked-placeholder:not(.hidden)').length;

function press(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

/** Heights of cards that differ from CARD_HEIGHT, by index. */
let cardHeights: Record<number, number> = {};
let resizeCallbacks: (() => void)[] = [];

/** Grow a card, as happens when its file loads. */
function resizeCard(index: number, height: number): void {
  cardHeights[index] = height;
  resizeCallbacks.forEach((callback) => callback());
}

const cardTop = (index: number) =>
  document.querySelectorAll('.stacked-card')[index].getBoundingClientRect().top;

/** Lay cards out in a column and clamp scrolling, as the browser would. */
function stubLayout(): void {
  const cards = () => [...document.querySelectorAll<HTMLElement>('.stacked-card')];
  const heightOf = (i: number) => cardHeights[i] ?? CARD_HEIGHT;
  const topOf = (i: number) => Array.from({ length: i }, (_, n) => heightOf(n)).reduce((sum, h) => sum + h, 0);
  let top = 0;
  const scrollTo = (y: number) => {
    const max = Math.max(0, topOf(cards().length) - HOST_HEIGHT);
    top = Math.min(max, Math.max(0, y));
    host().dispatchEvent(new Event('scroll'));
  };
  const rect = (y: number, height: number) => ({ top: y, bottom: y + height }) as DOMRect;

  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const i = cards().indexOf(this);
    return i === -1 ? rect(0, HOST_HEIGHT) : rect(topOf(i) - top, heightOf(i));
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return topOf(Math.max(0, cards().indexOf(this)));
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HOST_HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    const i = cards().indexOf(this);
    if (i !== -1) scrollTo(topOf(i));
  };
  host().scrollTo = ((opts: ScrollToOptions) => scrollTo(opts.top ?? 0)) as typeof HTMLElement.prototype.scrollTo;
}

/** Answer file requests only when released, so tests control when loads finish. */
let releaseFiles: () => void;

async function openViewer(fileCount: number, holdFiles = false, startFile?: string): Promise<void> {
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
  );

  // Only the markup: the page's own stylesheet and script tags would try to load from disk
  document.body.innerHTML = viewerHtml.slice(viewerHtml.indexOf('<div id="app">'), viewerHtml.indexOf('<script'));
  stubLayout();
  window.history.replaceState(null, '', '/?url=' + encodeURIComponent('https://github.com/o/r/pull/1') + (startFile ? `&file=${startFile}` : ''));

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
  cardHeights = {};
  resizeCallbacks = [];
  editors.length = 0;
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
    const layout = () => document.querySelector('.segmented [aria-pressed="true"]')!.textContent;
    expect(layout()).toBe('Split');
    press('s', document.querySelector('.stacked-card .viewed-label input')!);
    expect(layout()).toBe('Inline');
    press('s', document.getElementById('file-filter')!);
    expect(layout()).toBe('Inline');
  });
});

describe('switching to one file', () => {
  // Monaco's shared hover helpers belong to the last editor created, and throw once it is disposed
  it.each([
    ['T', () => press('t')],
    ['Open alone', () => document.querySelector<HTMLElement>('.card-action:nth-child(2)')!.click()],
  ])('leaves the last created editor open (%s)', async (_name, switchView) => {
    await openViewer(3);
    switchView();
    await tick(10);
    expect(editors.at(-1)!.disposed).toBe(false);
    expect(editors.filter((e) => !e.disposed)).toHaveLength(1);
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

describe('View menu', () => {
  const menu = () => document.getElementById('view-menu')!;
  const isOpen = () => !menu().classList.contains('hidden');
  const open = () => document.getElementById('btn-view-menu')!.click();

  it('closes on Escape and on a click elsewhere, but not on a click inside', async () => {
    await openViewer(1);
    open();
    menu().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(isOpen()).toBe(true);
    press('Escape');
    expect(isOpen()).toBe(false);

    open();
    host().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(isOpen()).toBe(false);
  });

  it('shows which options are on, also when a shortcut changes them', async () => {
    await openViewer(1);
    const wrap = document.getElementById('btn-word-wrap')!;
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    press('w');
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('viewed files', () => {
  it('count toward the progress and are ticked in the file list', async () => {
    await openViewer(4);
    press('v');
    expect(document.getElementById('viewed-progress-text')!.textContent).toBe('1 of 4 viewed');
    expect(document.querySelectorAll('.file-item.viewed .file-tick')).toHaveLength(1);
    expect(document.querySelector('.stacked-card')!.classList.contains('collapsed-card')).toBe(true);
  });
});

describe('scroll position while files load', () => {
  it('keeps the requested file in place when files above it grow', async () => {
    await openViewer(8, false, 'f4');
    expect(cardTop(4)).toBe(0);
    resizeCard(1, 1500);
    expect(cardTop(4)).toBe(0);
    expect(position()).toBe('f4 1 / 3');
  });

  it('keeps a file picked in the list in place', async () => {
    await openViewer(8);
    document.querySelector<HTMLElement>('.file-item[data-filepath="f3"]')!.click();
    resizeCard(0, 900);
    expect(cardTop(3)).toBe(0);
  });

  it('leaves the position alone once the user has scrolled', async () => {
    await openViewer(8, false, 'f4');
    host().dispatchEvent(new Event('wheel', { bubbles: true }));
    host().scrollTo({ top: 100 });
    resizeCard(7, 1500);
    expect(cardTop(0)).toBe(-100);
  });
});
