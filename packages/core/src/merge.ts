import { PLATFORM_ORDER } from './platforms.js';
import type {
  CourseItem,
  DueFlowStoreData,
  PlatformConnectionState,
  PlatformId,
  TaskItem,
  TaskUrgency,
  UserTaskOverlay,
} from './types.js';

export function buildTaskId(platform: PlatformId, externalId: string): string {
  const clean = externalId.trim().replace(/\s+/g, '_');
  return `${platform}:${clean}`;
}

export function buildCourseId(platform: PlatformId, externalId: string): string {
  const clean = externalId.trim().replace(/\s+/g, '_');
  return `${platform}:course:${clean}`;
}

/**
 * Applies local user overlays (completed, pinned, note) onto a task list.
 */
export function applyOverlays(
  tasks: TaskItem[],
  overlays: Record<string, UserTaskOverlay>
): TaskItem[] {
  return tasks.map((task) => {
    const overlay = overlays[task.id];
    if (!overlay) {
      return {
        ...task,
        completed: task.remoteCompleted,
      };
    }
    const completed =
      typeof overlay.completed === 'boolean' ? overlay.completed : task.remoteCompleted;
    return {
      ...task,
      completed,
      pinned: typeof overlay.pinned === 'boolean' ? overlay.pinned : task.pinned,
      note: typeof overlay.note === 'string' ? overlay.note : task.note,
      updatedAt: overlay.updatedAt > task.updatedAt ? overlay.updatedAt : task.updatedAt,
    };
  });
}

/**
 * Idempotently merges newly fetched tasks for one platform into existing tasks,
 * deduplicating by deterministic `id` (`${platform}:${externalId}`) and preserving
 * all local user overlay states (completed, pinned, note).
 */
export function mergePlatformTasks(
  existingTasks: TaskItem[],
  platform: PlatformId,
  incomingTasks: TaskItem[],
  overlays: Record<string, UserTaskOverlay>
): TaskItem[] {
  const otherPlatformTasks = existingTasks.filter((t) => t.platform !== platform);

  // Deduplicate incoming tasks deterministically by id
  const dedupedIncoming = new Map<string, TaskItem>();
  for (const raw of incomingTasks) {
    const normalizedId = raw.id || buildTaskId(raw.platform, raw.externalId);
    const prev = dedupedIncoming.get(normalizedId);
    if (!prev || raw.syncedAt >= prev.syncedAt) {
      dedupedIncoming.set(normalizedId, {
        ...raw,
        id: normalizedId,
      });
    }
  }

  const merged = [...otherPlatformTasks, ...dedupedIncoming.values()];
  return sortTasksForFocus(applyOverlays(merged, overlays));
}

export function mergePlatformCourses(
  existingCourses: CourseItem[],
  platform: PlatformId,
  incomingCourses: CourseItem[]
): CourseItem[] {
  const other = existingCourses.filter((c) => c.platform !== platform);
  const deduped = new Map<string, CourseItem>();
  for (const course of incomingCourses) {
    const id = course.id || buildCourseId(course.platform, course.externalId);
    deduped.set(id, { ...course, id });
  }
  return [...other, ...deduped.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * Last-Write-Wins merge of local & remote task overlays (for Desktop/Extension <-> Mobile PWA sync).
 */
export function mergeOverlays(
  local: Record<string, UserTaskOverlay>,
  remote: Record<string, UserTaskOverlay>
): Record<string, UserTaskOverlay> {
  const result: Record<string, UserTaskOverlay> = { ...local };
  for (const [taskId, remoteOverlay] of Object.entries(remote)) {
    const localOverlay = result[taskId];
    if (!localOverlay || remoteOverlay.updatedAt > localOverlay.updatedAt) {
      result[taskId] = { ...remoteOverlay };
    }
  }
  return result;
}

export function getTaskUrgency(task: TaskItem, now: Date = new Date()): TaskUrgency {
  if (task.completed) return 'completed';
  if (!task.dueAt) return 'later';
  const dueMs = new Date(task.dueAt).getTime();
  if (Number.isNaN(dueMs)) return 'later';

  const diffMs = dueMs - now.getTime();
  if (diffMs < 0) return 'overdue';
  if (diffMs <= 6 * 3600 * 1000) return 'urgent6h';

  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  if (dueMs <= endOfToday.getTime()) return 'today';

  if (diffMs <= 7 * 24 * 3600 * 1000) return 'week';
  return 'later';
}

export function sortTasksForFocus(tasks: TaskItem[], now: Date = new Date()): TaskItem[] {
  return [...tasks].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;

    const aTime = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
    const bTime = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
    if (aTime !== bTime) return aTime - bTime;
    return a.title.localeCompare(b.title, 'zh-CN');
  });
}

export function formatCountdown(dueAt: string | null, now: Date = new Date()): {
  label: string;
  compact: string;
  isOverdue: boolean;
  msRemaining: number | null;
} {
  if (!dueAt) {
    return { label: '无明确截止时间', compact: '无截止', isOverdue: false, msRemaining: null };
  }
  const dueMs = new Date(dueAt).getTime();
  if (Number.isNaN(dueMs)) {
    return { label: '时间待确认', compact: '待确认', isOverdue: false, msRemaining: null };
  }
  const diff = dueMs - now.getTime();
  const abs = Math.abs(diff);
  const totalMinutes = Math.floor(abs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  let compact: string;
  if (days >= 1) {
    compact = `${days}天${hours > 0 ? `${hours}h` : ''}`;
  } else if (hours >= 1) {
    compact = `${hours}h${String(minutes).padStart(2, '0')}m`;
  } else {
    compact = `${Math.max(1, minutes)}m`;
  }

  if (diff < 0) {
    return {
      label: `已逾期 ${compact}`,
      compact: `逾期${compact}`,
      isOverdue: true,
      msRemaining: diff,
    };
  }
  return {
    label: `剩余 ${compact}`,
    compact,
    isOverdue: false,
    msRemaining: diff,
  };
}

export function computeDashboardStats(
  tasks: TaskItem[],
  platforms: Record<PlatformId, PlatformConnectionState>,
  now: Date = new Date()
) {
  const nowMs = now.getTime();
  const in24hMs = nowMs + 24 * 3600 * 1000;
  const in7dMs = nowMs + 7 * 24 * 3600 * 1000;
  const past7dMs = nowMs - 7 * 24 * 3600 * 1000;

  let urgent24h = 0;
  let dueThisWeek = 0;
  let weekScopeTotal = 0;
  let weekScopeCompleted = 0;

  for (const t of tasks) {
    const dueMs = t.dueAt ? new Date(t.dueAt).getTime() : null;
    if (!t.completed && dueMs !== null) {
      if (dueMs <= in24hMs) urgent24h += 1;
      if (dueMs <= in7dMs) dueThisWeek += 1;
    }
    if (dueMs !== null && dueMs >= past7dMs && dueMs <= in7dMs) {
      weekScopeTotal += 1;
      if (t.completed) weekScopeCompleted += 1;
    }
  }

  const weekCompletionRate =
    weekScopeTotal === 0 ? 100 : Math.round((weekScopeCompleted / weekScopeTotal) * 100);
  const connectedPlatforms = PLATFORM_ORDER.filter((p) => platforms[p]?.connected).length;

  return {
    urgent24h,
    dueThisWeek,
    weekCompletionRate,
    connectedPlatforms,
    totalPlatforms: PLATFORM_ORDER.length,
  };
}

export function createInitialPlatformStates(): Record<PlatformId, PlatformConnectionState> {
  return {
    chaoxing: { platform: 'chaoxing', connected: false, taskCount: 0, courseCount: 0 },
    yuketang: {
      platform: 'yuketang',
      connected: false,
      taskCount: 0,
      courseCount: 0,
      domainVariant: 'standard',
    },
    zhihuishu: { platform: 'zhihuishu', connected: false, taskCount: 0, courseCount: 0 },
    ketangpai: { platform: 'ketangpai', connected: false, taskCount: 0, courseCount: 0 },
    icourse163: { platform: 'icourse163', connected: false, taskCount: 0, courseCount: 0 },
    campus: { platform: 'campus', connected: false, taskCount: 0, courseCount: 0 },
    unipus: { platform: 'unipus', connected: false, taskCount: 0, courseCount: 0 },
  };
}

export function createEmptyStore(now: Date = new Date()): DueFlowStoreData {
  return {
    version: 1,
    dataMode: 'real',
    theme: 'system',
    yuketangVariant: 'standard',
    campusSchool: 'xjtu',
    tasks: [],
    courses: [],
    overlays: {},
    platforms: createInitialPlatformStates(),
    mobileSync: {
      enabled: false,
      serverUrl: 'http://127.0.0.1:4789',
      syncId: '',
      secretKey: '',
    },
    updatedAt: now.toISOString(),
  };
}
