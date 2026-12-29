import { buildCourseId, buildTaskId } from '../merge.js';
import {
  getYuketangHost,
  PLATFORM_ENDPOINTS,
  PLATFORM_META,
  YUKETANG_VARIANTS,
} from '../platforms.js';
import type {
  AdapterSyncResult,
  CourseItem,
  CourseResource,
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

interface YuketangUserProfile {
  name?: string;
  user_id?: number | string;
  id?: number | string;
  school_number?: string;
}

interface YuketangUserInfoResp {
  errcode?: number;
  data?: YuketangUserProfile | YuketangUserProfile[];
}

interface YuketangCourseListResp {
  errcode?: number;
  data?: {
    list?: Array<{
      classroom_id?: number | string;
      course?: {
        id?: number | string;
        name?: string;
        university_id?: number | string;
      };
      name?: string;
      teacher?: { name?: string };
      term?: string | number;
    }>;
  };
}

interface YuketangActivityContentObj {
  sku_id?: number | string;
  leaf_id?: number | string;
  leaf_type_id?: number | string;
  score_d?: number | string;
  end_time?: number | string;
}

interface YuketangActivity {
  courseware_id?: string | number;
  homework_id?: string | number;
  id?: string | number;
  type?: number | string;
  title?: string;
  name?: string;
  deadline?: number | string | null;
  end_time?: number | string | null;
  is_finished?: boolean;
  has_finished?: boolean;
  has_submitted?: boolean;
  status?: number | string;
  score?: number | string;
  content?: string | YuketangActivityContentObj | null;
}

interface YuketangLogsResp {
  errcode?: number;
  data?: {
    activities?: YuketangActivity[];
    list?: YuketangActivity[];
    has_more?: boolean;
    prev_id?: number | string;
  };
}

interface YuketangLmsLeaf {
  id?: number | string;
  name?: string;
  title?: string;
  leaf_type?: number;
  is_show?: boolean;
  is_locked?: boolean;
  end_time?: number | string | null;
  score_deadline?: number | string | null;
  start_time?: number | string | null;
}

interface YuketangLmsSection {
  id?: number | string;
  name?: string;
  leaf_type?: number;
  is_show?: boolean;
  end_time?: number | string | null;
  score_deadline?: number | string | null;
  leaf_list?: YuketangLmsLeaf[];
}

interface YuketangLmsChapter {
  id?: number | string;
  name?: string;
  section_leaf_list?: YuketangLmsSection[];
  leaf_list?: YuketangLmsLeaf[];
}

interface YuketangLmsChapterResp {
  success?: boolean;
  data?: {
    course_chapter?: YuketangLmsChapter[];
  };
}

type YuketangLeafScheduleEntry =
  | number
  | {
      total?: number;
      done?: number;
      score?: number;
    };

interface YuketangLmsScheduleResp {
  success?: boolean;
  data?: {
    leaf_schedules?: Record<string, YuketangLeafScheduleEntry>;
  };
}

function buildYuketangHeaders(
  host: string,
  extra?: { classroomId?: string; universityId?: string; csrfToken?: string | null }
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    // Standard www.yuketang.cn uses 'ykt'; university pro sites (changjiang/pro/huanghe) use 'cloud'
    xtbz: host === 'www.yuketang.cn' ? 'ykt' : 'cloud',
    Referer: `https://${host}/v2/web/index`,
  };
  if (extra?.classroomId) headers['classroom-id'] = extra.classroomId;
  if (extra?.universityId) headers['uv-id'] = extra.universityId;
  if (extra?.csrfToken) headers['x-csrftoken'] = extra.csrfToken;
  return headers;
}

function extractUserProfile(json: YuketangUserInfoResp | null): YuketangUserProfile | null {
  if (!json || json.errcode !== 0 || !json.data) return null;
  if (Array.isArray(json.data)) {
    return json.data[0] ?? null;
  }
  if (typeof json.data === 'object') {
    return json.data;
  }
  return null;
}

function isExamTitle(title: string): boolean {
  return /期末考试|期中考试|在线考试|教程考试|考试/.test(title);
}

/**
 * Strictly homework activities only (skip slides, videos, live lessons, and exams).
 * In Yuketang /v2/api/web/logs/learn:
 *   2 = slides/courseware, 14 = live lesson, 15 = MOOC courseware bundle (expanded via LMS chapter),
 *   17 = video, 19 = standalone homework.
 */
function isDirectHomeworkActivity(act: YuketangActivity): boolean {
  const t = String(act.type ?? '').toLowerCase();
  const title = act.title ?? act.name ?? '';
  if (isExamTitle(title) || t === 'exam') return false;
  if (['homework', '4', '5', '19'].includes(t)) return true;
  if (['1', '2', '14', '15', '17'].includes(t)) return false;
  if (act.deadline || act.end_time) return true;
  return /作业|习题|实验/.test(title);
}

function isLeafScheduleCompleted(entry: YuketangLeafScheduleEntry | undefined): boolean {
  if (entry === undefined || entry === null) return false;
  if (typeof entry === 'number') return entry >= 1;
  if (typeof entry === 'object') {
    const total = Number(entry.total ?? 0);
    const done = Number(entry.done ?? 0);
    if (total > 0) return done >= total;
    return done > 0;
  }
  return false;
}

function formatLeafTitle(chapterName: string | undefined, rawLeafName: string): string {
  const leafName = stripHtml(rawLeafName);
  const chap = stripHtml(chapterName);
  if (!chap || !leafName) return leafName;
  const isGeneric = /^(章节|单元|课后|平时|随堂)?(作业|练习|测验|测试|习题)$/.test(leafName);
  if (isGeneric && !leafName.includes(chap)) {
    return `${chap} · ${leafName}`;
  }
  return leafName;
}

function pickValidTimestamp(
  ...candidates: Array<number | string | null | undefined>
): number | string | null {
  for (const c of candidates) {
    if (c === null || c === undefined || c === '') continue;
    if (typeof c === 'number' && c <= 0) continue;
    if (typeof c === 'string' && c.trim() === '0') continue;
    return c;
  }
  return null;
}

export const yuketangAdapter: PlatformAdapter = {
  meta: PLATFORM_META.yuketang,

  getLoginUrl(options?: SyncOptions) {
    const variant = options?.yuketangVariant ?? 'standard';
    return (YUKETANG_VARIANTS[variant] ?? YUKETANG_VARIANTS.standard).loginUrl;
  },

  async checkLogin(client: HttpClient, options?: SyncOptions): Promise<LoginCheckResult> {
    const host = getYuketangHost(options?.yuketangVariant);
    try {
      const csrfToken = await client.getCookieValue?.(`https://${host}`, 'csrftoken');
      const res = await client.request(
        `https://${host}${PLATFORM_ENDPOINTS.yuketang.userInfoPath}`,
        { method: 'GET', headers: buildYuketangHeaders(host, { csrfToken }) }
      );
      assertHttpNotRateLimitedOrAuthExpired(res, ['/web/login']);
      const json = safeJsonParse<YuketangUserInfoResp>(res.text);
      const profile = extractUserProfile(json);
      const uid = profile?.user_id ?? profile?.id;
      if (!profile || (!uid && !profile.name)) {
        return { loggedIn: false, reason: '雨课堂会话未登录或已过期' };
      }
      return {
        loggedIn: true,
        accountName: profile.name || `雨课堂用户 ${uid}`,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return { loggedIn: false, reason: normalized.message, errorCode: normalized.code };
    }
  },

  async sync(client: HttpClient, options?: SyncOptions): Promise<AdapterSyncResult> {
    const variant = options?.yuketangVariant ?? 'standard';
    const host = getYuketangHost(variant);
    const now = options?.now ?? new Date();
    const syncedAt = now.toISOString();

    try {
      const csrfToken = await client.getCookieValue?.(`https://${host}`, 'csrftoken');
      const baseHeaders = buildYuketangHeaders(host, { csrfToken });

      const userCheck = await this.checkLogin(client, options);
      if (!userCheck.loggedIn) {
        throw new AdapterError(
          userCheck.errorCode ?? 'AUTH_EXPIRED',
          userCheck.reason || '雨课堂登录已过期，请重新扫码。'
        );
      }

      const courseRes = await client.request(
        `https://${host}${PLATFORM_ENDPOINTS.yuketang.courseListPath}`,
        { method: 'GET', headers: baseHeaders }
      );
      assertHttpNotRateLimitedOrAuthExpired(courseRes, ['/web/login']);
      const courseJson = safeJsonParse<YuketangCourseListResp>(courseRes.text);
      if (!courseJson || courseJson.errcode !== 0 || !Array.isArray(courseJson.data?.list)) {
        throw new AdapterError('PARSE_CHANGED', '雨课堂课程列表接口格式异常，可能已更新。');
      }

      const courses: CourseItem[] = [];
      const tasksMap = new Map<string, TaskItem>();

      const upsertTask = (task: TaskItem) => {
        if (!tasksMap.has(task.externalId)) {
          tasksMap.set(task.externalId, task);
        }
      };

      for (const item of courseJson.data.list) {
        const classroomId = String(item.classroom_id ?? item.course?.id ?? '');
        if (!classroomId) continue;

        const universityId = item.course?.university_id
          ? String(item.course.university_id)
          : undefined;
        const classHeaders = buildYuketangHeaders(host, {
          classroomId,
          universityId,
          csrfToken,
        });
        const courseName = stripHtml(item.course?.name || item.name || '未命名雨课堂课程');
        const courseId = buildCourseId('yuketang', `${variant}-${classroomId}`);
        const courseUrl = `https://${host}/v2/web/studentLog/${classroomId}`;
        const resources: CourseResource[] = [];

        // 1. Fetch learning activity timeline for this classroom
        const logsRes = await client.request(
          `https://${host}${PLATFORM_ENDPOINTS.yuketang.learnLogsPath(classroomId)}`,
          { method: 'GET', headers: classHeaders }
        );
        assertHttpNotRateLimitedOrAuthExpired(logsRes, ['/web/login']);
        const logsJson = safeJsonParse<YuketangLogsResp>(logsRes.text);
        const activities = logsJson?.data?.activities ?? logsJson?.data?.list ?? [];

        // Collect MOOC courseware bundle signs (type=15) to expand chapter homeworks
        const bundleSigns = new Set<string>();
        for (const act of activities) {
          if (String(act.type) === '15' && act.courseware_id) {
            bundleSigns.add(String(act.courseware_id));
          }
        }

        // 2. Fetch LMS chapter tree + leaf completion schedules (real Yuketang homework source)
        const mergedSchedules: Record<string, YuketangLeafScheduleEntry> = {};
        let expandedAnyChapterHomework = false;

        const signsToQuery = bundleSigns.size > 0 ? Array.from(bundleSigns) : [''];
        for (const sign of signsToQuery) {
          try {
            const [chapterRes, scheduleRes] = await Promise.all([
              client.request(
                `https://${host}${PLATFORM_ENDPOINTS.yuketang.lmsChapterPath(classroomId, sign || undefined)}`,
                { method: 'GET', headers: classHeaders }
              ),
              client.request(
                `https://${host}${PLATFORM_ENDPOINTS.yuketang.lmsSchedulePath(classroomId, sign || undefined)}`,
                { method: 'GET', headers: classHeaders }
              ),
            ]);

            const scheduleJson = safeJsonParse<YuketangLmsScheduleResp>(scheduleRes.text);
            if (scheduleJson?.data?.leaf_schedules) {
              Object.assign(mergedSchedules, scheduleJson.data.leaf_schedules);
            }

            const chapterJson = safeJsonParse<YuketangLmsChapterResp>(chapterRes.text);
            const chapters = chapterJson?.data?.course_chapter ?? [];
            for (const chapter of chapters) {
              const directLeaves = chapter.leaf_list ?? [];
              const sectionLeaves: YuketangLmsLeaf[] = [];
              for (const sec of chapter.section_leaf_list ?? []) {
                if (Array.isArray(sec.leaf_list)) {
                  sectionLeaves.push(...sec.leaf_list);
                } else if (sec.leaf_type !== undefined) {
                  sectionLeaves.push(sec);
                }
              }

              for (const leaf of [...directLeaves, ...sectionLeaves]) {
                // Strictly leaf_type === 6 (Homework / 作业); skip 0=video, 3=reading, 4=discuss, 5=exam, 7/8=live/slides
                if (leaf.leaf_type !== 6) continue;
                if (leaf.is_show === false) continue;
                const leafId = String(leaf.id ?? '');
                const rawName = leaf.name || leaf.title || '';
                if (!leafId || !rawName || isExamTitle(rawName)) continue;

                expandedAnyChapterHomework = true;
                const title = formatLeafTitle(chapter.name, rawName);
                const externalId = `${variant}-${classroomId}-leaf-${leafId}`;
                const dueRaw = pickValidTimestamp(leaf.end_time, leaf.score_deadline);
                const dueAt = parseDateFlexible(dueRaw, now);
                const sched = mergedSchedules[leafId];
                const remoteCompleted = isLeafScheduleCompleted(sched);
                const progressDesc =
                  sched && typeof sched === 'object' && sched.total
                    ? `雨课堂进度：${sched.done ?? 0}/${sched.total}`
                    : remoteCompleted
                      ? '雨课堂状态：已完成'
                      : '雨课堂状态：未完成';

                upsertTask({
                  id: buildTaskId('yuketang', externalId),
                  externalId,
                  platform: 'yuketang',
                  courseId,
                  courseName,
                  title,
                  type: 'homework',
                  dueAt,
                  remoteCompleted,
                  completed: remoteCompleted,
                  pinned: false,
                  note: '',
                  url: courseUrl,
                  description: progressDesc,
                  syncedAt,
                  updatedAt: syncedAt,
                });
              }
            }
          } catch {
            // Non-fatal: older/minimal Yuketang deployments may not expose mooc-api LMS chapter endpoints
          }
        }

        // 3. Process direct homework activities from logs/learn (standalone type=19, legacy type=4/5, fallback type=15)
        for (const act of activities) {
          const actId = String(act.courseware_id ?? act.homework_id ?? act.id ?? '');
          const title = stripHtml(act.title || act.name || '');
          if (!actId || !title) continue;

          const contentObj =
            act.content && typeof act.content === 'object' ? act.content : undefined;
          const contentText = typeof act.content === 'string' ? stripHtml(act.content) : '';
          const actType = String(act.type ?? '').toLowerCase();

          // Fallback for legacy/mock type=15 quiz items that carry a direct deadline when LMS chapter is unavailable
          const isLegacyType15WithDeadline =
            actType === '15' &&
            !expandedAnyChapterHomework &&
            Boolean(act.deadline || act.end_time) &&
            !isExamTitle(title);

          if (!isDirectHomeworkActivity(act) && !isLegacyType15WithDeadline) {
            resources.push({
              id: `ykt-res-${classroomId}-${actId}`,
              title,
              url: courseUrl,
              kind: 'slides',
            });
            continue;
          }

          const leafId = contentObj?.leaf_id ? String(contentObj.leaf_id) : '';
          const externalId = leafId
            ? `${variant}-${classroomId}-leaf-${leafId}`
            : `${variant}-${classroomId}-${actId}`;

          // Skip if already captured with richer metadata from LMS chapter tree
          if (tasksMap.has(externalId)) continue;

          const dueRaw = pickValidTimestamp(
            act.deadline,
            act.end_time,
            contentObj?.end_time,
            contentObj?.score_d
          );
          const dueAt = parseDateFlexible(dueRaw, now);
          const sched = leafId ? mergedSchedules[leafId] : undefined;
          const remoteCompleted = Boolean(
            isLeafScheduleCompleted(sched) ||
              act.is_finished ||
              act.has_finished ||
              act.has_submitted ||
              act.status === 2
          );

          upsertTask({
            id: buildTaskId('yuketang', externalId),
            externalId,
            platform: 'yuketang',
            courseId,
            courseName,
            title,
            type: 'homework',
            dueAt,
            remoteCompleted,
            completed: remoteCompleted,
            pinned: false,
            note: '',
            url: courseUrl,
            description: contentText || `来源：${YUKETANG_VARIANTS[variant].label}`,
            scoreLabel: act.score !== undefined ? `成绩 ${act.score}` : undefined,
            syncedAt,
            updatedAt: syncedAt,
          });
        }

        courses.push({
          id: courseId,
          externalId: `${variant}-${classroomId}`,
          platform: 'yuketang',
          name: courseName,
          teacher: item.teacher?.name,
          semester: item.term !== undefined ? String(item.term) : undefined,
          url: courseUrl,
          resources,
          syncedAt,
        });
      }

      return {
        platform: 'yuketang',
        ok: true,
        courses,
        tasks: Array.from(tasksMap.values()),
        accountName: userCheck.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'yuketang',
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
