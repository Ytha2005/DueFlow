import {
  DEFAULT_FEISHU_FEEDBACK_WEBHOOK,
  normalizePlatformFeedback,
} from './feedback.js';
import type {
  PlatformCaptureCookieMeta,
  PlatformCaptureEndpoint,
  PlatformCaptureReport,
  PlatformCaptureStorageMeta,
  PlatformRequestFeedback,
} from './types.js';

export interface RawCapturedExchange {
  method: string;
  url: string;
  status: number;
  contentType?: string;
  requestHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
  resourceType?: string;
}

const STATIC_EXT_RE =
  /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|svg|webp|ico|avif|woff2?|ttf|eot|otf|mp4|mp3|webm|m3u8|ts|wasm|pdf|zip|rar|7z|docx?|pptx?|xlsx?)(?:$|\?)/i;

const IGNORED_RESOURCE_TYPES = new Set([
  'Image',
  'Stylesheet',
  'Font',
  'Media',
  'Script',
  'WebSocket',
  'Manifest',
  'Ping',
  'Preflight',
  'CSPViolationReport',
  'Other',
]);

const TELEMETRY_HOST_RE =
  /(?:^|\.)(?:google-analytics\.com|googletagmanager\.com|doubleclick\.net|hm\.baidu\.com|cnzz\.com|umeng\.com|sentry\.io|bootcdn\.net|jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|at\.alicdn\.com|g\.alicdn\.com)$/i;

const LOGIN_PATH_RE =
  /(?:\/login\b|\/signin\b|\/cas\/|\/sso\b|\/oauth|\/passport|\/captcha|\/verifycode|j_spring_security_check|\/auth\/(?:login|token|realms))/i;

const LOGIN_HOST_RE =
  /^(?:id|ids|cas|sso|auth|authserver|login|passport|identity\d*)\./i;

const SENSITIVE_HEADER_RE =
  /(?:auth|token|cookie|csrf|xsrf|sess|ticket|secret|sign|key|pwd|pass)/i;

const IGNORED_HEADER_KEYS = new Set([
  'user-agent',
  'accept-language',
  'accept-encoding',
  'connection',
  'host',
  'origin',
  'pragma',
  'cache-control',
  'upgrade-insecure-requests',
  'content-length',
  'dnt',
  'priority',
  'te',
]);

const CREDENTIAL_JSON_KEY_RE =
  /(?:pass(?:word|wd)?|pwd|secret|token|jwt|ticket|cookie|session|auth|csrf|xsrf|access_?key|private_?key|refresh_?token|salt|signature|sign_?key|credential)/i;

const PII_JSON_KEY_RE =
  /^(?:phone|mobile|tel|telephone|cellphone|email|mail|id_?card|identity_?no|sfzh|address|home_?address|birthday|birth|real_?name|true_?name|student_?name|stu_?name|person_?name|student_?no|stu_?no|user_?no|xh|xm|nick_?name|username|user_?name|account|login_?name|avatar|head_?img|portrait|photo|openid|open_?id|unionid|union_?id)$/i;

const HIGH_RELEVANCE_URL_RE =
  /(?:homework|assignment|work|task|todo|course|class|lesson|quiz|exam|submit|deadline|end_?time|due|profile|user|student|\/me\b|semester|term|activity|chapter|schedule|learn|study|teach|grade|notice)/i;

const HIGH_RELEVANCE_KEY_RE =
  /"(?:homework|homework_activities|todo_list|assignment|assignments|deadline|end_time|endTime|endtime|submit_end_time|isSubmit|submitted|is_submitted|is_finished|courseName|course_name|courses|my_courses|classroom_id|workId|homeworkId)"/i;

const JWT_RE = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}$/;
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ID_CARD_RE =
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;

const MAX_RETAINED_ENDPOINTS = 24;
const MAX_JSON_DEPTH = 6;
const MAX_ARRAY_SAMPLE = 2;
const MAX_OBJECT_KEYS = 35;
const MAX_STRING_LEN = 160;
const FEISHU_CHUNK_CHAR_LIMIT = 7600;
const FEISHU_MAX_CHUNKS = 6;

export function isLikelyLoginUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return LOGIN_HOST_RE.test(u.hostname) || LOGIN_PATH_RE.test(u.pathname + u.hash);
  } catch {
    return false;
  }
}

export function sanitizeUrlSummary(rawUrl: string): {
  origin: string;
  pathname: string;
  queryKeys: string[];
  display: string;
} | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const queryKeys = Array.from(new Set(Array.from(u.searchParams.keys()))).sort();
    const display =
      queryKeys.length > 0
        ? `${u.origin}${u.pathname}?${queryKeys.join('&')}`
        : `${u.origin}${u.pathname}`;
    return {
      origin: u.origin,
      pathname: u.pathname || '/',
      queryKeys,
      display,
    };
  } catch {
    return null;
  }
}

export function normalizePathnameForDedup(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => {
      if (!seg) return seg;
      if (/^\d{2,}$/.test(seg)) return '{id}';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) {
        return '{uuid}';
      }
      if (/^[0-9a-f]{16,}$/i.test(seg)) return '{hex}';
      return seg;
    })
    .join('/');
}

export function classifyStorageValueShape(rawValue: string): string {
  const trimmed = (rawValue ?? '').trim();
  if (!trimmed) return 'empty';
  if (JWT_RE.test(trimmed)) return 'jwt';
  if (trimmed === 'true' || trimmed === 'false') return 'boolean';
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return `number(len=${trimmed.length})`;
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return `json-array(len=${parsed.length})`;
      }
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 8);
        return `json(keys: ${keys.join(', ')})`;
      }
    } catch {
      // fall through
    }
  }
  return `string(len=${trimmed.length})`;
}

export function scrubStringSecretsAndPii(raw: string, maxLen = MAX_STRING_LEN): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (JWT_RE.test(trimmed)) return '<REDACTED_JWT>';
  if (/^Bearer\s+\S{8,}/i.test(trimmed)) return 'Bearer <REDACTED>';
  if (/^Basic\s+\S{6,}/i.test(trimmed)) return 'Basic <REDACTED>';
  if (/^data:[^;]+;base64,/i.test(trimmed)) return '<BASE64_OMITTED>';
  if (trimmed.length >= 64 && /^[A-Za-z0-9+/_=-]+$/.test(trimmed) && !trimmed.includes(' ')) {
    return `<OPAQUE_TOKEN len=${trimmed.length}>`;
  }

  let out = trimmed
    .replace(PHONE_RE, '<MASKED_PHONE>')
    .replace(EMAIL_RE, '<MASKED_EMAIL>')
    .replace(ID_CARD_RE, '<MASKED_ID>');

  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen)}…`;
  }
  return out;
}

export function redactJsonValue(value: unknown, keyHint = '', depth = 0): unknown {
  if (value === null || value === undefined) return value;

  if (keyHint) {
    if (CREDENTIAL_JSON_KEY_RE.test(keyHint)) {
      return '<REDACTED>';
    }
    if (PII_JSON_KEY_RE.test(keyHint)) {
      return '<MASKED>';
    }
  }

  if (typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }

  if (typeof value === 'string') {
    return scrubStringSecretsAndPii(value);
  }

  if (depth >= MAX_JSON_DEPTH) {
    return Array.isArray(value) ? `[Array(${value.length})]` : '{Object}';
  }

  if (Array.isArray(value)) {
    const sampled = value
      .slice(0, MAX_ARRAY_SAMPLE)
      .map((item) => redactJsonValue(item, '', depth + 1));
    if (value.length > MAX_ARRAY_SAMPLE) {
      sampled.push(`...(+${value.length - MAX_ARRAY_SAMPLE} more)`);
    }
    return sampled;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries.slice(0, MAX_OBJECT_KEYS)) {
      out[k] = redactJsonValue(v, k, depth + 1);
    }
    if (entries.length > MAX_OBJECT_KEYS) {
      out['...'] = `+${entries.length - MAX_OBJECT_KEYS} keys`;
    }
    return out;
  }

  return String(value);
}

function redactHeaderValue(lowerKey: string, rawVal: string): string {
  const val = rawVal.trim();
  if (lowerKey === 'referer') {
    const summary = sanitizeUrlSummary(val);
    return summary ? `${summary.origin}${summary.pathname}` : '<REDACTED>';
  }
  if (lowerKey === 'content-type' || lowerKey === 'accept' || lowerKey === 'x-requested-with') {
    return val.slice(0, 80);
  }
  if (SENSITIVE_HEADER_RE.test(lowerKey)) {
    if (/^Bearer\s+/i.test(val)) return `Bearer <REDACTED len=${val.length}>`;
    if (/^Basic\s+/i.test(val)) return 'Basic <REDACTED>';
    if (JWT_RE.test(val)) return '<REDACTED jwt>';
    return `<REDACTED len=${val.length}>`;
  }
  if (/^[a-zA-Z0-9._-]{1,24}$/.test(val) && !/^\d{6,}$/.test(val)) {
    return val;
  }
  return `<VALUE len=${val.length}>`;
}

export function sanitizeRequestHeaders(
  headers?: Record<string, string>
): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (!rawVal) continue;
    const key = rawKey.toLowerCase();
    if (key.startsWith(':') || key.startsWith('sec-') || IGNORED_HEADER_KEYS.has(key)) {
      continue;
    }
    out[key] = redactHeaderValue(key, rawVal);
  }
  return out;
}

export function sanitizeRequestBody(
  body: string | undefined,
  contentType: string | undefined,
  isLoginUrl: boolean
): unknown {
  if (isLoginUrl || !body || !body.trim()) return undefined;
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return redactJsonValue(JSON.parse(trimmed));
    } catch {
      return undefined;
    }
  }
  if ((contentType ?? '').toLowerCase().includes('application/x-www-form-urlencoded')) {
    try {
      const params = new URLSearchParams(trimmed);
      const keys = Array.from(new Set(Array.from(params.keys()))).slice(0, 25);
      return keys.length > 0 ? { _formKeys: keys } : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function sanitizeResponseBody(
  body: string | undefined,
  contentType: string | undefined,
  isLoginUrl: boolean
): unknown {
  if (isLoginUrl || !body || !body.trim()) return undefined;
  const trimmed = body.trim();
  const ct = (contentType ?? '').toLowerCase();

  if (ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return redactJsonValue(JSON.parse(trimmed));
    } catch {
      // fall through
    }
  }

  if (ct.includes('text/html') || /^<!doctype html|^<html/i.test(trimmed)) {
    const titleMatch = trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? scrubStringSecretsAndPii(titleMatch[1].replace(/<[^>]+>/g, ''), 80) : '';
    const cleaned = trimmed
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = scrubStringSecretsAndPii(cleaned, 320);
    if (!title && !snippet) return undefined;
    return {
      _htmlTitle: title || undefined,
      _htmlSnippet: snippet || undefined,
    };
  }

  return undefined;
}

export function shouldIgnoreCapturedRequest(raw: RawCapturedExchange): boolean {
  const method = (raw.method || 'GET').toUpperCase();
  if (method === 'OPTIONS' || method === 'HEAD') return true;
  if (raw.resourceType && IGNORED_RESOURCE_TYPES.has(raw.resourceType)) return true;

  let parsed: URL;
  try {
    parsed = new URL(raw.url);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
  if (TELEMETRY_HOST_RE.test(parsed.hostname)) return true;
  if (STATIC_EXT_RE.test(parsed.pathname)) return true;

  const ct = (raw.contentType ?? '').toLowerCase();
  if (
    ct &&
    (ct.startsWith('image/') ||
      ct.startsWith('font/') ||
      ct.startsWith('audio/') ||
      ct.startsWith('video/') ||
      ct.includes('javascript') ||
      ct.includes('text/css'))
  ) {
    return true;
  }

  return false;
}

function getRootDomain(hostname: string): string {
  const parts = hostname.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (['edu.cn', 'com.cn', 'org.cn', 'gov.cn', 'net.cn', 'ac.cn'].includes(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function classifyEndpointRelevance(
  endpoint: Pick<PlatformCaptureEndpoint, 'origin' | 'pathname' | 'contentType' | 'responseBodySample'>,
  targetRootDomain: string
): 'high' | 'medium' | 'low' {
  const respText = endpoint.responseBodySample
    ? JSON.stringify(endpoint.responseBodySample).slice(0, 1200)
    : '';
  if (HIGH_RELEVANCE_URL_RE.test(endpoint.pathname) || HIGH_RELEVANCE_KEY_RE.test(respText)) {
    return 'high';
  }
  try {
    const host = new URL(endpoint.origin).hostname;
    const isSameRoot = targetRootDomain && getRootDomain(host) === targetRootDomain;
    const isJson = endpoint.contentType.toLowerCase().includes('json');
    if (isSameRoot && isJson) return 'medium';
    if (isSameRoot) return 'low';
  } catch {
    // ignore
  }
  return 'low';
}

export function buildSanitizedCaptureReport(params: {
  feedback: PlatformRequestFeedback;
  sourceLabel: string;
  visitedPages: string[];
  cookieMeta: PlatformCaptureCookieMeta[];
  storageMeta: PlatformCaptureStorageMeta[];
  exchanges: RawCapturedExchange[];
  now?: Date;
}): PlatformCaptureReport {
  const normalizedFeedback = normalizePlatformFeedback(params.feedback);
  const targetHost = new URL(normalizedFeedback.platformUrl).hostname;
  const targetRootDomain = getRootDomain(targetHost);

  const sanitizedPages = Array.from(
    new Set(
      params.visitedPages
        .map((p) => sanitizeUrlSummary(p))
        .filter((s): s is NonNullable<typeof s> => Boolean(s))
        .map((s) => `${s.origin}${s.pathname}`)
    )
  ).slice(0, 20);

  const dedupCookies = new Map<string, PlatformCaptureCookieMeta>();
  for (const c of params.cookieMeta) {
    if (!c.name || !c.domain) continue;
    const key = `${c.domain.toLowerCase()}|${c.name}`;
    if (!dedupCookies.has(key)) {
      dedupCookies.set(key, {
        domain: c.domain,
        name: c.name,
        httpOnly: Boolean(c.httpOnly),
        secure: Boolean(c.secure),
        sameSite: c.sameSite,
      });
    }
  }

  const dedupStorage = new Map<string, PlatformCaptureStorageMeta>();
  for (const s of params.storageMeta) {
    if (!s.key || !s.origin) continue;
    const key = `${s.origin}|${s.area}|${s.key}`;
    if (!dedupStorage.has(key)) {
      dedupStorage.set(key, {
        origin: s.origin,
        area: s.area,
        key: s.key.slice(0, 80),
        valueShape: s.valueShape.slice(0, 120),
      });
    }
  }

  const grouped = new Map<string, PlatformCaptureEndpoint>();
  let totalObservedRequests = 0;

  for (const raw of params.exchanges) {
    if (shouldIgnoreCapturedRequest(raw)) continue;
    const urlInfo = sanitizeUrlSummary(raw.url);
    if (!urlInfo) continue;

    totalObservedRequests += 1;
    const method = (raw.method || 'GET').toUpperCase();
    const isLogin = isLikelyLoginUrl(raw.url);
    const dedupPath = normalizePathnameForDedup(urlInfo.pathname);
    const groupKey = `${method} ${urlInfo.origin}${dedupPath}`;
    const contentType = (raw.contentType ?? '').split(';')[0].trim();

    const reqBody = sanitizeRequestBody(raw.requestBody, raw.contentType, isLogin);
    const respBody = sanitizeResponseBody(raw.responseBody, raw.contentType, isLogin);
    const reqHeaders = sanitizeRequestHeaders(raw.requestHeaders);

    const existing = grouped.get(groupKey);
    if (existing) {
      existing.hits += 1;
      for (const qk of urlInfo.queryKeys) {
        if (!existing.queryKeys.includes(qk)) existing.queryKeys.push(qk);
      }
      if (!existing.responseBodySample && respBody !== undefined) {
        existing.responseBodySample = respBody;
        existing.status = raw.status;
        existing.contentType = contentType || existing.contentType;
        existing.relevance = classifyEndpointRelevance(existing, targetRootDomain);
      }
      continue;
    }

    const endpoint: PlatformCaptureEndpoint = {
      method,
      origin: urlInfo.origin,
      pathname: dedupPath,
      queryKeys: urlInfo.queryKeys.slice(0, 20),
      status: raw.status,
      contentType,
      requestHeaderHints: reqHeaders,
      ...(reqBody !== undefined ? { requestBodySample: reqBody } : {}),
      ...(respBody !== undefined ? { responseBodySample: respBody } : {}),
      relevance: 'low',
      hits: 1,
    };
    endpoint.relevance = classifyEndpointRelevance(endpoint, targetRootDomain);
    grouped.set(groupKey, endpoint);
  }

  const relevanceRank: Record<PlatformCaptureEndpoint['relevance'], number> = {
    high: 0,
    medium: 1,
    low: 2,
  };

  const sorted = Array.from(grouped.values()).sort((a, b) => {
    const rDiff = relevanceRank[a.relevance] - relevanceRank[b.relevance];
    if (rDiff !== 0) return rDiff;
    const okA = a.status >= 200 && a.status < 300 ? 0 : 1;
    const okB = b.status >= 200 && b.status < 300 ? 0 : 1;
    if (okA !== okB) return okA - okB;
    const bodyA = a.responseBodySample ? 0 : 1;
    const bodyB = b.responseBodySample ? 0 : 1;
    if (bodyA !== bodyB) return bodyA - bodyB;
    return b.hits - a.hits;
  });

  const retained = sorted.slice(0, MAX_RETAINED_ENDPOINTS);
  const highRelevanceEndpoints = retained.filter((e) => e.relevance === 'high').length;

  return {
    schemaVersion: 1,
    capturedAt: (params.now ?? new Date()).toISOString(),
    sourceLabel: params.sourceLabel,
    platformName: normalizedFeedback.platformName,
    platformUrl: normalizedFeedback.platformUrl,
    contact: normalizedFeedback.contact,
    visitedPages: sanitizedPages,
    cookieMeta: Array.from(dedupCookies.values()).slice(0, 40),
    storageMeta: Array.from(dedupStorage.values()).slice(0, 40),
    endpoints: retained,
    stats: {
      totalObservedRequests,
      retainedEndpoints: retained.length,
      highRelevanceEndpoints,
      truncatedByBudget: sorted.length > MAX_RETAINED_ENDPOINTS,
    },
  };
}

export function formatCaptureReportPreview(report: PlatformCaptureReport): string {
  return JSON.stringify(report, null, 2);
}

function splitTextByLines(text: string, maxChars: number, maxChunks: number): {
  chunks: string[];
  truncated: boolean;
} {
  const lines = text.split('\n');
  const chunks: string[] = [];
  let cur = '';

  for (const line of lines) {
    const piece = line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
    if (cur.length + piece.length + 1 > maxChars && cur.length > 0) {
      chunks.push(cur);
      if (chunks.length >= maxChunks) {
        return { chunks, truncated: true };
      }
      cur = piece;
    } else {
      cur = cur ? `${cur}\n${piece}` : piece;
    }
  }
  if (cur && chunks.length < maxChunks) {
    chunks.push(cur);
  }
  return { chunks, truncated: false };
}

export function buildFeishuCapturePayloads(
  report: PlatformCaptureReport,
  now: Date = new Date()
) {
  const timeText = now.toLocaleString('zh-CN', {
    hour12: false,
    timeZone: 'Asia/Shanghai',
  });

  const summaryLines: string[] = [
    `平台名称：${report.platformName}`,
    `平台网址：${report.platformUrl}`,
    `联系方式：${report.contact}`,
    `采集来源：${report.sourceLabel} · ${timeText}`,
    `采集统计：保留 ${report.stats.retainedEndpoints} 个接口（高相关 ${report.stats.highRelevanceEndpoints} 个，总观测 ${report.stats.totalObservedRequests} 次）`,
    '',
    `访问页面 (${report.visitedPages.length})：`,
    ...(report.visitedPages.length > 0
      ? report.visitedPages.map((p) => `- ${p}`)
      : ['- （无）']),
    '',
    `Cookie 名称 (${report.cookieMeta.length}，不含任何值)：`,
    ...(report.cookieMeta.length > 0
      ? report.cookieMeta.map(
          (c) =>
            `- ${c.domain} | ${c.name}${c.httpOnly ? ' [HttpOnly]' : ''}${c.secure ? ' [Secure]' : ''}`
        )
      : ['- （无）']),
    '',
    `Storage 键形态 (${report.storageMeta.length}，不含任何值)：`,
    ...(report.storageMeta.length > 0
      ? report.storageMeta.map((s) => `- [${s.area}] ${s.key}: ${s.valueShape}`)
      : ['- （无）']),
    '',
    `接口索引 (${report.endpoints.length})：`,
    ...report.endpoints.map(
      (ep) =>
        `- [${ep.relevance.toUpperCase()}] ${ep.method} ${ep.origin}${ep.pathname}${ep.queryKeys.length ? `?${ep.queryKeys.join('&')}` : ''} (${ep.status}, x${ep.hits})`
    ),
  ];

  const endpointsJson = JSON.stringify(report.endpoints, null, 2);
  const fullBody = `${summaryLines.join('\n')}\n\n=== 脱敏接口详情 JSON ===\n${endpointsJson}`;

  const { chunks, truncated } = splitTextByLines(
    fullBody,
    FEISHU_CHUNK_CHAR_LIMIT,
    FEISHU_MAX_CHUNKS
  );

  if (truncated && chunks.length > 0) {
    chunks[chunks.length - 1] += '\n\n[注：超出飞书分片上限，其余低优先级接口已截断]';
  }

  const total = Math.max(1, chunks.length);
  return chunks.map((chunk, idx) => ({
    msg_type: 'post',
    content: {
      post: {
        zh_cn: {
          title:
            total === 1
              ? `DueFlow 新平台适配采集包：${report.platformName}`
              : `DueFlow 新平台适配采集包 [${idx + 1}/${total}]：${report.platformName}`,
          content: [[{ tag: 'text', text: chunk }]],
        },
      },
    },
  }));
}

export async function submitPlatformCaptureToFeishu(
  report: PlatformCaptureReport,
  options?: {
    webhookUrl?: string;
    fetchImpl?: typeof fetch;
    now?: Date;
    partDelayMs?: number;
  }
): Promise<{ ok: true; partsSent: number; message: string }> {
  const webhookUrl = options?.webhookUrl || DEFAULT_FEISHU_FEEDBACK_WEBHOOK;
  const fetchFn = options?.fetchImpl ?? fetch;
  const payloads = buildFeishuCapturePayloads(report, options?.now ?? new Date());
  const delayMs = options?.partDelayMs ?? 250;

  for (let i = 0; i < payloads.length; i += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetchFn(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payloads[i]),
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: { code?: number; StatusCode?: number; msg?: string; StatusMessage?: string } | null =
        null;
      try {
        parsed = JSON.parse(text);
      } catch {
        // non-JSON
      }
      const okCode = parsed && (parsed.code === 0 || parsed.StatusCode === 0);
      if (!res.ok || (parsed && !okCode)) {
        const reason = parsed?.msg || parsed?.StatusMessage || `HTTP ${res.status}`;
        throw new Error(`第 ${i + 1}/${payloads.length} 条推送失败：${reason}`);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('推送超时，请检查网络连接后重试');
      }
      throw err instanceof Error ? err : new Error('采集包推送失败，请稍后重试');
    } finally {
      clearTimeout(timer);
    }

    if (i < payloads.length - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return {
    ok: true,
    partsSent: payloads.length,
    message:
      payloads.length > 1
        ? `脱敏采集包已发送给开发者（共 ${payloads.length} 段），感谢协助适配！`
        : '脱敏采集包已发送给开发者，感谢协助适配！',
  };
}
