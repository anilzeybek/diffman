import { GitHubDiffClient } from '../shared/githubClient';
import { detectMonacoLanguage } from '../shared/languageMap';
import {
  DEFAULT_SETTINGS,
  type ChangedFile,
  type DiffSession,
  type FileStatus,
  type ViewerSettings,
} from '../shared/types';
import { parseGitHubUrl } from '../shared/urlParser';
import { LoadQueue } from './loadQueue';
import { monaco } from './monacoSetup';
import './viewer.css';

const SETTINGS_KEY = 'gh_vscode_diff_settings_v2';
const MAX_CONCURRENT_STACKED_LOADS = 3;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

interface StackedCardState {
  file: ChangedFile;
  cardEl: HTMLElement;
  bodyEl: HTMLElement;
  noticeEl: HTMLElement;
  placeholderEl: HTMLElement;
  mountEl: HTMLElement;
  viewedCheckbox: HTMLInputElement;
  fullFileBtn: HTMLButtonElement;
  collapsed: boolean;
  /** Optional per-card override for hideUnchangedRegions (null = follow global setting) */
  hideUnchangedOverride: boolean | null;
  loadState: 'idle' | 'loading' | 'loaded';
  editor: monaco.editor.IStandaloneDiffEditor | null;
  origModel: monaco.editor.ITextModel | null;
  modModel: monaco.editor.ITextModel | null;
  disposables: monaco.IDisposable[];
  lastHeight: number;
}

class DiffViewerApp {
  private readonly client = new GitHubDiffClient();
  private settings: ViewerSettings = { ...DEFAULT_SETTINGS };
  private session: DiffSession | null = null;
  private filteredFiles: ChangedFile[] = [];
  private activeFile: ChangedFile | null = null;
  private viewedPaths = new Set<string>();

  // Single-file mode state
  private diffEditor: monaco.editor.IStandaloneDiffEditor | null = null;
  private currentOriginalModel: monaco.editor.ITextModel | null = null;
  private currentModifiedModel: monaco.editor.ITextModel | null = null;
  private currentChangeIndex = 0;
  private totalChanges = 0;
  private loadSeq = 0;

  // Stacked mode state
  private stackedCards = new Map<string, StackedCardState>();
  private stackedObserver: IntersectionObserver | null = null;
  private stackedResizeObserver: ResizeObserver | null = null;
  private readonly stackedLoadQueue = new LoadQueue<StackedCardState>(MAX_CONCURRENT_STACKED_LOADS, (card) =>
    this.mountStackedCardEditor(card, this.stackedSessionToken)
  );
  private stackedSessionToken = 0;
  /**
   * True after we scroll to a file or change ourselves, until the user scrolls. While set, scroll position
   * doesn't pick the active file: the target may not be topmost (e.g. the last file can't scroll that far).
   */
  private activeFilePinned = false;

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
  private readonly activeStatusEl = document.getElementById('active-status')!;
  private readonly activeFilepathEl = document.getElementById('active-filepath')!;
  private readonly activeStatsEl = document.getElementById('active-stats')!;
  private readonly activeViewedEl = document.getElementById('active-viewed') as HTMLInputElement;
  private readonly noticeBannerEl = document.getElementById('notice-banner')!;
  private readonly editorHostEl = document.getElementById('editor-host')!;
  private readonly stackedHostEl = document.getElementById('stacked-host')!;
  private readonly emptyStateEl = document.getElementById('empty-state')!;
  private readonly changeCounterEl = document.getElementById('change-counter')!;

  private readonly btnToggleSidebar = document.getElementById('toggle-sidebar') as HTMLButtonElement;
  private readonly btnPrevChange = document.getElementById('btn-prev-change') as HTMLButtonElement;
  private readonly btnNextChange = document.getElementById('btn-next-change') as HTMLButtonElement;
  private readonly btnViewMode = document.getElementById('btn-view-mode') as HTMLButtonElement;
  private readonly btnFullFile = document.getElementById('btn-full-file') as HTMLButtonElement;
  private readonly btnSideBySide = document.getElementById('btn-side-by-side') as HTMLButtonElement;
  private readonly btnWordWrap = document.getElementById('btn-word-wrap') as HTMLButtonElement;
  private readonly btnWhitespace = document.getElementById('btn-whitespace') as HTMLButtonElement;
  private readonly btnTheme = document.getElementById('btn-theme') as HTMLButtonElement;
  private readonly btnPrevFile = document.getElementById('btn-prev-file') as HTMLButtonElement;
  private readonly btnNextFile = document.getElementById('btn-next-file') as HTMLButtonElement;

  async init(): Promise<void> {
    await this.loadSettings();
    this.applyTheme();
    this.syncToolbarButtons();
    this.bindEvents();
    this.initSidebarResizer();
    this.createSingleDiffEditor();

    const params = new URLSearchParams(window.location.search);
    const sourceUrl = params.get('url');
    const initialFile = params.get('file');

    if (!sourceUrl) {
      this.showSingleShell();
      this.showEmptyState(
        'Open a GitHub Pull Request, Commit, or Compare page and click "VS Code Diff" (or the extension icon).'
      );
      this.prTitleEl.textContent = 'GitHub VS Code Diff';
      this.githubLinkEl.style.display = 'none';
      return;
    }

    const target = parseGitHubUrl(sourceUrl);
    if (!target) {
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
      const session = await this.client.loadSession(target);
      this.session = session;
      this.loadViewedState();
      this.renderHeader(session);
      this.filteredFiles = [...session.files];

      if (session.files.length === 0) {
        this.renderFileList();
        this.showEmptyState('No changed files found in this diff.');
        return;
      }

      const startFile =
        (initialFile && session.files.find((f) => f.displayPath === initialFile)) ||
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

  // ---------------------------------------------------------------------------
  // View Mode Switching (Stacked vs Single)
  // ---------------------------------------------------------------------------

  private showSingleShell(): void {
    this.fileBarEl.classList.remove('hidden');
    this.editorHostEl.classList.remove('hidden');
    this.stackedHostEl.classList.add('hidden');
  }

  private showStackedShell(): void {
    this.fileBarEl.classList.add('hidden');
    this.noticeBannerEl.classList.add('hidden');
    this.editorHostEl.classList.add('hidden');
    this.stackedHostEl.classList.remove('hidden');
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
      this.diffEditor?.layout();
      await this.selectSingleFile(targetFile);
    }
  }

  // ---------------------------------------------------------------------------
  // Single-File Monaco Diff Editor
  // ---------------------------------------------------------------------------

  private createSingleDiffEditor(): void {
    this.diffEditor = monaco.editor.createDiffEditor(this.editorHostEl, {
      theme: this.monacoThemeName(),
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      diffAlgorithm: 'advanced',
      renderSideBySide: this.settings.renderSideBySide,
      ignoreTrimWhitespace: this.settings.ignoreTrimWhitespace,
      wordWrap: this.settings.wordWrap ? 'on' : 'off',
      diffWordWrap: this.settings.wordWrap ? 'on' : 'off',
      hideUnchangedRegions: {
        enabled: this.settings.hideUnchangedRegions,
        contextLineCount: 3,
        minimumLineCount: 3,
        revealLineCount: 20,
      },
      experimental: {
        showMoves: this.settings.showMoves,
      },
      renderIndicators: true,
      renderMarginRevertIcon: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: this.settings.minimap },
      fontSize: this.settings.fontSize,
      stickyScroll: { enabled: true },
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

  private async selectSingleFile(file: ChangedFile): Promise<void> {
    if (!this.session || !this.diffEditor) return;

    const seq = ++this.loadSeq;
    this.activeFile = file;
    this.currentChangeIndex = 0;

    this.activeStatusEl.className = `status-badge ${file.status}`;
    this.activeStatusEl.textContent = statusLetter(file.status);
    this.activeFilepathEl.textContent =
      file.status === 'renamed' && file.oldPath !== file.newPath
        ? `${file.oldPath} → ${file.newPath}`
        : file.displayPath;
    this.activeStatsEl.innerHTML = file.isBinary
      ? '<span>Binary</span>'
      : `<span class="stat-add">+${file.additions}</span><span class="stat-del">-${file.deletions}</span>`;
    this.activeViewedEl.checked = this.viewedPaths.has(file.displayPath);

    this.renderFileList();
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

    const idx = this.filteredFiles.findIndex((f) => f.displayPath === file.displayPath);
    if (idx !== -1 && idx + 1 < this.filteredFiles.length) {
      const nextFile = this.filteredFiles[idx + 1];
      if (!nextFile.isBinary) {
        void this.client.loadFileContents(this.session, nextFile);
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
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const filePath = (entry.target as HTMLElement).dataset.filepath;
          if (!filePath) continue;
          const card = this.stackedCards.get(filePath);
          if (card && !card.collapsed && card.loadState === 'idle') {
            this.enqueueStackedCardLoad(card, token);
          }
        }
      },
      {
        root: this.stackedHostEl,
        rootMargin: '900px 0px',
      }
    );

    const visiblePaths = new Set(this.filteredFiles.map((f) => f.displayPath));

    for (const file of this.session.files) {
      const card = this.createStackedCard(file, token);
      if (!visiblePaths.has(file.displayPath)) {
        card.cardEl.classList.add('hidden');
      }
      this.stackedCards.set(file.displayPath, card);
      this.stackedHostEl.appendChild(card.cardEl);
      this.stackedObserver.observe(card.cardEl);
    }

    // Relayout all mounted stacked editors whenever container width changes (window or sidebar resize)
    let resizeRaf = 0;
    this.stackedResizeObserver = new ResizeObserver(() => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        this.relayoutAllStackedCards();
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
          this.activeFilePinned = true;
          requestAnimationFrame(() => {
            card.cardEl.scrollIntoView({ block: 'start' });
          });
        }
      }
    }
  }

  private createStackedCard(file: ChangedFile, token: number): StackedCardState {
    const isViewed = this.viewedPaths.has(file.displayPath);
    const cardEl = document.createElement('section');
    cardEl.className = 'stacked-card';
    cardEl.dataset.filepath = file.displayPath;
    if (isViewed) {
      cardEl.classList.add('collapsed-card');
    }

    const headerEl = document.createElement('div');
    headerEl.className = 'stacked-card-header';

    const leftEl = document.createElement('div');
    leftEl.className = 'stacked-card-left';
    leftEl.title = 'Click to collapse or expand this file';

    const chevron = document.createElement('span');
    chevron.className = 'stacked-chevron';
    chevron.textContent = '▾';

    const badge = document.createElement('span');
    badge.className = `status-badge ${file.status}`;
    badge.textContent = statusLetter(file.status);
    badge.title = file.status;

    const pathEl = document.createElement('span');
    pathEl.className = 'active-filepath';
    pathEl.textContent =
      file.status === 'renamed' && file.oldPath !== file.newPath
        ? `${file.oldPath} → ${file.newPath}`
        : file.displayPath;
    pathEl.title = file.displayPath;

    const statsEl = document.createElement('span');
    statsEl.className = 'active-stats';
    statsEl.innerHTML = file.isBinary
      ? '<span>Binary</span>'
      : `<span class="stat-add">+${file.additions}</span><span class="stat-del">-${file.deletions}</span>`;

    leftEl.append(chevron, badge, pathEl, statsEl);

    const rightEl = document.createElement('div');
    rightEl.className = 'stacked-card-right';

    const viewedLabel = document.createElement('label');
    viewedLabel.className = 'viewed-label';
    viewedLabel.title = 'Mark as viewed (collapses file)';
    const viewedCheckbox = document.createElement('input');
    viewedCheckbox.type = 'checkbox';
    viewedCheckbox.checked = isViewed;
    const viewedText = document.createElement('span');
    viewedText.textContent = 'Viewed';
    viewedLabel.append(viewedCheckbox, viewedText);

    const fullFileBtn = document.createElement('button');
    fullFileBtn.type = 'button';
    fullFileBtn.className = 'tool-btn compact';
    fullFileBtn.textContent = this.settings.hideUnchangedRegions ? 'Full File' : 'Hide Unchanged';
    fullFileBtn.title = 'Toggle full file vs collapsed unchanged regions for this file';

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'tool-btn compact';
    focusBtn.textContent = 'Focus';
    focusBtn.title = 'Open only this file in Single File view';

    rightEl.append(viewedLabel, fullFileBtn, focusBtn);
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

    bodyEl.append(placeholderEl, mountEl);
    cardEl.append(headerEl, noticeEl, bodyEl);

    const state: StackedCardState = {
      file,
      cardEl,
      bodyEl,
      noticeEl,
      placeholderEl,
      mountEl,
      viewedCheckbox,
      fullFileBtn,
      collapsed: isViewed,
      hideUnchangedOverride: null,
      loadState: 'idle',
      editor: null,
      origModel: null,
      modModel: null,
      disposables: [],
      lastHeight: 0,
    };

    leftEl.addEventListener('click', () => {
      this.setCardCollapsed(state, !state.collapsed, token);
      this.setStackedActiveFile(file, true);
    });

    viewedCheckbox.addEventListener('change', () => {
      this.toggleViewed(file.displayPath, viewedCheckbox.checked);
    });

    fullFileBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const currentlyHidden = state.hideUnchangedOverride ?? this.settings.hideUnchangedRegions;
      state.hideUnchangedOverride = !currentlyHidden;
      this.syncCardFullFileButton(state);
      if (state.editor) {
        state.editor.updateOptions({
          hideUnchangedRegions: {
            enabled: state.hideUnchangedOverride,
            contextLineCount: 3,
            minimumLineCount: 3,
            revealLineCount: 20,
          },
        });
        requestAnimationFrame(() => this.syncStackedCardHeight(state));
      }
    });

    focusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.settings.viewMode = 'single';
      this.syncToolbarButtons();
      void this.saveSettings();
      void this.activateCurrentViewMode(file);
    });

    cardEl.addEventListener('mousedown', () => {
      if (this.activeFile?.displayPath !== file.displayPath) {
        this.setStackedActiveFile(file, true);
      }
    });

    return state;
  }

  private setCardCollapsed(card: StackedCardState, collapsed: boolean, token: number): void {
    card.collapsed = collapsed;
    card.cardEl.classList.toggle('collapsed-card', collapsed);
    if (!collapsed) {
      if (card.loadState === 'idle') {
        this.enqueueStackedCardLoad(card, token, true);
      } else if (card.editor) {
        requestAnimationFrame(() => this.syncStackedCardHeight(card));
      }
    }
  }

  private enqueueStackedCardLoad(card: StackedCardState, token: number, prioritize = false): void {
    if (card.loadState !== 'idle' || token !== this.stackedSessionToken) return;

    if (card.file.isBinary) {
      card.loadState = 'loaded';
      return;
    }

    card.loadState = 'loading';
    card.placeholderEl.textContent = `Loading ${card.file.displayPath}…`;

    this.stackedLoadQueue.add(card, prioritize);
  }

  private async mountStackedCardEditor(card: StackedCardState, token: number): Promise<void> {
    if (!this.session || token !== this.stackedSessionToken) return;

    const contents = await this.client.loadFileContents(this.session, card.file);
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
      renderSideBySide: this.settings.renderSideBySide,
      ignoreTrimWhitespace: this.settings.ignoreTrimWhitespace,
      wordWrap: this.settings.wordWrap ? 'on' : 'off',
      diffWordWrap: this.settings.wordWrap ? 'on' : 'off',
      hideUnchangedRegions: {
        enabled: card.hideUnchangedOverride ?? this.settings.hideUnchangedRegions,
        contextLineCount: 3,
        minimumLineCount: 3,
        revealLineCount: 20,
      },
      experimental: {
        showMoves: this.settings.showMoves,
      },
      renderIndicators: true,
      renderMarginRevertIcon: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontSize: this.settings.fontSize,
      stickyScroll: { enabled: false },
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
    editor.getOriginalEditor().updateOptions(childScrollbarOpts);
    editor.getModifiedEditor().updateOptions(childScrollbarOpts);

    const lang = detectMonacoLanguage(card.file.displayPath);
    const origModel = monaco.editor.createModel(contents.original, lang);
    const modModel = monaco.editor.createModel(contents.modified, lang);

    card.editor = editor;
    card.origModel = origModel;
    card.modModel = modModel;
    card.loadState = 'loaded';

    const scheduleHeightSync = () => {
      if (token !== this.stackedSessionToken || card.collapsed) return;
      requestAnimationFrame(() => this.syncStackedCardHeight(card));
    };

    const origEditor = editor.getOriginalEditor();
    const modEditor = editor.getModifiedEditor();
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
    this.syncStackedCardHeight(card);
  }

  private syncStackedCardHeight(card: StackedCardState): void {
    if (!card.editor || card.collapsed) return;
    const width = card.mountEl.clientWidth || this.stackedHostEl.clientWidth - 34;
    if (width <= 0) return;

    const origH = card.editor.getOriginalEditor().getContentHeight();
    const modH = card.editor.getModifiedEditor().getContentHeight();
    const rawHeight = this.settings.renderSideBySide ? Math.max(origH, modH) : modH;
    const height = Math.max(60, Math.ceil(rawHeight) + 14);

    if (height !== card.lastHeight || card.mountEl.style.height !== `${height}px`) {
      card.lastHeight = height;
      card.mountEl.style.height = `${height}px`;
    }
    card.editor.layout({ width, height });
  }

  private relayoutAllStackedCards(): void {
    for (const card of this.stackedCards.values()) {
      if (card.editor && !card.collapsed && !card.cardEl.classList.contains('hidden')) {
        this.syncStackedCardHeight(card);
      }
    }
  }

  private disposeStackedView(): void {
    this.stackedSessionToken++;
    this.stackedLoadQueue.clear();
    this.stackedObserver?.disconnect();
    this.stackedObserver = null;
    this.stackedResizeObserver?.disconnect();
    this.stackedResizeObserver = null;

    for (const card of this.stackedCards.values()) {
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
    }
    this.setStackedActiveFile(file, true);
    this.activeFilePinned = true;
    card.cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  private syncActiveCardFromScroll(): void {
    if (this.activeFilePinned) return;
    if (this.settings.viewMode !== 'stacked' || this.filteredFiles.length === 0) return;
    const hostTop = this.stackedHostEl.getBoundingClientRect().top;
    let bestFile: ChangedFile | null = null;

    for (const file of this.filteredFiles) {
      const card = this.stackedCards.get(file.displayPath);
      if (!card || card.cardEl.classList.contains('hidden')) continue;
      const rect = card.cardEl.getBoundingClientRect();
      if (rect.bottom > hostTop + 48) {
        bestFile = file;
        break;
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
    return this.settings.theme === 'vs-dark' ? 'vscode-dark-plus' : 'vscode-light-plus';
  }

  private applyTheme(): void {
    document.body.dataset.theme = this.settings.theme;
    monaco.editor.setTheme(this.monacoThemeName());
  }

  private syncCardFullFileButton(card: StackedCardState): void {
    const hidden = card.hideUnchangedOverride ?? this.settings.hideUnchangedRegions;
    card.fullFileBtn.textContent = hidden ? 'Full File' : 'Hide Unchanged';
    card.fullFileBtn.classList.toggle('active', !hidden);
  }

  private updateEditorOptions(): void {
    const sharedOpts: monaco.editor.IDiffEditorOptions = {
      renderSideBySide: this.settings.renderSideBySide,
      ignoreTrimWhitespace: this.settings.ignoreTrimWhitespace,
      wordWrap: this.settings.wordWrap ? 'on' : 'off',
      diffWordWrap: this.settings.wordWrap ? 'on' : 'off',
      hideUnchangedRegions: {
        enabled: this.settings.hideUnchangedRegions,
        contextLineCount: 3,
        minimumLineCount: 3,
        revealLineCount: 20,
      },
    };

    this.diffEditor?.updateOptions(sharedOpts);

    for (const card of this.stackedCards.values()) {
      card.hideUnchangedOverride = null;
      this.syncCardFullFileButton(card);
      if (card.editor) {
        card.editor.updateOptions(sharedOpts);
        requestAnimationFrame(() => this.syncStackedCardHeight(card));
      }
    }
  }

  private syncToolbarButtons(): void {
    this.btnViewMode.classList.toggle('active', this.settings.viewMode === 'stacked');
    this.btnViewMode.textContent = this.settings.viewMode === 'stacked' ? 'Stacked' : 'Single';

    this.btnFullFile.classList.toggle('active', this.settings.hideUnchangedRegions);
    this.btnFullFile.textContent = this.settings.hideUnchangedRegions ? 'Hide Unchanged' : 'Full File';

    this.btnSideBySide.classList.toggle('active', this.settings.renderSideBySide);
    this.btnSideBySide.textContent = this.settings.renderSideBySide ? 'Split' : 'Inline';

    this.btnWordWrap.classList.toggle('active', this.settings.wordWrap);
    this.btnWhitespace.classList.toggle('active', this.settings.ignoreTrimWhitespace);
    this.btnTheme.textContent = this.settings.theme === 'vs-dark' ? 'Dark' : 'Light';
  }

  private renderHeader(session: DiffSession): void {
    document.title = `${session.title} — VS Code Diff`;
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
      ? this.session.files.filter(
          (f) =>
            f.displayPath.toLowerCase().includes(query) ||
            f.oldPath.toLowerCase().includes(query)
        )
      : [...this.session.files];

    if (this.settings.viewMode === 'stacked') {
      const visible = new Set(this.filteredFiles.map((f) => f.displayPath));
      for (const [path, card] of this.stackedCards) {
        card.cardEl.classList.toggle('hidden', !visible.has(path));
      }
      requestAnimationFrame(() => this.relayoutAllStackedCards());
    }

    this.renderFileList();
  }

  private highlightSidebarActiveItem(activePath: string): void {
    const items = this.fileListEl.querySelectorAll<HTMLElement>('.file-item');
    for (const el of items) {
      el.classList.toggle('active', el.dataset.filepath === activePath);
    }
    this.updateFileNavButtons();
  }

  private renderFileList(): void {
    if (!this.session) return;

    const totalAdd = this.session.files.reduce((sum, f) => sum + f.additions, 0);
    const totalDel = this.session.files.reduce((sum, f) => sum + f.deletions, 0);
    const viewedCount = this.session.files.filter((f) => this.viewedPaths.has(f.displayPath)).length;

    this.fileSummaryEl.innerHTML = `
      <span>${this.filteredFiles.length}/${this.session.files.length} files (${viewedCount} viewed)</span>
      <span><span class="stat-add">+${totalAdd}</span> <span class="stat-del">-${totalDel}</span></span>
    `;

    this.fileListEl.innerHTML = '';
    for (const file of this.filteredFiles) {
      const item = document.createElement('div');
      item.className = 'file-item';
      item.dataset.filepath = file.displayPath;
      item.setAttribute('role', 'option');
      if (this.activeFile?.displayPath === file.displayPath) {
        item.classList.add('active');
      }
      if (this.viewedPaths.has(file.displayPath)) {
        item.classList.add('viewed');
      }

      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'file-check';
      check.checked = this.viewedPaths.has(file.displayPath);
      check.title = 'Mark as viewed';
      check.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleViewed(file.displayPath, check.checked);
      });

      const badge = document.createElement('span');
      badge.className = `status-badge ${file.status}`;
      badge.textContent = statusLetter(file.status);
      badge.title = file.status;

      const pathCol = document.createElement('div');
      pathCol.className = 'file-path-col';

      const lastSlash = file.displayPath.lastIndexOf('/');
      const nameEl = document.createElement('span');
      nameEl.className = 'file-name';
      nameEl.textContent = lastSlash === -1 ? file.displayPath : file.displayPath.slice(lastSlash + 1);
      nameEl.title = file.displayPath;

      pathCol.appendChild(nameEl);
      if (lastSlash !== -1) {
        const dirEl = document.createElement('span');
        dirEl.className = 'file-dir';
        dirEl.textContent = file.displayPath.slice(0, lastSlash);
        pathCol.appendChild(dirEl);
      }

      const stats = document.createElement('span');
      stats.className = 'file-stats';
      if (file.isBinary) {
        stats.textContent = 'BIN';
      } else {
        if (file.additions > 0) {
          const add = document.createElement('span');
          add.className = 'stat-add';
          add.textContent = `+${file.additions}`;
          stats.appendChild(add);
        }
        if (file.deletions > 0) {
          const del = document.createElement('span');
          del.className = 'stat-del';
          del.textContent = `-${file.deletions}`;
          stats.appendChild(del);
        }
      }

      item.append(check, badge, pathCol, stats);
      item.addEventListener('click', () => {
        if (this.settings.viewMode === 'stacked') {
          this.scrollToStackedFile(file);
        } else {
          void this.selectSingleFile(file);
        }
      });

      this.fileListEl.appendChild(item);
    }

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
    const changes = card?.editor?.getLineChanges() ?? [];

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
    const lineTop = modEditor.getTopForLineNumber(line);
    const cardOffset = card!.mountEl.offsetTop + card!.cardEl.offsetTop;
    const targetScroll = Math.max(0, cardOffset + lineTop - this.stackedHostEl.clientHeight / 3);
    this.activeFilePinned = true;
    this.stackedHostEl.scrollTo({ top: targetScroll, behavior: 'smooth' });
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
      const activeEl = this.fileListEl.children[nextIdx] as HTMLElement | undefined;
      activeEl?.scrollIntoView({ block: 'nearest' });
    }
  }

  private updateChangeCounter(): void {
    if (this.totalChanges === 0) {
      this.changeCounterEl.textContent = '0 / 0';
    } else {
      this.changeCounterEl.textContent = `${this.currentChangeIndex + 1} / ${this.totalChanges}`;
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
      this.setCardCollapsed(card, checked, this.stackedSessionToken);
    }
    this.saveViewedState();
    this.renderFileList();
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
    this.btnToggleSidebar.addEventListener('click', () => {
      this.sidebarEl.classList.toggle('collapsed');
      this.diffEditor?.layout();
      requestAnimationFrame(() => this.relayoutAllStackedCards());
    });

    this.btnPrevChange.addEventListener('click', () => this.goToChange('previous'));
    this.btnNextChange.addEventListener('click', () => this.goToChange('next'));

    this.btnViewMode.addEventListener('click', () => {
      this.settings.viewMode = this.settings.viewMode === 'stacked' ? 'single' : 'stacked';
      this.syncToolbarButtons();
      void this.saveSettings();
      void this.activateCurrentViewMode();
    });

    this.btnFullFile.addEventListener('click', () => {
      this.settings.hideUnchangedRegions = !this.settings.hideUnchangedRegions;
      this.syncToolbarButtons();
      this.updateEditorOptions();
      void this.saveSettings();
    });

    this.btnSideBySide.addEventListener('click', () => {
      this.settings.renderSideBySide = !this.settings.renderSideBySide;
      this.syncToolbarButtons();
      this.updateEditorOptions();
      void this.saveSettings();
    });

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
    this.stackedHostEl.addEventListener('scroll', () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        this.syncActiveCardFromScroll();
      });
    });

    // The user is scrolling (wheel, touch, scrollbar or keyboard), so follow the scroll position again
    const unpinActiveFile = () => {
      this.activeFilePinned = false;
    };
    for (const type of ['wheel', 'touchmove', 'pointerdown'] as const) {
      this.stackedHostEl.addEventListener(type, unpinActiveFile, { capture: true, passive: true });
    }

    // Capture phase, so F7 reaches us before a focused Monaco editor opens its accessible diff viewer
    window.addEventListener(
      'keydown',
      (e) => {
        if (SCROLL_KEYS.has(e.key)) unpinActiveFile();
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

      if (e.key === '/' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        this.sidebarEl.classList.remove('collapsed');
        this.fileFilterEl.focus();
        this.fileFilterEl.select();
      } else if (e.key === '[') {
        this.goToAdjacentFile(-1);
      } else if (e.key === ']') {
        this.goToAdjacentFile(1);
      } else if (e.key === 't' && !e.metaKey && !e.ctrlKey) {
        this.btnViewMode.click();
      } else if (e.key === 'b' && !e.metaKey && !e.ctrlKey) {
        this.btnToggleSidebar.click();
      } else if (e.key === 'u' && !e.metaKey && !e.ctrlKey) {
        this.btnFullFile.click();
      } else if (e.key === 's' && !e.metaKey && !e.ctrlKey) {
        this.btnSideBySide.click();
      } else if (e.key === 'w' && !e.metaKey && !e.ctrlKey) {
        this.btnWordWrap.click();
      } else if (e.key === 'v' && !e.metaKey && !e.ctrlKey && this.activeFile) {
        this.toggleViewed(this.activeFile.displayPath, !this.viewedPaths.has(this.activeFile.displayPath));
      }
    });
  }

  private initSidebarResizer(): void {
    let dragging = false;

    this.resizerEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      this.resizerEl.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const width = Math.max(180, Math.min(560, e.clientX));
      this.sidebarEl.style.width = `${width}px`;
      this.diffEditor?.layout();
      this.relayoutAllStackedCards();
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      this.resizerEl.classList.remove('dragging');
      document.body.style.cursor = '';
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

function statusLetter(status: FileStatus): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'modified':
      return 'M';
  }
}

const app = new DiffViewerApp();
void app.init();
