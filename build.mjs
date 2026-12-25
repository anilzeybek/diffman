import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const distDir = path.resolve('dist');

fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// License texts for the code and fonts bundled into the extension.
// Monaco's own notices cover marked, but not the DOMPurify copy it vendors.
function writeThirdPartyNotices() {
  const sources = [
    ['monaco-editor', 'node_modules/monaco-editor/LICENSE'],
    ['monaco-editor third-party notices', 'node_modules/monaco-editor/ThirdPartyNotices.txt'],
    ['DOMPurify', 'node_modules/dompurify/LICENSE'],
    ['Geist', 'node_modules/@fontsource-variable/geist/LICENSE'],
    ['Geist Mono', 'node_modules/@fontsource-variable/geist-mono/LICENSE'],
  ];
  const text = sources
    .map(([name, file]) => `===== ${name} =====\n\n${fs.readFileSync(file, 'utf8').trim()}\n`)
    .join('\n\n');
  fs.writeFileSync(path.join(distDir, 'THIRD_PARTY_NOTICES.txt'), text);
}

function copyStaticAssets() {
  writeThirdPartyNotices();
  fs.copyFileSync('LICENSE', path.join(distDir, 'LICENSE'));
  fs.copyFileSync('manifest.json', path.join(distDir, 'manifest.json'));
  fs.copyFileSync('src/viewer/viewer.html', path.join(distDir, 'viewer.html'));
  for (const size of [16, 48, 128]) {
    fs.copyFileSync(`icons/icon${size}.png`, path.join(distDir, 'icons', `icon${size}.png`));
  }
}

const commonOptions = {
  bundle: true,
  sourcemap: false,
  minify: !watch,
  target: ['chrome120'],
  logLevel: 'info',
};

const builds = [
  // Viewer UI + Monaco Diff Editor + bundled CSS/fonts
  {
    ...commonOptions,
    entryPoints: ['src/viewer/viewer.ts'],
    outfile: 'dist/viewer.js',
    format: 'iife',
    loader: {
      '.ttf': 'file',
      '.woff': 'file',
      '.woff2': 'file',
      '.svg': 'dataurl',
    },
    assetNames: 'assets/[name]-[hash]',
  },
  // Monaco Web Worker (runs VS Code's advanced diff algorithm off-thread)
  {
    ...commonOptions,
    entryPoints: ['node_modules/monaco-editor/esm/vs/editor/editor.worker.js'],
    outfile: 'dist/editor.worker.js',
    format: 'iife',
  },
  // GitHub content script (injects 1-click "Diffman" button)
  {
    ...commonOptions,
    entryPoints: ['src/content/content.ts'],
    outfile: 'dist/content.js',
    format: 'iife',
  },
  // MV3 service worker
  {
    ...commonOptions,
    entryPoints: ['src/background/background.ts'],
    outfile: 'dist/background.js',
    format: 'esm',
  },
];

copyStaticAssets();

if (watch) {
  const contexts = await Promise.all(builds.map((opts) => esbuild.context(opts)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  console.log('Watching for changes…');
} else {
  await Promise.all(builds.map((opts) => esbuild.build(opts)));
  console.log('Build complete → dist/');
}
