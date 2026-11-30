import { API, ApiError, api, describeApiError, isAuthFailure } from './api';
import { K, kvGet, kvSet, kvReady } from './store';
import { logger } from '../log/logger';

/**
 * 登录四步 —— 对齐安卓端 bootStore 的 config → connect → login → sync。
 *
 * 为什么不在启动时自动跑：鸿蒙端现在还没有「首页」，自检/片单页先能看播放。
 * 登录放在设置页手动触发，能一步步看清哪一段断了；等 M3 有了首页再把它挂到
 * 启动闸门上，逻辑原样复用（boot() 已经是纯函数，不依赖 React）。
 *
 * 每一步都把耗时和结论留下来 —— 服务端在国内、电视盒子网络差，
 * 「连不上」和「账号不对」必须一眼分清，否则用户只会在错误的路上重试。
 */

export type StepState = 'pending' | 'running' | 'ok' | 'fail' | 'skip';

export interface Step {
  key: 'config' | 'connect' | 'login' | 'verify';
  label: string;
  state: StepState;
  detail: string;
  ms: number;
}

export interface BootReport {
  ok: boolean;
  /** 需要用户填账号密码（redis 模式且本地没存） */
  needLogin: boolean;
  siteName: string;
  storageType: string;
  message: string;
  steps: Step[];
}

export interface BootInput {
  baseUrl: string;
  username: string;
  password: string;
}

export function newSteps(): Step[] {
  return [
    { key: 'config', label: '本机配置', state: 'pending', detail: '-', ms: 0 },
    { key: 'connect', label: '连接服务端', state: 'pending', detail: '-', ms: 0 },
    { key: 'login', label: '登录', state: 'pending', detail: '-', ms: 0 },
    { key: 'verify', label: '校验会话', state: 'pending', detail: '-', ms: 0 },
  ];
}

type StepCb = (steps: Step[]) => void;

function patch(steps: Step[], key: Step['key'], next: Partial<Step>, cb?: StepCb): void {
  const i = steps.findIndex((s) => s.key === key);
  if (i < 0) {
    return;
  }
  steps[i] = { ...steps[i], ...next };
  cb?.(steps.slice());
}

/** 用给定 baseUrl 临时造一个 API，避免污染全局单例 */
function apiFor(baseUrl: string): API {
  const a = new API();
  a.setBaseUrl(baseUrl);
  return a;
}

export async function boot(input: BootInput, onStep?: StepCb): Promise<BootReport> {
  const steps = newSteps();
  const report: BootReport = {
    ok: false,
    needLogin: false,
    siteName: '',
    storageType: '',
    message: '',
    steps,
  };

  // ── 1. 本机配置 ────────────────────────────────────────────────
  patch(steps, 'config', { state: 'running' }, onStep);
  const baseUrl = (input.baseUrl || kvGet(K.baseUrl)).trim().replace(/\/+$/, '');
  if (!baseUrl) {
    patch(steps, 'config', { state: 'fail', detail: '没有服务器地址' }, onStep);
    report.message = '先填服务器地址，例如 http://192.168.1.10:3000';
    return report;
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    patch(steps, 'config', { state: 'fail', detail: '地址要以 http:// 或 https:// 开头' }, onStep);
    report.message = '地址格式不对：要以 http:// 或 https:// 开头';
    return report;
  }
  kvSet(K.baseUrl, baseUrl);
  patch(steps, 'config', {
    state: 'ok',
    detail: baseUrl + (kvReady() ? '' : '（存储未就绪，重启需重填）'),
  }, onStep);

  const client = apiFor(baseUrl);
  // 全局单例也指到这里：M3 的业务请求都用 api 单例，不该各造一个
  api.setBaseUrl(baseUrl);

  // ── 2. 连接服务端：拿 StorageType，决定后面要不要账号密码 ──────
  patch(steps, 'connect', { state: 'running' }, onStep);
  let t0 = Date.now();
  try {
    const cfg = await client.getServerConfig();
    const ms = Date.now() - t0;
    report.siteName = cfg.SiteName || '';
    report.storageType = cfg.StorageType || '';
    kvSet(K.storageType, report.storageType);
    kvSet(K.siteName, report.siteName);
    patch(steps, 'connect', {
      state: 'ok',
      ms,
      detail: `${report.siteName || '未命名'} / ${report.storageType || '未知存储'}`,
    }, onStep);
    logger.i('BOOT', `server-config ok ${ms}ms site=${report.siteName} storage=${report.storageType}`);
  } catch (e) {
    const ms = Date.now() - t0;
    patch(steps, 'connect', { state: 'fail', ms, detail: describeApiError(e) }, onStep);
    report.message = describeApiError(e);
    logger.e('BOOT', `server-config 失败: ${String(e)}`);
    return report;
  }

  // ── 3. 登录：先看有没有旧会话，没有才登 ────────────────────────
  patch(steps, 'login', { state: 'running' }, onStep);
  t0 = Date.now();
  let sessionAlive = false;
  try {
    await client.probeSession();
    sessionAlive = true;
  } catch (e) {
    sessionAlive = false;
  }

  if (sessionAlive) {
    patch(steps, 'login', {
      state: 'skip',
      ms: Date.now() - t0,
      detail: '已有有效会话，跳过登录',
    }, onStep);
    logger.i('BOOT', '会话仍有效，跳过登录');
  } else {
    const isLocal = report.storageType === 'localstorage';
    const user = (input.username || kvGet(K.username)).trim();
    const pass = input.password || kvGet(K.password);
    if (!isLocal && (!user || !pass)) {
      patch(steps, 'login', {
        state: 'fail',
        ms: Date.now() - t0,
        detail: '服务端是 redis 存储，需要账号密码',
      }, onStep);
      report.needLogin = true;
      report.message = '这个服务器需要账号密码，请填完再连接';
      return report;
    }
    t0 = Date.now();
    try {
      const r = await client.login(isLocal ? undefined : user, isLocal ? undefined : pass);
      const ms = Date.now() - t0;
      if (!r.ok) {
        patch(steps, 'login', { state: 'fail', ms, detail: '服务端返回 ok=false' }, onStep);
        report.message = '账号或密码不对';
        return report;
      }
      if (!isLocal) {
        kvSet(K.username, user);
        kvSet(K.password, pass);
        kvSet(K.accountName, user);
      }
      kvSet(K.loggedIn, '1');
      patch(steps, 'login', {
        state: 'ok',
        ms,
        detail: (isLocal ? '本地存储模式（免账号）' : '账号 ' + user) +
          (r.cookie ? ' · 已下发会话' : ' · 无 set-cookie'),
      }, onStep);
      logger.i('BOOT', `login ok ${ms}ms local=${isLocal} cookie=${r.cookie}`);
    } catch (e) {
      const ms = Date.now() - t0;
      const detail = describeApiError(e);
      patch(steps, 'login', { state: 'fail', ms, detail }, onStep);
      report.message = isAuthFailure(e) ? '账号或密码不对' : detail;
      logger.e('BOOT', `login 失败: ${String(e)}`);
      return report;
    }
  }

  // ── 4. 校验会话：这一步能过，才说明 cookie 真的被后续请求带上了 ─
  patch(steps, 'verify', { state: 'running' }, onStep);
  t0 = Date.now();
  try {
    await client.probeSession();
    const ms = Date.now() - t0;
    patch(steps, 'verify', { state: 'ok', ms, detail: '鉴权接口可访问' }, onStep);
    kvSet(K.loggedIn, '1');
    kvSet(K.lastCheck, String(Date.now()));
    report.ok = true;
    report.message = '已连接';
    logger.i('BOOT', `会话校验通过 ${ms}ms`);
  } catch (e) {
    const ms = Date.now() - t0;
    const detail = e instanceof ApiError && isAuthFailure(e)
      ? '会话没带上（cookie 未生效）'
      : describeApiError(e);
    patch(steps, 'verify', { state: 'fail', ms, detail }, onStep);
    report.message = detail;
    logger.e('BOOT', `会话校验失败: ${String(e)}`);
    kvSet(K.loggedIn, '0');
  }

  return report;
}

/** 从存储里恢复上次的输入，用于设置页初始值 */
export function loadSaved(): BootInput {
  return {
    baseUrl: kvGet(K.baseUrl),
    username: kvGet(K.username),
    password: kvGet(K.password),
  };
}

/** 退出：清掉会话与凭据，保留服务器地址 */
export async function signOut(baseUrl: string): Promise<void> {
  const client = apiFor(baseUrl || kvGet(K.baseUrl));
  try {
    await client.logout();
  } catch (e) {
    // 服务端没连上也要清本地，否则下次启动又自动登录回来
    logger.w('BOOT', 'logout 请求失败，仍清理本地: ' + String(e));
  }
  kvSet(K.loggedIn, '0');
  kvSet(K.password, '');
  // 用户名与 accountName 留着：退出后设置页要显示「上次登录 xxx」，
  // 重新登录时也不用再打一遍账号。密码是必须立刻清掉的那个。
}

/**
 * 静默重登 —— 对齐安卓 authStore.restoreSession。
 *
 * 服务端重启、会话超时都会让 cookie 失效，安卓那边不会把用户顶回登录页，
 * 而是拿本机存的账号密码悄悄再登一次，然后把失败的请求重放。鸿蒙之前 401
 * 就直接抛错，表现为「首页突然全空、要手动去设置页重连」——这就是设置页
 * 用户管理对不齐的根源。
 *
 * 并发去重：一屏同时打五个接口全 401 时，只登一次，其余等同一个 Promise。
 * 失败不写任何东西，只是返回 false，让调用方照常报「会话已过期」。
 */
let reloginJob: Promise<boolean> | null = null;

export function silentRelogin(): Promise<boolean> {
  if (reloginJob) {
    return reloginJob;
  }
  reloginJob = (async () => {
    const url = kvGet(K.baseUrl);
    const storage = kvGet(K.storageType);
    const user = kvGet(K.username);
    const pass = kvGet(K.password);
    const isLocal = storage === 'localstorage';
    if (!url) {
      return false;
    }
    // 用户是主动退出（loggedIn=0）就别偷偷登回来，否则「退出登录」会失灵
    if (kvGet(K.loggedIn) !== '1') {
      return false;
    }
    // 非本地存储又没有凭据：登不了，别拿空账号去撞服务端
    if (!isLocal && (!user || !pass)) {
      return false;
    }
    try {
      // 用独立实例，绕开全局单例的 restorer，避免 401 → 重登 → 401 递归
      const client = apiFor(url);
      const r = await client.login(isLocal ? undefined : user, isLocal ? undefined : pass);
      if (r.ok) {
        kvSet(K.loggedIn, '1');
        kvSet(K.lastCheck, String(Date.now()));
        logger.i('BOOT', '会话过期，已用本机凭据静默重登');
        return true;
      }
    } catch (e) {
      logger.w('BOOT', '静默重登失败: ' + String(e));
    }
    kvSet(K.loggedIn, '0');
    return false;
  })().finally(() => {
    reloginJob = null;
  });
  return reloginJob;
}

// 注册到全局单例：之后所有业务请求遇到 401 都会先走这里
api.setSessionRestorer(silentRelogin);

export { api };
