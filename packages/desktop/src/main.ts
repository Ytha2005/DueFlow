import { app } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesktopRuntimeContext } from './app-runtime.js';
import {
  markBootHealthy,
  prepareBootTarget,
  rollbackActiveUpdate,
} from './hot-updater.js';

/**
 * Immutable desktop shell bootstrapper.
 * Keeps the installed .app / DueFlow.exe untouched and loads verified incremental
 * hot-update overlays from `userData/updates/v-<ver>/` with automatic crash rollback.
 */
const IS_SMOKE = process.argv.includes('--smoke');
const IS_DIAG = process.argv.includes('--diag');

const baseRoot = __dirname;
const shellVersion = (() => {
  try {
    const pkgPath = join(baseRoot, '..', 'package.json');
    if (existsSync(pkgPath)) {
      const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch {
    // fall through
  }
  return app.getVersion() || '0.1.0';
})();

const updatesDir = process.env.DUEFLOW_UPDATES_DIR || join(app.getPath('userData'), 'updates');

let target =
  IS_SMOKE || IS_DIAG
    ? { root: baseRoot, version: shellVersion, shellVersion, isHotPatched: false, rolledBackFrom: '' }
    : prepareBootTarget({ baseRoot, updatesDir, shellVersion });

function loadRuntime(rootDir: string): { startAppRuntime: (ctx: DesktopRuntimeContext) => void } {
  const runtimeFile = join(rootDir, 'app-runtime.cjs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(runtimeFile) as { startAppRuntime: (ctx: DesktopRuntimeContext) => void };
}

function buildContext(t: typeof target): DesktopRuntimeContext {
  return {
    shellVersion,
    activeVersion: t.version,
    isHotPatched: t.isHotPatched,
    updatesDir,
    rendererDir: join(t.root, 'renderer'),
    preloadPath: join(t.root, 'preload.cjs'),
    markHealthy: () => {
      if (!IS_SMOKE && !IS_DIAG) {
        markBootHealthy({ updatesDir, activeVersion: t.version });
      }
    },
    relaunchForUpdate: () => {
      app.relaunch();
      app.exit(0);
    },
  };
}

try {
  const mod = loadRuntime(target.root);
  mod.startAppRuntime(buildContext(target));
} catch (err) {
  if (target.isHotPatched) {
    // Immediate same-launch rollback if a freshly installed hot-patch throws on boot
    target = rollbackActiveUpdate({
      updatesDir,
      failedVersion: target.version,
      baseRoot,
      shellVersion,
    });
    const fallback = loadRuntime(target.root);
    fallback.startAppRuntime(buildContext(target));
  } else {
    throw err;
  }
}
