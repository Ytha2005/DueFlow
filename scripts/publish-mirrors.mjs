#!/usr/bin/env node
/**
 * Multi-channel publisher for DueFlow desktop releases & zero-signature hot patches.
 * Modeled after ForkLearn (NO netdisk):
 *   1. Cloudflare R2 (OSS, 0 egress fee) via `wrangler`
 *   2. Tencent Cloud CNB (optional domestic mirror) via `cnb`
 *   3. Website static sync (`downloads.json` + `update.json` + site assets) via `scp`
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DEFAULT_ENV_FILE = join(homedir(), '.dueflow-release.env');

function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !existsSync(filePath)) return out;
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function loadConfig(envFile = DEFAULT_ENV_FILE) {
  const fileVals = parseEnvFile(envFile);
  const get = (k) => String(process.env[k] ?? fileVals[k] ?? '').trim();
  return {
    envFile,
    cnbRepo: get('CNB_REPO')
      .replace(/^https?:\/\/cnb\.cool\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, ''),
    r2Bucket: get('R2_BUCKET') || 'dueflow-dl',
    r2PublicUrl: (
      get('R2_PUBLIC_URL') || 'https://pub-88819212f7fb4a5bb33f4fecda33450a.r2.dev'
    ).replace(/\/+$/, ''),
    siteSshTarget: get('SITE_SSH_TARGET') || 'Tencent:/var/www/dueflow',
  };
}

function runCmd(bin, args, { stdio = 'pipe', env = process.env, allowFail = false } = {}) {
  try {
    const out = execFileSync(bin, args, { encoding: 'utf8', stdio, env });
    return { ok: true, stdout: typeof out === 'string' ? out : '' };
  } catch (err) {
    if (allowFail) {
      return {
        ok: false,
        stdout: String(err.stdout || ''),
        stderr: String(err.stderr || err.message || ''),
        status: err.status ?? 1,
      };
    }
    const detail = String(err.stderr || err.stdout || err.message || '').trim();
    throw new Error(`${bin} ${args.join(' ')} failed: ${detail}`);
  }
}

function hasBin(bin) {
  return runCmd('which', [bin], { allowFail: true }).ok;
}

function contentTypeFor(name) {
  if (name.endsWith('.json')) return 'application/json; charset=utf-8';
  if (name.endsWith('.txt')) return 'text/plain; charset=utf-8';
  if (name.endsWith('.dmg')) return 'application/x-apple-diskimage';
  return 'application/octet-stream';
}

function cacheControlFor(name) {
  if (name === 'update.json' || name === 'ping.txt') return 'no-cache';
  return 'public, max-age=31536000, immutable';
}

function formatSizeMb(bytes) {
  return `约 ${Math.round(bytes / (1024 * 1024))} MB`;
}

function collectArtifacts(releaseDir, version, { patchOnly = false } = {}) {
  const macArm64File = `DueFlow-${version}-mac-arm64.dmg`;
  const macX64File = `DueFlow-${version}-mac-x64.dmg`;
  const winSetupFile = `DueFlow-${version}-win-x64-setup.exe`;
  const patchFile = `DueFlow-${version}-patch.dfpatch`;
  const pingPath = join(releaseDir, 'ping.txt');
  if (!existsSync(pingPath) && existsSync(releaseDir)) writeFileSync(pingPath, 'ok\n');

  const names = patchOnly
    ? [patchFile, 'update.json', 'ping.txt']
    : [macArm64File, macX64File, winSetupFile, patchFile, 'update.json', 'ping.txt'];

  const items = [];
  for (const name of names) {
    const abs = join(releaseDir, name);
    if (existsSync(abs)) {
      items.push({ name, abs, size: statSync(abs).size });
    }
  }
  return { macArm64File, macX64File, winSetupFile, patchFile, items };
}

function remoteHeadSize(url) {
  const res = runCmd('curl', ['-sIL', '--max-time', '8', url], { allowFail: true });
  if (!res.ok) return -1;
  const blocks = res.stdout.trim().split(/\r?\n\r?\n/);
  const last = blocks[blocks.length - 1] || '';
  if (!/^HTTP\/[\d.]+\s+200\b/m.test(last)) return -1;
  const m = /^content-length:\s*(\d+)/im.exec(last);
  return m ? Number(m[1]) : -1;
}

function uploadToR2(cfg, version, items, { dryRun = false } = {}) {
  const prefix = `v${version}`;
  const baseUrl = `${cfg.r2PublicUrl}/${prefix}`;
  const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true' };
  console.log(`\n[R2 OSS] 桶: ${cfg.r2Bucket}  公网地址: ${baseUrl}`);

  const putOne = (key, filePath, name) => {
    const actualSize = statSync(filePath).size;
    if (dryRun) {
      console.log(`  [dry-run] wrangler r2 object put ${cfg.r2Bucket}/${key}`);
      return;
    }
    if (
      name !== 'update.json' &&
      name !== 'ping.txt' &&
      remoteHeadSize(`${cfg.r2PublicUrl}/${key}`) === actualSize
    ) {
      console.log(`  [R2] 跳过已存在且大小一致的 ${key}`);
      return;
    }
    console.log(`  [R2] 上传 ${key} (${(actualSize / 1024 / 1024).toFixed(2)} MB)...`);
    runCmd(
      'wrangler',
      [
        'r2',
        'object',
        'put',
        `${cfg.r2Bucket}/${key}`,
        '--file',
        filePath,
        '--remote',
        '--content-type',
        contentTypeFor(name),
        '--cache-control',
        cacheControlFor(name),
      ],
      { stdio: 'inherit', env }
    );
  };

  for (const it of items) {
    putOne(`${prefix}/${it.name}`, it.abs, it.name);
    if (it.name === 'ping.txt' || it.name === 'update.json') {
      putOne(it.name, it.abs, it.name);
    }
  }
  return { baseUrl, probeUrl: `${cfg.r2PublicUrl}/ping.txt` };
}

function parseJsonFromOutput(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    const idx = s.search(/[\[{]/);
    if (idx >= 0) {
      try {
        return JSON.parse(s.slice(idx));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseCnbVerifyUrl(verifyUrl) {
  if (!verifyUrl) return null;
  const u = new URL(verifyUrl, 'https://api.cnb.cool');
  const marker = '/asset-upload-confirmation/';
  const idx = u.pathname.indexOf(marker);
  if (idx >= 0) {
    const rest = u.pathname.slice(idx + marker.length).split('/');
    const token = decodeURIComponent(rest[0] || '');
    const assetPath = decodeURIComponent(rest.slice(1).join('/'));
    if (token && assetPath) return { token, assetPath };
  }
  return null;
}

function uploadToCnbIfRepoExists(cfg, version, items, { dryRun = false } = {}) {
  if (!cfg.cnbRepo || !hasBin('cnb')) return null;
  const tag = `v${version}`;
  const repoCheck = runCmd('cnb', ['repositories', 'get-by-id', '--repo', cfg.cnbRepo], {
    allowFail: true,
  });
  if (!repoCheck.ok) {
    console.log(`\n[CNB] 仓库 ${cfg.cnbRepo} 尚未在 cnb.cool 创建，跳过 CNB 镜像。`);
    return null;
  }
  const baseUrl = `https://cnb.cool/${cfg.cnbRepo}/-/releases/download/${tag}`;
  console.log(`\n[CNB] 目标仓库: ${cfg.cnbRepo}  Tag: ${tag}`);
  if (dryRun) {
    for (const it of items) console.log(`  [dry-run] upload ${it.name} -> ${baseUrl}/${it.name}`);
    return { baseUrl, probeUrl: `${baseUrl}/ping.txt` };
  }
  const unwrap = (txt) => {
    const parsed = parseJsonFromOutput(txt);
    return parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  };
  let rel = null;
  const got = runCmd(
    'cnb',
    ['releases', 'get-release-by-tag', '-v', '--repo', cfg.cnbRepo, '--tag', tag],
    { allowFail: true }
  );
  if (got.ok) rel = unwrap(got.stdout);
  if (!rel?.id) {
    const created = runCmd('cnb', [
      'releases',
      'post-release',
      '-v',
      '--repo',
      cfg.cnbRepo,
      '--tag-name',
      tag,
      '--name',
      `DueFlow ${tag}`,
      '--make-latest',
      'true',
    ]);
    rel = unwrap(created.stdout);
  }
  if (!rel?.id) return null;
  for (const it of items) {
    const actualSize = statSync(it.abs).size;
    const upMetaRes = runCmd('cnb', [
      'releases',
      'post-release-asset-upload-url',
      '-v',
      '--repo',
      cfg.cnbRepo,
      '--release-id',
      String(rel.id),
      '--asset-name',
      it.name,
      '--size',
      String(actualSize),
      '--overwrite',
    ]);
    const upMeta = unwrap(upMetaRes.stdout);
    const uploadUrl = upMeta?.upload_url || upMeta?.uploadUrl;
    if (!uploadUrl) continue;
    if (upMeta?.form && typeof upMeta.form === 'object' && Object.keys(upMeta.form).length) {
      const curlArgs = ['-fsSL', '--noproxy', 'cnb.cool,*.cnb.cool', '--retry', '3', '-X', 'POST', uploadUrl];
      for (const [k, v] of Object.entries(upMeta.form)) curlArgs.push('-F', `${k}=${v}`);
      curlArgs.push('-F', `file=@${it.abs}`);
      runCmd('curl', curlArgs, { stdio: 'inherit' });
    } else {
      runCmd(
        'curl',
        [
          '-fsSL',
          '--noproxy',
          'cnb.cool,*.cnb.cool',
          '--retry',
          '3',
          '-X',
          'PUT',
          '-H',
          'Content-Type: application/octet-stream',
          '--upload-file',
          it.abs,
          uploadUrl,
        ],
        { stdio: 'inherit' }
      );
    }
    const parsedVerify = parseCnbVerifyUrl(upMeta?.verify_url || upMeta?.verifyUrl || '');
    if (parsedVerify) {
      runCmd('cnb', [
        'releases',
        'post-release-asset-upload-confirmation',
        '-v',
        '--repo',
        cfg.cnbRepo,
        '--release-id',
        String(rel.id),
        '--upload-token',
        parsedVerify.token,
        '--asset-path',
        parsedVerify.assetPath,
        '--ttl',
        '0',
      ]);
    }
  }
  return { baseUrl, probeUrl: `${baseUrl}/ping.txt` };
}

function main() {
  const args = process.argv.slice(2);
  const argVal = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : '';
  };
  const dryRun = args.includes('--dry-run');
  const patchOnly = args.includes('--patch-only');
  const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/desktop/package.json'), 'utf8'));
  const version = argVal('--version') || pkg.version || '0.1.0';
  const releaseDir = argVal('--dir') || join(ROOT, 'release', `v${version}`);
  const cfg = loadConfig(argVal('--env') || DEFAULT_ENV_FILE);

  if (!existsSync(releaseDir)) {
    throw new Error(`未找到发布产物目录: ${releaseDir}`);
  }
  const artifacts = collectArtifacts(releaseDir, version, { patchOnly });
  if (artifacts.items.length === 0) throw new Error(`目录为空: ${releaseDir}`);

  const mirrorUrls = {};
  const r2Info = uploadToR2(cfg, version, artifacts.items, { dryRun });
  if (r2Info) mirrorUrls.r2 = r2Info;
  const cnbInfo = uploadToCnbIfRepoExists(cfg, version, artifacts.items, { dryRun });
  if (cnbInfo) mirrorUrls.cnb = cnbInfo;

  // Update update.json patch URLs with live mirrors
  const updateJsonPath = join(releaseDir, 'update.json');
  if (existsSync(updateJsonPath)) {
    const manifest = JSON.parse(readFileSync(updateJsonPath, 'utf8'));
    const urls = [];
    if (mirrorUrls.cnb) urls.push(`${mirrorUrls.cnb.baseUrl}/${artifacts.patchFile}`);
    if (mirrorUrls.r2) urls.push(`${mirrorUrls.r2.baseUrl}/${artifacts.patchFile}`);
    urls.push(`https://github.com/Ytha2005/DueFlow/releases/download/v${version}/${artifacts.patchFile}`);
    if (manifest.patch) manifest.patch.urls = [...new Set(urls)];
    if (!dryRun) {
      writeFileSync(updateJsonPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      writeFileSync(join(ROOT, 'website', 'update.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      // Re-upload final update.json to R2 root & version folder
      uploadToR2(cfg, version, [{ name: 'update.json', abs: updateJsonPath, size: statSync(updateJsonPath).size }]);
    }
  }

  // Update website/downloads.json (NO netdisk!)
  if (!patchOnly) {
    const macArm = artifacts.items.find((i) => i.name === artifacts.macArm64File);
    const macX64 = artifacts.items.find((i) => i.name === artifacts.macX64File);
    const winSetup = artifacts.items.find((i) => i.name === artifacts.winSetupFile);

    const downloads = {
      version,
      releaseDate: new Date().toISOString().slice(0, 10),
      githubRepo: 'Ytha2005/DueFlow',
      files: {
        macArm64: {
          label: 'macOS（Apple Silicon）',
          arch: 'M1 / M2 / M3 / M4 · .dmg',
          file: artifacts.macArm64File,
          size: macArm ? formatSizeMb(macArm.size) : '约 103 MB',
        },
        ...(macX64
          ? {
              macX64: {
                label: 'macOS（Intel）',
                arch: 'Intel 芯片 · .dmg',
                file: artifacts.macX64File,
                size: formatSizeMb(macX64.size),
              },
            }
          : {}),
        winSetup: {
          label: 'Windows（64 位安装版）',
          arch: 'Windows 10/11 x64 · .exe',
          file: artifacts.winSetupFile,
          size: winSetup ? formatSizeMb(winSetup.size) : '约 80 MB',
        },
      },
      speedTest: {
        githubProbeUrl: 'https://github.com/favicon.ico',
        githubFastThresholdMs: 1100,
        timeoutMs: 1800,
      },
      channels: [
        {
          id: 'cn',
          name: '高速直连（OSS）',
          ready: Boolean(mirrorUrls.r2 || mirrorUrls.cnb),
          mirrors: [
            ...(mirrorUrls.cnb
              ? [
                  {
                    id: 'cnb',
                    name: '腾讯云 CNB',
                    free: true,
                    probeUrl: mirrorUrls.cnb.probeUrl,
                    baseUrl: mirrorUrls.cnb.baseUrl,
                    ready: true,
                  },
                ]
              : []),
            ...(mirrorUrls.r2
              ? [
                  {
                    id: 'r2',
                    name: 'Cloudflare R2',
                    free: true,
                    probeUrl: mirrorUrls.r2.probeUrl,
                    baseUrl: mirrorUrls.r2.baseUrl,
                    ready: true,
                  },
                ]
              : []),
          ],
        },
        {
          id: 'github',
          name: 'GitHub Releases',
          baseUrl: `https://github.com/Ytha2005/DueFlow/releases/download/v${version}`,
          releasePage: 'https://github.com/Ytha2005/DueFlow/releases/latest',
          ready: true,
        },
      ],
    };

    const dlPath = join(ROOT, 'website', 'downloads.json');
    if (!dryRun) {
      writeFileSync(dlPath, JSON.stringify(downloads, null, 2) + '\n', 'utf8');
      console.log(`\n[Website] 已写入 ${dlPath}`);
    }
  }

  console.log('\n[Done] OSS 镜像同步与清单刷新完成！');
}

main();
