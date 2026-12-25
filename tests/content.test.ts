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
});
