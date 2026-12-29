import type { HotUpdateCheckResult, HotUpdateInstallResult } from '@dueflow/core';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const PATCH_MAGIC = Buffer.from('DFPATCH1', 'ascii');
export const PATCH_FORMAT = 'dueflow-hot-patch-v1';
const MAX_COMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_BOOT_ATTEMPTS = 2;
const MAX_REDIRECTS = 5;

export const DEFAULT_MANIFEST_URLS: string[] = [
  'https://pub-88819212f7fb4a5bb33f4fecda33450a.r2.dev/update.json',
  'https://dueflow.ythqwq.xyz/update.json',
  'https://ythqwq.xyz/dueflow/update.json',
  'https://cnb.cool/Ytha2005/DueFlow/-/releases/latest/download/update.json',
  'https://github.com/Ytha2005/DueFlow/releases/latest/download/update.json',
];

export const DEFAULT_FULL_DOWNLOAD_URL = 'https://ythqwq.xyz/dueflow/#download';

export interface UpdateState {
  activeVersion: string;
  previousVersion: string;
  pendingVersion: string;
  bootAttempts: number;
  badVersions: string[];
}

export interface BootTarget {
  root: string;
  version: string;
  shellVersion: string;
  isHotPatched: boolean;
  rolledBackFrom: string;
}

export interface PatchFileInput {
  path: string;
  data: Buffer | Uint8Array | string;
}

export function sha256Hex(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function parseSemver(v: string): {
  major: number;
  minor: number;
  patch: number;
  pre: string;
} | null {
  const m = String(v || '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] || '',
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

export function isAllowedPatchPath(rel: string): boolean {
  if (typeof rel !== 'string' || !rel || rel.length > 220) return false;
  if (rel.includes('\\') || rel.includes('\0') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) {
    return false;
  }
  const segs = rel.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) return false;
  if (rel === 'package.json' || rel === 'app-runtime.cjs' || rel === 'preload.cjs') return true;
  if (
    segs[0] === 'renderer' &&
    segs.length >= 2 &&
    segs.every((s) => /^[a-zA-Z0-9._-]+$/.test(s))
  ) {
    return true;
  }
  return false;
}

export function isSafeRemoteUrl(raw: string, opts?: { allowLocalHttp?: boolean }): boolean {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol === 'https:') return true;
    if (
      opts?.allowLocalHttp &&
      u.protocol === 'http:' &&
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function collectDesktopPatchFiles(distDir: string, version: string): PatchFileInput[] {
  const out: PatchFileInput[] = [];
  const runtimePath = join(distDir, 'app-runtime.cjs');
  const preloadPath = join(distDir, 'preload.cjs');
  if (!existsSync(runtimePath) || !existsSync(preloadPath)) {
    throw new Error('缺少 dist/app-runtime.cjs 或 dist/preload.cjs，请先构建桌面端');
  }
  out.push({
    path: 'package.json',
    data: Buffer.from(JSON.stringify({ name: '@dueflow/desktop-patch', version }, null, 2) + '\n'),
  });
  out.push({ path: 'app-runtime.cjs', data: readFileSync(runtimePath) });
  out.push({ path: 'preload.cjs', data: readFileSync(preloadPath) });

  const walkRenderer = (relDir: string) => {
    const absDir = join(distDir, relDir);
    if (!existsSync(absDir)) return;
    for (const name of readdirSync(absDir).sort()) {
      const rel = `${relDir}/${name}`;
      const abs = join(distDir, rel);
      const st = statSync(abs);
      if (st.isDirectory()) {
        walkRenderer(rel);
      } else if (st.isFile() && isAllowedPatchPath(rel)) {
        out.push({ path: rel, data: readFileSync(abs) });
      }
    }
  };
  walkRenderer('renderer');
  return out;
}

export function packHotPatch(opts: {
  version: string;
  minShellVersion?: string;
  files: PatchFileInput[];
  createdAt?: string;
}): {
  buffer: Buffer;
  sha256: string;
  size: number;
  uncompressedSize: number;
  fileCount: number;
} {
  const { version, minShellVersion = '0.1.0', files, createdAt = new Date().toISOString() } = opts;
  if (!parseSemver(version)) throw new Error(`非法版本号: ${version}`);
  if (!parseSemver(minShellVersion)) throw new Error(`非法最低底座版本号: ${minShellVersion}`);
  if (!Array.isArray(files) || files.length === 0) throw new Error('补丁文件列表为空');

  const seen = new Set<string>();
  const meta: Array<{ path: string; size: number; sha256: string }> = [];
  const chunks: Buffer[] = [];
  for (const f of files) {
    const rel = String(f.path || '');
    if (!isAllowedPatchPath(rel)) throw new Error(`不允许打包的路径: ${rel}`);
    if (seen.has(rel)) throw new Error(`重复路径: ${rel}`);
    seen.add(rel);
    const buf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    meta.push({ path: rel, size: buf.length, sha256: sha256Hex(buf) });
    chunks.push(buf);
  }
  if (!seen.has('app-runtime.cjs') || !seen.has('package.json')) {
    throw new Error('补丁缺少 app-runtime.cjs 或 package.json');
  }

  const headerBuf = Buffer.from(
    JSON.stringify({ format: PATCH_FORMAT, version, minShellVersion, createdAt, files: meta }),
    'utf8'
  );
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  const raw = Buffer.concat([PATCH_MAGIC, lenBuf, headerBuf, ...chunks]);
  if (raw.length > MAX_UNCOMPRESSED_BYTES) throw new Error('补丁解压体积超过上限');
  const gz = gzipSync(raw, { level: 9 });
  if (gz.length > MAX_COMPRESSED_BYTES) throw new Error('补丁压缩体积超过上限');
  return {
    buffer: gz,
    sha256: sha256Hex(gz),
    size: gz.length,
    uncompressedSize: raw.length,
    fileCount: meta.length,
  };
}

export function unpackHotPatch(
  gzBuf: Buffer,
  targetDir: string,
  opts?: { expectedSha256?: string; expectedVersion?: string }
): { version: string; minShellVersion: string; fileCount: number } {
  if (!Buffer.isBuffer(gzBuf) || gzBuf.length < 16) {
    throw new Error('补丁文件为空或格式损坏');
  }
  if (gzBuf.length > MAX_COMPRESSED_BYTES) {
    throw new Error('补丁文件体积超过安全上限');
  }
  if (opts?.expectedSha256) {
    const actual = sha256Hex(gzBuf);
    if (actual !== String(opts.expectedSha256).trim().toLowerCase()) {
      throw new Error('补丁 SHA-256 校验失败，已中止安装');
    }
  }
  let raw: Buffer;
  try {
    raw = gunzipSync(gzBuf, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
  } catch (err) {
    throw new Error(`补丁解压失败：${err instanceof Error ? err.message : '文件损坏'}`);
  }
  if (raw.length < 12 || !raw.subarray(0, 8).equals(PATCH_MAGIC)) {
    throw new Error('不是有效的 DueFlow 增量补丁');
  }
  const hdrLen = raw.readUInt32BE(8);
  if (!hdrLen || hdrLen > 2 * 1024 * 1024 || 12 + hdrLen > raw.length) {
    throw new Error('补丁头长度异常');
  }
  let hdr: {
    format?: string;
    version?: string;
    minShellVersion?: string;
    files?: Array<{ path?: string; size?: number; sha256?: string }>;
  };
  try {
    hdr = JSON.parse(raw.subarray(12, 12 + hdrLen).toString('utf8'));
  } catch {
    throw new Error('补丁头 JSON 损坏');
  }
  if (
    hdr.format !== PATCH_FORMAT ||
    !parseSemver(hdr.version || '') ||
    !parseSemver(hdr.minShellVersion || '') ||
    !Array.isArray(hdr.files)
  ) {
    throw new Error('补丁元信息无效');
  }
  if (opts?.expectedVersion && hdr.version !== opts.expectedVersion) {
    throw new Error(`补丁版本不匹配（期望 ${opts.expectedVersion}，实际 ${hdr.version}）`);
  }

  let offset = 12 + hdrLen;
  const seen = new Set<string>();
  const entries: Array<{ path: string; data: Buffer }> = [];
  for (const f of hdr.files) {
    const rel = String(f?.path || '');
    const size = Number(f?.size);
    if (!isAllowedPatchPath(rel) || seen.has(rel)) {
      throw new Error(`补丁包含非法路径: ${rel}`);
    }
    if (!Number.isInteger(size) || size < 0 || offset + size > raw.length) {
      throw new Error(`补丁文件边界越界: ${rel}`);
    }
    const slice = raw.subarray(offset, offset + size);
    offset += size;
    if (f.sha256 && sha256Hex(slice) !== String(f.sha256).toLowerCase()) {
      throw new Error(`补丁内文件校验失败: ${rel}`);
    }
    seen.add(rel);
    entries.push({ path: rel, data: slice });
  }
  if (offset !== raw.length) throw new Error('补丁存在未声明的尾部字节');
  if (!seen.has('app-runtime.cjs') || !seen.has('package.json')) {
    throw new Error('补丁缺少核心启动文件');
  }

  const pkgEntry = entries.find((e) => e.path === 'package.json');
  let pkgVer = '';
  try {
    pkgVer = JSON.parse(pkgEntry!.data.toString('utf8')).version || '';
  } catch {
    // invalid json
  }
  if (pkgVer !== hdr.version) {
    throw new Error('补丁内 package.json 版本与头声明不一致');
  }

  const rootAbs = resolve(targetDir);
  mkdirSync(rootAbs, { recursive: true });
  for (const e of entries) {
    const dest = resolve(rootAbs, e.path);
    if (dest !== rootAbs && !dest.startsWith(rootAbs + sep)) {
      throw new Error(`路径逃逸拦截: ${e.path}`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, e.data);
  }
  return {
    version: hdr.version!,
    minShellVersion: hdr.minShellVersion!,
    fileCount: entries.length,
  };
}

const statePath = (updatesDir: string) => join(updatesDir, 'state.json');
const versionDir = (updatesDir: string, ver: string) => join(updatesDir, `v-${ver}`);

export function readUpdateState(updatesDir: string): UpdateState {
  const empty: UpdateState = {
    activeVersion: '',
    previousVersion: '',
    pendingVersion: '',
    bootAttempts: 0,
    badVersions: [],
  };
  try {
    const raw = JSON.parse(readFileSync(statePath(updatesDir), 'utf8')) as Partial<UpdateState>;
    return {
      activeVersion: typeof raw.activeVersion === 'string' ? raw.activeVersion : '',
      previousVersion: typeof raw.previousVersion === 'string' ? raw.previousVersion : '',
      pendingVersion: typeof raw.pendingVersion === 'string' ? raw.pendingVersion : '',
      bootAttempts: Number.isInteger(raw.bootAttempts) ? raw.bootAttempts! : 0,
      badVersions: Array.isArray(raw.badVersions)
        ? raw.badVersions.filter((v): v is string => typeof v === 'string')
        : [],
    };
  } catch {
    return empty;
  }
}

export function writeUpdateState(updatesDir: string, st: UpdateState): void {
  mkdirSync(updatesDir, { recursive: true });
  const tmp = `${statePath(updatesDir)}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(st, null, 2));
  renameSync(tmp, statePath(updatesDir));
}

function isValidOverlayDir(dir: string, shellVersion: string): boolean {
  if (
    !existsSync(join(dir, 'app-runtime.cjs')) ||
    !existsSync(join(dir, 'preload.cjs')) ||
    !existsSync(join(dir, 'renderer', 'index.html'))
  ) {
    return false;
  }
  try {
    const metaFile = join(dir, '.patch-meta.json');
    if (existsSync(metaFile)) {
      const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as { minShellVersion?: string };
      if (meta.minShellVersion && compareSemver(shellVersion, meta.minShellVersion) < 0) {
        return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

export function pruneOldUpdates(
  updatesDir: string,
  st: UpdateState = readUpdateState(updatesDir)
): void {
  if (!updatesDir || !existsSync(updatesDir)) return;
  const keep = new Set<string>();
  if (st.activeVersion) keep.add(`v-${st.activeVersion}`);
  if (st.previousVersion) keep.add(`v-${st.previousVersion}`);
  for (const name of readdirSync(updatesDir)) {
    if ((name.startsWith('v-') || name.startsWith('.staging-')) && !keep.has(name)) {
      try {
        rmSync(join(updatesDir, name), { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export function prepareBootTarget(opts: {
  baseRoot: string;
  updatesDir: string;
  shellVersion: string;
}): BootTarget {
  const { baseRoot, updatesDir, shellVersion } = opts;
  if (!updatesDir) {
    return { root: baseRoot, version: shellVersion, shellVersion, isHotPatched: false, rolledBackFrom: '' };
  }
  const st = readUpdateState(updatesDir);
  let rolledBackFrom = '';

  if (
    st.activeVersion &&
    st.pendingVersion === st.activeVersion &&
    st.bootAttempts >= MAX_BOOT_ATTEMPTS
  ) {
    rolledBackFrom = st.activeVersion;
    if (!st.badVersions.includes(st.activeVersion)) st.badVersions.push(st.activeVersion);
    const prev = st.previousVersion;
    st.activeVersion =
      prev && prev !== rolledBackFrom && !st.badVersions.includes(prev) ? prev : '';
    st.previousVersion = '';
    st.pendingVersion = '';
    st.bootAttempts = 0;
    try {
      writeUpdateState(updatesDir, st);
    } catch {
      // ignore
    }
  }

  if (
    st.activeVersion &&
    compareSemver(st.activeVersion, shellVersion) > 0 &&
    !st.badVersions.includes(st.activeVersion)
  ) {
    const dir = versionDir(updatesDir, st.activeVersion);
    if (isValidOverlayDir(dir, shellVersion)) {
      if (st.pendingVersion === st.activeVersion) {
        st.bootAttempts = (st.bootAttempts || 0) + 1;
        try {
          writeUpdateState(updatesDir, st);
        } catch {
          // ignore
        }
      }
      return {
        root: dir,
        version: st.activeVersion,
        shellVersion,
        isHotPatched: true,
        rolledBackFrom,
      };
    }
    st.activeVersion = '';
    st.pendingVersion = '';
    st.bootAttempts = 0;
    try {
      writeUpdateState(updatesDir, st);
    } catch {
      // ignore
    }
  }

  return { root: baseRoot, version: shellVersion, shellVersion, isHotPatched: false, rolledBackFrom };
}

export function markBootHealthy(opts: { updatesDir: string; activeVersion: string }): void {
  const { updatesDir, activeVersion } = opts;
  if (!updatesDir) return;
  const st = readUpdateState(updatesDir);
  let changed = false;
  if (st.pendingVersion && st.pendingVersion === activeVersion) {
    st.pendingVersion = '';
    st.bootAttempts = 0;
    changed = true;
  } else if (st.bootAttempts > 0) {
    st.bootAttempts = 0;
    changed = true;
  }
  if (changed) {
    try {
      writeUpdateState(updatesDir, st);
    } catch {
      // ignore
    }
  }
  pruneOldUpdates(updatesDir, st);
}

export function rollbackActiveUpdate(opts: {
  updatesDir: string;
  failedVersion?: string;
  baseRoot: string;
  shellVersion: string;
}): BootTarget {
  const { updatesDir, failedVersion, baseRoot, shellVersion } = opts;
  if (!updatesDir) {
    return { root: baseRoot, version: shellVersion, shellVersion, isHotPatched: false, rolledBackFrom: '' };
  }
  const st = readUpdateState(updatesDir);
  const bad = failedVersion || st.activeVersion;
  if (bad && !st.badVersions.includes(bad)) st.badVersions.push(bad);
  const prev = st.previousVersion;
  if (
    prev &&
    prev !== bad &&
    !st.badVersions.includes(prev) &&
    compareSemver(prev, shellVersion) > 0 &&
    isValidOverlayDir(versionDir(updatesDir, prev), shellVersion)
  ) {
    st.activeVersion = prev;
    st.previousVersion = '';
    st.pendingVersion = '';
    st.bootAttempts = 0;
    try {
      writeUpdateState(updatesDir, st);
    } catch {
      // ignore
    }
    return {
      root: versionDir(updatesDir, prev),
      version: prev,
      shellVersion,
      isHotPatched: true,
      rolledBackFrom: bad,
    };
  }
  st.activeVersion = '';
  st.previousVersion = '';
  st.pendingVersion = '';
  st.bootAttempts = 0;
  try {
    writeUpdateState(updatesDir, st);
  } catch {
    // ignore
  }
  return { root: baseRoot, version: shellVersion, shellVersion, isHotPatched: false, rolledBackFrom: bad };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs = 15000,
  opts?: { allowLocalHttp?: boolean }
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let cur = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!isSafeRemoteUrl(cur, opts)) throw new Error(`拒绝不安全的下载地址: ${cur}`);
      const res = await fetchImpl(cur, {
        cache: 'no-store',
        redirect: 'manual',
        signal: ctrl.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return res;
        const next = new URL(loc, cur).toString();
        if (!isSafeRemoteUrl(next, opts)) {
          throw new Error('拒绝降级或不安全的重定向目标');
        }
        cur = next;
        continue;
      }
      return res;
    }
    throw new Error('重定向次数过多');
  } finally {
    clearTimeout(timer);
  }
}

interface RawUpdateManifest {
  version?: string;
  mandatory?: boolean;
  minShellVersion?: string;
  latestShellVersion?: string;
  shellNotes?: string;
  notes?: string;
  publishedAt?: string;
  fullDownloadUrl?: string;
  patch?: {
    file?: string;
    size?: number;
    sha256?: string;
    url?: string;
    urls?: string[];
  };
}

export async function fetchManifest(opts?: {
  manifestUrls?: string[];
  fetchImpl?: typeof fetch;
  allowLocalHttp?: boolean;
  timeoutMs?: number;
}): Promise<{ manifest: RawUpdateManifest; sourceUrl: string }> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const allowLocalHttp = opts?.allowLocalHttp ?? false;
  const timeoutMs = opts?.timeoutMs ?? 7000;
  const urls = (opts?.manifestUrls ?? DEFAULT_MANIFEST_URLS).filter((u) =>
    isSafeRemoteUrl(u, { allowLocalHttp })
  );
  let lastErr = '未配置合法的更新清单地址';
  for (const u of urls) {
    try {
      const sepChar = u.includes('?') ? '&' : '?';
      const res = await fetchWithTimeout(fetchImpl, `${u}${sepChar}_t=${Date.now()}`, timeoutMs, {
        allowLocalHttp,
      });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const data = (await res.json()) as RawUpdateManifest;
      if (data && parseSemver(data.version || '')) {
        return { manifest: data, sourceUrl: u };
      }
      lastErr = '更新清单格式无效';
    } catch (err) {
      lastErr = err instanceof Error ? err.message : '网络请求失败';
    }
  }
  throw new Error(`检查更新失败：${lastErr}`);
}

export async function checkForHotUpdate(opts: {
  currentVersion: string;
  shellVersion: string;
  updatesDir?: string;
  manifestUrls?: string[];
  fetchImpl?: typeof fetch;
  allowLocalHttp?: boolean;
  timeoutMs?: number;
}): Promise<HotUpdateCheckResult> {
  const { manifest, sourceUrl } = await fetchManifest({
    manifestUrls: opts.manifestUrls,
    fetchImpl: opts.fetchImpl,
    allowLocalHttp: opts.allowLocalHttp,
    timeoutMs: opts.timeoutMs,
  });
  const latest = String(manifest.version || '');
  const minShell = String(manifest.minShellVersion || '0.1.0');
  const latestShell = parseSemver(manifest.latestShellVersion || '')
    ? String(manifest.latestShellVersion)
    : '';
  const shellNotes = String(manifest.shellNotes || '').trim();
  const fullDownloadUrl = isSafeRemoteUrl(manifest.fullDownloadUrl || '', {
    allowLocalHttp: opts.allowLocalHttp,
  })
    ? String(manifest.fullDownloadUrl)
    : DEFAULT_FULL_DOWNLOAD_URL;
  const mandatory = manifest.mandatory === true;

  const base = {
    ok: true,
    mandatory,
    currentVersion: opts.currentVersion,
    shellVersion: opts.shellVersion,
    latestVersion: latest,
    minShellVersion: minShell,
    notes: String(manifest.notes || ''),
    publishedAt: String(manifest.publishedAt || ''),
    fullDownloadUrl,
    sourceUrl,
  };

  if (compareSemver(latest, opts.currentVersion) <= 0) {
    if (latestShell && compareSemver(latestShell, opts.shellVersion) > 0) {
      return {
        ...base,
        available: true,
        mandatory: false,
        mode: 'shell',
        latestVersion: latestShell,
        notes: shellNotes || base.notes,
        reason: '新版完整安装包已发布，包含底层运行环境升级，建议前往官网下载更新。',
      };
    }
    return { ...base, available: false, mode: 'none' };
  }

  if (opts.updatesDir) {
    const st = readUpdateState(opts.updatesDir);
    if (st.badVersions.includes(latest)) {
      return {
        ...base,
        available: true,
        mode: 'full',
        reason: '该增量版本曾在本机启动异常，建议下载完整安装包。',
      };
    }
  }

  if (compareSemver(opts.shellVersion, minShell) < 0) {
    return {
      ...base,
      available: true,
      mode: 'full',
      reason: '包含底层运行环境升级，请下载新版完整安装包。',
    };
  }

  const p = manifest.patch;
  const rawUrls = Array.isArray(p?.urls) ? p.urls : p?.url ? [p.url] : [];
  const patchUrls = rawUrls.filter((u) =>
    isSafeRemoteUrl(u, { allowLocalHttp: opts.allowLocalHttp })
  );
  if (!p || patchUrls.length === 0 || !/^[a-f0-9]{64}$/i.test(String(p.sha256 || ''))) {
    return {
      ...base,
      available: true,
      mode: 'full',
      reason: '暂无增量补丁，请前往官网下载完整安装包。',
    };
  }

  return {
    ...base,
    available: true,
    mode: 'hot',
    size: Number(p.size) || 0,
    patch: {
      urls: patchUrls,
      sha256: String(p.sha256).toLowerCase(),
      size: Number(p.size) || 0,
    },
  };
}

export async function downloadAndInstallHotUpdate(opts: {
  checkResult: HotUpdateCheckResult;
  updatesDir: string;
  shellVersion: string;
  fetchImpl?: typeof fetch;
  allowLocalHttp?: boolean;
  timeoutMs?: number;
}): Promise<HotUpdateInstallResult> {
  const { checkResult, updatesDir, shellVersion } = opts;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const allowLocalHttp = opts.allowLocalHttp ?? false;
  const timeoutMs = opts.timeoutMs ?? 60000;

  if (!checkResult.available || checkResult.mode !== 'hot' || !checkResult.patch) {
    throw new Error('当前无可用的增量更新');
  }
  if (!updatesDir) throw new Error('未配置更新目录');
  const safeUrls = checkResult.patch.urls.filter((u) =>
    isSafeRemoteUrl(u, { allowLocalHttp })
  );
  if (safeUrls.length === 0) throw new Error('无有效的 HTTPS 补丁下载地址');

  let gzBuf: Buffer | null = null;
  let lastErr = '下载失败';
  let usedUrl = '';
  for (const u of safeUrls) {
    try {
      const res = await fetchWithTimeout(fetchImpl, u, timeoutMs, { allowLocalHttp });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_COMPRESSED_BYTES) {
        lastErr = '补丁体积超限';
        continue;
      }
      if (sha256Hex(buf) !== checkResult.patch.sha256) {
        lastErr = '补丁 SHA-256 校验失败';
        continue;
      }
      gzBuf = buf;
      usedUrl = u;
      break;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : '下载超时';
    }
  }
  if (!gzBuf) throw new Error(`增量更新下载失败：${lastErr}`);

  mkdirSync(updatesDir, { recursive: true });
  const staging = join(updatesDir, `.staging-${randomUUID().slice(0, 10)}`);
  const finalDir = versionDir(updatesDir, checkResult.latestVersion);
  try {
    const unpacked = unpackHotPatch(gzBuf, staging, {
      expectedSha256: checkResult.patch.sha256,
      expectedVersion: checkResult.latestVersion,
    });
    if (compareSemver(shellVersion, unpacked.minShellVersion) < 0) {
      throw new Error(`当前桌面底座 v${shellVersion} 低于补丁要求 v${unpacked.minShellVersion}`);
    }
    writeFileSync(
      join(staging, '.patch-meta.json'),
      JSON.stringify(
        {
          version: unpacked.version,
          minShellVersion: unpacked.minShellVersion,
          installedAt: new Date().toISOString(),
          sha256: checkResult.patch.sha256,
        },
        null,
        2
      )
    );

    if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
    renameSync(staging, finalDir);

    const st = readUpdateState(updatesDir);
    const prev =
      st.activeVersion && st.activeVersion !== unpacked.version
        ? st.activeVersion
        : st.previousVersion;
    st.previousVersion = prev || '';
    st.activeVersion = unpacked.version;
    st.pendingVersion = unpacked.version;
    st.bootAttempts = 0;
    st.badVersions = st.badVersions.filter((v) => v !== unpacked.version);
    writeUpdateState(updatesDir, st);
    pruneOldUpdates(updatesDir, st);
    return {
      ok: true,
      version: unpacked.version,
      fileCount: unpacked.fileCount,
      size: gzBuf.length,
      usedUrl,
    };
  } catch (err) {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}
