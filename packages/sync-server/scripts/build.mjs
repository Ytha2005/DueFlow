import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const distDir = resolve(pkgRoot, 'dist');
const uiPwaDist = resolve(pkgRoot, '../ui/dist-pwa');
const publicDest = resolve(distDir, 'public');

mkdirSync(distDir, { recursive: true });

if (!existsSync(uiPwaDist)) {
  execSync('npm --workspace=@dueflow/ui run build:pwa', {
    cwd: resolve(pkgRoot, '../..'),
    stdio: 'inherit',
  });
}

await build({
  entryPoints: [resolve(pkgRoot, 'src/server.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: resolve(distDir, 'server.js'),
  sourcemap: true,
});

rmSync(publicDest, { recursive: true, force: true });
cpSync(uiPwaDist, publicDest, { recursive: true });
