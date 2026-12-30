export type PlatformId =
  | 'chaoxing'
  | 'yuketang'
  | 'zhihuishu'
  | 'ketangpai'
  | 'icourse163'
  | 'campus'
  | 'unipus';

export type CampusSchoolId = 'xjtu';

export type YuketangVariant = 'standard' | 'changjiang' | 'hetang' | 'huanghe';

export type TaskType = 'homework' | 'quiz' | 'lab' | 'peer_review';

export type TaskUrgency = 'overdue' | 'urgent6h' | 'today' | 'week' | 'later' | 'completed';

export type ThemeMode = 'light' | 'dark' | 'system';

export type DataMode = 'demo' | 'real';

export type LoginMode = 'qr' | 'password';

export interface TaskAttachment {
  title: string;
  url: string;
  kind?: 'slides' | 'doc' | 'notice' | 'link';
}

export interface TaskItem {
  /** Deterministic id: `${platform}:${externalId}` */
  id: string;
  /** Platform-local deterministic key for idempotent re-sync deduplication */
  externalId: string;
  platform: PlatformId;
  courseId: string;
  courseName: string;
  title: string;
  type: TaskType;
  /** ISO 8601 deadline string, or null if platform didn't specify a strict cutoff */
  dueAt: string | null;
  /** Remote platform submission status */
  remoteCompleted: boolean;
  /** Effective completion state (remoteCompleted || local overlay) */
  completed: boolean;
  pinned: boolean;
  note: string;
  /** Official submission page URL */
  url: string;
  /** Requirement summary or HTML-stripped instructions */
  description: string;
  scoreLabel?: string;
  attachments?: TaskAttachment[];
  syncedAt: string;
  updatedAt: string;
}

export interface CourseResource {
  id: string;
  title: string;
  url: string;
  kind: 'slides' | 'doc' | 'notice' | 'link';
  updatedAt?: string;
}

export interface CourseItem {
  id: string;
  externalId: string;
  platform: PlatformId;
  name: string;
  teacher?: string;
  semester?: string;
  url: string;
  resources: CourseResource[];
  syncedAt: string;
}

export interface PlatformMeta {
  id: PlatformId;
  name: string;
  shortName: string;
  color: string;
  badgeBg: string;
  badgeText: string;
  domains: string[];
  loginUrl: string;
  description: string;
}

export type PlatformErrorCode =
  | 'AUTH_EXPIRED'
  | 'RATE_LIMITED'
  | 'PARSE_CHANGED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

export interface PlatformConnectionState {
  platform: PlatformId;
  connected: boolean;
  accountName?: string;
  lastCheckedAt?: string;
  lastSyncedAt?: string;
  lastError?: {
    code: PlatformErrorCode;
    message: string;
    at: string;
  };
  taskCount: number;
  courseCount: number;
  /** Yuketang-specific selected domain variant */
  domainVariant?: YuketangVariant;
}

export interface UserTaskOverlay {
  completed?: boolean;
  pinned?: boolean;
  note?: string;
  /** LWW timestamp for conflict-free desktop <-> mobile PWA merging */
  updatedAt: string;
}

export interface MobileSyncConfig {
  enabled: boolean;
  serverUrl: string;
  syncId: string;
  /** Base64url-encoded 256-bit AES-GCM key; stays strictly local & in QR #hash */
  secretKey: string;
  lastSyncedAt?: string;
  lastError?: string;
}

export interface PlatformRequestFeedback {
  platformName: string;
  platformUrl: string;
  contact: string;
}

export type PlatformCapturePhase =
  | 'idle'
  | 'waiting_login'
  | 'capturing'
  | 'review'
  | 'closed';

export interface PlatformCaptureCookieMeta {
  domain: string;
  name: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

export interface PlatformCaptureStorageMeta {
  origin: string;
  area: 'localStorage' | 'sessionStorage';
  key: string;
  valueShape: string;
}

export interface PlatformCaptureEndpoint {
  method: string;
  origin: string;
  pathname: string;
  queryKeys: string[];
  status: number;
  contentType: string;
  requestHeaderHints: Record<string, string>;
  requestBodySample?: unknown;
  responseBodySample?: unknown;
  relevance: 'high' | 'medium' | 'low';
  hits: number;
}

export interface PlatformCaptureReport {
  schemaVersion: 1;
  capturedAt: string;
  sourceLabel: string;
  platformName: string;
  platformUrl: string;
  contact: string;
  visitedPages: string[];
  cookieMeta: PlatformCaptureCookieMeta[];
  storageMeta: PlatformCaptureStorageMeta[];
  endpoints: PlatformCaptureEndpoint[];
  stats: {
    totalObservedRequests: number;
    retainedEndpoints: number;
    highRelevanceEndpoints: number;
    truncatedByBudget: boolean;
  };
}

export interface PlatformCaptureSessionState {
  active: boolean;
  phase: PlatformCapturePhase;
  platformName: string;
  platformUrl: string;
  contact: string;
  currentUrl: string;
  visitedPages: string[];
  capturedCount: number;
  highRelevanceCount: number;
  loginPageWarning?: boolean;
  startedAt?: string;
  error?: string;
  report?: PlatformCaptureReport;
  previewText?: string;
}

export interface DueFlowStoreData {
  version: number;
  dataMode: DataMode;
  theme: ThemeMode;
  yuketangVariant: YuketangVariant;
  /** Selected university for the Campus LMS (教务系统) connector */
  campusSchool: CampusSchoolId;
  tasks: TaskItem[];
  courses: CourseItem[];
  overlays: Record<string, UserTaskOverlay>;
  platforms: Record<PlatformId, PlatformConnectionState>;
  mobileSync: MobileSyncConfig;
  updatedAt: string;
}

/** Plaintext payload encrypted locally before uploading to sync-server */
export interface SyncVaultPayload {
  schemaVersion: 1;
  exportedAt: string;
  sourceDevice: 'desktop' | 'extension' | 'pwa';
  tasks: TaskItem[];
  courses: CourseItem[];
  overlays: Record<string, UserTaskOverlay>;
  platformSummary: Array<{
    platform: PlatformId;
    connected: boolean;
    lastSyncedAt?: string;
    taskCount: number;
  }>;
}

export interface EncryptedVaultEnvelope {
  version: number;
  alg: 'AES-256-GCM';
  iv: string;
  ciphertext: string;
  updatedAt: string;
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  url: string;
  headers: Record<string, string>;
  text: string;
}

/**
 * Host-agnostic read-only HTTP client injected into all adapters.
 * - Electron: backed by `session.fromPartition('persist:platform-<id>').fetch`
 * - Chrome/Edge Extension: backed by `fetch(..., { credentials: 'include' })`
 * - Unit Tests: backed by offline Mock Fixtures
 */
export interface HttpClient {
  request(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
  getCookieValue?(domainOrUrl: string, name: string): Promise<string | null>;
  /**
   * Optional platform-native helper for endpoints whose official page signs
   * query/form payloads in-browser (e.g., Zhihuishu `gateway/t/v1` `labc`/`yxyz`).
   * Strictly read-only, executed inside the isolated platform partition on the official origin.
   */
  signZhihuishuGateway?(
    keyId: number,
    payload: Record<string, unknown>
  ): Promise<{ secretStr: string; date: number } | null>;
}

export interface SyncOptions {
  yuketangVariant?: YuketangVariant;
  campusSchool?: CampusSchoolId;
  now?: Date;
}

export interface LoginCheckResult {
  loggedIn: boolean;
  accountName?: string;
  reason?: string;
  errorCode?: PlatformErrorCode;
}

export interface AdapterSyncResult {
  platform: PlatformId;
  ok: boolean;
  courses: CourseItem[];
  tasks: TaskItem[];
  accountName?: string;
  errorCode?: PlatformErrorCode;
  errorMessage?: string;
  syncedAt: string;
}

export interface PlatformAdapter {
  meta: PlatformMeta;
  getLoginUrl(options?: SyncOptions): string;
  checkLogin(client: HttpClient, options?: SyncOptions): Promise<LoginCheckResult>;
  /**
   * Optional lightweight read-only heartbeat & silent SSO session refresh.
   * Refreshes sliding server-side idle TTLs (e.g., Zhihuishu CAS CASTGC + API SESSION)
   * without storing credentials or bypassing any login/captcha controls.
   */
  keepAlive?(client: HttpClient, options?: SyncOptions): Promise<LoginCheckResult>;
  sync(client: HttpClient, options?: SyncOptions): Promise<AdapterSyncResult>;
}

export interface HotUpdateInfo {
  currentVersion: string;
  shellVersion: string;
  isHotPatched: boolean;
}

export interface HotUpdatePatchMeta {
  urls: string[];
  sha256: string;
  size: number;
}

export interface HotUpdateCheckResult {
  ok: boolean;
  available: boolean;
  mode: 'none' | 'hot' | 'full' | 'shell';
  mandatory?: boolean;
  currentVersion: string;
  shellVersion: string;
  latestVersion: string;
  minShellVersion: string;
  notes: string;
  publishedAt: string;
  fullDownloadUrl: string;
  sourceUrl?: string;
  reason?: string;
  size?: number;
  patch?: HotUpdatePatchMeta;
}

export interface HotUpdateInstallResult {
  ok: boolean;
  version: string;
  fileCount: number;
  size: number;
  usedUrl: string;
}
