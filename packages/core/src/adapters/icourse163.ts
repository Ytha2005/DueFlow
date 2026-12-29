import { buildCourseId, buildTaskId } from '../merge.js';
import { PLATFORM_ENDPOINTS, PLATFORM_META } from '../platforms.js';
import type {
  AdapterSyncResult,
  CourseItem,
  HttpClient,
  LoginCheckResult,
  PlatformAdapter,
  SyncOptions,
  TaskItem,
} from '../types.js';
import {
  AdapterError,
  assertHttpNotRateLimitedOrAuthExpired,
  normalizeAdapterError,
  parseDateFlexible,
  safeJsonParse,
  stripHtml,
} from './utils.js';

interface MoocMemberResp {
  code?: number;
  result?: {
    id?: number | string;
    nickName?: string;
    loginId?: string;
  };
}

interface MoocCoursePanelItem {
  id?: number | string;
  termId?: number | string;
  shortName?: string;
  name?: string;
  schoolPanel?: { name?: string };
  termPanel?: {
    id?: number | string;
    courseId?: number | string;
    startTime?: number;
    endTime?: number;
    schoolPanel?: { name?: string };
  };
}

interface MoocCoursePanelResp {
  code?: number;
  result?: {
    result?: MoocCoursePanelItem[];
  };
}

interface MoocTestDetail {
  id?: number | string;
  type?: number;
  name?: string;
  deadline?: number | string | null;
  evaluateEnd?: number | string | null;
  usedTryCount?: number | null;
  userScore?: number | null;
  totalScore?: number | null;
  examId?: number | null;
}

interface MoocEvalItem {
  id?: number | string;
  contentId?: number | string;
  contentType?: number;
  name?: string;
  deadline?: number | string | null;
  evaluateEnd?: number | string | null;
  finished?: boolean;
  evaluated?: boolean;
  description?: string;
  test?: MoocTestDetail | null;
}

interface MoocTermResp {
  code?: number;
  result?: {
    mocTermDto?: {
      id?: number | string;
      courseName?: string;
      chapters?: Array<{
        id?: number | string;
        name?: string;
        homeworks?: MoocEvalItem[];
        quizs?: MoocEvalItem[];
      }>;
      exams?: MoocEvalItem[];
    };
  };
}

async function getCsrfKey(client: HttpClient): Promise<string> {
  return (
    (await client.getCookieValue?.(
      'https://www.icourse163.org',
      PLATFORM_ENDPOINTS.icourse163.csrfCookieName
    )) || ''
  );
}

function buildMoocHeaders(csrfKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
    Origin: 'https://www.icourse163.org',
    Referer: 'https://www.icourse163.org/',
  };
  if (csrfKey) {
    headers['edu-script-token'] = csrfKey;
  }
  return headers;
}

function parseWebUserFromHomeHtml(
  html: string
): { id: string; nickName?: string; loginId?: string } | null {
  const blockMatch = html.match(/window\.webUser\s*=\s*\{([\s\S]{0,1200}?)\};/);
  if (!blockMatch) return null;
  const block = blockMatch[1];
  const idMatch = block.match(/\bid\s*:\s*["']?(\d{4,})["']?/);
  if (!idMatch?.[1]) return null;
  const nickMatch = block.match(/\bnickName\s*:\s*["']([^"']*)["']/);
  const loginMatch = block.match(/\bloginId\s*:\s*["']([^"']*)["']/);
  return {
    id: idMatch[1],
    nickName: nickMatch?.[1]?.trim() || undefined,
    loginId: loginMatch?.[1]?.trim() || undefined,
  };
}

function isExamTitle(title: string): boolean {
  return /期末考试|期中考试|在线考试|结课考试/.test(title);
}

function formatMoocTaskTitle(chapterName: string | undefined, rawTitle: string): string {
  const title = stripHtml(rawTitle);
  const chap = stripHtml(chapterName);
  if (!chap || !title) return title;
  const isGeneric = /^(单元|章节|课后|随堂)?(作业|测验|测试|测试题|练习|习题)$/.test(title);
  if (isGeneric && !title.includes(chap)) {
    return `${chap} · ${title}`;
  }
  return title;
}

export const icourse163Adapter: PlatformAdapter = {
  meta: PLATFORM_META.icourse163,

  getLoginUrl() {
    return PLATFORM_META.icourse163.loginUrl;
  },

  async checkLogin(client: HttpClient): Promise<LoginCheckResult> {
    try {
      // 1. Primary live path: GET /home.htm simultaneously checks login via embedded `window.webUser`
      //    AND triggers `/passport/logingate/changeCookie.htm` to exchange persistent
      //    `NTES_YD_PASSPORT` + `STUDY_PERSIST` for a fresh `NTESSTUDYSI` + `STUDY_SESS`.
      let homeRes = await client.request(PLATFORM_ENDPOINTS.icourse163.homePage, {
        method: 'GET',
        headers: { Referer: 'https://www.icourse163.org/' },
      });
      let webUser = homeRes.ok ? parseWebUserFromHomeHtml(homeRes.text) : null;
      // When NTESSTUDYSI was absent, /home.htm redirects to changeCookie.htm (200 HTML with JS redirect)
      // which sets NTESSTUDYSI + STUDY_SESS; a single follow-up GET /home.htm now lands on the real page.
      if (
        !webUser &&
        homeRes.ok &&
        (homeRes.url.includes('changeCookie') ||
          homeRes.text.includes('changeCookie') ||
          Boolean(await getCsrfKey(client)))
      ) {
        homeRes = await client.request(PLATFORM_ENDPOINTS.icourse163.homePage, {
          method: 'GET',
          headers: { Referer: 'https://www.icourse163.org/' },
        });
        webUser = homeRes.ok ? parseWebUserFromHomeHtml(homeRes.text) : null;
      }
      if (webUser?.id) {
        return {
          loggedIn: true,
          accountName: webUser.nickName || webUser.loginId || 'MOOC 用户',
        };
      }

      // 2. Fallback: verify via RPC endpoint when NTESSTUDYSI cookie exists (covers mock fixtures & API-only hosts)
      const csrfKey = await getCsrfKey(client);
      if (!csrfKey) {
        return { loggedIn: false, reason: '中国大学 MOOC 未登录或会话已过期' };
      }
      const url = `${PLATFORM_ENDPOINTS.icourse163.memberInfo}?csrfKey=${encodeURIComponent(csrfKey)}`;
      const res = await client.request(url, {
        method: 'POST',
        headers: buildMoocHeaders(csrfKey),
        body: '',
      });
      assertHttpNotRateLimitedOrAuthExpired(res, ['/member/login.htm']);
      const json = safeJsonParse<MoocMemberResp>(res.text);
      if (json && json.code === 0 && json.result?.id) {
        return {
          loggedIn: true,
          accountName: json.result.nickName || json.result.loginId || 'MOOC 用户',
        };
      }

      return { loggedIn: false, reason: '中国大学 MOOC 未登录或会话已过期' };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return { loggedIn: false, reason: normalized.message, errorCode: normalized.code };
    }
  },

  async sync(client: HttpClient, options?: SyncOptions): Promise<AdapterSyncResult> {
    const now = options?.now ?? new Date();
    const syncedAt = now.toISOString();

    try {
      const check = await this.checkLogin(client, options);
      if (!check.loggedIn) {
        throw new AdapterError(
          check.errorCode ?? 'AUTH_EXPIRED',
          check.reason || '中国大学 MOOC 会话已过期，请重新登录。'
        );
      }

      let csrfKey = await getCsrfKey(client);
      if (!csrfKey) {
        await client.request('https://www.icourse163.org/', { method: 'GET' }).catch(() => {});
        csrfKey = await getCsrfKey(client);
      }
      const suffix = csrfKey ? `?csrfKey=${encodeURIComponent(csrfKey)}` : '';
      const headers = buildMoocHeaders(csrfKey);

      // Query both MOOC (courseType=1) and SPOC/campus courses (courseType=2) via courseType=0 + courseType=2
      const panelItemsByTerm = new Map<string, MoocCoursePanelItem>();
      let panelSucceeded = false;

      for (const courseType of [0, 2]) {
        try {
          const panelRes = await client.request(
            `${PLATFORM_ENDPOINTS.icourse163.coursePanel}${suffix}`,
            {
              method: 'POST',
              headers,
              body: `type=30&p=1&psize=50&courseType=${courseType}`,
            }
          );
          assertHttpNotRateLimitedOrAuthExpired(panelRes, ['/member/login.htm']);
          const panelJson = safeJsonParse<MoocCoursePanelResp>(panelRes.text);
          const list = panelJson?.result?.result;
          if (Array.isArray(list)) {
            panelSucceeded = true;
            for (const c of list) {
              const tid = String(c.termPanel?.id ?? c.termId ?? c.id ?? '');
              if (tid && !panelItemsByTerm.has(tid)) {
                panelItemsByTerm.set(tid, c);
              }
            }
          }
        } catch (err) {
          if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
        }
      }

      if (!panelSucceeded) {
        throw new AdapterError('PARSE_CHANGED', '中国大学 MOOC 课程面板接口返回异常。');
      }

      const courses: CourseItem[] = [];
      const tasksMap = new Map<string, TaskItem>();

      for (const [termId, c] of panelItemsByTerm.entries()) {
        const courseName = stripHtml(c.name || '未命名慕课');
        const courseId = buildCourseId('icourse163', termId);
        const courseSlug = c.shortName ? encodeURIComponent(c.shortName) : `tid-${termId}`;
        const learnUrl = c.shortName
          ? `https://www.icourse163.org/learn/${courseSlug}?tid=${termId}`
          : `https://www.icourse163.org/learn/tid-${termId}`;

        courses.push({
          id: courseId,
          externalId: termId,
          platform: 'icourse163',
          name: courseName,
          teacher: c.schoolPanel?.name || c.termPanel?.schoolPanel?.name,
          url: `${learnUrl}#/learn/testlist`,
          resources: [],
          syncedAt,
        });

        try {
          const termRes = await client.request(
            `${PLATFORM_ENDPOINTS.icourse163.termDetail}${suffix}`,
            {
              method: 'POST',
              headers,
              body: `termId=${encodeURIComponent(termId)}`,
            }
          );
          assertHttpNotRateLimitedOrAuthExpired(termRes, ['/member/login.htm']);
          const termJson = safeJsonParse<MoocTermResp>(termRes.text);
          const dto = termJson?.result?.mocTermDto;
          if (!dto) continue;

          const termEnded =
            typeof c.termPanel?.endTime === 'number' &&
            c.termPanel.endTime > 0 &&
            c.termPanel.endTime < now.getTime();

          // Collect chapter homeworks (subjective/discussion) + chapter unit quizs (objective homework).
          // Strictly skip dto.exams (final exams) and any item titled like a midterm/final exam.
          for (const ch of dto.chapters ?? []) {
            const entries: Array<{ item: MoocEvalItem; kind: 'hw' | 'quiz' }> = [
              ...(ch.homeworks ?? []).map((item) => ({ item, kind: 'hw' as const })),
              ...(ch.quizs ?? []).map((item) => ({ item, kind: 'quiz' as const })),
            ];

            for (const { item, kind } of entries) {
              const test = item.test ?? undefined;
              const rawTitle = item.name || test?.name || '';
              if (!rawTitle || isExamTitle(rawTitle)) continue;

              const itemId = String(item.contentId ?? test?.id ?? item.id ?? '');
              if (!itemId) continue;

              const title = formatMoocTaskTitle(ch.name, rawTitle);
              const externalId = `${kind}-${termId}-${itemId}`;
              if (tasksMap.has(externalId)) continue;

              const dueAt = parseDateFlexible(test?.deadline ?? item.deadline, now);
              const hasScore = test?.userScore !== null && test?.userScore !== undefined;
              const remoteCompleted = Boolean(
                item.finished || (test?.usedTryCount ?? 0) > 0 || hasScore
              );
              // Closed/archived past-semester MOOC terms can no longer accept submissions;
              // keep submitted history (viewable under "显示已完成"), skip unsubmitted noise.
              if (termEnded && !remoteCompleted) continue;
              const scoreDesc =
                hasScore && test?.totalScore !== null && test?.totalScore !== undefined
                  ? `MOOC 成绩：${test.userScore}/${test.totalScore}`
                  : remoteCompleted
                    ? 'MOOC 状态：已提交'
                    : 'MOOC 状态：未提交';

              tasksMap.set(externalId, {
                id: buildTaskId('icourse163', externalId),
                externalId,
                platform: 'icourse163',
                courseId,
                courseName,
                title,
                type: 'homework',
                dueAt,
                remoteCompleted,
                completed: remoteCompleted,
                pinned: false,
                note: '',
                url: `${learnUrl}#/learn/${kind === 'hw' ? 'hw' : 'quiz'}?id=${itemId}`,
                description: stripHtml(item.description) || scoreDesc,
                syncedAt,
                updatedAt: syncedAt,
              });
            }
          }
        } catch (innerErr) {
          if (innerErr instanceof AdapterError && innerErr.code === 'AUTH_EXPIRED') {
            throw innerErr;
          }
        }
      }

      return {
        platform: 'icourse163',
        ok: true,
        courses,
        tasks: Array.from(tasksMap.values()),
        accountName: check.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'icourse163',
        ok: false,
        courses: [],
        tasks: [],
        errorCode: normalized.code,
        errorMessage: normalized.message,
        syncedAt,
      };
    }
  },
};
