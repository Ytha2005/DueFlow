import {
  getAdapter,
  getCampusSchoolConfig,
  PLATFORM_ENDPOINTS,
  PLATFORM_META,
  PLATFORM_ORDER,
  type CampusSchoolId,
  type LoginMode,
  type PlatformId,
  type YuketangVariant,
} from '@dueflow/core';
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  appendNetMonitorLog,
  createElectronHttpClient,
  getPlatformPartition,
  getPlatformSession,
  persistPlatformSessionCookies,
  STANDARD_CHROME_UA,
} from './electron-http.js';

const openLoginWindows = new Map<PlatformId, BrowserWindow>();
const openPlatformWindows = new Map<PlatformId, BrowserWindow>();
let appIsQuitting = false;
app.on('before-quit', () => {
  appIsQuitting = true;
});

export function resolvePlatformFromUrl(
  rawUrl: string,
  campusSchool?: CampusSchoolId
): PlatformId | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const school = getCampusSchoolConfig(campusSchool);
    for (const d of school.domains) {
      const ld = d.toLowerCase();
      if (host === ld || host.endsWith(`.${ld}`)) {
        return 'campus';
      }
    }
    for (const pid of PLATFORM_ORDER) {
      for (const domain of PLATFORM_META[pid].domains) {
        const d = domain.toLowerCase();
        if (host === d || host.endsWith(`.${d}`)) {
          return pid;
        }
      }
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

/**
 * Opens an official platform page inside an authenticated Electron BrowserWindow bound to
 * that platform's isolated `persist:platform-<id>` session partition.
 * Reuses the user's existing cookies so they never have to log in again in an external browser
 * (and never trigger single-session kick-outs).
 */
export function openPlatformPageWindow(
  platform: PlatformId,
  targetUrl: string,
  onClosed?: () => void
): void {
  const existing = openPlatformWindows.get(platform);
  if (existing && !existing.isDestroyed()) {
    void existing.loadURL(targetUrl, { userAgent: STANDARD_CHROME_UA });
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }

  const partition = getPlatformPartition(platform);
  getPlatformSession(platform);

  const attachPageEnhancements = (win: BrowserWindow) => {
    win.webContents.setUserAgent(STANDARD_CHROME_UA);

    // Electron silently blocks window close when a webpage (e.g. Chaoxing homework editor)
    // registers `beforeunload`. Surface a standard native Leave/Cancel confirmation (and allow
    // immediate close when the user quits the app).
    win.webContents.on('will-prevent-unload', (event) => {
      if (appIsQuitting || win.isDestroyed()) {
        event.preventDefault();
        return;
      }
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['关闭', '取消'],
        defaultId: 0,
        cancelId: 1,
        title: '离开此页面？',
        message: '确定要离开当前页面吗？',
        detail: '未保存或未提交的作答内容可能会丢失。',
      });
      if (choice === 0) {
        event.preventDefault();
      }
    });

    // Keep target="_blank" links / assignment detail popups inside the same authenticated partition
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (!/^https?:/i.test(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1180,
          height: 800,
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

    win.webContents.on('did-create-window', (childWin) => {
      attachPageEnhancements(childWin);
    });

    // Subtle native right-click menu: Back / Forward / Reload / Open in System Browser
    win.webContents.on('context-menu', () => {
      if (win.isDestroyed()) return;
      const curUrl = win.webContents.getURL();
      const menu = Menu.buildFromTemplate([
        {
          label: '返回',
          enabled: win.webContents.navigationHistory.canGoBack(),
          click: () => win.webContents.navigationHistory.goBack(),
        },
        {
          label: '前进',
          enabled: win.webContents.navigationHistory.canGoForward(),
          click: () => win.webContents.navigationHistory.goForward(),
        },
        {
          label: '刷新',
          click: () => win.webContents.reload(),
        },
        { type: 'separator' },
        {
          label: '在系统浏览器中打开',
          enabled: /^https?:/i.test(curUrl),
          click: () => {
            if (/^https?:/i.test(curUrl)) void shell.openExternal(curUrl);
          },
        },
      ]);
      menu.popup({ window: win });
    });
  };

  const win = new BrowserWindow({
    width: 1220,
    height: 820,
    center: true,
    title: `${PLATFORM_META[platform].name} — DueFlow`,
    autoHideMenuBar: true,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachPageEnhancements(win);
  openPlatformWindows.set(platform, win);

  win.on('closed', () => {
    openPlatformWindows.delete(platform);
    void persistPlatformSessionCookies(platform).finally(() => {
      onClosed?.();
    });
  });

  void win.loadURL(targetUrl, { userAgent: STANDARD_CHROME_UA });
}

/**
 * Pure UX navigation helper injected into the official login window:
 * - Never reads passwords, never autofills, never touches captchas.
 * - In 'qr' mode: activates the platform's official QR login tab (if not already active)
 *   and smoothly scrolls the QR code into the center of the window.
 * - In 'password' mode: activates the account/password tab (if hidden), centers the form,
 *   and focuses the first input so the user can type immediately.
 */
function buildLoginAssistScript(platform: PlatformId, mode: LoginMode): string {
  return `(() => {
    try {
      if (window.__dueflowLoginAssisted) return;
      const platform = ${JSON.stringify(platform)};
      const mode = ${JSON.stringify(mode)};
      const host = (window.location.hostname || '').toLowerCase();

      // Only assist on login pages; never touch post-login portals
      if (platform === 'zhihuishu' && !host.includes('login.') && !host.includes('passport.')) {
        return;
      }

      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 12 && rect.height > 12;
      };

      const collectDocs = () => {
        const docs = [document];
        document.querySelectorAll('iframe').forEach((frame) => {
          try {
            if (frame.contentDocument) docs.push(frame.contentDocument);
          } catch {}
        });
        return docs;
      };

      const centerElement = (el) => {
        if (!el) return;
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        const rect = el.getBoundingClientRect();
        const targetX = Math.max(0, window.scrollX + rect.left - (window.innerWidth - rect.width) / 2);
        const targetY = Math.max(0, window.scrollY + rect.top - (window.innerHeight - rect.height) / 2);
        window.scrollTo({ left: targetX, top: targetY, behavior: 'instant' });
      };

      // ===== QR SCAN MODE =====
      if (mode === 'qr') {
        if (platform === 'chaoxing') {
          const qr = document.querySelector('#quickCode, img[src*="createqr"]');
          if (qr && isVisible(qr)) {
            centerElement(qr.closest('div') || qr);
            window.__dueflowLoginAssisted = true;
          }
          return;
        }

        if (platform === 'yuketang') {
          const qr = document.querySelector('#qrcode-box, img.logma, .qr-box, canvas');
          if (qr && isVisible(qr)) {
            centerElement(qr);
            window.__dueflowLoginAssisted = true;
          }
          return;
        }

        if (platform === 'zhihuishu') {
          const tab = document.querySelector('#tab-3');
          if (tab && !tab.classList.contains('is-active')) {
            tab.click();
            return; // wait next scheduled pass to center loaded QR image
          }
          const qr =
            document.querySelector('img[src^="data:image/png;base64"]') ||
            document.querySelector('#pane-3 img, #pane-3 canvas, .qrcode, .login-tabs');
          if (qr && isVisible(qr)) {
            centerElement(qr.closest('.login-tabs')?.parentElement || qr);
            window.__dueflowLoginAssisted = true;
          }
          return;
        }

        if (platform === 'ketangpai') {
          const wxTab = Array.from(document.querySelectorAll('li.item, li, span, div')).find(
            (el) => isVisible(el) && el.children.length <= 1 && (el.textContent || '').trim() === '微信登录'
          );
          if (wxTab && !wxTab.classList.contains('active') && !window.__dueflowKtpWxClicked) {
            window.__dueflowKtpWxClicked = true;
            wxTab.click();
            return;
          }
          const qr = document.querySelector('.qr-box, .qr-code, iframe[src*="weixin"], img[src*="qr"], canvas');
          if (qr && isVisible(qr)) {
            centerElement(qr);
            window.__dueflowLoginAssisted = true;
          }
          return;
        }

        if (platform === 'icourse163') {
          const scanTrigger = document.querySelector('.scan-code, .scan-code_img');
          if (scanTrigger && isVisible(scanTrigger) && !window.__dueflowMoocQrClicked) {
            window.__dueflowMoocQrClicked = true;
            scanTrigger.click();
            return;
          }
          const qr = document.querySelector('img[src*="qrcode"], img[src*="qr"], canvas, .scan-login, .ux-login-set-container');
          if (qr && isVisible(qr)) {
            centerElement(qr);
            window.__dueflowLoginAssisted = true;
          }
          return;
        }
        return;
      }

      // ===== WEB ACCOUNT / PASSWORD MODE =====
      const findInputs = () => {
        for (const doc of collectDocs()) {
          const pwds = Array.from(doc.querySelectorAll('input[type="password"]')).filter(isVisible);
          const pwd = pwds[0];
          const textCandidates = Array.from(
            doc.querySelectorAll('input[type="text"], input[type="tel"], input[type="email"], input:not([type])')
          ).filter((el) => {
            if (!isVisible(el) || el.disabled || el.readOnly) return false;
            const hint = ((el.placeholder || '') + ' ' + (el.name || '') + ' ' + (el.id || '')).toLowerCase();
            if (/search|搜索|验证码|code|captcha/.test(hint)) return false;
            return true;
          });
          if (pwd) {
            const form = pwd.closest('form') || pwd.parentElement?.parentElement?.parentElement || doc.body;
            const account =
              textCandidates.find((el) => form.contains(el)) ||
              textCandidates[0] ||
              null;
            return { doc, form, account, pwd };
          }
        }
        return null;
      };

      let pair = findInputs();
      if (!pair && platform !== 'yuketang') {
        const tabLabels = ['账号登录', '密码登录', '账号密码登录', '手机号登录', '邮箱登录', '登录'];
        for (const doc of collectDocs()) {
          const clickables = Array.from(doc.querySelectorAll('a, button, span, div, li')).filter(isVisible);
          const target = clickables.find((el) => {
            if (el.children.length > 2) return false;
            const txt = (el.textContent || '').trim();
            return tabLabels.some((lbl) => txt === lbl);
          });
          if (target) {
            target.click();
            break;
          }
        }
        pair = findInputs();
      }

      if (pair) {
        centerElement(pair.form || pair.account || pair.pwd);
        const targetInput = pair.account || pair.pwd;
        if (targetInput && document.activeElement !== targetInput) {
          targetInput.focus({ preventScroll: true });
        }
        window.__dueflowLoginAssisted = true;
        return;
      }

      if (platform === 'yuketang') {
        const qr = document.querySelector('#qrcode-box, img.logma, canvas');
        if (qr && isVisible(qr)) {
          centerElement(qr);
          window.__dueflowLoginAssisted = true;
        }
      }
    } catch {}
  })();`;
}

/**
 * Opens an isolated official platform login window bound to
 * `session.fromPartition('persist:platform-<id>')`.
 * Supports both 'qr' (official scan-to-login) and 'password' (official web inputs) modes.
 */
export async function openOfficialLoginWindow(
  platform: PlatformId,
  syncOpts: { yuketangVariant: YuketangVariant; campusSchool?: CampusSchoolId },
  parent: BrowserWindow | null,
  mode: LoginMode = 'qr'
): Promise<{ loggedIn: boolean; accountName?: string }> {
  const existing = openLoginWindows.get(platform);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return { loggedIn: false };
  }

  const adapter = getAdapter(platform);
  const loginUrl = adapter.getLoginUrl(syncOpts);
  const partition = getPlatformPartition(platform);
  const ses = getPlatformSession(platform);
  const client = createElectronHttpClient(platform);

  // If the isolated partition already holds a valid live session, skip flashing a login window
  // open-and-closed ("闪退") and go straight to syncing. Users who want to switch accounts
  // click Logout first to clear cookies.
  try {
    const preCheck = await adapter.checkLogin(client, syncOpts);
    if (preCheck.loggedIn) {
      await persistPlatformSessionCookies(platform).catch(() => {});
      return { loggedIn: true, accountName: preCheck.accountName };
    }
  } catch {
    // fall through to opening the official login window
  }

  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: platform === 'zhihuishu' ? 1180 : 960,
      height: 720,
      center: true,
      title: `${mode === 'qr' ? '扫码登录' : '登录'} ${PLATFORM_META[platform].name}`,
      parent: parent ?? undefined,
      autoHideMenuBar: true,
      backgroundColor: '#FFFFFF',
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.webContents.setUserAgent(STANDARD_CHROME_UA);
    win.webContents.on('will-prevent-unload', (event) => {
      event.preventDefault();
    });

    // Ensure OAuth / WeChat / university SSO popups stay inside the exact same isolated partition
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (!/^https?:/i.test(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: win,
          width: 920,
          height: 680,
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

    openLoginWindows.set(platform, win);

    let settled = false;
    let probing = false;
    let pollTimer: NodeJS.Timeout | null = null;
    const assistTimers: NodeJS.Timeout[] = [];

    const clearTimers = () => {
      if (pollTimer) clearInterval(pollTimer);
      for (const t of assistTimers) clearTimeout(t);
      assistTimers.length = 0;
    };

    const finish = async (result: { loggedIn: boolean; accountName?: string }) => {
      if (settled) return;
      settled = true;
      clearTimers();
      openLoginWindows.delete(platform);
      try {
        // Persist short-lived session cookies so user doesn't have to re-login on app restart
        if (result.loggedIn) {
          await persistPlatformSessionCookies(platform);
        } else {
          await ses.cookies.flushStore();
        }
      } catch {
        // ignore
      }
      if (!win.isDestroyed()) win.close();
      resolve(result);
    };

    const scheduleAssist = () => {
      const script = buildLoginAssistScript(platform, mode);
      for (const delay of [300, 900, 1700, 2700]) {
        const t = setTimeout(() => {
          if (!settled && !win.isDestroyed()) {
            void win.webContents.executeJavaScript(script).catch(() => {});
          }
        }, delay);
        assistTimers.push(t);
      }
    };

    const syncKetangpaiTokenIfPresent = async () => {
      if (platform !== 'ketangpai' || win.isDestroyed()) return;
      try {
        const token = await win.webContents.executeJavaScript(
          `(() => {
            try {
              const ls = window.localStorage.getItem('token');
              if (ls && ls.length > 10) return ls;
              const m = document.cookie.match(/(?:^|;\\s*)token=([^;]+)/);
              return m ? decodeURIComponent(m[1]) : '';
            } catch { return ''; }
          })()`
        );
        if (typeof token === 'string' && token.length > 10) {
          await ses.cookies.set({
            url: 'https://www.ketangpai.com',
            name: 'token',
            value: token,
            domain: '.ketangpai.com',
            path: '/',
            httpOnly: false,
            secure: true,
            expirationDate: Math.floor(Date.now() / 1000) + 30 * 86400,
          });
        }
      } catch {
        // ignore cross-origin transitions
      }
    };

    const syncUnipusTokenIfPresent = async () => {
      if (platform !== 'unipus' || win.isDestroyed()) return;
      try {
        const extracted = (await win.webContents.executeJavaScript(
          `(() => {
            try {
              const findJwtAndOpenid = () => {
                let jwt = '';
                let openid = '';
                const tryParse = (raw) => {
                  try { return JSON.parse(raw); } catch { return null; }
                };
                const scanStorage = (st) => {
                  if (!st) return;
                  for (let i = 0; i < st.length; i++) {
                    const k = st.key(i) || '';
                    const v = st.getItem(k) || '';
                    if (!v) continue;
                    if (/^[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{10,}$/.test(v)) {
                      jwt = jwt || v;
                    }
                    const obj = tryParse(v);
                    if (obj && typeof obj === 'object') {
                      const t = obj?.tokenInfo?.jwt || obj?.jwt || obj?.token || obj?.state?.tokenInfo?.jwt;
                      if (typeof t === 'string' && t.length > 20) jwt = jwt || t;
                      const oid = obj?.userInfo?.openid || obj?.userInfo?.openId || obj?.openid || obj?.openId || obj?.state?.userInfo?.openid;
                      if (typeof oid === 'string' && oid.length > 4) openid = openid || oid;
                    }
                  }
                };
                scanStorage(window.localStorage);
                scanStorage(window.sessionStorage);
                return { jwt, openid };
              };
              return findJwtAndOpenid();
            } catch { return { jwt: '', openid: '' }; }
          })()`
        )) as { jwt?: string; openid?: string } | null;

        const exp = Math.floor(Date.now() / 1000) + 14 * 86400;
        if (extracted?.jwt && extracted.jwt.length > 20) {
          await ses.cookies.set({
            url: 'https://ucloud.unipus.cn',
            name: PLATFORM_ENDPOINTS.unipus.jwtCookieName,
            value: extracted.jwt,
            domain: '.unipus.cn',
            path: '/',
            httpOnly: false,
            secure: true,
            expirationDate: exp,
          });
        }
        if (extracted?.openid && extracted.openid.length > 4) {
          await ses.cookies.set({
            url: 'https://ucloud.unipus.cn',
            name: PLATFORM_ENDPOINTS.unipus.openidCookieName,
            value: extracted.openid,
            domain: '.unipus.cn',
            path: '/',
            httpOnly: false,
            secure: true,
            expirationDate: exp,
          });
        }
      } catch {
        // ignore cross-origin transitions
      }
    };

    const traceLogin = (event: string, extra?: Record<string, unknown>) => {
      if (process.env.DUEFLOW_DEBUG_NET !== '1') return;
      try {
        const rawUrl = !win.isDestroyed() ? win.webContents.getURL() : '';
        const safeUrl = (() => {
          try {
            const u = new URL(rawUrl);
            return `${u.origin}${u.pathname}`;
          } catch {
            return '';
          }
        })();
        appendNetMonitorLog(`login:${event}`, {
          platform,
          url: safeUrl,
          ...(extra ?? {}),
        });
        const line = JSON.stringify({
          at: new Date().toISOString(),
          platform,
          event,
          url: safeUrl,
          ...(extra ?? {}),
        });
        appendFileSync(join(app.getPath('userData'), 'login-trace.log'), `${line}\n`, 'utf8');
      } catch {
        // ignore logging failures
      }
    };

    win.webContents.on('did-redirect-navigation', (_e, url) => {
      traceLogin('redirect', { to: url.split('?')[0] });
    });
    win.webContents.on('console-message', (ev) => {
      if (ev.level === 'error') {
        traceLogin('console_error', { msg: ev.message.slice(0, 180) });
      }
    });
    traceLogin('window_open', { mode });

    const probeLogin = async () => {
      if (settled || probing || win.isDestroyed()) return;
      probing = true;
      try {
        await syncKetangpaiTokenIfPresent();
        await syncUnipusTokenIfPresent();
        const check = await adapter.checkLogin(client, syncOpts);
        if (check.loggedIn) {
          traceLogin('logged_in', { via: 'adapter', accountName: check.accountName });
          await finish({ loggedIn: true, accountName: check.accountName });
          return;
        }
        if (platform === 'zhihuishu' && !win.isDestroyed()) {
          const curUrl = win.webContents.getURL();
          if (/^https:\/\/(?:onlineweb|onlinestuh5|onlineh5|www)\.zhihuishu\.com/i.test(curUrl)) {
            const inPage = (await win.webContents
              .executeJavaScript(
                `fetch("https://onlineservice-api.zhihuishu.com/gateway/f/v1/login/getLoginUserInfo?time=" + Date.now(), { credentials: "include" }).then(r => r.json()).catch(() => null)`
              )
              .catch(() => null)) as { code?: number; result?: { realName?: string; username?: string } } | null;
            const cookies = await ses.cookies.get({});
            traceLogin('zhs_portal_probe', {
              inPageCode: inPage?.code ?? null,
              hasResult: Boolean(inPage?.result),
              cookieNames: cookies.map((c) => `${c.domain}:${c.name}${c.session ? '(S)' : ''}`).slice(0, 25),
            });
            if (inPage && (inPage.code === 200 || inPage.code === 0) && inPage.result) {
              await finish({
                loggedIn: true,
                accountName: inPage.result.realName || inPage.result.username || '智慧树账号',
              });
            }
          }
        }
      } finally {
        probing = false;
      }
    };

    win.webContents.on('did-finish-load', () => {
      traceLogin('did-finish-load');
      scheduleAssist();
      void probeLogin();
    });
    win.webContents.on('did-navigate', () => {
      traceLogin('did-navigate');
      void probeLogin();
    });
    win.webContents.on('did-navigate-in-page', () => {
      scheduleAssist();
      void probeLogin();
    });

    pollTimer = setInterval(() => {
      void probeLogin();
    }, 1800);

    win.on('closed', async () => {
      if (settled) return;
      settled = true;
      clearTimers();
      openLoginWindows.delete(platform);
      try {
        await ses.cookies.flushStore();
      } catch {
        // ignore
      }
      const finalCheck = await adapter.checkLogin(client, syncOpts);
      resolve({ loggedIn: finalCheck.loggedIn, accountName: finalCheck.accountName });
    });

    void win.loadURL(loginUrl, { userAgent: STANDARD_CHROME_UA });
  });
}
