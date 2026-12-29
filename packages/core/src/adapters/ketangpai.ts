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
  inferTaskType,
  normalizeAdapterError,
  parseDateFlexible,
  safeJsonParse,
  stripHtml,
} from './utils.js';

interface KtpUserResp {
  code?: number;
  data?: {
    username?: string;
    name?: string;
    account?: string;
    stno?: string;
    mobile?: string;
    email?: string;
    token?: string | null;
    uid?: string | number;
    id?: string | number;
  };
}

interface KtpCourseRaw {
  id?: string | number;
  courseid?: string | number;
  coursename?: string;
  username?: string;
  semester?: string;
}

interface KtpSemesterListResp {
  code?: number;
  data?: {
    semester?: Array<{ semester?: string; term?: string | number }>;
    topcourses?: KtpCourseRaw[];
  };
}

interface KtpCourseResp {
  code?: number;
  data?: KtpCourseRaw[] | { list?: KtpCourseRaw[]; lists?: KtpCourseRaw[] };
}

interface KtpTaskItem {
  id?: string | number;
  homeworkid?: string | number;
  contentid?: string | number;
  courseid?: string | number;
  coursename?: string;
  title?: string;
  name?: string;
  description?: string;
  endtime?: string | number;
  end_time?: string | number;
  deadline?: string | number;
  mstatus?: number | string;
  status?: number | string;
  isSubmit?: number | boolean;
  is_submit?: number | boolean;
  submitStatus?: number | string;
  contenttype?: number | string;
  type?: number | string;
}

interface KtpTaskResp {
  code?: number;
  data?:
    | {
        list?: KtpTaskItem[];
        lists?: KtpTaskItem[];
      }
    | KtpTaskItem[];
}

async function buildKtpHeaders(client: HttpClient): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://www.ketangpai.com',
    Referer: 'https://www.ketangpai.com/',
  };
  const token =
    (await client.getCookieValue?.('https://www.ketangpai.com', 'token')) ||
    (await client.getCookieValue?.('https://openapiv5.ketangpai.com', 'token'));
  if (token) {
    headers.token = token;
  }
  return headers;
}

function extractKtpItems(json: KtpTaskResp | null): KtpTaskItem[] {
  if (!json?.data) return [];
  if (Array.isArray(json.data)) return json.data;
  if (Array.isArray(json.data.list)) return json.data.list;
  if (Array.isArray(json.data.lists)) return json.data.lists;
  return [];
}

function extractKtpCourses(json: KtpCourseResp | null): KtpCourseRaw[] {
  if (!json?.data) return [];
  if (Array.isArray(json.data)) return json.data;
  if (Array.isArray(json.data.list)) return json.data.list;
  if (Array.isArray(json.data.lists)) return json.data.lists;
  return [];
}

function isKtpCompleted(item: KtpTaskItem): boolean {
  return (
    item.isSubmit === true ||
    item.isSubmit === 1 ||
    item.is_submit === true ||
    item.is_submit === 1 ||
    item.mstatus === 1 ||
    item.mstatus === '1' ||
    item.submitStatus === '已交' ||
    item.submitStatus === '已批改' ||
    item.status === '已提交' ||
    item.status === '已完成'
  );
}

export const ketangpaiAdapter: PlatformAdapter = {
  meta: PLATFORM_META.ketangpai,

  getLoginUrl() {
    return PLATFORM_META.ketangpai.loginUrl;
  },

  async checkLogin(client: HttpClient): Promise<LoginCheckResult> {
    try {
      const headers = await buildKtpHeaders(client);
      if (!headers.token) {
        return { loggedIn: false, reason: '课堂派未登录' };
      }

      const endpoints = [
        PLATFORM_ENDPOINTS.ketangpai.userInfo,
        PLATFORM_ENDPOINTS.ketangpai.userInfoFallback,
      ];

      for (const endpoint of endpoints) {
        const res = await client.request(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({ reqtimestamp: Date.now() }),
        });
        assertHttpNotRateLimitedOrAuthExpired(res);
        const json = safeJsonParse<KtpUserResp>(res.text);
        const uid = json?.data?.uid ?? json?.data?.id;
        const hasIdentity = Boolean(
          json?.data?.username ||
            json?.data?.name ||
            json?.data?.account ||
            json?.data?.stno ||
            json?.data?.mobile ||
            json?.data?.email
        );
        if (json?.code === 10000 && uid && json.data?.token !== null && hasIdentity) {
          return {
            loggedIn: true,
            accountName:
              json.data?.username || json.data?.name || json.data?.account || `课堂派用户 ${uid}`,
          };
        }
      }

      return { loggedIn: false, reason: '课堂派会话已过期，请重新登录' };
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
          check.reason || '课堂派会话已过期，请重新登录。'
        );
      }

      const headers = await buildKtpHeaders(client);
      const rawCoursesMap = new Map<string, KtpCourseRaw>();

      // 1. Official v5 flow: CourseApi/semesterList -> topcourses + latest semesters -> CourseApi/semesterCourseList
      let fetchedSemesters = false;
      try {
        const semRes = await client.request(PLATFORM_ENDPOINTS.ketangpai.semesterList, {
          method: 'POST',
          headers,
          body: JSON.stringify({ isstudy: '1', search: '', reqtimestamp: Date.now() }),
        });
        assertHttpNotRateLimitedOrAuthExpired(semRes);
        const semJson = safeJsonParse<KtpSemesterListResp>(semRes.text);
        if (semJson?.code === 10000 && semJson.data) {
          fetchedSemesters = true;
          for (const c of semJson.data.topcourses ?? []) {
            const id = String(c.id ?? c.courseid ?? '');
            if (id) rawCoursesMap.set(id, c);
          }
          // Fetch latest 2 semesters to keep sync fast & relevant
          const recentSemesters = (semJson.data.semester ?? []).slice(0, 2);
          for (const sem of recentSemesters) {
            const cRes = await client.request(PLATFORM_ENDPOINTS.ketangpai.courseList, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                isstudy: '1',
                search: '',
                semester: sem.semester ?? '',
                term: sem.term ?? '',
                reqtimestamp: Date.now(),
              }),
            });
            assertHttpNotRateLimitedOrAuthExpired(cRes);
            const cJson = safeJsonParse<KtpCourseResp>(cRes.text);
            if (cJson?.code === 10000) {
              for (const c of extractKtpCourses(cJson)) {
                const id = String(c.id ?? c.courseid ?? '');
                if (id) rawCoursesMap.set(id, c);
              }
            }
          }
        }
      } catch (err) {
        if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
      }

      // Fallback direct call with empty semester/term (matches Ketangpai search path)
      if (!fetchedSemesters || rawCoursesMap.size === 0) {
        try {
          const fallbackRes = await client.request(PLATFORM_ENDPOINTS.ketangpai.courseList, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              isstudy: '1',
              search: '',
              semester: '',
              term: '',
              reqtimestamp: Date.now(),
            }),
          });
          assertHttpNotRateLimitedOrAuthExpired(fallbackRes);
          const fallbackJson = safeJsonParse<KtpCourseResp>(fallbackRes.text);
          if (fallbackJson?.code === 10000) {
            for (const c of extractKtpCourses(fallbackJson)) {
              const id = String(c.id ?? c.courseid ?? '');
              if (id) rawCoursesMap.set(id, c);
            }
          }
        } catch (err) {
          if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
        }
      }

      const courses: CourseItem[] = [];
      const tasksMap = new Map<string, TaskItem>();
      const courseNameById = new Map<string, string>();
      for (const [rawCourseId, c] of rawCoursesMap.entries()) {
        courseNameById.set(rawCourseId, stripHtml(c.coursename || '未命名课堂派课程'));
      }

      const pushHomework = (item: KtpTaskItem, rawCourseId: string, courseName: string) => {
        const rawId = String(item.homeworkid ?? item.contentid ?? item.id ?? '');
        const title = stripHtml(item.title || item.name || '');
        if (!rawId || !title) return;

        const cid = rawCourseId || String(item.courseid ?? 'global');
        const cname = courseName || stripHtml(item.coursename || '课堂派课程');
        const courseEntityId = buildCourseId('ketangpai', cid);
        const externalId = `homework-${cid}-${rawId}`;
        const remoteCompleted = isKtpCompleted(item);

        if (tasksMap.has(externalId)) return;
        tasksMap.set(externalId, {
          id: buildTaskId('ketangpai', externalId),
          externalId,
          platform: 'ketangpai',
          courseId: courseEntityId,
          courseName: cname,
          title,
          type: 'homework',
          dueAt: parseDateFlexible(item.endtime ?? item.end_time ?? item.deadline, now),
          remoteCompleted,
          completed: remoteCompleted,
          pinned: false,
          note: '',
          url: `https://www.ketangpai.com/#/homework?courseid=${encodeURIComponent(cid)}&courserole=0&homeworkId=${encodeURIComponent(rawId)}`,
          description: stripHtml(item.description),
          syncedAt,
          updatedAt: syncedAt,
        });
      };

      // 2. Global student Todo API (strictly homework contenttype=4 only)
      try {
        const todoRes = await client.request(PLATFORM_ENDPOINTS.ketangpai.todoList, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            page: 1,
            limit: 50,
            type: '',
            classid: '',
            reqtimestamp: Date.now(),
          }),
        });
        assertHttpNotRateLimitedOrAuthExpired(todoRes);
        const todoJson = safeJsonParse<KtpTaskResp>(todoRes.text);
        if (todoJson?.code === 10000) {
          for (const item of extractKtpItems(todoJson)) {
            const ct = String(item.contenttype ?? '');
            if (ct && ct !== '4') continue;
            const cid = String(item.courseid ?? '');
            const cname = (cid && courseNameById.get(cid)) || stripHtml(item.coursename || '课堂派');
            pushHomework(item, cid, cname);
          }
        }
      } catch (err) {
        if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
      }

      // 3. Per-course homeworks only
      for (const [rawCourseId, c] of rawCoursesMap.entries()) {
        const courseName = stripHtml(c.coursename || '未命名课堂派课程');
        const courseId = buildCourseId('ketangpai', rawCourseId);
        const courseUrl = `https://www.ketangpai.com/#/courseDetail?courseid=${encodeURIComponent(rawCourseId)}`;
        courseNameById.set(rawCourseId, courseName);

        courses.push({
          id: courseId,
          externalId: rawCourseId,
          platform: 'ketangpai',
          name: courseName,
          teacher: c.username,
          semester: c.semester,
          url: courseUrl,
          resources: [],
          syncedAt,
        });

        try {
          const hwRes = await client.request(PLATFORM_ENDPOINTS.ketangpai.homeworkList, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              courseid: rawCourseId,
              page: 1,
              limit: 50,
              reqtimestamp: Date.now(),
            }),
          });
          const hwJson = safeJsonParse<KtpTaskResp>(hwRes.text);
          if (hwJson?.code === 10000) {
            for (const item of extractKtpItems(hwJson)) {
              pushHomework(item, rawCourseId, courseName);
            }
          }
        } catch {
          // non-fatal per-course error
        }
      }

      return {
        platform: 'ketangpai',
        ok: true,
        courses,
        tasks: Array.from(tasksMap.values()),
        accountName: check.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'ketangpai',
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
