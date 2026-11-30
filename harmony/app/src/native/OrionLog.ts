import { NativeModules, TurboModuleRegistry } from 'react-native';
import type { NativeLog } from '../log/logger';
import { errText } from './bridgeEnv';

let mod: NativeLog | null = null;
let attempts = 0;
let channel = '-';
let lastErr = '-';

type Globals = {
  nativeModuleProxy?: Record<string, unknown>;
  __turboModuleProxy?: (name: string) => unknown;
};

/**
 * 取原生日志模块。拿不到就返回 null，上层全部按降级处理。
 *
 * 四个入口按顺序试，谁通用谁，并记下命中的通道与第一条异常原文。
 * 只记「失败」不够用：RN 0.82 bridgeless 下 TurboModuleRegistry 会落到
 * NativeModules（本质是 C++ 的 nativeModuleProxy HostObject），
 * 异常消息直接决定改法，必须原样带出来。
 */
function asLog(m: unknown): NativeLog | null {
  if (m == null) return null;
  const candidate = m as NativeLog;
  return typeof candidate.append === 'function' ? candidate : null;
}

/**
 * 取对象上能看到的方法名。HostObject 的 getPropertyNames 在 RN 里走
 * TurboModule::getPropertyNames，返回的正是 methodMap_ 的键 ——
 * 所以这里为空，就等于「C++ 壳的方法表没登记」。
 */
function methodKeys(m: unknown): string {
  try {
    const keys = Object.keys(m as object);
    return keys.length > 0 ? keys.slice(0, 6).join(',') : '空';
  } catch (err) {
    return '不可枚举';
  }
}

function tryChannel(label: string, fn: () => unknown): NativeLog | null {
  try {
    const raw = fn();
    if (raw == null) return null;
    const m = asLog(raw);
    if (m) {
      channel = label;
      return m;
    }
    // 拿到了模块对象，但 append 不是函数。这跟「取不到」是两种病：
    // 取不到 → 注册/壳没接住；有对象没方法 → C++ 壳的 methodMap_ 是空的。
    if (lastErr === '-') {
      lastErr = label + ':object-without-append[' + methodKeys(raw) + ']';
    }
    return null;
  } catch (e) {
    if (lastErr === '-') {
      lastErr = label + ':' + errText(e);
    }
    return null;
  }
}

export function getNativeLog(): NativeLog | null {
  if (mod) return mod;
  attempts += 1;
  const g = global as unknown as Globals;

  // 1) 标准入口
  let hit = tryChannel('TurboModuleRegistry', () => TurboModuleRegistry.get('OrionLog'));
  if (hit) {
    mod = hit;
    return mod;
  }

  // 2) bridgeless 下 TurboModuleRegistry 最终也会落到 NativeModules
  hit = tryChannel('NativeModules', () => (NativeModules as unknown as Record<string, unknown>)['OrionLog']);
  if (hit) {
    mod = hit;
    return mod;
  }

  // 3) 直接问 bridgeless 的 global.nativeModuleProxy
  hit = tryChannel('nativeModuleProxy', () => g.nativeModuleProxy?.['OrionLog']);
  if (hit) {
    mod = hit;
    return mod;
  }

  // 4) 直接调旧的 __turboModuleProxy（非 bridgeless 时它才存在）
  const proxy = g.__turboModuleProxy;
  if (typeof proxy === 'function') {
    hit = tryChannel('__turboModuleProxy', () => proxy('OrionLog'));
    if (hit) {
      mod = hit;
      return mod;
    }
  }

  return mod;
}

/** 已经试过几次，供自检页展示 */
export function probeAttempts(): number {
  return attempts;
}

/** 命中的通道名，未命中为 '-' */
export function probeChannel(): string {
  return channel;
}

/** 第一条异常原文（未命中时才有意义） */
export function probeError(): string {
  return lastErr;
}

export function hasNativeLog(): boolean {
  return mod !== null;
}
