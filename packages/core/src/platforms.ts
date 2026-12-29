import type { CampusSchoolId, PlatformId, PlatformMeta, YuketangVariant } from './types.js';

export const YUKETANG_VARIANTS: Record<
  YuketangVariant,
  { id: YuketangVariant; label: string; host: string; loginUrl: string }
> = {
  standard: {
    id: 'standard',
    label: '雨课堂（标准版）',
    host: 'www.yuketang.cn',
    loginUrl: 'https://www.yuketang.cn/web',
  },
  changjiang: {
    id: 'changjiang',
    label: '长江雨课堂',
    host: 'changjiang.yuketang.cn',
    loginUrl: 'https://changjiang.yuketang.cn/web',
  },
  hetang: {
    id: 'hetang',
    label: '荷塘雨课堂',
    host: 'pro.yuketang.cn',
    loginUrl: 'https://pro.yuketang.cn/web',
  },
  huanghe: {
    id: 'huanghe',
    label: '黄河雨课堂',
    host: 'huanghe.yuketang.cn',
    loginUrl: 'https://huanghe.yuketang.cn/web',
  },
};

export interface CampusSchoolConfig {
  id: CampusSchoolId;
  name: string;
  platformName: string;
  host: string;
  baseUrl: string;
  engine: 'tronclass';
  domains: string[];
}

export const CAMPUS_SCHOOLS: Record<CampusSchoolId, CampusSchoolConfig> = {
  xjtu: {
    id: 'xjtu',
    name: '西安交通大学',
    platformName: '思源学堂',
    host: 'lms.xjtu.edu.cn',
    baseUrl: 'https://lms.xjtu.edu.cn',
    engine: 'tronclass',
    domains: ['lms.xjtu.edu.cn', 'identity1.xjtu.edu.cn', 'login.xjtu.edu.cn', 'org.xjtu.edu.cn'],
  },
};

export const CAMPUS_SCHOOL_ORDER: CampusSchoolId[] = ['xjtu'];

export function getCampusSchoolConfig(schoolId: CampusSchoolId = 'xjtu'): CampusSchoolConfig {
  return CAMPUS_SCHOOLS[schoolId] ?? CAMPUS_SCHOOLS.xjtu;
}

export const PLATFORM_ORDER: PlatformId[] = [
  'chaoxing',
  'yuketang',
  'zhihuishu',
  'ketangpai',
  'icourse163',
  'campus',
  'unipus',
];

export const PLATFORM_META: Record<PlatformId, PlatformMeta> = {
  chaoxing: {
    id: 'chaoxing',
    name: '超星学习通',
    shortName: '学习通',
    color: '#2563EB',
    badgeBg: 'rgba(37, 99, 235, 0.12)',
    badgeText: '#1D4ED8',
    domains: ['chaoxing.com', 'mooc2-ans.chaoxing.com', 'mooc1.chaoxing.com', 'passport2.chaoxing.com'],
    loginUrl: 'https://passport2.chaoxing.com/login?fid=&newversion=true&refer=https%3A%2F%2Fi.chaoxing.com',
    description: '读取已选课程、未交作业与在线测验截止时间，不涉及任何刷课或自动作答。',
  },
  yuketang: {
    id: 'yuketang',
    name: '雨课堂',
    shortName: '雨课堂',
    color: '#7C3AED',
    badgeBg: 'rgba(124, 58, 237, 0.12)',
    badgeText: '#6D28D9',
    domains: [
      'www.yuketang.cn',
      'changjiang.yuketang.cn',
      'pro.yuketang.cn',
      'huanghe.yuketang.cn',
    ],
    loginUrl: YUKETANG_VARIANTS.standard.loginUrl,
    description: '支持标准版 / 长江 / 荷塘 / 黄河雨课堂域名切换，只读汇总课件与作业 DDL。',
  },
  zhihuishu: {
    id: 'zhihuishu',
    name: '智慧树',
    shortName: '智慧树',
    color: '#EA580C',
    badgeBg: 'rgba(234, 88, 12, 0.12)',
    badgeText: '#C2410C',
    domains: [
      'zhihuishu.com',
      'passport.zhihuishu.com',
      'login.zhihuishu.com',
      'user.zhihuishu.com',
      'onlineweb.zhihuishu.com',
      'onlinestuh5.zhihuishu.com',
      'onlineservice-api.zhihuishu.com',
      'studentexam-api.zhihuishu.com',
      'hike-examstu.zhihuishu.com',
      'hikeservice.zhihuishu.com',
      'hiexam.zhihuishu.com',
      'onlineexamh5new.zhihuishu.com',
      'stuonline.zhihuishu.com',
    ],
    loginUrl:
      'https://login.zhihuishu.com/?origin=zhs&service=https%3A%2F%2Fonlineservice-api.zhihuishu.com%2Fgateway%2Ff%2Fv1%2Flogin%2Fgologin%3Ffromurl%3Dhttps%253A%252F%252Fonlineweb.zhihuishu.com%252Fonlinestuh5',
    description: '只读获取共享课与翻转课章节作业及截止日期。',
  },
  ketangpai: {
    id: 'ketangpai',
    name: '课堂派',
    shortName: '课堂派',
    color: '#0891B2',
    badgeBg: 'rgba(8, 145, 178, 0.12)',
    badgeText: '#0E7490',
    domains: ['ketangpai.com', 'www.ketangpai.com', 'openapiv5.ketangpai.com'],
    loginUrl: 'https://www.ketangpai.com/#/login',
    description: '只读拉取学期课程作业、实验报告与在线测验列表。',
  },
  icourse163: {
    id: 'icourse163',
    name: '中国大学 MOOC',
    shortName: '大学MOOC',
    color: '#059669',
    badgeBg: 'rgba(5, 150, 105, 0.12)',
    badgeText: '#047857',
    domains: ['icourse163.org', 'www.icourse163.org'],
    loginUrl: 'https://www.icourse163.org/member/login.htm',
    description: '只读读取在修慕课的单元测验、作业提交及同伴互评截止时间。',
  },
  campus: {
    id: 'campus',
    name: '教务系统',
    shortName: '教务系统',
    color: '#4F46E5',
    badgeBg: 'rgba(79, 70, 229, 0.12)',
    badgeText: '#4338CA',
    domains: ['lms.xjtu.edu.cn', 'identity1.xjtu.edu.cn', 'login.xjtu.edu.cn', 'org.xjtu.edu.cn'],
    loginUrl: CAMPUS_SCHOOLS.xjtu.baseUrl,
    description: '高校校内课程教学平台（当前支持西安交通大学，更多学校请在下方反馈）。',
  },
  unipus: {
    id: 'unipus',
    name: 'U校园（Unipus）',
    shortName: 'U校园',
    color: '#DB2777',
    badgeBg: 'rgba(219, 39, 119, 0.12)',
    badgeText: '#BE185D',
    domains: [
      'unipus.cn',
      'u.unipus.cn',
      'ucloud.unipus.cn',
      'uai.unipus.cn',
      'ucontent.unipus.cn',
      'sso.unipus.cn',
    ],
    loginUrl: 'https://ucloud.unipus.cn/portal/sso/login',
    description: '只读读取外研社 U校园 / U校园AI 大学英语课程必修任务与截止时间。',
  },
};

/**
 * Centralized fragile endpoint & pattern definitions for hotfix maintenance.
 * When a platform changes a URL or JSON field, update here without touching UI/Electron/Extension.
 */
export const PLATFORM_ENDPOINTS = {
  chaoxing: {
    courseListData: 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courselistdata',
    courseList: 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courses/list?v=20230201&rss=1&start=0&size=100&catalogId=0&searchname=',
    courseListFallback: 'https://mooc1-2.chaoxing.com/visit/courses',
    workListBase: 'https://mooc1.chaoxing.com/mooc2/work/list',
    examListBase: 'https://mooc1.chaoxing.com/mooc2/exam/examlist',
    loginRedirectMarkers: ['passport2.chaoxing.com', 'login?fid=', '登录学习通', '<title>用户登录</title>'],
  },
  yuketang: {
    userInfoPath: '/v2/api/web/userinfo',
    courseListPath: '/v2/api/web/courses/list?identity=2',
    learnLogsPath: (classroomId: string | number) =>
      `/v2/api/web/logs/learn/${classroomId}?actype=-1&page=0&offset=50&sort=-1`,
    activitiesPath: (classroomId: string | number) =>
      `/v2/api/web/classrooms/${classroomId}/activities?page=0&offset=50`,
    lmsChapterPath: (classroomId: string | number, sign?: string) =>
      `/mooc-api/v1/lms/learn/course/chapter?cid=${encodeURIComponent(String(classroomId))}${sign ? `&sign=${encodeURIComponent(sign)}` : ''}`,
    lmsSchedulePath: (classroomId: string | number, sign?: string) =>
      `/mooc-api/v1/lms/learn/course/schedule?cid=${encodeURIComponent(String(classroomId))}${sign ? `&sign=${encodeURIComponent(sign)}` : ''}`,
  },
  zhihuishu: {
    userInfo: 'https://onlineservice-api.zhihuishu.com/gateway/f/v1/login/getLoginUserInfo',
    isLogin: 'https://user.zhihuishu.com/zhsuser/login/isLogin',
    goLogin:
      'https://onlineservice-api.zhihuishu.com/gateway/f/v1/login/gologin?fromurl=https%3A%2F%2Fonlineweb.zhihuishu.com%2Fonlinestuh5',
    passportSsoRefresh:
      'https://passport.zhihuishu.com/login?service=https%3A%2F%2Fonlineservice-api.zhihuishu.com%2Fgateway%2Ff%2Fv1%2Flogin%2Fgologin%3Ffromurl%3Dhttps%253A%252F%252Fonlineweb.zhihuishu.com%252Fonlinestuh5',
    courseList: 'https://onlineservice-api.zhihuishu.com/gateway/t/v1/student/course/share/queryShareCourseInfo',
    aidedCourseList: 'https://hikeservice.zhihuishu.com/student/course/aided/getMyCourseList',
    noCommitExam: 'https://onlineservice-api.zhihuishu.com/gateway/t/v1/student/getStudentNoCommitExam',
    importantReminder: 'https://hike-examstu.zhihuishu.com/zhsathome/homework/findImportantReminderList',
    studentHomework: 'https://studentexam-api.zhihuishu.com/studentExam/gateway/t/v1/student/getStudentHomework',
    homeworkList: 'https://stuonline.zhihuishu.com/stuonline/homework/queryHomeworkList',
    examList: 'https://stuonline.zhihuishu.com/stuonline/exam/queryExamList',
    loginRedirectMarkers: ['passport.zhihuishu.com/login', 'login.zhihuishu.com', 'CASLOGIN'],
  },
  ketangpai: {
    userInfo: 'https://openapiv5.ketangpai.com/UserApi/getUserBasinInfo',
    userInfoFallback: 'https://openapiv5.ketangpai.com/UserApi/getUserInfo',
    semesterList: 'https://openapiv5.ketangpai.com/CourseApi/semesterList',
    courseList: 'https://openapiv5.ketangpai.com/CourseApi/semesterCourseList',
    homeworkList: 'https://openapiv5.ketangpai.com/Futurev2/Homework/getListByCourseToStudent',
    homeworkListLegacy: 'https://openapiv5.ketangpai.com/HomeworkApi/listHomework',
    activityList: 'https://openapiv5.ketangpai.com/Futurev2/Student/getActivityList',
    todoList: 'https://openapiv5.ketangpai.com/Futurev2/Todo/getTodoList',
  },
  icourse163: {
    homePage: 'https://www.icourse163.org/home.htm',
    memberInfo: 'https://www.icourse163.org/web/j/memberBean.getMocMemberInfo.rpc',
    coursePanel: 'https://www.icourse163.org/web/j/learnerCourseRpcBean.getMyLearnedCoursePanelList.rpc',
    termDetail: 'https://www.icourse163.org/web/j/courseBean.getLastLearnedMocTermDto.rpc',
    csrfCookieName: 'NTESSTUDYSI',
  },
  campus: {
    tronclass: {
      userMePath: '/api/users/me',
      profileFallbackPath: '/api/profile',
      myCoursesPath:
        '/api/my-courses?conditions=%7B%22status%22%3A%5B%22ongoing%22%5D%7D&page=1&page_size=50',
      myCoursesFallbackPath: '/api/my-courses?page=1&page_size=50',
      todosPath: '/api/todos?no-intercept=true',
      homeworkActivitiesPath: (courseId: string | number) =>
        `/api/courses/${encodeURIComponent(String(courseId))}/homework-activities?page=1&page_size=50`,
      activitiesFallbackPath: (courseId: string | number) =>
        `/api/courses/${encodeURIComponent(String(courseId))}/activities`,
      loginRedirectMarkers: [
        '/login',
        '/cas/',
        '/auth/realms/',
        'authserver',
        'identity1.xjtu.edu.cn',
        'login.xjtu.edu.cn',
      ],
    },
  },
  unipus: {
    uaiUserInfo: 'https://uai.unipus.cn/api/account/user/info',
    uaiCourseList: 'https://uai.unipus.cn/api/cmgt/course/getCourseListByStudent',
    uaiStudyStrategy: 'https://uai.unipus.cn/api/tla/courseStudyStrategy/detail',
    uaiHomeworkList: 'https://uai.unipus.cn/api/hwucs/student/work/list',
    classicUserInfo: 'https://u.unipus.cn/user/data/getUserInfo',
    classicCourseList: 'https://u.unipus.cn/user/student/course/list',
    classicClassTask: 'https://u.unipus.cn/user/data/classTask',
    jwtCookieName: 'dueflow_unipus_jwt',
    openidCookieName: 'dueflow_unipus_openid',
  },
} as const;

export function getYuketangHost(variant: YuketangVariant = 'standard'): string {
  return (YUKETANG_VARIANTS[variant] ?? YUKETANG_VARIANTS.standard).host;
}
