import { buildCourseId, buildTaskId } from '../merge.js';
import {
  getCampusSchoolConfig,
  PLATFORM_ENDPOINTS,
  PLATFORM_META,
} from '../platforms.js';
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

interface CampusTronClassUserResp {
  id?: number | string;
  name?: string;
  nickname?: string;
  user_no?: string;
}

interface CampusTronClassCourse {
  id?: number | string;
  name?: string;
  course_code?: string;
  instructors?: Array<{ name?: string }>;
  semester?: { id?: number; code?: string; name?: string } | string;
  is_closed?: boolean;
}

interface CampusTronClassCoursesResp {
  courses?: CampusTronClassCourse[];
}

interface CampusTronClassTodo {
  id?: number | string;
  title?: string;
  course_id?: number | string;
  course_name?: string;
  end_time?: string | number | null;
  type?: string;
}

interface CampusTronClassTodosResp {
  todo_list?: CampusTronClassTodo[];
}

interface CampusTronClassActivity {
  id?: number | string;
  title?: string;
  type?: string;
  end_time?: string | number | null;
  deadline?: string | number | null;
  submit_end_time?: string | number | null;
  submitted?: boolean;
  is_submitted?: boolean;
  user_submit_count?: number;
  data?: {
    end_time?: string | number | null;
    submit_end_time?: string | number | null;
    description?: string;
  };
  description?: string;
}

interface CampusTronClassActivitiesResp {
  homework_activities?: CampusTronClassActivity[];
  activities?: CampusTronClassActivity[];
}

function buildCampusHeaders(baseUrl: string): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    Referer: `${baseUrl}/user/index`,
  };
}

function isExamTitle(title: string): boolean {
  return /期末考试|期中考试|在线考试|结课考试/.test(title);
}

function isHomeworkType(type: string | undefined): boolean {
  const t = (type ?? '').toLowerCase();
  if (!t) return true;
  if (
    t.includes('exam') ||
    t.includes('video') ||
    t.includes('material') ||
    t.includes('forum') ||
    t.includes('lesson') ||
    t.includes('questionnaire')
  ) {
    return false;
  }
  return t === 'homework' || t === 'assignment' || t.includes('homework');
}

/**
 * NOTE: Do NOT inspect `act.uploads`! In TronClass `homework-activities`, `uploads`
 * holds the instructor's assignment prompt attachments (PDF/DOCX), NOT student submissions.
 */
function isActivitySubmitted(act: CampusTronClassActivity): boolean {
  return Boolean(
    act.submitted ||
      act.is_submitted ||
      (typeof act.user_submit_count === 'number' && act.user_submit_count > 0)
  );
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

export const campusAdapter: PlatformAdapter = {
  meta: PLATFORM_META.campus,

  getLoginUrl(options?: SyncOptions) {
    const school = getCampusSchoolConfig(options?.campusSchool);
    return `${school.baseUrl}/`;
  },

  async checkLogin(client: HttpClient, options?: SyncOptions): Promise<LoginCheckResult> {
    const school = getCampusSchoolConfig(options?.campusSchool);
    const endpoints = PLATFORM_ENDPOINTS.campus.tronclass;
    const headers = buildCampusHeaders(school.baseUrl);
    try {
      for (const path of [endpoints.profileFallbackPath, endpoints.userMePath]) {
        const res = await client.request(`${school.baseUrl}${path}`, {
          method: 'GET',
          headers,
        });
        if (res.status === 404) continue;
        assertHttpNotRateLimitedOrAuthExpired(res, endpoints.loginRedirectMarkers);
        const json = safeJsonParse<CampusTronClassUserResp>(res.text);
        if (json && (json.id || json.name || json.user_no)) {
          return {
            loggedIn: true,
            accountName: json.name || json.nickname || json.user_no || `${school.name}用户`,
          };
        }
      }
      return {
        loggedIn: false,
        reason: `${school.name}（${school.platformName}）未登录或统一认证已过期`,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return { loggedIn: false, reason: normalized.message, errorCode: normalized.code };
    }
  },

  async sync(client: HttpClient, options?: SyncOptions): Promise<AdapterSyncResult> {
    const school = getCampusSchoolConfig(options?.campusSchool);
    const endpoints = PLATFORM_ENDPOINTS.campus.tronclass;
    const headers = buildCampusHeaders(school.baseUrl);
    const now = options?.now ?? new Date();
    const syncedAt = now.toISOString();

    try {
      const check = await this.checkLogin(client, options);
      if (!check.loggedIn) {
        throw new AdapterError(
          check.errorCode ?? 'AUTH_EXPIRED',
          check.reason || `${school.name}登录已过期，请重新登录。`
        );
      }

      const coursesMap = new Map<string, CourseItem>();
      const tasksMap = new Map<string, TaskItem>();

      const registerCourse = (
        rawId: string,
        name: string,
        teacher?: string,
        semester?: string
      ): string => {
        const courseId = buildCourseId('campus', `${school.id}-${rawId}`);
        if (!coursesMap.has(courseId)) {
          coursesMap.set(courseId, {
            id: courseId,
            externalId: `${school.id}-${rawId}`,
            platform: 'campus',
            name: stripHtml(name) || `未命名${school.platformName}课程`,
            teacher,
            semester,
            url: `${school.baseUrl}/course/${encodeURIComponent(rawId)}/content`,
            resources: [],
            syncedAt,
          });
        }
        return courseId;
      };

      // 1. Fetch ongoing courses & global /api/todos in parallel
      const [coursesOutcome, todosOutcome] = await Promise.all([
        (async () => {
          for (const path of [endpoints.myCoursesPath, endpoints.myCoursesFallbackPath]) {
            const res = await client.request(`${school.baseUrl}${path}`, {
              method: 'GET',
              headers,
            });
            assertHttpNotRateLimitedOrAuthExpired(res, endpoints.loginRedirectMarkers);
            const json = safeJsonParse<CampusTronClassCoursesResp>(res.text);
            if (Array.isArray(json?.courses)) {
              return { loaded: true, courses: json.courses };
            }
          }
          return { loaded: false, courses: [] as CampusTronClassCourse[] };
        })(),
        (async () => {
          try {
            const res = await client.request(`${school.baseUrl}${endpoints.todosPath}`, {
              method: 'GET',
              headers,
            });
            assertHttpNotRateLimitedOrAuthExpired(res, endpoints.loginRedirectMarkers);
            const json = safeJsonParse<CampusTronClassTodosResp>(res.text);
            return Array.isArray(json?.todo_list)
              ? { loaded: true, todos: json.todo_list }
              : { loaded: false, todos: [] as CampusTronClassTodo[] };
          } catch (err) {
            if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
            return { loaded: false, todos: [] as CampusTronClassTodo[] };
          }
        })(),
      ]);

      const rawCourses = coursesOutcome.courses;
      const todoList = todosOutcome.todos;
      const todoCourseIds = new Set<string>(
        todoList.map((t) => String(t.course_id ?? '')).filter(Boolean)
      );

      // Determine latest semester so we don't serially scrape 40+ past-semester courses
      // (keeps sync under ~1s and prevents old past-semester unsubmitted items from spamming overdue)
      let latestSemesterId = -1;
      for (const c of rawCourses) {
        if (c.semester && typeof c.semester === 'object' && typeof c.semester.id === 'number') {
          if (c.semester.id > latestSemesterId) latestSemesterId = c.semester.id;
        }
      }

      const activeCourses = rawCourses.filter((c) => {
        const rawCid = String(c.id ?? '');
        if (!rawCid) return false;
        if (todoCourseIds.has(rawCid)) return true;
        if (c.is_closed) return false;
        if (latestSemesterId > 0 && c.semester && typeof c.semester === 'object') {
          return c.semester.id === latestSemesterId;
        }
        return true;
      });

      // 2. Fetch per-course homework activities concurrently (6 in flight -> ~1s total!)
      await runWithConcurrency(activeCourses, 6, async (c) => {
        const rawCid = String(c.id ?? '');
        if (!rawCid) return;
        const courseName = stripHtml(c.name || `未命名${school.platformName}课程`);
        const teacher = c.instructors?.map((i) => i.name).filter(Boolean).join('、') || undefined;
        const semester =
          typeof c.semester === 'string' ? c.semester : c.semester?.name || undefined;
        const courseId = registerCourse(rawCid, courseName, teacher, semester);

        let activities: CampusTronClassActivity[] = [];
        let hwEndpointOk = false;
        try {
          const hwRes = await client.request(
            `${school.baseUrl}${endpoints.homeworkActivitiesPath(rawCid)}`,
            { method: 'GET', headers }
          );
          if (hwRes.ok) {
            const hwJson = safeJsonParse<CampusTronClassActivitiesResp>(hwRes.text);
            if (hwJson && (Array.isArray(hwJson.homework_activities) || Array.isArray(hwJson.activities))) {
              hwEndpointOk = true;
              activities = hwJson.homework_activities ?? hwJson.activities ?? [];
            }
          }
        } catch {
          // fallback below
        }

        // Only hit /activities fallback if /homework-activities endpoint itself failed/404'd
        if (!hwEndpointOk) {
          try {
            const actRes = await client.request(
              `${school.baseUrl}${endpoints.activitiesFallbackPath(rawCid)}`,
              { method: 'GET', headers }
            );
            if (actRes.ok) {
              const actJson = safeJsonParse<CampusTronClassActivitiesResp>(actRes.text);
              activities = (actJson?.activities ?? []).filter((a) => isHomeworkType(a.type));
            }
          } catch {
            // non-fatal
          }
        }

        for (const act of activities) {
          const actId = String(act.id ?? '');
          const title = stripHtml(act.title || '');
          if (!actId || !title || isExamTitle(title) || !isHomeworkType(act.type)) continue;

          const externalId = `${school.id}-hw-${rawCid}-${actId}`;
          const remoteCompleted = isActivitySubmitted(act);
          const dueRaw =
            act.end_time ??
            act.deadline ??
            act.submit_end_time ??
            act.data?.end_time ??
            act.data?.submit_end_time;

          tasksMap.set(externalId, {
            id: buildTaskId('campus', externalId),
            externalId,
            platform: 'campus',
            courseId,
            courseName,
            title,
            type: 'homework',
            dueAt: parseDateFlexible(dueRaw, now),
            remoteCompleted,
            completed: remoteCompleted,
            pinned: false,
            note: '',
            url: `${school.baseUrl}/course/${encodeURIComponent(rawCid)}/learning-activity/full-screen#/${encodeURIComponent(actId)}`,
            description:
              stripHtml(act.description || act.data?.description) ||
              (remoteCompleted ? `${school.platformName}：已提交` : `${school.platformName}：未提交`),
            syncedAt,
            updatedAt: syncedAt,
          });
        }
      });

      // 3. Merge any remaining pending homeworks from /api/todos
      for (const todo of todoList) {
        const actId = String(todo.id ?? '');
        const title = stripHtml(todo.title || '');
        if (!actId || !title || isExamTitle(title) || !isHomeworkType(todo.type)) continue;

        const rawCid = String(todo.course_id ?? 'global');
        const courseName = stripHtml(todo.course_name || `${school.platformName}课程`);
        const courseId = registerCourse(rawCid, courseName);
        const externalId = `${school.id}-hw-${rawCid}-${actId}`;
        if (tasksMap.has(externalId)) continue;

        tasksMap.set(externalId, {
          id: buildTaskId('campus', externalId),
          externalId,
          platform: 'campus',
          courseId,
          courseName,
          title,
          type: 'homework',
          dueAt: parseDateFlexible(todo.end_time, now),
          remoteCompleted: false,
          completed: false,
          pinned: false,
          note: '',
          url: `${school.baseUrl}/course/${encodeURIComponent(rawCid)}/learning-activity/full-screen#/${encodeURIComponent(actId)}`,
          description: `${school.platformName}：待提交`,
          syncedAt,
          updatedAt: syncedAt,
        });
      }

      if (!coursesOutcome.loaded && !todosOutcome.loaded && coursesMap.size === 0 && tasksMap.size === 0) {
        throw new AdapterError('PARSE_CHANGED', `${school.name}教学平台接口响应格式异常，请稍后重试。`);
      }

      return {
        platform: 'campus',
        ok: true,
        courses: Array.from(coursesMap.values()),
        tasks: Array.from(tasksMap.values()),
        accountName: check.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'campus',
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
