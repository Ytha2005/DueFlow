import {
  applyOverlays,
  decryptVaultPayload,
  encryptVaultPayload,
  mergeOverlays,
  sortTasksForFocus,
  type DueFlowStoreData,
  type EncryptedVaultEnvelope,
  type SyncVaultPayload,
} from '@dueflow/core';
import type { AtomicJsonStore } from './store.js';

export async function runDesktopMobileVaultSync(
  store: AtomicJsonStore
): Promise<{ store: DueFlowStoreData; message: string }> {
  const current = store.ensureMobileSyncCredentials();
  const { enabled, serverUrl, syncId, secretKey } = current.mobileSync;

  if (!enabled) {
    throw new Error('手机 PWA 同步尚未开启，请先点击「开启手机同步」。');
  }
  if (!serverUrl || !syncId || !secretKey) {
    throw new Error('请填写有效的中转服务地址。');
  }

  const endpoint = `${serverUrl.replace(/\/+$/, '')}/api/vault/${encodeURIComponent(syncId)}`;

  // 1. Pull remote encrypted vault first to merge any completion/note edits done on mobile PWA
  let mergedOverlays = { ...current.overlays };
  let nextVersion = 1;

  try {
    const getRes = await fetch(endpoint, { method: 'GET' });
    if (getRes.ok) {
      const remoteEnv = (await getRes.json()) as EncryptedVaultEnvelope;
      nextVersion = (remoteEnv.version ?? 0) + 1;
      try {
        const remotePayload = await decryptVaultPayload(remoteEnv, secretKey);
        mergedOverlays = mergeOverlays(current.overlays, remotePayload.overlays ?? {});
      } catch {
        // Key was likely rotated locally; overwrite with fresh encrypted payload
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    store.update((cur) => ({
      ...cur,
      mobileSync: { ...cur.mobileSync, lastError: `无法连接中转服务：${msg}` },
    }));
    throw new Error(`无法连接中转服务（${serverUrl}）：${msg}`);
  }

  // 2. Apply merged overlays locally and encrypt pure task payload (NEVER cookies/credentials!)
  const mergedTasks = sortTasksForFocus(applyOverlays(current.tasks, mergedOverlays));
  const nowIso = new Date().toISOString();

  const payload: SyncVaultPayload = {
    schemaVersion: 1,
    exportedAt: nowIso,
    sourceDevice: 'desktop',
    tasks: mergedTasks,
    courses: current.courses,
    overlays: mergedOverlays,
    platformSummary: Object.values(current.platforms).map((p) => ({
      platform: p.platform,
      connected: p.connected,
      lastSyncedAt: p.lastSyncedAt,
      taskCount: p.taskCount,
    })),
  };

  const envelope = await encryptVaultPayload(payload, secretKey, nextVersion);
  const putRes = await fetch(endpoint, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope),
  });

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    const msg = `上传加密快照失败 (${putRes.status})${errText ? `: ${errText}` : ''}`;
    store.update((cur) => ({
      ...cur,
      mobileSync: { ...cur.mobileSync, lastError: msg },
    }));
    throw new Error(msg);
  }

  const saved = store.update((cur) => ({
    ...cur,
    tasks: mergedTasks,
    overlays: mergedOverlays,
    mobileSync: {
      ...cur.mobileSync,
      lastSyncedAt: nowIso,
      lastError: undefined,
    },
  }));

  return {
    store: saved,
    message: `已完成 AES-256-GCM 端到端加密同步（${mergedTasks.length} 条作业）`,
  };
}
