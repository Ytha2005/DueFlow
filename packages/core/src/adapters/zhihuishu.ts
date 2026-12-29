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

interface ZhsUserResp {
  code?: number;
  data?: {
    realName?: string;
    username?: string;
    account?: string;
    uuid?: string;
    userId?: string | number;
    headPicUrl?: string;
  };
  result?: {
    realName?: string;
    username?: string;
    account?: string;
    uuid?: string;
    userId?: string | number;
    headPicUrl?: string;
  };
}

interface ZhsIsLoginResp {
  status?: number;
  rt?: boolean;
}

interface ZhsCasInfo {
  uuid?: string;
  realName?: string;
  username?: string;
}

interface ZhsCourseDto {
  recruitId?: string | number;
  courseId?: string | number;
  id?: string | number;
  courseName?: string;
  name?: string;
  teacherName?: string;
  masterName?: string;
  secret?: string;
}

interface ZhsCourseResp {
  code?: number;
  result?: {
    courseOpenDtos?: ZhsCourseDto[];
  };
}

interface ZhsAidedCourseResp {
  code?: number;
  status?: number | string;
  result?: ZhsCourseDto[] | { list?: ZhsCourseDto[]; courseList?: ZhsCourseDto[] };
  rt?: ZhsCourseDto[] | { list?: ZhsCourseDto[]; courseList?: ZhsCourseDto[] };
}

interface ZhsReminderItem {
  id?: string | number;
  examId?: string | number;
  homeworkId?: string | number;
  stuExamId?: string | number;
  courseId?: string | number;
  recruitId?: string | number;
  courseName?: string;
  name?: string;
  examName?: string;
  title?: string;
  type?: number | string;
  status?: number | string;
  state?: number | string;
  score?: string | number;
  totalScore?: string | number;
  paperType?: number | string;
  startTime?: string | number;
  endTime?: string | number;
  endDate?: string | number;
  deadline?: string | number;
  isFinish?: boolean | number;
  isSubmit?: boolean | number;
  noCommitHomeworkNum?: number;
  description?: string;
  url?: string;
}

interface ZhsTaskResp {
  code?: number | string;
  status?: number | string;
  rt?:
    | ZhsReminderItem[]
    | {
        next?: number;
        data?: ZhsReminderItem[];
        list?: ZhsReminderItem[];
        homeworkList?: ZhsReminderItem[];
        studentHomeworkList?: ZhsReminderItem[];
        studentExamList?: ZhsReminderItem[];
      };
  result?:
    | ZhsReminderItem[]
    | {
        data?: ZhsReminderItem[];
        list?: ZhsReminderItem[];
        homeworkList?: ZhsReminderItem[];
        studentHomeworkList?: ZhsReminderItem[];
      };
  data?:
    | ZhsReminderItem[]
    | {
        list?: ZhsReminderItem[];
        homeworkList?: ZhsReminderItem[];
        studentHomeworkList?: ZhsReminderItem[];
      };
}

async function getCasInfo(client: HttpClient): Promise<ZhsCasInfo | null> {
  const raw =
    (await client.getCookieValue?.('https://www.zhihuishu.com', 'CASLOGC')) ||
    (await client.getCookieValue?.('https://onlineweb.zhihuishu.com', 'CASLOGC'));
  if (!raw) return null;
  const decoded = (() => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  })();
  return safeJsonParse<ZhsCasInfo>(decoded);
}

function extractItems(json: ZhsTaskResp | null): ZhsReminderItem[] {
  if (!json) return [];
  if (Array.isArray(json.rt)) return json.rt;
  if (json.rt && typeof json.rt === 'object') {
    if (Array.isArray(json.rt.studentHomeworkList)) return json.rt.studentHomeworkList;
    if (Array.isArray(json.rt.homeworkList)) return json.rt.homeworkList;
    if (Array.isArray(json.rt.studentExamList)) return json.rt.studentExamList;
    if (Array.isArray(json.rt.list)) return json.rt.list;
    if (Array.isArray(json.rt.data)) return json.rt.data;
  }
  if (Array.isArray(json.result)) return json.result;
  if (json.result && typeof json.result === 'object') {
    if (Array.isArray(json.result.studentHomeworkList)) return json.result.studentHomeworkList;
    if (Array.isArray(json.result.homeworkList)) return json.result.homeworkList;
    if (Array.isArray(json.result.list)) return json.result.list;
    if (Array.isArray(json.result.data)) return json.result.data;
  }
  if (Array.isArray(json.data)) return json.data;
  if (json.data && typeof json.data === 'object') {
    if (Array.isArray(json.data.studentHomeworkList)) return json.data.studentHomeworkList;
    if (Array.isArray(json.data.homeworkList)) return json.data.homeworkList;
    if (Array.isArray(json.data.list)) return json.data.list;
  }
  return [];
}

function buildHiexamHomeworkUrl(item: ZhsReminderItem): string {
  const id = String(item.id ?? item.homeworkId ?? item.examId ?? '');
  const courseId = String(item.courseId ?? '');
  if (!id || !courseId) return 'https://onlineweb.zhihuishu.com/onlinestuh5';
  const paperType = Number(item.paperType ?? 1);
  const status = Number(item.status ?? 0);
  if (paperType === 1) {
    return status === 4
      ? `https://hiexam.zhihuishu.com/atHomeworkExam/stu/homeworkQ/doHomeWorknew/${id}/doHomeWorknew/6/7/${courseId}?formFlag=1`
      : `https://hiexam.zhihuishu.com/atHomeworkExam/stu/homeworkQ/exerciseList/${id}/exerciseList/6/6/${courseId}?formFlag=1`;
  }
  return status === 4
    ? `https://hiexam.zhihuishu.com/atHomeworkExam/stu/homeworkQ/homeworkDetail/${id}/doHomeWork/2/1/${courseId}?formFlag=1`
    : `https://hiexam.zhihuishu.com/atHomeworkExam/stu/homeworkQ/homeworkDetail/${id}/doHomeWork/1/1/${courseId}?formFlag=1`;
}

async function fetchZhsUserInfo(
  client: HttpClient,
  cas: ZhsCasInfo | null
): Promise<LoginCheckResult | null> {
  const res = await client.request(
    `${PLATFORM_ENDPOINTS.zhihuishu.userInfo}?time=${Date.now()}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Referer: 'https://onlineweb.zhihuishu.com/',
      },
    }
  );
  assertHttpNotRateLimitedOrAuthExpired(res, PLATFORM_ENDPOINTS.zhihuishu.loginRedirectMarkers);
  const json = safeJsonParse<ZhsUserResp>(res.text);
  const user = json?.result ?? json?.data;
  // Zhihuishu's getLoginUserInfo returns { code: 200, result: { realName, headPicUrl, ... } }
  // often WITHOUT uuid/userId (uuid lives in the CASLOGC cookie).
  const hasUserObject =
    Boolean(user && typeof user === 'object') &&
    Boolean(
      user?.uuid ||
        user?.userId ||
        user?.realName ||
        user?.username ||
        user?.account ||
        user?.headPicUrl ||
        cas?.uuid
    );
  if (json && (json.code === 200 || json.code === 0) && hasUserObject) {
    return {
      loggedIn: true,
      accountName:
        user?.realName || user?.username || user?.account || cas?.realName || cas?.username || '智慧树账号',
    };
  }
  return null;
}

export const zhihuishuAdapter: PlatformAdapter = {
  meta: PLATFORM_META.zhihuishu,

  getLoginUrl() {
    return PLATFORM_META.zhihuishu.loginUrl;
  },

  async checkLogin(client: HttpClient): Promise<LoginCheckResult> {
    try {
      const cas = await getCasInfo(client);
      const direct = await fetchZhsUserInfo(client, cas);
      if (direct) return direct;

      // Silent CAS SSO renewal: if onlineservice-api's short-lived SESSION expired while
      // the CAS master ticket (CASTGC) is still alive, verify via user.zhihuishu.com/isLogin
      // and traverse passport.zhihuishu.com/login?service=... to mint a fresh SESSION cookie.
      const castgc = await client.getCookieValue?.('https://www.zhihuishu.com', 'CASTGC');
      if (cas?.uuid || castgc) {
        try {
          const isLoginRes = await client.request(PLATFORM_ENDPOINTS.zhihuishu.isLogin, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Referer: 'https://login.zhihuishu.com/',
            },
          });
          const isLoginJson = safeJsonParse<ZhsIsLoginResp>(isLoginRes.text);
          if (isLoginJson?.rt === true) {
            await client
              .request(PLATFORM_ENDPOINTS.zhihuishu.passportSsoRefresh, {
                method: 'GET',
                headers: { Referer: 'https://login.zhihuishu.com/' },
              })
              .catch(() => {});
            const refreshed = await fetchZhsUserInfo(client, cas).catch(() => null);
            if (refreshed) return refreshed;
            return {
              loggedIn: true,
              accountName: cas?.realName || cas?.username || '智慧树账号',
            };
          }
        } catch {
          // ignore fallback error
        }
      }

      return { loggedIn: false, reason: '智慧树未登录或 CAS 票据已失效' };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return { loggedIn: false, reason: normalized.message, errorCode: normalized.code };
    }
  },

  async keepAlive(client: HttpClient, options?: SyncOptions): Promise<LoginCheckResult> {
    // Touch CAS isLogin first to reset CASTGC's server-side sliding idle timeout,
    // then run checkLogin to keep onlineservice-api's SESSION warm (or silently renew it via CAS).
    try {
      await client.request(PLATFORM_ENDPOINTS.zhihuishu.isLogin, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Referer: 'https://login.zhihuishu.com/',
        },
      });
    } catch {
      // non-fatal, proceed to checkLogin
    }
    return this.checkLogin(client, options);
  },

  async sync(client: HttpClient, options?: SyncOptions): Promise<AdapterSyncResult> {
    const now = options?.now ?? new Date();
    const syncedAt = now.toISOString();

    try {
      const check = await this.checkLogin(client, options);
      if (!check.loggedIn) {
        throw new AdapterError(
          check.errorCode ?? 'AUTH_EXPIRED',
          check.reason || '智慧树会话已失效，请重新登录。'
        );
      }

      const cas = await getCasInfo(client);
      const uuid = cas?.uuid ?? '';
      const dateStr = now.toString();

      const coursesMap = new Map<string, CourseItem>();
      const tasksMap = new Map<string, TaskItem>();

      const registerCourse = (
        rawId: string,
        name: string,
        teacher?: string,
        url?: string
      ): string => {
        const courseId = buildCourseId('zhihuishu', rawId);
        if (!coursesMap.has(courseId)) {
          coursesMap.set(courseId, {
            id: courseId,
            externalId: rawId,
            platform: 'zhihuishu',
            name: stripHtml(name) || '未命名智慧树课程',
            teacher: teacher ? stripHtml(teacher) : undefined,
            url: url || 'https://onlineweb.zhihuishu.com/onlinestuh5',
            resources: [],
            syncedAt,
          });
        }
        return courseId;
      };

      const upsertTask = (task: TaskItem) => {
        if (!tasksMap.has(task.externalId)) {
          tasksMap.set(task.externalId, task);
        }
      };

      // 1. Share courses (共享课) via onlineservice-api gateway/t/v1
      let shareCourses: ZhsCourseDto[] = [];
      let shareCourseEndpointSucceeded = false;
      try {
        const payload = { status: 0, pageNo: 1, pageSize: 50, uuid, date: dateStr };
        const signed = client.signZhihuishuGateway
          ? await client.signZhihuishuGateway(13, payload)
          : null;
        const body = signed
          ? `secretStr=${encodeURIComponent(signed.secretStr)}&date=${signed.date}`
          : 'status=0&pageNo=1&pageSize=50';
        const courseRes = await client.request(PLATFORM_ENDPOINTS.zhihuishu.courseList, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
            Referer: 'https://onlinestuh5.zhihuishu.com/',
          },
          body,
        });
        assertHttpNotRateLimitedOrAuthExpired(
          courseRes,
          PLATFORM_ENDPOINTS.zhihuishu.loginRedirectMarkers
        );
        const courseJson = safeJsonParse<ZhsCourseResp>(courseRes.text);
        if (Array.isArray(courseJson?.result?.courseOpenDtos)) {
          shareCourses = courseJson.result.courseOpenDtos;
          shareCourseEndpointSucceeded = true;
        }
      } catch (err) {
        if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED' && !client.signZhihuishuGateway) {
          throw err;
        }
      }

      for (const c of shareCourses) {
        const recruitId = String(c.recruitId ?? c.courseId ?? '');
        if (!recruitId) continue;
        const courseName = stripHtml(c.courseName || '未命名智慧树课程');
        const courseUrl = `https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=${encodeURIComponent(c.secret || recruitId)}`;
        const courseId = registerCourse(recruitId, courseName, c.teacherName, courseUrl);

        // Per-course homeworks (strictly homework only, no exams):
        // Official studentexam-api: pageNum is 0-indexed; flag=1 = 未上交 (unsubmitted), flag=2 = 已上交 (submitted)
        try {
          const parsedItems: Array<{ item: ZhsReminderItem; fromFlag?: number }> = [];
          if (client.signZhihuishuGateway) {
            for (const flag of [1, 2]) {
              let pageNum = 0;
              while (pageNum < 5) {
                const hwPayload = {
                  recruitId: c.recruitId ?? recruitId,
                  courseId: c.courseId ?? recruitId,
                  flag,
                  pageNum,
                  pageSize: 100,
                };
                const signedHw = await client.signZhihuishuGateway(3, hwPayload);
                if (!signedHw) break;
                const doPost = () =>
                  client.request(PLATFORM_ENDPOINTS.zhihuishu.studentHomework, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                      Accept: 'application/json',
                      Referer: 'https://onlineexamh5new.zhihuishu.com/',
                    },
                    body: `secretStr=${encodeURIComponent(signedHw.secretStr)}`,
                  });
                let hwRes = await doPost();
                // First request to studentexam-api redirects through CAS to establish its session cookie,
                // converting POST -> GET and returning code 500 "aes加密参数异常". Retry POST once.
                if (hwRes.text.includes('aes') || safeJsonParse<ZhsTaskResp>(hwRes.text)?.code === 500) {
                  hwRes = await doPost();
                }
                assertHttpNotRateLimitedOrAuthExpired(
                  hwRes,
                  PLATFORM_ENDPOINTS.zhihuishu.loginRedirectMarkers
                );
                const json = safeJsonParse<ZhsTaskResp>(hwRes.text);
                const pageItems = extractItems(json);
                for (const item of pageItems) {
                  parsedItems.push({ item, fromFlag: flag });
                }
                const nextPage =
                  json?.rt && !Array.isArray(json.rt) && typeof json.rt.next === 'number'
                    ? json.rt.next
                    : -1;
                if (nextPage > pageNum && pageItems.length > 0) {
                  pageNum = nextPage;
                } else {
                  break;
                }
              }
            }
          } else {
            const hwRes = await client.request(PLATFORM_ENDPOINTS.zhihuishu.homeworkList, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Accept: 'application/json',
              },
              body: `recruitId=${encodeURIComponent(recruitId)}&page=1&pageSize=50`,
            });
            assertHttpNotRateLimitedOrAuthExpired(
              hwRes,
              PLATFORM_ENDPOINTS.zhihuishu.loginRedirectMarkers
            );
            const json = safeJsonParse<ZhsTaskResp>(hwRes.text);
            for (const item of extractItems(json)) {
              parsedItems.push({ item });
            }
          }

          for (const { item, fromFlag } of parsedItems) {
            const title = stripHtml(item.title || item.examName || item.name || '');
            if (!title || /期末考试|期中考试/.test(title)) continue;
            const rawId = String(item.homeworkId ?? item.examId ?? item.stuExamId ?? item.id ?? '');
            if (!rawId) continue;
            const externalId = `homework-${recruitId}-${rawId}`;
            const remoteCompleted =
              fromFlag === 2 ||
              (fromFlag !== 1 &&
                (item.isFinish === true ||
                  item.isFinish === 1 ||
                  item.isSubmit === true ||
                  item.isSubmit === 1 ||
                  Number(item.state) === 4 ||
                  item.status === 1 ||
                  item.status === '已完成' ||
                  item.status === '已提交'));
            const scoreDesc =
              remoteCompleted && item.score !== undefined && item.totalScore !== undefined
                ? `智慧树已提交（${item.score}/${item.totalScore}）`
                : remoteCompleted
                  ? '智慧树状态：已提交'
                  : '智慧树状态：未提交';
            upsertTask({
              id: buildTaskId('zhihuishu', externalId),
              externalId,
              platform: 'zhihuishu',
              courseId,
              courseName,
              title,
              type: 'homework',
              dueAt: parseDateFlexible(item.endTime ?? item.endDate ?? item.deadline, now),
              remoteCompleted,
              completed: remoteCompleted,
              pinned: false,
              note: '',
              url: item.url || courseUrl,
              description: stripHtml(item.description) || scoreDesc,
              syncedAt,
              updatedAt: syncedAt,
            });
          }
        } catch (innerErr) {
          if (innerErr instanceof AdapterError && innerErr.code === 'AUTH_EXPIRED') {
            throw innerErr;
          }
        }
      }

      // 2. Aided / flipped campus courses (校内课 / 翻转课 — no secretStr required)
      if (uuid) {
        try {
          const aidedUrl = `${PLATFORM_ENDPOINTS.zhihuishu.aidedCourseList}?uuid=${encodeURIComponent(uuid)}&date=${encodeURIComponent(dateStr)}`;
          const aidedRes = await client.request(aidedUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Referer: 'https://onlinestuh5.zhihuishu.com/',
            },
          });
          const aidedJson = safeJsonParse<ZhsAidedCourseResp>(aidedRes.text);
          const aidedList = Array.isArray(aidedJson?.result)
            ? aidedJson.result
            : Array.isArray(aidedJson?.rt)
              ? aidedJson.rt
              : (aidedJson?.result as { list?: ZhsCourseDto[]; courseList?: ZhsCourseDto[] })?.list ??
                (aidedJson?.result as { courseList?: ZhsCourseDto[] })?.courseList ??
                (aidedJson?.rt as { list?: ZhsCourseDto[]; courseList?: ZhsCourseDto[] })?.list ??
                [];
          for (const c of aidedList) {
            const cid = String(c.courseId ?? c.recruitId ?? c.id ?? '');
            const cname = stripHtml(c.courseName || c.name || '');
            if (!cid || !cname) continue;
            registerCourse(
              cid,
              cname,
              c.teacherName || c.masterName,
              `https://onlineweb.zhihuishu.com/onlinestuh5`
            );
          }
        } catch {
          // non-fatal
        }
      }

      // 3. Global unsubmitted share-course homeworks (平时测试/作业 — type === 1 only, skip exams)
      if (client.signZhihuishuGateway) {
        try {
          const signed = await client.signZhihuishuGateway(13, { uuid, date: dateStr });
          if (signed) {
            const noCommitUrl = `${PLATFORM_ENDPOINTS.zhihuishu.noCommitExam}?secretStr=${encodeURIComponent(signed.secretStr)}&date=${signed.date}`;
            const ncRes = await client.request(noCommitUrl, {
              method: 'GET',
              headers: {
                Accept: 'application/json',
                Referer: 'https://onlinestuh5.zhihuishu.com/',
              },
            });
            const ncJson = safeJsonParse<ZhsTaskResp>(ncRes.text);
            for (const item of extractItems(ncJson)) {
              // Strictly homework/regular test (type === 1); skip final exams (type === 2)
              if (Number(item.type) !== 1) continue;
              const title = stripHtml(item.examName || item.title || item.name || '');
              if (!title || /期末考试|期中考试/.test(title)) continue;
              const rawCourseId = String(item.recruitId ?? item.courseId ?? 'share');
              const courseName = stripHtml(item.courseName || '智慧树共享课');
              const courseId = registerCourse(rawCourseId, courseName);
              const rawId = String(item.examId ?? item.homeworkId ?? item.id ?? title);
              const externalId = `homework-${rawCourseId}-${rawId}`;
              upsertTask({
                id: buildTaskId('zhihuishu', externalId),
                externalId,
                platform: 'zhihuishu',
                courseId,
                courseName,
                title:
                  item.noCommitHomeworkNum && item.noCommitHomeworkNum > 1
                    ? `${title} 等 ${item.noCommitHomeworkNum} 项`
                    : title,
                type: 'homework',
                dueAt: parseDateFlexible(item.endDate ?? item.endTime ?? item.deadline, now),
                remoteCompleted: false,
                completed: false,
                pinned: false,
                note: '',
                url: `https://onlineweb.zhihuishu.com/onlinestuh5`,
                description: '',
                syncedAt,
                updatedAt: syncedAt,
              });
            }
          }
        } catch {
          // non-fatal
        }
      }

      // 4. Global campus/flipped unsubmitted homework reminders (hike-examstu — NO secretStr required)
      if (uuid) {
        try {
          const remUrl = `${PLATFORM_ENDPOINTS.zhihuishu.importantReminder}?uuid=${encodeURIComponent(uuid)}&date=${encodeURIComponent(dateStr)}`;
          const remRes = await client.request(remUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Referer: 'https://onlinestuh5.zhihuishu.com/',
            },
          });
          if (!remRes.text.includes('passport.zhihuishu.com/login')) {
            const remJson = safeJsonParse<ZhsTaskResp>(remRes.text);
            for (const item of extractItems(remJson)) {
              // Strictly type === 1 (作业); skip type === 2 (考试) and type === 3 (虚仿实验)
              if (Number(item.type) !== 1) continue;
              const title = stripHtml(item.name || item.examName || item.title || '');
              const rawId = String(item.id ?? item.homeworkId ?? item.examId ?? '');
              if (!rawId || !title) continue;
              const rawCourseId = String(item.courseId ?? item.recruitId ?? 'hike');
              const courseName = stripHtml(item.courseName || '智慧树课程');
              const courseId = registerCourse(rawCourseId, courseName);
              const externalId = `hike-hw-${rawCourseId}-${rawId}`;
              upsertTask({
                id: buildTaskId('zhihuishu', externalId),
                externalId,
                platform: 'zhihuishu',
                courseId,
                courseName,
                title,
                type: 'homework',
                dueAt: parseDateFlexible(item.endTime ?? item.endDate ?? item.deadline, now),
                remoteCompleted: false,
                completed: false,
                pinned: false,
                note: '',
                url: buildHiexamHomeworkUrl(item),
                description: '',
                syncedAt,
                updatedAt: syncedAt,
              });
            }
          }
        } catch {
          // non-fatal
        }
      }

      if (!shareCourseEndpointSucceeded && coursesMap.size === 0 && tasksMap.size === 0 && !uuid) {
        throw new AdapterError('PARSE_CHANGED', '智慧树课程接口响应格式异常，请稍后重试。');
      }

      return {
        platform: 'zhihuishu',
        ok: true,
        courses: Array.from(coursesMap.values()),
        tasks: Array.from(tasksMap.values()),
        accountName: check.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'zhihuishu',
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
