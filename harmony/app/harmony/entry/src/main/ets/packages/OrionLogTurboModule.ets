import { UITurboModule, UITurboModuleContext } from '@rnoh/react-native-openharmony';
import { pasteboard } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { LogSink } from './LogSink';
import { Diag } from '../diag/Diag';

const DOMAIN: number = 0x0A11;
const TAG: string = 'PkgReg';

interface LogInfo {
  ready: boolean;
  dir: string;
  path: string;
  size: number;
}

/**
 * JS 侧日志落盘的桥。
 * 方法全部是同步返回，JS 调用方用 try/catch 兜底，拿不到模块就退化成纯内存日志。
 */
export class OrionLogTurboModule extends UITurboModule {
  static readonly NAME: string = 'OrionLog';

  constructor(ctx: UITurboModuleContext) {
    super(ctx);
    try {
      // uiAbilityContext 在 eager/懒两条路径上是否就绪，是这次排查的重点，
      // 取不到就把原因记进 Diag，而不是静默吞掉。
      const abilityContext = ctx.uiAbilityContext;
      if (abilityContext === undefined || abilityContext === null) {
        Diag.s.tmErr = 'uiAbilityContext 为空';
        hilog.error(DOMAIN, TAG, 'uiAbilityContext 为空，日志无法落盘');
      } else {
        LogSink.init(abilityContext.filesDir);
        Diag.s.tmOk += 1;
        LogSink.log('I', 'NATIVE', '日志模块初始化完成');
      }
    } catch (e) {
      Diag.s.tmErr = String(e);
      hilog.error(DOMAIN, TAG, '模块构造异常: %{public}s', String(e));
    }
  }

  /** 追加文本（已含换行） */
  append(text: string): void {
    LogSink.append(text);
  }

  /** 直接写一行：level 传 D/I/W/E */
  log(level: string, tag: string, msg: string): void {
    LogSink.log(level, tag, msg);
  }

  /** 读回全部日志，失败返回空串 */
  readAll(): string {
    return LogSink.readAll();
  }

  /** 清空日志文件 */
  clear(): void {
    LogSink.clear();
    LogSink.log('I', 'NATIVE', '日志已清空');
  }

  /** 日志文件信息，返回 JSON 字符串 */
  getInfo(): string {
    const info: LogInfo = {
      ready: LogSink.isReady(),
      dir: LogSink.getDir(),
      path: LogSink.getFile(),
      size: LogSink.size()
    };
    return JSON.stringify(info);
  }

  /** 复制文本到系统剪贴板（导出日志用） */
  copyText(text: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      pasteboard.getSystemPasteboard().setData(data).catch(() => {
        LogSink.log('E', 'CLIP', '写入剪贴板失败');
      });
    } catch (e) {
      LogSink.log('E', 'CLIP', '写入剪贴板异常: ' + String(e));
    }
  }
}
