import { useSyncExternalStore } from 'react';
import { boot, loadSaved, type BootReport } from './session';
import { K, kvGet } from './store';
import { logger } from '../log/logger';

/**
 * 启动闸门（模块级状态，不依赖组件生命周期）。
 *
 * 对齐安卓的启动流程：进应用前先确认「服务器连得上、会话还有效」，
 * 免得用户一路点到首页才看到一堆 401。但闸门不能太硬 ——
 * 网络抖一下就挡在门外是最烦人的，所以失败页给三条路：
 * 重试、稍后再说（带着离线状态进应用）、去设置。
 *
 * 放在模块级是有意的：Tab 切换、热重载都不该重跑一轮四步，
 * 一个进程只校验一次，除非用户主动点重试。
 */

export type GatePhase = 'idle' | 'checking' | 'ready' | 'failed' | 'open';

export interface GateSnapshot {
  phase: GatePhase;
  report: BootReport | null;
}

let phase: GatePhase = 'idle';
let report: BootReport | null = null;
let snapshot: GateSnapshot = { phase, report };
const subs = new Set<() => void>();

function emit(): void {
  snapshot = { phase, report };
  subs.forEach((f) => f());
}

export function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

export function getSnapshot(): GateSnapshot {
  return snapshot;
}

export function useGate(): GateSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** 跑一次四步。没配地址就直接放行（片单页还能用）。 */
export function gateRun(): void {
  if (phase === 'checking') {
    return;
  }
  const url = kvGet(K.baseUrl);
  if (!url) {
    logger.i('GATE', '没有服务器地址，直接进应用');
    phase = 'open';
    emit();
    return;
  }
  phase = 'checking';
  report = null;
  emit();
  logger.i('GATE', '启动校验开始');
  boot(loadSaved())
    .then((r) => {
      report = r;
      phase = r.ok ? 'ready' : 'failed';
      logger.i('GATE', `启动校验结束 ok=${r.ok} msg=${r.message}`);
      emit();
    })
    .catch((e: unknown) => {
      report = {
        ok: false,
        needLogin: false,
        siteName: '',
        storageType: '',
        message: '校验异常: ' + String(e),
        steps: [],
      };
      phase = 'failed';
      logger.e('GATE', '启动校验异常: ' + String(e));
      emit();
    });
}

/** 用户点「稍后再说」：带离线状态进应用 */
export function gateSkip(): void {
  phase = 'open';
  emit();
}

/** 设置页手动登录成功后回写，避免闸门还停在 failed */
export function gateMarkReady(r: BootReport): void {
  report = r;
  phase = r.ok ? 'ready' : phase;
  emit();
}

/** 退出登录后回到未连接态 */
export function gateReset(): void {
  phase = 'open';
  report = null;
  emit();
}
