import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

mkdirSync(resolve(pkgRoot, 'dist'), { recursive: true });

const shared = {
  entryPoints: [resolve(pkgRoot, 'src/index.ts')],
  bundle: true,
  sourcemap: true,
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
};

await Promise.all([
  build({
    ...shared,
    format: 'esm',
    outfile: resolve(pkgRoot, 'dist/index.js'),
  }),
  build({
    ...shared,
    format: 'cjs',
    outfile: resolve(pkgRoot, 'dist/index.cjs'),
  }),
]);
