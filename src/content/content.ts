import { parseGitHubUrl } from '../shared/urlParser';

const BUTTON_ID = 'gh-vscode-diff-btn';
const STYLE_ID = 'gh-vscode-diff-style';

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    #${BUTTON_ID} {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      font-size: 12px;
      font-weight: 600;
      line-height: 18px;
      color: #ffffff;
      background: #0e639c;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      text-decoration: none;
      vertical-align: middle;
      margin-left: 8px;
      transition: background 0.12s ease, transform 0.08s ease;
    }
    #${BUTTON_ID}:hover {
      background: #1177bb;
    }
    #${BUTTON_ID}:active {
      transform: translateY(0.5px);
    }
    #${BUTTON_ID}.gh-vscode-diff-floating {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 9999;
      margin-left: 0;
      padding: 8px 14px;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    }
  `;
  document.head.appendChild(style);
}

function createButton(floating: boolean): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.id = BUTTON_ID;
  btn.type = 'button';
  if (floating) {
    btn.classList.add('gh-vscode-diff-floating');
  }
  btn.title = 'Open the full-file diff in Diffman';
  btn.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M2 2.5A1.5 1.5 0 0 1 3.5 1h9A1.5 1.5 0 0 1 14 2.5v11a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13.5v-11Zm1.5 0v11h4v-11h-4Zm5.5 0v11h3.5v-11H9Z"/>
    </svg>
    <span>Diffman</span>
  `;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    // After the extension updates, tabs that were already open keep this old script, which can't reach it any more.
    // Ask before refreshing: the page may hold an unsent comment.
    if (!chrome.runtime?.id) {
      if (btn.dataset.outdated) {
        window.location.reload();
        return;
      }
      btn.dataset.outdated = 'true';
      btn.title = 'Diffman was updated. Click again to refresh this page.';
      btn.querySelector('span')!.textContent = 'Refresh to use Diffman';
      return;
    }
    void chrome.runtime.sendMessage({
      type: 'OPEN_DIFF_VIEWER',
      url: window.location.href,
    });
  });
  return btn;
}

function findAnchorContainer(): { container: Element; floating: boolean } {
  // Ordered selectors covering classic PR view, React PR view, Commit view, and Compare view
  const selectors = [
    '.gh-header-actions',
    '[data-testid="pull-request-header-actions"]',
    'nav[aria-label="Pull request tabs"]',
    '.tabnav-tabs',
    '[data-testid="commit-header-actions"]',
    '.commit-tease .d-flex',
    '.Subhead-actions',
  ];

  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el && el instanceof HTMLElement && el.offsetParent !== null) {
      return { container: el, floating: false };
    }
  }

  return { container: document.body, floating: true };
}

function syncButton(): void {
  const target = parseGitHubUrl(window.location.href);
  const existing = document.getElementById(BUTTON_ID);

  if (!target) {
    existing?.remove();
    return;
  }

  ensureStyles();
  const { container, floating } = findAnchorContainer();

  if (existing) {
    // If we previously fell back to floating, upgrade to inline once GitHub finishes rendering the header
    if (existing.classList.contains('gh-vscode-diff-floating') && !floating) {
      existing.classList.remove('gh-vscode-diff-floating');
      container.appendChild(existing);
    }
    return;
  }

  const btn = createButton(floating);
  container.appendChild(btn);
}

let scheduled = false;
function scheduleSync(): void {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    syncButton();
  });
}

// Initial injection
syncButton();

// Re-inject across GitHub's Turbo/SPA navigation & React DOM updates
window.addEventListener('turbo:load', scheduleSync);
window.addEventListener('turbo:render', scheduleSync);
window.addEventListener('pjax:end', scheduleSync);
window.addEventListener('popstate', scheduleSync);

const observer = new MutationObserver(scheduleSync);
observer.observe(document.documentElement, { childList: true, subtree: true });
