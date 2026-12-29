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

interface UnipusUserResp {
  code?: number | string;
  success?: boolean;
  value?: {
    userInfo?: {
      ssoId?: string;
      appUserId?: string;
      name?: string;
      code?: string;
      phone?: string;
      schName?: string;
    };
  };
  data?: {
    id?: string | number;
    userId?: string | number;
    openId?: string;
    openid?: string;
    realName?: string;
    name?: string;
    username?: string;
    nickName?: string;
  };
  rs?: {
    fullname?: string;
    username?: string;
    openId?: string;
  };
}

interface UnipusCourseResource {
  id?: string | number;
  resourceId?: string;
  instanceId?: string;
  strategyId?: string | number;
  name?: string;
}

interface UnipusCourseRaw {
  id?: string | number;
  schCourseId?: string | number;
  courseId?: string | number;
  instanceId?: string | number;
  tutorialId?: string | number;
  strategyId?: string | number;
  classId?: string | number;
  courseName?: string;
  name?: string;
  title?: string;
  teacherName?: string;
  archived?: boolean;
  courseResourceList?: UnipusCourseResource[];
  url?: string;
}

interface UnipusCourseListResp {
  code?: number | string;
  success?: boolean;
  value?: {
    courseList?: UnipusCourseRaw[];
  };
  data?:
    | UnipusCourseRaw[]
    | {
        list?: UnipusCourseRaw[];
        courses?: UnipusCourseRaw[];
        courseList?: UnipusCourseRaw[];
        records?: UnipusCourseRaw[];
      };
  courses?: UnipusCourseRaw[];
}

interface UnipusWorkItem {
  id?: string | number;
  homeworkId?: string | number;
  taskId?: string | number;
  unitId?: string | number;
  courseId?: string | number;
  courseName?: string;
  name?: string;
  title?: string;
  unitName?: string;
  caption?: string;
  workType?: number | string;
  versionId?: string | number;
  teacherName?: string;
  endTime?: string | number | null;
  workEndTime?: string | number | null;
  studyEndTime?: string | number | null;
  dueTime?: string | number | null;
  deadline?: string | number | null;
  submitStatus?: number | string;
  rateStatus?: number | string;
  finishStatus?: number | string | boolean;
  isFinished?: boolean | number;
  isSubmit?: boolean | number;
  status?: number | string;
  score?: number | string | null;
  totalPoints?: number | string | null;
  url?: string;
  description?: string;
}

interface UnipusWorkListResp {
  code?: number | string;
  success?: boolean;
  value?: {
    total?: number;
    dataList?: UnipusWorkItem[];
    courseUnitStrategyList?: UnipusWorkItem[];
  };
  data?:
    | UnipusWorkItem[]
    | {
        list?: UnipusWorkItem[];
        dataList?: UnipusWorkItem[];
        records?: UnipusWorkItem[];
        tasks?: UnipusWorkItem[];
        units?: UnipusWorkItem[];
      };
}

function decodeOpenIdFromJwt(jwt: string): string {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return '';
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const jsonStr =
      typeof atob === 'function'
        ? atob(b64 + pad)
        : Buffer.from(b64 + pad, 'base64').toString('utf8');
    const payload = JSON.parse(jsonStr) as { openId?: string; openid?: string; sub?: string };
    return String(payload.openId ?? payload.openid ?? '');
  } catch {
    return '';
  }
}

async function getUnipusAuth(
  client: HttpClient
): Promise<{ jwt: string; openid: string }> {
  const jwt =
    (await client.getCookieValue?.(
      'https://ucloud.unipus.cn',
      PLATFORM_ENDPOINTS.unipus.jwtCookieName
    )) ||
    (await client.getCookieValue?.('https://uai.unipus.cn', 'jwt')) ||
    (await client.getCookieValue?.('https://ucloud.unipus.cn', 'token')) ||
    '';
  const openid =
    (await client.getCookieValue?.(
      'https://ucloud.unipus.cn',
      PLATFORM_ENDPOINTS.unipus.openidCookieName
    )) ||
    decodeOpenIdFromJwt(jwt) ||
    (await client.getCookieValue?.('https://u.unipus.cn', 'openid')) ||
    '';
  return { jwt, openid };
}

function buildUaiHeaders(jwt: string, openid?: string, appId = '39'): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'u-platform': '2',
    'u-app-id': appId,
    Referer: 'https://ucloud.unipus.cn/',
  };
  if (jwt) headers.Authorization = jwt;
  if (openid) headers['u-openid'] = openid;
  return headers;
}

function isExamTitle(title: string): boolean {
  return /期末考试|期中考试|在线考试|测试考试|模拟考试|定级测/.test(title);
}

function isApiSuccess(json: { code?: number | string; success?: boolean } | null): boolean {
  if (!json) return false;
  return (
    json.code === 1 ||
    json.code === '1' ||
    json.code === 0 ||
    json.code === '0' ||
    json.code === 200 ||
    json.success === true
  );
}

function extractCourses(json: UnipusCourseListResp | null): UnipusCourseRaw[] {
  if (!json) return [];
  if (Array.isArray(json.value?.courseList)) return json.value.courseList;
  if (Array.isArray(json.data)) return json.data;
  if (json.data && typeof json.data === 'object') {
    if (Array.isArray(json.data.courseList)) return json.data.courseList;
    if (Array.isArray(json.data.list)) return json.data.list;
    if (Array.isArray(json.data.courses)) return json.data.courses;
    if (Array.isArray(json.data.records)) return json.data.records;
  }
  if (Array.isArray(json.courses)) return json.courses;
  return [];
}

function extractWorkItems(json: UnipusWorkListResp | null): UnipusWorkItem[] {
  if (!json) return [];
  if (Array.isArray(json.value?.dataList)) return json.value.dataList;
  if (Array.isArray(json.value?.courseUnitStrategyList)) return json.value.courseUnitStrategyList;
  if (!json.data) return [];
  if (Array.isArray(json.data)) return json.data;
  if (Array.isArray(json.data.dataList)) return json.data.dataList;
  if (Array.isArray(json.data.list)) return json.data.list;
  if (Array.isArray(json.data.records)) return json.data.records;
  if (Array.isArray(json.data.tasks)) return json.data.tasks;
  if (Array.isArray(json.data.units)) return json.data.units;
  return [];
}

function isUnipusTaskCompleted(item: UnipusWorkItem, fromTabStatus?: number): boolean {
  if (fromTabStatus === 1 || fromTabStatus === 2) {
    return item.submitStatus !== 0 && item.submitStatus !== '0';
  }
  return (
    Number(item.submitStatus) === 2 ||
    item.isFinished === true ||
    item.isFinished === 1 ||
    item.isSubmit === true ||
    item.isSubmit === 1 ||
    item.finishStatus === true ||
    item.finishStatus === 1 ||
    item.finishStatus === 2 ||
    item.finishStatus === '1' ||
    item.finishStatus === '2' ||
    item.finishStatus === 'FINISHED' ||
    item.status === 2 ||
    item.status === '已完成' ||
    item.status === '已提交'
  );
}

function buildHomeworkUrl(
  item: UnipusWorkItem,
  fallbackUrl: string,
  remoteCompleted: boolean
): string {
  if (item.url) return item.url;
  if (remoteCompleted) return 'https://ucloud.unipus.cn/app/homework/my-homework';
  const id = item.id ?? item.homeworkId;
  if (!id) return fallbackUrl;
  const name = encodeURIComponent(stripHtml(item.name || item.title || '作业'));
  const workType = encodeURIComponent(String(item.workType || 1));
  const versionId = item.versionId !== undefined ? encodeURIComponent(String(item.versionId)) : '';
  return `https://ucloud.unipus.cn/app/homework/my-homework/do/${encodeURIComponent(String(id))}?name=${name}&workType=${workType}&versionId=${versionId}&from=home&umsiv=0`;
}

export const unipusAdapter: PlatformAdapter = {
  meta: PLATFORM_META.unipus,

  getLoginUrl() {
    return PLATFORM_META.unipus.loginUrl;
  },

  async checkLogin(client: HttpClient): Promise<LoginCheckResult> {
    try {
      const { jwt, openid } = await getUnipusAuth(client);

      // 1. Primary path: U校园 5.0 / AI (uai.unipus.cn) with JWT + u-platform=2 + u-app-id=39
      if (jwt) {
        const res = await client.request(PLATFORM_ENDPOINTS.unipus.uaiUserInfo, {
          method: 'GET',
          headers: buildUaiHeaders(jwt, openid, '39'),
        });
        assertHttpNotRateLimitedOrAuthExpired(res, ['sso.unipus.cn/sso/login']);
        const json = safeJsonParse<UnipusUserResp>(res.text);
        if (isApiSuccess(json)) {
          const vUser = json?.value?.userInfo;
          const dUser = json?.data;
          const name =
            vUser?.name ||
            dUser?.realName ||
            dUser?.name ||
            dUser?.nickName ||
            dUser?.username;
          const uid =
            vUser?.ssoId ||
            vUser?.appUserId ||
            vUser?.code ||
            dUser?.id ||
            dUser?.userId ||
            dUser?.openId ||
            dUser?.openid;
          if (uid || name) {
            return {
              loggedIn: true,
              accountName: name || 'U校园用户',
            };
          }
        }
      }

      // 2. Fallback path: Classic U校园 (u.unipus.cn)
      const classicRes = await client.request(PLATFORM_ENDPOINTS.unipus.classicUserInfo, {
        method: 'GET',
        headers: { Accept: 'application/json', Referer: 'https://u.unipus.cn/' },
      });
      if (classicRes.ok && !classicRes.url.includes('sso.unipus.cn')) {
        const cJson = safeJsonParse<UnipusUserResp>(classicRes.text);
        const name =
          cJson?.rs?.fullname ||
          cJson?.rs?.username ||
          cJson?.data?.realName ||
          cJson?.data?.name;
        const uid = cJson?.rs?.openId || cJson?.data?.openId || cJson?.data?.id;
        if (uid || name) {
          return {
            loggedIn: true,
            accountName: name || 'U校园用户',
          };
        }
      }

      return { loggedIn: false, reason: 'U校园未登录或会话已过期' };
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
          check.reason || 'U校园会话已过期，请重新登录。'
        );
      }

      const { jwt, openid } = await getUnipusAuth(client);
      const uaiHeaders = buildUaiHeaders(jwt, openid, '39');
      const hwHeaders = buildUaiHeaders(jwt, openid, '34');
      const coursesMap = new Map<string, CourseItem>();
      const aliasToCourseId = new Map<string, string>();
      const tasksMap = new Map<string, TaskItem>();

      const registerCourse = (
        rawId: string,
        name: string,
        teacher?: string,
        url?: string,
        schCourseId?: string
      ): string => {
        const cleanName = stripHtml(name) || '未命名 U校园课程';
        const existingId =
          aliasToCourseId.get(`id:${rawId}`) ||
          (schCourseId ? aliasToCourseId.get(`sch:${schCourseId}`) : undefined) ||
          aliasToCourseId.get(`name:${cleanName}`);
        if (existingId && coursesMap.has(existingId)) {
          aliasToCourseId.set(`id:${rawId}`, existingId);
          if (schCourseId) aliasToCourseId.set(`sch:${schCourseId}`, existingId);
          return existingId;
        }
        const courseId = buildCourseId('unipus', rawId);
        if (!coursesMap.has(courseId)) {
          coursesMap.set(courseId, {
            id: courseId,
            externalId: rawId,
            platform: 'unipus',
            name: cleanName,
            teacher: teacher ? stripHtml(teacher) : undefined,
            url: url || 'https://ucloud.unipus.cn/',
            resources: [],
            syncedAt,
          });
        }
        aliasToCourseId.set(`id:${rawId}`, courseId);
        aliasToCourseId.set(`name:${cleanName}`, courseId);
        if (schCourseId) aliasToCourseId.set(`sch:${schCourseId}`, courseId);
        return courseId;
      };

      let anyEndpointSucceeded = false;

      if (jwt) {
        // 1. Fetch U校园 5.0 enrolled courses
        let uaiCourses: UnipusCourseRaw[] = [];
        try {
          const courseRes = await client.request(PLATFORM_ENDPOINTS.unipus.uaiCourseList, {
            method: 'GET',
            headers: uaiHeaders,
          });
          assertHttpNotRateLimitedOrAuthExpired(courseRes, ['sso.unipus.cn/sso/login']);
          const courseJson = safeJsonParse<UnipusCourseListResp>(courseRes.text);
          if (isApiSuccess(courseJson)) {
            anyEndpointSucceeded = true;
            uaiCourses = extractCourses(courseJson);
          }
        } catch (err) {
          if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
        }

        const strategyRequests: Array<{
          rawCid: string;
          courseId: string;
          courseName: string;
          courseUrl: string;
          resItem: UnipusCourseResource;
        }> = [];

        for (const c of uaiCourses) {
          const rawCid = String(c.id ?? c.courseId ?? c.instanceId ?? '');
          if (!rawCid) continue;
          const courseName = stripHtml(c.name || c.courseName || c.title || '未命名 U校园课程');
          const courseUrl = c.url || 'https://ucloud.unipus.cn/';
          const schId = c.schCourseId !== undefined && c.schCourseId !== null ? String(c.schCourseId) : undefined;
          const courseId = registerCourse(rawCid, courseName, c.teacherName, courseUrl, schId);

          for (const resItem of c.courseResourceList ?? []) {
            if (resItem.strategyId && resItem.id) {
              strategyRequests.push({ rawCid, courseId, courseName, courseUrl, resItem });
            }
          }
        }

        // 2. Fetch textbook unit strategies & all 3 cloud homework tabs in parallel
        // hwucs status enum (verified from U校园 5.0 server): 0-待作答, 1-批阅中, 2-已批阅
        const strategyPromise = Promise.all(
          strategyRequests.map(async ({ rawCid, courseId, courseName, courseUrl, resItem }) => {
            try {
              const stRes = await client.request(PLATFORM_ENDPOINTS.unipus.uaiStudyStrategy, {
                method: 'POST',
                headers: uaiHeaders,
                body: JSON.stringify({
                  id: resItem.strategyId,
                  courseResourceId: String(resItem.id),
                }),
              });
              if (!stRes.ok) return;
              const stJson = safeJsonParse<UnipusWorkListResp>(stRes.text);
              for (const unit of extractWorkItems(stJson)) {
                if (!unit.studyEndTime) continue;
                const unitTitle = stripHtml(
                  [unit.caption, unit.unitName || unit.name].filter(Boolean).join(' ')
                );
                const unitId = String(unit.unitId ?? unit.id ?? '');
                if (!unitId || !unitTitle || isExamTitle(unitTitle)) continue;
                const externalId = `unit-${rawCid}-${unitId}`;
                if (tasksMap.has(externalId)) continue;
                const remoteCompleted = isUnipusTaskCompleted(unit);
                tasksMap.set(externalId, {
                  id: buildTaskId('unipus', externalId),
                  externalId,
                  platform: 'unipus',
                  courseId,
                  courseName,
                  title: unitTitle,
                  type: 'homework',
                  dueAt: parseDateFlexible(unit.studyEndTime, now),
                  remoteCompleted,
                  completed: remoteCompleted,
                  pinned: false,
                  note: '',
                  url: courseUrl,
                  description: remoteCompleted ? 'U校园单元：已完成' : 'U校园单元：待完成',
                  syncedAt,
                  updatedAt: syncedAt,
                });
              }
            } catch {
              // non-fatal
            }
          })
        );

        const hwTabsPromise = Promise.all(
          ([0, 1, 2] as const).map(async (tabStatus) => {
            try {
              const hwRes = await client.request(PLATFORM_ENDPOINTS.unipus.uaiHomeworkList, {
                method: 'POST',
                headers: hwHeaders,
                body: JSON.stringify({ pageNum: 1, pageSize: 50, status: tabStatus }),
              });
              assertHttpNotRateLimitedOrAuthExpired(hwRes, ['sso.unipus.cn/sso/login']);
              const hwJson = safeJsonParse<UnipusWorkListResp>(hwRes.text);
              if (!isApiSuccess(hwJson)) return;
              anyEndpointSucceeded = true;

              for (const item of extractWorkItems(hwJson)) {
                const title = stripHtml(item.name || item.title || '');
                const rawId = String(item.id ?? item.homeworkId ?? item.taskId ?? '');
                if (!rawId || !title || isExamTitle(title)) continue;

                const rawCid = String(item.courseId ?? item.courseName ?? 'homework');
                const courseName = stripHtml(item.courseName || 'U校园作业');
                const courseId = registerCourse(rawCid, courseName, item.teacherName, undefined, rawCid);
                const externalId = `hw-${rawId}`;
                if (tasksMap.has(externalId)) continue;

                const remoteCompleted = isUnipusTaskCompleted(item, tabStatus);
                const dueAt = parseDateFlexible(
                  item.endTime ?? item.workEndTime ?? item.dueTime ?? item.deadline,
                  now
                );
                const scoreText =
                  item.score !== null &&
                  item.score !== undefined &&
                  item.totalPoints !== null &&
                  item.totalPoints !== undefined
                    ? `U校园成绩：${item.score}/${item.totalPoints}`
                    : tabStatus === 1
                      ? 'U校园状态：批阅中'
                      : remoteCompleted
                        ? 'U校园状态：已提交'
                        : 'U校园状态：待作答';

                tasksMap.set(externalId, {
                  id: buildTaskId('unipus', externalId),
                  externalId,
                  platform: 'unipus',
                  courseId,
                  courseName,
                  title,
                  type: 'homework',
                  dueAt,
                  remoteCompleted,
                  completed: remoteCompleted,
                  pinned: false,
                  note: '',
                  url: buildHomeworkUrl(item, 'https://ucloud.unipus.cn/', remoteCompleted),
                  description: stripHtml(item.description) || scoreText,
                  syncedAt,
                  updatedAt: syncedAt,
                });
              }
            } catch (err) {
              if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
            }
          })
        );

        await Promise.all([strategyPromise, hwTabsPromise]);
      }

      if (!anyEndpointSucceeded && coursesMap.size === 0 && tasksMap.size === 0) {
        throw new AdapterError('PARSE_CHANGED', 'U校园接口响应格式异常，请稍后重试。');
      }

      return {
        platform: 'unipus',
        ok: true,
        courses: Array.from(coursesMap.values()),
        tasks: Array.from(tasksMap.values()),
        accountName: check.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'unipus',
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
