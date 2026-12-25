import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff, reverseApplyPatch } from '../src/shared/diffParser';

const patch = (...body: string[]) => ['diff --git a/f b/f', '--- a/f', '+++ b/f', ...body].join('\n');

describe('reverseApplyPatch', () => {
  it('undoes several hunks and keeps the lines between them', () => {
    const head = 'one\nTWO\nthree\nfour\nfive\nsix\nseven\nnew\n';
    const p = patch('@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three', '@@ -7 +7,2 @@ ctx', ' seven', '+new');
    expect(reverseApplyPatch(head, p)).toBe('one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  });

  it('restores deleted lines when a hunk has no head lines', () => {
    expect(reverseApplyPatch('a\nd\n', patch('@@ -2,2 +1,0 @@', '-b', '-c'))).toBe('a\nb\nc\nd\n');
  });

  it('rebuilds a fully deleted file and an originally empty file', () => {
    expect(reverseApplyPatch('', patch('@@ -1,2 +0,0 @@', '-a', '-b'))).toBe('a\nb\n');
    expect(reverseApplyPatch('a\n', patch('@@ -0,0 +1 @@', '+a'))).toBe('');
  });

  it('returns the head text for a rename without content changes', () => {
    expect(reverseApplyPatch('same', 'diff --git a/x b/y\nrename from x\nrename to y')).toBe('same');
  });

  it('tracks a missing newline at end of file on each side', () => {
    const marker = '\\ No newline at end of file';
    expect(reverseApplyPatch('a\nb\n', patch('@@ -1,2 +1,2 @@', ' a', '-b', marker, '+b'))).toBe('a\nb');
    expect(reverseApplyPatch('a\nb', patch('@@ -1,2 +1,2 @@', ' a', '-b', '+b', marker))).toBe('a\nb\n');
    expect(reverseApplyPatch('A\nb', patch('@@ -1,2 +1,2 @@', '-a', '+A', ' b', marker))).toBe('a\nb');
  });

  it('is not confused by content that looks like diff headers', () => {
    expect(reverseApplyPatch('++ x\nz\n', patch('@@ -1,2 +1,2 @@', '--- old', '+++ x', ' z'))).toBe('-- old\nz\n');
  });

  it('keeps CRLF line endings from the parsed diff', () => {
    const [file] = parseUnifiedDiff(patch('@@ -1,2 +1,2 @@', ' a\r', '-b\r', '+B\r'));
    expect(reverseApplyPatch('a\r\nB\r\n', file.patch)).toBe('a\r\nb\r\n');
  });

  it('ignores a byte order mark only on line 0 and preserves mid-file BOM characters', () => {
    expect(reverseApplyPatch('a\nB\n', patch('@@ -1,2 +1,2 @@', ' \uFEFFa', '-b', '+B'))).toBe('a\nb\n');
    expect(
      reverseApplyPatch('a\n\uFEFFB\n', patch('@@ -1,2 +1,2 @@', ' a', '-\uFEFFb', '+\uFEFFB'))
    ).toBe('a\n\uFEFFb\n');
  });

  it('handles single-newline files, truncated hunks, and hunks past EOF', () => {
    expect(reverseApplyPatch('\n', patch('@@ -1 +1 @@', '-old', '+'))).toBe('old\n');
    expect(reverseApplyPatch('a\nB\n', patch('@@ -1,3 +1,3 @@', ' a', '-b', '+B'))).toBeNull();
    expect(reverseApplyPatch('a\n', patch('@@ -5,1 +5,1 @@', '-x', '+y'))).toBeNull();
  });

  it('returns null when the head text does not match the patch', () => {
    const p = patch('@@ -1,2 +1,2 @@', ' a', '-b', '+B');
    expect(reverseApplyPatch('a\nmoved on\n', p)).toBeNull();
    expect(reverseApplyPatch('', p)).toBeNull();
  });
});
