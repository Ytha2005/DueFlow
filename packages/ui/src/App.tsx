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
import { useEffect, useMemo, useState } from 'react';
import { getHostBridge } from './bridge';
import { CaptureReviewModal } from './components/CaptureReviewModal';
import { ConnectorsView } from './components/ConnectorsView';
import { FocusView } from './components/FocusView';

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
  const [updateCheck, setUpdateCheck] = useState<HotUpdateCheckResult | null>(null);
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'installing' | 'ready'>('idle');
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [captureState, setCaptureState] = useState<PlatformCaptureSessionState | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? '' : cur));
    }, 2600);
  };

  useEffect(() => {
    bridge.getStore().then(setStore).catch(() => {});
    bridge.getUpdateInfo?.().then(setUpdateInfo).catch(() => {});
    bridge.getPlatformCaptureState?.().then(setCaptureState).catch(() => {});
    const off = window.dueflowDesktop?.onStoreUpdated?.((next) => setStore(next));
    const offCapture = window.dueflowDesktop?.onCaptureStateUpdated?.((next) =>
      setCaptureState(next)
    );
    const timer = setInterval(() => setNow(new Date()), 30000);
    // Quietly check for hot updates 2.5s after desktop boot
    const updateTimer = bridge.checkForUpdate
      ? setTimeout(() => {
          bridge
            .checkForUpdate?.()
            .then((res) => {
              if (res?.available) setUpdateCheck(res);
            })
            .catch(() => {});
        }, 2500)
      : null;
    return () => {
      off?.();
      offCapture?.();
      clearInterval(timer);
      if (updateTimer) clearTimeout(updateTimer);
    };
  }, [bridge]);

  const handleManualCheckUpdate = async () => {
    if (!bridge.checkForUpdate) return;
    setUpdateState('checking');
    try {
      const res = await bridge.checkForUpdate();
      setUpdateCheck(res);
      setUpdateDismissed(false);
      if (!res.available) {
        showToast(`当前已是最新版本 v${res.currentVersion}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      setUpdateState((cur) => (cur === 'checking' ? 'idle' : cur));
    }
  };

  const handleInstallHotUpdate = async () => {
    if (!bridge.installHotUpdate) return;
    setUpdateState('installing');
    try {
      const res = await bridge.installHotUpdate();
      if (res.ok) {
        setUpdateState('ready');
        showToast(`v${res.version} 已下载并校验通过，重启后生效`);
      }
    } catch (err) {
      setUpdateState('idle');
      showToast(err instanceof Error ? err.message : '热更新下载失败');
    }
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
          {updateCheck?.available && !updateDismissed && (
            <div
              className="mb-5 px-4 py-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-3 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <div className="min-w-0">
                <span className="font-semibold">
                  {updateState === 'ready'
                    ? `DueFlow v${updateCheck.latestVersion} 已就绪`
                    : `发现新版本 v${updateCheck.latestVersion}`}
                </span>
                {updateCheck.notes && (
                  <span className="ml-2" style={{ color: 'var(--text-secondary)' }}>
                    {updateCheck.notes.split('\n')[0]}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {updateState === 'ready' ? (
                  <button
                    type="button"
                    onClick={() => void bridge.relaunchForUpdate?.()}
                    className="px-3 py-1.5 rounded-md font-semibold text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-strong)' }}
                  >
                    立即重启生效
                  </button>
                ) : updateCheck.mode === 'hot' ? (
                  <button
                    type="button"
                    disabled={updateState === 'installing'}
                    onClick={handleInstallHotUpdate}
                    className="px-3 py-1.5 rounded-md font-semibold text-white cursor-pointer disabled:opacity-60"
                    style={{ backgroundColor: 'var(--accent-strong)' }}
                  >
                    {updateState === 'installing'
                      ? '正在下载校验...'
                      : `一键热更新${updateCheck.size ? `（${Math.max(1, Math.round(updateCheck.size / 1024))} KB）` : ''}`}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void bridge.openExternal(updateCheck.fullDownloadUrl)}
                    className="px-3 py-1.5 rounded-md font-semibold text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-strong)' }}
                  >
                    下载新版安装包
                  </button>
                )}
                {!updateCheck.mandatory && updateState !== 'installing' && (
                  <button
                    type="button"
                    onClick={() => setUpdateDismissed(true)}
                    className="px-2 py-1 rounded-md cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    稍后
                  </button>
                )}
              </div>
            </div>
          )}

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
              checkingUpdate={updateState === 'checking'}
              onCheckUpdate={bridge.checkForUpdate ? handleManualCheckUpdate : undefined}
            />
          )}
        </div>
      </main>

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
