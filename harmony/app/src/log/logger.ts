/**
 * 鸿蒙版日志核心。
 *
 * 三条通路同时写：
 *  1. 内存环形缓冲（2000 条）→ 页面实时显示
 *  2. 原生落盘（OrionLog TurboModule）→ filesDir/logs/oriontv.log，可导出
 *  3. console（dev 下 Metro 可看）
 *
 * 落盘模块拿不到时自动降级为纯内存 + 剪贴板导出，不影响 App 启动。
 */

export type Level = 'D' | 'I' | 'W' | 'E';

export interface Entry {
  id: number;
  t: number;
  level: Level;
  tag: string;
  msg: string;
}

const MAX_ENTRIES = 2000;
const FLUSH_INTERVAL = 500;

let seq = 0;
let entries: Entry[] = [];
let pending: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let nativeLog: NativeLog | null = null;
let bootstrapped = false;

const listeners = new Set<() => void>();

export interface NativeLog {
  append(text: string): void;
  log(level: string, tag: string, msg: string): void;
  readAll(): string;
  clear(): void;
  getInfo(): string;
  copyText(text: string): void;
}

function pad(n: number, len: number): string {
  let s = String(n);
  while (s.length < len) s = '0' + s;
  return s;
}

export function stamp(t: number): string {
  const d = new Date(t);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)} ` +
    `${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}.${pad(d.getMilliseconds(), 3)}`
  );
}

function lineOf(e: Entry): string {
  const tag = (e.tag + '       ').slice(0, 7);
  return `${stamp(e.t)} ${e.level} ${tag} ${e.msg}`;
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(flush, FLUSH_INTERVAL);
}

function flush(): void {
  flushTimer = null;
  if (!nativeLog || pending.length === 0) {
    pending = [];
    return;
  }
  const text = pending.join('\n') + '\n';
  pending = [];
  try {
    nativeLog.append(text);
  } catch (err) {
    // 落盘失败不再递归记日志，直接丢弃本批
  }
}

function emit(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch (err) {
      // 订阅者异常不影响写日志
    }
  });
}

export function push(level: Level, tag: string, msg: string): void {
  const e: Entry = { id: ++seq, t: Date.now(), level, tag, msg };
  entries.push(e);
  if (entries.length > MAX_ENTRIES) {
    entries = entries.slice(entries.length - MAX_ENTRIES);
  }
  pending.push(lineOf(e));
  scheduleFlush();
  emit();
}

function fmtArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? ''}`;
      try {
        const s = JSON.stringify(a);
        return s === undefined ? String(a) : s;
      } catch (err) {
        return String(a);
      }
    })
    .join(' ');
}

/** 绑定原生日志模块；传 null 表示降级 */
export function bindNative(mod: NativeLog | null): void {
  nativeLog = mod;
}

export function hasNative(): boolean {
  return nativeLog !== null;
}

export function getEntries(): Entry[] {
  return entries;
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function clear(): void {
  entries = [];
  pending = [];
  seq = 0;
  if (nativeLog) {
    try {
      nativeLog.clear();
    } catch (err) {
      // ignore
    }
  }
  emit();
}

/** 导出全部日志文本：优先读落盘文件（含启动早期），失败退回内存 */
export function exportText(): string {
  if (nativeLog) {
    try {
      const text = nativeLog.readAll();
      if (text && text.length > 0) return text;
    } catch (err) {
      // fallthrough
    }
  }
  return entries.map(lineOf).join('\n') + '\n';
}

export function nativeInfo(): { ready: boolean; dir: string; path: string; size: number } {
  const fallback = { ready: false, dir: '', path: '', size: 0 };
  if (!nativeLog) return fallback;
  try {
    const raw = nativeLog.getInfo();
    const obj = JSON.parse(raw);
    return {
      ready: !!obj.ready,
      dir: String(obj.dir ?? ''),
      path: String(obj.path ?? ''),
      size: Number(obj.size ?? 0),
    };
  } catch (err) {
    return fallback;
  }
}

export function copyToClipboard(text: string): boolean {
  if (!nativeLog) return false;
  try {
    nativeLog.copyText(text);
    return true;
  } catch (err) {
    return false;
  }
}

/** 安装 console / 全局异常钩子，只在首次调用生效 */
export function bootstrap(): void {
  if (bootstrapped) return;
  bootstrapped = true;

  const orig = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };

  console.log = (...args: unknown[]) => {
    push('I', 'console', fmtArgs(args));
    orig.log(...args);
  };
  console.info = (...args: unknown[]) => {
    push('I', 'console', fmtArgs(args));
    orig.info(...args);
  };
  console.debug = (...args: unknown[]) => {
    push('D', 'console', fmtArgs(args));
    orig.debug(...args);
  };
  console.warn = (...args: unknown[]) => {
    push('W', 'console', fmtArgs(args));
    orig.warn(...args);
  };
  console.error = (...args: unknown[]) => {
    push('E', 'console', fmtArgs(args));
    orig.error(...args);
  };

  const g = global as unknown as {
    ErrorUtils?: { setGlobalHandler?: (fn: (e: Error, fatal: boolean) => void) => void };
  };
  if (g.ErrorUtils && g.ErrorUtils.setGlobalHandler) {
    g.ErrorUtils.setGlobalHandler((e: Error, fatal: boolean) => {
      push('E', 'crash', `${fatal ? '[FATAL] ' : ''}${e?.name}: ${e?.message}\n${e?.stack ?? ''}`);
      flush();
    });
  }
}

export const logger = {
  d: (tag: string, msg: string) => push('D', tag, msg),
  i: (tag: string, msg: string) => push('I', tag, msg),
  w: (tag: string, msg: string) => push('W', tag, msg),
  e: (tag: string, msg: string) => push('E', tag, msg),
};
