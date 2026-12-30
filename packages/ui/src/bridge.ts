import {
  applyOverlays,
  createEmptyStore,
  decryptVaultPayload,
  encryptVaultPayload,
  generateSyncCredentials,
  mergeOverlays,
  parsePairingHash,
  sortTasksForFocus,
  submitPlatformFeedbackToFeishu,
  type CampusSchoolId,
  type DataMode,
  type DueFlowStoreData,
  type EncryptedVaultEnvelope,
  type HotUpdateCheckResult,
  type HotUpdateInfo,
  type HotUpdateInstallResult,
  type LoginMode,
  type MobileSyncConfig,
  type PlatformCaptureSessionState,
  type PlatformId,
  type PlatformRequestFeedback,
  type SyncVaultPayload,
  type ThemeMode,
  type UserTaskOverlay,
  type YuketangVariant,
} from '@dueflow/core';

export type HostKind = 'electron' | 'extension' | 'pwa';

export interface HostBridge {
  readonly hostKind: HostKind;
  getStore(): Promise<DueFlowStoreData>;
  setDataMode(mode: DataMode): Promise<DueFlowStoreData>;
  setTheme(theme: ThemeMode): Promise<DueFlowStoreData>;
  setYuketangVariant(variant: YuketangVariant): Promise<DueFlowStoreData>;
  setCampusSchool(school: CampusSchoolId): Promise<DueFlowStoreData>;
  submitPlatformFeedback(input: PlatformRequestFeedback): Promise<{ ok: true; message: string }>;
  startPlatformCapture?(input: PlatformRequestFeedback): Promise<PlatformCaptureSessionState>;
  beginPlatformCapture?(): Promise<PlatformCaptureSessionState>;
  finishPlatformCapture?(): Promise<PlatformCaptureSessionState>;
  cancelPlatformCapture?(): Promise<PlatformCaptureSessionState>;
  getPlatformCaptureState?(): Promise<PlatformCaptureSessionState>;
  submitPlatformCapture?(): Promise<{ ok: true; partsSent: number; message: string }>;
  exportPlatformCaptureJson?(): Promise<{ saved: boolean; filePath?: string }>;
  updateTaskOverlay(
    taskId: string,
    patch: Partial<Omit<UserTaskOverlay, 'updatedAt'>>
  ): Promise<DueFlowStoreData>;
  openPlatformLogin(platform: PlatformId, mode?: LoginMode): Promise<DueFlowStoreData>;
  checkPlatformLogin(platform: PlatformId): Promise<DueFlowStoreData>;
  syncPlatform(platform: PlatformId): Promise<DueFlowStoreData>;
  syncAllPlatforms(): Promise<DueFlowStoreData>;
  logoutPlatform(platform: PlatformId): Promise<DueFlowStoreData>;
  openExternal(url: string, platform?: PlatformId): Promise<void>;
  openFullDashboard?(): Promise<void>;
  updateMobileSyncConfig(patch: Partial<MobileSyncConfig>): Promise<DueFlowStoreData>;
  resetMobileSyncKeys(): Promise<DueFlowStoreData>;
  syncMobileVault(): Promise<{ store: DueFlowStoreData; message: string }>;
  pairFromUrl?(pairingUrlOrHash: string): Promise<{ store: DueFlowStoreData; message: string }>;
  unpairPwa?(): Promise<DueFlowStoreData>;
  getUpdateInfo?(): Promise<HotUpdateInfo>;
  checkForUpdate?(): Promise<HotUpdateCheckResult>;
  installHotUpdate?(): Promise<HotUpdateInstallResult>;
  relaunchForUpdate?(): Promise<void>;
}

declare global {
  interface Window {
    dueflowDesktop?: {
      invoke<T = unknown>(channel: string, payload?: unknown): Promise<T>;
      onStoreUpdated?(cb: (store: DueFlowStoreData) => void): () => void;
      onCaptureStateUpdated?(cb: (state: PlatformCaptureSessionState) => void): () => void;
    };
  }
}

function getChromeRuntime():
  | {
      id?: string;
      sendMessage: (msg: unknown) => Promise<unknown>;
      getURL?: (path: string) => string;
    }
  | undefined {
  const g = globalThis as unknown as {
    chrome?: {
      runtime?: {
        id?: string;
        sendMessage: (msg: unknown) => Promise<unknown>;
        getURL?: (path: string) => string;
      };
    };
  };
  return g.chrome?.runtime?.id ? g.chrome.runtime : undefined;
}

export function detectHostKind(): HostKind {
  if (typeof window !== 'undefined' && window.dueflowDesktop) return 'electron';
  if (getChromeRuntime()) return 'extension';
  return 'pwa';
}

function createElectronBridge(): HostBridge {
  const api = window.dueflowDesktop!;
  return {
    hostKind: 'electron',
    getStore: () => api.invoke<DueFlowStoreData>('store:get'),
    setDataMode: (mode) => api.invoke<DueFlowStoreData>('store:setDataMode', { mode }),
    setTheme: (theme) => api.invoke<DueFlowStoreData>('store:setTheme', { theme }),
    setYuketangVariant: (variant) =>
      api.invoke<DueFlowStoreData>('store:setYuketangVariant', { variant }),
    setCampusSchool: (school) =>
      api.invoke<DueFlowStoreData>('store:setCampusSchool', { school }),
    submitPlatformFeedback: (input) =>
      api.invoke<{ ok: true; message: string }>('feedback:submitPlatform', input),
    startPlatformCapture: (input) =>
      api.invoke<PlatformCaptureSessionState>('capture:start', input),
    beginPlatformCapture: () => api.invoke<PlatformCaptureSessionState>('capture:begin'),
    finishPlatformCapture: () => api.invoke<PlatformCaptureSessionState>('capture:finish'),
    cancelPlatformCapture: () => api.invoke<PlatformCaptureSessionState>('capture:cancel'),
    getPlatformCaptureState: () => api.invoke<PlatformCaptureSessionState>('capture:getState'),
    submitPlatformCapture: () =>
      api.invoke<{ ok: true; partsSent: number; message: string }>('capture:submit'),
    exportPlatformCaptureJson: () =>
      api.invoke<{ saved: boolean; filePath?: string }>('capture:exportJson'),
    updateTaskOverlay: (taskId, patch) =>
      api.invoke<DueFlowStoreData>('task:updateOverlay', { taskId, patch }),
    openPlatformLogin: (platform, mode = 'qr') =>
      api.invoke<DueFlowStoreData>('platform:login', { platform, mode }),
    checkPlatformLogin: (platform) => api.invoke<DueFlowStoreData>('platform:check', { platform }),
    syncPlatform: (platform) => api.invoke<DueFlowStoreData>('platform:sync', { platform }),
    syncAllPlatforms: () => api.invoke<DueFlowStoreData>('platform:syncAll'),
    logoutPlatform: (platform) => api.invoke<DueFlowStoreData>('platform:logout', { platform }),
    openExternal: (url, platform) => api.invoke<void>('app:openExternal', { url, platform }),
    openFullDashboard: () => api.invoke<void>('app:openMainWindow'),
    updateMobileSyncConfig: (patch) =>
      api.invoke<DueFlowStoreData>('mobileSync:updateConfig', { patch }),
    resetMobileSyncKeys: () => api.invoke<DueFlowStoreData>('mobileSync:resetKeys'),
    syncMobileVault: () =>
      api.invoke<{ store: DueFlowStoreData; message: string }>('mobileSync:syncNow'),
    getUpdateInfo: () => api.invoke<HotUpdateInfo>('update:getInfo'),
    checkForUpdate: () => api.invoke<HotUpdateCheckResult>('update:check'),
    installHotUpdate: () => api.invoke<HotUpdateInstallResult>('update:install'),
    relaunchForUpdate: () => api.invoke<void>('update:relaunch'),
  };
}

function createExtensionBridge(): HostBridge {
  const rt = getChromeRuntime()!;
  const call = <T>(type: string, payload?: unknown) =>
    rt.sendMessage({ type, payload }) as Promise<T>;

  return {
    hostKind: 'extension',
    getStore: () => call<DueFlowStoreData>('store:get'),
    setDataMode: (mode) => call<DueFlowStoreData>('store:setDataMode', { mode }),
    setTheme: (theme) => call<DueFlowStoreData>('store:setTheme', { theme }),
    setYuketangVariant: (variant) =>
      call<DueFlowStoreData>('store:setYuketangVariant', { variant }),
    setCampusSchool: (school) =>
      call<DueFlowStoreData>('store:setCampusSchool', { school }),
    submitPlatformFeedback: (input) =>
      call<{ ok: true; message: string }>('feedback:submitPlatform', input),
    updateTaskOverlay: (taskId, patch) =>
      call<DueFlowStoreData>('task:updateOverlay', { taskId, patch }),
    openPlatformLogin: (platform, mode = 'qr') =>
      call<DueFlowStoreData>('platform:login', { platform, mode }),
    checkPlatformLogin: (platform) => call<DueFlowStoreData>('platform:check', { platform }),
    syncPlatform: (platform) => call<DueFlowStoreData>('platform:sync', { platform }),
    syncAllPlatforms: () => call<DueFlowStoreData>('platform:syncAll'),
    logoutPlatform: (platform) => call<DueFlowStoreData>('platform:logout', { platform }),
    openExternal: async (url, platform) => {
      await call('app:openExternal', { url, platform });
    },
    openFullDashboard: async () => {
      await call('app:openDashboard');
    },
    updateMobileSyncConfig: (patch) =>
      call<DueFlowStoreData>('mobileSync:updateConfig', { patch }),
    resetMobileSyncKeys: () => call<DueFlowStoreData>('mobileSync:resetKeys'),
    syncMobileVault: () =>
      call<{ store: DueFlowStoreData; message: string }>('mobileSync:syncNow'),
  };
}

const PWA_STORAGE_KEY = 'dueflow_pwa_store_v1';

function loadPwaStore(): DueFlowStoreData {
  try {
    const raw = localStorage.getItem(PWA_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as DueFlowStoreData;
    }
  } catch {
    // ignore corrupt localStorage
  }
  const initial = createEmptyStore();
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    initial.mobileSync.serverUrl = window.location.origin;
  }
  return initial;
}

function savePwaStore(store: DueFlowStoreData): DueFlowStoreData {
  const updated = { ...store, updatedAt: new Date().toISOString() };
  try {
    localStorage.setItem(PWA_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // ignore quota errors
  }
  return updated;
}

function createPwaBridge(): HostBridge {
  async function pullAndMergeVault(store: DueFlowStoreData): Promise<{
    store: DueFlowStoreData;
    message: string;
  }> {
    const { serverUrl, syncId, secretKey } = store.mobileSync;
    if (!serverUrl || !syncId || !secretKey) {
      throw new Error('尚未配对电脑端，请扫描电脑端二维码或粘贴配对链接。');
    }
    const endpoint = `${serverUrl.replace(/\/+$/, '')}/api/vault/${encodeURIComponent(syncId)}`;
    const res = await fetch(endpoint, { method: 'GET', cache: 'no-store' });
    if (res.status === 404) {
      return {
        store: savePwaStore({
          ...store,
          mobileSync: { ...store.mobileSync, lastError: '云端尚无数据，请先在电脑端点击「立即同步到手机」' },
        }),
        message: '中转站暂无数据，请先在电脑端同步一次。',
      };
    }
    if (!res.ok) {
      throw new Error(`同步服务器返回异常 (${res.status})`);
    }
    const envelope = (await res.json()) as EncryptedVaultEnvelope;
    const remotePayload = await decryptVaultPayload(envelope, secretKey);

    const mergedOverlays = mergeOverlays(store.overlays, remotePayload.overlays ?? {});
    const mergedTasks = sortTasksForFocus(applyOverlays(remotePayload.tasks ?? [], mergedOverlays));
    const nowIso = new Date().toISOString();

    const nextPlatforms = { ...store.platforms };
    for (const s of remotePayload.platformSummary ?? []) {
      nextPlatforms[s.platform] = {
        ...nextPlatforms[s.platform],
        connected: s.connected,
        lastSyncedAt: s.lastSyncedAt,
        taskCount: s.taskCount,
      };
    }

    // If local PWA had newer overlay edits, push the merged encrypted payload back!
    const hasLocalNewer = Object.entries(mergedOverlays).some(
      ([id, ov]) => !remotePayload.overlays?.[id] || ov.updatedAt > remotePayload.overlays[id].updatedAt
    );

    if (hasLocalNewer) {
      const pushPayload: SyncVaultPayload = {
        schemaVersion: 1,
        exportedAt: nowIso,
        sourceDevice: 'pwa',
        tasks: mergedTasks,
        courses: remotePayload.courses ?? [],
        overlays: mergedOverlays,
        platformSummary: remotePayload.platformSummary ?? [],
      };
      const nextEnvelope = await encryptVaultPayload(
        pushPayload,
        secretKey,
        (envelope.version ?? 0) + 1
      );
      await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextEnvelope),
      });
    }

    const updated = savePwaStore({
      ...store,
      dataMode: 'real',
      tasks: mergedTasks,
      courses: remotePayload.courses ?? [],
      overlays: mergedOverlays,
      platforms: nextPlatforms,
      mobileSync: {
        ...store.mobileSync,
        enabled: true,
        lastSyncedAt: nowIso,
        lastError: undefined,
      },
    });
    return { store: updated, message: `已端到端解密同步 ${mergedTasks.length} 条作业` };
  }

  async function pushPwaOverlayEdit(store: DueFlowStoreData): Promise<DueFlowStoreData> {
    const { enabled, serverUrl, syncId, secretKey } = store.mobileSync;
    if (!enabled || !serverUrl || !syncId || !secretKey) return store;
    try {
      const endpoint = `${serverUrl.replace(/\/+$/, '')}/api/vault/${encodeURIComponent(syncId)}`;
      const payload: SyncVaultPayload = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        sourceDevice: 'pwa',
        tasks: store.tasks,
        courses: store.courses,
        overlays: store.overlays,
        platformSummary: Object.values(store.platforms).map((p) => ({
          platform: p.platform,
          connected: p.connected,
          lastSyncedAt: p.lastSyncedAt,
          taskCount: p.taskCount,
        })),
      };
      const envelope = await encryptVaultPayload(payload, secretKey, Date.now());
      await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(envelope),
      });
      return savePwaStore({
        ...store,
        mobileSync: { ...store.mobileSync, lastSyncedAt: payload.exportedAt, lastError: undefined },
      });
    } catch {
      return store;
    }
  }

  return {
    hostKind: 'pwa',
    async getStore() {
      let store = loadPwaStore();
      // Auto-import #sync=<id>.<key> from scanned QR URL and immediately clean hash
      if (typeof window !== 'undefined' && window.location.hash.includes('sync=')) {
        const parsed = parsePairingHash(window.location.href);
        if (parsed) {
          store = savePwaStore({
            ...store,
            dataMode: 'real',
            mobileSync: {
              ...store.mobileSync,
              enabled: true,
              serverUrl: parsed.serverUrl || window.location.origin,
              syncId: parsed.syncId,
              secretKey: parsed.secretKey,
              lastError: undefined,
            },
          });
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          try {
            const pulled = await pullAndMergeVault(store);
            return pulled.store;
          } catch (err) {
            return savePwaStore({
              ...store,
              mobileSync: {
                ...store.mobileSync,
                lastError: err instanceof Error ? err.message : '拉取同步失败',
              },
            });
          }
        }
      }
      return store;
    },
    async setDataMode(mode) {
      return savePwaStore({ ...loadPwaStore(), dataMode: mode });
    },
    async setTheme(theme) {
      return savePwaStore({ ...loadPwaStore(), theme });
    },
    async setYuketangVariant(variant) {
      return savePwaStore({ ...loadPwaStore(), yuketangVariant: variant });
    },
    async setCampusSchool(school) {
      return savePwaStore({
        ...loadPwaStore(),
        campusSchool: school,
      });
    },
    async submitPlatformFeedback(input) {
      return submitPlatformFeedbackToFeishu(input, { sourceLabel: 'DueFlow PWA' });
    },
    async updateTaskOverlay(taskId, patch) {
      const store = loadPwaStore();
      const nowIso = new Date().toISOString();
      const prev = store.overlays[taskId] ?? { updatedAt: nowIso };
      const overlays = {
        ...store.overlays,
        [taskId]: { ...prev, ...patch, updatedAt: nowIso },
      };
      const tasks = sortTasksForFocus(applyOverlays(store.tasks, overlays));
      const saved = savePwaStore({ ...store, overlays, tasks });
      return pushPwaOverlayEdit(saved);
    },
    async openPlatformLogin() {
      return loadPwaStore();
    },
    async checkPlatformLogin() {
      return loadPwaStore();
    },
    async syncPlatform() {
      const { store } = await pullAndMergeVault(loadPwaStore());
      return store;
    },
    async syncAllPlatforms() {
      const { store } = await pullAndMergeVault(loadPwaStore());
      return store;
    },
    async logoutPlatform() {
      return loadPwaStore();
    },
    async openExternal(url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    async updateMobileSyncConfig(patch) {
      const store = loadPwaStore();
      return savePwaStore({
        ...store,
        mobileSync: { ...store.mobileSync, ...patch },
      });
    },
    async resetMobileSyncKeys() {
      const store = loadPwaStore();
      const creds = generateSyncCredentials();
      return savePwaStore({
        ...store,
        mobileSync: { ...store.mobileSync, ...creds },
      });
    },
    async syncMobileVault() {
      return pullAndMergeVault(loadPwaStore());
    },
    async pairFromUrl(pairingUrlOrHash) {
      const parsed = parsePairingHash(pairingUrlOrHash);
      if (!parsed) {
        throw new Error('无效的配对链接，请复制电脑端生成的完整配对链接。');
      }
      const store = loadPwaStore();
      const updated = savePwaStore({
        ...store,
        dataMode: 'real',
        mobileSync: {
          ...store.mobileSync,
          enabled: true,
          serverUrl: parsed.serverUrl || store.mobileSync.serverUrl || window.location.origin,
          syncId: parsed.syncId,
          secretKey: parsed.secretKey,
          lastError: undefined,
        },
      });
      return pullAndMergeVault(updated);
    },
    async unpairPwa() {
      const store = createEmptyStore();
      store.mobileSync.serverUrl = window.location.origin;
      return savePwaStore(store);
    },
  };
}

let cachedBridge: HostBridge | null = null;

export function getHostBridge(): HostBridge {
  if (!cachedBridge) {
    const kind = detectHostKind();
    cachedBridge =
      kind === 'electron'
        ? createElectronBridge()
        : kind === 'extension'
          ? createExtensionBridge()
          : createPwaBridge();
  }
  return cachedBridge;
}
