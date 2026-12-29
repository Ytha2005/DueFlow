import {
  formatCountdown,
  PLATFORM_META,
  type DueFlowStoreData,
  type TaskItem,
} from '@dueflow/core';
import { ArrowUpRight, Check, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { getHostBridge } from '../bridge';

export function PopoverView() {
  const bridge = useMemo(() => getHostBridge(), []);
  const [store, setStore] = useState<DueFlowStoreData | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    bridge.getStore().then(setStore).catch(() => {});
    const off = window.dueflowDesktop?.onStoreUpdated?.((next) => setStore(next));
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => {
      off?.();
      clearInterval(timer);
    };
  }, [bridge]);

  useEffect(() => {
    if (!store) return;
    const isDark =
      store.theme === 'dark' ||
      (store.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', isDark);
  }, [store?.theme]);

  const activeTasks = useMemo(() => {
    if (!store) return [];
    return store.tasks
      .filter((t) => !t.remoteCompleted && !t.completed)
      .sort((a, b) => {
        const ta = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        const tb = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        return ta - tb;
      })
      .slice(0, 15);
  }, [store]);

  const handleToggle = async (task: TaskItem) => {
    if (!store) return;
    setStore(await bridge.updateTaskOverlay(task.id, { completed: !task.completed }));
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      setStore(await bridge.syncAllPlatforms());
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      className="min-h-screen w-full p-3.5 flex flex-col gap-3"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-semibold leading-none">DueFlow</div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
            待交作业（{activeTasks.length}）
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={syncing}
            onClick={handleSync}
            className="p-1.5 rounded-md border cursor-pointer"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
            title="立即同步"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          </button>
          {bridge.openFullDashboard && (
            <button
              type="button"
              onClick={() => bridge.openFullDashboard?.()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium text-white cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              看板
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div
        className="sheet rounded-lg divide-y overflow-y-auto max-h-[400px]"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {activeTasks.length === 0 ? (
          <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            目前没有待交作业
          </div>
        ) : (
          activeTasks.map((t) => {
            const cd = formatCountdown(t.dueAt, now);
            const urgent = !t.completed && (cd.isOverdue || (cd.msRemaining !== null && cd.msRemaining <= 6 * 3600 * 1000));
            return (
              <div
                key={t.id}
                className="sheet-row px-3 py-2.5 flex items-center gap-2.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <button
                  type="button"
                  onClick={() => handleToggle(t)}
                  className="w-4 h-4 rounded-full border flex items-center justify-center shrink-0 cursor-pointer"
                  style={
                    t.completed
                      ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' }
                      : { borderColor: 'var(--border-strong)' }
                  }
                >
                  {t.completed && <Check className="w-2.5 h-2.5 stroke-[2.8]" />}
                </button>
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  title={PLATFORM_META[t.platform].name}
                  style={{ backgroundColor: PLATFORM_META[t.platform].color, opacity: t.completed ? 0.4 : 0.9 }}
                />
                <div className="min-w-0 flex-1" style={{ opacity: t.completed ? 0.45 : 1 }}>
                  <div className={`text-[13px] font-semibold truncate ${t.completed ? 'line-through' : ''}`}>
                    {t.title}
                  </div>
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
                    {t.courseName}
                  </div>
                </div>
                <span
                  className="text-xs font-bold tabular-nums shrink-0"
                  style={{ color: t.completed ? 'var(--text-muted)' : urgent ? 'var(--danger)' : 'var(--text-primary)' }}
                >
                  {t.completed ? '已标记' : cd.compact}
                </span>
                <button
                  type="button"
                  onClick={() => bridge.openExternal(t.url)}
                  className="p-1 rounded cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                  title="去提交"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
