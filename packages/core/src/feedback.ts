import type { PlatformRequestFeedback } from './types.js';

export const DEFAULT_FEISHU_FEEDBACK_WEBHOOK =
  'https://open.feishu.cn/open-apis/bot/v2/hook/2f0dcead-1b59-46bc-8d10-cc8eb775322c';

export interface NormalizedPlatformFeedback {
  platformName: string;
  platformUrl: string;
  contact: string;
}

export function normalizePlatformFeedback(
  input: PlatformRequestFeedback
): NormalizedPlatformFeedback {
  const platformName = (input.platformName ?? '').trim();
  const rawUrl = (input.platformUrl ?? '').trim();
  const contact = (input.contact ?? '').trim();

  if (!platformName) {
    throw new Error('请填写平台名称');
  }
  if (platformName.length > 80) {
    throw new Error('平台名称过长（最多 80 字）');
  }
  if (!rawUrl) {
    throw new Error('请填写平台网址');
  }
  const withScheme = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  let normalizedUrl: string;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('invalid protocol');
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      throw new Error('invalid host');
    }
    normalizedUrl = parsed.toString();
  } catch {
    throw new Error('请填写有效的平台网址（如 https://pintia.cn）');
  }
  if (!contact) {
    throw new Error('请填写联系方式（微信 / QQ / 邮箱）');
  }
  if (contact.length > 100) {
    throw new Error('联系方式过长（最多 100 字）');
  }

  return {
    platformName,
    platformUrl: normalizedUrl,
    contact,
  };
}

export function buildFeishuFeedbackPayload(
  feedback: NormalizedPlatformFeedback,
  sourceLabel = 'DueFlow Desktop',
  now: Date = new Date()
) {
  const timeText = now.toLocaleString('zh-CN', {
    hour12: false,
    timeZone: 'Asia/Shanghai',
  });
  return {
    msg_type: 'post',
    content: {
      post: {
        zh_cn: {
          title: 'DueFlow 新平台接入需求反馈',
          content: [
            [
              { tag: 'text', text: '平台名称：' },
              { tag: 'text', text: feedback.platformName },
            ],
            [
              { tag: 'text', text: '平台网址：' },
              { tag: 'a', text: feedback.platformUrl, href: feedback.platformUrl },
            ],
            [
              { tag: 'text', text: '联系方式：' },
              { tag: 'text', text: feedback.contact },
            ],
            [
              { tag: 'text', text: '提交时间：' },
              { tag: 'text', text: `${timeText}（${sourceLabel}）` },
            ],
          ],
        },
      },
    },
  };
}

export async function submitPlatformFeedbackToFeishu(
  input: PlatformRequestFeedback,
  options?: {
    webhookUrl?: string;
    sourceLabel?: string;
    fetchImpl?: typeof fetch;
    now?: Date;
  }
): Promise<{ ok: true; message: string }> {
  const normalized = normalizePlatformFeedback(input);
  const webhookUrl = options?.webhookUrl || DEFAULT_FEISHU_FEEDBACK_WEBHOOK;
  const fetchFn = options?.fetchImpl ?? fetch;
  const payload = buildFeishuFeedbackPayload(
    normalized,
    options?.sourceLabel ?? 'DueFlow',
    options?.now
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: { code?: number; StatusCode?: number; msg?: string; StatusMessage?: string } | null =
      null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // ignore non-JSON
    }
    const okCode = parsed && (parsed.code === 0 || parsed.StatusCode === 0);
    if (!res.ok || (parsed && !okCode)) {
      const reason = parsed?.msg || parsed?.StatusMessage || `HTTP ${res.status}`;
      throw new Error(`推送失败：${reason}`);
    }
    return { ok: true, message: '已提交反馈，感谢建议' };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('推送超时，请检查网络连接后重试');
    }
    throw err instanceof Error ? err : new Error('反馈提交失败，请稍后重试');
  } finally {
    clearTimeout(timer);
  }
}
