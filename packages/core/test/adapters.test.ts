import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  campusAdapter,
  chaoxingAdapter,
  icourse163Adapter,
  ketangpaiAdapter,
  normalizePlatformFeedback,
  submitPlatformFeedbackToFeishu,
  syncPlatformsIsolated,
  unipusAdapter,
  yuketangAdapter,
  zhihuishuAdapter,
} from '../src/index.js';
import type { HttpClient, HttpRequestOptions, HttpResponse, PlatformId } from '../src/types.js';

function createMockClient(
  routes: Array<{
    match: string | RegExp;
    response: Partial<HttpResponse> | ((url: string, opts?: HttpRequestOptions) => Partial<HttpResponse>);
  }>,
  cookies: Record<string, string> = {}
): HttpClient {
  return {
    async request(url: string, options?: HttpRequestOptions): Promise<HttpResponse> {
      for (const route of routes) {
        const hit = typeof route.match === 'string' ? url.includes(route.match) : route.match.test(url);
        if (hit) {
          const r = typeof route.response === 'function' ? route.response(url, options) : route.response;
          const status = r.status ?? 200;
          return {
            status,
            ok: status >= 200 && status < 300,
            url: r.url ?? url,
            headers: r.headers ?? {},
            text: r.text ?? '',
          };
        }
      }
      return { status: 404, ok: false, url, headers: {}, text: 'Not found' };
    },
    async getCookieValue(_domainOrUrl: string, name: string): Promise<string | null> {
      return cookies[name] ?? null;
    },
  };
}

const FIXED_NOW = new Date('2026-12-28T12:00:00+08:00');

describe('@dueflow/core 5-platform read-only adapters (offline mock fixtures)', () => {
  it('chaoxingAdapter parses HTML course list and homework countdowns (homework only)', async () => {
    const courseHtml = `
      <ul class="course-list">
        <li class="course clearfix" courseId="22001" clazzId="8801" personid="55123">
          <a href="https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=22001&amp;clazzid=8801&amp;cpi=55123&amp;enc=abc123def">
            <span class="course-name" title="数据结构与算法">数据结构与算法</span>
          </a>
          <p class="line2" title="林婉清">林婉清</p>
        </li>
      </ul>
    `;
    const workHtml = `
      <ul>
        <li data="/mooc2/work/dowork?courseId=22001&amp;workId=9001">
          <p class="overHidden2">第 7 次作业：最短路径算法</p>
          <span class="status">未交</span>
          <div class="time_not_txt time">剩余 3小时20分钟</div>
        </li>
        <li data="/mooc2/work/view?courseId=22001&amp;workId=9002">
          <p class="overHidden2">第 6 次作业：二叉树</p>
          <span class="status">已完成</span>
          <div class="time">2026-12-26 23:59</div>
        </li>
      </ul>
    `;

    const client = createMockClient([
      { match: 'visit/courses/list', response: { text: courseHtml } },
      { match: '/mooc2/work/list', response: { text: workHtml } },
    ]);

    const login = await chaoxingAdapter.checkLogin(client);
    assert.equal(login.loggedIn, true);

    const res = await chaoxingAdapter.sync(client, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.courses.length, 1);
    assert.equal(res.tasks.length, 2);

    const hw7 = res.tasks.find((t) => t.externalId === 'work-22001-9001');
    assert.ok(hw7);
    assert.equal(hw7.completed, false);
    assert.equal(hw7.dueAt, new Date(FIXED_NOW.getTime() + (3 * 60 + 20) * 60 * 1000).toISOString());

    const hw6 = res.tasks.find((t) => t.externalId === 'work-22001-9002');
    assert.equal(hw6?.remoteCompleted, true);
  });

  it('yuketangAdapter supports domain variants (changjiang) and splits tasks vs slides', async () => {
    const requestedUrls: string[] = [];
    const client = createMockClient([
      {
        match: '/v2/api/web/userinfo',
        response: (url) => {
          requestedUrls.push(url);
          return {
            text: JSON.stringify({ errcode: 0, data: { user_id: 10086, name: '张同学' } }),
          };
        },
      },
      {
        match: '/v2/api/web/courses/list',
        response: {
          text: JSON.stringify({
            errcode: 0,
            data: {
              list: [
                {
                  classroom_id: 3001,
                  course: { id: 501, name: '概率论与数理统计' },
                  teacher: { name: '周明轩' },
                },
              ],
            },
          }),
        },
      },
      {
        match: '/v2/api/web/logs/learn/3001',
        response: {
          text: JSON.stringify({
            errcode: 0,
            data: {
              activities: [
                {
                  courseware_id: 801,
                  type: 15,
                  title: '第 5 章 中心极限定理随堂测验',
                  deadline: Date.parse('2026-12-29T23:59:00+08:00'),
                  is_finished: false,
                },
                {
                  courseware_id: 802,
                  type: 1,
                  title: '第 5 章板书课件.pptx',
                },
              ],
            },
          }),
        },
      },
    ]);

    const res = await yuketangAdapter.sync(client, {
      yuketangVariant: 'changjiang',
      now: FIXED_NOW,
    });
    assert.equal(res.ok, true);
    assert.ok(requestedUrls[0].startsWith('https://changjiang.yuketang.cn/'));
    assert.equal(res.tasks.length, 1);
    assert.equal(res.tasks[0].type, 'homework');
    assert.equal(res.courses[0].resources.length, 1);
    assert.equal(res.courses[0].resources[0].title, '第 5 章板书课件.pptx');
  });

  it('zhihuishuAdapter parses enrolled share courses, homework, and exams', async () => {
    const client = createMockClient([
      {
        match: 'login/getLoginUserInfo',
        response: {
          text: JSON.stringify({ code: 200, result: { uuid: 'u-1', realName: '王同学' } }),
        },
      },
      {
        match: 'queryShareCourseInfo',
        response: {
          text: JSON.stringify({
            code: 200,
            result: {
              courseOpenDtos: [
                { recruitId: 901, courseName: '大学英语（四）', teacherName: '赵舒婷', secret: 'sec1' },
              ],
            },
          }),
        },
      },
      {
        match: 'queryHomeworkList',
        response: {
          text: JSON.stringify({
            code: 200,
            rt: {
              homeworkList: [
                {
                  homeworkId: 401,
                  title: 'Unit 6 英文写作作业',
                  endTime: '2026-12-31 23:59',
                  isFinish: 0,
                },
              ],
            },
          }),
        },
      },
      {
        match: 'queryExamList',
        response: {
          text: JSON.stringify({
            code: 200,
            rt: {
              examList: [
                { examId: 501, title: 'Unit 6 单元测试', endTime: '2026-12-31 23:59', isFinish: 1 },
              ],
            },
          }),
        },
      },
    ]);

    const res = await zhihuishuAdapter.sync(client, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.courses.length, 1);
    assert.equal(res.tasks.length, 1);
    assert.equal(res.tasks[0].remoteCompleted, false);
  });

  it('ketangpaiAdapter injects token cookie header and parses labs/homeworks', async () => {
    let capturedToken = '';
    const client = createMockClient(
      [
        {
          match: 'getUserBasinInfo',
          response: (_u, opts) => {
            capturedToken = opts?.headers?.token ?? '';
            return {
              text: JSON.stringify({ code: 10000, data: { uid: 'ktp-7', username: '陈同学' } }),
            };
          },
        },
        {
          match: 'CourseApi/semesterList',
          response: {
            text: JSON.stringify({
              code: 10000,
              data: {
                semester: [{ semester: '2026-2027', term: '1' }],
                topcourses: [],
              },
            }),
          },
        },
        {
          match: 'semesterCourseList',
          response: {
            text: JSON.stringify({
              code: 10000,
              data: [{ id: 'c-10', coursename: '计算机组成原理', username: '陈志远' }],
            }),
          },
        },
        {
          match: 'Futurev2/Homework/getListByCourseToStudent',
          response: {
            text: JSON.stringify({
              code: 10000,
              data: {
                list: [
                  {
                    id: 'hw-3',
                    title: '实验三：单周期 CPU 报告',
                    endtime: Math.floor(Date.parse('2026-12-28T20:00:00+08:00') / 1000),
                    isSubmit: 0,
                  },
                ],
              },
            }),
          },
        },
        {
          match: 'Futurev2/Student/getActivityList',
          response: {
            text: JSON.stringify({
              code: 10000,
              data: {
                list: [
                  {
                    id: 'exam-9',
                    title: '计算机组成原理期中在线考试',
                    endtime: Math.floor(Date.parse('2026-12-30T18:00:00+08:00') / 1000),
                    isSubmit: 0,
                  },
                ],
              },
            }),
          },
        },
        {
          match: 'Futurev2/Todo/getTodoList',
          response: { text: JSON.stringify({ code: 10000, data: [] }) },
        },
      ],
      { token: 'mock-ktp-token-xyz' }
    );

    const res = await ketangpaiAdapter.sync(client, { now: FIXED_NOW });
    assert.equal(capturedToken, 'mock-ktp-token-xyz');
    assert.equal(res.ok, true);
    assert.equal(res.tasks.length, 1);
    assert.equal(res.tasks[0].type, 'homework');
  });

  it('icourse163Adapter uses NTESSTUDYSI csrfKey and splits peer_review deadlines', async () => {
    const client = createMockClient(
      [
        {
          match: 'getMocMemberInfo.rpc?csrfKey=mooc-csrf-99',
          response: {
            text: JSON.stringify({ code: 0, result: { id: 666, nickName: '慕课学习者' } }),
          },
        },
        {
          match: 'getMyLearnedCoursePanelList.rpc?csrfKey=mooc-csrf-99',
          response: {
            text: JSON.stringify({
              code: 0,
              result: {
                result: [{ id: 1, termId: 12005, name: '操作系统原理', schoolPanel: { name: '清华大学' } }],
              },
            }),
          },
        },
        {
          match: 'getLastLearnedMocTermDto.rpc?csrfKey=mooc-csrf-99',
          response: {
            text: JSON.stringify({
              code: 0,
              result: {
                mocTermDto: {
                  id: 12005,
                  courseName: '操作系统原理',
                  chapters: [
                    {
                      homeworks: [
                        {
                          id: 901,
                          name: '进程同步与死锁大作业',
                          deadline: Date.parse('2026-12-29T23:30:00+08:00'),
                          evaluateEnd: Date.parse('2027-01-02T23:30:00+08:00'),
                          finished: true,
                          evaluated: false,
                        },
                      ],
                      quizs: [],
                    },
                  ],
                  exams: [],
                },
              },
            }),
          },
        },
      ],
      { NTESSTUDYSI: 'mooc-csrf-99' }
    );

    const res = await icourse163Adapter.sync(client, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.tasks.length, 1, 'should emit homework only (no exams/peer_review)');
    assert.equal(res.tasks[0].remoteCompleted, true);
    assert.equal(res.tasks[0].type, 'homework');
  });

  it('syncPlatformsIsolated isolates AUTH_EXPIRED and RATE_LIMITED without blocking healthy platforms', async () => {
    const clients: Record<PlatformId, HttpClient> = {
      chaoxing: createMockClient([
        {
          match: 'visit/courses/list',
          response: { status: 200, url: 'https://passport2.chaoxing.com/login', text: '登录学习通' },
        },
      ]),
      yuketang: createMockClient([
        { match: '/v2/api/web/userinfo', response: { status: 429, text: 'Too Many Requests' } },
      ]),
      zhihuishu: createMockClient([
        { match: 'getLoginUserInfo', response: { text: JSON.stringify({ code: 200, result: { uuid: '1', realName: 'A' } }) } },
        { match: 'queryShareCourseInfo', response: { text: JSON.stringify({ code: 200, result: { courseOpenDtos: [] } }) } },
      ]),
      ketangpai: createMockClient(
        [
          { match: 'getUserBasinInfo', response: { text: JSON.stringify({ code: 10000, data: { uid: '1', username: 'B' } }) } },
          { match: 'semesterCourseList', response: { text: JSON.stringify({ code: 10000, data: [] }) } },
          { match: 'getTodoList', response: { text: JSON.stringify({ code: 10000, data: [] }) } },
        ],
        { token: 'mock-ktp-token' }
      ),
      icourse163: createMockClient(
        [
          { match: 'getMocMemberInfo', response: { text: JSON.stringify({ code: 0, result: { id: 1, nickName: 'C' } }) } },
          { match: 'getMyLearnedCoursePanelList', response: { text: JSON.stringify({ code: 0, result: { result: [] } }) } },
        ],
        { NTESSTUDYSI: 'mock-mooc-csrf' }
      ),
      campus: createMockClient([
        { match: '/api/users/me', response: { text: JSON.stringify({ id: 7, name: 'D' }) } },
        { match: '/api/my-courses', response: { text: JSON.stringify({ courses: [] }) } },
        { match: '/api/todos', response: { text: JSON.stringify({ todo_list: [] }) } },
      ]),
      unipus: createMockClient(
        [
          { match: '/api/account/user/info', response: { text: JSON.stringify({ code: 0, data: { id: 'u1', realName: 'E' } }) } },
          { match: 'getCourseListByStudent', response: { text: JSON.stringify({ code: 0, data: [] }) } },
        ],
        { dueflow_unipus_jwt: 'mock.jwt.token' }
      ),
    };

    const results = await syncPlatformsIsolated(
      ['chaoxing', 'yuketang', 'zhihuishu', 'ketangpai', 'icourse163', 'campus', 'unipus'],
      (p) => clients[p],
      { now: FIXED_NOW }
    );

    const byPlatform = Object.fromEntries(results.map((r) => [r.platform, r]));
    assert.equal(byPlatform.chaoxing.ok, false);
    assert.equal(byPlatform.chaoxing.errorCode, 'AUTH_EXPIRED');
    assert.equal(byPlatform.yuketang.ok, false);
    assert.equal(byPlatform.yuketang.errorCode, 'RATE_LIMITED');
    assert.equal(byPlatform.zhihuishu.ok, true);
    assert.equal(byPlatform.ketangpai.ok, true);
    assert.equal(byPlatform.icourse163.ok, true);
    assert.equal(byPlatform.campus.ok, true);
    assert.equal(byPlatform.unipus.ok, true);
  });

  it('regression: zhihuishu accepts getLoginUserInfo without uuid, maps flag=1 unsubmitted vs flag=2 submitted, and retries CAS 500', async () => {
    const casCookie = encodeURIComponent(JSON.stringify({ uuid: 'zhs-uuid-99', realName: '测试同学' }));
    let hwCallCount = 0;
    const client = createMockClient(
      [
        {
          match: 'login/getLoginUserInfo',
          response: {
            text: JSON.stringify({
              code: 200,
              result: { realName: '测试同学', headPicUrl: 'https://image.zhihuishu.com/a.png' },
            }),
          },
        },
        {
          match: 'queryShareCourseInfo',
          response: {
            text: JSON.stringify({
              code: 200,
              result: {
                courseOpenDtos: [
                  { recruitId: 1001, courseId: 2001, courseName: '马克思主义基本原理', teacherName: '李教授' },
                ],
              },
            }),
          },
        },
        {
          match: 'getStudentHomework',
          response: (_url, opts) => {
            hwCallCount += 1;
            // Simulate first POST redirected through CAS -> 500 aes error
            if (hwCallCount === 1) {
              return {
                text: JSON.stringify({ code: 500, msg: 'aes加密参数异常' }),
              };
            }
            if (opts?.body?.includes('flag-1')) {
              return {
                text: JSON.stringify({
                  status: '200',
                  rt: {
                    next: -1,
                    studentHomeworkList: [
                      {
                        id: 'stu-301',
                        examId: 'ex-301',
                        examName: '第一章单元测试',
                        endDate: '2026-12-30 23:59:59',
                        state: 1,
                      },
                    ],
                  },
                }),
              };
            }
            return {
              text: JSON.stringify({
                status: '200',
                rt: {
                  next: -1,
                  studentHomeworkList: [
                    {
                      id: 'stu-302',
                      examId: 'ex-302',
                      examName: '导论作业',
                      endDate: '2026-12-31 23:59:59',
                      state: 4,
                      score: '10',
                      totalScore: '10',
                    },
                  ],
                },
              }),
            };
          },
        },
        {
          match: 'findImportantReminderList',
          response: {
            text: JSON.stringify({
              status: '200',
              rt: [
                {
                  id: 701,
                  courseId: 8001,
                  courseName: '计算机网络',
                  name: '第 4 次实验作业',
                  type: 1,
                  endTime: Date.parse('2026-12-29T22:00:00+08:00'),
                  status: 2,
                  paperType: 1,
                },
                {
                  id: 702,
                  courseId: 8001,
                  courseName: '计算机网络',
                  name: '期末考试',
                  type: 2,
                  endTime: Date.parse('2027-01-10T10:00:00+08:00'),
                },
              ],
            }),
          },
        },
        {
          match: 'getMyCourseList',
          response: { text: JSON.stringify({ code: 200, result: [] }) },
        },
        {
          match: 'getStudentNoCommitExam',
          response: {
            text: JSON.stringify({
              status: '200',
              rt: {
                data: [
                  {
                    type: 2,
                    courseId: 2001,
                    recruitId: 1001,
                    courseName: '马克思主义基本原理',
                    examId: 'final-99',
                    examName: '马克思主义基本原理教程考试',
                  },
                ],
              },
            }),
          },
        },
      ],
      { CASLOGC: casCookie }
    );
    client.signZhihuishuGateway = async (_keyId, payload) => ({
      secretStr: payload.flag ? `signed-flag-${String(payload.flag)}` : 'signed-mock',
      date: Date.now(),
    });

    const login = await zhihuishuAdapter.checkLogin(client);
    assert.equal(login.loggedIn, true);
    assert.equal(login.accountName, '测试同学');

    const res = await zhihuishuAdapter.sync(client, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.courses.length, 2);
    assert.equal(res.tasks.length, 3, 'keeps flag=1 unsubmitted + flag=2 submitted + hike homework, skips type=2 exams');
    const unsubmitted = res.tasks.find((t) => t.title === '第一章单元测试');
    const submitted = res.tasks.find((t) => t.title === '导论作业');
    assert.equal(unsubmitted?.remoteCompleted, false);
    assert.equal(submitted?.remoteCompleted, true);
    assert.ok(res.tasks.every((t) => !t.title.includes('期末考试') && !t.title.includes('教程考试')));
  });

  it('regression: chaoxing uses courselistdata + workEnc and rejects unauthenticated <title>用户登录</title>', async () => {
    const unauthClient = createMockClient([
      {
        match: 'visit/courses/list',
        response: { status: 200, text: '<!DOCTYPE html><html><head><title>用户登录</title></head><body>course</body></html>' },
      },
    ]);
    const unauthCheck = await chaoxingAdapter.checkLogin(unauthClient);
    assert.equal(unauthCheck.loggedIn, false);
    const unauthSync = await chaoxingAdapter.sync(unauthClient, { now: FIXED_NOW });
    assert.equal(unauthSync.ok, false);
    assert.equal(unauthSync.errorCode, 'AUTH_EXPIRED');

    let capturedWorkUrl = '';
    const authClient = createMockClient([
      {
        match: 'visit/courses/list',
        response: { text: '<div class="course-list">我学的课</div>' },
      },
      {
        match: 'courselistdata',
        response: {
          text: `<li class="course clearfix" courseId="33001" clazzId="9901" personid="7701">
            <a href="https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=33001&amp;clazzid=9901&amp;cpi=7701&amp;enc=courseEnc1&amp;ut=s">
              <span class="course-name" title="操作系统">操作系统</span>
            </a></li>`,
        },
      },
      {
        match: '/mooc2-ans/mycourse/stu',
        response: {
          text: `<input type="hidden" id="workEnc" value="realWorkEnc99"/><input type="hidden" id="enc" value="realStuEnc88"/>`,
        },
      },
      {
        match: '/mooc2/work/list',
        response: (u) => {
          capturedWorkUrl = u;
          return {
            text: `<ul><li data="/mooc2/work/dowork?courseId=33001&amp;workId=555"><p class="overHidden2">实验二：进程调度</p><span class="status">未提交</span><div class="time notOver">剩余 2天4小时</div></li></ul>`,
          };
        },
      },
    ]);
    const res = await chaoxingAdapter.sync(authClient, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.ok(capturedWorkUrl.includes('enc=realWorkEnc99'), 'must send workEnc to mooc2/work/list');
    assert.ok(capturedWorkUrl.includes('stuenc=realStuEnc88'), 'must send stuenc to mooc2/work/list');
    assert.equal(res.tasks.length, 1);
    assert.equal(res.tasks[0].title, '实验二：进程调度');
  });

  it('regression: yuketang handles Array userinfo, object content, LMS chapter leaf_type=6 homeworks, and leaf_schedules', async () => {
    let seenXtbz = '';
    const client = createMockClient([
      {
        match: '/v2/api/web/userinfo',
        response: (_u, opts) => {
          seenXtbz = opts?.headers?.xtbz ?? '';
          return {
            text: JSON.stringify({
              errcode: 0,
              errmsg: 'Success',
              data: [{ user_id: 107985439, name: 'D71', school_number: '1262170' }],
            }),
          };
        },
      },
      {
        match: '/v2/api/web/courses/list',
        response: {
          text: JSON.stringify({
            errcode: 0,
            data: {
              list: [
                {
                  classroom_id: 33635093,
                  course: { id: 5467021, name: '中华优秀传统文化', university_id: 3199 },
                },
              ],
            },
          }),
        },
      },
      {
        match: '/v2/api/web/logs/learn/33635093',
        response: {
          text: JSON.stringify({
            errcode: 0,
            data: {
              activities: [
                {
                  id: 60628429,
                  type: 15,
                  courseware_id: '3861149',
                  title: '中华优秀传统文化 等',
                  content: { sku_id: 17145622, score_d: 1801411199000 },
                },
                {
                  id: 57554557,
                  type: 19,
                  courseware_id: '3487858',
                  title: '思想伦理模块平时作业',
                  content: { leaf_id: 90923167, leaf_type_id: 8143181, score_d: 1801411199000 },
                },
                { id: 102, type: 14, title: '11月6日授课' },
              ],
            },
          }),
        },
      },
      {
        match: '/mooc-api/v1/lms/learn/course/chapter',
        response: {
          text: JSON.stringify({
            success: true,
            data: {
              course_chapter: [
                {
                  id: 1,
                  name: '第一章 绪论',
                  section_leaf_list: [
                    {
                      id: 10,
                      name: '1-1',
                      leaf_list: [
                        { id: 93121505, name: '视频课', leaf_type: 0, score_deadline: 1801411199000 },
                        { id: 93121508, name: '章节作业', leaf_type: 6, score_deadline: 1801411199000 },
                        { id: 93121509, name: '期末考试', leaf_type: 5, score_deadline: 1801411199000 },
                      ],
                    },
                  ],
                },
              ],
            },
          }),
        },
      },
      {
        match: '/mooc-api/v1/lms/learn/course/schedule',
        response: {
          text: JSON.stringify({
            success: true,
            data: {
              leaf_schedules: {
                '90923167': { total: 1, done: 1 },
                '93121508': { total: 5, done: 2 },
              },
            },
          }),
        },
      },
    ]);
    const login = await yuketangAdapter.checkLogin(client);
    assert.equal(login.loggedIn, true);
    assert.equal(login.accountName, 'D71');

    const res = await yuketangAdapter.sync(client, { now: FIXED_NOW });
    assert.equal(seenXtbz, 'ykt');
    assert.equal(res.ok, true);
    assert.equal(res.tasks.length, 2, 'emits LMS chapter homework + standalone type=19 homework, skips videos/live/exams');

    const chapterHw = res.tasks.find((t) => t.title === '第一章 绪论 · 章节作业');
    assert.ok(chapterHw);
    assert.equal(chapterHw.remoteCompleted, false);

    const standaloneHw = res.tasks.find((t) => t.title === '思想伦理模块平时作业');
    assert.ok(standaloneHw);
    assert.equal(standaloneHw.remoteCompleted, true);
  });

  it('regression: zhihuishu silently renews expired API SESSION via passport CAS SSO and touches isLogin in keepAlive', async () => {
    let sessionRenewed = false;
    let isLoginHits = 0;
    let passportHits = 0;

    const client = createMockClient(
      [
        {
          match: 'login/getLoginUserInfo',
          response: () =>
            sessionRenewed
              ? { text: JSON.stringify({ code: 200, result: { realName: '续期同学' } }) }
              : { text: JSON.stringify({ code: 401, message: 'not login' }) },
        },
        {
          match: 'zhsuser/login/isLogin',
          response: () => {
            isLoginHits += 1;
            return { text: JSON.stringify({ status: 200, rt: true }) };
          },
        },
        {
          match: 'passport.zhihuishu.com/login?service=',
          response: () => {
            passportHits += 1;
            sessionRenewed = true;
            return { status: 200, url: 'https://onlineweb.zhihuishu.com/onlinestuh5', text: 'ok' };
          },
        },
      ],
      { CASTGC: 'TGT-mock-valid' }
    );

    const check = await zhihuishuAdapter.checkLogin(client);
    assert.equal(check.loggedIn, true);
    assert.equal(check.accountName, '续期同学');
    assert.equal(passportHits, 1, 'must traverse passport CAS SSO to re-mint API SESSION');

    const ka = await zhihuishuAdapter.keepAlive!(client);
    assert.equal(ka.loggedIn, true);
    assert.ok(isLoginHits >= 2, 'keepAlive must touch zhsuser/login/isLogin to refresh CASTGC idle TTL');
  });

  it('regression: icourse163 handles changeCookie.htm exchange, parses /home.htm window.webUser, termPanel.id, SPOC courses, and nested test.deadline/usedTryCount', async () => {
    let homeHits = 0;
    const client = createMockClient(
      [
        {
          match: '/home.htm',
          response: () => {
            homeHits += 1;
            if (homeHits === 1) {
              return {
                url: 'https://www.icourse163.org/passport/logingate/changeCookie.htm?type=study',
                text: '<html><script>location.href="/home.htm"</script></html>',
              };
            }
            return {
              text: `<script>window.webUser = { id:"1389276758", nickName:"西交测试同学", loginId:"u@163.com" };</script>`,
            };
          },
        },
        {
          match: 'getMyLearnedCoursePanelList.rpc',
          response: (_u, opts) => {
            if (opts?.body?.includes('courseType=2')) {
              return {
                text: JSON.stringify({
                  code: 0,
                  result: {
                    result: [
                      {
                        id: 1472625187,
                        shortName: '25SMATH',
                        name: '高等数学（二）',
                        termPanel: { id: 1474240541, courseId: 1472625187 },
                      },
                    ],
                  },
                }),
              };
            }
            return {
              text: JSON.stringify({
                code: 0,
                result: {
                  result: [
                    {
                      id: 1002529011,
                      shortName: '0305XJTU041',
                      name: '毛概',
                      termPanel: {
                        id: 1475361472,
                        courseId: 1002529011,
                        endTime: Date.parse('2026-01-10T00:00:00+08:00'),
                      },
                    },
                  ],
                },
              }),
            };
          },
        },
        {
          match: 'getLastLearnedMocTermDto.rpc',
          response: (_u, opts) => {
            if (opts?.body?.includes('1474240541')) {
              return {
                text: JSON.stringify({
                  code: 0,
                  result: {
                    mocTermDto: {
                      id: 1474240541,
                      courseName: '高等数学（二）',
                      chapters: [
                        {
                          name: '第一周',
                          homeworks: [],
                          quizs: [
                            {
                              id: 101,
                              contentId: 201,
                              name: '测验一',
                              test: {
                                id: 201,
                                deadline: Date.parse('2026-12-30T23:59:00+08:00'),
                                usedTryCount: 0,
                                userScore: null,
                                totalScore: 100,
                              },
                            },
                          ],
                        },
                      ],
                      exams: [{ id: 999, name: '期末考试' }],
                    },
                  },
                }),
              };
            }
            return {
              text: JSON.stringify({
                code: 0,
                result: {
                  mocTermDto: {
                    id: 1475361472,
                    courseName: '毛概',
                    chapters: [
                      {
                        name: '第一章',
                        homeworks: [
                          {
                            id: 301,
                            contentId: 401,
                            name: '单元作业',
                            test: {
                              id: 401,
                              deadline: Date.parse('2025-12-25T23:59:00+08:00'),
                              usedTryCount: 1,
                              userScore: 40,
                              totalScore: 40,
                            },
                          },
                          {
                            id: 302,
                            contentId: 402,
                            name: '历史结课未做作业',
                            test: {
                              id: 402,
                              deadline: Date.parse('2025-12-20T23:59:00+08:00'),
                              usedTryCount: 0,
                              userScore: null,
                            },
                          },
                        ],
                        quizs: [],
                      },
                    ],
                  },
                },
              }),
            };
          },
        },
      ],
      { NTESSTUDYSI: 'csrf-live-123' }
    );

    const login = await icourse163Adapter.checkLogin(client);
    assert.equal(login.loggedIn, true);
    assert.equal(login.accountName, '西交测试同学');

    const res = await icourse163Adapter.sync(client, { now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.courses.length, 2, 'merges MOOC + SPOC courses using termPanel.id');
    assert.equal(res.tasks.length, 2, 'captures unsubmitted quiz + submitted homework, skips exams');

    const q1 = res.tasks.find((t) => t.title === '测验一');
    assert.equal(q1?.remoteCompleted, false);
    assert.ok(q1?.dueAt);

    const hw1 = res.tasks.find((t) => t.title === '第一章 · 单元作业');
    assert.equal(hw1?.remoteCompleted, true);
  });

  it('campusAdapter (XJTU lms.xjtu.edu.cn) parses homework-activities & /api/todos and skips exams', async () => {
    const requestedUrls: string[] = [];
    const client = createMockClient([
      {
        match: '/api/users/me',
        response: (u) => {
          requestedUrls.push(u);
          return { text: JSON.stringify({ id: 2001, name: '西交同学', user_no: '2243711433' }) };
        },
      },
      {
        match: '/api/my-courses',
        response: {
          text: JSON.stringify({
            courses: [{ id: 8801, name: '数据结构基础', instructors: [{ name: '陈老师' }] }],
          }),
        },
      },
      {
        match: '/api/courses/8801/homework-activities',
        response: {
          text: JSON.stringify({
            homework_activities: [
              {
                id: 501,
                title: 'Lab 3: 红黑树实现',
                type: 'homework',
                end_time: '2026-12-30T15:59:00Z',
                submitted: false,
                user_submit_count: 0,
                uploads: [{ id: 1, name: '实验指导书.pdf' }],
              },
              {
                id: 502,
                title: 'Lab 2: 二叉堆',
                type: 'homework',
                end_time: '2026-12-20T15:59:00Z',
                submitted: true,
                user_submit_count: 1,
              },
            ],
          }),
        },
      },
      {
        match: '/api/todos',
        response: {
          text: JSON.stringify({
            todo_list: [
              { id: 501, title: 'Lab 3: 红黑树实现', course_id: 8801, course_name: '数据结构基础', type: 'homework', end_time: '2026-12-30T23:59:00+08:00' },
              { id: 503, title: '期末考试', course_id: 8801, course_name: '数据结构基础', type: 'exam', end_time: '2027-01-12T10:00:00+08:00' },
            ],
          }),
        },
      },
    ]);

    const res = await campusAdapter.sync(client, {
      campusSchool: 'xjtu',
      now: FIXED_NOW,
    });
    assert.ok(requestedUrls[0].startsWith('https://lms.xjtu.edu.cn/'));
    assert.equal(res.ok, true);
    assert.equal(res.accountName, '西交同学');
    assert.equal(res.courses.length, 1);
    assert.equal(res.tasks.length, 2, 'deduplicates todo with homework-activities and skips exam');
    const lab3 = res.tasks.find((t) => t.title.includes('红黑树'));
    assert.equal(lab3?.remoteCompleted, false, 'instructor uploads must NOT mark unsubmitted homework completed');
    assert.equal(lab3?.dueAt, '2026-12-30T15:59:00.000Z', 'ISO UTC Z timestamp must preserve exact UTC time');
    assert.equal(res.tasks.find((t) => t.title.includes('二叉堆'))?.remoteCompleted, true);
  });

  it('unipusAdapter handles U校园 5.0 code=1 value schema, u-platform=2/u-app-id=39, and /api/hwucs/student/work/list status 0/1/2', async () => {
    let seenAuth = '';
    const client = createMockClient(
      [
        {
          match: '/api/account/user/info',
          response: (_u, opts) => {
            seenAuth = opts?.headers?.Authorization ?? '';
            return {
              text: JSON.stringify({
                code: 1,
                msg: 'SUCCESS',
                value: { userInfo: { ssoId: 'sso-9', name: '孙同学' } },
              }),
            };
          },
        },
        {
          match: 'getCourseListByStudent',
          response: {
            text: JSON.stringify({
              code: 1,
              msg: 'SUCCESS',
              value: {
                courseList: [
                  { id: 431156, schCourseId: 43865, name: '大英视听说B（1）', courseResourceList: [] },
                ],
              },
            }),
          },
        },
        {
          match: '/api/hwucs/student/work/list',
          response: (_u, opts) => {
            if (opts?.body?.includes('"status":0')) {
              return {
                text: JSON.stringify({
                  code: 1,
                  value: {
                    total: 1,
                    dataList: [
                      {
                        id: 'hw-1',
                        courseId: '43865',
                        courseName: '大英视听说B（1）',
                        name: 'Unit 5 听力与口语作业',
                        endTime: '2026-12-31 23:59:00',
                        submitStatus: 0,
                        workType: 2,
                      },
                    ],
                  },
                }),
              };
            }
            if (opts?.body?.includes('"status":2')) {
              return {
                text: JSON.stringify({
                  code: 1,
                  value: {
                    total: 1,
                    dataList: [
                      {
                        id: 'hw-2',
                        courseId: '43865',
                        courseName: '大英视听说B（1）',
                        name: '课堂小测 2026/12/23',
                        endTime: Date.parse('2026-12-31T18:56:59+08:00'),
                        submitStatus: 2,
                        score: 97.5,
                        totalPoints: 100,
                        workType: 1,
                      },
                    ],
                  },
                }),
              };
            }
            return {
              text: JSON.stringify({
                code: 1,
                value: { total: 0, dataList: null },
              }),
            };
          },
        },
      ],
      { dueflow_unipus_jwt: 'jwt.unipus.mock' }
    );

    const res = await unipusAdapter.sync(client, { now: FIXED_NOW });
    assert.equal(seenAuth, 'jwt.unipus.mock');
    assert.equal(res.ok, true);
    assert.equal(res.accountName, '孙同学');
    assert.equal(res.courses.length, 1, 'should deduplicate schCourseId 43865 into course 431156');
    assert.equal(res.tasks.length, 2);
    assert.equal(res.tasks.find((t) => t.title.includes('Unit 5'))?.remoteCompleted, false);
    assert.equal(res.tasks.find((t) => t.title.includes('课堂小测'))?.remoteCompleted, true);
  });

  it('submitPlatformFeedbackToFeishu validates inputs and sends structured Feishu post payload', async () => {
    assert.throws(() => normalizePlatformFeedback({ platformName: '', platformUrl: 'pintia.cn', contact: 'wx' }));
    assert.throws(() => normalizePlatformFeedback({ platformName: 'PTA', platformUrl: 'not-a-url', contact: 'wx' }));
    assert.throws(() => normalizePlatformFeedback({ platformName: 'PTA', platformUrl: 'pintia.cn', contact: '' }));

    let capturedUrl = '';
    let capturedBody = '';
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 });
    }) as typeof fetch;

    const result = await submitPlatformFeedbackToFeishu(
      { platformName: 'PTA 拼题A', platformUrl: 'pintia.cn', contact: 'wx_student123' },
      { fetchImpl: mockFetch, sourceLabel: 'Test' }
    );
    assert.equal(result.ok, true);
    assert.ok(capturedUrl.includes('open.feishu.cn/open-apis/bot/v2/hook/'));
    const parsed = JSON.parse(capturedBody);
    assert.equal(parsed.msg_type, 'post');
    assert.ok(capturedBody.includes('https://pintia.cn/'));
    assert.ok(capturedBody.includes('PTA 拼题A'));
    assert.ok(capturedBody.includes('wx_student123'));
  });
});
