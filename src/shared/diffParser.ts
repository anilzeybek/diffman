import type { ChangedFile, FileStatus } from './types';

/**
 * Unquote a Git C-quoted filename (e.g. `"path/with spaces/\303\251.txt"`).
 */
export function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (!(trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed;
  }

  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1];
      // Octal escape sequence \NNN (UTF-8 byte)
      if (/[0-7]/.test(next) && i + 3 < inner.length && /[0-7]{3}/.test(inner.slice(i + 1, i + 4))) {
        bytes.push(Number.parseInt(inner.slice(i + 1, i + 4), 8));
        i += 3;
        continue;
      }
      const escapes: Record<string, number> = {
        a: 0x07,
        b: 0x08,
        f: 0x0c,
        n: 0x0a,
        r: 0x0d,
        t: 0x09,
        v: 0x0b,
        '\\': 0x5c,
        '"': 0x22,
      };
      if (next in escapes) {
        bytes.push(escapes[next]);
        i += 1;
        continue;
      }
    }
    const encoded = new TextEncoder().encode(ch);
    for (const b of encoded) {
      bytes.push(b);
    }
  }

  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

function stripDiffPrefix(path: string, expectedPrefix: 'a/' | 'b/'): string {
  const unquoted = unquoteGitPath(path);
  if (unquoted.startsWith(expectedPrefix)) {
    return unquoted.slice(expectedPrefix.length);
  }
  return unquoted;
}

/**
 * Parse a `diff --git ...` header line into [oldPath, newPath].
 * Handles unquoted paths with spaces as well as quoted git paths.
 */
export function parseDiffGitHeader(headerLine: string): [string, string] | null {
  const rest = headerLine.slice('diff --git '.length).trim();

  // Case 1: Both or either side is C-quoted
  if (rest.startsWith('"')) {
    const firstEnd = findClosingQuote(rest, 0);
    if (firstEnd !== -1) {
      const leftRaw = rest.slice(0, firstEnd + 1);
      const rightRaw = rest.slice(firstEnd + 1).trim();
      return [stripDiffPrefix(leftRaw, 'a/'), stripDiffPrefix(rightRaw, 'b/')];
    }
  }

  // Case 2: Split on ` b/` (standard git format). If right side is quoted, split on ` "b/`
  const quotedRightIdx = rest.indexOf(' "b/');
  if (quotedRightIdx !== -1) {
    const leftRaw = rest.slice(0, quotedRightIdx);
    const rightRaw = rest.slice(quotedRightIdx + 1);
    return [stripDiffPrefix(leftRaw, 'a/'), stripDiffPrefix(rightRaw, 'b/')];
  }

  // For unquoted paths (even with spaces), try exact midpoint match first (most files aren't renamed)
  const midSplit = ' b/';
  const candidates: number[] = [];
  let idx = rest.indexOf(midSplit);
  while (idx !== -1) {
    candidates.push(idx);
    idx = rest.indexOf(midSplit, idx + 1);
  }

  if (candidates.length === 1) {
    const splitAt = candidates[0];
    return [
      stripDiffPrefix(rest.slice(0, splitAt), 'a/'),
      stripDiffPrefix(rest.slice(splitAt + 1), 'b/'),
    ];
  }

  // Prefer a split where oldPath === newPath (handles paths containing literal " b/")
  for (const splitAt of candidates) {
    const left = stripDiffPrefix(rest.slice(0, splitAt), 'a/');
    const right = stripDiffPrefix(rest.slice(splitAt + 1), 'b/');
    if (left === right) {
      return [left, right];
    }
  }

  if (candidates.length > 0) {
    const splitAt = candidates[candidates.length - 1];
    return [
      stripDiffPrefix(rest.slice(0, splitAt), 'a/'),
      stripDiffPrefix(rest.slice(splitAt + 1), 'b/'),
    ];
  }

  return null;
}

function findClosingQuote(str: string, openIndex: number): number {
  for (let i = openIndex + 1; i < str.length; i++) {
    if (str[i] === '\\') {
      i++;
      continue;
    }
    if (str[i] === '"') {
      return i;
    }
  }
  return -1;
}

/**
 * Parse a unified git diff (such as GitHub's `/pull/{n}.diff` or `/commit/{sha}.diff`)
 * into an ordered list of ChangedFile entries.
 */
export function parseUnifiedDiff(diffText: string): ChangedFile[] {
  if (!diffText.trim()) {
    return [];
  }

  // Split on \n only: a trailing \r belongs to the file content of a CRLF file and must survive in `patch`
  const lines = diffText.split('\n');
  const files: ChangedFile[] = [];

  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('diff --git ')) {
      i++;
      continue;
    }

    const startLine = i;
    const header = parseDiffGitHeader(lines[i]);
    let oldPath = header?.[0] ?? '';
    let newPath = header?.[1] ?? '';
    let status: FileStatus = 'modified';
    let additions = 0;
    let deletions = 0;
    let isBinary = false;
    let inHunk = false;

    i++;
    while (i < lines.length && !lines[i].startsWith('diff --git ')) {
      const line = lines[i];

      if (!inHunk) {
        if (line.startsWith('new file mode ')) {
          status = 'added';
        } else if (line.startsWith('deleted file mode ')) {
          status = 'deleted';
        } else if (line.startsWith('rename from ')) {
          status = 'renamed';
          oldPath = unquoteGitPath(line.slice('rename from '.length));
        } else if (line.startsWith('rename to ')) {
          status = 'renamed';
          newPath = unquoteGitPath(line.slice('rename to '.length));
        } else if (line.startsWith('--- ')) {
          const pathPart = line.slice(4).trim();
          if (pathPart === '/dev/null') {
            status = 'added';
          } else {
            oldPath = stripDiffPrefix(pathPart, 'a/');
          }
        } else if (line.startsWith('+++ ')) {
          const pathPart = line.slice(4).trim();
          if (pathPart === '/dev/null') {
            status = 'deleted';
          } else {
            newPath = stripDiffPrefix(pathPart, 'b/');
          }
        } else if (
          line.startsWith('Binary files ') ||
          line.trimEnd() === 'GIT binary patch'
        ) {
          isBinary = true;
        } else if (line.startsWith('@@ ')) {
          inHunk = true;
        }
      } else {
        if (line.startsWith('@@ ')) {
          // Next hunk
        } else if (line.startsWith('+') && !line.startsWith('+++')) {
          additions++;
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          deletions++;
        }
      }

      i++;
    }

    const patch = lines.slice(startLine, i).join('\n');
    const displayPath = status === 'deleted' ? oldPath : newPath || oldPath;

    files.push({
      oldPath: status === 'added' ? '' : oldPath,
      newPath: status === 'deleted' ? '' : newPath,
      displayPath,
      status,
      additions,
      deletions,
      isBinary,
      patch,
    });
  }

  return files;
}

/**
 * Fallback: reconstruct approximate left/right text from a single file's unified patch
 * if fetching the full raw file fails (e.g., force-pushed commit or submodule).
 */
export function extractHunkPreview(patch: string): { original: string; modified: string } {
  const originalLines: string[] = [];
  const modifiedLines: string[] = [];
  let inHunk = false;

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('@@ ')) {
      if (inHunk) {
        originalLines.push('');
        modifiedLines.push('');
      }
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;

    if (line.startsWith('-')) {
      originalLines.push(line.slice(1));
    } else if (line.startsWith('+')) {
      modifiedLines.push(line.slice(1));
    } else if (line.startsWith(' ')) {
      const content = line.slice(1);
      originalLines.push(content);
      modifiedLines.push(content);
    }
  }

  return {
    original: originalLines.join('\n'),
    modified: modifiedLines.join('\n'),
  };
}

/**
 * Rebuild the base version of a file by undoing its patch on the full head version.
 * Returns null if the patch doesn't match the head text (e.g. the branch moved after the diff was fetched).
 */
export function reverseApplyPatch(modified: string, patch: string): string | null {
  const head = modified.split('\n');
  const headEndsWithNewline = head[head.length - 1] === '';
  if (headEndsWithNewline) head.pop();

  const patchLines = patch.split('\n');
  const base: string[] = [];
  let cursor = 0; // Next unread line in `head`
  let baseEndsWithNewline = true;
  let sawHunk = false;

  let i = 0;
  while (i < patchLines.length) {
    const hunk = patchLines[i].match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    i++;
    if (!hunk) continue;
    sawHunk = true;

    let baseLeft = Number(hunk[1] ?? 1);
    let headLeft = Number(hunk[3] ?? 1);
    // With zero head lines, the header names the line *before* the hunk
    const hunkStart = headLeft === 0 ? Number(hunk[2]) : Number(hunk[2]) - 1;
    if (hunkStart < cursor || hunkStart > head.length) return null;
    while (cursor < hunkStart) base.push(head[cursor++]);

    // Use the header's line counts, so content such as `--- x` is never mistaken for a file header
    let previousMarker = '';
    while (i < patchLines.length && (baseLeft > 0 || headLeft > 0 || patchLines[i].startsWith('\\'))) {
      const marker = patchLines[i][0];
      // Response.text() drops a leading byte order mark from the file, but the patch keeps it
      const content = patchLines[i].slice(1).replace(/^\uFEFF/, '');
      i++;

      if (marker === '\\') {
        // "\ No newline at end of file" describes the line above it
        if (previousMarker !== '+') baseEndsWithNewline = false;
        continue;
      }
      if (marker !== ' ' && marker !== '+' && marker !== '-') return null;
      if (marker !== '-') {
        if (head[cursor] !== content) return null;
        cursor++;
        headLeft--;
      }
      if (marker !== '+') {
        base.push(content);
        baseLeft--;
      }
      previousMarker = marker;
    }
    if (baseLeft !== 0 || headLeft !== 0) return null;
  }

  // Lines after the last hunk are unchanged, and so is how the file ends
  if (cursor < head.length || !sawHunk) {
    baseEndsWithNewline = headEndsWithNewline;
    while (cursor < head.length) base.push(head[cursor++]);
  }

  if (base.length === 0) return '';
  return base.join('\n') + (baseEndsWithNewline ? '\n' : '');
}
