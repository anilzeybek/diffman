import { parseGitHubUrl } from '../shared/urlParser';

const CONTEXT_MENU_ID = 'open-in-gh-vscode-diff';

function openViewerTab(sourceUrl: string, openerTab?: chrome.tabs.Tab, filePath?: string): void {
  const viewerUrl = new URL(chrome.runtime.getURL('viewer.html'));
  viewerUrl.searchParams.set('url', sourceUrl);
  if (filePath) {
    viewerUrl.searchParams.set('file', filePath);
  }

  const createProps: chrome.tabs.CreateProperties = {
    url: viewerUrl.toString(),
    active: true,
  };

  if (openerTab?.index !== undefined) {
    createProps.index = openerTab.index + 1;
  }
  if (openerTab?.windowId !== undefined) {
    createProps.windowId = openerTab.windowId;
  }

  void chrome.tabs.create(createProps);
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Open in VS Code Diff',
      contexts: ['link'],
      targetUrlPatterns: [
        'https://github.com/*/*/pull/*',
        'https://github.com/*/*/commit/*',
        'https://github.com/*/*/compare/*',
      ],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CONTEXT_MENU_ID && info.linkUrl) {
    if (parseGitHubUrl(info.linkUrl)) {
      openViewerTab(info.linkUrl, tab);
    }
  }
});

chrome.action.onClicked.addListener((tab) => {
  const url = tab.url ?? '';
  if (parseGitHubUrl(url)) {
    openViewerTab(url, tab);
  } else {
    void chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'OPEN_DIFF_VIEWER' && typeof message.url === 'string') {
    openViewerTab(message.url, sender.tab, typeof message.file === 'string' ? message.file : undefined);
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
