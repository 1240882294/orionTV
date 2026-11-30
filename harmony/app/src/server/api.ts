import { logger } from '../log/logger';

/**
 * 服务端 API 客户端 —— 安卓端 src/services/api.ts 的移植。
 *
 * 契约完全一致（同一批 /api/* 路径、同一套字段），因为鸿蒙端复用同一个服务端，
 * 收藏、播放记录、搜索历史两端互通。
 *
 * 两处与安卓不同，都是鸿蒙实测/源码核对出来的：
 *
 *  1. **cookie 必须显式带**。安卓靠 okhttp 的 cookie jar 自动附加；鸿蒙的
 *     RNOH 网络层（HttpClient.ts）用 `handleCookies: query.withCredentials`
 *     决定要不要读 WebCookieManager，而 RN 的 fetch 默认 credentials 是
 *     'same-origin'，不会把 withCredentials 置真（虽然 XHR 默认值是 true，
 *     但依赖这个默认值太脆弱）。所以这里统一写 `credentials: 'include'`。
 *
 *  2. **超时自己管**。RN 的 fetch 没有 timeout 选项，AbortController 之外
 *     还要单独判「abort 是不是我们干的」，否则分不清「调用方取消」和「超时」。
 */

export interface DoubanItem {
  title: string;
  poster: string;
  rate?: string;
}

export interface DoubanResponse {
  code: number;
  message: string;
  list: DoubanItem[];
}

export interface VideoDetail {
  id: string;
  title: string;
  poster: string;
  source: string;
  source_name: string;
  desc?: string;
  type?: string;
  year?: string;
  area?: string;
  director?: string;
  actor?: string;
  remarks?: string;
}

export interface SearchResult {
  id: number;
  title: string;
  poster: string;
  episodes: string[];
  source: string;
  source_name: string;
  class?: string;
  year: string;
  desc?: string;
  type_name?: string;
}

export interface Favorite {
  cover: string;
  title: string;
  source_name: string;
  total_episodes: number;
  search_title: string;
  year: string;
  save_time?: number;
}

export interface PlayRecord {
  title: string;
  source_name: string;
  cover: string;
  index: number;
  total_episodes: number;
  play_time: number;
  total_time: number;
  save_time: number;
  year: string;
}

/**
 * 播放记录的时间单位 —— 这一条是跨端互通的硬契约，别再踩。
 *
 * 服务端存的 `play_time` / `total_time` 是**秒**：安卓 playerStore 保存时
 * `Math.floor(positionMillis / 1000)`，读取时 `play_time * 1000`；TV 端同一套代码。
 * 鸿蒙 2.1.2-h24 及更早把毫秒直接塞进了这两个字段，后果是：
 *   - 从「最近播放」打开只能看到第几集，时间永远是 00:00（把 754 秒当 754 毫秒）；
 *   - 上行的记录被安卓读到会变成几百小时的进度。
 *
 * 现在所有换算都收在下面两个函数里，UI / 播放层一律用毫秒。
 */
const SEC_LIMIT = 86400; // 单集进度不可能超过 24 小时，超过就一定是以毫秒写的

/** 从一堆可能的字段名里取第一个有值的 */
function pickField(o: unknown, keys: string[]): unknown {
  if (!o || typeof o !== 'object') {
    return undefined;
  }
  const rec = o as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (v !== undefined && v !== null && v !== '') {
      return v;
    }
  }
  return undefined;
}

/**
 * 宽进：数字、"754"、"12:34"、"00:12:34" 都认。
 *
 * 之所以做得这么松，是因为服务端字段类型不完全可控 —— 同一个 redis 里
 * 可能有安卓写的数字、网页端写的浮点、甚至历史遗留的字符串。旧实现直接
 * 对 `r.play_time` 做算术，遇到字符串就是 NaN，UI 上表现为「时间永远 00:00」。
 */
function toNumber(v: unknown): number {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : 0;
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^\d+(\.\d+)?$/.test(s)) {
      return Number(s);
    }
    // 12:34 / 1:02:03
    const m = s.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      const c = m[3] !== undefined ? Number(m[3]) : -1;
      return c >= 0 ? a * 3600 + b * 60 + c : a * 60 + b;
    }
  }
  return 0;
}

/**
 * 服务端记录 → 毫秒。三重兼容：
 *
 *  1. 字段名：`play_time` / `playTime` / `position` / `progress`；
 *  2. 类型：数字 / 数字字符串 / "12:34"；
 *  3. 单位：秒 or 毫秒 —— 有总时长就按比例判断（进度不可能超过总时长的 1.5 倍），
 *     没有总时长就按 24 小时这条硬线判断。
 */
export function normalizeRecord(raw: PlayRecord): PlayRecord {
  const r = raw as unknown as Record<string, unknown>;
  // 原生的毫秒字段（有的接口直接给 status）
  const pMs = pickField(r, ['positionMillis', 'position_ms']);
  const tMs = pickField(r, ['durationMillis', 'duration_ms']);

  let p = pMs !== undefined ? toNumber(pMs) : toNumber(pickField(r, ['play_time', 'playTime', 'playtime', 'position', 'progress']));
  let t = tMs !== undefined ? toNumber(tMs) : toNumber(pickField(r, ['total_time', 'totalTime', 'duration', 'duration_seconds']));

  if (pMs === undefined) {
    // 单位判定
    const looksMs = t > 0 ? p > t * 1.5 : p > SEC_LIMIT;
    if (!looksMs) {
      p = p * 1000;
      t = t * 1000;
    }
  }

  return {
    ...raw,
    title: String(pickField(r, ['title', 'name']) ?? ''),
    source_name: String(pickField(r, ['source_name', 'sourceName', 'source']) ?? ''),
    cover: String(pickField(r, ['cover', 'poster']) ?? ''),
    index: Math.max(1, Math.round(toNumber(pickField(r, ['index', 'episode', 'episodeIndex'])) || 1)),
    total_episodes: Math.max(0, Math.round(toNumber(pickField(r, ['total_episodes', 'totalEpisodes'])) || 0)),
    play_time: Math.max(0, Math.round(Number.isFinite(p) ? p : 0)),
    total_time: Math.max(0, Math.round(Number.isFinite(t) ? t : 0)),
    save_time: toNumber(pickField(r, ['save_time', 'saveTime', 'updated_at'])),
    year: String(pickField(r, ['year']) ?? ''),
  };
}

/** 兼容旧调用点 */
export function recordToMs(r: PlayRecord): PlayRecord {
  return normalizeRecord(r);
}

/** 毫秒 → 服务端要求的秒 */
export function msToSeconds(ms: number): number {
  const n = Number.isFinite(ms) ? ms : 0;
  return Math.max(0, Math.round(n / 1000));
}

/** 这条记录是不是被旧版本按毫秒写脏了（服务端该字段本应是秒） */
export function isLegacyMsRecord(r: PlayRecord): boolean {
  const rec = r as unknown as Record<string, unknown>;
  const p = Math.max(0, toNumber(pickField(rec, ['play_time', 'playTime'])));
  const t = Math.max(0, toNumber(pickField(rec, ['total_time', 'totalTime'])));
  return p > SEC_LIMIT || (t > 0 && p > t * 1.5);
}

export interface ApiSite {
  key: string;
  api: string;
  name: string;
  detail?: string;
}

export interface ServerConfig {
  SiteName: string;
  StorageType: 'localstorage' | 'redis' | string;
}

export type ApiErrorKind =
  | 'network'
  | 'timeout'
  | 'unauthorized'
  | 'server'
  | 'not-configured'
  | 'unknown';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(message: string, kind: ApiErrorKind, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

export const isConnectionFailure = (e: unknown): boolean =>
  e instanceof ApiError && (e.kind === 'network' || e.kind === 'timeout');

export const isAuthFailure = (e: unknown): boolean =>
  e instanceof ApiError && e.kind === 'unauthorized';

const DEFAULT_TIMEOUT_MS = 8000;

type Options = RequestInit & { timeoutMs?: number };

/** 给 UI 看的一句话 */
export function describeApiError(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.kind) {
      case 'not-configured':
        return '还没填服务器地址';
      case 'timeout':
        return '服务器没有响应（超时）';
      case 'network':
        return '连不上服务器，检查地址和网络';
      case 'unauthorized':
        return '未登录或会话已过期';
      case 'server':
        return `服务器返回异常（${e.status ?? '未知'}）`;
      default:
        return e.message;
    }
  }
  return String(e);
}

export class API {
  baseURL = '';

  /**
   * 401 时由上层注入的「静默重登」回调 —— 对齐安卓 authStore.restoreSession
   * 配合 api.setSessionRestorer：安卓那边会话一过期，是拿本机存的账号密码
   * 悄悄重登一次再把原请求重放，用户只会觉得「卡了一下」。
   *
   * 这里刻意做成回调而不是把凭据塞进 API 层：凭据只留在 session.ts，
   * 请求层不知道密码长什么样。
   */
  private restorer: (() => Promise<boolean>) | null = null;

  setSessionRestorer(fn: (() => Promise<boolean>) | null): void {
    this.restorer = fn;
  }

  setBaseUrl(url: string): void {
    // 末尾斜杠统一去掉，否则拼出 //api/xxx
    this.baseURL = url.trim().replace(/\/+$/, '');
  }

  private async performFetch(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const t0 = Date.now();
    try {
      const res = await fetch(`${this.baseURL}${url}`, {
        ...init,
        // 见文件头：鸿蒙必须显式 include 才会带 cookie
        credentials: 'include',
        signal: controller.signal,
      });
      logger.d('API', `${init.method ?? 'GET'} ${url} → ${res.status} ${Date.now() - t0}ms`);
      return res;
    } catch (e) {
      const ms = Date.now() - t0;
      if (timedOut) {
        logger.w('API', `${init.method ?? 'GET'} ${url} 超时 ${ms}ms`);
        throw new ApiError('TIMEOUT', 'timeout');
      }
      logger.w('API', `${init.method ?? 'GET'} ${url} 网络失败 ${ms}ms: ${String(e)}`);
      throw new ApiError('NETWORK_ERROR', 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(url: string, options: Options = {}, retried = false): Promise<Response> {
    if (!this.baseURL) {
      throw new ApiError('API_URL_NOT_SET', 'not-configured');
    }
    const { timeoutMs = DEFAULT_TIMEOUT_MS, ...init } = options;
    const res = await this.performFetch(url, init, timeoutMs);
    if (res.status === 401) {
      // 会话过期先尝试静默重登，成功就把这次请求原样重放一次（只重放一次，
      // 避免账号真的失效时陷入 401 → 重登 → 401 的死循环）。
      // /api/login 自己 401 说明账号密码不对，不能再去「重登」。
      if (!retried && this.restorer && url.indexOf('/api/login') !== 0) {
        let ok = false;
        try {
          ok = await this.restorer();
        } catch (e) {
          ok = false;
        }
        if (ok) {
          logger.i('API', `${url} 401 → 静默重登成功，重放请求`);
          return this.request(url, options, true);
        }
      }
      throw new ApiError('UNAUTHORIZED', 'unauthorized', 401);
    }
    if (!res.ok) {
      throw new ApiError(`HTTP error! status: ${res.status}`, 'server', res.status);
    }
    return res;
  }

  /**
   * 登录。username/password 都缺省时是服务器 localstorage 模式的「空登录」。
   * 返回里带上 setCookie，方便诊断面板确认服务端到底有没有下发会话。
   */
  async login(username?: string, password?: string): Promise<{ ok: boolean; cookie: boolean }> {
    const res = await this.request('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    let cookie = false;
    try {
      const sc = res.headers.get('set-cookie');
      cookie = !!sc && sc.length > 0;
      logger.i('API', `login set-cookie=${cookie ? '有' : '无'}${cookie ? ' len=' + (sc as string).length : ''}`);
    } catch (e) {
      logger.w('API', 'login 读 set-cookie 失败: ' + String(e));
    }
    const body = await res.json();
    return { ok: !!(body && body.ok), cookie };
  }

  async logout(): Promise<void> {
    await this.request('/api/logout', { method: 'POST' });
  }

  async getServerConfig(): Promise<ServerConfig> {
    const res = await this.request('/api/server-config');
    return res.json();
  }

  /** 会话探针：这个接口要鉴权，200=会话有效、401=要重新登录 */
  async probeSession(): Promise<void> {
    await this.request('/api/favorites');
  }

  async getFavorites(key?: string): Promise<Record<string, Favorite> | Favorite | null> {
    const url = key ? `/api/favorites?key=${encodeURIComponent(key)}` : '/api/favorites';
    return (await this.request(url)).json();
  }

  async addFavorite(key: string, favorite: Omit<Favorite, 'save_time'>): Promise<{ success: boolean }> {
    return (await this.request('/api/favorites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, favorite }),
    })).json();
  }

  async deleteFavorite(key?: string): Promise<{ success: boolean }> {
    const url = key ? `/api/favorites?key=${encodeURIComponent(key)}` : '/api/favorites';
    return (await this.request(url, { method: 'DELETE' })).json();
  }

  async getPlayRecords(): Promise<Record<string, PlayRecord>> {
    return (await this.request('/api/playrecords')).json();
  }

  /**
   * 单条播放记录。服务端是否支持 `?key=` 过滤不确定（安卓只用它做删除），
   * 所以这里「能取到就用，取不到就返回 null」，绝不抛。
   * 用途：列表接口偶尔只回精简字段（有时间但被裁掉），单条接口可能更全。
   */
  async getPlayRecord(key: string): Promise<PlayRecord | null> {
    const asRecord = (v: unknown): PlayRecord | null => {
      if (!v || typeof v !== 'object') {
        return null;
      }
      const o = v as Record<string, unknown>;
      return o.title ? (v as PlayRecord) : null;
    };
    try {
      const raw = await (await this.request(`/api/playrecords?key=${encodeURIComponent(key)}`)).json();
      const direct = asRecord(raw);
      if (direct) {
        return direct;
      }
      if (raw && typeof raw === 'object') {
        const map = raw as Record<string, unknown>;
        if (map[key]) {
          return asRecord(map[key]);
        }
      }
    } catch (e) {
      logger.w('API', `单条记录读取失败 ${key}: ${String(e)}`);
    }
    return null;
  }

  async savePlayRecord(key: string, record: Omit<PlayRecord, 'save_time'>): Promise<{ success: boolean }> {
    return (await this.request('/api/playrecords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, record }),
    })).json();
  }

  async deletePlayRecord(key?: string): Promise<{ success: boolean }> {
    const url = key ? `/api/playrecords?key=${encodeURIComponent(key)}` : '/api/playrecords';
    return (await this.request(url, { method: 'DELETE' })).json();
  }

  async getSearchHistory(): Promise<string[]> {
    return (await this.request('/api/searchhistory')).json();
  }

  async addSearchHistory(keyword: string): Promise<string[]> {
    return (await this.request('/api/searchhistory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword }),
    })).json();
  }

  async deleteSearchHistory(keyword?: string): Promise<{ success: boolean }> {
    const url = keyword ? `/api/searchhistory?keyword=${encodeURIComponent(keyword)}` : '/api/searchhistory';
    return (await this.request(url, { method: 'DELETE' })).json();
  }

  getImageProxyUrl(imageUrl: string): string {
    return `${this.baseURL}/api/image-proxy?url=${encodeURIComponent(imageUrl)}`;
  }

  async getDoubanData(
    type: 'movie' | 'tv',
    tag: string,
    pageSize = 16,
    pageStart = 0,
  ): Promise<DoubanResponse> {
    const url = `/api/douban?type=${type}&tag=${encodeURIComponent(tag)}&pageSize=${pageSize}&pageStart=${pageStart}`;
    return (await this.request(url)).json();
  }

  async searchVideos(query: string): Promise<{ results: SearchResult[] }> {
    return (await this.request(`/api/search?q=${encodeURIComponent(query)}`)).json();
  }

  async getResources(): Promise<ApiSite[]> {
    return (await this.request('/api/search/resources')).json();
  }

  async getVideoDetail(source: string, id: string): Promise<VideoDetail> {
    return (await this.request(`/api/detail?source=${source}&id=${id}`)).json();
  }
}

export const api = new API();
