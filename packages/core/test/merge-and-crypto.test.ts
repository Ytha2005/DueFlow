import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDemoDataset,
  buildPairingUrl,
  buildTaskId,
  computeDashboardStats,
  decryptVaultPayload,
  encryptVaultPayload,
  formatCountdown,
  generateSyncCredentials,
  getTaskUrgency,
  mergeOverlays,
  mergePlatformTasks,
  parsePairingHash,
} from '../src/index.js';
import type { SyncVaultPayload, TaskItem, UserTaskOverlay } from '../src/types.js';

describe('@dueflow/core merge, deduplication, and urgency', () => {
  it('idempotently deduplicates repeated syncs and preserves local completed/pinned/note', () => {
    const baseTime = '2026-12-28T08:00:00.000Z';
    const existing: TaskItem[] = [
      {
        id: buildTaskId('chaoxing', 'work-101-1'),
        externalId: 'work-101-1',
        platform: 'chaoxing',
        courseId: 'chaoxing:course:101',
        courseName: '数据结构与算法',
        title: '第 1 次作业',
        type: 'homework',
        dueAt: '2026-12-29T15:00:00.000Z',
        remoteCompleted: false,
        completed: false,
        pinned: false,
        note: '',
        url: 'https://mooc1.chaoxing.com/work/1',
        description: '',
        syncedAt: baseTime,
        updatedAt: baseTime,
      },
      {
        id: buildTaskId('yuketang', 'std-99-2'),
        externalId: 'std-99-2',
        platform: 'yuketang',
        courseId: 'yuketang:course:99',
        courseName: '概率论与数理统计',
        title: '随堂测验',
        type: 'quiz',
        dueAt: '2026-12-30T12:00:00.000Z',
        remoteCompleted: false,
        completed: false,
        pinned: false,
        note: '',
        url: 'https://www.yuketang.cn/v2/web/studentCards/99/2',
        description: '',
        syncedAt: baseTime,
        updatedAt: baseTime,
      },
    ];

    const overlays: Record<string, UserTaskOverlay> = {
      'chaoxing:work-101-1': {
        completed: true,
        pinned: true,
        note: '已在本地提前写完草稿',
        updatedAt: '2026-12-28T09:00:00.000Z',
      },
    };

    const incomingDuplicate: TaskItem[] = [
      { ...existing[0], title: '第 1 次作业（更新标题）', syncedAt: '2026-12-28T10:00:00.000Z' },
      { ...existing[0], title: '第 1 次作业（旧快照）', syncedAt: '2026-12-28T07:00:00.000Z' },
    ];

    const merged = mergePlatformTasks(existing, 'chaoxing', incomingDuplicate, overlays);
    assert.equal(merged.length, 2, 'must keep other platform and deduplicate chaoxing task');

    const cx = merged.find((t) => t.id === 'chaoxing:work-101-1');
    assert.ok(cx);
    assert.equal(cx.title, '第 1 次作业（更新标题）');
    assert.equal(cx.completed, true, 'must preserve user local completed state');
    assert.equal(cx.pinned, true, 'must preserve user local pinned state');
    assert.equal(cx.note, '已在本地提前写完草稿', 'must preserve user local note');
  });

  it('merges desktop and mobile PWA overlays with Last-Write-Wins semantics', () => {
    const local: Record<string, UserTaskOverlay> = {
      'ketangpai:hw-1': { completed: false, note: '旧备注', updatedAt: '2026-12-28T08:00:00.000Z' },
      'ketangpai:hw-2': { pinned: true, updatedAt: '2026-12-28T10:00:00.000Z' },
    };
    const remote: Record<string, UserTaskOverlay> = {
      'ketangpai:hw-1': { completed: true, note: '手机端勾选完成', updatedAt: '2026-12-28T09:30:00.000Z' },
      'ketangpai:hw-2': { pinned: false, updatedAt: '2026-12-28T07:00:00.000Z' },
    };

    const merged = mergeOverlays(local, remote);
    assert.equal(merged['ketangpai:hw-1'].completed, true);
    assert.equal(merged['ketangpai:hw-1'].note, '手机端勾选完成');
    assert.equal(merged['ketangpai:hw-2'].pinned, true);
  });

  it('classifies urgency levels, countdowns, and generates complete 5-platform demo dataset', () => {
    const fixedNow = new Date('2026-12-28T10:00:00+08:00');
    const demo = buildDemoDataset(fixedNow);

    assert.equal(demo.courses.length, 5);
    assert.ok(demo.tasks.length >= 8);
    assert.ok(demo.tasks.every((t) => t.type === 'homework'));

    const platformsSeen = new Set(demo.tasks.map((t) => t.platform));
    assert.deepEqual(
      [...platformsSeen].sort(),
      ['chaoxing', 'icourse163', 'ketangpai', 'yuketang', 'zhihuishu']
    );

    const urgencies = new Set(demo.tasks.map((t) => getTaskUrgency(t, fixedNow)));
    assert.ok(urgencies.has('overdue'));
    assert.ok(urgencies.has('urgent6h'));
    assert.ok(urgencies.has('week'));
    assert.ok(urgencies.has('completed'));

    const stats = computeDashboardStats(demo.tasks, demo.platforms, fixedNow);
    assert.equal(stats.connectedPlatforms, 5);
    assert.ok(stats.urgent24h >= 3);

    const cd = formatCountdown(demo.tasks[0].dueAt, fixedNow);
    assert.equal(cd.isOverdue, false);
    assert.equal(cd.compact, '3h12m');
  });
});

describe('@dueflow/core AES-256-GCM E2EE mobile vault crypto', () => {
  it('encrypts, decrypts, builds hash pairing URL, and rejects wrong key', async () => {
    const creds = generateSyncCredentials();
    const otherCreds = generateSyncCredentials();
    const demo = buildDemoDataset(new Date('2026-12-28T10:00:00+08:00'));

    const payload: SyncVaultPayload = {
      schemaVersion: 1,
      exportedAt: '2026-12-28T02:00:00.000Z',
      sourceDevice: 'desktop',
      tasks: demo.tasks,
      courses: demo.courses,
      overlays: {},
      platformSummary: [
        { platform: 'chaoxing', connected: true, taskCount: 3 },
      ],
    };

    const envelope = await encryptVaultPayload(payload, creds.secretKey, 2);
    assert.equal(envelope.alg, 'AES-256-GCM');
    assert.equal(envelope.version, 2);
    assert.ok(!envelope.ciphertext.includes('计算机组成原理'));

    const decrypted = await decryptVaultPayload(envelope, creds.secretKey);
    assert.equal(decrypted.tasks.length, demo.tasks.length);
    assert.equal(decrypted.tasks[0].title, demo.tasks[0].title);

    await assert.rejects(() => decryptVaultPayload(envelope, otherCreds.secretKey));

    const url = buildPairingUrl('https://sync.dueflow.local/', creds.syncId, creds.secretKey);
    assert.ok(url.includes('/#sync='));
    const parsed = parsePairingHash(url);
    assert.deepEqual(parsed, {
      syncId: creds.syncId,
      secretKey: creds.secretKey,
      serverUrl: 'https://sync.dueflow.local',
    });
  });
});
