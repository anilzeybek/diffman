import { GitHubDiffClient } from '../shared/githubClient';
import { detectMonacoLanguage } from '../shared/languageMap';
import {
  DEFAULT_SETTINGS,
  type ChangedFile,
  type DiffSession,
  type FileContents,
  type FileStatus,
  type ViewerSettings,
  type ViewMode,
} from '../shared/types';
import { parseGitHubUrl } from '../shared/urlParser';
import { LoadQueue } from './loadQueue';
import { DARK_THEME, LIGHT_THEME, loadEditorFont, monaco } from './monacoSetup';
import './viewer.css';

const SETTINGS_KEY = 'gh_vscode_diff_settings_v2';
const MAX_CONCURRENT_STACKED_FETCHES = 6;
const MOUNT_FRAME_BUDGET_MS = 8;
const FOLD_ICON =
  '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 5H8.5" /><path class="fold-plus" d="M5 1.5V8.5" /></svg>';
/** Up to this width the file list starts hidden, whatever the saved setting. */
const NARROW_WIDTH = 860;
const IS_MAC = /mac/i.test(navigator.platform);
const TICK =
  '<svg class="file-tick" width="14" height="14" viewBox="0 0 14 14" role="img" aria-label="Viewed"><path d="M2.5 7.5 5.5 10.5 11.5 3.5" /></svg>';
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

interface StackedCardState {
  file: ChangedFile;
  cardEl: HTMLElement;
  bodyEl: HTMLElement;
  noticeEl: HTMLElement;
  placeholderEl: HTMLElement;
  mountEl: HTMLElement;
  toggleEl: HTMLButtonElement;
  viewedCheckbox: HTMLInputElement;
  collapsed: boolean;
  loadState: 'idle' | 'loading' | 'loaded';
  editor: monaco.editor.IStandaloneDiffEditor | null;
  origModel: monaco.editor.ITextModel | null;
  modModel: monaco.editor.ITextModel | null;
  disposables: monaco.IDisposable[];
  lastWidth: number;
  lastHeight: number;
  heightSyncRaf: number;
  isIntersecting: boolean;
  appliedOptionsVersion: number;
  appliedLayoutVersion: number;
}

interface PendingMount {
  card: StackedCardState;
  contents: FileContents;
  token: number;
}

class DiffViewerApp {
  private readonly client = new GitHubDiffClient();
  private settings: ViewerSettings = { ...DEFAULT_SETTINGS };
  private session: DiffSession | null = null;
  private sessionTotalAdd = 0;
  private sessionTotalDel = 0;
  private sessionFileByPath = new Map<string, ChangedFile>();
  private fileSearchText = new Map<string, string>();
  private filteredFiles: ChangedFile[] = [];
  private activeFile: ChangedFile | null = null;
  private viewedPaths = new Set<string>();
  /** Files collapsed in stacked mode; kept here so that a trip to single file mode doesn't reopen them */
  private collapsedPaths = new Set<string>();
  private sidebarItemsByPath = new Map<string, HTMLButtonElement>();
  private activeSidebarPath: string | null = null;

  // Single-file mode state
  private diffEditor: monaco.editor.IStandaloneDiffEditor | null = null;
  private currentOriginalModel: monaco.editor.ITextModel | null = null;
  private currentModifiedModel: monaco.editor.ITextModel | null = null;
  private currentChangeIndex = 0;
  private totalChanges = 0;
  private loadSeq = 0;

  // Stacked mode state
  private stackedCards = new Map<string, StackedCardState>();
  private visibleCards = new Set<StackedCardState>();
  private optionsVersion = 0;
  private layoutVersion = 0;
  private stackedObserver: IntersectionObserver | null = null;
  private stackedResizeObserver: ResizeObserver | null = null;
  private readonly stackedLoadQueue = new LoadQueue<{ card: StackedCardState; prioritize: boolean }>(
    MAX_CONCURRENT_STACKED_FETCHES,
    ({ card, prioritize }) => this.fetchStackedCardContents(card, this.stackedSessionToken, prioritize)
  );
  private pendingPriorityMounts: PendingMount[] = [];
  private pendingNormalMounts: PendingMount[] = [];
  private pendingNormalMountHead = 0;
  private mountRaf = 0;
  private relayoutRaf = 0;
  private stackedSessionToken = 0;
  /**
   * Where we last scrolled to (a file or change), until the user scrolls. While set:
   * - files changing height as they load don't move it, so it is computed afresh each time;
   * - scroll position doesn't pick the active file, since the target may not be topmost (e.g. the last file
   *   can't scroll that far).
   */
  private pinnedScrollTop: (() => number) | null = null;
  private stackedCardResizeObserver: ResizeObserver | null = null;

  // DOM refs
  private readonly prTitleEl = document.getElementById('pr-title')!;
  private readonly prSubtitleEl = document.getElementById('pr-subtitle')!;
  private readonly githubLinkEl = document.getElementById('github-link') as HTMLAnchorElement;
  private readonly sidebarEl = document.getElementById('sidebar')!;
  private readonly resizerEl = document.getElementById('resizer')!;
  private readonly fileFilterEl = document.getElementById('file-filter') as HTMLInputElement;
  private readonly fileSummaryEl = document.getElementById('file-summary')!;
  private readonly fileListEl = document.getElementById('file-list')!;
  private readonly fileBarEl = document.getElementById('file-bar')!;
  private readonly activeFilepathEl = document.getElementById('active-filepath')!;
  private readonly activeStatsEl = document.getElementById('active-stats')!;
  private readonly activeViewedEl = document.getElementById('active-viewed') as HTMLInputElement;
  private readonly noticeBannerEl = document.getElementById('notice-banner')!;
  private readonly editorHostEl = document.getElementById('editor-host')!;
  private readonly stackedHostEl = document.getElementById('stacked-host')!;
  private readonly emptyStateEl = document.getElementById('empty-state')!;
  private readonly changeNavEl = document.getElementById('change-nav')!;
  private readonly changeCounterEl = document.getElementById('change-counter')!;
  private readonly progressEl = document.getElementById('viewed-progress')!;
  private readonly progressBarEl = document.getElementById('viewed-progress-bar')!;
  private readonly progressTextEl = document.getElementById('viewed-progress-text')!;
  private readonly menuRootEl = document.getElementById('view-menu-root')!;
  private readonly menuEl = document.getElementById('view-menu')!;

  private readonly btnViewMenu = document.getElementById('btn-view-menu') as HTMLButtonElement;
  private readonly btnToggleSidebar = document.getElementById('toggle-sidebar') as HTMLButtonElement;
  private readonly btnPrevChange = document.getElementById('btn-prev-change') as HTMLButtonElement;
  private readonly btnNextChange = document.getElementById('btn-next-change') as HTMLButtonElement;
  private readonly btnStacked = document.getElementById('btn-stacked') as HTMLButtonElement;
  private readonly btnSingle = document.getElementById('btn-single') as HTMLButtonElement;
  private readonly btnCollapseAll = document.getElementById('btn-collapse-all') as HTMLButtonElement;
  private readonly collapseAllLabelEl = document.getElementById('collapse-all-label')!;
  private readonly btnSplit = document.getElementById('btn-split') as HTMLButtonElement;
  private readonly btnInline = document.getElementById('btn-inline') as HTMLButtonElement;
  private readonly btnWordWrap = document.getElementById('btn-word-wrap') as HTMLButtonElement;
  private readonly btnWhitespace = document.getElementById('btn-whitespace') as HTMLButtonElement;
  private readonly btnTheme = document.getElementById('btn-theme') as HTMLButtonElement;
  private readonly btnPrevFile = document.getElementById('btn-prev-file') as HTMLButtonElement;
  private readonly btnNextFile = document.getElementById('btn-next-file') as HTMLButtonElement;

  async init(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const sourceUrl = params.get('url');
    const initialFile = params.get('file');
    const target = sourceUrl ? parseGitHubUrl(sourceUrl) : null;

    // Kick off GitHub network fetch and font loading immediately in parallel with settings
    const sessionPromise = target ? this.client.loadSession(target) : null;
    sessionPromise?.catch(() => {});
    const fontPromise = loadEditorFont();

    await this.loadSettings();
    this.applyTheme();
    // Narrow windows need the width for code; the button beside the logo brings the list back
    this.sidebarEl.classList.toggle('collapsed', !this.settings.sidebarOpen || window.innerWidth <= NARROW_WIDTH);
    this.syncToolbarButtons();
    this.bindEvents();
    this.initSidebarResizer();

    if (!sourceUrl) {
      this.showSingleShell();
      this.showEmptyState(
        'Open a GitHub Pull Request, Commit, or Compare page and click "Diffman" (or the extension icon).'
      );
      this.prTitleEl.textContent = 'Diffman';
      this.githubLinkEl.style.display = 'none';
      return;
    }

    if (!target || !sessionPromise) {
      this.showSingleShell();
      this.showEmptyState(`Unsupported GitHub URL:\n${sourceUrl}`);
      this.prTitleEl.textContent = 'Unsupported URL';
      this.githubLinkEl.href = sourceUrl;
      return;
    }

    this.githubLinkEl.href = sourceUrl;
    this.showSingleShell();
    this.showEmptyState('Fetching diff from GitHub…');

    try {
      const [session] = await Promise.all([sessionPromise, fontPromise]);
      this.session = session;
      this.indexSessionFiles(session);
      this.loadViewedState();
      this.collapsedPaths = new Set(this.viewedPaths);
      this.renderHeader(session);
      this.filteredFiles = [...session.files];

      if (session.files.length === 0) {
        this.renderFileList();
        this.showEmptyState('No changed files found in this diff.');
        return;
      }

      const startFile =
        (initialFile && this.sessionFileByPath.get(initialFile)) ||
        session.files[0];
      this.activeFile = startFile;
      this.renderFileList();
      await this.activateCurrentViewMode(startFile);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showEmptyState(`Could not load diff:\n\n${msg}`);
      this.prTitleEl.textContent = 'Failed to load diff';
    }
  }

  private indexSessionFiles(session: DiffSession): void {
    this.sessionTotalAdd = 0;
    this.sessionTotalDel = 0;
    this.sessionFileByPath.clear();
    this.fileSearchText.clear();
    for (const file of session.files) {
      this.sessionTotalAdd += file.additions;
      this.sessionTotalDel += file.deletions;
      this.sessionFileByPath.set(file.displayPath, file);
      this.fileSearchText.set(
        file.displayPath,
        `${file.displayPath.toLowerCase()}\0${file.oldPath.toLowerCase()}`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // View Mode Switching (Stacked vs Single)
  // ---------------------------------------------------------------------------

  private showSingleShell(): void {
    this.fileBarEl.classList.remove('hidden');
    this.btnCollapseAll.classList.add('hidden');
    this.editorHostEl.classList.remove('hidden');
    this.stackedHostEl.classList.add('hidden');
  }

  private showStackedShell(): void {
    this.fileBarEl.classList.add('hidden');
    this.btnCollapseAll.classList.remove('hidden');
    this.noticeBannerEl.classList.add('hidden');
    this.editorHostEl.classList.add('hidden');
    this.stackedHostEl.classList.remove('hidden');
  }

  private setViewMode(mode: ViewMode, focusFile?: ChangedFile): void {
    if (this.settings.viewMode === mode) return;
    this.settings.viewMode = mode;
    this.syncToolbarButtons();
    void this.saveSettings();
    void this.activateCurrentViewMode(focusFile);
  }

  private async activateCurrentViewMode(focusFile?: ChangedFile): Promise<void> {
    if (!this.session || this.session.files.length === 0) return;
    const targetFile = focusFile ?? this.activeFile ?? this.filteredFiles[0] ?? this.session.files[0];

    if (this.settings.viewMode === 'stacked') {
      this.showStackedShell();
      this.buildStackedView(targetFile);
    } else {
      this.disposeStackedView();
      this.showSingleShell();
      this.recreateSingleDiffEditor();
      await this.selectSingleFile(targetFile);
    }
  }

  // ---------------------------------------------------------------------------
  // Single-File Monaco Diff Editor
  // ---------------------------------------------------------------------------

  /** Side by side, position already tells old from new; inline needs the +/- signs, and room for them. */
  private indicatorOptions(): monaco.editor.IDiffEditorOptions {
    const inline = !this.settings.renderSideBySide;
    return { renderIndicators: inline, lineDecorationsWidth: inline ? 26 : 14 };
  }

  /** Options that give both views the same look and disable unused rendering helpers. */
  private editorLook(): monaco.editor.IStandaloneDiffEditorConstructionOptions {
    return {
      fontFamily: "'Geist Mono Variable', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: this.settings.fontSize,
      lineHeight: 21,
      ...this.indicatorOptions(),
      renderMarginRevertIcon: false,
      renderLineHighlight: 'none',
      scrollBeyondLastLine: false,
      guides: { indentation: false },
      renderValidationDecorations: 'off',
    };
  }

  private buildSharedEditorOptions(): monaco.editor.IDiffEditorOptions {
    return {
      renderSideBySide: this.settings.renderSideBySide,
      ...this.indicatorOptions(),
      ignoreTrimWhitespace: this.settings.ignoreTrimWhitespace,
      wordWrap: this.settings.wordWrap ? 'on' : 'off',
      diffWordWrap: this.settings.wordWrap ? 'on' : 'off',
    };
  }

  private createSingleDiffEditor(): void {
    this.diffEditor = monaco.editor.createDiffEditor(this.editorHostEl, {
      theme: this.monacoThemeName(),
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      diffAlgorithm: 'advanced',
      ...this.buildSharedEditorOptions(),
      experimental: {
        showMoves: this.settings.showMoves,
      },
      ...this.editorLook(),
      hideUnchangedRegions: { enabled: false },
      minimap: { enabled: this.settings.minimap },
      stickyScroll: { enabled: true },
      // Room to scroll the last lines clear of the floating change navigator
      padding: { bottom: 80 },
      useInlineViewWhenSpaceIsLimited: false,
    });

    this.diffEditor.onDidUpdateDiff(() => {
      if (this.settings.viewMode !== 'single') return;
      const changes = this.diffEditor?.getLineChanges() ?? [];
      this.totalChanges = changes.length;
      if (this.totalChanges > 0) {
        this.currentChangeIndex = Math.min(this.currentChangeIndex, this.totalChanges - 1);
      } else {
        this.currentChangeIndex = 0;
      }
      this.updateChangeCounter();
    });
  }

  /**
   * Monaco keeps page-wide hover helpers that belong to the last editor created. Once the stacked editors are
   * disposed, those are dead, and drawing a "moved code" label would throw, so follow up with a new editor.
   */
  private recreateSingleDiffEditor(): void {
    this.diffEditor?.dispose();
    this.currentOriginalModel?.dispose();
    this.currentModifiedModel?.dispose();
    this.currentOriginalModel = null;
    this.currentModifiedModel = null;
    this.createSingleDiffEditor();
  }

  private async selectSingleFile(file: ChangedFile): Promise<void> {
    if (!this.session || !this.diffEditor) return;

    const seq = ++this.loadSeq;
    this.activeFile = file;
    this.currentChangeIndex = 0;

    renderFilePath(this.activeFilepathEl, file);
    renderFileStats(this.activeStatsEl, file);
    this.editorHostEl.classList.toggle('whole-file', isWholeFileChange(file));
    this.activeViewedEl.checked = this.viewedPaths.has(file.displayPath);

    this.highlightSidebarActiveItem(file.displayPath);
    this.setNotice(null);
    this.showEmptyState(`Loading ${file.displayPath}…`);

    const contents = await this.client.loadFileContents(this.session, file);
    if (seq !== this.loadSeq || this.settings.viewMode !== 'single') {
      return;
    }

    if (file.isBinary) {
      this.showEmptyState(`Binary file (${file.displayPath}) — preview not available.`);
      return;
    }

    if (contents.error) {
      this.setNotice(contents.error);
    }

    const lang = detectMonacoLanguage(file.displayPath);
    const oldModel = monaco.editor.createModel(contents.original, lang);
    const newModel = monaco.editor.createModel(contents.modified, lang);

    const prevOrig = this.currentOriginalModel;
    const prevMod = this.currentModifiedModel;
    this.currentOriginalModel = oldModel;
    this.currentModifiedModel = newModel;

    this.diffEditor.setModel({ original: oldModel, modified: newModel });
    prevOrig?.dispose();
    prevMod?.dispose();

    this.hideEmptyState();

    const disposable = this.diffEditor.onDidUpdateDiff(() => {
      disposable.dispose();
      const changes = this.diffEditor?.getLineChanges() ?? [];
      this.totalChanges = changes.length;
      this.currentChangeIndex = 0;
      this.updateChangeCounter();
      if (changes.length > 0) {
        const firstLine = Math.max(1, changes[0].modifiedStartLineNumber || changes[0].originalStartLineNumber);
        this.diffEditor?.getModifiedEditor().revealLineInCenter(firstLine);
      }
    });

    // Prefetch adjacent files in both directions so [ and ] navigation is instant
    const idx = this.filteredFiles.findIndex((f) => f.displayPath === file.displayPath);
    if (idx !== -1) {
      for (const neighborIdx of [idx + 1, idx - 1]) {
        const neighbor = this.filteredFiles[neighborIdx];
        if (neighbor && !neighbor.isBinary) {
          void this.client.loadFileContents(this.session, neighbor);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Stacked Multi-File Monaco Diff View
  // ---------------------------------------------------------------------------

  private buildStackedView(focusFile?: ChangedFile): void {
    if (!this.session) return;
    this.disposeStackedView();

    const token = ++this.stackedSessionToken;
    this.stackedHostEl.innerHTML = '';

    this.stackedObserver = new IntersectionObserver(
      (entries) => {
        if (token !== this.stackedSessionToken) return;
        let cardWidth = 0;
        for (const entry of entries) {
          const filePath = (entry.target as HTMLElement).dataset.filepath;
          if (!filePath) continue;
          const card = this.stackedCards.get(filePath);
          if (!card) continue;

          card.isIntersecting = entry.isIntersecting;
          if (entry.isIntersecting) {
            this.visibleCards.add(card);
            if (!card.collapsed && card.loadState === 'idle') {
              this.enqueueStackedCardLoad(card, token);
            } else if (card.editor && !card.collapsed && this.cardNeedsUpdate(card)) {
              if (!cardWidth) cardWidth = card.mountEl.clientWidth || this.stackedHostEl.clientWidth;
              this.flushCardPendingUpdates(card, cardWidth);
            }
          } else {
            this.visibleCards.delete(card);
          }
        }
      },
      {
        root: this.stackedHostEl,
        rootMargin: '900px 0px',
      }
    );

    // Runs before paint, so the pinned file doesn't visibly jump when files above it load
    this.stackedCardResizeObserver = new ResizeObserver(() => this.scrollToPinned('instant'));

    const visiblePaths = new Set(this.filteredFiles.map((f) => f.displayPath));
    const fragment = document.createDocumentFragment();

    for (const file of this.session.files) {
      const card = this.createStackedCard(file, token);
      if (!visiblePaths.has(file.displayPath)) {
        card.cardEl.classList.add('hidden');
      }
      this.stackedCards.set(file.displayPath, card);
      fragment.appendChild(card.cardEl);
      this.stackedObserver.observe(card.cardEl);
      this.stackedCardResizeObserver.observe(card.cardEl);
    }

    this.stackedHostEl.appendChild(fragment);
    this.syncCollapseAllButton();

    // Relayout visible stacked editors whenever container width changes (window or sidebar resize)
    let resizeRaf = 0;
    this.stackedResizeObserver = new ResizeObserver(() => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        this.relayoutVisibleStackedCards();
      });
    });
    this.stackedResizeObserver.observe(this.stackedHostEl);

    // Highlight active file card and scroll to focusFile if requested
    const startFile = focusFile ?? this.filteredFiles[0] ?? this.session.files[0];
    if (startFile) {
      this.setStackedActiveFile(startFile, false);
      const card = this.stackedCards.get(startFile.displayPath);
      if (card) {
        if (!card.collapsed) {
          this.enqueueStackedCardLoad(card, token, true);
        }
        if (focusFile && focusFile !== this.session.files[0]) {
          this.pinnedScrollTop = () => card.cardEl.offsetTop;
          requestAnimationFrame(() => this.scrollToPinned('instant'));
        }
      }
    }
  }

  private createStackedCard(file: ChangedFile, token: number): StackedCardState {
    const isViewed = this.viewedPaths.has(file.displayPath);
    const isCollapsed = this.collapsedPaths.has(file.displayPath);
    const cardEl = document.createElement('section');
    cardEl.className = 'stacked-card';
    cardEl.dataset.filepath = file.displayPath;
    if (isCollapsed) {
      cardEl.classList.add('collapsed-card');
    }

    const headerEl = document.createElement('div');
    headerEl.className = 'file-header';

    const leftEl = document.createElement('button');
    leftEl.type = 'button';
    leftEl.className = 'file-header-left';
    leftEl.title = 'Collapse or expand this file';
    leftEl.setAttribute('aria-expanded', String(!isCollapsed));

    const foldEl = document.createElement('span');
    foldEl.className = 'fold-icon';
    foldEl.innerHTML = FOLD_ICON;

    const pathEl = document.createElement('span');
    pathEl.className = 'file-path';
    renderFilePath(pathEl, file);

    const statsEl = document.createElement('span');
    statsEl.className = 'file-stats';
    renderFileStats(statsEl, file);

    leftEl.append(foldEl, pathEl, statsEl);

    const rightEl = document.createElement('div');
    rightEl.className = 'file-header-right';

    const viewedLabel = document.createElement('label');
    viewedLabel.className = 'viewed-label';
    viewedLabel.title = 'Mark as viewed (collapses file)';
    const viewedCheckbox = document.createElement('input');
    viewedCheckbox.type = 'checkbox';
    viewedCheckbox.checked = isViewed;
    const viewedText = document.createElement('span');
    viewedText.textContent = 'Viewed';
    viewedLabel.append(viewedCheckbox, viewedText);

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'quiet-btn card-action';
    focusBtn.textContent = 'Open full file';
    focusBtn.title = 'Show the whole file in single file mode';

    rightEl.append(focusBtn, viewedLabel);
    headerEl.append(leftEl, rightEl);

    const noticeEl = document.createElement('div');
    noticeEl.className = 'stacked-card-notice hidden';

    const bodyEl = document.createElement('div');
    bodyEl.className = 'stacked-card-body';

    const placeholderEl = document.createElement('div');
    placeholderEl.className = 'stacked-placeholder';
    placeholderEl.textContent = file.isBinary
      ? `Binary file (${file.displayPath}) — preview not available.`
      : 'Waiting to load…';

    const mountEl = document.createElement('div');
    mountEl.className = 'stacked-editor-mount hidden';
    mountEl.classList.toggle('whole-file', isWholeFileChange(file));

    bodyEl.append(placeholderEl, mountEl);
    cardEl.append(headerEl, noticeEl, bodyEl);

    const state: StackedCardState = {
      file,
      cardEl,
      bodyEl,
      noticeEl,
      placeholderEl,
      mountEl,
      toggleEl: leftEl,
      viewedCheckbox,
      collapsed: isCollapsed,
      loadState: 'idle',
      editor: null,
      origModel: null,
      modModel: null,
      disposables: [],
      lastWidth: 0,
      lastHeight: 0,
      heightSyncRaf: 0,
      isIntersecting: false,
      appliedOptionsVersion: this.optionsVersion,
      appliedLayoutVersion: this.layoutVersion,
    };

    leftEl.addEventListener('click', () => {
      this.setStackedActiveFile(file, true);
      this.holdInPlace(state, () => this.setCardCollapsed(state, !state.collapsed, token));
    });

    viewedCheckbox.addEventListener('change', () => {
      this.toggleViewed(file.displayPath, viewedCheckbox.checked);
    });

    focusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setViewMode('single', file);
    });

    cardEl.addEventListener('mousedown', () => {
      if (this.activeFile?.displayPath !== file.displayPath) {
        this.setStackedActiveFile(file, true);
      }
    });

    return state;
  }

  /** Update a card's collapsed state without loading or laying out its editor. */
  private markCardCollapsed(card: StackedCardState, collapsed: boolean): void {
    card.collapsed = collapsed;
    card.cardEl.classList.toggle('collapsed-card', collapsed);
    card.toggleEl.setAttribute('aria-expanded', String(!collapsed));
    if (collapsed) {
      this.collapsedPaths.add(card.file.displayPath);
    } else {
      this.collapsedPaths.delete(card.file.displayPath);
      // Height changes are ignored while collapsed, so measure again
      card.appliedLayoutVersion = -1;
    }
  }

  private setCardCollapsed(card: StackedCardState, collapsed: boolean, token: number): void {
    this.markCardCollapsed(card, collapsed);
    this.syncCollapseAllButton();
    this.refreshStackedChangeCounter();
    if (!collapsed) {
      if (card.loadState === 'idle') {
        this.enqueueStackedCardLoad(card, token, true);
      } else if (card.editor) {
        this.flushCardPendingUpdates(card);
        this.scheduleCardHeightSync(card, token);
      }
    }
  }

  private hasOpenCard(): boolean {
    return this.filteredFiles.some((f) => !this.collapsedPaths.has(f.displayPath));
  }

  /** Collapse every listed file, or expand them all once none is open. */
  private toggleAllCollapsed(): void {
    if (this.settings.viewMode !== 'stacked' || this.filteredFiles.length === 0) return;
    const collapsed = this.hasOpenCard();
    const active = this.activeFile && this.stackedCards.get(this.activeFile.displayPath);
    const markAll = () => {
      for (const file of this.filteredFiles) {
        const card = this.stackedCards.get(file.displayPath);
        if (card) this.markCardCollapsed(card, collapsed);
      }
    };
    if (active && !active.cardEl.classList.contains('hidden')) {
      this.holdInPlace(active, markAll);
    } else {
      markAll();
    }
    this.syncCollapseAllButton();
    this.refreshStackedChangeCounter();

    if (!collapsed) {
      // Observing again reports each card's new position, so only files still near the viewport load. Without
      // this, a card that stays in view gets no event and never loads.
      for (const card of this.visibleCards) {
        this.stackedObserver?.unobserve(card.cardEl);
        this.stackedObserver?.observe(card.cardEl);
      }
    }
  }

  private syncCollapseAllButton(): void {
    const allCollapsed = this.filteredFiles.length > 0 && !this.hasOpenCard();
    this.btnCollapseAll.classList.toggle('all-collapsed', allCollapsed);
    this.btnCollapseAll.disabled = this.filteredFiles.length === 0;
    const label = allCollapsed ? 'Expand all' : 'Collapse all';
    this.collapseAllLabelEl.textContent = label;
    // Narrow windows show only the icon
    this.btnCollapseAll.setAttribute('aria-label', label);
    this.btnCollapseAll.title = `${label} files (C)`;
  }

  /** Change card heights while the given active card's header stays where it is on screen. */
  private holdInPlace(card: StackedCardState, change: () => void): void {
    const offset = Math.max(0, card.cardEl.offsetTop - this.stackedHostEl.scrollTop);
    change();
    this.pinnedScrollTop = () => card.cardEl.offsetTop - offset;
    this.scrollToPinned('instant');
  }

  private enqueueStackedCardLoad(card: StackedCardState, token: number, prioritize = false): void {
    if (card.loadState !== 'idle' || token !== this.stackedSessionToken) return;

    if (card.file.isBinary) {
      card.loadState = 'loaded';
      return;
    }

    card.loadState = 'loading';
    card.placeholderEl.textContent = `Loading ${card.file.displayPath}…`;

    this.stackedLoadQueue.add({ card, prioritize }, prioritize);
  }

  private async fetchStackedCardContents(
    card: StackedCardState,
    token: number,
    prioritize: boolean
  ): Promise<void> {
    if (!this.session || token !== this.stackedSessionToken) return;

    const contents = await this.client.loadFileContents(this.session, card.file);
    if (token !== this.stackedSessionToken || this.settings.viewMode !== 'stacked') {
      return;
    }

    const job: PendingMount = { card, contents, token };
    if (prioritize) {
      this.pendingPriorityMounts.push(job);
    } else {
      this.pendingNormalMounts.push(job);
    }
    this.drainPendingMounts();
  }

  private dequeuePendingMount(): PendingMount | undefined {
    if (this.pendingPriorityMounts.length > 0) {
      return this.pendingPriorityMounts.pop();
    }
    if (this.pendingNormalMountHead < this.pendingNormalMounts.length) {
      const next = this.pendingNormalMounts[this.pendingNormalMountHead++];
      if (this.pendingNormalMountHead === this.pendingNormalMounts.length) {
        this.pendingNormalMounts.length = 0;
        this.pendingNormalMountHead = 0;
      } else if (
        this.pendingNormalMountHead > 64 &&
        this.pendingNormalMountHead * 2 >= this.pendingNormalMounts.length
      ) {
        this.pendingNormalMounts = this.pendingNormalMounts.slice(this.pendingNormalMountHead);
        this.pendingNormalMountHead = 0;
      }
      return next;
    }
    return undefined;
  }

  private hasPendingMounts(): boolean {
    return (
      this.pendingPriorityMounts.length > 0 ||
      this.pendingNormalMountHead < this.pendingNormalMounts.length
    );
  }

  private drainPendingMounts(): void {
    if (!this.hasPendingMounts()) return;

    const budgetEnd = performance.now() + MOUNT_FRAME_BUDGET_MS;

    while (true) {
      const next = this.dequeuePendingMount();
      if (!next) return;
      if (next.token !== this.stackedSessionToken || this.settings.viewMode !== 'stacked') {
        continue;
      }
      this.mountStackedCardEditor(next.card, next.contents, next.token);
      if (performance.now() >= budgetEnd && this.hasPendingMounts()) {
        if (!this.mountRaf) {
          this.mountRaf = requestAnimationFrame(() => {
            this.mountRaf = 0;
            this.drainPendingMounts();
          });
        }
        return;
      }
    }
  }

  private mountStackedCardEditor(card: StackedCardState, contents: FileContents, token: number): void {
    if (token !== this.stackedSessionToken || this.settings.viewMode !== 'stacked') {
      return;
    }

    if (contents.error) {
      card.noticeEl.textContent = contents.error;
      card.noticeEl.classList.remove('hidden');
    }

    card.placeholderEl.classList.add('hidden');
    card.mountEl.classList.remove('hidden');

    const editor = monaco.editor.createDiffEditor(card.mountEl, {
      theme: this.monacoThemeName(),
      readOnly: true,
      originalEditable: false,
      automaticLayout: false,
      diffAlgorithm: 'advanced',
      ...this.buildSharedEditorOptions(),
      experimental: {
        showMoves: this.settings.showMoves,
      },
      ...this.editorLook(),
      hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
      renderOverviewRuler: false,
      overviewRulerLanes: 0,
      useInlineViewWhenSpaceIsLimited: false,
    });

    // Crucial for smooth page scrolling in stacked mode: never trap wheel events inside editors
    const childScrollbarOpts: monaco.editor.IEditorOptions = {
      scrollbar: {
        vertical: 'hidden',
        horizontal: 'auto',
        alwaysConsumeMouseWheel: false,
        handleMouseWheel: false,
      },
      overviewRulerLanes: 0,
      scrollBeyondLastLine: false,
    };
    const origEditor = editor.getOriginalEditor();
    const modEditor = editor.getModifiedEditor();
    origEditor.updateOptions(childScrollbarOpts);
    modEditor.updateOptions(childScrollbarOpts);

    const lang = detectMonacoLanguage(card.file.displayPath);
    const origModel = monaco.editor.createModel(contents.original, lang);
    const modModel = monaco.editor.createModel(contents.modified, lang);

    card.editor = editor;
    card.origModel = origModel;
    card.modModel = modModel;
    card.loadState = 'loaded';
    card.appliedOptionsVersion = this.optionsVersion;
    card.appliedLayoutVersion = -1;

    const scheduleHeightSync = () => this.scheduleCardHeightSync(card, token);

    card.disposables.push(
      origEditor.onDidContentSizeChange(scheduleHeightSync),
      modEditor.onDidContentSizeChange(scheduleHeightSync),
      origEditor.onDidChangeHiddenAreas(scheduleHeightSync),
      modEditor.onDidChangeHiddenAreas(scheduleHeightSync),
      editor.onDidUpdateDiff(() => {
        scheduleHeightSync();
        if (this.activeFile?.displayPath === card.file.displayPath) {
          this.refreshStackedChangeCounter();
        }
      })
    );

    editor.setModel({ original: origModel, modified: modModel });
    this.syncStackedCardHeight(card, undefined, true);
  }

  private cardNeedsUpdate(card: StackedCardState): boolean {
    return (
      card.appliedOptionsVersion !== this.optionsVersion ||
      card.appliedLayoutVersion !== this.layoutVersion
    );
  }

  private scheduleCardHeightSync(card: StackedCardState, token: number): void {
    if (token !== this.stackedSessionToken || card.collapsed || card.heightSyncRaf) return;
    card.heightSyncRaf = requestAnimationFrame(() => {
      card.heightSyncRaf = 0;
      if (token !== this.stackedSessionToken || card.collapsed) return;
      this.syncStackedCardHeight(card);
    });
  }

  private flushCardPendingUpdates(card: StackedCardState, knownWidth?: number): void {
    if (!card.editor || card.collapsed || card.cardEl.classList.contains('hidden')) return;
    let forceLayout = false;
    if (card.appliedOptionsVersion !== this.optionsVersion) {
      card.appliedOptionsVersion = this.optionsVersion;
      card.editor.updateOptions(this.buildSharedEditorOptions());
      forceLayout = true;
    }
    if (forceLayout || card.appliedLayoutVersion !== this.layoutVersion) {
      this.syncStackedCardHeight(card, knownWidth, forceLayout);
    }
  }

  private syncStackedCardHeight(
    card: StackedCardState,
    knownWidth?: number,
    forceLayout = false
  ): void {
    if (!card.editor || card.collapsed) return;
    const width = knownWidth ?? (card.mountEl.clientWidth || this.stackedHostEl.clientWidth);
    if (width <= 0) return;

    const origH = card.editor.getOriginalEditor().getContentHeight();
    const modH = card.editor.getModifiedEditor().getContentHeight();
    const rawHeight = this.settings.renderSideBySide ? Math.max(origH, modH) : modH;
    const height = Math.max(60, Math.ceil(rawHeight) + 8);

    const sizeChanged = width !== card.lastWidth || height !== card.lastHeight;
    if (height !== card.lastHeight || card.mountEl.style.height !== `${height}px`) {
      card.lastHeight = height;
      card.mountEl.style.height = `${height}px`;
    }
    card.appliedLayoutVersion = this.layoutVersion;
    if (sizeChanged || forceLayout) {
      card.lastWidth = width;
      card.editor.layout({ width, height });
    }
  }

  private scheduleVisibleRelayout(forceLayout = false): void {
    if (forceLayout) this.forceRelayoutPending = true;
    if (this.relayoutRaf) return;
    this.relayoutRaf = requestAnimationFrame(() => {
      this.relayoutRaf = 0;
      const force = this.forceRelayoutPending;
      this.forceRelayoutPending = false;
      this.relayoutVisibleStackedCards(force);
    });
  }

  private forceRelayoutPending = false;

  private relayoutVisibleStackedCards(forceLayout = false): void {
    this.layoutVersion++;
    let sharedWidth = 0;
    for (const card of this.visibleCards) {
      if (!card.editor || card.collapsed || card.cardEl.classList.contains('hidden')) continue;
      if (!sharedWidth) {
        sharedWidth = card.mountEl.clientWidth || this.stackedHostEl.clientWidth;
      }
      this.syncStackedCardHeight(card, sharedWidth, forceLayout);
    }
  }

  private disposeStackedView(): void {
    this.stackedSessionToken++;
    this.stackedLoadQueue.clear();
    this.pendingPriorityMounts.length = 0;
    this.pendingNormalMounts.length = 0;
    this.pendingNormalMountHead = 0;
    this.forceRelayoutPending = false;
    if (this.mountRaf) {
      cancelAnimationFrame(this.mountRaf);
      this.mountRaf = 0;
    }
    if (this.relayoutRaf) {
      cancelAnimationFrame(this.relayoutRaf);
      this.relayoutRaf = 0;
    }
    this.stackedObserver?.disconnect();
    this.stackedObserver = null;
    this.stackedResizeObserver?.disconnect();
    this.stackedResizeObserver = null;
    this.stackedCardResizeObserver?.disconnect();
    this.stackedCardResizeObserver = null;
    this.pinnedScrollTop = null;
    this.visibleCards.clear();

    for (const card of this.stackedCards.values()) {
      if (card.heightSyncRaf) {
        cancelAnimationFrame(card.heightSyncRaf);
        card.heightSyncRaf = 0;
      }
      for (const d of card.disposables) {
        d.dispose();
      }
      card.editor?.dispose();
      card.origModel?.dispose();
      card.modModel?.dispose();
    }
    this.stackedCards.clear();
    this.stackedHostEl.innerHTML = '';
  }

  private setStackedActiveFile(file: ChangedFile, updateSidebar: boolean): void {
    const prevPath = this.activeFile?.displayPath;
    if (prevPath && prevPath !== file.displayPath) {
      this.stackedCards.get(prevPath)?.cardEl.classList.remove('active-card');
    }
    this.activeFile = file;
    this.stackedCards.get(file.displayPath)?.cardEl.classList.add('active-card');
    this.currentChangeIndex = 0;
    this.refreshStackedChangeCounter();

    if (updateSidebar) {
      this.highlightSidebarActiveItem(file.displayPath);
    }
  }

  private refreshStackedChangeCounter(): void {
    if (!this.activeFile) {
      this.totalChanges = 0;
      this.updateChangeCounter();
      return;
    }
    const card = this.stackedCards.get(this.activeFile.displayPath);
    const changes = card?.editor?.getLineChanges() ?? [];
    this.totalChanges = changes.length;
    if (this.totalChanges > 0) {
      this.currentChangeIndex = Math.min(this.currentChangeIndex, this.totalChanges - 1);
    } else {
      this.currentChangeIndex = 0;
    }
    this.updateChangeCounter();
  }

  private scrollToStackedFile(file: ChangedFile): void {
    const card = this.stackedCards.get(file.displayPath);
    if (!card) return;
    if (card.collapsed) {
      this.setCardCollapsed(card, false, this.stackedSessionToken);
    } else if (card.loadState === 'idle') {
      this.enqueueStackedCardLoad(card, this.stackedSessionToken, true);
    } else if (card.editor && this.cardNeedsUpdate(card)) {
      this.flushCardPendingUpdates(card);
    }
    this.setStackedActiveFile(file, true);
    this.pinnedScrollTop = () => card.cardEl.offsetTop;
    this.scrollToPinned('smooth');
  }

  private scrollToPinned(behavior: ScrollBehavior): void {
    if (!this.pinnedScrollTop || !this.activeFile) return;
    // Filtered out: it has no position to scroll to
    if (this.stackedCards.get(this.activeFile.displayPath)?.cardEl.classList.contains('hidden')) return;
    this.stackedHostEl.scrollTo({ top: Math.max(0, this.pinnedScrollTop()), behavior });
  }

  private syncActiveCardFromScroll(): void {
    if (this.pinnedScrollTop) return;
    const files = this.filteredFiles;
    if (this.settings.viewMode !== 'stacked' || files.length === 0) return;

    // Less than the height of a collapsed file, or the first of them would count as scrolled past
    const threshold = this.stackedHostEl.getBoundingClientRect().top + 20;

    // Cards in `filteredFiles` are visible and strictly ordered top-to-bottom, so binary search finds
    // the first card whose bottom extends past `threshold` in O(log N) layout reads.
    let lo = 0;
    let hi = files.length - 1;
    let bestFile: ChangedFile | null = null;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const file = files[mid];
      const card = this.stackedCards.get(file.displayPath);
      if (!card) break;
      const rect = card.cardEl.getBoundingClientRect();
      if (rect.bottom > threshold) {
        bestFile = file;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    if (bestFile && bestFile.displayPath !== this.activeFile?.displayPath) {
      this.setStackedActiveFile(bestFile, true);
    }
  }

  // ---------------------------------------------------------------------------
  // Shared Theme, Options, Navigation, Sidebar & Settings
  // ---------------------------------------------------------------------------

  private monacoThemeName(): string {
    return this.settings.theme === 'vs-dark' ? DARK_THEME : LIGHT_THEME;
  }

  private applyTheme(): void {
    document.body.dataset.theme = this.settings.theme;
    monaco.editor.setTheme(this.monacoThemeName());
  }

  private updateEditorOptions(): void {
    const sharedOpts = this.buildSharedEditorOptions();
    this.diffEditor?.updateOptions(sharedOpts);

    // Bump generation counters so off-screen cards pick up the new options lazily when they re-enter the viewport
    this.optionsVersion++;
    this.layoutVersion++;

    let needsVisibleRelayout = false;
    for (const card of this.visibleCards) {
      if (card.editor && !card.collapsed && !card.cardEl.classList.contains('hidden')) {
        card.appliedOptionsVersion = this.optionsVersion;
        card.editor.updateOptions(sharedOpts);
        needsVisibleRelayout = true;
      }
    }

    if (needsVisibleRelayout) {
      this.scheduleVisibleRelayout(true);
    }
  }

  private syncToolbarButtons(): void {
    const pressed: [HTMLButtonElement, boolean][] = [
      [this.btnSplit, this.settings.renderSideBySide],
      [this.btnInline, !this.settings.renderSideBySide],
      [this.btnStacked, this.settings.viewMode === 'stacked'],
      [this.btnSingle, this.settings.viewMode === 'single'],
      [this.btnWordWrap, this.settings.wordWrap],
      [this.btnWhitespace, this.settings.ignoreTrimWhitespace],
      [this.btnTheme, this.settings.theme === 'vs'],
    ];
    for (const [button, on] of pressed) button.setAttribute('aria-pressed', String(on));

    const sidebarOpen = this.isSidebarOpen();
    this.btnToggleSidebar.setAttribute('aria-expanded', String(sidebarOpen));
    this.btnToggleSidebar.title = `${sidebarOpen ? 'Hide' : 'Show'} file list (${IS_MAC ? '\u2318B' : 'Ctrl+B'})`;
  }

  private isSidebarOpen(): boolean {
    return !this.sidebarEl.classList.contains('collapsed');
  }

  private setSidebarOpen(open: boolean): void {
    if (open === this.isSidebarOpen()) return;
    // Hiding the focused element would drop keyboard focus to the page
    const hadFocus = this.sidebarEl.contains(document.activeElement);
    this.sidebarEl.classList.toggle('collapsed', !open);
    if (!open && hadFocus) this.btnToggleSidebar.focus();
    this.syncToolbarButtons();
    this.diffEditor?.layout();
    this.scheduleVisibleRelayout();
    // Narrow windows open and close the list all the time, which says nothing about wide ones
    if (window.innerWidth > NARROW_WIDTH) {
      this.settings.sidebarOpen = open;
      void this.saveSettings();
    }
  }

  private setMenuOpen(open: boolean): void {
    this.menuEl.classList.toggle('hidden', !open);
    this.btnViewMenu.setAttribute('aria-expanded', String(open));
  }

  private renderHeader(session: DiffSession): void {
    document.title = `${session.title} — Diffman`;
    this.prTitleEl.textContent = session.title;
    const shaInfo =
      session.baseSha && session.headSha
        ? ` · ${session.baseSha.slice(0, 7)} → ${session.headSha.slice(0, 7)}`
        : '';
    const refInfo =
      session.baseLabel && session.headLabel
        ? ` · ${session.baseLabel} ← ${session.headLabel}`
        : '';
    this.prSubtitleEl.textContent = `${session.subtitle}${refInfo}${shaInfo}`;
  }

  private applyFileFilter(): void {
    if (!this.session) return;
    const query = this.fileFilterEl.value.trim().toLowerCase();
    this.filteredFiles = query
      ? this.session.files.filter((f) => this.fileSearchText.get(f.displayPath)!.includes(query))
      : [...this.session.files];

    if (this.settings.viewMode === 'stacked') {
      const visible = new Set(this.filteredFiles.map((f) => f.displayPath));
      for (const [path, card] of this.stackedCards) {
        card.cardEl.classList.toggle('hidden', !visible.has(path));
      }
      this.syncCollapseAllButton();
      this.scheduleVisibleRelayout();
    }

    this.renderFileList();
  }

  private highlightSidebarActiveItem(activePath: string): void {
    if (this.activeSidebarPath && this.activeSidebarPath !== activePath) {
      const prevEl = this.sidebarItemsByPath.get(this.activeSidebarPath);
      if (prevEl) {
        prevEl.classList.remove('active');
        prevEl.setAttribute('aria-current', 'false');
      }
    }
    const nextEl = this.sidebarItemsByPath.get(activePath);
    if (nextEl) {
      nextEl.classList.add('active');
      nextEl.setAttribute('aria-current', 'true');
    }
    this.activeSidebarPath = activePath;
    this.updateFileNavButtons();
  }

  private updateViewedProgress(): void {
    if (!this.session) return;
    const { files } = this.session;
    let viewedCount = 0;
    for (let i = 0; i < files.length; i++) {
      if (this.viewedPaths.has(files[i].displayPath)) viewedCount++;
    }
    this.progressTextEl.textContent = `${viewedCount} of ${files.length} viewed`;
    this.progressBarEl.style.width = `${files.length ? (viewedCount / files.length) * 100 : 0}%`;
    this.progressEl.classList.toggle('hidden', files.length === 0);
    this.changeNavEl.classList.toggle('hidden', files.length === 0);
  }

  private updateSidebarViewedItem(filePath: string, viewed: boolean): void {
    const item = this.sidebarItemsByPath.get(filePath);
    if (item) {
      item.classList.toggle('viewed', viewed);
      item.querySelector('.file-tick')?.remove();
      item.querySelector('.file-stats')?.remove();
      if (viewed) {
        item.insertAdjacentHTML('beforeend', TICK);
      } else {
        const file = this.sessionFileByPath.get(filePath);
        if (file) {
          const stats = document.createElement('span');
          stats.className = 'file-stats';
          renderFileStats(stats, file);
          item.appendChild(stats);
        }
      }
    }
    this.updateViewedProgress();
  }

  private renderFileList(): void {
    if (!this.session) return;

    const { files } = this.session;
    const shown = this.filteredFiles.length;

    const count = shown === files.length ? `${shown}` : `${shown} of ${files.length}`;
    this.fileSummaryEl.innerHTML = `
      <span>${count} ${files.length === 1 ? 'file' : 'files'}</span>
      <span class="file-stats"><span class="stat-add">+${this.sessionTotalAdd}</span><span class="stat-del">\u2212${this.sessionTotalDel}</span></span>
    `;
    this.updateViewedProgress();

    // Rebuilding the list would drop keyboard focus from it
    const hadFocus = this.fileListEl.contains(document.activeElement);
    this.sidebarItemsByPath.clear();
    this.activeSidebarPath = this.activeFile?.displayPath ?? null;

    const fragment = document.createDocumentFragment();
    let focusTarget: HTMLButtonElement | null = null;

    // Files keep the diff's order, which [ ] and F7 follow, so a folder's heading can appear more than once
    let lastDir: string | null = null;
    for (const file of this.filteredFiles) {
      const { dir, name } = splitPath(file.displayPath);
      if (dir !== lastDir) {
        lastDir = dir;
        const heading = document.createElement('div');
        heading.className = 'file-group';
        heading.textContent = dir.replace(/\/$/, '') || 'Project root';
        heading.title = heading.textContent;
        fragment.appendChild(heading);
      }

      const active = this.activeFile?.displayPath === file.displayPath;
      const viewed = this.viewedPaths.has(file.displayPath);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'file-item';
      if (active) item.classList.add('active');
      if (viewed) item.classList.add('viewed');
      item.dataset.filepath = file.displayPath;
      item.title = file.displayPath;
      item.setAttribute('aria-current', String(active));

      const nameEl = document.createElement('span');
      nameEl.className = 'file-name';
      nameEl.textContent = name;
      item.appendChild(nameEl);

      const word = statusWord(file.status);
      if (word) {
        const wordEl = document.createElement('span');
        wordEl.className = `file-status ${file.status}`;
        wordEl.textContent = word;
        item.appendChild(wordEl);
      }

      if (viewed) {
        item.insertAdjacentHTML('beforeend', TICK);
      } else {
        const stats = document.createElement('span');
        stats.className = 'file-stats';
        renderFileStats(stats, file);
        item.appendChild(stats);
      }

      this.sidebarItemsByPath.set(file.displayPath, item);
      fragment.appendChild(item);
      if (hadFocus && active) focusTarget = item;
    }

    this.fileListEl.replaceChildren(fragment);
    if (focusTarget) focusTarget.focus({ preventScroll: true });

    this.updateFileNavButtons();
  }

  private goToChange(direction: 'next' | 'previous'): void {
    if (this.settings.viewMode === 'stacked') {
      this.goToStackedChange(direction);
      return;
    }

    if (!this.diffEditor) return;
    const changes = this.diffEditor.getLineChanges() ?? [];
    if (changes.length === 0) return;

    this.totalChanges = changes.length;
    if (direction === 'next') {
      this.currentChangeIndex = (this.currentChangeIndex + 1) % changes.length;
    } else {
      this.currentChangeIndex = (this.currentChangeIndex - 1 + changes.length) % changes.length;
    }

    const change = changes[this.currentChangeIndex];
    const line = Math.max(1, change.modifiedStartLineNumber || change.originalStartLineNumber);
    this.diffEditor.getModifiedEditor().revealLineInCenter(line);
    this.diffEditor.getModifiedEditor().setPosition({ lineNumber: line, column: 1 });
    this.updateChangeCounter();
  }

  private goToStackedChange(direction: 'next' | 'previous'): void {
    if (!this.activeFile) return;
    const card = this.stackedCards.get(this.activeFile.displayPath);
    if (card?.editor && this.cardNeedsUpdate(card)) {
      this.flushCardPendingUpdates(card);
    }
    // A collapsed file has nothing to scroll to, so move on to the next one
    const changes = (!card?.collapsed && card?.editor?.getLineChanges()) || [];

    if (changes.length === 0) {
      this.goToAdjacentFile(direction === 'next' ? 1 : -1);
      return;
    }

    const nextIdx = direction === 'next' ? this.currentChangeIndex + 1 : this.currentChangeIndex - 1;
    if (nextIdx >= changes.length) {
      this.goToAdjacentFile(1);
      return;
    }
    if (nextIdx < 0) {
      this.goToAdjacentFile(-1);
      return;
    }

    this.totalChanges = changes.length;
    this.currentChangeIndex = nextIdx;
    const change = changes[this.currentChangeIndex];
    const line = Math.max(1, change.modifiedStartLineNumber || change.originalStartLineNumber);

    const modEditor = card!.editor!.getModifiedEditor();
    this.pinnedScrollTop = () =>
      card!.cardEl.offsetTop +
      card!.mountEl.offsetTop +
      modEditor.getTopForLineNumber(line) -
      this.stackedHostEl.clientHeight / 3;
    this.scrollToPinned('smooth');
    modEditor.setPosition({ lineNumber: line, column: 1 });
    this.updateChangeCounter();
  }

  private goToAdjacentFile(delta: -1 | 1): void {
    if (!this.activeFile || this.filteredFiles.length === 0) return;
    const idx = this.filteredFiles.findIndex((f) => f.displayPath === this.activeFile?.displayPath);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < this.filteredFiles.length) {
      const nextFile = this.filteredFiles[nextIdx];
      if (this.settings.viewMode === 'stacked') {
        this.scrollToStackedFile(nextFile);
      } else {
        void this.selectSingleFile(nextFile);
      }
      this.sidebarItemsByPath.get(nextFile.displayPath)?.scrollIntoView({ block: 'nearest' });
    }
  }

  private updateChangeCounter(): void {
    const collapsed =
      this.settings.viewMode === 'stacked' &&
      !!this.activeFile &&
      this.collapsedPaths.has(this.activeFile.displayPath);
    if (collapsed) {
      this.changeCounterEl.textContent = 'File collapsed';
    } else {
      this.changeCounterEl.textContent =
        this.totalChanges === 0 ? 'No changes' : `Change ${this.currentChangeIndex + 1} of ${this.totalChanges}`;
    }
    const noFiles = this.filteredFiles.length === 0;
    this.btnPrevChange.disabled = this.settings.viewMode === 'single' ? this.totalChanges === 0 : noFiles;
    this.btnNextChange.disabled = this.settings.viewMode === 'single' ? this.totalChanges === 0 : noFiles;
  }

  private updateFileNavButtons(): void {
    const idx = this.activeFile
      ? this.filteredFiles.findIndex((f) => f.displayPath === this.activeFile?.displayPath)
      : -1;
    this.btnPrevFile.disabled = idx <= 0;
    this.btnNextFile.disabled = idx === -1 || idx >= this.filteredFiles.length - 1;
  }

  private toggleViewed(filePath: string, checked: boolean): void {
    if (checked) {
      this.viewedPaths.add(filePath);
    } else {
      this.viewedPaths.delete(filePath);
    }
    if (this.activeFile?.displayPath === filePath) {
      this.activeViewedEl.checked = checked;
    }
    const card = this.stackedCards.get(filePath);
    if (card) {
      card.viewedCheckbox.checked = checked;
      this.setStackedActiveFile(card.file, true);
      this.holdInPlace(card, () => this.setCardCollapsed(card, checked, this.stackedSessionToken));
    } else if (checked) {
      this.collapsedPaths.add(filePath);
    } else {
      this.collapsedPaths.delete(filePath);
    }
    this.saveViewedState();
    this.updateSidebarViewedItem(filePath, checked);
  }

  private viewedStorageKey(): string {
    return `gh_vscode_diff_viewed:${this.session?.target.sourceUrl ?? ''}`;
  }

  private loadViewedState(): void {
    try {
      const raw = localStorage.getItem(this.viewedStorageKey());
      if (raw) {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) {
          this.viewedPaths = new Set(parsed);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveViewedState(): void {
    try {
      localStorage.setItem(this.viewedStorageKey(), JSON.stringify([...this.viewedPaths]));
    } catch {
      // Ignore storage errors
    }
  }

  private showEmptyState(text: string): void {
    this.emptyStateEl.textContent = text;
    this.emptyStateEl.classList.remove('hidden');
  }

  private hideEmptyState(): void {
    this.emptyStateEl.classList.add('hidden');
  }

  private setNotice(text: string | null): void {
    if (!text) {
      this.noticeBannerEl.classList.add('hidden');
      this.noticeBannerEl.textContent = '';
    } else {
      this.noticeBannerEl.textContent = text;
      this.noticeBannerEl.classList.remove('hidden');
    }
  }

  private bindEvents(): void {
    // Delegated click handler for sidebar items (avoids attaching N closures per render)
    this.fileListEl.addEventListener('click', (e) => {
      const item = (e.target as Element | null)?.closest<HTMLButtonElement>('.file-item');
      const filePath = item?.dataset.filepath;
      if (!filePath) return;
      const file = this.sessionFileByPath.get(filePath);
      if (!file) return;
      if (this.settings.viewMode === 'stacked') {
        this.scrollToStackedFile(file);
      } else {
        void this.selectSingleFile(file);
      }
    });

    this.btnToggleSidebar.addEventListener('click', () => this.setSidebarOpen(!this.isSidebarOpen()));
    this.btnCollapseAll.addEventListener('click', () => this.toggleAllCollapsed());

    this.btnViewMenu.addEventListener('click', () => this.setMenuOpen(this.menuEl.classList.contains('hidden')));
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.menuRootEl.contains(e.target as Node)) this.setMenuOpen(false);
      },
      { capture: true }
    );

    this.btnPrevChange.addEventListener('click', () => this.goToChange('previous'));
    this.btnNextChange.addEventListener('click', () => this.goToChange('next'));

    this.btnStacked.addEventListener('click', () => this.setViewMode('stacked'));
    this.btnSingle.addEventListener('click', () => this.setViewMode('single'));

    this.btnSplit.addEventListener('click', () => this.setSideBySide(true));
    this.btnInline.addEventListener('click', () => this.setSideBySide(false));

    this.btnWordWrap.addEventListener('click', () => {
      this.settings.wordWrap = !this.settings.wordWrap;
      this.syncToolbarButtons();
      this.updateEditorOptions();
      void this.saveSettings();
    });

    this.btnWhitespace.addEventListener('click', () => {
      this.settings.ignoreTrimWhitespace = !this.settings.ignoreTrimWhitespace;
      this.syncToolbarButtons();
      this.updateEditorOptions();
      void this.saveSettings();
    });

    this.btnTheme.addEventListener('click', () => {
      this.settings.theme = this.settings.theme === 'vs-dark' ? 'vs' : 'vs-dark';
      this.applyTheme();
      this.syncToolbarButtons();
      void this.saveSettings();
    });

    this.btnPrevFile.addEventListener('click', () => this.goToAdjacentFile(-1));
    this.btnNextFile.addEventListener('click', () => this.goToAdjacentFile(1));

    this.activeViewedEl.addEventListener('change', () => {
      if (this.activeFile) {
        this.toggleViewed(this.activeFile.displayPath, this.activeViewedEl.checked);
      }
    });

    this.fileFilterEl.addEventListener('input', () => this.applyFileFilter());

    // Track visible file while scrolling in stacked mode
    let scrollRaf = 0;
    this.stackedHostEl.addEventListener(
      'scroll',
      () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          this.syncActiveCardFromScroll();
        });
      },
      { passive: true }
    );

    // The user is scrolling (wheel, touch, scrollbar or keyboard), so follow the scroll position again
    const unpinActiveFile = () => {
      this.pinnedScrollTop = null;
    };
    for (const type of ['wheel', 'touchmove', 'pointerdown'] as const) {
      this.stackedHostEl.addEventListener(type, unpinActiveFile, { capture: true, passive: true });
    }

    // Capture phase, so these reach us from the filter box and before a focused Monaco editor handles them
    window.addEventListener(
      'keydown',
      (e) => {
        if (SCROLL_KEYS.has(e.key)) unpinActiveFile();
        const onlyMod = e.metaKey === IS_MAC && e.ctrlKey === !IS_MAC && !e.altKey && !e.shiftKey;
        if (e.key.toLowerCase() === 'b' && onlyMod) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) this.setSidebarOpen(!this.isSidebarOpen());
          return;
        }
        if (e.key !== 'F7') return;
        e.preventDefault();
        e.stopPropagation();
        this.goToChange(e.shiftKey ? 'previous' : 'next');
      },
      { capture: true }
    );

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (isTextEntry(e.target)) {
        if (e.key === 'Escape') {
          this.fileFilterEl.blur();
        }
        return;
      }

      if (e.key === 'Escape' && !this.menuEl.classList.contains('hidden')) {
        this.setMenuOpen(false);
        this.btnViewMenu.focus();
      } else if (e.key === '/' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        this.setSidebarOpen(true);
        this.fileFilterEl.focus();
        this.fileFilterEl.select();
      } else if (e.key === '[') {
        this.goToAdjacentFile(-1);
      } else if (e.key === ']') {
        this.goToAdjacentFile(1);
      } else if (e.key === 't' && !e.metaKey && !e.ctrlKey) {
        this.setViewMode(this.settings.viewMode === 'stacked' ? 'single' : 'stacked');
      } else if (e.key === 'b' && !e.metaKey && !e.ctrlKey) {
        this.setSidebarOpen(!this.isSidebarOpen());
      } else if (e.key === 'c' && !e.metaKey && !e.ctrlKey) {
        this.toggleAllCollapsed();
      } else if (e.key === 's' && !e.metaKey && !e.ctrlKey) {
        this.setSideBySide(!this.settings.renderSideBySide);
      } else if (e.key === 'w' && !e.metaKey && !e.ctrlKey) {
        this.btnWordWrap.click();
      } else if (e.key === 'v' && !e.metaKey && !e.ctrlKey && this.activeFile) {
        this.toggleViewed(this.activeFile.displayPath, !this.viewedPaths.has(this.activeFile.displayPath));
      }
    });
  }

  private setSideBySide(sideBySide: boolean): void {
    if (this.settings.renderSideBySide === sideBySide) return;
    this.settings.renderSideBySide = sideBySide;
    this.syncToolbarButtons();
    this.updateEditorOptions();
    void this.saveSettings();
  }

  private initSidebarResizer(): void {
    let dragging = false;
    let pendingWidth = 0;
    let dragRaf = 0;

    this.resizerEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      this.resizerEl.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      pendingWidth = Math.max(180, Math.min(560, e.clientX));
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        this.sidebarEl.style.width = `${pendingWidth}px`;
        this.diffEditor?.layout();
        this.relayoutVisibleStackedCards(true);
      });
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      this.resizerEl.classList.remove('dragging');
      document.body.style.cursor = '';
      if (dragRaf) {
        cancelAnimationFrame(dragRaf);
        dragRaf = 0;
        this.sidebarEl.style.width = `${pendingWidth}px`;
        this.diffEditor?.layout();
        this.relayoutVisibleStackedCards(true);
      }
    });
  }

  private async loadSettings(): Promise<void> {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const result = await chrome.storage.local.get(SETTINGS_KEY);
        if (result[SETTINGS_KEY]) {
          this.settings = { ...DEFAULT_SETTINGS, ...(result[SETTINGS_KEY] as Partial<ViewerSettings>) };
          return;
        }
      }
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        this.settings = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<ViewerSettings>) };
      }
    } catch {
      this.settings = { ...DEFAULT_SETTINGS };
    }
  }

  private async saveSettings(): Promise<void> {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [SETTINGS_KEY]: this.settings });
      } else {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
      }
    } catch {
      // Ignore storage errors
    }
  }
}

/** Whether typing in this element enters text (unlike a focused checkbox, where shortcuts should still work). */
function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return target.type !== 'checkbox';
  return target instanceof HTMLTextAreaElement;
}

/** What happened to the file, or '' for a plain edit, which needs no label. */
function statusWord(status: FileStatus): string {
  switch (status) {
    case 'added':
      return 'new';
    case 'deleted':
      return 'deleted';
    case 'renamed':
      return 'renamed';
    case 'modified':
      return '';
  }
}

/** Every line of a new or deleted file changed, so highlighting single words would say nothing. */
function isWholeFileChange(file: ChangedFile): boolean {
  return file.status === 'added' || file.status === 'deleted';
}

/** Split a path into its folder (with the trailing slash) and file name. */
function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf('/') + 1;
  return { dir: path.slice(0, cut), name: path.slice(cut) };
}

/** Show a path with the file name emphasized, plus the old path or status where that matters. */
function renderFilePath(el: HTMLElement, file: ChangedFile): void {
  const { dir, name } = splitPath(file.displayPath);
  const renamed = file.status === 'renamed' && file.oldPath !== file.newPath;
  const nameEl = document.createElement('strong');
  nameEl.textContent = name;
  el.replaceChildren(renamed ? `${file.oldPath} → ${dir}` : dir, nameEl);
  el.title = file.displayPath;

  const word = statusWord(file.status);
  if (word) {
    const wordEl = document.createElement('span');
    wordEl.className = `file-status ${file.status}`;
    wordEl.textContent = word;
    el.append(wordEl);
  }
}

function renderFileStats(el: HTMLElement, file: ChangedFile): void {
  el.replaceChildren();
  const add = (className: string, text: string) => {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    el.append(span);
  };
  if (file.isBinary) add('', 'Binary');
  if (file.additions > 0) add('stat-add', `+${file.additions}`);
  if (file.deletions > 0) add('stat-del', `\u2212${file.deletions}`);
}

const app = new DiffViewerApp();
void app.init();
