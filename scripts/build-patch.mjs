#!/usr/bin/env node
/**
 * Builds a cross-platform (~300 KB) DueFlow zero-signature incremental hot patch (.dfpatch)
 * + update.json + ping.txt for macOS and Windows.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectDesktopPatchFiles,
  packHotPatch,
} from '../packages/desktop/src/hot-updater.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const args = process.argv.slice(2);
const argVal = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : '';
};

const skipBuild = args.includes('--skip-build');
if (!skipBuild) {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmBin, ['run', 'build:core'], { cwd: root, stdio: 'inherit' });
  execFileSync(npmBin, ['run', 'build:ui'], { cwd: root, stdio: 'inherit' });
  execFileSync(npmBin, ['run', 'build:desktop'], { cwd: root, stdio: 'inherit' });
}

const pkg = JSON.parse(readFileSync(join(root, 'packages/desktop/package.json'), 'utf8'));
const version = argVal('--version') || pkg.version || '0.1.0';
const minShellVersion = argVal('--min-shell') || '0.1.0';
const latestShellVersion = argVal('--latest-shell') || '';
const shellNotes = argVal('--shell-notes') || '';
const notes = argVal('--notes') || `DueFlow v${version}`;
const outDir = argVal('--out') || join(root, 'release', `v${version}`);

const desktopDist = join(root, 'packages/desktop/dist');
const files = collectDesktopPatchFiles(desktopDist, version);
const packed = packHotPatch({ version, minShellVersion, files });

mkdirSync(outDir, { recursive: true });
const patchFile = `DueFlow-${version}-patch.dfpatch`;
const patchPath = join(outDir, patchFile);
writeFileSync(patchPath, packed.buffer);
writeFileSync(join(outDir, 'ping.txt'), 'ok\n', 'utf8');

const manifest = {
  version,
  mandatory: false,
  minShellVersion,
  ...(latestShellVersion ? { latestShellVersion } : {}),
  ...(shellNotes ? { shellNotes } : {}),
  publishedAt: new Date().toISOString().slice(0, 10),
  notes,
  patch: {
    file: patchFile,
    size: packed.size,
    sha256: packed.sha256,
    urls: [
      `https://pub-88819212f7fb4a5bb33f4fecda33450a.r2.dev/v${version}/${patchFile}`,
      `https://github.com/Ytha2005/DueFlow/releases/download/v${version}/${patchFile}`,
    ],
  },
  fullDownloadUrl: 'https://ythqwq.xyz/dueflow/#download',
};
writeFileSync(join(outDir, 'update.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`Built DueFlow hot patch: ${patchPath}`);
console.log(`  version=${version}  minShell=${minShellVersion}  files=${packed.fileCount}`);
console.log(
  `  compressed=${(packed.size / 1024).toFixed(1)} KB  raw=${(packed.uncompressedSize / 1024).toFixed(1)} KB`
);
console.log(`  sha256=${packed.sha256}`);
