import {
  applyOverlays,
  buildDemoDataset,
  sortTasksForFocus,
  type DueFlowStoreData,
  type HotUpdateCheckResult,
  type HotUpdateInfo,
  type LoginMode,
  type PlatformCaptureSessionState,
  type PlatformId,
  type PlatformRequestFeedback,
  type TaskItem,
  type ThemeMode,
  type UserTaskOverlay,
} from '@dueflow/core';
import {
  CheckCircle2,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getHostBridge } from './bridge';
import { CaptureReviewModal } from './components/CaptureReviewModal';
import { ConnectorsView } from './components/ConnectorsView';
import { FocusView } from './components/FocusView';
import { UpdateModal } from './components/UpdateModal';

const UPDATE_REMIND_BACKOFF_MS = [60 * 60 * 1000, 2 * 60 * 60 * 1000, 4 * 60 * 60 * 1000];
const UPDATE_POLL_INTERVAL_MS = 60 * 60 * 1000;
const UPDATE_FOCUS_MIN_GAP_MS = 30 * 60 * 1000;
const UPDATE_STARTUP_RETRY_MS = [4000, 12000, 30000];

type NavTab = 'focus' | 'connectors';

export function App() {
  const bridge = useMemo(() => getHostBridge(), []);
  const [store, setStore] = useState<DueFlowStoreData | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'connectors') {
      return 'connectors';
    }
    return 'focus';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [syncingPlatform, setSyncingPlatform] = useState<PlatformId | 'all' | null>(null);
  const [demoOverlays, setDemoOverlays] = useState<Record<string, UserTaskOverlay>>({});
  const [toast, setToast] = useState<string>('');
  const [updateInfo, setUpdateInfo] = useState<HotUpdateInfo | null>(null);
  const [updateModalData, setUpdateModalData] = useState<HotUpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [captureState, setCaptureState] = useState<PlatformCaptureSessionState | null>(null);

  const autoUpdateInFlightRef = useRef(false);
  const lastAutoCheckAtRef = useRef(0);
  const startupRetryAttemptRef = useRef(0);
  const startupRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredStateRef = useRef<{
    key: string;
    data: HotUpdateCheckResult;
    count: number;
    nextRemindAt: number;
  } | null>(null);

  const updateKeyOf = (r: HotUpdateCheckResult | null) =>
    r?.available ? `${r.mode}:${r.latestVersion}` : '';

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? '' : cur));
    }, 2600);
  };

  const openUpdateModalIfAllowed = useCallback(
    (res: HotUpdateCheckResult, opts?: { isStartup?: boolean; manual?: boolean }) => {
      if (!res?.available) return;
      const isMandatory = res.mode === 'full' && res.mandatory === true;
      const key = updateKeyOf(res);
      if (!isMandatory && !opts?.manual && !opts?.isStartup) {
        const def = deferredStateRef.current;
        if (def && def.key === key && Date.now() < def.nextRemindAt) {
          return;
        }
      }
      if (deferredTimerRef.current) {
        clearTimeout(deferredTimerRef.current);
        deferredTimerRef.current = null;
      }
      setUpdateModalData(res);
    },
    []
  );

  const runAutoUpdateCheck = useCallback(
    async (opts?: { isStartup?: boolean; isReminder?: boolean }) => {
      if (!bridge.checkForUpdate || autoUpdateInFlightRef.current) return false;
      autoUpdateInFlightRef.current = true;
      lastAutoCheckAtRef.current = Date.now();
      try {
        const res = await bridge.checkForUpdate();
        if (startupRetryTimerRef.current) {
          clearTimeout(startupRetryTimerRef.current);
          startupRetryTimerRef.current = null;
        }
        startupRetryAttemptRef.current = 0;
        if (res?.available) {
          openUpdateModalIfAllowed(res, { isStartup: opts?.isStartup });
        } else if (deferredStateRef.current) {
          deferredStateRef.current = null;
          if (deferredTimerRef.current) {
            clearTimeout(deferredTimerRef.current);
            deferredTimerRef.current = null;
          }
        }
        return true;
      } catch {
        if (opts?.isStartup) {
          const attempt = startupRetryAttemptRef.current;
          if (attempt < UPDATE_STARTUP_RETRY_MS.length && !startupRetryTimerRef.current) {
            startupRetryAttemptRef.current = attempt + 1;
            startupRetryTimerRef.current = setTimeout(() => {
              startupRetryTimerRef.current = null;
              void runAutoUpdateCheck({ isStartup: true });
            }, UPDATE_STARTUP_RETRY_MS[attempt]);
          }
        }
        return false;
      } finally {
        autoUpdateInFlightRef.current = false;
      }
    },
    [bridge, openUpdateModalIfAllowed]
  );

  const scheduleDeferredReminder = useCallback(() => {
    if (deferredTimerRef.current) {
      clearTimeout(deferredTimerRef.current);
      deferredTimerRef.current = null;
    }
    const def = deferredStateRef.current;
    if (!def) return;
    const remaining = Math.max(1000, def.nextRemindAt - Date.now());
    deferredTimerRef.current = setTimeout(() => {
      deferredTimerRef.current = null;
      const cur = deferredStateRef.current;
      if (!cur || document.visibilityState !== 'visible') return;
      void runAutoUpdateCheck({ isReminder: true }).then((ok) => {
        if (!ok && document.visibilityState === 'visible') {
          setUpdateModalData(cur.data);
        }
      });
    }, remaining);
  }, [runAutoUpdateCheck]);

  const handleDeferUpdateModal = useCallback(() => {
    const cur = updateModalData;
    setUpdateModalData(null);
    if (!cur?.available) return;
    if (cur.mode === 'full' && cur.mandatory === true) return;
    const key = updateKeyOf(cur);
    const prev = deferredStateRef.current;
    const count = (prev?.key === key ? prev.count : 0) + 1;
    const waitMs = UPDATE_REMIND_BACKOFF_MS[Math.min(count - 1, UPDATE_REMIND_BACKOFF_MS.length - 1)];
    deferredStateRef.current = {
      key,
      data: cur,
      count,
      nextRemindAt: Date.now() + waitMs,
    };
    scheduleDeferredReminder();
  }, [updateModalData, scheduleDeferredReminder]);

  useEffect(() => {
    bridge.getStore().then(setStore).catch(() => {});
    bridge.getUpdateInfo?.().then(setUpdateInfo).catch(() => {});
    bridge.getPlatformCaptureState?.().then(setCaptureState).catch(() => {});
    const off = window.dueflowDesktop?.onStoreUpdated?.((next) => setStore(next));
    const offCapture = window.dueflowDesktop?.onCaptureStateUpdated?.((next) =>
      setCaptureState(next)
    );
    const timer = setInterval(() => setNow(new Date()), 30000);

    // ForkLearn-style update poller: prompt immediately on every launch, poll every ~60m,
    // check on visibility return (>=30m gap) and network reconnect.
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const schedulePoll = () => {
      const delay = UPDATE_POLL_INTERVAL_MS + Math.floor(Math.random() * 180000);
      pollTimer = setTimeout(() => {
        if (document.visibilityState === 'visible') {
          void runAutoUpdateCheck();
        }
        schedulePoll();
      }, delay);
    };

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const def = deferredStateRef.current;
      if (def && Date.now() >= def.nextRemindAt) {
        void runAutoUpdateCheck({ isReminder: true });
        return;
      }
      if (Date.now() - lastAutoCheckAtRef.current > UPDATE_FOCUS_MIN_GAP_MS) {
        void runAutoUpdateCheck();
      }
    };
    const onOnline = () => {
      void runAutoUpdateCheck();
    };

    if (bridge.checkForUpdate) {
      void runAutoUpdateCheck({ isStartup: true });
      schedulePoll();
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('online', onOnline);
    }

    return () => {
      off?.();
      offCapture?.();
      clearInterval(timer);
      if (pollTimer) clearTimeout(pollTimer);
      if (startupRetryTimerRef.current) clearTimeout(startupRetryTimerRef.current);
      if (deferredTimerRef.current) clearTimeout(deferredTimerRef.current);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [bridge, runAutoUpdateCheck]);

  const handleManualCheckUpdate = async () => {
    if (!bridge.checkForUpdate) return;
    setCheckingUpdate(true);
    try {
      const res = await bridge.checkForUpdate();
      if (res.available) {
        openUpdateModalIfAllowed(res, { manual: true });
      } else {
        showToast(`当前已是最新版本 v${res.currentVersion}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallHotUpdateAndRelaunch = async () => {
    if (!bridge.installHotUpdate) {
      throw new Error('当前环境不支持增量热更新');
    }
    const res = await bridge.installHotUpdate();
    if (!res.ok) {
      throw new Error('增量更新安装失败');
    }
    deferredStateRef.current = null;
    if (deferredTimerRef.current) {
      clearTimeout(deferredTimerRef.current);
      deferredTimerRef.current = null;
    }
    setTimeout(() => {
      void bridge.relaunchForUpdate?.();
    }, 450);
  };

  useEffect(() => {
    const mode: ThemeMode = store?.theme ?? 'system';
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = mode === 'dark' || (mode === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', dark);
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [store?.theme]);

  const demoData = useMemo(() => buildDemoDataset(now), [Math.floor(now.getTime() / 60000)]);
  const isDemo = useMemo(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('demo') === '1',
    []
  );

  const displayTasks = useMemo(() => {
    if (isDemo) {
      return sortTasksForFocus(applyOverlays(demoData.tasks, demoOverlays), now);
    }
    return sortTasksForFocus(store?.tasks ?? [], now);
  }, [isDemo, demoData.tasks, demoOverlays, store?.tasks, now]);

  const pendingCount = useMemo(
    () => displayTasks.filter((t) => !t.remoteCompleted && !t.completed).length,
    [displayTasks]
  );

  const handleCycleTheme = async () => {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const cur = store?.theme ?? 'system';
    setStore(await bridge.setTheme(order[(order.indexOf(cur) + 1) % order.length]));
  };

  const handleToggleComplete = async (task: TaskItem) => {
    const nextCompleted = !task.completed;
    if (isDemo) {
      const nowIso = new Date().toISOString();
      setDemoOverlays((prev) => ({
        ...prev,
        [task.id]: {
          ...(prev[task.id] ?? { updatedAt: nowIso }),
          completed: nextCompleted,
          updatedAt: nowIso,
        },
      }));
      return;
    }
    setStore(await bridge.updateTaskOverlay(task.id, { completed: nextCompleted }));
  };

  const handleSyncAll = async () => {
    if (isDemo && bridge.hostKind !== 'pwa') {
      showToast('请先切换到「我的数据」再同步');
      return;
    }
    setSyncingPlatform('all');
    try {
      setStore(await bridge.syncAllPlatforms());
      showToast('全部平台同步完成');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncingPlatform(null);
    }
  };

  const handleLoginPlatform = async (platform: PlatformId, mode: LoginMode) => {
    setSyncingPlatform(platform);
    try {
      const next = await bridge.openPlatformLogin(platform, mode);
      setStore(next);
      const st = next.platforms[platform];
      if (st?.connected) {
        showToast(st.lastError ? st.lastError.message : `已连接，同步 ${st.taskCount} 项`);
      }
    } finally {
      setSyncingPlatform(null);
    }
  };

  const handleSyncPlatform = async (platform: PlatformId) => {
    setSyncingPlatform(platform);
    try {
      const next = await bridge.syncPlatform(platform);
      setStore(next);
      const st = next.platforms[platform];
      showToast(st?.lastError ? st.lastError.message : `已同步 ${st?.taskCount ?? 0} 项`);
    } finally {
      setSyncingPlatform(null);
    }
  };

  const handleLogoutPlatform = async (platform: PlatformId) => {
    setStore(await bridge.logoutPlatform(platform));
    showToast('已清除该平台登录态');
  };

  const handleStartPlatformCapture = async (input: PlatformRequestFeedback) => {
    if (!bridge.startPlatformCapture) return;
    const next = await bridge.startPlatformCapture(input);
    setCaptureState(next);
  };

  const handleFinishPlatformCapture = async () => {
    if (!bridge.finishPlatformCapture) return;
    const next = await bridge.finishPlatformCapture();
    setCaptureState(next);
  };

  const handleCancelPlatformCapture = async () => {
    if (!bridge.cancelPlatformCapture) return;
    const next = await bridge.cancelPlatformCapture();
    setCaptureState(next);
  };

  const handleRecapture = async () => {
    if (!bridge.startPlatformCapture || !captureState) return;
    const next = await bridge.startPlatformCapture({
      platformName: captureState.platformName,
      platformUrl: captureState.platformUrl,
      contact: captureState.contact,
    });
    setCaptureState(next);
  };

  const themeIcon =
    (store?.theme ?? 'system') === 'light' ? (
      <Sun className="w-4 h-4" />
    ) : store?.theme === 'dark' ? (
      <Moon className="w-4 h-4" />
    ) : (
      <Monitor className="w-4 h-4" />
    );

  // Leave space for macOS traffic-light buttons when running in Electron hiddenInset titlebar
  const isMacElectron =
    bridge.hostKind === 'electron' &&
    typeof navigator !== 'undefined' &&
    /Mac/i.test(navigator.platform);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Unified Crisp Apple Top Toolbar */}
      <header
        className="shrink-0 border-b px-4 sm:px-6 h-14 flex items-center justify-between gap-3 app-drag"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)',
          paddingLeft: isMacElectron ? '84px' : undefined,
        }}
      >
        {/* Brand + 2-Tab Navigation */}
        <div className="flex items-center gap-4 app-no-drag min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center text-white"
              style={{ backgroundColor: 'var(--accent-strong)' }}
            >
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <span className="font-bold text-sm tracking-tight hidden sm:inline">DueFlow</span>
          </div>

          <nav
            className="inline-flex rounded-lg p-0.5 text-xs font-medium"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <button
              type="button"
              onClick={() => setActiveTab('focus')}
              className="px-3 py-1.5 rounded-md transition-all cursor-pointer whitespace-nowrap"
              style={
                activeTab === 'focus'
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                    }
                  : { color: 'var(--text-muted)' }
              }
            >
              作业
              {pendingCount > 0 && (
                <span
                  className="ml-1.5 text-[11px] tabular-nums"
                  style={{ color: activeTab === 'focus' ? 'var(--accent-strong)' : 'var(--text-muted)' }}
                >
                  {pendingCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('connectors')}
              className="px-3 py-1.5 rounded-md transition-all cursor-pointer whitespace-nowrap"
              style={
                activeTab === 'connectors'
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                    }
                  : { color: 'var(--text-muted)' }
              }
            >
              {bridge.hostKind === 'pwa' ? '手机同步' : '账号连接'}
            </button>
          </nav>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 app-no-drag shrink-0">
          <button
            type="button"
            onClick={handleCycleTheme}
            className="p-2 rounded-lg cursor-pointer"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            title="切换深浅主题"
          >
            {themeIcon}
          </button>

          <button
            type="button"
            disabled={syncingPlatform !== null}
            onClick={handleSyncAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent-strong)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingPlatform !== null ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">同步</span>
          </button>
        </div>
      </header>

      {/* Main Content Stage */}
      <main className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-4xl mx-auto">
          {activeTab === 'focus' && (
            <FocusView
              tasks={displayTasks}
              now={now}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onToggleComplete={handleToggleComplete}
              onOpenExternal={(u, p) => bridge.openExternal(u, p)}
              onGoConnectors={() => setActiveTab('connectors')}
            />
          )}

          {activeTab === 'connectors' && store && (
            <ConnectorsView
              hostKind={bridge.hostKind}
              platforms={store.platforms}
              yuketangVariant={store.yuketangVariant}
              campusSchool={store.campusSchool}
              mobileSync={store.mobileSync}
              syncingPlatform={syncingPlatform}
              onLoginPlatform={handleLoginPlatform}
              onSyncPlatform={handleSyncPlatform}
              onLogoutPlatform={handleLogoutPlatform}
              onChangeYuketangVariant={async (v) => setStore(await bridge.setYuketangVariant(v))}
              onChangeCampusSchool={async (s) => setStore(await bridge.setCampusSchool(s))}
              onSubmitPlatformFeedback={(input) => bridge.submitPlatformFeedback(input)}
              captureState={captureState}
              onStartPlatformCapture={
                bridge.startPlatformCapture ? handleStartPlatformCapture : undefined
              }
              onFinishPlatformCapture={
                bridge.finishPlatformCapture ? handleFinishPlatformCapture : undefined
              }
              onCancelPlatformCapture={
                bridge.cancelPlatformCapture ? handleCancelPlatformCapture : undefined
              }
              onUpdateMobileSync={async (patch) =>
                setStore(await bridge.updateMobileSyncConfig(patch))
              }
              onResetMobileKeys={async () => setStore(await bridge.resetMobileSyncKeys())}
              onSyncMobileVault={async () => {
                const res = await bridge.syncMobileVault();
                setStore(res.store);
                return res.message;
              }}
              onPairFromUrl={
                bridge.pairFromUrl
                  ? async (u) => {
                      const res = await bridge.pairFromUrl!(u);
                      setStore(res.store);
                      return res.message;
                    }
                  : undefined
              }
              onUnpairPwa={
                bridge.unpairPwa
                  ? async () => {
                      setStore(await bridge.unpairPwa!());
                      showToast('已解除配对');
                    }
                  : undefined
              }
              updateInfo={updateInfo}
              checkingUpdate={checkingUpdate}
              onCheckUpdate={bridge.checkForUpdate ? handleManualCheckUpdate : undefined}
            />
          )}
        </div>
      </main>

      {/* ForkLearn-style In-App Update Modal */}
      {updateModalData?.available && (
        <UpdateModal
          updateCheck={updateModalData}
          onInstallAndRelaunch={handleInstallHotUpdateAndRelaunch}
          onOpenFullDownload={(url) => void bridge.openExternal(url)}
          onDefer={handleDeferUpdateModal}
        />
      )}

      {/* Guided Platform Capture Review & Send Modal */}
      {captureState?.phase === 'review' && captureState.report && captureState.previewText && (
        <CaptureReviewModal
          report={captureState.report}
          previewText={captureState.previewText}
          onSubmit={async () => {
            if (!bridge.submitPlatformCapture) {
              throw new Error('当前环境不支持发送采集报告');
            }
            const res = await bridge.submitPlatformCapture();
            showToast(res.message);
            return res;
          }}
          onExportJson={async () => {
            if (!bridge.exportPlatformCaptureJson) {
              return { saved: false };
            }
            const res = await bridge.exportPlatformCaptureJson();
            if (res.saved) showToast('已导出本地脱敏 JSON');
            return res;
          }}
          onRecapture={handleRecapture}
          onClose={handleCancelPlatformCapture}
        />
      )}

      {/* Floating Toast */}
      {toast && (
        <div
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl text-xs font-medium text-white shadow-lg"
          style={{ backgroundColor: '#0f172a' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
