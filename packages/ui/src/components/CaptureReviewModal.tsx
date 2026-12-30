import type { PlatformCaptureReport } from '@dueflow/core';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { useState } from 'react';

interface CaptureReviewModalProps {
  report: PlatformCaptureReport;
  previewText: string;
  onSubmit: () => Promise<{ ok: true; partsSent: number; message: string }>;
  onExportJson: () => Promise<{ saved: boolean; filePath?: string }>;
  onRecapture: () => Promise<void>;
  onClose: () => Promise<void>;
}

export function CaptureReviewModal({
  report,
  previewText,
  onSubmit,
  onExportJson,
  onRecapture,
  onClose,
}: CaptureReviewModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [submittedMsg, setSubmittedMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const [exportedPath, setExportedPath] = useState('');
  const [showRawJson, setShowRawJson] = useState(false);

  const handleSend = async () => {
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await onSubmit();
      setSubmittedMsg(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '发送失败，请重试或另存为 JSON');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(previewText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleExport = async () => {
    setErrorMsg('');
    try {
      const res = await onExportJson();
      if (res.saved && res.filePath) {
        setExportedPath(res.filePath);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导出失败');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(15, 23, 42, 0.52)' }}
    >
      <div
        className="sheet w-full max-w-2xl max-h-[84vh] rounded-xl flex flex-col overflow-hidden shadow-2xl"
        style={{ borderColor: 'var(--border-strong)' }}
      >
        {/* Clean Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <h3 className="text-sm font-bold truncate">{report.platformName}</h3>
            <span
              className="px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }}
            >
              {report.stats.retainedEndpoints} 个接口
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onClose()}
            className="p-1.5 rounded-lg cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {report.stats.retainedEndpoints === 0 && (
            <div
              className="rounded-lg px-3 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--amber-soft)', color: 'var(--amber)' }}
            >
              未采集到接口，请重新采集并打开作业页。
            </div>
          )}

          {/* Captured Endpoints List */}
          <div
            className="rounded-lg border divide-y max-h-52 overflow-y-auto"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {report.endpoints.length === 0 ? (
              <div className="px-3 py-5 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
                暂无接口
              </div>
            ) : (
              report.endpoints.map((ep, idx) => (
                <div
                  key={`${ep.method}-${ep.origin}${ep.pathname}-${idx}`}
                  className="px-3 py-2 flex items-center gap-2 text-xs"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <span className="font-mono text-xs font-semibold shrink-0">{ep.method}</span>
                  <span className="font-mono text-xs truncate flex-1" title={`${ep.origin}${ep.pathname}`}>
                    {ep.pathname}
                  </span>
                  <span className="text-xs tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {ep.status}
                  </span>
                </div>
              ))
            )}
          </div>

          {/* JSON Toggle */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => setShowRawJson((v) => !v)}
                className="font-medium cursor-pointer underline underline-offset-2"
                style={{ color: 'var(--accent-strong)' }}
              >
                {showRawJson
                  ? '收起 JSON'
                  : `查看 JSON（${Math.max(1, Math.round(previewText.length / 1024))} KB）`}
              </button>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>

            {showRawJson && (
              <pre
                className="rounded-lg border p-3 text-xs font-mono overflow-auto max-h-60 whitespace-pre-wrap break-all"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                {previewText}
              </pre>
            )}
          </div>

          {submittedMsg && (
            <div
              className="rounded-lg px-3 py-2 text-xs flex items-center gap-2 font-medium"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{submittedMsg}</span>
            </div>
          )}

          {exportedPath && (
            <div
              className="rounded-lg px-3 py-2 text-xs break-all"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              已保存：{exportedPath}
            </div>
          )}

          {errorMsg && (
            <div
              className="rounded-lg px-3 py-2 text-xs"
              style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void onRecapture()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              重新采集
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
            >
              <Download className="w-3.5 h-3.5" />
              保存 JSON
            </button>
          </div>

          <div className="flex items-center gap-2">
            {submittedMsg ? (
              <button
                type="button"
                onClick={() => void onClose()}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer"
                style={{ backgroundColor: 'var(--accent-strong)' }}
              >
                关闭
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void onClose()}
                  className="px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSend()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent-strong)' }}
                >
                  <Send className="w-3.5 h-3.5" />
                  {submitting ? '发送中...' : '发送'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
