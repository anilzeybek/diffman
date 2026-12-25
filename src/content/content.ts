import { parseGitHubUrl } from '../shared/urlParser';

const BUTTON_ID = 'gh-vscode-diff-btn';
const STYLE_ID = 'gh-vscode-diff-style';

type AnchorSize = 'sm' | 'md';

interface AnchorMatch {
  container: Element;
  floating: boolean;
  size: AnchorSize;
}

const ANCHOR_SELECTORS: ReadonlyArray<{ selector: string; size: AnchorSize }> = [
  { selector: '.gh-header-actions', size: 'sm' },
  { selector: '[data-testid="pull-request-header-actions"]', size: 'md' },
  { selector: '[data-testid="commit-header-actions"]', size: 'md' },
  { selector: 'main [data-component="PageHeader.Actions"]', size: 'md' },
  { selector: 'main [data-component="PH_Actions"]', size: 'md' },
  { selector: 'main [class*="PageHeader-Actions"]', size: 'md' },
  { selector: '[data-component="PageHeader.Actions"]', size: 'md' },
  { selector: '[data-component="PH_Actions"]', size: 'md' },
  { selector: 'nav[aria-label="Pull request tabs"]', size: 'sm' },
  { selector: '.tabnav-tabs', size: 'sm' },
  { selector: '.commit-tease .d-flex', size: 'sm' },
  { selector: '.Subhead-actions', size: 'sm' },
];

const MAX_FLOATING_UPGRADE_ATTEMPTS = 20;

let lastHref = '';
let lastTargetKind: 'pull' | 'commit' | 'compare' | null = null;
let mountedButton: HTMLButtonElement | null = null;
let mountedFloating = false;
let floatingUpgradeAttempts = 0;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    #${BUTTON_ID} {
      --dm-bg: var(--button-default-bgColor-rest, var(--bgColor-muted, #f6f8fa));
      --dm-bg-hover: var(--button-default-bgColor-hover, var(--bgColor-neutral-muted, #eff2f5));
      --dm-bg-active: var(--button-default-bgColor-active, #e6eaef);
      --dm-border: var(--button-default-borderColor-rest, var(--borderColor-default, rgba(31, 35, 40, 0.15)));
      --dm-border-hover: color-mix(in srgb, #5e8e42 45%, var(--dm-border));
      --dm-fg: var(--button-default-fgColor-rest, var(--fgColor-default, #1f2328));
      --dm-muted: var(--fgColor-muted, #59636e);
      --dm-shadow: var(--button-default-shadow-resting, 0 1px 0 rgba(31, 35, 40, 0.04));
      --dm-float-bg: color-mix(in srgb, var(--overlay-bgColor, var(--bgColor-default, #ffffff)) 92%, transparent);
      --dm-float-bg-hover: var(--overlay-bgColor, var(--bgColor-default, #ffffff));
      --dm-float-border: var(--borderColor-default, rgba(31, 35, 40, 0.14));
      --dm-float-shadow: 0 1px 2px rgba(0, 0, 0, 0.06), 0 8px 24px rgba(0, 0, 0, 0.12);
      --dm-float-shadow-hover: 0 2px 4px rgba(0, 0, 0, 0.08), 0 12px 28px rgba(0, 0, 0, 0.16);

      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 28px;
      padding: 0 10px;
      margin: 0;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      letter-spacing: -0.01em;
      color: var(--dm-fg);
      background: var(--dm-bg);
      border: 1px solid var(--dm-border);
      border-radius: 6px;
      box-shadow: var(--dm-shadow);
      cursor: pointer;
      white-space: nowrap;
      text-decoration: none;
      vertical-align: middle;
      user-select: none;
      -webkit-font-smoothing: antialiased;
      transition:
        background-color 0.12s ease,
        border-color 0.12s ease,
        box-shadow 0.12s ease,
        transform 0.08s ease;
    }
    :root[data-color-mode="dark"] #${BUTTON_ID} {
      --dm-bg: var(--button-default-bgColor-rest, var(--bgColor-muted, #212830));
      --dm-bg-hover: var(--button-default-bgColor-hover, var(--bgColor-neutral-muted, #262c36));
      --dm-bg-active: var(--button-default-bgColor-active, #2a313c);
      --dm-border: var(--button-default-borderColor-rest, var(--borderColor-default, #3d444d));
      --dm-fg: var(--button-default-fgColor-rest, var(--fgColor-default, #f0f6fc));
      --dm-muted: var(--fgColor-muted, #9198a1);
      --dm-shadow: var(--button-default-shadow-resting, 0 0 transparent);
      --dm-float-bg: color-mix(in srgb, var(--overlay-bgColor, var(--bgColor-default, #1b1e1c)) 92%, transparent);
      --dm-float-bg-hover: var(--overlay-bgColor, var(--bgColor-default, #222624));
      --dm-float-border: var(--borderColor-default, rgba(236, 238, 234, 0.14));
      --dm-float-shadow: 0 2px 6px rgba(0, 0, 0, 0.3), 0 12px 32px rgba(0, 0, 0, 0.45);
      --dm-float-shadow-hover: 0 3px 8px rgba(0, 0, 0, 0.35), 0 14px 36px rgba(0, 0, 0, 0.52);
    }
    @media (prefers-color-scheme: dark) {
      :root[data-color-mode="auto"] #${BUTTON_ID},
      :root:not([data-color-mode]) #${BUTTON_ID} {
        --dm-bg: var(--button-default-bgColor-rest, var(--bgColor-muted, #212830));
        --dm-bg-hover: var(--button-default-bgColor-hover, var(--bgColor-neutral-muted, #262c36));
        --dm-bg-active: var(--button-default-bgColor-active, #2a313c);
        --dm-border: var(--button-default-borderColor-rest, var(--borderColor-default, #3d444d));
        --dm-fg: var(--button-default-fgColor-rest, var(--fgColor-default, #f0f6fc));
        --dm-muted: var(--fgColor-muted, #9198a1);
        --dm-shadow: var(--button-default-shadow-resting, 0 0 transparent);
        --dm-float-bg: color-mix(in srgb, var(--overlay-bgColor, var(--bgColor-default, #1b1e1c)) 92%, transparent);
        --dm-float-bg-hover: var(--overlay-bgColor, var(--bgColor-default, #222624));
        --dm-float-border: var(--borderColor-default, rgba(236, 238, 234, 0.14));
        --dm-float-shadow: 0 2px 6px rgba(0, 0, 0, 0.3), 0 12px 32px rgba(0, 0, 0, 0.45);
        --dm-float-shadow-hover: 0 3px 8px rgba(0, 0, 0, 0.35), 0 14px 36px rgba(0, 0, 0, 0.52);
      }
    }
    #${BUTTON_ID}.diffman-size-md {
      height: 32px;
      padding: 0 12px;
      font-size: 13px;
      gap: 7px;
    }
    #${BUTTON_ID}.diffman-needs-gap {
      margin-left: 8px;
    }
    #${BUTTON_ID}:hover {
      background: var(--dm-bg-hover);
      border-color: var(--dm-border-hover);
    }
    #${BUTTON_ID}:active {
      background: var(--dm-bg-active);
      transform: translateY(0.5px);
    }
    #${BUTTON_ID}:focus-visible {
      outline: 2px solid #5e8e42;
      outline-offset: 2px;
    }
    #${BUTTON_ID} .diffman-mark {
      flex: none;
      display: block;
      width: 15px;
      height: 15px;
      border-radius: 3.5px;
    }
    #${BUTTON_ID}.diffman-size-md .diffman-mark {
      width: 16px;
      height: 16px;
      border-radius: 4px;
    }
    #${BUTTON_ID} .diffman-arrow {
      flex: none;
      display: block;
      color: var(--dm-muted);
      opacity: 0.7;
      transition: transform 0.14s ease, opacity 0.14s ease, color 0.14s ease;
    }
    #${BUTTON_ID}:hover .diffman-arrow {
      opacity: 1;
      color: var(--dm-fg);
      transform: translate(1px, -1px);
    }
    #${BUTTON_ID}[data-outdated="true"] {
      border-color: color-mix(in srgb, #d4a72c 55%, var(--dm-border));
    }
    #${BUTTON_ID}[data-outdated="true"] .diffman-arrow {
      display: none;
    }
    #${BUTTON_ID}.gh-vscode-diff-floating {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 9999;
      margin-left: 0;
      height: 36px;
      padding: 0 14px 0 10px;
      gap: 8px;
      font-size: 13px;
      border-radius: 999px;
      background: var(--dm-float-bg);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-color: var(--dm-float-border);
      box-shadow: var(--dm-float-shadow);
    }
    #${BUTTON_ID}.gh-vscode-diff-floating .diffman-mark {
      width: 18px;
      height: 18px;
      border-radius: 4.5px;
    }
    #${BUTTON_ID}.gh-vscode-diff-floating:hover {
      background: var(--dm-float-bg-hover);
      border-color: var(--dm-border-hover);
      box-shadow: var(--dm-float-shadow-hover);
      transform: translateX(-50%) translateY(-1px);
    }
    #${BUTTON_ID}.gh-vscode-diff-floating:active {
      transform: translateX(-50%) translateY(0);
    }
  `;
  document.head.appendChild(style);
}

function createButton(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.id = BUTTON_ID;
  btn.type = 'button';
  btn.title = 'Open the full-file diff in Diffman';
  btn.innerHTML = `
    <svg class="diffman-mark" width="16" height="16" viewBox="10 10 108 108" fill="none" aria-hidden="true">
      <defs>
        <clipPath id="diffman-btn-clip">
          <rect x="10" y="10" width="108" height="108" rx="26"/>
        </clipPath>
        <linearGradient id="diffman-btn-moss" x1="10" y1="10" x2="76" y2="118" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#4F7A3A"/>
          <stop offset="100%" stop-color="#3B612A"/>
        </linearGradient>
        <linearGradient id="diffman-btn-sage" x1="52" y1="10" x2="118" y2="118" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#78AB58"/>
          <stop offset="100%" stop-color="#5E8E42"/>
        </linearGradient>
      </defs>
      <g clip-path="url(#diffman-btn-clip)">
        <polygon fill="url(#diffman-btn-moss)" points="10,10 48,10 48,64 80,64 80,118 10,118"/>
        <polygon fill="url(#diffman-btn-sage)" points="48,10 118,10 118,118 80,118 80,64 48,64"/>
        <path d="M48 10 L48 64 L80 64 L80 118" fill="none" stroke="#F7F8F0" stroke-width="16" stroke-linejoin="miter"/>
      </g>
    </svg>
    <span>Diffman</span>
    <svg class="diffman-arrow" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4"/>
    </svg>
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

function isVisibleElement(el: Element | null): el is HTMLElement {
  return Boolean(el && el instanceof HTMLElement && el.offsetParent !== null);
}

function findCommitBrowseFilesParent(): HTMLElement | null {
  const links = document.querySelectorAll('main a[href*="/tree/"]');
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    if (!isVisibleElement(link)) continue;
    const text = link.textContent?.trim() ?? '';
    const label = link.getAttribute('aria-label') ?? '';
    if (!text.includes('Browse files') && !label.includes('Browse')) continue;
    const parent = link.parentElement;
    if (isVisibleElement(parent)) {
      return parent;
    }
  }
  return null;
}

function findAnchorContainer(): AnchorMatch {
  // Ordered selectors covering classic PR view, Primer React PR/Commit views, and Compare view
  for (let i = 0; i < ANCHOR_SELECTORS.length; i++) {
    const { selector, size } = ANCHOR_SELECTORS[i];
    const el = document.querySelector(selector);
    if (isVisibleElement(el)) {
      return { container: el, floating: false, size };
    }
  }

  if (lastTargetKind === 'commit') {
    const browseParent = findCommitBrowseFilesParent();
    if (browseParent) {
      return { container: browseParent, floating: false, size: 'md' };
    }
  }

  return { container: document.body, floating: true, size: 'md' };
}

function containerHasGap(container: Element): boolean {
  if (typeof window.getComputedStyle !== 'function') return false;
  const cs = window.getComputedStyle(container);
  const gap = Number.parseFloat(cs.columnGap || cs.gap || '0');
  return Number.isFinite(gap) && gap > 0;
}

function mountButton(btn: HTMLButtonElement, anchor: AnchorMatch): void {
  btn.classList.toggle('gh-vscode-diff-floating', anchor.floating);
  btn.classList.toggle('diffman-size-md', !anchor.floating && anchor.size === 'md');
  btn.classList.toggle('diffman-needs-gap', !anchor.floating && !containerHasGap(anchor.container));
  anchor.container.appendChild(btn);
}

function syncButton(): void {
  const href = window.location.href;
  if (href !== lastHref) {
    lastHref = href;
    lastTargetKind = parseGitHubUrl(href)?.kind ?? null;
    floatingUpgradeAttempts = 0;
  }

  const existingEl = mountedButton?.isConnected ? mountedButton : document.getElementById(BUTTON_ID);
  // Replace foreign buttons (e.g. cloned from a Turbo snapshot or left by an old extension instance)
  // so the click handler is guaranteed to be live.
  if (existingEl && existingEl !== mountedButton) {
    existingEl.remove();
  }
  const existing = existingEl === mountedButton ? mountedButton : null;

  if (!lastTargetKind) {
    existing?.remove();
    mountedButton = null;
    mountedFloating = false;
    return;
  }

  // Already mounted inline in the header: skip DOM queries and offsetParent layout reads
  if (existing && !mountedFloating) {
    return;
  }

  ensureStyles();
  const anchor = findAnchorContainer();

  if (existing) {
    // If we previously fell back to floating, upgrade to inline once GitHub finishes rendering the header
    if (!anchor.floating) {
      mountButton(existing, anchor);
      floatingUpgradeAttempts = 0;
    } else {
      floatingUpgradeAttempts++;
    }
    mountedFloating = anchor.floating;
    return;
  }

  const btn = createButton();
  mountButton(btn, anchor);
  mountedButton = btn;
  mountedFloating = anchor.floating;
  floatingUpgradeAttempts = anchor.floating ? 1 : 0;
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

function onNavigationEvent(): void {
  floatingUpgradeAttempts = 0;
  scheduleSync();
}

function onDomMutation(): void {
  // O(1) fast path: skip rAF and DOM queries while URL is unchanged and button state is settled
  if (window.location.href === lastHref) {
    if (!lastTargetKind) return;
    if (mountedButton?.isConnected) {
      if (!mountedFloating) return;
      if (floatingUpgradeAttempts >= MAX_FLOATING_UPGRADE_ATTEMPTS) return;
    }
  }
  scheduleSync();
}

// Initial injection
syncButton();

// Re-inject across GitHub's Turbo/SPA navigation & React DOM updates
window.addEventListener('turbo:load', onNavigationEvent);
window.addEventListener('turbo:render', onNavigationEvent);
window.addEventListener('pjax:end', onNavigationEvent);
window.addEventListener('popstate', onNavigationEvent);

const observer = new MutationObserver(onDomMutation);
observer.observe(document.documentElement, { childList: true, subtree: true });
