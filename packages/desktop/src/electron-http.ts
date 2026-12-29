import type { HttpClient, HttpRequestOptions, HttpResponse, PlatformId } from '@dueflow/core';
import { app, BrowserWindow, session, type Session } from 'electron';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEBUG_NET = process.env.DUEFLOW_DEBUG_NET === '1';
const monitoredSessions = new WeakSet<Session>();
let monitorLogInitialized = false;

function getMonitorLogPath(): string {
  return join(app.getPath('userData'), 'net-monitor.log');
}

function sanitizeUrlForLog(raw: string): string {
  try {
    const u = new URL(raw);
    for (const key of ['pwd', 'password', 'token', 'secretStr', 'ticket']) {
      if (u.searchParams.has(key)) u.searchParams.set(key, '***');
    }
    return u.toString().slice(0, 220);
  } catch {
    return raw.slice(0, 180);
  }
}

export function appendNetMonitorLog(event: string, data: Record<string, unknown>): void {
  if (!DEBUG_NET) return;
  try {
    const p = getMonitorLogPath();
    if (!monitorLogInitialized) {
      monitorLogInitialized = true;
      writeFileSync(p, '', 'utf8');
    }
    appendFileSync(
      p,
      `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`,
      'utf8'
    );
  } catch {
    // ignore log failures
  }
}

function attachSessionMonitor(platform: PlatformId, ses: Session): void {
  if (!DEBUG_NET || monitoredSessions.has(ses)) return;
  monitoredSessions.add(ses);
  ses.webRequest.onHeadersReceived((details, cb) => {
    const u = details.url;
    if (!/\.(png|jpg|jpeg|gif|svg|webp|woff2?|ttf|css|ico|mp4|mp3)(\?|$)/i.test(u)) {
      const rawSc =
        details.responseHeaders?.['set-cookie'] ?? details.responseHeaders?.['Set-Cookie'] ?? [];
      const setCookies = rawSc.map((line) => {
        const parts = line.split(';').map((x) => x.trim());
        const name = parts[0]?.split('=')[0] || '';
        const flags = parts
          .slice(1)
          .filter((f) => /^(domain|path|expires|max-age|samesite|httponly|secure)/i.test(f));
        return `${name}(${flags.join(',')})`;
      });
      const loc =
        details.responseHeaders?.location?.[0] ?? details.responseHeaders?.Location?.[0] ?? '';
      if (
        details.statusCode >= 300 ||
        setCookies.length > 0 ||
        /login|gologin|ssoLogin|userInfo|isLogin|course|homework|exam|reminder|todo|work\/list|learn|rpc/i.test(u)
      ) {
        appendNetMonitorLog('http_resp', {
          platform,
          method: details.method,
          status: details.statusCode,
          url: sanitizeUrlForLog(u),
          ...(loc ? { location: sanitizeUrlForLog(loc) } : {}),
          ...(setCookies.length ? { setCookies } : {}),
        });
      }
    }
    cb({ cancel: false });
  });
}

export const STANDARD_CHROME_UA =
  process.platform === 'win32'
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function getPlatformPartition(platform: PlatformId): string {
  return `persist:platform-${platform}`;
}

export function getPlatformSession(platform: PlatformId): Session {
  const ses = session.fromPartition(getPlatformPartition(platform));
  ses.setUserAgent(STANDARD_CHROME_UA);
  attachSessionMonitor(platform, ses);
  return ses;
}

/**
 * Offscreen read-only page helper for Zhihuishu `gateway/t/v1` endpoints.
 * Loads Zhihuishu's official `base2.zhihuishu.com/js/2.js` on the official
 * `onlineweb.zhihuishu.com` origin inside the user's isolated partition to compute
 * official `secretStr` parameters via `window.labc` + `window.yxyz`, then auto-disposes.
 */
let zhsHelperWin: BrowserWindow | null = null;
let zhsHelperReady: Promise<BrowserWindow | null> | null = null;
let zhsHelperIdleTimer: NodeJS.Timeout | null = null;

function disposeZhsHelper() {
  if (zhsHelperIdleTimer) {
    clearTimeout(zhsHelperIdleTimer);
    zhsHelperIdleTimer = null;
  }
  if (zhsHelperWin && !zhsHelperWin.isDestroyed()) {
    zhsHelperWin.destroy();
  }
  zhsHelperWin = null;
  zhsHelperReady = null;
}

function scheduleZhsHelperCleanup() {
  if (zhsHelperIdleTimer) clearTimeout(zhsHelperIdleTimer);
  zhsHelperIdleTimer = setTimeout(disposeZhsHelper, 20000);
}

async function ensureZhsHelperWindow(): Promise<BrowserWindow | null> {
  if (zhsHelperWin && !zhsHelperWin.isDestroyed()) {
    scheduleZhsHelperCleanup();
    return zhsHelperWin;
  }
  if (zhsHelperReady) return zhsHelperReady;

  zhsHelperReady = (async () => {
    try {
      const partition = getPlatformPartition('zhihuishu');
      getPlatformSession('zhihuishu');
      const win = new BrowserWindow({
        width: 800,
        height: 600,
        show: false,
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      win.webContents.setUserAgent(STANDARD_CHROME_UA);

      // Load official /onlinestuh5 origin so base2.zhihuishu.com/js/2.js executes on zhihuishu.com origin
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10000);
        win.webContents.once('did-finish-load', () => {
          clearTimeout(timer);
          resolve();
        });
        win.webContents.once('did-fail-load', () => {
          clearTimeout(timer);
          resolve();
        });
        void win
          .loadURL('https://onlineweb.zhihuishu.com/onlinestuh5', {
            userAgent: STANDARD_CHROME_UA,
          })
          .catch(() => {
            clearTimeout(timer);
            resolve();
          });
      });

      // Wait briefly for window.labc & window.yxyz from base2.zhihuishu.com/js/2.js
      const ready = await win.webContents
        .executeJavaScript(
          `(async () => {
            for (let i = 0; i < 30; i++) {
              if (typeof window.labc === 'function' && typeof window.yxyz === 'function') return true;
              await new Promise(r => setTimeout(r, 150));
            }
            return false;
          })()`
        )
        .catch(() => false);

      if (!ready || win.isDestroyed()) {
        if (!win.isDestroyed()) win.destroy();
        zhsHelperReady = null;
        return null;
      }

      zhsHelperWin = win;
      scheduleZhsHelperCleanup();
      return win;
    } catch {
      zhsHelperReady = null;
      return null;
    }
  })();

  return zhsHelperReady;
}

async function signZhihuishuGatewayPayload(
  keyId: number,
  payload: Record<string, unknown>
): Promise<{ secretStr: string; date: number } | null> {
  const win = await ensureZhsHelperWindow();
  if (!win || win.isDestroyed()) return null;
  scheduleZhsHelperCleanup();
  try {
    const result = await win.webContents.executeJavaScript(
      `(async () => {
        try {
          window.__dueflowZhsKeys = window.__dueflowZhsKeys || {};
          const kid = ${JSON.stringify(keyId)};
          let k = window.__dueflowZhsKeys[kid];
          if (!k) {
            k = await window.labc(kid);
            if (k) window.__dueflowZhsKeys[kid] = k;
          }
          if (!k) return null;
          const secretStr = window.yxyz(${JSON.stringify(payload)}, k);
          if (typeof secretStr !== 'string' || !secretStr) return null;
          return { secretStr, date: Date.now() };
        } catch {
          return null;
        }
      })()`
    );
    if (result && typeof result.secretStr === 'string') {
      return result as { secretStr: string; date: number };
    }
    return null;
  } catch {
    return null;
  }
}

export function createElectronHttpClient(platform: PlatformId): HttpClient {
  const ses = getPlatformSession(platform);

  const client: HttpClient = {
    async request(url: string, options?: HttpRequestOptions): Promise<HttpResponse> {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? 15000);
      try {
        // In Electron 35 ses.fetch, manually passing a cross-origin `Origin` header switches
        // Chromium into cross-origin CORS mode and strips all SameSite=Lax/unspecified cookies!
        // Strip cross-origin `Origin` headers so all partition session cookies are sent reliably.
        const targetOrigin = (() => {
          try {
            return new URL(url).origin;
          } catch {
            return '';
          }
        })();
        const sanitizedHeaders: Record<string, string> = {
          'User-Agent': STANDARD_CHROME_UA,
        };
        for (const [k, v] of Object.entries(options?.headers ?? {})) {
          if (k.toLowerCase() === 'origin') {
            try {
              if (new URL(v).origin !== targetOrigin) continue;
            } catch {
              continue;
            }
          }
          sanitizedHeaders[k] = v;
        }

        const res = await ses.fetch(url, {
          method: options?.method ?? 'GET',
          headers: sanitizedHeaders,
          body: options?.body,
          credentials: 'include',
          redirect: 'follow',
          signal: controller.signal,
        });
        const text = await res.text();
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
        let jsonSummary: Record<string, unknown> | undefined;
        if (text.trimStart().startsWith('{')) {
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            jsonSummary = {
              code: parsed.code ?? parsed.status ?? parsed.errcode ?? null,
              msg: parsed.message ?? parsed.msg ?? parsed.errmsg ?? null,
              rtType: Array.isArray(parsed.rt) ? `array(${parsed.rt.length})` : typeof parsed.rt,
              resultKeys:
                parsed.result && typeof parsed.result === 'object'
                  ? Object.keys(parsed.result as Record<string, unknown>).slice(0, 10)
                  : parsed.result ?? null,
            };
          } catch {
            // non-JSON
          }
        }
        appendNetMonitorLog('client_fetch', {
          platform,
          method: options?.method ?? 'GET',
          status: res.status,
          url: sanitizeUrlForLog(url),
          finalUrl: sanitizeUrlForLog(res.url || url),
          len: text.length,
          ...(jsonSummary ? { json: jsonSummary } : {}),
        });
        return {
          status: res.status,
          ok: res.ok,
          url: res.url || url,
          headers,
          text,
        };
      } finally {
        clearTimeout(timeout);
      }
    },

    async getCookieValue(domainOrUrl: string, name: string): Promise<string | null> {
      try {
        const byUrl = await ses.cookies.get({ url: domainOrUrl, name });
        if (byUrl[0]?.value) return byUrl[0].value;
        // Fallback: search across the isolated partition by cookie name (handles .domain cookies)
        const byName = await ses.cookies.get({ name });
        return byName[0]?.value ?? null;
      } catch {
        return null;
      }
    },
  };

  if (platform === 'zhihuishu') {
    client.signZhihuishuGateway = signZhihuishuGatewayPayload;
  }

  return client;
}

export async function persistPlatformSessionCookies(platform: PlatformId): Promise<void> {
  try {
    const ses = getPlatformSession(platform);
    const allCookies = await ses.cookies.get({});
    const futureExp = Math.floor(Date.now() / 1000) + 14 * 86400;
    for (const c of allCookies) {
      if (!c.session || !c.domain) continue;
      const cleanHost = c.domain.replace(/^\./, '');
      const url = `${c.secure ? 'https' : 'http'}://${cleanHost}${c.path || '/'}`;
      await ses.cookies
        .set({
          url,
          name: c.name,
          value: c.value,
          domain: c.domain.startsWith('.') ? c.domain : undefined,
          path: c.path || '/',
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite,
          expirationDate: futureExp,
        })
        .catch(() => {});
    }
    await ses.cookies.flushStore();
  } catch {
    // ignore cookie flush failures
  }
}

export async function clearPlatformPartition(platform: PlatformId): Promise<void> {
  if (platform === 'zhihuishu') {
    disposeZhsHelper();
  }
  const ses = getPlatformSession(platform);
  await ses.clearStorageData();
  await ses.clearCache();
}
