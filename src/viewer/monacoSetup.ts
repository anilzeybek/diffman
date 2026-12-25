// Core Monaco editor API + all editor/diff features & basic syntax highlighters (no heavy TS/CSS/JSON workers)
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/features/register.all';
import 'monaco-editor/basic-languages/monaco.contribution';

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

// Authentic VS Code Dark+ theme with crisp diff line & intraline highlight contrast
monaco.editor.defineTheme('vscode-dark-plus', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#1e1e1e',
    'editor.foreground': '#d4d4d4',
    'diffEditor.insertedLineBackground': '#2ea04326',
    'diffEditor.insertedTextBackground': '#3fb95055',
    'diffEditor.removedLineBackground': '#f8514926',
    'diffEditor.removedTextBackground': '#f8514959',
    'diffEditor.unchangedRegionBackground': '#252526',
    'diffEditor.unchangedRegionForeground': '#a0a0a0',
    'diffEditor.diagonalFill': '#3c3c3c88',
    'editorGutter.background': '#1e1e1e',
  },
});

monaco.editor.defineTheme('vscode-light-plus', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#1f2328',
    'diffEditor.insertedLineBackground': '#dafbe180',
    'diffEditor.insertedTextBackground': '#abf2bcbb',
    'diffEditor.removedLineBackground': '#ffebe980',
    'diffEditor.removedTextBackground': '#ff818275',
    'diffEditor.unchangedRegionBackground': '#f6f8fa',
    'diffEditor.unchangedRegionForeground': '#57606a',
    'diffEditor.diagonalFill': '#d0d7de88',
  },
});

export { monaco };
