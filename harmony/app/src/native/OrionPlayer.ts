import { NativeModules, TurboModuleRegistry } from 'react-native';

/**
 * 播放模块的 JS 封装。
 *
 * 和 OrionLog 一样，三条路径都试（TurboModuleRegistry / NativeModules /
 * nativeModuleProxy），并且**验方法而不是验对象** ——
 * `get()` 返回 object 只说明 HostObject 建出来了，
 * C++ 壳没登记 methodMap_ 的话所有方法都是 undefined。
 */

export interface PlayerStatus {
  visible: boolean;
  state: string;
  url: string;
  width: number;
  height: number;
  duration: number;
  err: string;
  surface: boolean;
  /** surfaceId 是否真的交给了 AVPlayer（harmony.9 起） */
  attached?: boolean;
  /** 从点播放到当前状态的耗时，用来判断卡在哪一段 */
  ms?: number;
  /** ArkTS 侧的内部分支说明：等待 surface / 已挂载 / 超时降级 … */
  note?: string;
  /** 上一次成功 prepare 的摘要（宽高 / 耗时），停止后仍保留 */
  last?: string;
  /** 当前进度（毫秒），直播为 0 */
  position?: number;
  /** 倍速 */
  speed?: number;
  /** 剧集队列：当前集号（0 基）与总集数，来自 setQueue */
  queueIndex?: number;
  queueLen?: number;
  /** 队列标题，控制条显示用 */
  title?: string;
  /** 返回事件序号：ArkTS 收到侧滑时自增，JS 用它触发退栈（第二通道） */
  back?: number;
}

interface PlayerModule {
  play(url: string, headersJson: string): void;
  stop(): void;
  status(): string;
}

/** 播放层自用的附加信息，随 play 的 headersJson 一起带过去 */
export interface PlayOpts {
  /** 整季地址：控制条的上一集 / 下一集靠它 */
  queue?: string[];
  /** 当前是第几集（0 基） */
  index?: number;
  /** 剧名，控制条标题用 */
  title?: string;
  /** 从上一次的进度接着播（毫秒），0 表示从头 */
  startMs?: number;
  /** 本地进度记忆的键（源:条目id）；播放层每 5 秒按它写回进度 */
  recKey?: string;
}

type Dyn = Record<string, unknown>;

let mod: PlayerModule | null = null;
let lastErr = '-';

function asPlayer(m: unknown): PlayerModule | null {
  if (m == null) {
    return null;
  }
  const c = m as PlayerModule;
  return typeof c.play === 'function' ? c : null;
}

export function getPlayer(): PlayerModule | null {
  if (mod) {
    return mod;
  }
  const g = global as unknown as Dyn;

  const channels: [string, () => unknown][] = [
    ['TurboModuleRegistry', () => TurboModuleRegistry.get('OrionPlayer')],
    ['NativeModules', () => (NativeModules as unknown as Dyn)['OrionPlayer']],
    ['nativeModuleProxy', () => (g.nativeModuleProxy as Dyn | undefined)?.['OrionPlayer']],
  ];

  for (const [label, fn] of channels) {
    try {
      const raw = fn();
      if (raw == null) {
        continue;
      }
      const m = asPlayer(raw);
      if (m) {
        mod = m;
        return m;
      }
      if (lastErr === '-') {
        let keys = '不可枚举';
        try {
          const ks = Object.keys(raw as object);
          keys = ks.length > 0 ? ks.join(',') : '空';
        } catch (e) {
          // 保持默认
        }
        lastErr = label + ':object-without-play[' + keys + ']';
      }
    } catch (e) {
      if (lastErr === '-') {
        lastErr = label + ':' + String(e).slice(0, 64);
      }
    }
  }
  return null;
}

/**
 * 起播。
 *
 * ArkTS 侧只有 play(url, headersJson) 这一条桥 —— harmony.17 为「队列 / 进度 /
 * 倍速」加过三个方法，真机上点集数立刻闪退，所以退回单入口：
 * 队列与起播点打包进 headersJson 的 `__orion` 键，ArkTS 侧剥出来自用，
 * 剩下的 keys 才是真正要发给源站的请求头。
 */
export function play(url: string, headers?: Record<string, string>, opts?: PlayOpts): boolean {
  const m = getPlayer();
  if (!m) {
    return false;
  }
  try {
    const payload: Record<string, unknown> = { ...(headers ?? {}) };
    if (opts) {
      payload.__orion = {
        urls: opts.queue ?? [],
        index: opts.index ?? 0,
        title: opts.title ?? '',
        startMs: opts.startMs && opts.startMs > 0 ? Math.round(opts.startMs) : 0,
        recKey: opts.recKey ?? '',
      };
    }
    m.play(url, Object.keys(payload).length > 0 ? JSON.stringify(payload) : '');
    return true;
  } catch (e) {
    lastErr = 'play:' + String(e).slice(0, 64);
    return false;
  }
}

export function stop(): void {
  const m = getPlayer();
  if (!m) {
    return;
  }
  try {
    m.stop();
  } catch (e) {
    lastErr = 'stop:' + String(e).slice(0, 64);
  }
}

export function status(): PlayerStatus | null {
  const m = getPlayer();
  if (!m) {
    return null;
  }
  try {
    const raw = m.status();
    return JSON.parse(raw) as PlayerStatus;
  } catch (e) {
    lastErr = 'status:' + String(e).slice(0, 64);
    return null;
  }
}

/**
 * harmony.18 起不再有 seek / setSpeed / setQueue 三条桥。
 * 进度、倍速、上下集全在播放层自己的控制条里（ArkTS 内部直接调 PlayerHost），
 * JS 只需要在起播时说清楚「播哪一集、从哪开始」。桥面越窄，越不容易崩。
 */

export function playerError(): string {
  return lastErr;
}
