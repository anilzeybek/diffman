export type TargetKind = 'pull' | 'commit' | 'compare';

export interface PullTarget {
  kind: 'pull';
  owner: string;
  repo: string;
  number: number;
  /** Optional single commit inside a PR (/pull/123/commits/<sha>) */
  commitSha?: string;
  /** Optional specific file path hash/selection */
  sourceUrl: string;
}

export interface CommitTarget {
  kind: 'commit';
  owner: string;
  repo: string;
  sha: string;
  sourceUrl: string;
}

export interface CompareTarget {
  kind: 'compare';
  owner: string;
  repo: string;
  baseRef: string;
  headRef: string;
  dots: '..' | '...';
  sourceUrl: string;
}

export type DiffTarget = PullTarget | CommitTarget | CompareTarget;

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface ChangedFile {
  /** Path in base commit (same as newPath unless renamed; empty for added) */
  oldPath: string;
  /** Path in head commit (same as oldPath unless renamed; empty for deleted) */
  newPath: string;
  /** Display path (newPath for non-deleted, oldPath for deleted) */
  displayPath: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
  /** Raw unified diff patch for this file (fallback if full file fetch fails) */
  patch: string;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface DiffSession {
  target: DiffTarget;
  title: string;
  subtitle: string;
  /** Exact commit the diff starts from; empty when unknown (base files are then rebuilt from the patch) */
  baseSha: string;
  /** Head commit SHA, or the head branch name for comparisons */
  headSha: string;
  /** Repo that holds the head commit, when it differs from the target repo (cross-fork comparisons) */
  headRepo?: RepoRef;
  baseLabel?: string;
  headLabel?: string;
  files: ChangedFile[];
}

export interface FileContents {
  original: string;
  modified: string;
  fallbackPatchOnly?: boolean;
  error?: string;
}

/** Stacked shows every file with unchanged lines hidden; single shows one whole file. */
export type ViewMode = 'stacked' | 'single';

export interface ViewerSettings {
  theme: 'vs-dark' | 'vs';
  viewMode: ViewMode;
  renderSideBySide: boolean;
  sidebarOpen: boolean;
  ignoreTrimWhitespace: boolean;
  wordWrap: boolean;
  showMoves: boolean;
  minimap: boolean;
  fontSize: number;
}

export const DEFAULT_SETTINGS: ViewerSettings = {
  theme: 'vs-dark',
  viewMode: 'stacked',
  renderSideBySide: true,
  sidebarOpen: true,
  ignoreTrimWhitespace: false,
  wordWrap: true,
  showMoves: true,
  minimap: false,
  fontSize: 13,
};
