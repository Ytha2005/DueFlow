import {
  applyOverlays,
  createEmptyStore,
  decryptVaultPayload,
  encryptVaultPayload,
  generateSyncCredentials,
  getAdapter,
  mergeOverlays,
  mergePlatformCourses,
  mergePlatformTasks,
  PLATFORM_META,
  PLATFORM_ORDER,
  sortTasksForFocus,
  submitPlatformFeedbackToFeishu,
  syncPlatformsIsolated,
  type AdapterSyncResult,
  type CampusSchoolId,
  type DataMode,
  type DueFlowStoreData,
  type EncryptedVaultEnvelope,
  type HttpClient,
  type HttpRequestOptions,
  type HttpResponse,
  type MobileSyncConfig,
  type PlatformId,
  type PlatformRequestFeedback,
  type SyncVaultPayload,
  type ThemeMode,
  type UserTaskOverlay,
  type YuketangVariant,
} from '@dueflow/core';

const STORAGE_KEY = 'dueflow_extension_store_v1';
const TOKEN_CACHE_KEY = 'dueflow_extension_token_cache_v1';
const AUTO_SYNC_ALARM = 'dueflow-auto-sync';

async function loadTokenCache(): Promise<Record<string, string>> {
  const res = await chrome.storage.local.get(TOKEN_CACHE_KEY);
  const raw = res[TOKEN_CACHE_KEY];
  return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
}

async function mergeTokenCache(entries: Record<string, string>): Promise<void> {
  const cur = await loadTokenCache();
  await chrome.storage.local.set({ [TOKEN_CACHE_KEY]: { ...cur, ...entries } });
}

async function deleteTokenCacheKeys(keys: string[]): Promise<void> {
  const cur = await loadTokenCache();
  let changed = false;
  for (const k of keys) {
    if (k in cur) {
      delete cur[k];
      changed = true;
    }
  }
  if (changed) {
    await chrome.storage.local.set({ [TOKEN_CACHE_KEY]: cur });
  }
}

async function loadStore(): Promise<DueFlowStoreData> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const raw = result[STORAGE_KEY] as Partial<DueFlowStoreData> | undefined;
  const base = createEmptyStore();
  if (!raw) {
    await chrome.storage.local.set({ [STORAGE_KEY]: base });
    return base;
  }
  const mergedPlatforms = { ...base.platforms, ...(raw.platforms ?? {}) };
  for (const pid of Object.keys(mergedPlatforms) as PlatformId[]) {
    if (!mergedPlatforms[pid].connected) {
      mergedPlatforms[pid] = { ...mergedPlatforms[pid], lastError: undefined };
    }
  }
  return {
    ...base,
    ...raw,
    dataMode: 'real',
    platforms: mergedPlatforms,
    mobileSync: { ...base.mobileSync, ...(raw.mobileSync ?? {}), lastError: undefined },
    overlays: raw.overlays ?? {},
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    courses: Array.isArray(raw.courses) ? raw.courses : [],
  };
}

async function saveStore(store: DueFlowStoreData): Promise<DueFlowStoreData> {
  const next: DueFlowStoreData = { ...store, updatedAt: new Date().toISOString() };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  await refreshActionBadge(next);
  return next;
}

async function refreshActionBadge(store: DueFlowStoreData): Promise<void> {
  const now = Date.now();
  const in24h = now + 24 * 3600 * 1000;
  const urgentCount =
    store.dataMode === 'real'
      ? store.tasks.filter(
          (t) => !t.completed && t.dueAt && new Date(t.dueAt).getTime() <= in24h
        ).length
      : 0;
  await chrome.action.setBadgeText({ text: urgentCount > 0 ? String(urgentCount) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#EF4444' });
}

function createExtensionHttpClient(): HttpClient {
  return {
    async request(url: string, options?: HttpRequestOptions): Promise<HttpResponse> {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? 15000);
      try {
        const res = await fetch(url, {
          method: options?.method ?? 'GET',
          headers: options?.headers,
          body: options?.body,
          credentials: 'include',
          redirect: 'follow',
          signal: controller.signal,
        });
        const text = await res.text();
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
        return {
          status: res.status,
          ok: res.ok,
          url: res.url || url,
          headers,
          text,
        };
      } finally {
        clearTimeout(timeout);
      }
    },

    async getCookieValue(domainOrUrl: string, name: string): Promise<string | null> {
      try {
        const cookie = await chrome.cookies.get({ url: domainOrUrl, name });
        if (cookie?.value) return cookie.value;
        const all = await chrome.cookies.getAll({ name });
        if (all[0]?.value) return all[0].value;
      } catch {
        // fall through to cached localStorage tokens
      }
      try {
        const cache = await loadTokenCache();
        return cache[name] ?? null;
      } catch {
        return null;
      }
    },

    async signZhihuishuGateway(
      keyId: number,
      payload: Record<string, unknown>
    ): Promise<{ secretStr: string; date: number } | null> {
      let createdTabId: number | null = null;
      try {
        const existingTabs = await chrome.tabs.query({
          url: ['https://onlineweb.zhihuishu.com/*', 'https://onlinestuh5.zhihuishu.com/*'],
        });
        let tabId = existingTabs[0]?.id ?? null;

        if (!tabId) {
          const tab = await chrome.tabs.create({
            url: 'https://onlineweb.zhihuishu.com/onlinestuh5',
            active: false,
          });
          tabId = tab.id ?? null;
          createdTabId = tabId;
          if (!tabId) return null;
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 9000);
            const onUpdated = (id: number, info: { status?: string }) => {
              if (id === tabId && info.status === 'complete') {
                clearTimeout(timeout);
                chrome.tabs.onUpdated.removeListener(onUpdated);
                resolve();
              }
            };
            chrome.tabs.onUpdated.addListener(onUpdated);
          });
        }

        const results = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          args: [keyId, payload],
          func: async (kid: number, body: Record<string, unknown>) => {
            const w = window as unknown as {
              labc?: (id: number) => Promise<string>;
              yxyz?: (p: Record<string, unknown>, k: string) => string;
              __dueflowZhsKeys?: Record<number, string>;
            };
            for (let i = 0; i < 25; i += 1) {
              if (typeof w.labc === 'function' && typeof w.yxyz === 'function') break;
              await new Promise((r) => setTimeout(r, 150));
            }
            if (typeof w.labc !== 'function' || typeof w.yxyz !== 'function') return null;
            w.__dueflowZhsKeys = w.__dueflowZhsKeys || {};
            let k = w.__dueflowZhsKeys[kid];
            if (!k) {
              k = await w.labc(kid);
              if (k) w.__dueflowZhsKeys[kid] = k;
            }
            if (!k) return null;
            const secretStr = w.yxyz(body, k);
            return typeof secretStr === 'string' && secretStr
              ? { secretStr, date: Date.now() }
              : null;
          },
        });
        return (results?.[0]?.result as { secretStr: string; date: number } | null) ?? null;
      } catch {
        return null;
      } finally {
        if (createdTabId !== null) {
          void chrome.tabs.remove(createdTabId).catch(() => {});
        }
      }
    },
  };
}

function applySyncResultToStore(
  cur: DueFlowStoreData,
  result: AdapterSyncResult
): DueFlowStoreData {
  const prevPlat = cur.platforms[result.platform];
  if (!result.ok) {
    return {
      ...cur,
      platforms: {
        ...cur.platforms,
        [result.platform]: {
          ...prevPlat,
          connected: result.errorCode === 'AUTH_EXPIRED' ? false : prevPlat.connected,
          lastCheckedAt: result.syncedAt,
          lastError: {
            code: result.errorCode ?? 'UNKNOWN_ERROR',
            message: result.errorMessage || '同步失败',
            at: result.syncedAt,
          },
        },
      },
    };
  }

  const nextTasks = mergePlatformTasks(cur.tasks, result.platform, result.tasks, cur.overlays);
  const nextCourses = mergePlatformCourses(cur.courses, result.platform, result.courses);

  return {
    ...cur,
    tasks: nextTasks,
    courses: nextCourses,
    platforms: {
      ...cur.platforms,
      [result.platform]: {
        ...prevPlat,
        connected: true,
        accountName: result.accountName || prevPlat.accountName,
        lastCheckedAt: result.syncedAt,
        lastSyncedAt: result.syncedAt,
        lastError: undefined,
        taskCount: nextTasks.filter((t) => t.platform === result.platform).length,
        courseCount: nextCourses.filter((c) => c.platform === result.platform).length,
      },
    },
  };
}

async function clearPlatformCookies(platform: PlatformId): Promise<void> {
  const domains = PLATFORM_META[platform].domains;
  for (const domain of domains) {
    const cookies = await chrome.cookies.getAll({ domain });
    for (const c of cookies) {
      const protocol = c.secure ? 'https:' : 'http:';
      const cleanDomain = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
      await chrome.cookies.remove({
        url: `${protocol}//${cleanDomain}${c.path}`,
        name: c.name,
      });
    }
  }
}

async function syncExtensionMobileVault(): Promise<{ store: DueFlowStoreData; message: string }> {
  let cur = await loadStore();
  if (!cur.mobileSync.syncId || !cur.mobileSync.secretKey) {
    const creds = generateSyncCredentials();
    cur = await saveStore({
      ...cur,
      mobileSync: { ...cur.mobileSync, ...creds },
    });
  }

  const { enabled, serverUrl, syncId, secretKey } = cur.mobileSync;
  if (!enabled) throw new Error('手机 PWA 同步尚未开启。');
  if (!serverUrl) throw new Error('请先填写中转服务地址。');

  const endpoint = `${serverUrl.replace(/\/+$/, '')}/api/vault/${encodeURIComponent(syncId)}`;
  let mergedOverlays = { ...cur.overlays };
  let nextVersion = 1;

  try {
    const getRes = await fetch(endpoint, { method: 'GET' });
    if (getRes.ok) {
      const remoteEnv = (await getRes.json()) as EncryptedVaultEnvelope;
      nextVersion = (remoteEnv.version ?? 0) + 1;
      try {
        const remotePayload = await decryptVaultPayload(remoteEnv, secretKey);
        mergedOverlays = mergeOverlays(cur.overlays, remotePayload.overlays ?? {});
      } catch {
        // Key rotated locally
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await saveStore({
      ...cur,
      mobileSync: { ...cur.mobileSync, lastError: `无法连接中转服务：${msg}` },
    });
    throw new Error(`无法连接中转服务（${serverUrl}）：${msg}`);
  }

  const mergedTasks = sortTasksForFocus(applyOverlays(cur.tasks, mergedOverlays));
  const nowIso = new Date().toISOString();

  const payload: SyncVaultPayload = {
    schemaVersion: 1,
    exportedAt: nowIso,
    sourceDevice: 'extension',
    tasks: mergedTasks,
    courses: cur.courses,
    overlays: mergedOverlays,
    platformSummary: Object.values(cur.platforms).map((p) => ({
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
    throw new Error(`上传加密快照失败 (${putRes.status})`);
  }

  const saved = await saveStore({
    ...cur,
    tasks: mergedTasks,
    overlays: mergedOverlays,
    mobileSync: { ...cur.mobileSync, lastSyncedAt: nowIso, lastError: undefined },
  });
  return {
    store: saved,
    message: `已完成 AES-256-GCM 端到端加密同步（${mergedTasks.length} 条作业）`,
  };
}

async function handleMessage(msg: { type: string; payload?: Record<string, unknown> }) {
  const client = createExtensionHttpClient();
  const payload = msg.payload ?? {};

  switch (msg.type) {
    case 'store:get':
      return loadStore();

    case 'store:setDataMode': {
      const cur = await loadStore();
      return saveStore({ ...cur, dataMode: payload.mode as DataMode });
    }

    case 'store:setTheme': {
      const cur = await loadStore();
      return saveStore({ ...cur, theme: payload.theme as ThemeMode });
    }

    case 'store:setYuketangVariant': {
      const cur = await loadStore();
      const variant = payload.variant as YuketangVariant;
      return saveStore({
        ...cur,
        yuketangVariant: variant,
        platforms: {
          ...cur.platforms,
          yuketang: { ...cur.platforms.yuketang, domainVariant: variant },
        },
      });
    }

    case 'store:setCampusSchool': {
      const cur = await loadStore();
      return saveStore({
        ...cur,
        campusSchool: payload.school as CampusSchoolId,
      });
    }

    case 'feedback:submitPlatform': {
      return submitPlatformFeedbackToFeishu(payload as unknown as PlatformRequestFeedback, {
        sourceLabel: 'DueFlow Extension',
      });
    }

    case 'task:updateOverlay': {
      const cur = await loadStore();
      const taskId = payload.taskId as string;
      const patch = payload.patch as Partial<Omit<UserTaskOverlay, 'updatedAt'>>;
      const nowIso = new Date().toISOString();
      const prev = cur.overlays[taskId] ?? { updatedAt: nowIso };
      const overlays = { ...cur.overlays, [taskId]: { ...prev, ...patch, updatedAt: nowIso } };
      const tasks = sortTasksForFocus(applyOverlays(cur.tasks, overlays));
      return saveStore({ ...cur, overlays, tasks });
    }

    case 'platform:login': {
      const cur = await loadStore();
      const platform = payload.platform as PlatformId;
      const adapter = getAdapter(platform);
      const loginUrl = adapter.getLoginUrl({
        yuketangVariant: cur.yuketangVariant,
        campusSchool: cur.campusSchool,
      });
      await chrome.tabs.create({ url: loginUrl });
      return cur;
    }

    case 'platform:check': {
      const cur = await loadStore();
      const platform = payload.platform as PlatformId;
      const check = await getAdapter(platform).checkLogin(client, {
        yuketangVariant: cur.yuketangVariant,
        campusSchool: cur.campusSchool,
      });
      const nowIso = new Date().toISOString();
      return saveStore({
        ...cur,
        platforms: {
          ...cur.platforms,
          [platform]: {
            ...cur.platforms[platform],
            connected: check.loggedIn,
            accountName: check.accountName || cur.platforms[platform].accountName,
            lastCheckedAt: nowIso,
            lastError: check.loggedIn
              ? undefined
              : { code: check.errorCode ?? 'AUTH_EXPIRED', message: check.reason || '未登录', at: nowIso },
          },
        },
      });
    }

    case 'platform:sync': {
      const cur = await loadStore();
      const platform = payload.platform as PlatformId;
      const res = await getAdapter(platform).sync(client, {
        yuketangVariant: cur.yuketangVariant,
        campusSchool: cur.campusSchool,
      });
      let next = applySyncResultToStore(cur, res);
      if (res.ok && next.dataMode === 'demo') {
        next = { ...next, dataMode: 'real' };
      }
      return saveStore(next);
    }

    case 'token:cache': {
      const entries = (payload.entries ?? {}) as Record<string, string>;
      if (entries && typeof entries === 'object') {
        await mergeTokenCache(entries);
      }
      return { ok: true };
    }

    case 'platform:syncAll': {
      let cur = await loadStore();
      const connected = PLATFORM_ORDER.filter((p) => cur.platforms[p]?.connected);
      const targets = connected.length > 0 ? connected : PLATFORM_ORDER;
      const results = await syncPlatformsIsolated(targets, () => client, {
        yuketangVariant: cur.yuketangVariant,
        campusSchool: cur.campusSchool,
      });
      for (const r of results) {
        if (!r.ok && r.errorCode === 'AUTH_EXPIRED' && connected.length === 0) {
          continue;
        }
        cur = applySyncResultToStore(cur, r);
      }
      return saveStore(cur);
    }

    case 'platform:logout': {
      const cur = await loadStore();
      const platform = payload.platform as PlatformId;
      await clearPlatformCookies(platform);
      if (platform === 'ketangpai') await deleteTokenCacheKeys(['token']);
      if (platform === 'unipus') {
        await deleteTokenCacheKeys(['dueflow_unipus_jwt', 'dueflow_unipus_openid']);
      }
      return saveStore({
        ...cur,
        tasks: cur.tasks.filter((t) => t.platform !== platform),
        courses: cur.courses.filter((c) => c.platform !== platform),
        platforms: {
          ...cur.platforms,
          [platform]: {
            platform,
            connected: false,
            taskCount: 0,
            courseCount: 0,
            domainVariant: platform === 'yuketang' ? cur.yuketangVariant : undefined,
          },
        },
      });
    }

    case 'app:openExternal': {
      const url = String(payload.url ?? '');
      if (/^(https?:|forklearn:)/i.test(url)) {
        await chrome.tabs.create({ url });
      }
      return { ok: true };
    }

    case 'app:openDashboard': {
      const url = chrome.runtime.getURL('dashboard.html');
      const existing = await chrome.tabs.query({ url });
      if (existing[0]?.id) {
        await chrome.tabs.update(existing[0].id, { active: true });
      } else {
        await chrome.tabs.create({ url });
      }
      return { ok: true };
    }

    case 'mobileSync:updateConfig': {
      const cur = await loadStore();
      const patch = payload.patch as Partial<MobileSyncConfig>;
      let nextSync = { ...cur.mobileSync, ...patch };
      if (nextSync.enabled && (!nextSync.syncId || !nextSync.secretKey)) {
        nextSync = { ...nextSync, ...generateSyncCredentials() };
      }
      return saveStore({ ...cur, mobileSync: nextSync });
    }

    case 'mobileSync:resetKeys': {
      const cur = await loadStore();
      const creds = generateSyncCredentials();
      return saveStore({
        ...cur,
        mobileSync: {
          ...cur.mobileSync,
          ...creds,
          lastSyncedAt: undefined,
          lastError: undefined,
        },
      });
    }

    case 'mobileSync:syncNow':
      return syncExtensionMobileVault();

    default:
      throw new Error(`Unknown extension message: ${msg.type}`);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.create(AUTO_SYNC_ALARM, { periodInMinutes: 30 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== AUTO_SYNC_ALARM) return;
  void (async () => {
    const cur = await loadStore();
    const connected = PLATFORM_ORDER.filter((p) => cur.platforms[p]?.connected);
    if (connected.length === 0) return;
    const client = createExtensionHttpClient();
    const results = await syncPlatformsIsolated(connected, () => client, {
      yuketangVariant: cur.yuketangVariant,
      campusSchool: cur.campusSchool,
    });
    let latest = cur;
    for (const r of results) {
      if (r.ok) {
        latest = applySyncResultToStore(latest, r);
      }
    }
    await saveStore(latest);
  })().catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then((res) => sendResponse(res))
    .catch((err) => {
      sendResponse({ error: err instanceof Error ? err.message : String(err) });
    });
  return true;
});
