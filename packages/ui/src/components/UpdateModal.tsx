import type { HotUpdateCheckResult } from '@dueflow/core';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';

interface UpdateModalProps {
  updateCheck: HotUpdateCheckResult;
  onInstallAndRelaunch: () => Promise<void>;
  onOpenFullDownload: (url: string) => void;
  onDefer: () => void;
}

function formatPatchSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '秒级增量更新';
  if (bytes >= 1024 * 1024) {
    return `增量更新 · ${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `增量更新 · ${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function parseNoteItems(rawNotes: string): string[] {
  return String(rawNotes || '')
    .replace(/\r\n/g, '\n')
    .split(/[；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function UpdateModal({
  updateCheck,
  onInstallAndRelaunch,
  onOpenFullDownload,
  onDefer,
}: UpdateModalProps) {
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [statusError, setStatusError] = useState(false);
  const [showFallback, setShowFallback] = useState(false);

  const isHot = updateCheck.mode === 'hot' && Boolean(updateCheck.patch);
  const isShell = updateCheck.mode === 'shell';
  const isMandatory = updateCheck.mode === 'full' && updateCheck.mandatory === true;
  const fromVersion = isShell
    ? updateCheck.shellVersion || updateCheck.currentVersion
    : updateCheck.currentVersion;

  const title = isHot
    ? `发现新版本 v${updateCheck.latestVersion}`
    : isMandatory
      ? `请升级完整安装包 v${updateCheck.latestVersion}`
      : isShell
        ? `新完整安装包 v${updateCheck.latestVersion} 已发布`
        : `发现重要更新 v${updateCheck.latestVersion}`;

  const typePill = isHot
    ? formatPatchSize(updateCheck.size)
    : isMandatory
      ? '强制更新 · 完整安装包'
      : isShell
        ? '新完整安装包'
        : '重要版本更新';

  const noteItems = parseNoteItems(updateCheck.notes);
  const subHint = isHot
    ? '无需重新下载完整安装包，本地数据与登录态完整保留。'
    : updateCheck.reason || '请前往官网下载最新版覆盖安装，原有本地数据保留不动。';

  const handlePrimary = async () => {
    if (!isHot) {
      onOpenFullDownload(updateCheck.fullDownloadUrl);
      if (!isMandatory) {
        onDefer();
        return;
      }
      setStatusError(false);
      setStatusText(
        `已在浏览器打开官网下载页，请下载并覆盖安装 v${updateCheck.latestVersion} 后重新打开 DueFlow。`
      );
      return;
    }

    setBusy(true);
    setStatusError(false);
    setShowFallback(false);
    setStatusText(`正在下载并校验 v${updateCheck.latestVersion} 增量补丁…`);
    try {
      await onInstallAndRelaunch();
      setStatusText(`v${updateCheck.latestVersion} 已就绪，正在重启生效…`);
    } catch (err) {
      setBusy(false);
      setStatusError(true);
      setShowFallback(true);
      setStatusText(
        err instanceof Error ? err.message : '增量更新失败，请点击重试或前往官网下载。'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(15, 23, 42, 0.52)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !isMandatory && !busy) {
          onDefer();
        }
      }}
    >
      <div
        className="sheet w-full max-w-md rounded-xl overflow-hidden shadow-2xl"
        style={{ borderColor: 'var(--border-strong)' }}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <h3 className="text-sm font-bold">{title}</h3>
          {!isMandatory && !busy && (
            <button
              type="button"
              onClick={onDefer}
              className="p-1 rounded-lg cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              title="稍后更新"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="px-2.5 py-0.5 rounded-full text-xs font-semibold font-mono"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }}
            >
              v{fromVersion} → v{updateCheck.latestVersion}
            </span>
            <span
              className="px-2.5 py-0.5 rounded-full text-xs font-medium"
              style={
                isMandatory
                  ? { backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }
                  : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
              }
            >
              {typePill}
            </span>
          </div>

          {noteItems.length > 1 ? (
            <ul
              className="list-disc pl-5 space-y-1.5 text-xs leading-relaxed"
              style={{ color: 'var(--text-primary)' }}
            >
              {noteItems.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          ) : noteItems.length === 1 ? (
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
              {noteItems[0]}
            </p>
          ) : null}

          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {subHint}
          </p>

          {statusText && (
            <div
              className="rounded-lg px-3 py-2 text-xs font-medium"
              style={
                statusError
                  ? { backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }
                  : { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }
              }
            >
              {statusText}
            </div>
          )}

          {showFallback && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onOpenFullDownload(updateCheck.fullDownloadUrl)}
                className="inline-flex items-center gap-1 text-xs font-medium cursor-pointer hover:underline"
                style={{ color: 'var(--accent-strong)' }}
              >
                前往官网下载完整安装包
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 border-t flex items-center justify-end gap-2"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-canvas)' }}
        >
          {!isMandatory && (
            <button
              type="button"
              disabled={busy}
              onClick={onDefer}
              className="px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              稍后更新
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePrimary()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent-strong)' }}
          >
            {busy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
            {busy
              ? '正在下载更新…'
              : statusError && isHot
                ? '重试更新'
                : isHot
                  ? '立即更新并重启'
                  : isMandatory
                    ? '前往官网下载最新版'
                    : '前往官网下载'}
          </button>
        </div>
      </div>
    </div>
  );
}
