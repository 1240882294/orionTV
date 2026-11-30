import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN: number = 0x0A11;
const TAG: string = 'OrionLog';

/**
 * ArkTS 侧的最小日志落盘工具。
 * 只做一件事：把字符串追加到 filesDir/logs/oriontv.log。
 * 任何异常都吞掉并转 hilog，绝不让日志本身成为崩溃源。
 */
export class LogSink {
  private static dir: string = '';
  private static file: string = '';

  static init(filesDir: string): void {
    LogSink.dir = filesDir + '/logs';
    LogSink.file = LogSink.dir + '/oriontv.log';
    LogSink.ensureDir();
  }

  static getDir(): string {
    return LogSink.dir;
  }

  static getFile(): string {
    return LogSink.file;
  }

  static isReady(): boolean {
    return LogSink.file !== '';
  }

  private static ensureDir(): void {
    if (LogSink.dir === '') {
      return;
    }
    try {
      if (!fs.accessSync(LogSink.dir)) {
        fs.mkdirSync(LogSink.dir);
      }
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'mkdir failed: %{public}s', String(e));
    }
  }

  /** 追加一段文本（调用方负责换行） */
  static append(text: string): void {
    if (LogSink.file === '') {
      return;
    }
    try {
      LogSink.ensureDir();
      const file = fs.openSync(LogSink.file,
        fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.APPEND);
      fs.writeSync(file.fd, text);
      fs.closeSync(file);
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'append failed: %{public}s', String(e));
    }
  }

  /** ArkTS 侧记一行 */
  static log(level: string, tag: string, msg: string): void {
    const line = `${LogSink.now()} ${level} ${LogSink.pad(tag)} ${msg}\n`;
    hilog.info(DOMAIN, TAG, '%{public}s', line.trim());
    LogSink.append(line);
  }

  static now(): string {
    const d = new Date();
    const p = (n: number): string => n < 10 ? '0' + n : '' + n;
    const ms = d.getMilliseconds();
    const msStr = ms < 10 ? '00' + ms : (ms < 100 ? '0' + ms : '' + ms);
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
      `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${msStr}`;
  }

  static pad(tag: string): string {
    let t = tag;
    while (t.length < 7) {
      t = t + ' ';
    }
    return t.substring(0, 7);
  }

  static readAll(): string {
    try {
      if (LogSink.file === '' || !fs.accessSync(LogSink.file)) {
        return '';
      }
      return fs.readTextSync(LogSink.file);
    } catch (e) {
      return '';
    }
  }

  static size(): number {
    try {
      if (LogSink.file === '' || !fs.accessSync(LogSink.file)) {
        return 0;
      }
      return fs.statSync(LogSink.file).size;
    } catch (e) {
      return 0;
    }
  }

  static clear(): void {
    try {
      if (LogSink.file !== '' && fs.accessSync(LogSink.file)) {
        fs.unlinkSync(LogSink.file);
      }
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'clear failed: %{public}s', String(e));
    }
  }
}
