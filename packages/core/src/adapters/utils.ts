import type { HttpResponse, PlatformErrorCode, TaskType } from '../types.js';

export class AdapterError extends Error {
  readonly code: PlatformErrorCode;
  constructor(code: PlatformErrorCode, message: string) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
  }
}

export function safeJsonParse<T = unknown>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function stripHtml(input: string | undefined | null): string {
  if (!input) return '';
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function inferTaskType(title: string, hint?: string): TaskType {
  const combined = `${title} ${hint ?? ''}`.toLowerCase();
  if (/互评|peer/.test(combined)) return 'peer_review';
  if (/实验|上机|lab|报告|仿真/.test(combined)) return 'lab';
  if (/测验|测试|考试|随堂|quiz|exam|test/.test(combined)) return 'quiz';
  return 'homework';
}

/**
 * Parses timestamps from Unix seconds, Unix milliseconds, ISO strings,
 * Chinese dates ("2026-12-30 23:59"), or relative Chinese remaining phrases
 * ("剩余 3小时12分钟", "剩余 2天5小时").
 */
export function parseDateFlexible(
  raw: string | number | null | undefined,
  now: Date = new Date()
): string | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  const text = raw.trim();
  if (!text) return null;

  // Pure numeric string
  if (/^\d{10,13}$/.test(text)) {
    return parseDateFlexible(Number(text), now);
  }

  // Explicit ISO-8601 timestamp with timezone offset or UTC 'Z' (e.g. "2026-12-30T15:59:00Z")
  // Must be checked BEFORE cnFull so UTC timestamps aren't misinterpreted as +08:00!
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  // Relative Chinese countdown (common on Chaoxing work list)
  const relMatch = text.match(
    /(?:剩余|还有)\s*(?:(\d+)\s*天)?\s*(?:(\d+)\s*(?:小时|时))?\s*(?:(\d+)\s*(?:分钟|分))?/
  );
  if (relMatch && (relMatch[1] || relMatch[2] || relMatch[3])) {
    const days = Number(relMatch[1] || 0);
    const hours = Number(relMatch[2] || 0);
    const mins = Number(relMatch[3] || 0);
    const target = new Date(now.getTime() + ((days * 24 + hours) * 60 + mins) * 60 * 1000);
    return target.toISOString();
  }

  // Chinese explicit datetime: 2026年12月30日 23:59 or 2026-12-30 23:59(:00)
  const cnFull = text.match(
    /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (cnFull) {
    const [, y, m, d, hh = '23', mm = '59', ss = '00'] = cnFull;
    const isoLocal = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm.padStart(2, '0')}:${ss.padStart(2, '0')}+08:00`;
    const parsed = new Date(isoLocal);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  // Month-day only: "12-30 23:59" or "12月30日 22:00"
  const mdOnly = text.match(/(\d{1,2})[-/.月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (mdOnly) {
    const [, m, d, hh = '23', mm = '59'] = mdOnly;
    const year = now.getFullYear();
    const isoLocal = `${year}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm.padStart(2, '0')}:00+08:00`;
    const parsed = new Date(isoLocal);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  const direct = new Date(text);
  return Number.isNaN(direct.getTime()) ? null : direct.toISOString();
}

export function assertHttpNotRateLimitedOrAuthExpired(
  res: HttpResponse,
  loginMarkers: readonly string[] = []
): void {
  if (res.status === 429) {
    throw new AdapterError('RATE_LIMITED', '平台请求触发频率限制，请稍后再试。');
  }
  if (res.status === 401 || res.status === 403) {
    throw new AdapterError('AUTH_EXPIRED', '登录状态已过期，请重新打开官方页面登录。');
  }
  for (const marker of loginMarkers) {
    if (res.url.includes(marker) || res.text.includes(marker)) {
      throw new AdapterError('AUTH_EXPIRED', '检测到跳转登录页，会话已过期，请重新登录。');
    }
  }
}

export function normalizeAdapterError(err: unknown): {
  code: PlatformErrorCode;
  message: string;
} {
  if (err instanceof AdapterError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    const msg = err.message || '同步失败';
    if (/401|403|unauthorized|login|过期/i.test(msg)) {
      return { code: 'AUTH_EXPIRED', message: msg };
    }
    if (/429|rate|频繁|限流/i.test(msg)) {
      return { code: 'RATE_LIMITED', message: msg };
    }
    if (/timeout|fetch|network|econn|enotfound|failed to fetch/i.test(msg)) {
      return { code: 'NETWORK_ERROR', message: `网络连接异常：${msg}` };
    }
    return { code: 'UNKNOWN_ERROR', message: msg };
  }
  return { code: 'UNKNOWN_ERROR', message: '发生未知同步错误' };
}
