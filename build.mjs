import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const watch = process.argv.includes('--watch');
const distDir = path.resolve('dist');

fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// Generate clean crisp PNG extension icons (no external image tools required)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const r = size * 0.18;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded square mask
      const dx = Math.max(r - x, 0, x - (size - 1 - r));
      const dy = Math.max(r - y, 0, y - (size - 1 - r));
      const inside = dx * dx + dy * dy <= r * r;

      if (!inside) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Base VS Code blue background (#0e639c) with dark split-diff interior
      const pad = Math.max(2, Math.round(size * 0.14));
      const mid = Math.floor(size / 2);
      const inInner = x >= pad && x < size - pad && y >= pad && y < size - pad;

      let R = 14, G = 99, B = 156, A = 255;

      if (inInner) {
        // Dark editor interior (#1e1e1e)
        R = 30; G = 30; B = 30;
        const barH = Math.max(1, Math.round(size * 0.08));
        const inRedBar = x >= pad + 1 && x < mid - 1 && y >= Math.round(size * 0.34) && y < Math.round(size * 0.34) + barH;
        const inGreenBar1 = x >= mid + 2 && x < size - pad - 1 && y >= Math.round(size * 0.34) && y < Math.round(size * 0.34) + barH;
        const inGreenBar2 = x >= mid + 2 && x < size - pad - 1 && y >= Math.round(size * 0.56) && y < Math.round(size * 0.56) + barH;
        const inDivider = x === mid;

        if (inDivider) {
          R = 70; G = 70; B = 75;
        } else if (inRedBar) {
          R = 248; G = 81; B = 73; // Diff red
        } else if (inGreenBar1 || inGreenBar2) {
          R = 63; G = 185; B = 80; // Diff green
        }
      }

      raw[px] = R;
      raw[px + 1] = G;
      raw[px + 2] = B;
      raw[px + 3] = A;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function copyStaticAssets() {
  fs.copyFileSync('manifest.json', path.join(distDir, 'manifest.json'));
  fs.copyFileSync('src/viewer/viewer.html', path.join(distDir, 'viewer.html'));
  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.join(distDir, 'icons', `icon${size}.png`), createIconPng(size));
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
  // GitHub content script (injects 1-click "VS Code Diff" button)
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
