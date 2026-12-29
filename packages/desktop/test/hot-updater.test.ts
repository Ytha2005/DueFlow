import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  checkForHotUpdate,
  compareSemver,
  downloadAndInstallHotUpdate,
  isAllowedPatchPath,
  markBootHealthy,
  packHotPatch,
  prepareBootTarget,
  readUpdateState,
  rollbackActiveUpdate,
  unpackHotPatch,
} from '../src/hot-updater.js';

function makePatchFiles(version: string) {
  return [
    { path: 'package.json', data: JSON.stringify({ name: '@dueflow/desktop-patch', version }) },
    { path: 'app-runtime.cjs', data: `module.exports = { version: "${version}" };` },
    { path: 'preload.cjs', data: '// preload' },
    { path: 'renderer/index.html', data: `<html><body>DueFlow ${version}</body></html>` },
    { path: 'renderer/assets/app.js', data: 'console.log("ok");' },
  ];
}

describe('@dueflow/desktop zero-signature hot-updater', () => {
  it('compares semver and enforces strict patch path allowlist', () => {
    assert.ok(compareSemver('0.1.1', '0.1.0') > 0);
    assert.ok(compareSemver('0.2.0', '0.1.9') > 0);
    assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
    assert.equal(isAllowedPatchPath('app-runtime.cjs'), true);
    assert.equal(isAllowedPatchPath('preload.cjs'), true);
    assert.equal(isAllowedPatchPath('renderer/assets/index-123.js'), true);
    assert.equal(isAllowedPatchPath('../evil.cjs'), false);
    assert.equal(isAllowedPatchPath('renderer/../secret.txt'), false);
    assert.equal(isAllowedPatchPath('/etc/passwd'), false);
  });

  it('packs, unpacks, and rejects SHA-256 tampering', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'dueflow-hu-pack-'));
    try {
      const packed = packHotPatch({
        version: '0.1.1',
        minShellVersion: '0.1.0',
        files: makePatchFiles('0.1.1'),
      });
      const outDir = join(tmp, 'unpacked');
      const res = unpackHotPatch(packed.buffer, outDir, {
        expectedSha256: packed.sha256,
        expectedVersion: '0.1.1',
      });
      assert.equal(res.version, '0.1.1');
      assert.equal(res.fileCount, 5);
      assert.ok(existsSync(join(outDir, 'app-runtime.cjs')));
      assert.ok(readFileSync(join(outDir, 'renderer/index.html'), 'utf8').includes('0.1.1'));

      const tampered = Buffer.from(packed.buffer);
      tampered[tampered.length - 1] ^= 0xff;
      assert.throws(() =>
        unpackHotPatch(tampered, join(tmp, 'bad'), { expectedSha256: packed.sha256 })
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('performs full HTTP manifest check, download, install, boot health, and crash-loop rollback', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'dueflow-hu-http-'));
    const baseRoot = join(tmp, 'base');
    const updatesDir = join(tmp, 'updates');
    mkdirSync(join(baseRoot, 'renderer'), { recursive: true });
    writeFileSync(join(baseRoot, 'app-runtime.cjs'), 'base');
    writeFileSync(join(baseRoot, 'preload.cjs'), 'base');
    writeFileSync(join(baseRoot, 'renderer/index.html'), 'base');

    const packed = packHotPatch({
      version: '0.1.2',
      minShellVersion: '0.1.0',
      files: makePatchFiles('0.1.2'),
    });

    const server = createServer((req, res) => {
      if (req.url?.startsWith('/update.json')) {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            version: '0.1.2',
            minShellVersion: '0.1.0',
            publishedAt: '2026-12-29',
            notes: '修复部分平台接口解析',
            patch: {
              file: 'DueFlow-0.1.2-patch.dfpatch',
              size: packed.size,
              sha256: packed.sha256,
              urls: [`http://127.0.0.1:${port}/DueFlow-0.1.2-patch.dfpatch`],
            },
          })
        );
        return;
      }
      if (req.url?.startsWith('/DueFlow-0.1.2-patch.dfpatch')) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(packed.buffer);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const check = await checkForHotUpdate({
        currentVersion: '0.1.0',
        shellVersion: '0.1.0',
        updatesDir,
        manifestUrls: [`http://127.0.0.1:${port}/update.json`],
        allowLocalHttp: true,
      });
      assert.equal(check.available, true);
      assert.equal(check.mode, 'hot');
      assert.equal(check.latestVersion, '0.1.2');

      const installed = await downloadAndInstallHotUpdate({
        checkResult: check,
        updatesDir,
        shellVersion: '0.1.0',
        allowLocalHttp: true,
      });
      assert.equal(installed.ok, true);
      assert.equal(installed.version, '0.1.2');

      // 1st boot: pending -> bootAttempts=1
      const boot1 = prepareBootTarget({ baseRoot, updatesDir, shellVersion: '0.1.0' });
      assert.equal(boot1.isHotPatched, true);
      assert.equal(boot1.version, '0.1.2');
      assert.equal(readUpdateState(updatesDir).bootAttempts, 1);

      // Simulate 2nd boot without markBootHealthy -> bootAttempts=2
      const boot2 = prepareBootTarget({ baseRoot, updatesDir, shellVersion: '0.1.0' });
      assert.equal(boot2.isHotPatched, true);
      assert.equal(readUpdateState(updatesDir).bootAttempts, 2);

      // 3rd boot triggers automatic quarantine & rollback to base shell!
      const boot3 = prepareBootTarget({ baseRoot, updatesDir, shellVersion: '0.1.0' });
      assert.equal(boot3.isHotPatched, false);
      assert.equal(boot3.version, '0.1.0');
      assert.equal(boot3.rolledBackFrom, '0.1.2');
      assert.ok(readUpdateState(updatesDir).badVersions.includes('0.1.2'));

      // Check again now recommends 'full' because 0.1.2 was quarantined
      const checkAfter = await checkForHotUpdate({
        currentVersion: '0.1.0',
        shellVersion: '0.1.0',
        updatesDir,
        manifestUrls: [`http://127.0.0.1:${port}/update.json`],
        allowLocalHttp: true,
      });
      assert.equal(checkAfter.mode, 'full');

      // Also verify markBootHealthy & explicit rollbackActiveUpdate
      const reinstall = await downloadAndInstallHotUpdate({
        checkResult: check,
        updatesDir,
        shellVersion: '0.1.0',
        allowLocalHttp: true,
      });
      assert.equal(reinstall.ok, true);
      const bOk = prepareBootTarget({ baseRoot, updatesDir, shellVersion: '0.1.0' });
      markBootHealthy({ updatesDir, activeVersion: bOk.version });
      assert.equal(readUpdateState(updatesDir).pendingVersion, '');
      const rb = rollbackActiveUpdate({
        updatesDir,
        failedVersion: '0.1.2',
        baseRoot,
        shellVersion: '0.1.0',
      });
      assert.equal(rb.isHotPatched, false);
    } finally {
      server.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
