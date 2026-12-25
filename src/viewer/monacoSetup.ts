// Core Monaco editor API + read-only diff viewer features & mapped syntax highlighters.
// Skipping editing/LSP-only contribs (suggest, inlineCompletions, rename, codeAction, etc.)
// cuts bundle size and avoids instantiating ~40 unused controllers on every stacked diff editor.
import * as monaco from 'monaco-editor/editor/editor.api';

import 'monaco-editor/features/codeEditor/register';
import 'monaco-editor/features/diffEditor/register';
import 'monaco-editor/features/codicon/register';
import 'monaco-editor/features/anchorSelect/register';
import 'monaco-editor/features/bracketMatching/register';
import 'monaco-editor/features/clipboard/register';
import 'monaco-editor/features/contextmenu/register';
import 'monaco-editor/features/find/register';
import 'monaco-editor/features/folding/register';
import 'monaco-editor/features/fontZoom/register';
import 'monaco-editor/features/gotoLine/register';
import 'monaco-editor/features/hover/register';
import 'monaco-editor/features/lineSelection/register';
import 'monaco-editor/features/links/register';
import 'monaco-editor/features/longLinesHelper/register';
import 'monaco-editor/features/middleScroll/register';
import 'monaco-editor/features/multicursor/register';
import 'monaco-editor/features/quickCommand/register';
import 'monaco-editor/features/readOnlyMessage/register';
import 'monaco-editor/features/stickyScroll/register';
import 'monaco-editor/features/tokenization/register';
import 'monaco-editor/features/unusualLineTerminators/register';
import 'monaco-editor/features/wordHighlighter/register';
import 'monaco-editor/features/wordOperations/register';
import 'monaco-editor/features/wordPartOperations/register';

// Register all languages mapped in src/shared/languageMap.ts (cpp covers both c & cpp)
import 'monaco-editor/languages/definitions/bat/register';
import 'monaco-editor/languages/definitions/clojure/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import 'monaco-editor/languages/definitions/css/register';
import 'monaco-editor/languages/definitions/dart/register';
import 'monaco-editor/languages/definitions/dockerfile/register';
import 'monaco-editor/languages/definitions/elixir/register';
import 'monaco-editor/languages/definitions/go/register';
import 'monaco-editor/languages/definitions/graphql/register';
import 'monaco-editor/languages/definitions/hcl/register';
import 'monaco-editor/languages/definitions/html/register';
import 'monaco-editor/languages/definitions/ini/register';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/javascript/register';
import 'monaco-editor/languages/definitions/kotlin/register';
import 'monaco-editor/languages/definitions/less/register';
import 'monaco-editor/languages/definitions/lua/register';
import 'monaco-editor/languages/definitions/markdown/register';
import 'monaco-editor/languages/definitions/mdx/register';
import 'monaco-editor/languages/definitions/perl/register';
import 'monaco-editor/languages/definitions/php/register';
import 'monaco-editor/languages/definitions/powershell/register';
import 'monaco-editor/languages/definitions/protobuf/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/r/register';
import 'monaco-editor/languages/definitions/ruby/register';
import 'monaco-editor/languages/definitions/rust/register';
import 'monaco-editor/languages/definitions/scala/register';
import 'monaco-editor/languages/definitions/scss/register';
import 'monaco-editor/languages/definitions/shell/register';
import 'monaco-editor/languages/definitions/solidity/register';
import 'monaco-editor/languages/definitions/sql/register';
import 'monaco-editor/languages/definitions/swift/register';
import 'monaco-editor/languages/definitions/typescript/register';
import 'monaco-editor/languages/definitions/xml/register';
import 'monaco-editor/languages/definitions/yaml/register';

// Route Monaco worker requests directly to our local bundled editor.worker.js (MV3 CSP-safe, no blob:)
(
  self as unknown as {
    MonacoEnvironment: { getWorker: (_moduleId: string, label: string) => Worker };
  }
).MonacoEnvironment = {
  getWorker(_moduleId: string, label: string) {
    const url =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('editor.worker.js')
        : './editor.worker.js';
    return new Worker(url, { name: label });
  },
};

// Lightweight JSON/JSONC Monarch tokenizer so JSON files highlight cleanly without json.worker.js
monaco.languages.register({
  id: 'json',
  extensions: ['.json', '.jsonc', '.json5'],
  aliases: ['JSON', 'json'],
});

monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'type.identifier'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/[{}[\],:]/, 'delimiter'],
    ],
    comment: [
      [/[^/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[/*]/, 'comment'],
    ],
  },
});

export const DARK_THEME = 'diffman-dark';
export const LIGHT_THEME = 'diffman-light';

interface CodeColors {
  keyword: string;
  string: string;
  type: string;
  comment: string;
  text: string;
}

/** Bracket pairs would otherwise get rainbow colors, which compete with the diff. */
function plainBrackets(text: string): Record<string, string> {
  return Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`editorBracketHighlight.foreground${n}`, text]));
}

/** Quiet syntax colors, so the diff highlights stay the strongest color on the page. */
function tokenRules(c: CodeColors): monaco.editor.ITokenThemeRule[] {
  const colors: [string, string][] = [
    ['', c.text],
    ['keyword', c.keyword],
    ['tag', c.keyword],
    ['metatag', c.keyword],
    ['string', c.string],
    ['regexp', c.string],
    ['attribute.value', c.string],
    ['number', c.string],
    ['constant', c.string],
    ['type', c.type],
    ['attribute.name', c.type],
    ['key', c.type],
    ['comment', c.comment],
    ['delimiter', c.text],
    ['variable', c.text],
    ['identifier', c.text],
  ];
  return [
    ...colors.map(([token, color]) => ({ token, foreground: color.slice(1) })),
    { token: 'strong', fontStyle: 'bold' },
    { token: 'emphasis', fontStyle: 'italic' },
  ];
}

// Keep these in step with the CSS variables in viewer.css
monaco.editor.defineTheme(DARK_THEME, {
  base: 'vs-dark',
  inherit: false,
  rules: tokenRules({ keyword: '#bcb3f2', string: '#dcbb8c', type: '#8fc9d8', comment: '#7f8a82', text: '#eceeea' }),
  colors: {
    ...plainBrackets('#eceeea'),
    'editor.background': '#151716',
    'editor.foreground': '#eceeea',
    'editorGutter.background': '#151716',
    'editorLineNumber.foreground': '#7f8982',
    'editorLineNumber.activeForeground': '#7f8982',
    'editor.selectionBackground': '#4a5a6e99',
    'editorStickyScroll.background': '#151716',
    'editorStickyScrollHover.background': '#272b28',
    'editorWidget.background': '#1b1e1c',
    'diffEditor.border': '#151716',
    'diffEditor.insertedLineBackground': '#4fd07f1a',
    'diffEditor.insertedTextBackground': '#4fd07f55',
    'diffEditorGutter.insertedLineBackground': '#4fd07f1a',
    'diffEditor.removedLineBackground': '#f0646c1c',
    'diffEditorOverview.insertedForeground': '#7fcf9866',
    'diffEditorOverview.removedForeground': '#f29aa066',
    'editorOverviewRuler.border': '#00000000',
    'scrollbarSlider.background': '#a3aba433',
    'diffEditor.removedTextBackground': '#f0646c5c',
    'diffEditorGutter.removedLineBackground': '#f0646c1c',
    'diffEditor.unchangedRegionBackground': '#121413',
    'diffEditor.unchangedRegionForeground': '#a3aba4',
    'diffEditor.unchangedRegionShadow': '#00000000',
    'diffEditor.unchangedCodeBackground': '#00000000',
    'scrollbar.shadow': '#00000000',
  },
});

monaco.editor.defineTheme(LIGHT_THEME, {
  base: 'vs',
  inherit: false,
  rules: tokenRules({ keyword: '#5b48b8', string: '#8a5510', type: '#14677c', comment: '#677169', text: '#1c201d' }),
  colors: {
    ...plainBrackets('#1c201d'),
    'editor.background': '#ffffff',
    'editor.foreground': '#1c201d',
    'editorGutter.background': '#ffffff',
    'editorLineNumber.foreground': '#5f6962',
    'editorLineNumber.activeForeground': '#5f6962',
    'editorStickyScroll.background': '#ffffff',
    'editorStickyScrollHover.background': '#e6e9e4',
    'editorWidget.background': '#f5f6f4',
    'diffEditor.border': '#ffffff',
    'diffEditor.insertedLineBackground': '#1f9d4d1a',
    'diffEditor.insertedTextBackground': '#1f9d4d4d',
    'diffEditorGutter.insertedLineBackground': '#1f9d4d1a',
    'diffEditor.removedLineBackground': '#e0454d17',
    'diffEditorOverview.insertedForeground': '#1d754066',
    'diffEditorOverview.removedForeground': '#b0333a66',
    'editorOverviewRuler.border': '#00000000',
    'scrollbarSlider.background': '#56605933',
    'diffEditor.removedTextBackground': '#e0454d42',
    'diffEditorGutter.removedLineBackground': '#e0454d17',
    'diffEditor.unchangedRegionBackground': '#f8f9f7',
    'diffEditor.unchangedRegionForeground': '#566059',
    'diffEditor.unchangedRegionShadow': '#00000000',
    'diffEditor.unchangedCodeBackground': '#00000000',
    'scrollbar.shadow': '#00000000',
  },
});

/** Monaco measures character widths once, so the bundled font has to be ready before an editor is created. */
export async function loadEditorFont(): Promise<void> {
  try {
    await document.fonts.load("13px 'Geist Mono Variable'");
  } catch {
    // Fall back to the system monospace font
  }
}

export { monaco };
