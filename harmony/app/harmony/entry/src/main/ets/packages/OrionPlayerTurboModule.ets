import { UITurboModule, UITurboModuleContext } from '@rnoh/react-native-openharmony';
import { PlayerHost } from '../player/PlayerHost';

/**
 * 播放控制的桥。
 *
 * 三个方法都是同步返回：play/stop 只是把命令交给 PlayerHost，
 * 真正的初始化在 ArkTS 侧异步完成，进度通过 status() 轮询或日志看。
 * 这样 JS 不会被 AVPlayer 的异步状态机卡住。
 */
export class OrionPlayerTurboModule extends UITurboModule {
  static readonly NAME: string = 'OrionPlayer';

  constructor(ctx: UITurboModuleContext) {
    super(ctx);
  }

  /** 起播；headersJson 为 JSON 字符串，空串表示不带请求头 */
  play(url: string, headersJson: string): void {
    PlayerHost.play(url, headersJson === undefined || headersJson === null ? '' : headersJson);
  }

  /** 停止并关闭视频层 */
  stop(): void {
    PlayerHost.stop();
  }

  /** 返回 JSON：visible/state/url/width/height/duration/err/surface */
  status(): string {
    return PlayerHost.status();
  }
}
