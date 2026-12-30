import {
  buildSanitizedCaptureReport,
  classifyEndpointRelevance,
  formatCaptureReportPreview,
  isLikelyLoginUrl,
  normalizePlatformFeedback,
  sanitizeUrlSummary,
  shouldIgnoreCapturedRequest,
  submitPlatformCaptureToFeishu,
  type PlatformCaptureCookieMeta,
  type PlatformCaptureSessionState,
  type PlatformCaptureStorageMeta,
  type PlatformRequestFeedback,
  type RawCapturedExchange,
} from '@dueflow/core';
import {
  BaseWindow,
  BrowserWindow,
  dialog,
  session,
  WebContentsView,
  type Session,
  type WebContents,
} from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { STANDARD_CHROME_UA } from './electron-http.js';

const GUIDE_BAR_HEIGHT = 96;
const MAX_RAW_EXCHANGES = 260;
const MAX_RAW_BODY_CHARS = 180_000;

interface PendingCdpRequest {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  resourceType?: string;
  status?: number;
  contentType?: string;
}

function createIdleState(): PlatformCaptureSessionState {
  return {
    active: false,
    phase: 'idle',
    platformName: '',
    platformUrl: '',
    contact: '',
    currentUrl: '',
    visitedPages: [],
    capturedCount: 0,
    highRelevanceCount: 0,
  };
}

function getRootDomain(rawUrl: string): string {
  try {
    const parts = new URL(rawUrl).hostname.toLowerCase().split('.').filter(Boolean);
    if (parts.length <= 2) return parts.join('.');
    const lastTwo = parts.slice(-2).join('.');
    if (['edu.cn', 'com.cn', 'org.cn', 'gov.cn', 'net.cn', 'ac.cn'].includes(lastTwo)) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  } catch {
    return '';
  }
}

export class PlatformCaptureManager {
  private state: PlatformCaptureSessionState = createIdleState();
  private captureWin: BaseWindow | null = null;
  private guideView: WebContentsView | null = null;
  private targetView: WebContentsView | null = null;
  private ephemeralSession: Session | null = null;
  private cdpAttached = false;
  private pendingRequests = new Map<string, PendingCdpRequest>();
  private rawExchanges: RawCapturedExchange[] = [];
  private visitedPagesSet = new Set<string>();
  private uniqueEndpointKeys = new Set<string>();
  private uniqueHighKeys = new Set<string>();
  private targetRootDomain = '';
  private targetHost = '';
  private ssoRecoveryCount = 0;
  private finishing = false;

  constructor(
    private readonly opts: {
      rendererDir: string;
      preloadPath: string;
      getSourceLabel: () => string;
      getMainWindow: () => BrowserWindow | null;
      onStateChange: (state: PlatformCaptureSessionState) => void;
    }
  ) {}

  getState(): PlatformCaptureSessionState {
    return this.state;
  }

  private getGuideUrl(): string {
    const devUrl = process.env.DUEFLOW_DEV_URL;
    if (devUrl) {
      return `${devUrl.replace(/\/+$/, '')}/capture-guide.html`;
    }
    return pathToFileURL(join(this.opts.rendererDir, 'capture-guide.html')).toString();
  }

  private emitState(patch?: Partial<PlatformCaptureSessionState>): PlatformCaptureSessionState {
    if (patch) {
      this.state = { ...this.state, ...patch };
    }
    if (this.guideView && !this.guideView.webContents.isDestroyed()) {
      this.guideView.webContents.send('capture:stateUpdated', this.state);
    }
    this.opts.onStateChange(this.state);
    return this.state;
  }

  private recordVisitedUrl(rawUrl: string): void {
    const info = sanitizeUrlSummary(rawUrl);
    if (!info) return;
    this.visitedPagesSet.add(`${info.origin}${info.pathname}`);
    this.emitState({
      currentUrl: `${info.origin}${info.pathname}`,
      visitedPages: Array.from(this.visitedPagesSet),
      loginPageWarning:
        this.state.phase === 'capturing' ? isLikelyLoginUrl(rawUrl) : false,
    });
  }

  private async cleanupWindowAndSession(): Promise<void> {
    const wc = this.targetView?.webContents;
    if (wc && !wc.isDestroyed() && this.cdpAttached) {
      try {
        wc.debugger.detach();
      } catch {
        // ignore already detached
      }
    }
    this.cdpAttached = false;
    this.pendingRequests.clear();

    const win = this.captureWin;
    this.captureWin = null;
    this.guideView = null;
    this.targetView = null;
    if (win && !win.isDestroyed()) {
      win.close();
    }

    const ses = this.ephemeralSession;
    this.ephemeralSession = null;
    if (ses) {
      await ses.clearStorageData().catch(() => {});
      await ses.clearCache().catch(() => {});
    }
  }

  async startSession(input: PlatformRequestFeedback): Promise<PlatformCaptureSessionState> {
    const normalized = normalizePlatformFeedback(input);
    await this.cleanupWindowAndSession();

    this.rawExchanges = [];
    this.visitedPagesSet.clear();
    this.uniqueEndpointKeys.clear();
    this.uniqueHighKeys.clear();
    this.pendingRequests.clear();
    this.finishing = false;
    this.ssoRecoveryCount = 0;
    this.targetRootDomain = getRootDomain(normalized.platformUrl);
    this.targetHost = (() => {
      try {
        return new URL(normalized.platformUrl).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();

    // Non-persistent in-memory session partition: never writes credentials/cookies to disk
    const partition = `dueflow-capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ses = session.fromPartition(partition);
    ses.setUserAgent(STANDARD_CHROME_UA);
    this.ephemeralSession = ses;

    const win = new BaseWindow({
      width: 1240,
      height: 860,
      minWidth: 880,
      minHeight: 620,
      center: true,
      title: `${normalized.platformName} — DueFlow`,
      autoHideMenuBar: true,
      backgroundColor: '#FFFFFF',
    });

    const guideView = new WebContentsView({
      webPreferences: {
        preload: this.opts.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    const targetView = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    targetView.webContents.setUserAgent(STANDARD_CHROME_UA);
    win.contentView.addChildView(guideView);
    win.contentView.addChildView(targetView);

    const layoutViews = () => {
      if (win.isDestroyed()) return;
      const { width, height } = win.getContentBounds();
      const guideH = Math.min(GUIDE_BAR_HEIGHT, Math.max(88, Math.floor(height * 0.2)));
      guideView.setBounds({ x: 0, y: 0, width, height: guideH });
      targetView.setBounds({
        x: 0,
        y: guideH,
        width,
        height: Math.max(200, height - guideH),
      });
    };

    layoutViews();
    win.on('resize', layoutViews);
    win.on('maximize', layoutViews);
    win.on('unmaximize', layoutViews);

    targetView.webContents.on('will-prevent-unload', (e) => {
      e.preventDefault();
    });

    // Keep course/homework target="_blank" navigations inside the guided view during capture
    targetView.webContents.setWindowOpenHandler(({ url }) => {
      if (!/^https?:/i.test(url)) return { action: 'deny' };
      if (this.state.phase === 'capturing') {
        void targetView.webContents.loadURL(url, { userAgent: STANDARD_CHROME_UA });
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 960,
          height: 700,
          center: true,
          autoHideMenuBar: true,
          backgroundColor: '#FFFFFF',
          webPreferences: {
            partition,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    });

    targetView.webContents.on('did-create-window', (childWin) => {
      childWin.webContents.setUserAgent(STANDARD_CHROME_UA);
      childWin.webContents.on('did-navigate', (_e, url) => {
        if (this.state.phase !== 'waiting_login' || !this.targetHost) return;
        try {
          const host = new URL(url).hostname.toLowerCase();
          if (host === this.targetHost && !isLikelyLoginUrl(url)) {
            if (!targetView.webContents.isDestroyed()) {
              void targetView.webContents.loadURL(url, { userAgent: STANDARD_CHROME_UA });
            }
            if (!childWin.isDestroyed()) childWin.close();
          }
        } catch {
          // ignore invalid URL
        }
      });
    });

    targetView.webContents.on('did-navigate', (_e, url) => {
      this.recordVisitedUrl(url);
    });
    targetView.webContents.on('did-navigate-in-page', (_e, url) => {
      this.recordVisitedUrl(url);
    });
    targetView.webContents.on('did-finish-load', () => {
      if (this.state.phase !== 'waiting_login' || this.ssoRecoveryCount >= 2) return;
      if (targetView.webContents.isDestroyed()) return;
      const curUrl = targetView.webContents.getURL();
      if (!curUrl || !isLikelyLoginUrl(curUrl)) return;
      let curHost = '';
      try {
        curHost = new URL(curUrl).hostname.toLowerCase();
      } catch {
        return;
      }
      if (!this.targetHost || curHost === this.targetHost) return;

      // Auto-recover from Keycloak/CAS/IDaaS "You are already logged in." dead-end pages
      void targetView.webContents
        .executeJavaScript(
          `(() => {
            try {
              const txt = (document.body?.innerText || '').trim();
              const hasPwd = Boolean(document.querySelector('input[type="password"]'));
              const alreadyIn = /you are already logged in|already logged in|您已登录|已经登录|登录成功/i.test(txt);
              return !hasPwd && alreadyIn && txt.length < 400;
            } catch {
              return false;
            }
          })()`
        )
        .then((stuckAlreadyLoggedIn) => {
          if (
            stuckAlreadyLoggedIn &&
            this.state.phase === 'waiting_login' &&
            this.ssoRecoveryCount < 2 &&
            !targetView.webContents.isDestroyed()
          ) {
            this.ssoRecoveryCount += 1;
            void targetView.webContents.loadURL(this.state.platformUrl, {
              userAgent: STANDARD_CHROME_UA,
            });
          }
        })
        .catch(() => {});
    });

    win.on('closed', () => {
      const wasActiveWindow = this.captureWin === win;
      if (!wasActiveWindow) return;
      const stillInProgress =
        this.state.phase === 'waiting_login' || this.state.phase === 'capturing';
      this.captureWin = null;
      this.guideView = null;
      this.targetView = null;
      this.cdpAttached = false;
      const s = this.ephemeralSession;
      this.ephemeralSession = null;
      if (s) {
        void s.clearStorageData().catch(() => {});
        void s.clearCache().catch(() => {});
      }
      if (stillInProgress && !this.finishing) {
        this.emitState({
          active: false,
          phase: 'closed',
        });
      }
    });

    this.captureWin = win;
    this.guideView = guideView;
    this.targetView = targetView;

    this.emitState({
      active: true,
      phase: 'waiting_login',
      platformName: normalized.platformName,
      platformUrl: normalized.platformUrl,
      contact: normalized.contact,
      currentUrl: normalized.platformUrl,
      visitedPages: [],
      capturedCount: 0,
      highRelevanceCount: 0,
      loginPageWarning: false,
      startedAt: new Date().toISOString(),
      error: undefined,
      report: undefined,
      previewText: undefined,
    });

    guideView.webContents.once('did-finish-load', () => {
      this.emitState();
    });

    void guideView.webContents.loadURL(this.getGuideUrl());
    void targetView.webContents.loadURL(normalized.platformUrl, {
      userAgent: STANDARD_CHROME_UA,
    });
    win.show();
    win.focus();

    return this.state;
  }

  private attachCdpListener(wc: WebContents): void {
    if (this.cdpAttached || wc.isDestroyed()) return;
    wc.debugger.attach('1.3');
    this.cdpAttached = true;

    wc.debugger.on('detach', () => {
      this.cdpAttached = false;
    });

    wc.debugger.on('message', (_event, method, params: Record<string, unknown>) => {
      if (this.state.phase !== 'capturing') return;

      if (method === 'Network.requestWillBeSent') {
        const requestId = String(params.requestId ?? '');
        const req = (params.request ?? {}) as {
          url?: string;
          method?: string;
          headers?: Record<string, string>;
          postData?: string;
        };
        const url = String(req.url ?? '');
        if (!requestId || !url) return;
        const resourceType = params.type ? String(params.type) : undefined;
        const isLogin = isLikelyLoginUrl(url);
        this.pendingRequests.set(requestId, {
          method: String(req.method ?? 'GET').toUpperCase(),
          url,
          requestHeaders: req.headers ?? {},
          // Physically refuse to keep POST bodies on login/SSO endpoints
          requestBody: isLogin ? undefined : req.postData?.slice(0, 16_000),
          resourceType,
        });
        return;
      }

      if (method === 'Network.responseReceived') {
        const requestId = String(params.requestId ?? '');
        const pending = this.pendingRequests.get(requestId);
        if (!pending) return;
        const resp = (params.response ?? {}) as {
          url?: string;
          status?: number;
          mimeType?: string;
          headers?: Record<string, string>;
        };
        pending.status = typeof resp.status === 'number' ? resp.status : 0;
        const ctHeader =
          resp.headers?.['content-type'] ??
          resp.headers?.['Content-Type'] ??
          resp.mimeType ??
          '';
        pending.contentType = String(ctHeader);
        if (resp.url) pending.url = String(resp.url);
        return;
      }

      if (method === 'Network.loadingFinished') {
        const requestId = String(params.requestId ?? '');
        const pending = this.pendingRequests.get(requestId);
        this.pendingRequests.delete(requestId);
        if (!pending || this.rawExchanges.length >= MAX_RAW_EXCHANGES) return;

        const baseExchange: RawCapturedExchange = {
          method: pending.method,
          url: pending.url,
          status: pending.status ?? 0,
          contentType: pending.contentType,
          requestHeaders: pending.requestHeaders,
          requestBody: pending.requestBody,
          resourceType: pending.resourceType,
        };
        if (shouldIgnoreCapturedRequest(baseExchange)) return;

        void (async () => {
          let responseBody: string | undefined;
          if (!wc.isDestroyed() && this.cdpAttached && !isLikelyLoginUrl(pending.url)) {
            try {
              const res = (await wc.debugger.sendCommand('Network.getResponseBody', {
                requestId,
              })) as { body?: string; base64Encoded?: boolean };
              if (res && !res.base64Encoded && typeof res.body === 'string') {
                responseBody = res.body.slice(0, MAX_RAW_BODY_CHARS);
              }
            } catch {
              // Empty/redirected responses do not have bodies
            }
          }

          if (this.state.phase !== 'capturing') return;
          const exchange: RawCapturedExchange = { ...baseExchange, responseBody };
          this.rawExchanges.push(exchange);

          const urlInfo = sanitizeUrlSummary(exchange.url);
          if (urlInfo) {
            const key = `${exchange.method} ${urlInfo.origin}${urlInfo.pathname}`;
            this.uniqueEndpointKeys.add(key);
            const rel = classifyEndpointRelevance(
              {
                origin: urlInfo.origin,
                pathname: urlInfo.pathname,
                contentType: exchange.contentType ?? '',
                responseBodySample: responseBody ? responseBody.slice(0, 1200) : undefined,
              },
              this.targetRootDomain
            );
            if (rel === 'high') {
              this.uniqueHighKeys.add(key);
            }
            this.emitState({
              capturedCount: this.uniqueEndpointKeys.size,
              highRelevanceCount: this.uniqueHighKeys.size,
            });
          }
        })();
        return;
      }

      if (method === 'Network.loadingFailed') {
        const requestId = String(params.requestId ?? '');
        this.pendingRequests.delete(requestId);
      }
    });
  }

  async beginCapturing(): Promise<PlatformCaptureSessionState> {
    if (!this.targetView || this.targetView.webContents.isDestroyed()) {
      throw new Error('采集窗口未打开，请重新启动采集');
    }
    const wc = this.targetView.webContents;
    const currentUrl = wc.getURL() || this.state.currentUrl;
    const loginWarn = isLikelyLoginUrl(currentUrl);

    this.rawExchanges = [];
    this.uniqueEndpointKeys.clear();
    this.uniqueHighKeys.clear();
    this.pendingRequests.clear();

    this.attachCdpListener(wc);
    await wc.debugger.sendCommand('Network.enable', {
      maxTotalBufferSize: 16 * 1024 * 1024,
      maxResourceBufferSize: 2 * 1024 * 1024,
    });

    const curInfo = sanitizeUrlSummary(currentUrl);
    if (curInfo) {
      this.visitedPagesSet.add(`${curInfo.origin}${curInfo.pathname}`);
    }

    this.emitState({
      phase: 'capturing',
      currentUrl: curInfo ? `${curInfo.origin}${curInfo.pathname}` : currentUrl,
      visitedPages: Array.from(this.visitedPagesSet),
      capturedCount: 0,
      highRelevanceCount: 0,
      loginPageWarning: loginWarn,
      error: undefined,
    });

    // If still on a separate SSO host when starting capture, jump back to target platformUrl;
    // otherwise reload current page once so initial dashboard/course APIs are captured immediately.
    const curHost = (() => {
      try {
        return new URL(currentUrl).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    if (loginWarn && this.targetHost && curHost && curHost !== this.targetHost) {
      void wc.loadURL(this.state.platformUrl, { userAgent: STANDARD_CHROME_UA });
    } else if (!loginWarn && /^https?:/i.test(currentUrl)) {
      wc.reload();
    }

    return this.state;
  }

  navigate(action: 'back' | 'forward' | 'reload' | 'home' | 'goto', rawUrl?: string): void {
    const wc = this.targetView?.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (action === 'reload') {
      wc.reload();
    } else if (action === 'home' && this.state.platformUrl) {
      void wc.loadURL(this.state.platformUrl, { userAgent: STANDARD_CHROME_UA });
    } else if (action === 'goto' && rawUrl) {
      const trimmed = rawUrl.trim();
      if (!trimmed) return;
      const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      try {
        const parsed = new URL(withScheme);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          void wc.loadURL(parsed.toString(), { userAgent: STANDARD_CHROME_UA });
        }
      } catch {
        // ignore invalid URL
      }
    }
  }

  private async collectSafeStorageMeta(wc: WebContents): Promise<PlatformCaptureStorageMeta[]> {
    if (wc.isDestroyed()) return [];
    try {
      // Computes key + value SHAPE strictly inside the page; raw token values never cross IPC
      const raw = (await wc.executeJavaScript(`(() => {
        try {
          const origin = window.location.origin || '';
          const jwtRe = /^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{6,}$/;
          const classify = (val) => {
            const t = String(val || '').trim();
            if (!t) return 'empty';
            if (jwtRe.test(t)) return 'jwt';
            if (t === 'true' || t === 'false') return 'boolean';
            if (/^-?\\d+(?:\\.\\d+)?$/.test(t)) return 'number(len=' + t.length + ')';
            if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
              try {
                const p = JSON.parse(t);
                if (Array.isArray(p)) return 'json-array(len=' + p.length + ')';
                if (p && typeof p === 'object') {
                  return 'json(keys: ' + Object.keys(p).slice(0, 8).join(', ') + ')';
                }
              } catch {}
            }
            return 'string(len=' + t.length + ')';
          };
          const out = [];
          const scan = (st, area) => {
            if (!st) return;
            for (let i = 0; i < Math.min(st.length, 30); i++) {
              const key = st.key(i);
              if (!key) continue;
              out.push({ origin, area, key: String(key).slice(0, 80), valueShape: classify(st.getItem(key)) });
            }
          };
          scan(window.localStorage, 'localStorage');
          scan(window.sessionStorage, 'sessionStorage');
          return out;
        } catch {
          return [];
        }
      })()`)) as PlatformCaptureStorageMeta[];
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  async finishCapturing(): Promise<PlatformCaptureSessionState> {
    if (this.finishing) return this.state;
    this.finishing = true;
    try {
      // Collect cookie NAMES only (zero values!) and storage key SHAPES only (zero values!)
      let cookieMeta: PlatformCaptureCookieMeta[] = [];
      if (this.ephemeralSession) {
        const allCookies = await this.ephemeralSession.cookies.get({}).catch(() => []);
        cookieMeta = allCookies.map((c) => ({
          domain: c.domain || '',
          name: c.name,
          httpOnly: Boolean(c.httpOnly),
          secure: Boolean(c.secure),
          sameSite: c.sameSite,
        }));
      }

      const storageMeta =
        this.targetView && !this.targetView.webContents.isDestroyed()
          ? await this.collectSafeStorageMeta(this.targetView.webContents)
          : [];

      const report = buildSanitizedCaptureReport({
        feedback: {
          platformName: this.state.platformName,
          platformUrl: this.state.platformUrl,
          contact: this.state.contact,
        },
        sourceLabel: this.opts.getSourceLabel(),
        visitedPages: Array.from(this.visitedPagesSet),
        cookieMeta,
        storageMeta,
        exchanges: this.rawExchanges,
      });

      const previewText = formatCaptureReportPreview(report);

      await this.cleanupWindowAndSession();

      const next = this.emitState({
        active: false,
        phase: 'review',
        capturedCount: report.stats.retainedEndpoints,
        highRelevanceCount: report.stats.highRelevanceEndpoints,
        report,
        previewText,
        error: undefined,
      });

      const mainWin = this.opts.getMainWindow();
      if (mainWin && !mainWin.isDestroyed()) {
        if (mainWin.isMinimized()) mainWin.restore();
        mainWin.show();
        mainWin.focus();
      }
      return next;
    } finally {
      this.finishing = false;
    }
  }

  async cancelSession(): Promise<PlatformCaptureSessionState> {
    await this.cleanupWindowAndSession();
    this.rawExchanges = [];
    this.visitedPagesSet.clear();
    this.uniqueEndpointKeys.clear();
    this.uniqueHighKeys.clear();
    this.state = createIdleState();
    return this.emitState();
  }

  async submitCurrentReport(): Promise<{ ok: true; partsSent: number; message: string }> {
    if (!this.state.report) {
      throw new Error('没有可发送的采集报告，请先完成采集');
    }
    return submitPlatformCaptureToFeishu(this.state.report);
  }

  async exportCurrentReportJson(): Promise<{ saved: boolean; filePath?: string }> {
    if (!this.state.report || !this.state.previewText) {
      throw new Error('没有可导出的采集报告');
    }
    const hostSlug = (() => {
      try {
        return new URL(this.state.report.platformUrl).hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
      } catch {
        return 'platform';
      }
    })();
    const mainWin = this.opts.getMainWindow();
    const saveOpts = {
      title: '导出脱敏采集报告',
      defaultPath: `DueFlow-capture-${hostSlug}.json`,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    };
    const res =
      mainWin && !mainWin.isDestroyed()
        ? await dialog.showSaveDialog(mainWin, saveOpts)
        : await dialog.showSaveDialog(saveOpts);
    if (res.canceled || !res.filePath) {
      return { saved: false };
    }
    writeFileSync(res.filePath, this.state.previewText, 'utf-8');
    return { saved: true, filePath: res.filePath };
  }

  async dispose(): Promise<void> {
    await this.cleanupWindowAndSession();
  }
}
