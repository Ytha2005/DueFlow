import { buildCourseId, buildTaskId } from './merge.js';
import type { CourseItem, PlatformConnectionState, PlatformId, TaskItem } from './types.js';

function addHours(base: Date, hours: number, minutes = 0): string {
  const d = new Date(base.getTime() + hours * 3600 * 1000 + minutes * 60 * 1000);
  return d.toISOString();
}

function onDayAt(base: Date, offsetDays: number, hour: number, minute: number): string {
  const d = new Date(base);
  d.setDate(d.getDate() + offsetDays);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

export interface DemoDataset {
  courses: CourseItem[];
  tasks: TaskItem[];
  platforms: Record<PlatformId, PlatformConnectionState>;
}

/**
 * Generates a realistic 5-platform homework-only showcase dataset anchored to `now`.
 */
export function buildDemoDataset(now: Date = new Date()): DemoDataset {
  const syncedAt = new Date(now.getTime() - 4 * 60 * 1000).toISOString();

  const courses: CourseItem[] = [
    {
      id: buildCourseId('ketangpai', 'co-2026-fall'),
      externalId: 'co-2026-fall',
      platform: 'ketangpai',
      name: '计算机组成原理',
      url: 'https://www.ketangpai.com/',
      resources: [],
      syncedAt,
    },
    {
      id: buildCourseId('chaoxing', 'ds-2026-fall'),
      externalId: 'ds-2026-fall',
      platform: 'chaoxing',
      name: '数据结构与算法',
      url: 'https://i.chaoxing.com/',
      resources: [],
      syncedAt,
    },
    {
      id: buildCourseId('yuketang', 'prob-2026-fall'),
      externalId: 'prob-2026-fall',
      platform: 'yuketang',
      name: '概率论与数理统计',
      url: 'https://changjiang.yuketang.cn/web',
      resources: [],
      syncedAt,
    },
    {
      id: buildCourseId('zhihuishu', 'eng4-2026-fall'),
      externalId: 'eng4-2026-fall',
      platform: 'zhihuishu',
      name: '大学英语（四）',
      url: 'https://onlineweb.zhihuishu.com/onlinestuh5',
      resources: [],
      syncedAt,
    },
    {
      id: buildCourseId('icourse163', 'os-2026-fall'),
      externalId: 'os-2026-fall',
      platform: 'icourse163',
      name: '操作系统原理',
      url: 'https://www.icourse163.org/',
      resources: [],
      syncedAt,
    },
  ];

  const tasks: TaskItem[] = [
    {
      id: buildTaskId('ketangpai', 'demo-co-hw3'),
      externalId: 'demo-co-hw3',
      platform: 'ketangpai',
      courseId: courses[0].id,
      courseName: '计算机组成原理',
      title: '第 3 次实验作业：单周期 RISC-V CPU 仿真报告',
      type: 'homework',
      dueAt: addHours(now, 3, 12),
      remoteCompleted: false,
      completed: false,
      pinned: true,
      note: '',
      url: 'https://www.ketangpai.com/',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('chaoxing', 'demo-ds-hw7'),
      externalId: 'demo-ds-hw7',
      platform: 'chaoxing',
      courseId: courses[1].id,
      courseName: '数据结构与算法',
      title: '第 7 次作业：Dijkstra 与 Kruskal 手算推导',
      type: 'homework',
      dueAt: addHours(now, 5, 25),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://i.chaoxing.com/',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('yuketang', 'demo-prob-hw5'),
      externalId: 'demo-prob-hw5',
      platform: 'yuketang',
      courseId: courses[2].id,
      courseName: '概率论与数理统计',
      title: '第 5 章课后作业：大数定律与中心极限定理',
      type: 'homework',
      dueAt: addHours(now, 14, 30),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://changjiang.yuketang.cn/web',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('chaoxing', 'demo-ds-hw8'),
      externalId: 'demo-ds-hw8',
      platform: 'chaoxing',
      courseId: courses[1].id,
      courseName: '数据结构与算法',
      title: '第 8 次作业：校园导航最短路径代码提交',
      type: 'homework',
      dueAt: onDayAt(now, 2, 20, 0),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://i.chaoxing.com/',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('zhihuishu', 'demo-eng-unit6'),
      externalId: 'demo-eng-unit6',
      platform: 'zhihuishu',
      courseId: courses[3].id,
      courseName: '大学英语（四）',
      title: 'Unit 6 英文短文写作作业',
      type: 'homework',
      dueAt: onDayAt(now, 2, 22, 0),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://onlineweb.zhihuishu.com/onlinestuh5',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('icourse163', 'demo-os-hw4'),
      externalId: 'demo-os-hw4',
      platform: 'icourse163',
      courseId: courses[4].id,
      courseName: '操作系统原理',
      title: '第 4 单元作业：分页机制与页面置换算法分析',
      type: 'homework',
      dueAt: onDayAt(now, 3, 23, 30),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://www.icourse163.org/',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('ketangpai', 'demo-co-hw6'),
      externalId: 'demo-co-hw6',
      platform: 'ketangpai',
      courseId: courses[0].id,
      courseName: '计算机组成原理',
      title: '第 6 次书面作业：Cache 映射方式与命中率计算',
      type: 'homework',
      dueAt: onDayAt(now, 4, 23, 59),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://www.ketangpai.com/',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    {
      id: buildTaskId('yuketang', 'demo-prob-pre'),
      externalId: 'demo-prob-pre',
      platform: 'yuketang',
      courseId: courses[2].id,
      courseName: '概率论与数理统计',
      title: '第 5 章预习作业（可补交）',
      type: 'homework',
      dueAt: addHours(now, -4, -15),
      remoteCompleted: false,
      completed: false,
      pinned: false,
      note: '',
      url: 'https://changjiang.yuketang.cn/web',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
    // Official-site submitted item (automatically hidden in UI, proves remoteCompleted filtering)
    {
      id: buildTaskId('chaoxing', 'demo-ds-hw6'),
      externalId: 'demo-ds-hw6',
      platform: 'chaoxing',
      courseId: courses[1].id,
      courseName: '数据结构与算法',
      title: '第 6 次作业：二叉树遍历与哈夫曼编码',
      type: 'homework',
      dueAt: onDayAt(now, -1, 22, 0),
      remoteCompleted: true,
      completed: true,
      pinned: false,
      note: '',
      url: 'https://i.chaoxing.com/',
      description: '',
      syncedAt,
      updatedAt: syncedAt,
    },
  ];

  const platforms: Record<PlatformId, PlatformConnectionState> = {
    chaoxing: {
      platform: 'chaoxing',
      connected: true,
      accountName: '林同学',
      lastCheckedAt: syncedAt,
      lastSyncedAt: syncedAt,
      taskCount: tasks.filter((t) => t.platform === 'chaoxing' && !t.remoteCompleted).length,
      courseCount: 1,
    },
    yuketang: {
      platform: 'yuketang',
      connected: true,
      accountName: '长江雨课堂',
      lastCheckedAt: syncedAt,
      lastSyncedAt: syncedAt,
      taskCount: tasks.filter((t) => t.platform === 'yuketang' && !t.remoteCompleted).length,
      courseCount: 1,
      domainVariant: 'changjiang',
    },
    zhihuishu: {
      platform: 'zhihuishu',
      connected: true,
      accountName: '智慧树',
      lastCheckedAt: syncedAt,
      lastSyncedAt: syncedAt,
      taskCount: tasks.filter((t) => t.platform === 'zhihuishu' && !t.remoteCompleted).length,
      courseCount: 1,
    },
    ketangpai: {
      platform: 'ketangpai',
      connected: true,
      accountName: '课堂派',
      lastCheckedAt: syncedAt,
      lastSyncedAt: syncedAt,
      taskCount: tasks.filter((t) => t.platform === 'ketangpai' && !t.remoteCompleted).length,
      courseCount: 1,
    },
    icourse163: {
      platform: 'icourse163',
      connected: true,
      accountName: '中国大学 MOOC',
      lastCheckedAt: syncedAt,
      lastSyncedAt: syncedAt,
      taskCount: tasks.filter((t) => t.platform === 'icourse163' && !t.remoteCompleted).length,
      courseCount: 1,
    },
    campus: {
      platform: 'campus',
      connected: false,
      taskCount: 0,
      courseCount: 0,
    },
    unipus: {
      platform: 'unipus',
      connected: false,
      taskCount: 0,
      courseCount: 0,
    },
  };

  return { courses, tasks, platforms };
}
