import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const distDir = resolve(pkgRoot, 'dist');
const uiExtDist = resolve(pkgRoot, '../ui/dist-extension');

// Pure-Node PNG generator (emerald rounded badge + crisp white checkmark) for MV3 icon sizes
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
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

function generateBadgePng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.24;

  const distToSegment = (px, py, ax, ay, bx, by) => {
    const abx = bx - ax;
    const aby = by - ay;
    const apx = px - ax;
    const apy = py - ay;
    const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / (abx * abx + aby * aby)));
    return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
  };

  for (let y = 0; y < size; y += 1) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dx = Math.max(radius - px, 0, px - (size - radius));
      const dy = Math.max(radius - py, 0, py - (size - radius));
      const inside = Math.hypot(dx, dy) <= radius;

      const off = rowOff + 1 + x * 4;
      if (!inside) {
        raw[off] = 0;
        raw[off + 1] = 0;
        raw[off + 2] = 0;
        raw[off + 3] = 0;
        continue;
      }

      // Checkmark strokes in normalized coordinates
      const stroke = size * 0.085;
      const d1 = distToSegment(px, py, size * 0.27, size * 0.52, size * 0.44, size * 0.69);
      const d2 = distToSegment(px, py, size * 0.44, size * 0.69, size * 0.74, size * 0.34);
      if (Math.min(d1, d2) <= stroke) {
        raw[off] = 255;
        raw[off + 1] = 255;
        raw[off + 2] = 255;
        raw[off + 3] = 255;
      } else {
        // Subtle emerald gradient
        const g = (px + py) / (size * 2);
        raw[off] = Math.round(16 - g * 12);
        raw[off + 1] = Math.round(185 - g * 65);
        raw[off + 2] = Math.round(129 - g * 42);
        raw[off + 3] = 255;
      }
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

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

rmSync(distDir, { recursive: true, force: true });
mkdirSync(resolve(distDir, 'icons'), { recursive: true });

// 1. Ensure extension UI bundle exists
if (!existsSync(uiExtDist)) {
  execSync('npm --workspace=@dueflow/ui run build:extension', {
    cwd: resolve(pkgRoot, '../..'),
    stdio: 'inherit',
  });
}

// 2. Copy UI assets into extension dist & create CSP-safe dashboard.html + popup.html
cpSync(uiExtDist, distDir, { recursive: true });
const baseHtml = readFileSync(resolve(distDir, 'index.html'), 'utf-8');
writeFileSync(resolve(distDir, 'dashboard.html'), baseHtml, 'utf-8');
const popupHtml = baseHtml
  .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-dueflow-view="popover">')
  .replace('<body>', '<body style="width:380px;min-height:460px;overflow-x:hidden;">');
writeFileSync(resolve(distDir, 'popup.html'), popupHtml, 'utf-8');
rmSync(resolve(distDir, 'index.html'), { force: true });
rmSync(resolve(distDir, 'sw.js'), { force: true });
rmSync(resolve(distDir, 'manifest.webmanifest'), { force: true });

// 3. Copy MV3 manifest & generate crisp PNG icons
cpSync(resolve(pkgRoot, 'manifest.json'), resolve(distDir, 'manifest.json'));
for (const sz of [16, 48, 128]) {
  writeFileSync(resolve(distDir, 'icons', `icon${sz}.png`), generateBadgePng(sz));
}

// 4. Bundle MV3 background service worker (ESM) + read-only SPA token bridge content script
await build({
  entryPoints: [resolve(pkgRoot, 'src/background.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  outfile: resolve(distDir, 'background.js'),
  sourcemap: false,
});

await build({
  entryPoints: [resolve(pkgRoot, 'src/token-bridge.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  outfile: resolve(distDir, 'token-bridge.js'),
  sourcemap: false,
});

// 5. Optional zip archive for Chrome Web Store / Edge Add-ons
if (process.argv.includes('--zip')) {
  const zipPath = resolve(pkgRoot, 'dueflow-extension.zip');
  rmSync(zipPath, { force: true });
  execSync(`zip -rq "${zipPath}" .`, { cwd: distDir, stdio: 'inherit' });
  console.log(`[extension] Packaged ${zipPath}`);
}
