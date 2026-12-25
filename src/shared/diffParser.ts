import type { ChangedFile, FileStatus } from './types';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');
const HUNK_HEADER_RE = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const ESCAPE_BYTES: Record<number, number> = {
  97: 0x07, // a
  98: 0x08, // b
  102: 0x0c, // f
  110: 0x0a, // n
  114: 0x0d, // r
  116: 0x09, // t
  118: 0x0b, // v
  92: 0x5c, // \
  34: 0x22, // "
};

/**
 * Unquote a Git C-quoted filename (e.g. `"path/with spaces/\303\251.txt"`).
 */
export function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  const len = trimmed.length;
  if (len < 2 || trimmed.charCodeAt(0) !== 34 || trimmed.charCodeAt(len - 1) !== 34) {
    return trimmed;
  }

  const end = len - 1;
  const bytes: number[] = [];

  for (let i = 1; i < end; i++) {
    const code = trimmed.charCodeAt(i);
    if (code === 92 /* '\\' */ && i + 1 < end) {
      const next = trimmed.charCodeAt(i + 1);
      // Octal escape sequence \NNN (UTF-8 byte)
      if (next >= 48 && next <= 55 && i + 3 < end) {
        const d2 = trimmed.charCodeAt(i + 2);
        const d3 = trimmed.charCodeAt(i + 3);
        if (d2 >= 48 && d2 <= 55 && d3 >= 48 && d3 <= 55) {
          bytes.push(((next - 48) << 6) | ((d2 - 48) << 3) | (d3 - 48));
          i += 3;
          continue;
        }
      }
      const escaped = ESCAPE_BYTES[next];
      if (escaped !== undefined) {
        bytes.push(escaped);
        i += 1;
        continue;
      }
    }

    if (code < 0x80) {
      bytes.push(code);
    } else {
      const cp = trimmed.codePointAt(i)!;
      const charStr = cp > 0xffff ? trimmed.slice(i, i + 2) : trimmed[i];
      if (cp > 0xffff) i += 1;
      const encoded = textEncoder.encode(charStr);
      for (let j = 0; j < encoded.length; j++) {
        bytes.push(encoded[j]);
      }
    }
  }

  return textDecoder.decode(new Uint8Array(bytes));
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
  const firstIdx = rest.indexOf(midSplit);
  if (firstIdx === -1) {
    return null;
  }

  const secondIdx = rest.indexOf(midSplit, firstIdx + 1);
  if (secondIdx === -1) {
    return [
      stripDiffPrefix(rest.slice(0, firstIdx), 'a/'),
      stripDiffPrefix(rest.slice(firstIdx + 1), 'b/'),
    ];
  }

  const candidates: number[] = [firstIdx, secondIdx];
  let idx = rest.indexOf(midSplit, secondIdx + 1);
  while (idx !== -1) {
    candidates.push(idx);
    idx = rest.indexOf(midSplit, idx + 1);
  }

  // Prefer a split where oldPath === newPath (handles paths containing literal " b/")
  for (const splitAt of candidates) {
    const left = stripDiffPrefix(rest.slice(0, splitAt), 'a/');
    const right = stripDiffPrefix(rest.slice(splitAt + 1), 'b/');
    if (left === right) {
      return [left, right];
    }
  }

  const splitAt = candidates[candidates.length - 1];
  return [
    stripDiffPrefix(rest.slice(0, splitAt), 'a/'),
    stripDiffPrefix(rest.slice(splitAt + 1), 'b/'),
  ];
}

function findClosingQuote(str: string, openIndex: number): number {
  for (let i = openIndex + 1; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 92 /* '\\' */) {
      i++;
      continue;
    }
    if (code === 34 /* '"' */) {
      return i;
    }
  }
  return -1;
}

function isTrailingWhitespaceOnly(str: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const c = str.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 13) return false;
  }
  return true;
}

/**
 * Parse a unified git diff (such as GitHub's `/pull/{n}.diff` or `/commit/{sha}.diff`)
 * into an ordered list of ChangedFile entries.
 */
export function parseUnifiedDiff(diffText: string): ChangedFile[] {
  const len = diffText.length;
  if (len === 0) {
    return [];
  }

  // Scan on \n only: a trailing \r belongs to the file content of a CRLF file and must survive in `patch`
  const files: ChangedFile[] = [];
  let pos = 0;

  while (pos < len) {
    const nl = diffText.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;

    if (diffText.charCodeAt(pos) !== 100 /* 'd' */ || !diffText.startsWith('diff --git ', pos)) {
      pos = nl === -1 ? len : nl + 1;
      continue;
    }

    const fileStart = pos;
    const header = parseDiffGitHeader(diffText.slice(pos, lineEnd));
    let oldPath = header?.[0] ?? '';
    let newPath = header?.[1] ?? '';
    let status: FileStatus = 'modified';
    let additions = 0;
    let deletions = 0;
    let isBinary = false;
    let inHunk = false;

    pos = nl === -1 ? len : nl + 1;

    while (pos < len) {
      const ch = diffText.charCodeAt(pos);
      if (ch === 100 /* 'd' */ && diffText.startsWith('diff --git ', pos)) {
        break;
      }

      const nextNl = diffText.indexOf('\n', pos);
      const curEnd = nextNl === -1 ? len : nextNl;

      if (!inHunk) {
        if (ch === 64 /* '@' */ && diffText.startsWith('@@ ', pos)) {
          inHunk = true;
        } else if (ch === 110 /* 'n' */ && diffText.startsWith('new file mode ', pos)) {
          status = 'added';
        } else if (ch === 100 /* 'd' */ && diffText.startsWith('deleted file mode ', pos)) {
          status = 'deleted';
        } else if (ch === 114 /* 'r' */) {
          if (diffText.startsWith('rename from ', pos)) {
            status = 'renamed';
            oldPath = unquoteGitPath(diffText.slice(pos + 12, curEnd));
          } else if (diffText.startsWith('rename to ', pos)) {
            status = 'renamed';
            newPath = unquoteGitPath(diffText.slice(pos + 10, curEnd));
          }
        } else if (ch === 45 /* '-' */ && diffText.startsWith('--- ', pos)) {
          const pathPart = diffText.slice(pos + 4, curEnd).trim();
          if (pathPart === '/dev/null') {
            status = 'added';
          } else {
            oldPath = stripDiffPrefix(pathPart, 'a/');
          }
        } else if (ch === 43 /* '+' */ && diffText.startsWith('+++ ', pos)) {
          const pathPart = diffText.slice(pos + 4, curEnd).trim();
          if (pathPart === '/dev/null') {
            status = 'deleted';
          } else {
            newPath = stripDiffPrefix(pathPart, 'b/');
          }
        } else if (
          (ch === 66 /* 'B' */ && diffText.startsWith('Binary files ', pos)) ||
          (ch === 71 /* 'G' */ &&
            diffText.startsWith('GIT binary patch', pos) &&
            isTrailingWhitespaceOnly(diffText, pos + 16, curEnd))
        ) {
          isBinary = true;
        }
      } else if (ch === 43 /* '+' */) {
        additions++;
      } else if (ch === 45 /* '-' */) {
        deletions++;
      }

      pos = nextNl === -1 ? len : nextNl + 1;
    }

    const fileEnd = pos < len ? pos - 1 : len;
    const patch = diffText.slice(fileStart, fileEnd);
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
  const len = patch.length;
  let pos = 0;

  while (pos < len) {
    const nl = patch.indexOf('\n', pos);
    const rawEnd = nl === -1 ? len : nl;
    const lineEnd = rawEnd > pos && patch.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    const ch = pos < lineEnd ? patch.charCodeAt(pos) : -1;

    if (ch === 64 /* '@' */ && patch.startsWith('@@ ', pos)) {
      if (inHunk) {
        originalLines.push('');
        modifiedLines.push('');
      }
      inHunk = true;
    } else if (inHunk) {
      if (ch === 45 /* '-' */) {
        originalLines.push(patch.slice(pos + 1, lineEnd));
      } else if (ch === 43 /* '+' */) {
        modifiedLines.push(patch.slice(pos + 1, lineEnd));
      } else if (ch === 32 /* ' ' */) {
        const content = patch.slice(pos + 1, lineEnd);
        originalLines.push(content);
        modifiedLines.push(content);
      }
    }

    if (nl === -1) break;
    pos = nl + 1;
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
  const modLen = modified.length;
  const headEndsWithNewline = modLen === 0 || modified.charCodeAt(modLen - 1) === 10;
  const headLimit = modLen > 0 && headEndsWithNewline ? modLen - 1 : modLen;

  let headPos = 0;
  let hasMoreHead = modLen > 0;
  let cursor = 0; // Next unread 0-based line index in `modified`

  const baseChunks: string[] = [];
  let baseEndsWithNewline = true;
  let sawHunk = false;

  const patchLen = patch.length;
  let pPos = 0;

  while (pPos < patchLen) {
    const pNl = patch.indexOf('\n', pPos);
    const pEnd = pNl === -1 ? patchLen : pNl;
    const nextPPos = pNl === -1 ? patchLen : pNl + 1;

    if (patch.charCodeAt(pPos) !== 64 /* '@' */) {
      pPos = nextPPos;
      continue;
    }

    const hunk = HUNK_HEADER_RE.exec(patch.slice(pPos, pEnd));
    pPos = nextPPos;
    if (!hunk) continue;
    sawHunk = true;

    let baseLeft = hunk[1] !== undefined ? Number(hunk[1]) : 1;
    let headLeft = hunk[3] !== undefined ? Number(hunk[3]) : 1;
    // With zero head lines, the header names the line *before* the hunk
    const hunkStart = headLeft === 0 ? Number(hunk[2]) : Number(hunk[2]) - 1;
    if (hunkStart < cursor) return null;

    if (cursor < hunkStart) {
      const skipStart = headPos;
      while (cursor < hunkStart) {
        if (!hasMoreHead) return null;
        const nl = modified.indexOf('\n', headPos);
        if (nl === -1 || nl >= headLimit) {
          headPos = modLen;
          hasMoreHead = false;
        } else {
          headPos = nl + 1;
        }
        cursor++;
      }
      baseChunks.push(modified.slice(skipStart, hasMoreHead ? headPos - 1 : headLimit));
    }

    // Use the header's line counts, so content such as `--- x` is never mistaken for a file header
    let previousMarker = 0;
    while (pPos < patchLen && (baseLeft > 0 || headLeft > 0 || patch.charCodeAt(pPos) === 92 /* '\\' */)) {
      const lineNl = patch.indexOf('\n', pPos);
      const lineEnd = lineNl === -1 ? patchLen : lineNl;
      const marker = pPos < lineEnd ? patch.charCodeAt(pPos) : 0;

      // Response.text() strips a UTF-8 BOM only at file offset 0 (line 0), while the patch keeps it
      const hasBom = pPos + 1 < lineEnd && patch.charCodeAt(pPos + 1) === 0xfeff;
      const headContentStart = hasBom && cursor === 0 ? pPos + 2 : pPos + 1;
      const baseContentStart = hasBom && baseChunks.length === 0 ? pPos + 2 : pPos + 1;
      pPos = lineNl === -1 ? patchLen : lineNl + 1;

      if (marker === 92 /* '\\' */) {
        // "\ No newline at end of file" describes the line above it
        if (previousMarker !== 43 /* '+' */) baseEndsWithNewline = false;
        continue;
      }
      if (marker !== 32 /* ' ' */ && marker !== 43 /* '+' */ && marker !== 45 /* '-' */) return null;

      if (marker !== 45 /* '-' */) {
        if (!hasMoreHead) return null;
        const headContentLen = lineEnd > headContentStart ? lineEnd - headContentStart : 0;
        const hNl = modified.indexOf('\n', headPos);
        const hEnd = hNl === -1 || hNl >= headLimit ? headLimit : hNl;
        if (hEnd - headPos !== headContentLen) return null;
        if (headContentLen > 0) {
          const headContent = patch.slice(headContentStart, lineEnd);
          if (!modified.startsWith(headContent, headPos)) return null;
          if (marker !== 43 /* '+' */) {
            baseChunks.push(
              baseContentStart === headContentStart ? headContent : patch.slice(baseContentStart, lineEnd)
            );
            baseLeft--;
          }
        } else if (marker !== 43 /* '+' */) {
          baseChunks.push(lineEnd > baseContentStart ? patch.slice(baseContentStart, lineEnd) : '');
          baseLeft--;
        }
        if (hNl === -1 || hNl >= headLimit) {
          headPos = modLen;
          hasMoreHead = false;
        } else {
          headPos = hNl + 1;
        }
        cursor++;
        headLeft--;
      } else {
        baseChunks.push(lineEnd > baseContentStart ? patch.slice(baseContentStart, lineEnd) : '');
        baseLeft--;
      }
      previousMarker = marker;
    }
    if (baseLeft !== 0 || headLeft !== 0) return null;
  }

  // Lines after the last hunk are unchanged, and so is how the file ends
  if (hasMoreHead || !sawHunk) {
    baseEndsWithNewline = headEndsWithNewline;
    if (hasMoreHead) {
      baseChunks.push(modified.slice(headPos, headLimit));
    }
  }

  if (baseChunks.length === 0) return '';
  return baseChunks.join('\n') + (baseEndsWithNewline ? '\n' : '');
}
