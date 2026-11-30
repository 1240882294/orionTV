import { NativeModules, TurboModuleRegistry, TurboModule } from 'react-native';

/**
 * 本机键值存储。
 *
 * 鸿蒙侧没有 AsyncStorage 适配，用自己写的 OrionStore TurboModule
 * （ArkTS 的 @kit.ArkData Preferences）。拿不到模块时退化成内存 Map，
 * 应用照样能用，只是重启后要重新填服务器地址 —— 这点必须让 UI 知道，
 * 所以 kvReady() 会把真实状态暴露出去。
 *
 * 存的都是小对象，一律 JSON 字符串；带 oriontv. 前缀便于和别的东西区分。
 */

interface OrionStoreSpec extends TurboModule {
  get(key: string): string;
  set(key: string, value: string): boolean;
  remove(key: string): boolean;
  clear(): boolean;
  keys(): string;
  info(): string;
}

let mod: OrionStoreSpec | null | undefined;
let probeError = '';

/**
 * 探测失败后隔多久再试。
 *
 * 旧实现在这里永久缓存 null：只要第一次探测恰好赶上 RNOH 还没把模块
 * 挂上（或抛了一次异常），整个进程就再也不会去读写原生存储了，之后
 * 所有调用静默退回内存 Map —— 表现出来就是「设置页能存地址（内存里有），
 * 但原生侧永远读不到 nav.depth / nav.backSeq」。返回手势一直修不好的
 * 根因之一就在这。
 */
const RETRY_MS = 1500;
let lastFailAt = 0;

function store(): OrionStoreSpec | null {
  if (mod !== undefined && mod !== null) {
    return mod;
  }
  if (mod === null && Date.now() - lastFailAt < RETRY_MS) {
    return null;
  }
  try {
    mod = TurboModuleRegistry.get<OrionStoreSpec>('OrionStore');
    if (!mod) {
      mod = (NativeModules as unknown as Record<string, OrionStoreSpec | undefined>).OrionStore ?? null;
    }
    if (mod && typeof (mod as unknown as { get?: unknown }).get !== 'function') {
      // HostObject 是空壳的情况踩过一次（harmony.6），这里留证据
      probeError = 'object-without-get';
      mod = null;
    }
  } catch (e) {
    probeError = String(e);
    mod = null;
  }
  if (mod === null) {
    lastFailAt = Date.now();
  }
  return mod;
}

const mem = new Map<string, string>();

export const kvReady = (): boolean => store() !== null;

export const kvError = (): string => probeError;

export function kvGet(key: string): string {
  const s = store();
  if (s === null) {
    return mem.get(key) ?? '';
  }
  try {
    return s.get(key);
  } catch (e) {
    return mem.get(key) ?? '';
  }
}

export function kvSet(key: string, value: string): boolean {
  mem.set(key, value);
  const s = store();
  if (s === null) {
    return false;
  }
  try {
    return s.set(key, value);
  } catch (e) {
    return false;
  }
}

export function kvRemove(key: string): void {
  mem.delete(key);
  const s = store();
  if (s === null) {
    return;
  }
  try {
    s.remove(key);
  } catch (e) {
    // 忽略
  }
}

/**
 * 列出本机键表（原生 keys() 返回的是 JSON 数组字符串）。
 * 清「本机播放进度」时需要按 `orion.pos.` 前缀扫一遍，没有枚举就只能逐条猜。
 */
export function kvKeys(): string[] {
  const s = store();
  if (s !== null) {
    try {
      const arr = JSON.parse(s.keys()) as unknown;
      if (Array.isArray(arr)) {
        return arr.map((x) => String(x));
      }
    } catch (e) {
      // 解析失败退回内存镜像
    }
  }
  return [...mem.keys()];
}

export function kvJson<T>(key: string, fallback: T): T {
  const raw = kvGet(key);
  if (raw.length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    return fallback;
  }
}

export function kvSetJson(key: string, value: unknown): boolean {
  try {
    return kvSet(key, JSON.stringify(value));
  } catch (e) {
    return false;
  }
}

/** 存储自检信息，展示在设置页底部 */
export function kvInfo(): string {
  const s = store();
  if (s === null) {
    return `未就绪（内存模式）${probeError ? ' ' + probeError : ''}`;
  }
  try {
    return s.info();
  } catch (e) {
    return '读取失败: ' + String(e);
  }
}

export const K = {
  baseUrl: 'oriontv.baseUrl',
  username: 'oriontv.username',
  password: 'oriontv.password',
  accountName: 'oriontv.accountName',
  storageType: 'oriontv.storageType',
  siteName: 'oriontv.siteName',
  loggedIn: 'oriontv.loggedIn',
  lastCheck: 'oriontv.lastCheck',
  /** 多套服务器 + 账号方案（JSON 数组），切换时整组写回上面几个键 */
  profiles: 'oriontv.profiles',
};
