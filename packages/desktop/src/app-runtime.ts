import {
  buildDemoDataset,
  generateSyncCredentials,
  getAdapter,
  PLATFORM_ORDER,
  submitPlatformFeedbackToFeishu,
  syncPlatformsIsolated,
  type CampusSchoolId,
  type DataMode,
  type DueFlowStoreData,
  type HotUpdateCheckResult,
  type HotUpdateInfo,
  type LoginMode,
  type MobileSyncConfig,
  type PlatformId,
  type PlatformRequestFeedback,
  type ThemeMode,
  type UserTaskOverlay,
  type YuketangVariant,
} from '@dueflow/core';
import { app, BrowserWindow, ipcMain, net, powerMonitor, shell } from 'electron';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  appendNetMonitorLog,
  clearPlatformPartition,
  createElectronHttpClient,
  persistPlatformSessionCookies,
} from './electron-http.js';
import {
  checkForHotUpdate,
  DEFAULT_MANIFEST_URLS,
  downloadAndInstallHotUpdate,
} from './hot-updater.js';
import {
  openOfficialLoginWindow,
  openPlatformPageWindow,
  resolvePlatformFromUrl,
} from './login-window.js';
import { runDesktopMobileVaultSync } from './mobile-sync.js';
import { PlatformCaptureManager } from './platform-capture.js';
import { AtomicJsonStore } from './store.js';

export interface DesktopRuntimeContext {
  shellVersion: string;
  activeVersion: string;
  isHotPatched: boolean;
  updatesDir: string;
  rendererDir: string;
  preloadPath: string;
  markHealthy: () => void;
  relaunchForUpdate: () => void;
}

const IS_SMOKE = process.argv.includes('--smoke');
const IS_DIAG = process.argv.includes('--diag');
const OPEN_CONNECTORS = process.argv.includes('--open-connectors');

const KEEP_ALIVE_INTERVAL_MS = 25 * 60 * 1000;
const AUTO_SYNC_INTERVAL_MS = 30 * 60 * 1000;
const FOREGROUND_SYNC_COOLDOWN_MS = 10 * 60 * 1000;

export function startAppRuntime(ctx: DesktopRuntimeContext): void {
  let mainWindow: BrowserWindow | null = null;
  let store: AtomicJsonStore;
  let isQuitting = false;
  let keepAliveInterval: NodeJS.Timeout | null = null;
  let autoSyncInterval: NodeJS.Timeout | null = null;
  let resumeKeepAliveTimer: NodeJS.Timeout | null = null;
  let keepAliveRunning = false;
  let autoSyncRunning = false;
  let lastAutoSyncAt = 0;
  let lastUpdateCheck: HotUpdateCheckResult | null = null;

  const captureManager = new PlatformCaptureManager({
    rendererDir: ctx.rendererDir,
    preloadPath: ctx.preloadPath,
    getSourceLabel: () => `DueFlow Desktop (${process.platform} v${ctx.activeVersion})`,
    getMainWindow: () => mainWindow,
    onStateChange: (captureState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('capture:stateUpdated', captureState);
      }
    },
  });

  const getManifestUrls = (): string[] => {
    const override = process.env.DUEFLOW_UPDATE_URL?.trim();
    return override ? [override] : DEFAULT_MANIFEST_URLS;
  };

  function getRendererEntryUrl(query = ''): string {
    const devUrl = process.env.DUEFLOW_DEV_URL;
    if (devUrl) {
      return `${devUrl.replace(/\/+$/, '')}/${query}`;
    }
    const indexHtml = join(ctx.rendererDir, 'index.html');
    return `${pathToFileURL(indexHtml).toString()}${query}`;
  }

  function broadcastStore(next: DueFlowStoreData) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('store:updated', next);
    }
  }

  function getSyncOpts(cur: DueFlowStoreData) {
    return {
      yuketangVariant: cur.yuketangVariant,
      campusSchool: cur.campusSchool,
    };
  }

  async function syncConnectedAndCookieSessions(): Promise<void> {
    const cur = store.get();
    const syncOpts = getSyncOpts(cur);
    const targets: PlatformId[] = [];
    const { getPlatformSession } = await import('./electron-http.js');

    for (const p of PLATFORM_ORDER) {
      if (cur.platforms[p]?.connected) {
        targets.push(p);
        continue;
      }
      try {
        const cookies = await getPlatformSession(p).cookies.get({});
        if (cookies.length === 0) continue;
        const check = await getAdapter(p).checkLogin(createElectronHttpClient(p), syncOpts);
        if (check.loggedIn) targets.push(p);
      } catch {
        // keep disconnected silently
      }
    }
    if (targets.length === 0) return;
    lastAutoSyncAt = Date.now();
    const results = await syncPlatformsIsolated(
      targets,
      (p) => createElectronHttpClient(p),
      syncOpts
    );
    let latest = store.get();
    for (const res of results) {
      if (res.ok) {
        await persistPlatformSessionCookies(res.platform);
        latest = store.applySyncResult(res);
      } else if (res.errorCode === 'AUTH_EXPIRED') {
        latest = store.update((s) => ({
          ...s,
          platforms: {
            ...s.platforms,
            [res.platform]: {
              ...s.platforms[res.platform],
              connected: false,
              lastCheckedAt: res.syncedAt,
              lastError: undefined,
            },
          },
        }));
      } else {
        latest = store.applySyncResult(res);
      }
    }
    broadcastStore(latest);
  }

  async function runBackgroundKeepAlive(): Promise<void> {
    if (keepAliveRunning || isQuitting || IS_SMOKE || IS_DIAG || !store) return;
    keepAliveRunning = true;
    try {
      const cur = store.get();
      const { getPlatformSession } = await import('./electron-http.js');

      for (const p of PLATFORM_ORDER) {
        if (isQuitting) break;
        const connected = Boolean(cur.platforms[p]?.connected);
        if (!connected && p !== 'zhihuishu') continue;
        if (!connected) {
          const cookies = await getPlatformSession(p).cookies.get({}).catch(() => []);
          if (!cookies.some((c) => c.name === 'CASTGC')) continue;
        }

        const adapter = getAdapter(p);
        const client = createElectronHttpClient(p);
        const opts = getSyncOpts(cur);
        const check = adapter.keepAlive
          ? await adapter.keepAlive(client, opts)
          : await adapter.checkLogin(client, opts);

        if (check.loggedIn) {
          await persistPlatformSessionCookies(p);
          if (!connected) {
            const syncRes = await adapter.sync(client, opts);
            if (syncRes.ok) {
              await persistPlatformSessionCookies(p);
              const next = store.applySyncResult(syncRes);
              broadcastStore(next);
            }
          }
        }
      }
    } catch {
      // ignore transient wake/network errors silently
    } finally {
      keepAliveRunning = false;
    }
  }

  async function runSilentAutoSync(reason: 'interval' | 'foreground' | 'resume'): Promise<void> {
    if (autoSyncRunning || isQuitting || IS_SMOKE || IS_DIAG || !store) return;
    if (reason !== 'interval' && Date.now() - lastAutoSyncAt < FOREGROUND_SYNC_COOLDOWN_MS) {
      return;
    }
    const cur = store.get();
    const targets = PLATFORM_ORDER.filter((p) => cur.platforms[p]?.connected);
    if (targets.length === 0) return;

    autoSyncRunning = true;
    lastAutoSyncAt = Date.now();
    try {
      const results = await syncPlatformsIsolated(
        targets,
        (p) => createElectronHttpClient(p),
        getSyncOpts(cur)
      );
      let latest = store.get();
      let changed = false;
      for (const res of results) {
        if (res.ok) {
          await persistPlatformSessionCookies(res.platform);
          latest = store.applySyncResult(res);
          changed = true;
        } else if (res.errorCode === 'AUTH_EXPIRED') {
          latest = store.update((s) => ({
            ...s,
            platforms: {
              ...s.platforms,
              [res.platform]: {
                ...s.platforms[res.platform],
                connected: false,
                lastCheckedAt: res.syncedAt,
                lastError: undefined,
              },
            },
          }));
          changed = true;
        }
      }
      if (changed) {
        broadcastStore(latest);
      }
    } catch {
      // ignore transient offline/network errors silently
    } finally {
      autoSyncRunning = false;
    }
  }

  function startSessionKeepAliveLoop(): void {
    if (keepAliveInterval) clearInterval(keepAliveInterval);
    if (autoSyncInterval) clearInterval(autoSyncInterval);

    keepAliveInterval = setInterval(() => {
      void runBackgroundKeepAlive();
    }, KEEP_ALIVE_INTERVAL_MS);

    autoSyncInterval = setInterval(() => {
      void runSilentAutoSync('interval');
    }, AUTO_SYNC_INTERVAL_MS);

    powerMonitor.on('resume', () => {
      if (resumeKeepAliveTimer) clearTimeout(resumeKeepAliveTimer);
      resumeKeepAliveTimer = setTimeout(() => {
        void runBackgroundKeepAlive().finally(() => {
          void runSilentAutoSync('resume');
        });
      }, 4500);
    });
  }

  function createMainWindow(): BrowserWindow {
    const win = new BrowserWindow({
      width: 1180,
      height: 780,
      minWidth: 820,
      minHeight: 580,
      show: !IS_SMOKE,
      title: 'DueFlow — 高校作业与 DDL 聚合看板',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      autoHideMenuBar: process.platform !== 'darwin',
      backgroundColor: '#F5F6F8',
      webPreferences: {
        preload: ctx.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.on('close', (e) => {
      if (!isQuitting && !IS_SMOKE && process.platform === 'darwin') {
        e.preventDefault();
        win.hide();
      }
    });

    void win.loadURL(getRendererEntryUrl(OPEN_CONNECTORS ? '?tab=connectors' : ''));
    if (!IS_SMOKE && !IS_DIAG) {
      const maybeSyncOnForeground = () => {
        void runSilentAutoSync('foreground');
      };
      win.on('show', maybeSyncOnForeground);
      win.on('focus', maybeSyncOnForeground);
      win.webContents.once('did-finish-load', () => {
        ctx.markHealthy();
        lastAutoSyncAt = Date.now();
        void syncConnectedAndCookieSessions().catch(() => {});
      });
    }
    return win;
  }

  function openOrFocusMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
      mainWindow = createMainWindow();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  }

  async function syncAllConnectedPlatforms(): Promise<DueFlowStoreData> {
    const cur = store.get();
    const targets = PLATFORM_ORDER.filter((p) => cur.platforms[p]?.connected);
    const effectiveTargets = targets.length > 0 ? targets : PLATFORM_ORDER;
    lastAutoSyncAt = Date.now();
    const results = await syncPlatformsIsolated(
      effectiveTargets,
      (p) => createElectronHttpClient(p),
      getSyncOpts(cur)
    );
    let latest = cur;
    for (const res of results) {
      if (res.ok) {
        await persistPlatformSessionCookies(res.platform);
      }
      latest = store.applySyncResult(res);
    }
    broadcastStore(latest);
    return latest;
  }

  function registerIpcHandlers() {
    ipcMain.handle('store:get', () => store.get());

    ipcMain.handle('store:setDataMode', (_e, { mode }: { mode: DataMode }) => {
      const next = store.update((cur) => ({ ...cur, dataMode: mode }));
      broadcastStore(next);
      return next;
    });

    ipcMain.handle('store:setTheme', (_e, { theme }: { theme: ThemeMode }) => {
      const next = store.update((cur) => ({ ...cur, theme }));
      broadcastStore(next);
      return next;
    });

    ipcMain.handle('store:setYuketangVariant', (_e, { variant }: { variant: YuketangVariant }) => {
      const next = store.update((cur) => ({
        ...cur,
        yuketangVariant: variant,
        platforms: {
          ...cur.platforms,
          yuketang: { ...cur.platforms.yuketang, domainVariant: variant },
        },
      }));
      broadcastStore(next);
      return next;
    });

    ipcMain.handle('store:setCampusSchool', (_e, { school }: { school: CampusSchoolId }) => {
      const next = store.update((cur) => ({
        ...cur,
        campusSchool: school,
      }));
      broadcastStore(next);
      return next;
    });

    ipcMain.handle(
      'task:updateOverlay',
      (
        _e,
        { taskId, patch }: { taskId: string; patch: Partial<Omit<UserTaskOverlay, 'updatedAt'>> }
      ) => {
        const next = store.updateOverlay(taskId, patch);
        broadcastStore(next);
        return next;
      }
    );

    ipcMain.handle(
      'platform:login',
      async (_e, { platform, mode }: { platform: PlatformId; mode?: LoginMode }) => {
        const cleared = store.update((c) => ({
          ...c,
          platforms: {
            ...c.platforms,
            [platform]: { ...c.platforms[platform], lastError: undefined },
          },
        }));
        broadcastStore(cleared);
        const loginRes = await openOfficialLoginWindow(
          platform,
          getSyncOpts(cleared),
          mainWindow,
          mode ?? 'qr'
        );
        if (loginRes.loggedIn) {
          const adapter = getAdapter(platform);
          const syncRes = await adapter.sync(
            createElectronHttpClient(platform),
            getSyncOpts(store.get())
          );
          if (syncRes.ok) {
            await persistPlatformSessionCookies(platform);
          }
          appendNetMonitorLog('sync_after_login', {
            platform,
            ok: syncRes.ok,
            errorCode: syncRes.errorCode,
            errorMessage: syncRes.errorMessage,
            courseCount: syncRes.courses.length,
            taskCount: syncRes.tasks.length,
          });
          let next = store.applySyncResult(syncRes);
          if (next.dataMode === 'demo' && syncRes.ok) {
            next = store.update((c) => ({ ...c, dataMode: 'real' }));
          }
          broadcastStore(next);
          return next;
        }
        return store.get();
      }
    );

    ipcMain.handle('platform:check', async (_e, { platform }: { platform: PlatformId }) => {
      const adapter = getAdapter(platform);
      const check = await adapter.checkLogin(
        createElectronHttpClient(platform),
        getSyncOpts(store.get())
      );
      const nowIso = new Date().toISOString();
      const next = store.update((cur) => ({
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
              : {
                  code: check.errorCode ?? 'AUTH_EXPIRED',
                  message: check.reason || '未登录',
                  at: nowIso,
                },
          },
        },
      }));
      broadcastStore(next);
      return next;
    });

    ipcMain.handle('platform:sync', async (_e, { platform }: { platform: PlatformId }) => {
      const adapter = getAdapter(platform);
      const syncRes = await adapter.sync(
        createElectronHttpClient(platform),
        getSyncOpts(store.get())
      );
      if (syncRes.ok) {
        await persistPlatformSessionCookies(platform);
      }
      const next = store.applySyncResult(syncRes);
      broadcastStore(next);
      return next;
    });

    ipcMain.handle('platform:syncAll', () => syncAllConnectedPlatforms());

    ipcMain.handle('platform:logout', async (_e, { platform }: { platform: PlatformId }) => {
      await clearPlatformPartition(platform);
      const next = store.clearPlatformData(platform);
      broadcastStore(next);
      return next;
    });

    ipcMain.handle(
      'app:openExternal',
      async (_e, { url, platform }: { url: string; platform?: PlatformId }) => {
        if (!/^https?:/i.test(url)) return;
        const curStore = store.get();
        const targetPlatform = platform ?? resolvePlatformFromUrl(url, curStore.campusSchool);
        if (targetPlatform) {
          openPlatformPageWindow(targetPlatform, url, () => {
            const cur = store.get();
            if (cur.dataMode !== 'real' || !cur.platforms[targetPlatform]?.connected) return;
            const adapter = getAdapter(targetPlatform);
            void adapter
              .sync(createElectronHttpClient(targetPlatform), getSyncOpts(cur))
              .then(async (syncRes) => {
                if (!syncRes.ok) return;
                await persistPlatformSessionCookies(targetPlatform);
                const next = store.applySyncResult(syncRes);
                broadcastStore(next);
              })
              .catch(() => {});
          });
          return;
        }
        await shell.openExternal(url);
      }
    );

    ipcMain.handle('feedback:submitPlatform', async (_e, input: PlatformRequestFeedback) => {
      return submitPlatformFeedbackToFeishu(input, {
        sourceLabel: `DueFlow Desktop (${process.platform} v${ctx.activeVersion})`,
      });
    });

    ipcMain.handle('capture:start', async (_e, input: PlatformRequestFeedback) => {
      return captureManager.startSession(input);
    });

    ipcMain.handle('capture:begin', async () => {
      return captureManager.beginCapturing();
    });

    ipcMain.handle('capture:finish', async () => {
      return captureManager.finishCapturing();
    });

    ipcMain.handle('capture:cancel', async () => {
      return captureManager.cancelSession();
    });

    ipcMain.handle(
      'capture:navigate',
      (
        _e,
        { action, url }: { action: 'back' | 'forward' | 'reload' | 'home' | 'goto'; url?: string }
      ) => {
        captureManager.navigate(action, url);
      }
    );

    ipcMain.handle('capture:getState', () => {
      return captureManager.getState();
    });

    ipcMain.handle('capture:submit', async () => {
      return captureManager.submitCurrentReport();
    });

    ipcMain.handle('capture:exportJson', async () => {
      return captureManager.exportCurrentReportJson();
    });

    ipcMain.handle('app:openMainWindow', () => {
      openOrFocusMainWindow();
    });

    ipcMain.handle(
      'mobileSync:updateConfig',
      (_e, { patch }: { patch: Partial<MobileSyncConfig> }) => {
        let cur = store.get();
        if (patch.enabled && (!cur.mobileSync.syncId || !cur.mobileSync.secretKey)) {
          cur = store.ensureMobileSyncCredentials();
        }
        const next = store.update((c) => ({
          ...c,
          mobileSync: { ...c.mobileSync, ...patch },
        }));
        broadcastStore(next);
        return next;
      }
    );

    ipcMain.handle('mobileSync:resetKeys', () => {
      const creds = generateSyncCredentials();
      const next = store.update((cur) => ({
        ...cur,
        mobileSync: {
          ...cur.mobileSync,
          syncId: creds.syncId,
          secretKey: creds.secretKey,
          lastSyncedAt: undefined,
          lastError: undefined,
        },
      }));
      broadcastStore(next);
      return next;
    });

    ipcMain.handle('mobileSync:syncNow', async () => {
      const result = await runDesktopMobileVaultSync(store);
      broadcastStore(result.store);
      return result;
    });

    // Zero-signature incremental hot-update IPC
    ipcMain.handle('update:getInfo', (): HotUpdateInfo => ({
      currentVersion: ctx.activeVersion,
      shellVersion: ctx.shellVersion,
      isHotPatched: ctx.isHotPatched,
    }));

    const electronFetch = ((input: string | URL | Request, init?: RequestInit) =>
      net.fetch(input instanceof URL ? input.toString() : input, init)) as typeof fetch;

    ipcMain.handle('update:check', async () => {
      const res = await checkForHotUpdate({
        currentVersion: ctx.activeVersion,
        shellVersion: ctx.shellVersion,
        updatesDir: ctx.updatesDir,
        manifestUrls: getManifestUrls(),
        fetchImpl: electronFetch,
        allowLocalHttp: Boolean(process.env.DUEFLOW_UPDATE_URL),
      });
      lastUpdateCheck = res;
      return res;
    });

    ipcMain.handle('update:install', async () => {
      if (!lastUpdateCheck || !lastUpdateCheck.available || lastUpdateCheck.mode !== 'hot') {
        lastUpdateCheck = await checkForHotUpdate({
          currentVersion: ctx.activeVersion,
          shellVersion: ctx.shellVersion,
          updatesDir: ctx.updatesDir,
          manifestUrls: getManifestUrls(),
          fetchImpl: electronFetch,
          allowLocalHttp: Boolean(process.env.DUEFLOW_UPDATE_URL),
        });
      }
      return downloadAndInstallHotUpdate({
        checkResult: lastUpdateCheck,
        updatesDir: ctx.updatesDir,
        shellVersion: ctx.shellVersion,
        fetchImpl: electronFetch,
        allowLocalHttp: Boolean(process.env.DUEFLOW_UPDATE_URL),
      });
    });

    ipcMain.handle('update:relaunch', () => {
      isQuitting = true;
      ctx.relaunchForUpdate();
    });
  }

  async function runHeadlessSmokeTest(): Promise<void> {
    const tempUserData = mkdtempSync(join(tmpdir(), 'dueflow-smoke-'));
    try {
      store = new AtomicJsonStore(tempUserData);
      registerIpcHandlers();

      const rendererPath = join(ctx.rendererDir, 'index.html');
      if (!existsSync(rendererPath)) {
        throw new Error(`Renderer bundle missing at ${rendererPath}`);
      }

      const demo = buildDemoDataset();
      mainWindow = createMainWindow();

      const pageErrors: string[] = [];
      mainWindow.webContents.on('console-message', (event) => {
        if (event.level === 'error') pageErrors.push(event.message);
      });

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Renderer load timed out')), 12000);
        mainWindow!.webContents.once('did-finish-load', () => {
          clearTimeout(timeout);
          resolve();
        });
        mainWindow!.webContents.once('did-fail-load', (_e, code, desc) => {
          clearTimeout(timeout);
          reject(new Error(`Renderer failed to load: ${code} ${desc}`));
        });
      });

      await new Promise((r) => setTimeout(r, 600));
      const rootText = await mainWindow.webContents.executeJavaScript(
        `document.getElementById('root')?.innerText || ''`
      );

      if (
        !rootText.includes('DueFlow') ||
        !rootText.includes('作业') ||
        !rootText.includes('账号连接')
      ) {
        throw new Error(
          `Rendered UI did not contain expected DueFlow markers. Length=${rootText.length}`
        );
      }
      if (pageErrors.length > 0) {
        throw new Error(`Console errors during smoke test: ${pageErrors.join('; ')}`);
      }

      const report = {
        ok: true,
        mode: 'smoke',
        electronVersion: process.versions.electron,
        version: ctx.activeVersion,
        shellVersion: ctx.shellVersion,
        isHotPatched: ctx.isHotPatched,
        storeFileExists: existsSync(store.getFilePath()),
        demoTasksCount: demo.tasks.length,
        registeredPlatforms: PLATFORM_ORDER,
        renderedRootChars: rootText.length,
      };
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      isQuitting = true;
      app.exit(0);
    } catch (err) {
      process.stderr.write(`SMOKE_FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
      isQuitting = true;
      app.exit(1);
    } finally {
      rmSync(tempUserData, { recursive: true, force: true });
    }
  }

  async function runReadOnlyDiagnostics(): Promise<void> {
    try {
      store = new AtomicJsonStore(app.getPath('userData'));
      const cur = store.get();
      const out: Record<string, unknown> = {
        userData: app.getPath('userData'),
        version: ctx.activeVersion,
        yuketangVariant: cur.yuketangVariant,
        platforms: {},
      };

      const { getPlatformSession } = await import('./electron-http.js');

      for (const pid of PLATFORM_ORDER) {
        const ses = getPlatformSession(pid);
        const cookies = await ses.cookies.get({});
        const client = createElectronHttpClient(pid);
        const adapter = getAdapter(pid);
        const check = await adapter.checkLogin(client, getSyncOpts(cur));
        const syncRes = check.loggedIn ? await adapter.sync(client, getSyncOpts(cur)) : null;

        (out.platforms as Record<string, unknown>)[pid] = {
          cookieCount: cookies.length,
          check,
          sync: syncRes
            ? {
                ok: syncRes.ok,
                errorCode: syncRes.errorCode,
                errorMessage: syncRes.errorMessage,
                courses: syncRes.courses.map((c) => c.name),
                tasks: syncRes.tasks.map((t) => ({
                  course: t.courseName,
                  title: t.title,
                  dueAt: t.dueAt,
                  remoteCompleted: t.remoteCompleted,
                  status: t.description,
                })),
              }
            : null,
        };
      }

      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      isQuitting = true;
      app.exit(0);
    } catch (err) {
      process.stderr.write(
        `DIAG_ERROR: ${err instanceof Error ? err.stack || err.message : String(err)}\n`
      );
      isQuitting = true;
      app.exit(1);
    }
  }

  app.whenReady().then(() => {
    if (IS_SMOKE) {
      void runHeadlessSmokeTest();
      return;
    }
    if (IS_DIAG) {
      void runReadOnlyDiagnostics();
      return;
    }

    store = new AtomicJsonStore(app.getPath('userData'));
    registerIpcHandlers();
    mainWindow = createMainWindow();
    startSessionKeepAliveLoop();

    app.on('activate', () => {
      openOrFocusMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    void captureManager.dispose();
    if (keepAliveInterval) clearInterval(keepAliveInterval);
    if (autoSyncInterval) clearInterval(autoSyncInterval);
    if (resumeKeepAliveTimer) clearTimeout(resumeKeepAliveTimer);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
