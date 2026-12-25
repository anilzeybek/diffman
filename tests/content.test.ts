// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const runtime: { id?: string; sendMessage: ReturnType<typeof vi.fn> } = { sendMessage: vi.fn() };
const button = () => document.getElementById('gh-vscode-diff-btn')!;

beforeEach(async () => {
  vi.resetModules();
  document.body.innerHTML = '';
  runtime.id = 'abc';
  runtime.sendMessage.mockReset();
  vi.stubGlobal('chrome', { runtime });
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://github.com/o/r/pull/1');
  await import('../src/content/content');
});

describe('Diffman button on GitHub', () => {
  it('opens the viewer for the current page', () => {
    button().click();
    expect(runtime.sendMessage).toHaveBeenCalledWith({
      type: 'OPEN_DIFF_VIEWER',
      url: 'https://github.com/o/r/pull/1',
    });
  });

  it('asks for a refresh when the extension was updated, and refreshes on the next click', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    runtime.id = undefined;
    button().click();
    expect(button().textContent).toContain('Refresh to use Diffman');
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    button().click();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('replaces a cloned/foreign button without a live handler and removes the button on non-diff pages', async () => {
    const stale = button().cloneNode(true) as HTMLButtonElement;
    button().replaceWith(stale);
    document.body.appendChild(document.createElement('span'));
    await new Promise((r) => setTimeout(r, 30));

    button().click();
    expect(runtime.sendMessage).toHaveBeenCalledOnce();

    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      'https://github.com/o/r/issues/1'
    );
    window.dispatchEvent(new Event('turbo:load'));
    await new Promise((r) => setTimeout(r, 30));
    expect(document.getElementById('gh-vscode-diff-btn')).toBeNull();
  });

  it('mounts inline in Primer React PageHeader actions and upgrades from floating', async () => {
    expect(button().classList.contains('gh-vscode-diff-floating')).toBe(true);
    expect(button().querySelector('.diffman-mark')).not.toBeNull();

    const main = document.createElement('main');
    const actions = document.createElement('div');
    actions.setAttribute('data-component', 'PH_Actions');
    Object.defineProperty(actions, 'offsetParent', { configurable: true, get: () => document.body });
    main.appendChild(actions);
    document.body.appendChild(main);

    await new Promise((r) => setTimeout(r, 30));

    expect(button().parentElement).toBe(actions);
    expect(button().classList.contains('gh-vscode-diff-floating')).toBe(false);
    expect(button().classList.contains('diffman-size-md')).toBe(true);
  });

  it('mounts beside Browse files on commit pages when PageHeader actions are absent', async () => {
    vi.resetModules();
    document.body.innerHTML =
      '<main><div id="commit-actions"><a href="/o/r/tree/1234567">Browse files</a></div></main>';
    const actions = document.getElementById('commit-actions')!;
    const link = actions.querySelector('a')!;
    Object.defineProperty(actions, 'offsetParent', { configurable: true, get: () => document.body });
    Object.defineProperty(link, 'offsetParent', { configurable: true, get: () => document.body });

    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      'https://github.com/o/r/commit/1234567'
    );
    await import('../src/content/content');

    expect(button().parentElement).toBe(actions);
    expect(button().classList.contains('gh-vscode-diff-floating')).toBe(false);
  });
});
