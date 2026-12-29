import {
  formatCountdown,
  PLATFORM_META,
  PLATFORM_ORDER,
  type PlatformId,
  type TaskItem,
} from '@dueflow/core';
import { ArrowUpRight, Check, Search } from 'lucide-react';
import { useMemo, useState } from 'react';

interface FocusViewProps {
  tasks: TaskItem[];
  now: Date;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onToggleComplete: (task: TaskItem) => void;
  onOpenExternal: (url: string, platform?: PlatformId) => void;
  onGoConnectors: () => void;
}

type TimeBucket = 'overdue' | 'today' | 'week' | 'later';

const BUCKETS: Array<{ key: TimeBucket; label: string; isOverdue?: boolean }> = [
  { key: 'overdue', label: '已逾期', isOverdue: true },
  { key: 'today', label: '今天截止' },
  { key: 'week', label: '本周' },
  { key: 'later', label: '更晚' },
];

function getTimeBucket(dueAt: string | null, now: Date): TimeBucket {
  if (!dueAt) return 'later';
  const dueMs = new Date(dueAt).getTime();
  if (Number.isNaN(dueMs)) return 'later';
  const diff = dueMs - now.getTime();
  if (diff < 0) return 'overdue';
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  if (dueMs <= endOfToday.getTime()) return 'today';
  if (diff <= 7 * 24 * 3600 * 1000) return 'week';
  return 'later';
}

function formatDueText(dueAt: string | null): string {
  if (!dueAt) return '无截止日期';
  const d = new Date(dueAt);
  if (Number.isNaN(d.getTime())) return '时间待定';
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${month}月${day}日 ${weekdays[d.getDay()]} ${hh}:${mm}`;
}

export function FocusView({
  tasks,
  now,
  searchQuery,
  onSearchChange,
  onToggleComplete,
  onOpenExternal,
  onGoConnectors,
}: FocusViewProps) {
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformId | 'all'>('all');
  const [showCompleted, setShowCompleted] = useState(false);

  // Both officially submitted and locally marked-complete homeworks disappear from pending list
  const pendingTasks = useMemo(() => {
    return tasks
      .filter((t) => !t.remoteCompleted && !t.completed)
      .sort((a, b) => {
        const ta = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        const tb = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        return a.id.localeCompare(b.id);
      });
  }, [tasks]);

  const completedTasks = useMemo(() => {
    return tasks
      .filter((t) => t.remoteCompleted || t.completed)
      .sort((a, b) => {
        const ta = a.dueAt ? new Date(a.dueAt).getTime() : -1;
        const tb = b.dueAt ? new Date(b.dueAt).getTime() : -1;
        if (ta !== tb) return tb - ta;
        const c = a.courseName.localeCompare(b.courseName, 'zh-CN');
        if (c !== 0) return c;
        return a.title.localeCompare(b.title, 'zh-CN');
      });
  }, [tasks]);

  const platformPool = useMemo(
    () => (showCompleted ? [...pendingTasks, ...completedTasks] : pendingTasks),
    [showCompleted, pendingTasks, completedTasks]
  );

  const matchesFilter = (t: TaskItem): boolean => {
    if (selectedPlatform !== 'all' && t.platform !== selectedPlatform) return false;
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const hay = `${t.title} ${t.courseName} ${PLATFORM_META[t.platform].name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const filteredPending = useMemo(
    () => pendingTasks.filter(matchesFilter),
    [pendingTasks, selectedPlatform, searchQuery]
  );

  const filteredCompleted = useMemo(
    () => (showCompleted ? completedTasks.filter(matchesFilter) : []),
    [showCompleted, completedTasks, selectedPlatform, searchQuery]
  );

  const grouped = useMemo(() => {
    const map: Record<TimeBucket, TaskItem[]> = {
      overdue: [],
      today: [],
      week: [],
      later: [],
    };
    for (const t of filteredPending) {
      map[getTimeBucket(t.dueAt, now)].push(t);
    }
    return map;
  }, [filteredPending, now]);

  const hasAnyVisible = filteredPending.length > 0 || filteredCompleted.length > 0;

  return (
    <div className="space-y-6">
      {/* Platform Color Legend / Filter + Show Completed Toggle + Minimal Search */}
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 pb-3 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex flex-wrap items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => setSelectedPlatform('all')}
            className="px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
            style={
              selectedPlatform === 'all'
                ? { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }
                : { color: 'var(--text-muted)' }
            }
          >
            全部 {platformPool.length}
          </button>
          {PLATFORM_ORDER.map((pid) => {
            const meta = PLATFORM_META[pid];
            const count = platformPool.filter((t) => t.platform === pid).length;
            const active = selectedPlatform === pid;
            if (count === 0 && !active) return null;
            return (
              <button
                key={pid}
                type="button"
                onClick={() => setSelectedPlatform(active ? 'all' : pid)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs whitespace-nowrap cursor-pointer transition-colors"
                style={
                  active
                    ? { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)', fontWeight: 600 }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: meta.color }} />
                <span>{meta.shortName}</span>
                {count > 0 && (
                  <span className="tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0 ml-auto">
          <button
            type="button"
            role="switch"
            aria-checked={showCompleted}
            onClick={() => setShowCompleted((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs whitespace-nowrap cursor-pointer border transition-colors"
            style={
              showCompleted
                ? {
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    fontWeight: 500,
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                  }
            }
          >
            <span
              className="w-3.5 h-3.5 rounded-[4px] flex items-center justify-center border transition-colors"
              style={
                showCompleted
                  ? {
                      backgroundColor: 'var(--accent)',
                      borderColor: 'var(--accent)',
                      color: '#ffffff',
                    }
                  : { borderColor: 'var(--border-strong)' }
              }
            >
              {showCompleted && <Check className="w-2.5 h-2.5 stroke-[3]" />}
            </span>
            <span>显示已完成</span>
            {completedTasks.length > 0 && (
              <span className="tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {completedTasks.length}
              </span>
            )}
          </button>

          <div className="relative flex-1 sm:w-48">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索作业或课程"
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md outline-none border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>
      </div>

      {/* Homework List: Prominent Title + Course + Countdown, Weakened Platform (color dot only) + DDL Date */}
      {!hasAnyVisible ? (
        <div className="py-16 text-center space-y-3">
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            {pendingTasks.length === 0 && !showCompleted
              ? completedTasks.length > 0
                ? '目前没有待交作业'
                : '目前没有待交作业'
              : '没有匹配的作业'}
          </p>
          {!showCompleted && pendingTasks.length === 0 && completedTasks.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCompleted(true)}
              className="px-3.5 py-1.5 rounded-md text-xs font-medium cursor-pointer border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
              }}
            >
              显示已完成的 {completedTasks.length} 项作业
            </button>
          )}
          {tasks.length === 0 && (
            <button
              type="button"
              onClick={onGoConnectors}
              className="px-3.5 py-1.5 rounded-md text-xs font-medium text-white cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              前往账号连接
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-7">
          {BUCKETS.map((bucket) => {
            const list = grouped[bucket.key];
            if (list.length === 0) return null;

            return (
              <section key={bucket.key} className="space-y-2">
                <div className="flex items-baseline gap-2 px-1">
                  <h2
                    className="text-xs font-semibold"
                    style={{ color: bucket.isOverdue ? 'var(--danger)' : 'var(--text-secondary)' }}
                  >
                    {bucket.label}
                  </h2>
                  <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {list.length}
                  </span>
                </div>

                <div
                  className="sheet rounded-lg divide-y overflow-hidden"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {list.map((task) => {
                    const cd = formatCountdown(task.dueAt, now);
                    const platformMeta = PLATFORM_META[task.platform];
                    const isUrgent =
                      !task.completed &&
                      (cd.isOverdue || (cd.msRemaining !== null && cd.msRemaining <= 6 * 3600 * 1000));
                    const isSoon =
                      !task.completed &&
                      !isUrgent &&
                      cd.msRemaining !== null &&
                      cd.msRemaining <= 24 * 3600 * 1000;

                    return (
                      <div
                        key={task.id}
                        className="sheet-row px-4 py-3.5 flex items-center gap-3.5"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        {/* Checkbox (marks done in place without jumping) */}
                        <button
                          type="button"
                          aria-label={task.completed ? '取消完成标记' : '标记已完成'}
                          onClick={() => onToggleComplete(task)}
                          className="w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 border-[1.5px] transition-colors cursor-pointer"
                          style={
                            task.completed
                              ? {
                                  backgroundColor: 'var(--accent)',
                                  borderColor: 'var(--accent)',
                                  color: '#ffffff',
                                }
                              : { borderColor: 'var(--border-strong)' }
                          }
                        >
                          {task.completed && <Check className="w-3 h-3 stroke-[2.8]" />}
                        </button>

                        {/* Weakened Platform Indicator: Color Dot Only (zero text) */}
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          title={platformMeta.name}
                          style={{
                            backgroundColor: platformMeta.color,
                            opacity: task.completed ? 0.4 : 0.9,
                          }}
                        />

                        {/* Prominent Homework Name + Prominent Course Name */}
                        <div className="flex-1 min-w-0" style={{ opacity: task.completed ? 0.45 : 1 }}>
                          <div
                            className={`text-[15px] font-semibold leading-snug truncate ${
                              task.completed ? 'line-through' : ''
                            }`}
                          >
                            {task.title}
                          </div>
                          <div
                            className="mt-0.5 text-[13px] font-medium truncate"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {task.courseName}
                          </div>
                        </div>

                        {/* Right Side: Prominent Countdown + Weakened DDL Date + Subtle Jump Icon */}
                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right">
                            <div
                              className="text-[15px] font-bold tabular-nums leading-snug whitespace-nowrap"
                              style={{
                                color: task.completed
                                  ? 'var(--text-muted)'
                                  : isUrgent
                                    ? 'var(--danger)'
                                    : isSoon
                                      ? 'var(--amber)'
                                      : 'var(--text-primary)',
                              }}
                            >
                              {task.completed ? '已标记' : cd.label}
                            </div>
                            <div
                              className="mt-0.5 text-[11px] tabular-nums whitespace-nowrap"
                              style={{ color: 'var(--text-muted)', opacity: 0.78 }}
                            >
                              {formatDueText(task.dueAt)}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onOpenExternal(task.url, task.platform)}
                            className="p-1.5 rounded-md cursor-pointer transition-colors hover:opacity-80"
                            style={{ color: 'var(--text-muted)' }}
                            title="在应用内打开官方页面（免重复登录）"
                          >
                            <ArrowUpRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}

          {showCompleted && filteredCompleted.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-baseline gap-2 px-1">
                <h2 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                  已完成
                </h2>
                <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {filteredCompleted.length}
                </span>
              </div>

              <div
                className="sheet rounded-lg divide-y overflow-hidden"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                  {filteredCompleted.map((task) => {
                  const platformMeta = PLATFORM_META[task.platform];
                  const isLocalOnly = !task.remoteCompleted;
                  return (
                    <div
                      key={task.id}
                      className="sheet-row px-4 py-3 flex items-center gap-3.5"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      {isLocalOnly ? (
                        <button
                          type="button"
                          aria-label="取消完成标记"
                          title="点击恢复到待办列表"
                          onClick={() => onToggleComplete(task)}
                          className="w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-opacity hover:opacity-75"
                          style={{
                            backgroundColor: 'var(--accent)',
                            color: '#ffffff',
                          }}
                        >
                          <Check className="w-3 h-3 stroke-[2.8]" />
                        </button>
                      ) : (
                        <span
                          title="官网已提交"
                          className="w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0"
                          style={{
                            backgroundColor: 'var(--accent)',
                            color: '#ffffff',
                            opacity: 0.85,
                          }}
                        >
                          <Check className="w-3 h-3 stroke-[2.8]" />
                        </span>
                      )}

                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        title={platformMeta.name}
                        style={{ backgroundColor: platformMeta.color, opacity: 0.55 }}
                      />

                      <div className="flex-1 min-w-0 opacity-75">
                        <div className="text-[15px] font-medium leading-snug truncate">
                          {task.title}
                        </div>
                        <div
                          className="mt-0.5 text-[13px] truncate"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {task.courseName}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div
                            className="text-[13px] font-medium whitespace-nowrap"
                            style={{ color: isLocalOnly ? 'var(--text-muted)' : 'var(--accent-strong)' }}
                          >
                            {isLocalOnly ? '已标记' : '已提交'}
                          </div>
                          {task.dueAt && (
                            <div
                              className="mt-0.5 text-[11px] tabular-nums whitespace-nowrap"
                              style={{ color: 'var(--text-muted)', opacity: 0.72 }}
                            >
                              {formatDueText(task.dueAt)}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => onOpenExternal(task.url, task.platform)}
                          className="p-1.5 rounded-md cursor-pointer transition-colors hover:opacity-80"
                          style={{ color: 'var(--text-muted)' }}
                          title="在应用内打开官方页面（免重复登录）"
                        >
                          <ArrowUpRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
