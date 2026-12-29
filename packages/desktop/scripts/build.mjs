import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const distDir = resolve(pkgRoot, 'dist');
const buildAssetsDir = resolve(pkgRoot, 'build');
const uiDist = resolve(pkgRoot, '../ui/dist');
const rendererDest = resolve(distDir, 'renderer');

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

function generateAppIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const pad = size * 0.08;
  const boxSize = size - pad * 2;
  const radius = boxSize * 0.23;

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
    raw[rowOff] = 0;
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const lx = px - pad;
      const ly = py - pad;
      const dx = Math.max(radius - lx, 0, lx - (boxSize - radius));
      const dy = Math.max(radius - ly, 0, ly - (boxSize - radius));
      const insideOuter = Math.hypot(dx, dy) <= radius;

      const off = rowOff + 1 + x * 4;
      if (!insideOuter) {
        raw[off] = 0;
        raw[off + 1] = 0;
        raw[off + 2] = 0;
        raw[off + 3] = 0;
        continue;
      }

      // Inner white rounded calendar card
      const cx0 = size * 0.21;
      const cy0 = size * 0.24;
      const cw = size * 0.58;
      const ch = size * 0.54;
      const cr = size * 0.1;
      const cdx = Math.max(cr - (px - cx0), 0, px - cx0 - (cw - cr));
      const cdy = Math.max(cr - (py - cy0), 0, py - cy0 - (ch - cr));
      const insideCard = Math.hypot(cdx, cdy) <= cr;

      if (insideCard) {
        const stroke = size * 0.042;
        const d1 = distToSegment(px, py, size * 0.35, size * 0.58, size * 0.46, size * 0.68);
        const d2 = distToSegment(px, py, size * 0.46, size * 0.68, size * 0.66, size * 0.47);
        if (Math.min(d1, d2) <= stroke) {
          raw[off] = 5;
          raw[off + 1] = 150;
          raw[off + 2] = 105;
          raw[off + 3] = 255;
        } else if (py < cy0 + ch * 0.26) {
          // Soft emerald header strip
          raw[off] = 236;
          raw[off + 1] = 253;
          raw[off + 2] = 245;
          raw[off + 3] = 255;
        } else {
          raw[off] = 255;
          raw[off + 1] = 255;
          raw[off + 2] = 255;
          raw[off + 3] = 255;
        }
      } else {
        const g = (lx + ly) / (boxSize * 2);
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
  ihdr[8] = 8;
  ihdr[9] = 6;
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

mkdirSync(distDir, { recursive: true });
mkdirSync(buildAssetsDir, { recursive: true });

if (!existsSync(resolve(buildAssetsDir, 'icon.png'))) {
  writeFileSync(resolve(buildAssetsDir, 'icon.png'), generateAppIconPng(512));
}

await Promise.all([
  build({
    entryPoints: [resolve(pkgRoot, 'src/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    outfile: resolve(distDir, 'main.cjs'),
    sourcemap: true,
  }),
  build({
    entryPoints: [resolve(pkgRoot, 'src/app-runtime.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    outfile: resolve(distDir, 'app-runtime.cjs'),
    sourcemap: true,
  }),
  build({
    entryPoints: [resolve(pkgRoot, 'src/preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    outfile: resolve(distDir, 'preload.cjs'),
    sourcemap: false,
  }),
]);

if (existsSync(uiDist)) {
  rmSync(rendererDest, { recursive: true, force: true });
  cpSync(uiDist, rendererDest, { recursive: true });
} else {
  console.warn('[desktop build] Warning: packages/ui/dist not found. Run build:ui first.');
}
