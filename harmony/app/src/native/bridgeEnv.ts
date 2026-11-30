import { NativeModules, TurboModuleRegistry } from 'react-native';

/**
 * JS 侧桥接环境快照（只用于排查，S1 前可删）。
 *
 * 现象：ArkTS 侧包注册、eager 创建、模块构造、写文件全部正常，
 * 但 JS 侧 `TurboModuleRegistry.get('OrionLog')` 恒为 null。
 *
 * RN 0.82 的 TurboModuleRegistry 取值顺序是：
 *   1) global.__turboModuleProxy（存在就调，返回 null 继续）
 *   2) 非 bridgeless 或开了 TurboInterop/UnifiedNativeModuleProxy 时才查 NativeModules
 * bridgeless 下 RN 只装 nativeModuleProxy（HostObject），不装 __turboModuleProxy，
 * 所以真正的取值路径是：TurboModuleRegistry → NativeModules → nativeModuleProxy
 * → C++ TurboModuleBinding → RNOH TurboModuleFactory → ArkTS provider.hasModule。
 *
 * 这一版把每条路径的异常原文带出来。上一版只记了 "throw"，等于什么都没说：
 * "could not be found" 说明 C++ 说没有；"Couldn't find Turbo Module on the ArkTs side"
 * 说明 C++ 找到了 ArkTS 侧但拿不到实例引用；"Deadlock detected" 说明跨线程同步调用出了问题。
 * 三种原因对应三种完全不同的改法，必须分清。
 */
export type BridgeEnv = {
  bridgeless: string;
  turboInterop: string;
  unifiedProxy: string;
  turboProxyType: string;
  nativeProxyType: string;
  nativeModuleCount: number;
  nativeModuleSample: string;
  platformTm: string;
  orionTm: string;
  orionNm: string;
};

type Dyn = Record<string, unknown>;

function str(v: unknown): string {
  if (v === undefined) {
    return 'undefined';
  }
  if (v === null) {
    return 'null';
  }
  return String(v);
}

function keysOf(v: unknown): string[] {
  try {
    if (v == null) {
      return [];
    }
    return Object.keys(v as object);
  } catch (err) {
    return [];
  }
}

/** 把异常压成一行短文本，够看出是哪一类错误即可 */
export function errText(e: unknown): string {
  let msg: string;
  if (e instanceof Error) {
    msg = e.message;
  } else {
    msg = String(e);
  }
  const one = msg.replace(/\s+/g, ' ').trim();
  return one.length > 64 ? one.slice(0, 64) + '…' : one;
}

/** 统一的结果标签：ok / null / throw:<原因> */
export function tag(fn: () => unknown): string {
  try {
    const v = fn();
    return v ? 'ok' : 'null';
  } catch (e) {
    return 'throw:' + errText(e);
  }
}

export function snapshotBridgeEnv(): BridgeEnv {
  const g = global as unknown as Dyn;
  const nmKeys = keysOf(NativeModules);
  const nmpKeys = keysOf(g.nativeModuleProxy);

  const platformTm = tag(() => TurboModuleRegistry.get('PlatformConstants'));
  const orionTm = tag(() => TurboModuleRegistry.get('OrionLog'));
  // 绕开 TurboModuleRegistry，直接问 HostObject。两条路的差异本身就是信息：
  // 若 orionNm=ok 而 orionTm 失败，说明 TurboModuleRegistry 这层被绕过了。
  const orionNm = tag(() => (g.nativeModuleProxy as Dyn | undefined)?.['OrionLog']);

  return {
    bridgeless: str(g.RN$Bridgeless),
    turboInterop: str(g.RN$TurboInterop),
    unifiedProxy: str(g.RN$UnifiedNativeModuleProxy),
    turboProxyType: typeof g.__turboModuleProxy,
    nativeProxyType: typeof g.nativeModuleProxy,
    nativeModuleCount: nmKeys.length,
    nativeModuleSample: (nmKeys.length > 0 ? nmKeys : nmpKeys).slice(0, 10).join(','),
    platformTm,
    orionTm,
    orionNm,
  };
}

/** 单行文本，便于写进 hilog / 日志 */
export function bridgeEnvLine(env: BridgeEnv): string {
  return `bridgeless=${env.bridgeless} interop=${env.turboInterop} unified=${env.unifiedProxy}` +
    ` turboProxy=${env.turboProxyType} nativeProxy=${env.nativeProxyType}` +
    ` nm=${env.nativeModuleCount}[${env.nativeModuleSample}]` +
    ` PlatformConstants=${env.platformTm}` +
    ` OrionLog=${env.orionTm} OrionDirect=${env.orionNm}`;
}
