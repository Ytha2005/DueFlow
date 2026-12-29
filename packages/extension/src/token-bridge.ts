/**
 * Strictly read-only local token bridge for SPA platforms (Ketangpai & Unipus 5.0)
 * that store their session JWT in `localStorage` rather than cookies.
 * Syncs only to local `chrome.storage.local` on the user's own browser; never leaves the device.
 */
(() => {
  const host = window.location.hostname.toLowerCase();

  const tryParse = (raw: string): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const syncOnce = () => {
    try {
      if (host.endsWith('ketangpai.com')) {
        const token = window.localStorage.getItem('token') || '';
        if (token.length > 10) {
          void chrome.runtime.sendMessage({
            type: 'token:cache',
            payload: { entries: { token } },
          });
        }
        return;
      }

      if (host.endsWith('unipus.cn')) {
        let jwt = '';
        let openid = '';
        const scan = (st: Storage | null) => {
          if (!st) return;
          for (let i = 0; i < st.length; i += 1) {
            const k = st.key(i) || '';
            const v = st.getItem(k) || '';
            if (!v) continue;
            if (/^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}$/.test(v)) {
              jwt = jwt || v;
            }
            const obj = tryParse(v) as {
              jwt?: unknown;
              token?: unknown;
              openid?: unknown;
              openId?: unknown;
              tokenInfo?: { jwt?: unknown };
              userInfo?: { openid?: unknown; openId?: unknown };
              state?: { tokenInfo?: { jwt?: unknown }; userInfo?: { openid?: unknown } };
            } | null;
            if (obj) {
              const t =
                obj.tokenInfo?.jwt ?? obj.jwt ?? obj.token ?? obj.state?.tokenInfo?.jwt;
              if (typeof t === 'string' && t.length > 20) jwt = jwt || t;
              const oid =
                obj.userInfo?.openid ??
                obj.userInfo?.openId ??
                obj.openid ??
                obj.openId ??
                obj.state?.userInfo?.openid;
              if (typeof oid === 'string' && oid.length > 4) openid = openid || oid;
            }
          }
        };
        scan(window.localStorage);
        scan(window.sessionStorage);

        const entries: Record<string, string> = {};
        if (jwt) entries.dueflow_unipus_jwt = jwt;
        if (openid) entries.dueflow_unipus_openid = openid;
        if (Object.keys(entries).length > 0) {
          void chrome.runtime.sendMessage({
            type: 'token:cache',
            payload: { entries },
          });
        }
      }
    } catch {
      // ignore cross-frame or storage errors
    }
  };

  syncOnce();
  setTimeout(syncOnce, 1200);
  setTimeout(syncOnce, 3500);
})();
