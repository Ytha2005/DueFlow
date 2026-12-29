import {
  buildDemoDataset,
  decryptVaultPayload,
  encryptVaultPayload,
  generateSyncCredentials,
  mergeOverlays,
  type EncryptedVaultEnvelope,
  type SyncVaultPayload,
} from '@dueflow/core';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSyncServer } from '../src/app.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pwaPublicDir = resolve(__dirname, '../../ui/dist-pwa');

describe('@dueflow/sync-server zero-knowledge E2EE relay & Mobile PWA host', () => {
  let dataDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'dueflow-vault-test-'));
    const server = createSyncServer({ dataDir, publicDir: pwaPublicDir });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise<void>((res) => server.close(() => res()));
  });

  after(async () => {
    await closeServer();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('performs full Desktop -> Server (ciphertext only) -> Mobile PWA -> Desktop round-trip', async () => {
    const { syncId, secretKey } = generateSyncCredentials();
    const demo = buildDemoDataset(new Date('2026-12-28T10:00:00+08:00'));

    const desktopPayload: SyncVaultPayload = {
      schemaVersion: 1,
      exportedAt: '2026-12-28T02:00:00.000Z',
      sourceDevice: 'desktop',
      tasks: demo.tasks,
      courses: demo.courses,
      overlays: {},
      platformSummary: [{ platform: 'ketangpai', connected: true, taskCount: 2 }],
    };

    const env1 = await encryptVaultPayload(desktopPayload, secretKey, 1);
    const putRes = await fetch(`${baseUrl}/api/vault/${syncId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(env1),
    });
    assert.equal(putRes.status, 200);

    // Proof of zero-knowledge storage: server disk file contains ZERO plaintext course/task names
    const storedFile = join(dataDir, `${syncId}.json`);
    assert.equal(existsSync(storedFile), true);
    const rawDisk = readFileSync(storedFile, 'utf-8');
    assert.ok(!rawDisk.includes('计算机组成原理'));
    assert.ok(!rawDisk.includes('数据结构与算法'));
    assert.ok(!rawDisk.includes(secretKey));

    // Mobile PWA pulls & decrypts locally, checks off task[0], and pushes encrypted update
    const getRes = await fetch(`${baseUrl}/api/vault/${syncId}`);
    assert.equal(getRes.status, 200);
    const fetchedEnv = (await getRes.json()) as EncryptedVaultEnvelope;
    const pwaDecrypted = await decryptVaultPayload(fetchedEnv, secretKey);
    assert.equal(pwaDecrypted.tasks.length, demo.tasks.length);

    const firstId = pwaDecrypted.tasks[0].id;
    const updatedOverlays = mergeOverlays(pwaDecrypted.overlays, {
      [firstId]: { completed: true, note: '已在手机勾选提交', updatedAt: '2026-12-28T03:00:00.000Z' },
    });

    const pwaPushEnv = await encryptVaultPayload(
      { ...pwaDecrypted, sourceDevice: 'pwa', overlays: updatedOverlays, exportedAt: '2026-12-28T03:00:00.000Z' },
      secretKey,
      2
    );
    const put2 = await fetch(`${baseUrl}/api/vault/${syncId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pwaPushEnv),
    });
    assert.equal(put2.status, 200);

    // Desktop pulls & decrypts the mobile edit
    const get2 = (await (await fetch(`${baseUrl}/api/vault/${syncId}`)).json()) as EncryptedVaultEnvelope;
    const desktopDecrypted = await decryptVaultPayload(get2, secretKey);
    assert.equal(desktopDecrypted.overlays[firstId]?.completed, true);
    assert.equal(desktopDecrypted.overlays[firstId]?.note, '已在手机勾选提交');
  });

  it('rejects plaintext payloads and invalid/path-traversal syncIds', async () => {
    const badIdRes = await fetch(`${baseUrl}/api/vault/..%2F..%2Fetc`, { method: 'GET' });
    assert.equal(badIdRes.status, 400);

    const { syncId } = generateSyncCredentials();
    const plaintextReject = await fetch(`${baseUrl}/api/vault/${syncId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tasks: [{ title: '明文不应被接收' }] }),
    });
    assert.equal(plaintextReject.status, 400);
  });

  it('serves health check and compiled Mobile PWA shell assets', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);

    const indexRes = await fetch(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.ok(html.includes('DueFlow'));

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
  });
});
