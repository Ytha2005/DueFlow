import {
  applyOverlays,
  createEmptyStore,
  generateSyncCredentials,
  mergePlatformCourses,
  mergePlatformTasks,
  sortTasksForFocus,
  type AdapterSyncResult,
  type DueFlowStoreData,
  type PlatformId,
  type UserTaskOverlay,
} from '@dueflow/core';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export class AtomicJsonStore {
  private readonly filePath: string;
  private cache: DueFlowStoreData;

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, 'dueflow-store.json');
    this.cache = this.loadFromDisk();
  }

  private loadFromDisk(): DueFlowStoreData {
    try {
      if (existsSync(this.filePath)) {
        const raw = readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<DueFlowStoreData>;
        const base = createEmptyStore();
        const mergedPlatforms = { ...base.platforms };
        for (const pid of Object.keys(base.platforms) as PlatformId[]) {
          if (parsed.platforms?.[pid]) {
            mergedPlatforms[pid] = { ...base.platforms[pid], ...parsed.platforms[pid] };
          }
          if (!mergedPlatforms[pid].connected) {
            mergedPlatforms[pid] = { ...mergedPlatforms[pid], lastError: undefined };
          }
        }
        const validIds = new Set<string>(Object.keys(base.platforms));
        return {
          ...base,
          ...parsed,
          dataMode: 'real',
          campusSchool: parsed.campusSchool ?? base.campusSchool,
          platforms: mergedPlatforms,
          mobileSync: { ...base.mobileSync, ...(parsed.mobileSync ?? {}), lastError: undefined },
          overlays: parsed.overlays ?? {},
          tasks: Array.isArray(parsed.tasks)
            ? parsed.tasks.filter((t) => validIds.has(t.platform))
            : [],
          courses: Array.isArray(parsed.courses)
            ? parsed.courses.filter((c) => validIds.has(c.platform))
            : [],
        };
      }
    } catch {
      // Fall back to fresh store if corrupted
    }
    const fresh = createEmptyStore();
    this.persist(fresh);
    return fresh;
  }

  private persist(data: DueFlowStoreData): DueFlowStoreData {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const next: DueFlowStoreData = { ...data, updatedAt: new Date().toISOString() };
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
    renameSync(tmpPath, this.filePath);
    this.cache = next;
    return next;
  }

  get(): DueFlowStoreData {
    return this.cache;
  }

  getFilePath(): string {
    return this.filePath;
  }

  update(mutator: (current: DueFlowStoreData) => DueFlowStoreData): DueFlowStoreData {
    const next = mutator(this.cache);
    return this.persist(next);
  }

  updateOverlay(
    taskId: string,
    patch: Partial<Omit<UserTaskOverlay, 'updatedAt'>>
  ): DueFlowStoreData {
    return this.update((cur) => {
      const nowIso = new Date().toISOString();
      const prev = cur.overlays[taskId] ?? { updatedAt: nowIso };
      const overlays = {
        ...cur.overlays,
        [taskId]: { ...prev, ...patch, updatedAt: nowIso },
      };
      const tasks = sortTasksForFocus(applyOverlays(cur.tasks, overlays));
      return { ...cur, overlays, tasks };
    });
  }

  applySyncResult(result: AdapterSyncResult): DueFlowStoreData {
    return this.update((cur) => {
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
      const platformTaskCount = nextTasks.filter((t) => t.platform === result.platform).length;
      const platformCourseCount = nextCourses.filter((c) => c.platform === result.platform).length;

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
            taskCount: platformTaskCount,
            courseCount: platformCourseCount,
          },
        },
      };
    });
  }

  clearPlatformData(platform: PlatformId): DueFlowStoreData {
    return this.update((cur) => ({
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
    }));
  }

  ensureMobileSyncCredentials(): DueFlowStoreData {
    if (this.cache.mobileSync.syncId && this.cache.mobileSync.secretKey) {
      return this.cache;
    }
    const creds = generateSyncCredentials();
    return this.update((cur) => ({
      ...cur,
      mobileSync: {
        ...cur.mobileSync,
        syncId: cur.mobileSync.syncId || creds.syncId,
        secretKey: cur.mobileSync.secretKey || creds.secretKey,
      },
    }));
  }
}
