import { buildCourseId, buildTaskId } from '../merge.js';
import { PLATFORM_ENDPOINTS, PLATFORM_META } from '../platforms.js';
import type {
  AdapterSyncResult,
  CourseItem,
  HttpClient,
  HttpResponse,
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

interface ParsedChaoxingCourse {
  courseId: string;
  clazzId: string;
  cpi: string;
  enc: string;
  name: string;
  teacher?: string;
  url: string;
}

interface ChaoxingJsonCourse {
  courseId?: string | number;
  clazzId?: string | number;
  cpi?: string | number;
  enc?: string;
  courseName?: string;
  name?: string;
  teacherFactor?: string;
  teacherName?: string;
  courseUrl?: string;
}

interface ChaoxingJsonWork {
  workId?: string | number;
  id?: string | number;
  title?: string;
  name?: string;
  status?: string;
  completed?: boolean;
  deadline?: string | number;
  endTime?: string | number;
  remainingText?: string;
  url?: string;
  description?: string;
  scoreLabel?: string;
}

function extractBalancedCourseBlocks(html: string): string[] {
  const blocks: string[] = [];
  // Match <li class="... course ..."> or <div class="... course ..."> without matching course-cover / course-info / course-list
  const openRegex = /<(li|div)\b[^>]*class="(?:[^"]*\s)?course(?:\s[^"]*)?"[^>]*>/gi;
  let m: RegExpExecArray | null;

  while ((m = openRegex.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const start = m.index;
    let depth = 1;
    const tagRegex = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
    tagRegex.lastIndex = start + m[0].length;
    let tm: RegExpExecArray | null;
    let end = html.length;

    while ((tm = tagRegex.exec(html)) !== null) {
      if (tm[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          end = tm.index + tm[0].length;
          break;
        }
      } else {
        depth += 1;
      }
    }

    blocks.push(html.slice(start, end));
    openRegex.lastIndex = end;
  }
  return blocks;
}

function parseChaoxingCourses(text: string): ParsedChaoxingCourse[] {
  // Support clean JSON response if Chaoxing API or mock returns JSON
  const asJson = safeJsonParse<{ courses?: ChaoxingJsonCourse[]; data?: ChaoxingJsonCourse[] }>(
    text
  );
  const jsonList = asJson?.courses ?? asJson?.data;
  if (Array.isArray(jsonList)) {
    return jsonList
      .filter((c) => c.courseId && (c.courseName || c.name))
      .map((c) => {
        const courseId = String(c.courseId);
        const clazzId = String(c.clazzId ?? '');
        const cpi = String(c.cpi ?? '');
        const enc = String(c.enc ?? '');
        return {
          courseId,
          clazzId,
          cpi,
          enc,
          name: stripHtml(c.courseName || c.name || '未命名课程'),
          teacher: c.teacherName || c.teacherFactor,
          url:
            c.courseUrl ||
            `https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=${courseId}&clazzid=${clazzId}&cpi=${cpi}&enc=${enc}&ut=s`,
        };
      });
  }

  // HTML parsing for mooc2-ans courselistdata (<li class="course clearfix" ...> with nested menu <li>s)
  const results: ParsedChaoxingCourse[] = [];
  const seen = new Set<string>();
  const blocks = extractBalancedCourseBlocks(text);

  for (const block of blocks) {
    const courseId =
      block.match(/courseId\s*=\s*["']?(\d+)/i)?.[1] ??
      block.match(/id="course_(\d+)_\d+"/i)?.[1] ??
      block.match(/courseid=(\d+)/i)?.[1] ??
      block.match(/name="courseId"[^>]*value="(\d+)"/i)?.[1];
    if (!courseId) continue;

    const clazzId =
      block.match(/clazzId\s*=\s*["']?(\d+)/i)?.[1] ??
      block.match(/id="course_\d+_(\d+)"/i)?.[1] ??
      block.match(/clazzid=(\d+)/i)?.[1] ??
      block.match(/name="clazzId"[^>]*value="(\d+)"/i)?.[1] ??
      '';
    const cpi =
      block.match(/[?&]cpi=(\d+)/i)?.[1] ??
      block.match(/personid="(\d+)"/i)?.[1] ??
      '';

    const courseHrefMatch =
      block.match(/href="(https?:\/\/[^"]*(?:stucoursemiddle|mycourse\/stu|visit\/stucoursemiddle)[^"]*)"/i) ??
      block.match(/href="(https?:\/\/mooc[^"]*chaoxing\.com[^"]*)"/i);
    const resolvedHref = courseHrefMatch?.[1]?.replace(/&amp;/g, '&') ?? '';

    const enc =
      resolvedHref.match(/[?&]enc=([a-f0-9]+)/i)?.[1] ??
      block.match(/[?&]enc=([a-f0-9]+)/i)?.[1] ??
      block.match(/name="enc"[^>]*value="([^"]+)"/i)?.[1] ??
      '';

    const nameMatch =
      block.match(/<[^>]*class="[^"]*course-name[^"]*"[^>]*title="([^"]+)"/i) ??
      block.match(/<[^>]*title="([^"]+)"[^>]*class="[^"]*course-name[^"]*"/i) ??
      block.match(/<[^>]*class="[^"]*course-name[^"]*"[^>]*>([\s\S]*?)<\//i) ??
      block.match(/<a[^>]*class="[^"]*color1[^"]*"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);
    let name = stripHtml(nameMatch?.[1] ?? '');
    if (!name || /^(退课|移动到|置顶|取消置顶|管理|进入课程)$/.test(name)) {
      const altTitles = [...block.matchAll(/title="([^"]{2,80})"/gi)]
        .map((x) => stripHtml(x[1]))
        .filter((t) => t && !/^(退课|移动到|置顶|取消置顶|管理|更多|删除|新建文件夹)$/.test(t));
      name = altTitles[0] ?? '';
    }
    if (!name) continue;

    const teacherMatch =
      block.match(/<p[^>]*class="[^"]*line2[^"]*"[^>]*title="([^"]+)"/i) ??
      block.match(/<p[^>]*title="([^"]+)"[^>]*class="[^"]*line2[^"]*"/i) ??
      block.match(/<p[^>]*class="[^"]*teacher[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const key = `${courseId}:${clazzId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      courseId,
      clazzId,
      cpi,
      enc,
      name,
      teacher: teacherMatch ? stripHtml(teacherMatch[1]) : undefined,
      url:
        resolvedHref ||
        `https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=${courseId}&clazzid=${clazzId}&cpi=${cpi}&enc=${enc}&ut=s`,
    });
  }

  return results;
}

function parseChaoxingWorks(
  text: string,
  course: ParsedChaoxingCourse,
  syncedAt: string,
  now: Date
): TaskItem[] {
  const courseEntityId = buildCourseId('chaoxing', `${course.courseId}_${course.clazzId || '0'}`);

  const asJson = safeJsonParse<{ works?: ChaoxingJsonWork[]; data?: ChaoxingJsonWork[] }>(text);
  const jsonItems = asJson?.works ?? asJson?.data;
  if (Array.isArray(jsonItems)) {
    return jsonItems.map((item, idx) => {
      const workId = String(item.workId ?? item.id ?? `${course.courseId}-work-${idx}`);
      const externalId = `work-${course.courseId}-${workId}`;
      const title = stripHtml(item.title || item.name || '未命名作业');
      const statusText = item.status ?? '';
      const remoteCompleted =
        typeof item.completed === 'boolean'
          ? item.completed
          : /已完成|已提交|已交|待批阅|已批阅/.test(statusText);
      const dueAt = parseDateFlexible(item.deadline ?? item.endTime ?? item.remainingText, now);
      return {
        id: buildTaskId('chaoxing', externalId),
        externalId,
        platform: 'chaoxing',
        courseId: courseEntityId,
        courseName: course.name,
        title,
        type: inferTaskType(title),
        dueAt,
        remoteCompleted,
        completed: remoteCompleted,
        pinned: false,
        note: '',
        url: item.url || course.url,
        description: stripHtml(item.description) || (statusText ? `平台状态：${statusText}` : ''),
        scoreLabel: item.scoreLabel,
        syncedAt,
        updatedAt: syncedAt,
      };
    });
  }

  // HTML work list parsing (<li onclick="goTask(this)" data="..."> in Chaoxing mooc2/work/list)
  const tasks: TaskItem[] = [];
  const liRegex = /<li[^>]*data="([^"]+)"[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = liRegex.exec(text)) !== null) {
    const dataUrl = match[1].replace(/&amp;/g, '&');
    const body = match[2];
    const titleMatch =
      body.match(/class="[^"]*overHidden2[^"]*"[^>]*>([\s\S]*?)<\//i) ??
      body.match(/<p[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const title = stripHtml(titleMatch?.[1] ?? '');
    if (!title) continue;

    const statusMatch =
      body.match(/class="[^"]*status[^"]*"[^>]*>([\s\S]*?)<\//i) ??
      body.match(/(未交|未提交|待做|已完成|已提交|已交|待批阅|已批阅|已过期|已截止|未开始)/);
    const statusText = stripHtml(statusMatch?.[1] ?? '');
    const remoteCompleted = /已完成|已提交|已交|待批阅|已批阅/.test(statusText);

    const timeMatch =
      body.match(/class="[^"]*time[^"]*"[^>]*>([\s\S]*?)<\//i) ??
      body.match(/((?:剩余|还有)[^<\n]+|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}[^<\n]*)/);
    const dueAt = parseDateFlexible(stripHtml(timeMatch?.[1] ?? ''), now);

    const workIdMatch = dataUrl.match(/[?&](?:workId|id)=(\d+)/i);
    const externalId = `work-${course.courseId}-${workIdMatch?.[1] ?? index}`;
    const resolvedUrl = dataUrl.startsWith('http')
      ? dataUrl
      : `https://mooc1.chaoxing.com${dataUrl.startsWith('/') ? '' : '/'}${dataUrl}`;

    tasks.push({
      id: buildTaskId('chaoxing', externalId),
      externalId,
      platform: 'chaoxing',
      courseId: courseEntityId,
      courseName: course.name,
      title,
      type: 'homework',
      dueAt,
      remoteCompleted,
      completed: remoteCompleted,
      pinned: false,
      note: '',
      url: resolvedUrl,
      description: statusText ? `学习通状态：${statusText}` : '',
      syncedAt,
      updatedAt: syncedAt,
    });
    index += 1;
  }

  return tasks;
}

async function fetchChaoxingCourseListHtml(client: HttpClient): Promise<HttpResponse> {
  // Step 1: GET course list shell first (avoids Chromium ses.fetch net::ERR_FAILED on unauthenticated cross-origin POST 302)
  const listRes = await client.request(PLATFORM_ENDPOINTS.chaoxing.courseList, { method: 'GET' });
  assertHttpNotRateLimitedOrAuthExpired(listRes, PLATFORM_ENDPOINTS.chaoxing.loginRedirectMarkers);

  // If the page already embeds course cards (e.g., older layout or mock fixture), return immediately
  if (parseChaoxingCourses(listRes.text).length > 0) {
    return listRes;
  }

  // Step 2: Authenticated mooc2-ans loads actual course cards via POST /mooc2-ans/visit/courselistdata
  try {
    const dataRes = await client.request(PLATFORM_ENDPOINTS.chaoxing.courseListData, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction',
      },
      body: 'courseType=1&courseFolderId=0&query=&pageHeader=-1&single=0&superstarClass=&baseEducation=0&courseFolderSize=0',
    });
    if (dataRes.status !== 404) {
      assertHttpNotRateLimitedOrAuthExpired(dataRes, PLATFORM_ENDPOINTS.chaoxing.loginRedirectMarkers);
      if (parseChaoxingCourses(dataRes.text).length > 0 || dataRes.text.includes('course_show_empty')) {
        return dataRes;
      }
    }
  } catch (err) {
    if (err instanceof AdapterError && err.code === 'AUTH_EXPIRED') throw err;
  }

  return listRes;
}

function extractHiddenInput(html: string, idOrName: string): string {
  const r1 = new RegExp(`(?:id|name)=["']${idOrName}["'][^>]*value=["']([^"']+)["']`, 'i');
  const r2 = new RegExp(`value=["']([^"']+)["'][^>]*(?:id|name)=["']${idOrName}["']`, 'i');
  return html.match(r1)?.[1] ?? html.match(r2)?.[1] ?? '';
}

export const chaoxingAdapter: PlatformAdapter = {
  meta: PLATFORM_META.chaoxing,

  getLoginUrl() {
    return PLATFORM_META.chaoxing.loginUrl;
  },

  async checkLogin(client: HttpClient): Promise<LoginCheckResult> {
    try {
      const res = await fetchChaoxingCourseListHtml(client);
      const courses = parseChaoxingCourses(res.text);
      const hasCourseMarker =
        courses.length > 0 ||
        res.text.includes('course-list') ||
        res.text.includes('我学的课') ||
        res.text.includes('course_show_empty') ||
        res.text.includes('course-name') ||
        Boolean(safeJsonParse<{ courses?: unknown[] }>(res.text)?.courses);
      if (!hasCourseMarker) {
        return { loggedIn: false, reason: '未检测到学习通有效登录会话' };
      }
      const userMatch = res.text.match(/class="[^"]*user-name[^"]*"[^>]*>([^<]+)</i);
      return {
        loggedIn: true,
        accountName: userMatch ? stripHtml(userMatch[1]) : '学习通账号',
      };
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
          check.reason || '学习通会话已失效，请重新登录。'
        );
      }

      const courseRes = await fetchChaoxingCourseListHtml(client);
      let parsedCourses = parseChaoxingCourses(courseRes.text);
      if (parsedCourses.length === 0) {
        const fallbackRes = await client.request(PLATFORM_ENDPOINTS.chaoxing.courseListFallback, {
          method: 'GET',
        });
        assertHttpNotRateLimitedOrAuthExpired(
          fallbackRes,
          PLATFORM_ENDPOINTS.chaoxing.loginRedirectMarkers
        );
        parsedCourses = parseChaoxingCourses(fallbackRes.text);
      }

      const courses: CourseItem[] = parsedCourses.map((c) => ({
        id: buildCourseId('chaoxing', `${c.courseId}_${c.clazzId || '0'}`),
        externalId: `${c.courseId}_${c.clazzId || '0'}`,
        platform: 'chaoxing',
        name: c.name,
        teacher: c.teacher,
        url: c.url,
        resources: [],
        syncedAt,
      }));

      const tasks: TaskItem[] = [];
      for (const course of parsedCourses) {
        // Step 1: Visit course page to extract workEnc + stuenc + openc required by mooc2/work/list
        let workEnc = '';
        let stuEnc = course.enc;
        let openc = '';
        let directWorkUrl = '';
        try {
          const coursePage = await client.request(course.url, {
            method: 'GET',
            headers: { Referer: 'https://mooc2-ans.chaoxing.com/' },
          });
          if (coursePage.ok) {
            workEnc = extractHiddenInput(coursePage.text, 'workEnc');
            stuEnc = extractHiddenInput(coursePage.text, 'enc') || course.enc;
            openc =
              extractHiddenInput(coursePage.text, 'openc') ||
              coursePage.text.match(/[?&]openc=([a-f0-9]+)/i)?.[1] ||
              '';
            const workDataUrl = coursePage.text.match(
              /data-url=["']([^"']*\/mooc2\/work\/list\?[^"']*enc=[^"']*)["']/i
            )?.[1];
            if (workDataUrl) {
              directWorkUrl = workDataUrl.replace(/&amp;/g, '&');
            }
          }
        } catch {
          // non-fatal: fall back to direct URL with course.enc (also covers offline mock tests)
        }

        const workUrl = directWorkUrl
          ? directWorkUrl.startsWith('http')
            ? directWorkUrl
            : `https://mooc1.chaoxing.com${directWorkUrl.startsWith('/') ? '' : '/'}${directWorkUrl}`
          : workEnc
            ? `${PLATFORM_ENDPOINTS.chaoxing.workListBase}?courseId=${course.courseId}&classId=${course.clazzId}&cpi=${course.cpi}&ut=s&enc=${workEnc}&t=${Date.now()}&stuenc=${stuEnc}&openc=${openc}&isdisplaytable=2`
            : `${PLATFORM_ENDPOINTS.chaoxing.workListBase}?courseId=${course.courseId}&classId=${course.clazzId}&cpi=${course.cpi}&ut=s&enc=${course.enc}`;

        try {
          const workRes = await client.request(workUrl, {
            method: 'GET',
            headers: { Referer: 'https://mooc2-ans.chaoxing.com/' },
          });
          assertHttpNotRateLimitedOrAuthExpired(
            workRes,
            PLATFORM_ENDPOINTS.chaoxing.loginRedirectMarkers
          );
          tasks.push(...parseChaoxingWorks(workRes.text, course, syncedAt, now));
        } catch (innerErr) {
          if (innerErr instanceof AdapterError && innerErr.code === 'AUTH_EXPIRED') {
            throw innerErr;
          }
        }
      }

      return {
        platform: 'chaoxing',
        ok: true,
        courses,
        tasks,
        accountName: check.accountName,
        syncedAt,
      };
    } catch (err) {
      const normalized = normalizeAdapterError(err);
      return {
        platform: 'chaoxing',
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
