(() => {
  'use strict';

  // 1. Sticky Nav Scroll State & Global Light/Dark Theme
  const rootEl = document.documentElement;
  const navEl = document.getElementById('nav');
  const themeBtn = document.getElementById('siteThemeBtn');

  const onScroll = () => navEl?.classList.toggle('is-scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  let siteTheme = 'light';
  try {
    const saved = localStorage.getItem('df-site-theme');
    if (saved === 'dark' || saved === 'light') {
      siteTheme = saved;
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      siteTheme = 'dark';
    }
  } catch {}

  function applyTheme(next) {
    siteTheme = next === 'dark' ? 'dark' : 'light';
    rootEl.dataset.theme = siteTheme;
    if (themeBtn) {
      const label = siteTheme === 'dark' ? '切换浅色模式' : '切换深色模式';
      themeBtn.setAttribute('aria-label', label);
      themeBtn.setAttribute('title', label);
    }
    try { localStorage.setItem('df-site-theme', siteTheme); } catch {}
  }
  themeBtn?.addEventListener('click', () => applyTheme(siteTheme === 'dark' ? 'light' : 'dark'));
  applyTheme(siteTheme);

  // 2. Live Interactive DueFlow Preview Window
  const PLATFORMS = [
    { id: 'ketangpai', short: '课堂派', name: '课堂派', color: '#0891B2', account: '已登录 · 2 门课' },
    { id: 'chaoxing', short: '学习通', name: '超星学习通', color: '#2563EB', account: '已登录 · 6 门课' },
    { id: 'yuketang', short: '雨课堂', name: '雨课堂（长江）', color: '#7C3AED', account: '已登录 · 2 门课' },
    { id: 'campus', short: '教务', name: '高校教务（西安交通大学）', color: '#4F46E5', account: '已登录 · 思源学堂' },
    { id: 'zhihuishu', short: '智慧树', name: '智慧树', color: '#EA580C', account: '已登录 · 2 门课' },
    { id: 'unipus', short: 'U校园', name: 'U校园', color: '#DB2777', account: '已登录 · 大学英语' },
    { id: 'icourse163', short: 'MOOC', name: '中国大学 MOOC', color: '#059669', account: '已登录 · 3 门课' }
  ];
  const PLAT_MAP = Object.fromEntries(PLATFORMS.map(p => [p.id, p]));

  function buildInitialTasks() {
    const now = Date.now();
    const h = n => now + n * 3600 * 1000;
    const dAt = (days, hh, mm) => {
      const d = new Date(now);
      d.setDate(d.getDate() + days);
      d.setHours(hh, mm, 0, 0);
      return d.getTime();
    };
    return [
      { id: 't1', platform: 'yuketang', course: '概率论与数理统计', title: '第 5 章预习作业（可补交）', dueMs: h(-4.2), done: false, remoteDone: false },
      { id: 't2', platform: 'ketangpai', course: '计算机组成原理', title: '第 3 次实验：单周期 RISC-V CPU 仿真报告', dueMs: h(3.2), done: false, remoteDone: false },
      { id: 't3', platform: 'chaoxing', course: '数据结构与算法', title: '第 7 次作业：Dijkstra 与 Kruskal 手算推导', dueMs: h(5.4), done: false, remoteDone: false },
      { id: 't4', platform: 'campus', course: '线性代数', title: '第六章作业：特征值与二次型化简', dueMs: dAt(1, 22, 0), done: false, remoteDone: false },
      { id: 't5', platform: 'zhihuishu', course: '大学英语（四）', title: 'Unit 6 英文短文写作', dueMs: dAt(2, 22, 0), done: false, remoteDone: false },
      { id: 't6', platform: 'unipus', course: '新一代大学英语', title: 'Unit 4 Active Reading 必修测验', dueMs: dAt(3, 23, 59), done: false, remoteDone: false },
      { id: 't7', platform: 'icourse163', course: '操作系统原理', title: '第 4 单元作业：页面置换算法分析', dueMs: dAt(4, 23, 30), done: false, remoteDone: false },
      { id: 't8', platform: 'chaoxing', course: '数据结构与算法', title: '第 6 次作业：二叉树遍历与哈夫曼编码', dueMs: dAt(-1, 22, 0), done: true, remoteDone: true }
    ];
  }

  let tasks = buildInitialTasks();
  let activePlat = 'all';
  let showDone = false;
  let query = '';
  let activeTab = 'tasks';
  let toastTimer = null;

  const platFiltersEl = document.getElementById('platFilters');
  const taskListEl = document.getElementById('taskList');
  const acctListEl = document.getElementById('acctList');
  const paneTasks = document.getElementById('paneTasks');
  const paneAccounts = document.getElementById('paneAccounts');
  const toggleDoneBtn = document.getElementById('toggleDoneBtn');
  const searchInput = document.getElementById('demoSearch');
  const resetBtn = document.getElementById('demoResetBtn');
  const syncBtn = document.getElementById('demoSyncBtn');
  const syncMeta = document.getElementById('demoSyncMeta');
  const toastEl = document.getElementById('winToast');
  const segBtns = [...document.querySelectorAll('.win-seg-btn')];

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), 2200);
  }

  function formatDue(ms) {
    const d = new Date(ms);
    const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${d.getMonth() + 1}月${d.getDate()}日 ${w} ${hh}:${mm}`;
  }

  function formatCountdown(ms) {
    const diff = ms - Date.now();
    const absMin = Math.max(1, Math.round(Math.abs(diff) / 60000));
    const days = Math.floor(absMin / 1440);
    const hrs = Math.floor((absMin % 1440) / 60);
    const mins = absMin % 60;
    const text = days > 0 ? `${days}天${hrs ? ` ${hrs}小时` : ''}` : (hrs > 0 ? `${hrs}小时 ${mins}分` : `${mins}分钟`);
    if (diff < 0) return { label: `已逾期 ${text}`, cls: 'is-urgent' };
    if (diff <= 6 * 3600 * 1000) return { label: `剩 ${text}`, cls: 'is-urgent' };
    if (diff <= 24 * 3600 * 1000) return { label: `剩 ${text}`, cls: 'is-soon' };
    return { label: `剩 ${text}`, cls: '' };
  }

  function getBucket(ms) {
    const now = new Date();
    const diff = ms - now.getTime();
    if (diff < 0) return 'overdue';
    const endToday = new Date(now);
    endToday.setHours(23, 59, 59, 999);
    if (ms <= endToday.getTime()) return 'today';
    return 'week';
  }

  function hasModifiedState() {
    return tasks.some(t => !t.remoteDone && t.done);
  }

  function renderFilters() {
    if (!platFiltersEl) return;
    const pool = showDone ? tasks : tasks.filter(t => !t.done && !t.remoteDone);
    const items = [
      `<button type="button" class="pf-btn${activePlat === 'all' ? ' is-active' : ''}" data-plat="all">全部 <span class="pf-num">${pool.length}</span></button>`
    ];
    for (const p of PLATFORMS) {
      const cnt = pool.filter(t => t.platform === p.id).length;
      if (cnt === 0 && activePlat !== p.id) continue;
      items.push(
        `<button type="button" class="pf-btn${activePlat === p.id ? ' is-active' : ''}" data-plat="${p.id}">` +
          `<span class="pf-dot" style="background:${p.color}"></span>` +
          `<span>${p.short}</span>` +
          (cnt ? `<span class="pf-num">${cnt}</span>` : '') +
        `</button>`
      );
    }
    platFiltersEl.innerHTML = items.join('');
    platFiltersEl.querySelectorAll('.pf-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.plat;
        activePlat = (next === activePlat && next !== 'all') ? 'all' : next;
        renderTasks();
      });
    });
  }

  function rowHtml(t) {
    const plat = PLAT_MAP[t.platform];
    const done = t.done || t.remoteDone;
    const cd = done
      ? { label: t.remoteDone ? '官网已提交' : '已标记完成', cls: 'is-done' }
      : formatCountdown(t.dueMs);
    return (
      `<div class="task-row${done ? ' is-done' : ''}" data-id="${t.id}">` +
        `<button type="button" class="task-check${done ? ' is-checked' : ''}" data-check="${t.id}" ${t.remoteDone ? 'disabled' : ''} aria-label="${done ? '取消完成' : '标记完成'}">` +
          `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
        `</button>` +
        `<span class="task-dot" style="background:${plat.color}" title="${plat.name}"></span>` +
        `<button type="button" class="task-main" data-open="${t.id}">` +
          `<span class="task-title"><span class="task-title-text">${t.title}</span><svg class="task-open-ico" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 11L11 5M11 5H6.5M11 5V9.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>` +
          `<span class="task-course">${t.course}</span>` +
        `</button>` +
        `<div class="task-time">` +
          `<span class="task-cd ${cd.cls}">${cd.label}</span>` +
          `<span class="task-due">${formatDue(t.dueMs)}</span>` +
        `</div>` +
      `</div>`
    );
  }

  function renderTasks() {
    renderFilters();
    if (resetBtn) resetBtn.hidden = !hasModifiedState();
    if (!taskListEl) return;

    const q = query.trim().toLowerCase();
    const matches = t => {
      if (activePlat !== 'all' && t.platform !== activePlat) return false;
      if (!q) return true;
      const plat = PLAT_MAP[t.platform];
      return `${t.title} ${t.course} ${plat.name} ${plat.short}`.toLowerCase().includes(q);
    };

    const pending = tasks.filter(t => !t.done && !t.remoteDone && matches(t)).sort((a, b) => a.dueMs - b.dueMs);
    const done = showDone ? tasks.filter(t => (t.done || t.remoteDone) && matches(t)).sort((a, b) => b.dueMs - a.dueMs) : [];

    if (!pending.length && !done.length) {
      taskListEl.innerHTML = `<div class="empty-state">${q ? '没有匹配的作业' : '当前没有待交作业'}</div>`;
      return;
    }

    const buckets = [
      { key: 'overdue', label: '已逾期', isOverdue: true, list: [] },
      { key: 'today', label: '今天截止', isOverdue: false, list: [] },
      { key: 'week', label: '本周', isOverdue: false, list: [] }
    ];
    for (const t of pending) {
      const k = getBucket(t.dueMs);
      buckets.find(b => b.key === k).list.push(t);
    }

    const parts = [];
    for (const b of buckets) {
      if (!b.list.length) continue;
      parts.push(
        `<div class="bucket">` +
          `<div class="bucket-head${b.isOverdue ? ' is-overdue' : ''}">` +
            `<span>${b.label}</span><span class="bucket-count">${b.list.length}</span>` +
          `</div>` +
          b.list.map(rowHtml).join('') +
        `</div>`
      );
    }
    if (done.length) {
      parts.push(
        `<div class="bucket">` +
          `<div class="bucket-head"><span>已完成</span><span class="bucket-count">${done.length}</span></div>` +
          done.map(rowHtml).join('') +
        `</div>`
      );
    }

    taskListEl.innerHTML = parts.join('');
    taskListEl.querySelectorAll('[data-check]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = tasks.find(x => x.id === btn.dataset.check);
        if (!item || item.remoteDone) return;
        item.done = !item.done;
        renderTasks();
        showToast(item.done ? '已标记完成，打开「显示已完成」可撤销' : '已恢复到待办');
      });
    });
    taskListEl.querySelectorAll('[data-open]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = tasks.find(x => x.id === btn.dataset.open);
        if (!item) return;
        const plat = PLAT_MAP[item.platform];
        showToast(`桌面端将携带本地会话直接打开「${plat.name}」提交页`);
      });
    });
  }

  function renderAccounts() {
    if (!acctListEl) return;
    acctListEl.innerHTML = PLATFORMS.map(p => (
      `<div class="acct-row">` +
        `<div class="acct-left">` +
          `<span class="acct-dot" style="background:${p.color}"></span>` +
          `<div class="acct-info">` +
            `<div class="acct-name"><span>${p.name}</span><span class="acct-state">已连接</span></div>` +
            `<div class="acct-sub">${p.account}</div>` +
          `</div>` +
        `</div>` +
        `<div class="acct-actions">` +
          `<button type="button" class="acct-btn" data-login="${p.name}" data-mode="扫码登录">扫码登录</button>` +
          `<button type="button" class="acct-btn" data-login="${p.name}" data-mode="网页登录">网页登录</button>` +
        `</div>` +
      `</div>`
    )).join('');

    acctListEl.querySelectorAll('[data-login]').forEach(btn => {
      btn.addEventListener('click', () => {
        showToast(`桌面端弹出 ${btn.dataset.login} 官方窗口（${btn.dataset.mode}），不存密码`);
      });
    });
  }

  segBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      segBtns.forEach(b => {
        const on = b.dataset.tab === activeTab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      if (paneTasks) paneTasks.hidden = activeTab !== 'tasks';
      if (paneAccounts) paneAccounts.hidden = activeTab !== 'accounts';
    });
  });

  toggleDoneBtn?.addEventListener('click', () => {
    showDone = !showDone;
    toggleDoneBtn.setAttribute('aria-checked', String(showDone));
    renderTasks();
  });

  searchInput?.addEventListener('input', e => {
    query = e.target.value || '';
    renderTasks();
  });

  resetBtn?.addEventListener('click', () => {
    tasks = buildInitialTasks();
    activePlat = 'all';
    query = '';
    if (searchInput) searchInput.value = '';
    renderTasks();
  });

  syncBtn?.addEventListener('click', () => {
    if (syncBtn.classList.contains('is-syncing')) return;
    syncBtn.classList.add('is-syncing');
    if (syncMeta) syncMeta.textContent = '同步中…';
    setTimeout(() => {
      syncBtn.classList.remove('is-syncing');
      if (syncMeta) syncMeta.textContent = '刚刚同步';
      showToast('已刷新各平台未交作业');
    }, 520);
  });

  renderTasks();
  renderAccounts();

  // 3. OS Auto-Highlight + Silent Speed-Test Download Routing (OSS + GitHub, No Netdisk)
  const FALLBACK_DL = {
    version: '0.1.0',
    files: {
      macArm64: { arch: 'Apple Silicon · .dmg', file: 'DueFlow-0.1.0-mac-arm64.dmg', size: '约 102 MB' },
      winSetup: { arch: 'Windows 10/11 x64 · .exe', file: 'DueFlow-0.1.0-win-x64-setup.exe', size: '约 87 MB' }
    },
    speedTest: {
      githubProbeUrl: 'https://github.com/favicon.ico',
      githubFastThresholdMs: 1100,
      timeoutMs: 1800
    },
    channels: [
      {
        id: 'cn',
        name: '高速直连（OSS）',
        ready: true,
        mirrors: [
          {
            id: 'r2',
            name: 'Cloudflare R2',
            free: true,
            probeUrl: 'https://pub-88819212f7fb4a5bb33f4fecda33450a.r2.dev/ping.txt',
            baseUrl: 'https://pub-88819212f7fb4a5bb33f4fecda33450a.r2.dev/v0.1.0',
            ready: true
          }
        ]
      },
      {
        id: 'github',
        name: 'GitHub Releases',
        baseUrl: 'https://github.com/Ytha2005/DueFlow/releases/download/v0.1.0',
        releasePage: 'https://github.com/Ytha2005/DueFlow/releases/latest',
        ready: true
      }
    ]
  };

  let dlConfig = FALLBACK_DL;
  let activeChannel = 'cn';
  let activeCnMirrorId = '';
  let userPickedChannel = false;

  const isWin = /Win/i.test(navigator.platform || navigator.userAgent);
  const dlMacBtn = document.getElementById('dlMacBtn');
  const dlWinBtn = document.getElementById('dlWinBtn');
  const dlMacSub = document.getElementById('dlMacSub');
  const dlWinSub = document.getElementById('dlWinSub');
  const dlMeta = document.getElementById('dlMeta');
  const footerVer = document.getElementById('footerVer');
  const dlNotice = document.getElementById('dlNotice');
  const chBtns = [...document.querySelectorAll('.channel-row .ch-btn')];

  if (isWin && dlMacBtn && dlWinBtn) {
    dlWinBtn.classList.replace('btn-outline', 'btn-primary');
    dlMacBtn.classList.replace('btn-primary', 'btn-outline');
  }

  function getChannel(id) {
    return (dlConfig.channels || []).find(c => c.id === id);
  }
  function getReadyCnMirrors() {
    const cn = getChannel('cn');
    return (cn?.mirrors || []).filter(m => m && m.ready && m.baseUrl);
  }
  function isChannelReady(ch) {
    if (!ch) return false;
    if (ch.id === 'cn') return getReadyCnMirrors().length > 0 || Boolean(ch.ready && ch.baseUrl);
    return Boolean(ch.ready && (ch.baseUrl || ch.releasePage));
  }
  function resolveUrl(channelId, fileKey) {
    const ch = getChannel(channelId);
    const f = dlConfig.files?.[fileKey];
    if (!ch) return '';
    if (ch.id === 'cn') {
      const ready = getReadyCnMirrors();
      const picked = ready.find(m => m.id === activeCnMirrorId) || ready[0];
      if (picked?.baseUrl && f?.file) return picked.baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(f.file);
      if (ch.ready && ch.baseUrl && f?.file) return ch.baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(f.file);
      return '';
    }
    if (!ch.ready) return '';
    if (ch.baseUrl && f?.file) return ch.baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(f.file);
    return ch.releasePage || '';
  }

  function renderDownload() {
    chBtns.forEach(b => b.classList.toggle('is-active', b.dataset.ch === activeChannel));
    const v = dlConfig.version || '0.1.0';
    if (dlMeta) dlMeta.textContent = `v${v} · 纯本地运行 · 不存密码 · 支持热更新`;
    if (footerVer) footerVer.textContent = `v${v} · macOS & Windows`;
    if (dlMacSub && dlConfig.files?.macArm64) {
      dlMacSub.textContent = `${dlConfig.files.macArm64.arch} · ${dlConfig.files.macArm64.size}`;
    }
    if (dlWinSub && dlConfig.files?.winSetup) {
      dlWinSub.textContent = `${dlConfig.files.winSetup.arch} · ${dlConfig.files.winSetup.size}`;
    }
    for (const btn of [dlMacBtn, dlWinBtn]) {
      if (!btn) continue;
      const u = resolveUrl(activeChannel, btn.dataset.fileKey);
      btn.href = u || '#download';
      btn.target = u ? '_blank' : '_self';
      btn.rel = u ? 'noopener' : '';
    }
  }

  async function probeLatency(url, timeoutMs = 1800) {
    if (!url) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const t0 = performance.now();
    try {
      const sep = url.includes('?') ? '&' : '?';
      await fetch(url + sep + '_t=' + Date.now(), { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      return Math.max(1, Math.round(performance.now() - t0));
    } catch {
      clearTimeout(timer);
      return null;
    }
  }

  async function runSilentRouteProbe() {
    if (userPickedChannel) return;
    const st = dlConfig.speedTest || {};
    const ghCh = getChannel('github');
    const cnCh = getChannel('cn');
    const mirrors = getReadyCnMirrors();
    const timeoutMs = st.timeoutMs || 1800;

    const [ghMs, cnResults] = await Promise.all([
      isChannelReady(ghCh) ? probeLatency(st.githubProbeUrl || 'https://github.com/favicon.ico', timeoutMs) : Promise.resolve(null),
      Promise.all(mirrors.map(async m => {
        const probe = m.probeUrl || (m.baseUrl ? m.baseUrl.replace(/\/+$/, '') + '/ping.txt' : '');
        return { mirror: m, ms: probe ? await probeLatency(probe, timeoutMs) : null };
      }))
    ]);

    const alive = cnResults.filter(x => x.ms !== null).sort((a, b) => a.ms - b.ms);
    if (alive.length) activeCnMirrorId = alive[0].mirror.id;
    else if (mirrors.length) activeCnMirrorId = mirrors[0].id;

    if (userPickedChannel) return;
    if (isChannelReady(ghCh) && ghMs !== null && ghMs <= (st.githubFastThresholdMs || 1100)) {
      activeChannel = 'github';
    } else if (isChannelReady(cnCh)) {
      activeChannel = 'cn';
    } else if (isChannelReady(ghCh)) {
      activeChannel = 'github';
    }
    renderDownload();
  }

  chBtns.forEach(btn => btn.addEventListener('click', () => {
    userPickedChannel = true;
    activeChannel = btn.dataset.ch;
    if (dlNotice) dlNotice.textContent = '';
    renderDownload();
  }));

  function onDownloadClick(e) {
    const u = resolveUrl(activeChannel, e.currentTarget.dataset.fileKey);
    if (!u) {
      e.preventDefault();
      if (dlNotice) dlNotice.textContent = '当前线路暂不可用，请切换另一条下载线路。';
    }
  }
  dlMacBtn?.addEventListener('click', onDownloadClick);
  dlWinBtn?.addEventListener('click', onDownloadClick);

  fetch('downloads.json')
    .then(r => (r.ok ? r.json() : null))
    .then(data => { if (data?.files) dlConfig = data; })
    .catch(() => {})
    .finally(() => {
      renderDownload();
      runSilentRouteProbe();
    });

  // 4. Copy macOS Gatekeeper Fix Command
  const copyBtn = document.getElementById('copyMacFixBtn');
  copyBtn?.addEventListener('click', async () => {
    const cmd = copyBtn.dataset.cmd || 'xattr -cr /Applications/DueFlow.app';
    try {
      await navigator.clipboard.writeText(cmd);
      const orig = copyBtn.textContent;
      copyBtn.textContent = '已复制';
      copyBtn.classList.add('is-copied');
      setTimeout(() => {
        copyBtn.textContent = orig;
        copyBtn.classList.remove('is-copied');
      }, 1600);
    } catch {}
  });
})();
