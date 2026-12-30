import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildFeishuCapturePayloads,
  buildSanitizedCaptureReport,
  classifyStorageValueShape,
  formatCaptureReportPreview,
  isLikelyLoginUrl,
  normalizePathnameForDedup,
  redactJsonValue,
  sanitizeRequestHeaders,
  shouldIgnoreCapturedRequest,
  submitPlatformCaptureToFeishu,
} from '../src/index.js';

describe('@dueflow/core guided platform capture sanitizer & Feishu reporter', () => {
  it('filters static assets, telemetry hosts, and preflight requests', () => {
    assert.equal(
      shouldIgnoreCapturedRequest({
        method: 'GET',
        url: 'https://lms.example.edu.cn/static/app.bundle.js',
        status: 200,
        resourceType: 'Script',
      }),
      true
    );
    assert.equal(
      shouldIgnoreCapturedRequest({
        method: 'OPTIONS',
        url: 'https://lms.example.edu.cn/api/homework',
        status: 204,
      }),
      true
    );
    assert.equal(
      shouldIgnoreCapturedRequest({
        method: 'GET',
        url: 'https://hm.baidu.com/hm.gif?si=abc',
        status: 200,
      }),
      true
    );
    assert.equal(
      shouldIgnoreCapturedRequest({
        method: 'GET',
        url: 'https://lms.example.edu.cn/api/v1/homework/list',
        status: 200,
        contentType: 'application/json; charset=utf-8',
        resourceType: 'XHR',
      }),
      false
    );
  });

  it('classifies storage values strictly by shape without leaking secrets', () => {
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.abcDEF123456';
    assert.equal(classifyStorageValueShape(fakeJwt), 'jwt');
    assert.equal(
      classifyStorageValueShape(JSON.stringify({ tokenInfo: { jwt: fakeJwt }, userInfo: {} })),
      'json(keys: tokenInfo, userInfo)'
    );
    assert.equal(classifyStorageValueShape('super_secret_token_value'), 'string(len=24)');
    assert.equal(classifyStorageValueShape('true'), 'boolean');
  });

  it('redacts all credentials, headers, query values, and PII in sanitized reports', () => {
    const secretJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiI5OTk5OSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6y';
    const secretCookie = 'JSESSIONID=SECRET_COOKIE_VALUE_XYZ987';
    const secretPassword = 'MySuperSecretPassword!2026';
    const secretPhone = '13812345678';
    const secretEmail = 'student.alice@example.edu.cn';
    const secretIdCard = '51010420040101123X';
    const secretStudentNo = '2024141460999';

    assert.equal(isLikelyLoginUrl('https://id.example.edu.cn/cas/login?service=abc'), true);
    assert.equal(normalizePathnameForDedup('/api/courses/10452/homework/9881'), '/api/courses/{id}/homework/{id}');

    const headers = sanitizeRequestHeaders({
      Authorization: `Bearer ${secretJwt}`,
      Cookie: secretCookie,
      'x-csrftoken': 'abcdef1234567890abcdef1234567890',
      xtbz: 'cloud',
      Referer: 'https://lms.example.edu.cn/course/101?ticket=ST-SECRET-TICKET',
      'User-Agent': 'Mozilla/5.0',
    });
    assert.equal(headers.xtbz, 'cloud');
    assert.equal(headers.referer, 'https://lms.example.edu.cn/course/101');
    assert.ok(headers.authorization?.includes('<REDACTED'));
    assert.ok(!JSON.stringify(headers).includes(secretJwt));
    assert.ok(!JSON.stringify(headers).includes('SECRET_COOKIE_VALUE'));
    assert.ok(!JSON.stringify(headers).includes('ST-SECRET-TICKET'));

    const report = buildSanitizedCaptureReport({
      feedback: {
        platformName: '示例大学教学平台',
        platformUrl: 'lms.example.edu.cn',
        contact: 'qq_123456',
      },
      sourceLabel: 'Test Runner',
      visitedPages: [
        'https://lms.example.edu.cn/my-courses?ticket=ST-SECRET-TICKET',
        'https://lms.example.edu.cn/course/101/homework?token=SECRET',
      ],
      cookieMeta: [
        { domain: '.example.edu.cn', name: 'JSESSIONID', httpOnly: true, secure: true },
      ],
      storageMeta: [
        { origin: 'https://lms.example.edu.cn', area: 'localStorage', key: 'auth_jwt', valueShape: 'jwt' },
      ],
      exchanges: [
        // Login POST must never retain request/response body
        {
          method: 'POST',
          url: 'https://id.example.edu.cn/cas/login?service=https://lms.example.edu.cn',
          status: 302,
          contentType: 'application/json',
          requestBody: JSON.stringify({ username: secretStudentNo, password: secretPassword }),
          responseBody: JSON.stringify({ token: secretJwt }),
        },
        // Duplicate course homework endpoints should dedupe into one entry with hits=2 and array pruned to 2
        {
          method: 'GET',
          url: 'https://lms.example.edu.cn/api/courses/101/homework-activities?page=1&secretToken=AAA',
          status: 200,
          contentType: 'application/json',
          requestHeaders: {
            Authorization: `Bearer ${secretJwt}`,
            'x-requested-with': 'XMLHttpRequest',
          },
          responseBody: JSON.stringify({
            student: {
              realName: '张三',
              studentNo: secretStudentNo,
              phone: secretPhone,
              email: secretEmail,
              idCard: secretIdCard,
              accessToken: secretJwt,
            },
            homework_activities: [
              { id: 1, title: '第 1 次作业', end_time: '2026-12-31 23:59', submitted: false, note: `联系 ${secretPhone}` },
              { id: 2, title: '第 2 次作业', end_time: '2027-01-05 23:59', submitted: true },
              { id: 3, title: '第 3 次作业', end_time: '2027-01-10 23:59', submitted: false },
            ],
          }),
        },
        {
          method: 'GET',
          url: 'https://lms.example.edu.cn/api/courses/202/homework-activities?page=1',
          status: 200,
          contentType: 'application/json',
          responseBody: JSON.stringify({ homework_activities: [] }),
        },
        // Low relevance background ping
        {
          method: 'GET',
          url: 'https://lms.example.edu.cn/api/banner/theme',
          status: 200,
          contentType: 'application/json',
          responseBody: JSON.stringify({ theme: 'light' }),
        },
      ],
      now: new Date('2026-12-30T15:30:00+08:00'),
    });

    const preview = formatCaptureReportPreview(report);

    // Zero credential / PII leakage assertions
    for (const leaked of [
      secretJwt,
      secretCookie,
      secretPassword,
      secretPhone,
      secretEmail,
      secretIdCard,
      secretStudentNo,
      'ST-SECRET-TICKET',
      '张三',
    ]) {
      assert.equal(preview.includes(leaked), false, `Preview leaked sensitive string: ${leaked}`);
    }

    assert.equal(report.visitedPages[0], 'https://lms.example.edu.cn/my-courses');
    assert.equal(report.endpoints[0].relevance, 'high');
    assert.equal(report.endpoints[0].pathname, '/api/courses/{id}/homework-activities');
    assert.equal(report.endpoints[0].hits, 2);

    const sample = report.endpoints[0].responseBodySample as {
      homework_activities: unknown[];
    };
    assert.equal(sample.homework_activities.length, 3); // 2 items + "...(+1 more)"
    assert.equal(sample.homework_activities[2], '...(+1 more)');
  });

  it('splits large capture reports cleanly across multiple Feishu webhook messages', async () => {
    const bigEndpoints = Array.from({ length: 20 }, (_, i) => ({
      method: 'GET',
      url: `https://lms.example.edu.cn/api/v1/course/${i + 1}/homework-list-${i}`,
      status: 200,
      contentType: 'application/json',
      responseBody: JSON.stringify({
        courseName: `数据结构与算法实验课程_${i}`,
        homework_activities: [
          {
            id: i * 10 + 1,
            title: `第 ${i + 1} 次综合实验报告与课后编程作业提交说明`,
            deadline: '2026-12-31 23:59:00',
            submitted: false,
            description: '请按模板完成实验报告并提交源码压缩包'.repeat(4),
          },
          {
            id: i * 10 + 2,
            title: `第 ${i + 1} 次课堂测验与作业互评任务`,
            deadline: '2027-01-03 23:59:00',
            submitted: true,
          },
        ],
      }),
    }));

    const report = buildSanitizedCaptureReport({
      feedback: {
        platformName: '测试高校教学平台',
        platformUrl: 'https://lms.example.edu.cn',
        contact: 'qq_999',
      },
      sourceLabel: 'DueFlow Desktop (win32 v0.1.0)',
      visitedPages: ['https://lms.example.edu.cn/courses'],
      cookieMeta: [{ domain: '.example.edu.cn', name: 'SESSION', httpOnly: true, secure: true }],
      storageMeta: [],
      exchanges: bigEndpoints,
      now: new Date('2026-12-30T16:00:00+08:00'),
    });

    const payloads = buildFeishuCapturePayloads(report);
    assert.ok(payloads.length >= 2, `Expected multi-part split, got ${payloads.length}`);
    for (const p of payloads) {
      const text = p.content.post.zh_cn.content[0][0].text;
      assert.ok(text.length <= 8200, `Chunk too large for Feishu webhook: ${text.length}`);
    }

    const postedTitles: string[] = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      postedTitles.push(body.content.post.zh_cn.title);
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 });
    }) as typeof fetch;

    const sendRes = await submitPlatformCaptureToFeishu(report, {
      fetchImpl: mockFetch,
      partDelayMs: 0,
    });
    assert.equal(sendRes.ok, true);
    assert.equal(sendRes.partsSent, payloads.length);
    assert.equal(postedTitles.length, payloads.length);
    assert.ok(postedTitles[0].includes(`[1/${payloads.length}]`));
  });

  it('handles deep nested objects safely in redactJsonValue', () => {
    let deep: Record<string, unknown> = { leaf: 'ok', password: 'secret' };
    for (let i = 0; i < 10; i += 1) {
      deep = { nested: deep };
    }
    const redacted = redactJsonValue(deep);
    assert.ok(!JSON.stringify(redacted).includes('secret'));
    assert.ok(JSON.stringify(redacted).includes('{Object}'));
  });
});
