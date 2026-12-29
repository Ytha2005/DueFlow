import type {
  AdapterSyncResult,
  HttpClient,
  PlatformAdapter,
  PlatformId,
  SyncOptions,
} from '../types.js';
import { campusAdapter } from './campus.js';
import { chaoxingAdapter } from './chaoxing.js';
import { icourse163Adapter } from './icourse163.js';
import { ketangpaiAdapter } from './ketangpai.js';
import { unipusAdapter } from './unipus.js';
import { normalizeAdapterError } from './utils.js';
import { yuketangAdapter } from './yuketang.js';
import { zhihuishuAdapter } from './zhihuishu.js';

export const ADAPTER_MAP: Record<PlatformId, PlatformAdapter> = {
  chaoxing: chaoxingAdapter,
  yuketang: yuketangAdapter,
  zhihuishu: zhihuishuAdapter,
  ketangpai: ketangpaiAdapter,
  icourse163: icourse163Adapter,
  campus: campusAdapter,
  unipus: unipusAdapter,
};

export function getAdapter(platform: PlatformId): PlatformAdapter {
  return ADAPTER_MAP[platform];
}

/**
 * Fault-isolated multi-platform sync runner:
 * failure, expiration, or rate-limiting on one platform NEVER blocks the others.
 */
export async function syncPlatformsIsolated(
  platforms: PlatformId[],
  getClient: (platform: PlatformId) => HttpClient,
  options?: SyncOptions
): Promise<AdapterSyncResult[]> {
  const results = await Promise.all(
    platforms.map(async (platform): Promise<AdapterSyncResult> => {
      const syncedAt = (options?.now ?? new Date()).toISOString();
      try {
        const adapter = ADAPTER_MAP[platform];
        const client = getClient(platform);
        return await adapter.sync(client, options);
      } catch (err) {
        const normalized = normalizeAdapterError(err);
        return {
          platform,
          ok: false,
          courses: [],
          tasks: [],
          errorCode: normalized.code,
          errorMessage: normalized.message,
          syncedAt,
        };
      }
    })
  );
  return results;
}

export {
  chaoxingAdapter,
  yuketangAdapter,
  zhihuishuAdapter,
  ketangpaiAdapter,
  icourse163Adapter,
  campusAdapter,
  unipusAdapter,
};
export * from './utils.js';
