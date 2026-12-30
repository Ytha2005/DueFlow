import {
  buildPairingUrl,
  CAMPUS_SCHOOL_ORDER,
  CAMPUS_SCHOOLS,
  PLATFORM_META,
  PLATFORM_ORDER,
  YUKETANG_VARIANTS,
  type CampusSchoolId,
  type HotUpdateInfo,
  type LoginMode,
  type MobileSyncConfig,
  type PlatformCaptureSessionState,
  type PlatformConnectionState,
  type PlatformId,
  type PlatformRequestFeedback,
  type YuketangVariant,
} from '@dueflow/core';
import {
  ArrowDown,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  LogIn,
  LogOut,
  QrCode,
  Radar,
  RefreshCw,
  Send,
} from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { HostKind } from '../bridge';

interface ConnectorsViewProps {
  hostKind: HostKind;
  platforms: Record<PlatformId, PlatformConnectionState>;
  yuketangVariant: YuketangVariant;
  campusSchool: CampusSchoolId;
  mobileSync: MobileSyncConfig;
  syncingPlatform: PlatformId | 'all' | null;
  onLoginPlatform: (platform: PlatformId, mode: LoginMode) => void;
  onSyncPlatform: (platform: PlatformId) => void;
  onLogoutPlatform: (platform: PlatformId) => void;
  onChangeYuketangVariant: (variant: YuketangVariant) => void;
  onChangeCampusSchool: (school: CampusSchoolId) => void;
  onSubmitPlatformFeedback: (
    input: PlatformRequestFeedback
  ) => Promise<{ ok: true; message: string }>;
  captureState?: PlatformCaptureSessionState | null;
  onStartPlatformCapture?: (input: PlatformRequestFeedback) => Promise<void>;
  onFinishPlatformCapture?: () => Promise<void>;
  onCancelPlatformCapture?: () => Promise<void>;
  onUpdateMobileSync: (patch: Partial<MobileSyncConfig>) => void;
  onResetMobileKeys: () => void;
  onSyncMobileVault: () => Promise<string>;
  onPairFromUrl?: (url: string) => Promise<string>;
  onUnpairPwa?: () => Promise<void>;
  updateInfo?: HotUpdateInfo | null;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void;
}

const YUKETANG_SHORT_LABELS: Record<YuketangVariant, string> = {
  standard: '标准版',
  changjiang: '长江',
  hetang: '荷塘',
  huanghe: '黄河',
};

function formatSyncTime(iso?: string): string {
  if (!iso) return '未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未同步';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ConnectorsView({
  hostKind,
  platforms,
  yuketangVariant,
  campusSchool,
  mobileSync,
  syncingPlatform,
  onLoginPlatform,
  onSyncPlatform,
  onLogoutPlatform,
  onChangeYuketangVariant,
  onChangeCampusSchool,
  onSubmitPlatformFeedback,
  captureState,
  onStartPlatformCapture,
  onFinishPlatformCapture,
  onCancelPlatformCapture,
  onUpdateMobileSync,
  onResetMobileKeys,
  onSyncMobileVault,
  onPairFromUrl,
  onUnpairPwa,
  updateInfo,
  checkingUpdate,
  onCheckUpdate,
}: ConnectorsViewProps) {
  const [serverDraft, setServerDraft] = useState(mobileSync.serverUrl);
  const [qrSvg, setQrSvg] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string>('');
  const [vaultBusy, setVaultBusy] = useState(false);
  const [pairInput, setPairInput] = useState('');

  // Platform addition request feedback & guided capture state
  const [fbName, setFbName] = useState('');
  const [fbUrl, setFbUrl] = useState('');
  const [fbContact, setFbContact] = useState('');
  const [fbBusy, setFbBusy] = useState(false);
  const [captureOpening, setCaptureOpening] = useState(false);
  const [fbStatus, setFbStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const captureSectionRef = useRef<HTMLElement | null>(null);
  const fbNameInputRef = useRef<HTMLInputElement | null>(null);

  const scrollToCaptureGuide = () => {
    captureSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => fbNameInputRef.current?.focus(), 260);
  };

  const handleStartCapture = async () => {
    if (!onStartPlatformCapture) return;
    setCaptureOpening(true);
    setFbStatus(null);
    try {
      await onStartPlatformCapture({
        platformName: fbName,
        platformUrl: fbUrl,
        contact: fbContact,
      });
    } catch (err) {
      setFbStatus({
        ok: false,
        text: err instanceof Error ? err.message : '无法打开采集窗口，请检查填写内容',
      });
    } finally {
      setCaptureOpening(false);
    }
  };

  useEffect(() => {
    setServerDraft(mobileSync.serverUrl);
  }, [mobileSync.serverUrl]);

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    setFbBusy(true);
    setFbStatus(null);
    try {
      const res = await onSubmitPlatformFeedback({
        platformName: fbName,
        platformUrl: fbUrl,
        contact: fbContact,
      });
      setFbStatus({ ok: true, text: res.message || '已提交反馈，感谢建议' });
      setFbName('');
      setFbUrl('');
      setFbContact('');
    } catch (err) {
      setFbStatus({
        ok: false,
        text: err instanceof Error ? err.message : '提交失败，请检查网络后重试',
      });
    } finally {
      setFbBusy(false);
    }
  };

  const pairingUrl = useMemo(() => {
    if (!mobileSync.enabled || !mobileSync.syncId || !mobileSync.secretKey || !mobileSync.serverUrl) {
      return '';
    }
    return buildPairingUrl(mobileSync.serverUrl, mobileSync.syncId, mobileSync.secretKey);
  }, [mobileSync]);

  useEffect(() => {
    let active = true;
    if (!pairingUrl) {
      setQrSvg('');
      return;
    }
    QRCode.toString(pairingUrl, { type: 'svg', margin: 1, width: 156 })
      .then((svg) => {
        if (active) setQrSvg(svg);
      })
      .catch(() => {
        if (active) setQrSvg('');
      });
    return () => {
      active = false;
    };
  }, [pairingUrl]);

  const handleCopyPairing = async () => {
    if (!pairingUrl) return;
    await navigator.clipboard.writeText(pairingUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleVaultSyncClick = async () => {
    setVaultBusy(true);
    setSyncNotice('');
    try {
      const msg = await onSyncMobileVault();
      setSyncNotice(msg);
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : '同步失败');
    } finally {
      setVaultBusy(false);
    }
  };

  const handlePwaPair = async () => {
    if (!onPairFromUrl || !pairInput.trim()) return;
    setVaultBusy(true);
    setSyncNotice('');
    try {
      const msg = await onPairFromUrl(pairInput.trim());
      setSyncNotice(msg);
      setPairInput('');
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : '配对失败');
    } finally {
      setVaultBusy(false);
    }
  };

  if (hostKind === 'pwa') {
    const isPaired = Boolean(mobileSync.enabled && mobileSync.syncId && mobileSync.secretKey);
    return (
      <section className="sheet rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">手机同步</h2>
          <span
            className="text-xs font-medium"
            style={{ color: isPaired ? 'var(--accent-strong)' : 'var(--text-muted)' }}
          >
            {isPaired ? `已配对 · ${formatSyncTime(mobileSync.lastSyncedAt)}` : '未配对'}
          </span>
        </div>

        {isPaired ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={vaultBusy}
              onClick={handleVaultSyncClick}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent-strong)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${vaultBusy ? 'animate-spin' : ''}`} />
              拉取最新作业
            </button>
            {onUnpairPwa && (
              <button
                type="button"
                onClick={onUnpairPwa}
                className="px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--danger)' }}
              >
                解除配对
              </button>
            )}
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              type="text"
              value={pairInput}
              onChange={(e) => setPairInput(e.target.value)}
              placeholder="粘贴电脑端生成的配对链接（含 #sync=...）"
              className="flex-1 rounded-lg px-3 py-2 text-xs outline-none border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              disabled={vaultBusy}
              onClick={handlePwaPair}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer"
              style={{ backgroundColor: 'var(--accent-strong)' }}
            >
              配对
            </button>
          </div>
        )}

        {(syncNotice || mobileSync.lastError) && (
          <div
            className="text-xs"
            style={{ color: mobileSync.lastError ? 'var(--danger)' : 'var(--accent-strong)' }}
          >
            {syncNotice || mobileSync.lastError}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Platform Rows */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h2 className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
            教学平台账号
          </h2>
          <button
            type="button"
            onClick={scrollToCaptureGuide}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-opacity hover:opacity-90"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }}
          >
            接入新平台
            <ArrowDown className="w-3 h-3" />
          </button>
        </div>

        <div
          className="sheet rounded-lg divide-y overflow-hidden"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {PLATFORM_ORDER.map((pid) => {
            const meta = PLATFORM_META[pid];
            const state = platforms[pid];
            const busy = syncingPlatform === pid || syncingPlatform === 'all';

            return (
              <div
                key={pid}
                className="px-4 py-3.5 transition-colors"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {/* Left: Uniform Icon + Name + Status */}
                  <div className="flex items-center gap-3 min-w-[200px]">
                    <div
                      className="w-9 h-9 rounded-lg flex items-center justify-center font-bold text-xs shrink-0"
                      style={{ backgroundColor: meta.badgeBg, color: meta.color }}
                    >
                      {meta.shortName.slice(0, 2)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold">{meta.name}</span>
                        {state?.connected && (
                          <span
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            已连接
                          </span>
                        )}
                      </div>
                      <div className="text-xs tabular-nums mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                        {state?.connected ? (
                          `${state.accountName || '已登录'} · ${state.courseCount} 门课 · ${state.taskCount} 项 · ${formatSyncTime(state.lastSyncedAt)}`
                        ) : pid === 'campus' ? (
                          <span>
                            未连接 ·
                            <button
                              type="button"
                              onClick={scrollToCaptureGuide}
                              className="ml-1 underline underline-offset-2 font-medium cursor-pointer"
                              style={{ color: 'var(--accent-strong)' }}
                            >
                              接入更多学校
                            </button>
                          </span>
                        ) : (
                          '未连接'
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Inline Site Controls + Uniform Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 ml-auto">
                    {pid === 'yuketang' && (
                      <div
                        className="inline-flex rounded-lg p-0.5 text-xs mr-1"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      >
                        {(Object.keys(YUKETANG_VARIANTS) as YuketangVariant[]).map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => onChangeYuketangVariant(v)}
                            className="px-2 py-1 rounded-md cursor-pointer transition-all"
                            style={
                              yuketangVariant === v
                                ? {
                                    backgroundColor: 'var(--bg-surface)',
                                    color: 'var(--text-primary)',
                                    fontWeight: 600,
                                  }
                                : { color: 'var(--text-muted)' }
                            }
                          >
                            {YUKETANG_SHORT_LABELS[v]}
                          </button>
                        ))}
                      </div>
                    )}

                    {pid === 'campus' && (
                      <select
                        aria-label="选择高校"
                        value={campusSchool || 'xjtu'}
                        onChange={(e) => {
                          if (e.target.value === '__other__') {
                            scrollToCaptureGuide();
                            return;
                          }
                          onChangeCampusSchool(e.target.value as CampusSchoolId);
                        }}
                        className="px-2.5 py-1.5 rounded-lg text-xs outline-none border mr-1 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {CAMPUS_SCHOOL_ORDER.map((sid) => {
                          const sc = CAMPUS_SCHOOLS[sid];
                          return (
                            <option key={sid} value={sid}>
                              {sc.name}（{sc.host}）
                            </option>
                          );
                        })}
                        <option value="__other__">其他平台请在下方接入</option>
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={() => onLoginPlatform(pid, 'qr')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                      style={
                        state?.connected
                          ? { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }
                          : { backgroundColor: meta.color, color: '#ffffff' }
                      }
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      扫码登录
                    </button>
                    <button
                      type="button"
                      onClick={() => onLoginPlatform(pid, 'password')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      网页登录
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onSyncPlatform(pid)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                      同步
                    </button>
                    {state?.connected && (
                      <button
                        type="button"
                        title="退出并清除 Cookie"
                        onClick={() => onLogoutPlatform(pid)}
                        className="p-1.5 rounded-lg cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <LogOut className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {state?.lastError && (
                  <div
                    className="mt-2.5 rounded-lg px-3 py-1.5 text-xs"
                    style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                  >
                    {state.lastError.message}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Platform Capture & Feedback Section */}
      <section
        ref={captureSectionRef}
        className="sheet rounded-lg p-4 space-y-3.5"
        style={{ borderColor: 'var(--border-strong)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">接入新平台</h3>
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            <span className="inline-flex items-center gap-1">
              <span
                className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold text-white"
                style={{ backgroundColor: 'var(--accent-strong)' }}
              >
                1
              </span>
              填网址
            </span>
            <span style={{ color: 'var(--text-muted)' }}>→</span>
            <span className="inline-flex items-center gap-1">
              <span
                className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold text-white"
                style={{ backgroundColor: 'var(--accent-strong)' }}
              >
                2
              </span>
              登录并打开作业页
            </span>
            <span style={{ color: 'var(--text-muted)' }}>→</span>
            <span className="inline-flex items-center gap-1">
              <span
                className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold text-white"
                style={{ backgroundColor: 'var(--accent-strong)' }}
              >
                3
              </span>
              发送
            </span>
          </div>
        </div>

        {captureState?.active &&
          (captureState.phase === 'waiting_login' || captureState.phase === 'capturing') && (
            <div
              className="rounded-lg px-3.5 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs"
              style={{
                backgroundColor:
                  captureState.phase === 'capturing' ? 'var(--accent-soft)' : 'var(--amber-soft)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <span className="font-semibold">
                {captureState.phase === 'capturing'
                  ? `采集中 · ${captureState.capturedCount} 个接口`
                  : `等待登录 · ${captureState.platformName}`}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {captureState.phase === 'capturing' && onFinishPlatformCapture && (
                  <button
                    type="button"
                    onClick={() => void onFinishPlatformCapture()}
                    className="px-2.5 py-1 rounded-md font-semibold text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-strong)' }}
                  >
                    完成采集
                  </button>
                )}
                {onCancelPlatformCapture && (
                  <button
                    type="button"
                    onClick={() => void onCancelPlatformCapture()}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                  >
                    取消
                  </button>
                )}
              </div>
            </div>
          )}

        <form onSubmit={handleSubmitFeedback} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                平台名称 *
              </span>
              <input
                ref={fbNameInputRef}
                type="text"
                required
                value={fbName}
                onChange={(e) => setFbName(e.target.value)}
                placeholder="如：XX大学教学平台 / PTA"
                className="w-full rounded-lg px-3 py-2 text-xs outline-none border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                平台网址 *
              </span>
              <input
                type="text"
                required
                value={fbUrl}
                onChange={(e) => setFbUrl(e.target.value)}
                placeholder="粘贴看作业的网页网址"
                className="w-full rounded-lg px-3 py-2 text-xs outline-none border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                联系方式 *
              </span>
              <input
                type="text"
                required
                value={fbContact}
                onChange={(e) => setFbContact(e.target.value)}
                placeholder="QQ / 微信 / 邮箱"
                className="w-full rounded-lg px-3 py-2 text-xs outline-none border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs min-h-[1rem]">
              {fbStatus && (
                <span style={{ color: fbStatus.ok ? 'var(--accent-strong)' : 'var(--danger)' }}>
                  {fbStatus.text}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={fbBusy || captureOpening}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              >
                <Send className="w-3.5 h-3.5" />
                {fbBusy ? '提交中...' : '提交反馈'}
              </button>

              {hostKind === 'electron' && onStartPlatformCapture && (
                <button
                  type="button"
                  disabled={captureOpening || fbBusy}
                  onClick={() => void handleStartCapture()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent-strong)' }}
                >
                  <Radar className="w-3.5 h-3.5" />
                  {captureOpening ? '打开中...' : '打开采集窗口'}
                </button>
              )}
            </div>
          </div>
        </form>
      </section>

      {/* Optional Mobile PWA Sync */}
      <section className="sheet rounded-lg p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">手机网页查看（端到端加密）</h3>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              可选功能：本机 AES-256-GCM 加密同步到中转站，扫码即可在手机浏览器查看
            </p>
          </div>
          <button
            type="button"
            onClick={() => onUpdateMobileSync({ enabled: !mobileSync.enabled })}
            className="px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer shrink-0"
            style={
              mobileSync.enabled
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-strong)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            {mobileSync.enabled ? '已开启' : '开启'}
          </button>
        </div>

        {mobileSync.enabled && (
          <div
            className="grid grid-cols-1 md:grid-cols-12 gap-4 pt-3 border-t items-center"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="md:col-span-8 space-y-3">
              <div className="flex gap-2">
                <input
                  type="url"
                  value={serverDraft}
                  onChange={(e) => setServerDraft(e.target.value)}
                  placeholder="中转地址，如 http://192.168.1.10:4789"
                  className="flex-1 rounded-lg px-3 py-2 text-xs outline-none border"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => onUpdateMobileSync({ serverUrl: serverDraft.trim() })}
                  className="px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                >
                  保存
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={vaultBusy}
                  onClick={handleVaultSyncClick}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent-strong)' }}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${vaultBusy ? 'animate-spin' : ''}`} />
                  同步到手机
                </button>
                <button
                  type="button"
                  onClick={handleCopyPairing}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? '已复制' : '复制配对链接'}
                </button>
                <button
                  type="button"
                  onClick={onResetMobileKeys}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  重置密钥
                </button>
              </div>

              {(syncNotice || mobileSync.lastError) && (
                <div
                  className="text-xs"
                  style={{ color: mobileSync.lastError ? 'var(--danger)' : 'var(--accent-strong)' }}
                >
                  {syncNotice || mobileSync.lastError}
                </div>
              )}
            </div>

            <div className="md:col-span-4 flex flex-col items-center justify-center">
              {qrSvg && (
                <div
                  className="bg-white p-2 rounded-lg border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
              )}
              <span className="text-[11px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
                手机扫码即看
              </span>
            </div>
          </div>
        )}
      </section>

      {onCheckUpdate && (
        <div
          className="flex items-center justify-between px-1 pt-1 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <span className="tabular-nums">
            DueFlow v{updateInfo?.currentVersion || '0.1.0'}
            {updateInfo?.isHotPatched ? `（热更新 · 底座 v${updateInfo.shellVersion}）` : ''}
          </span>
          <button
            type="button"
            disabled={checkingUpdate}
            onClick={onCheckUpdate}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            <RefreshCw className={`w-3 h-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
            {checkingUpdate ? '检查中...' : '检查更新'}
          </button>
        </div>
      )}
    </div>
  );
}
