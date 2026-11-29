/**
 * OrionTV 鸿蒙端 · 播放能力风险验证页（R1 / R2）
 * ---------------------------------------------------------------
 * 这是一个**一次性验证页**，不是产品代码。它只回答四件事：
 *
 *   1. AVPlayer 能不能播我们这种 HLS 源（直连）
 *   2. Referer / Cookie / UA 设进去之后，能不能透传到**分片请求**
 *      （只到 playlist 不够，分片 403 一样黑屏）
 *   3. 本地 m3u8（file://，分片是绝对 URL）能不能播 —— 决定去广告方案
 *   4. 首帧耗时、分辨率、错误码是多少 —— 后面调参的基线
 *
 * 接入方式见同目录 README.md，三分钟。
 */

import { media } from '@kit.MediaKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';

class LogItem {
  time: string;
  text: string;
  level: number; // 0 普通 1 成功 2 失败

  constructor(time: string, text: string, level: number) {
    this.time = time;
    this.text = text;
    this.level = level;
  }
}

function nowStr(): string {
  const d = new Date();
  const p = (n: number): string => (n < 10 ? '0' + n : '' + n);
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + d.getMilliseconds();
}

@Entry
@Component
struct VerifyPage {
  // ---- 输入 ----
  @State urlInput: string = '';
  @State refererInput: string = '';
  @State cookieInput: string = '';

  // ---- 结果 ----
  @State phase: string = '空闲';
  @State firstFrameText: string = '-';
  @State resText: string = '-';
  @State durText: string = '-';
  @State errText: string = '-';
  @State busy: boolean = false;
  @State logs: LogItem[] = [];
  @State playlistInput: string = '';

  private player: media.AVPlayer | null = null;
  private surfaceId: string = '';
  private xcController: XComponentController = new XComponentController();
  private logScroller: Scroller = new Scroller();
  private prepareAt: number = 0;
  private firstFrameAt: number = 0;
  private currentTag: string = '';

  aboutToDisappear(): void {
    this.releasePlayer();
  }

  // ---------------- 日志 ----------------

  private log(text: string, level: number = 0): void {
    this.logs = this.logs.concat([new LogItem(nowStr(), text, level)]);
    setTimeout(() => {
      this.logScroller.scrollEdge(Edge.Bottom);
    }, 30);
  }

  private resetResult(): void {
    this.phase = '准备中';
    this.firstFrameText = '-';
    this.resText = '-';
    this.durText = '-';
    this.errText = '-';
    this.prepareAt = 0;
    this.firstFrameAt = 0;
  }

  // ---------------- 播放器 ----------------

  private async releasePlayer(): Promise<void> {
    if (this.player === null) {
      return;
    }
    const p = this.player;
    this.player = null;
    try {
      p.off('stateChange');
      p.off('error');
      p.off('videoSizeChange');
      await p.release();
    } catch (e) {
      // 释放失败不影响后续
    }
  }

  private async createPlayer(): Promise<media.AVPlayer | null> {
    await this.releasePlayer();
    try {
      const p = await media.createAVPlayer();
      this.player = p;

      p.on('error', (err: BusinessError) => {
        this.phase = '出错';
        this.errText = 'code=' + err.code + '  ' + err.message;
        this.log('[ERROR] code=' + err.code + ' message=' + err.message, 2);
        this.busy = false;
      });

      p.on('stateChange', (state: media.AVPlayerState) => {
        this.phase = state;
        this.log('[state] ' + state);

        if (state === 'prepared') {
          const d = p.duration;
          this.durText = (d && d > 0) ? (d / 1000).toFixed(1) + ' 秒' : '未知';
          p.play();
        } else if (state === 'playing') {
          if (this.firstFrameAt === 0 && this.prepareAt > 0) {
            this.firstFrameAt = Date.now();
            this.firstFrameText = (this.firstFrameAt - this.prepareAt) + ' ms';
          }
          this.busy = false;
        } else if (state === 'completed') {
          this.log('[ok] 播放完成', 1);
          this.busy = false;
        }
      });

      p.on('videoSizeChange', (w: number, h: number) => {
        this.resText = w + ' × ' + h;
        if (this.firstFrameAt === 0 && this.prepareAt > 0) {
          this.firstFrameAt = Date.now();
          this.firstFrameText = (this.firstFrameAt - this.prepareAt) + ' ms';
          this.log('[ok] 首帧已出，耗时 ' + (this.firstFrameAt - this.prepareAt) + 'ms', 1);
        }
      });

      if (this.surfaceId !== '') {
        p.surfaceId = this.surfaceId;
      } else {
        this.log('[warn] surfaceId 还没就绪，画面可能出不来（声音正常）', 2);
      }
      return p;
    } catch (e) {
      const err = e as BusinessError;
      this.log('[ERROR] createAVPlayer 失败：' + err.message, 2);
      this.phase = '创建失败';
      this.busy = false;
      return null;
    }
  }

  /** 统一入口：给一个 url + 可选 header，跑完整 stateChange 流程 */
  private async playUrl(url: string, headers: Record<string, string>, tag: string): Promise<void> {
    if (this.busy) {
      this.log('[skip] 上一次还在进行中', 2);
      return;
    }
    if (url.trim() === '') {
      this.log('[skip] 地址为空', 2);
      return;
    }

    this.busy = true;
    this.currentTag = tag;
    this.resetResult();
    this.log('===== 开始 ' + tag + ' =====');
    this.log('url = ' + url);
    const hk = Object.keys(headers);
    this.log('headers = ' + (hk.length === 0 ? '(无)' : hk.join(', ')));

    const p = await this.createPlayer();
    if (p === null) {
      return;
    }

    try {
      const src = media.createMediaSourceWithUrl(url, headers);
      p.setMediaSource(src);
    } catch (e) {
      const err = e as BusinessError;
      this.log('[warn] createMediaSourceWithUrl 不可用（' + err.message + '），降级 avPlayer.url', 2);
      try {
        p.url = url;
      } catch (e2) {
        const err2 = e2 as BusinessError;
        this.log('[ERROR] 降级也失败：' + err2.message, 2);
        this.busy = false;
        return;
      }
    }

    this.prepareAt = Date.now();
    try {
      p.prepare();
    } catch (e) {
      const err = e as BusinessError;
      this.log('[ERROR] prepare 抛异常：' + err.message, 2);
      this.phase = 'prepare 失败';
      this.busy = false;
    }
  }

  private headerOf(): Record<string, string> {
    const h: Record<string, string> = {};
    const r = this.refererInput.trim();
    const c = this.cookieInput.trim();
    if (r !== '') {
      h['Referer'] = r;
    }
    if (c !== '') {
      h['Cookie'] = c;
    }
    if (r !== '' || c !== '') {
      h['User-Agent'] = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36';
    }
    return h;
  }

  // ---------------- 三个用例 ----------------

  /** R1-1 直连：什么 header 都不带 */
  private caseDirect(): void {
    this.playUrl(this.urlInput, {}, 'R1-1 直连');
  }

  /** R1-2 带 Referer / Cookie */
  private caseWithHeaders(): void {
    const h = this.headerOf();
    if (Object.keys(h).length === 0) {
      this.log('[skip] Referer 和 Cookie 都为空，先填一个', 2);
      return;
    }
    this.playUrl(this.urlInput, h, 'R1-2 带 Referer/Cookie');
  }

  /** R2 本地 m3u8：把下面文本框里的 playlist 写成文件再播 */
  private caseLocalPlaylist(): void {
    const text = this.playlistInput.trim();
    if (text === '') {
      this.log('[skip] 本地 playlist 文本框为空', 2);
      return;
    }
    if (!text.startsWith('#EXTM3U')) {
      this.log('[warn] 内容不像 m3u8（应以 #EXTM3U 开头），仍然照写', 2);
    }
    try {
      const ctx = getContext(this);
      const path = ctx.filesDir + '/orion-local-test.m3u8';
      const f = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      fs.writeSync(f.fd, text);
      fs.closeSync(f);

      this.log('[ok] 已写入 ' + path, 1);
      this.log('[info] 文件大小 ' + fs.statSync(path).size + ' 字节');
      this.playUrl('file://' + path, {}, 'R2 本地 m3u8');
    } catch (e) {
      const err = e as BusinessError;
      this.log('[ERROR] 写文件失败：' + err.message, 2);
    }
  }

  /** 用公开流做一次基线，确认页面/播放器本身没问题 */
  private fillDemo(): void {
    this.urlInput = 'https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_16x9/bipbop_16x9_variant.m3u8';
    this.refererInput = '';
    this.cookieInput = '';
    this.log('[info] 已填入 Apple 公开测试流，先点「R1-1 直连」确认播放器可用');
  }

  // ---------------- UI ----------------

  @Builder
  label(text: string) {
    Text(text).fontSize(12).fontColor('#8b93a7').width('100%').margin({ top: 10, bottom: 4 })
  }

  @Builder
  resultRow(k: string, v: string) {
    Row() {
      Text(k).fontSize(12).fontColor('#8b93a7').width(78)
      Text(v).fontSize(12).fontColor('#e8ecf4').layoutWeight(1)
    }.width('100%').margin({ top: 3 })
  }

  build() {
    Column() {
      // 顶栏
      Row() {
        Text('播放能力验证').fontSize(18).fontWeight(FontWeight.Bold).fontColor('#e8ecf4')
        Blank()
        Text('R1 / R2').fontSize(12).fontColor('#4f8cff')
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 10 })

      Scroll() {
        Column() {
          // 画面
          XComponent({
            id: 'orion-verify-surface',
            type: XComponentType.SURFACE,
            controller: this.xcController
          })
            .onLoad(() => {
              this.surfaceId = this.xcController.getXComponentSurfaceId();
              this.log('[info] surface 就绪，id=' + this.surfaceId);
            })
            .width('100%')
            .height(200)
            .backgroundColor('#000000')

          // 结果
          Column() {
            this.resultRow('阶段', this.phase)
            this.resultRow('首帧', this.firstFrameText)
            this.resultRow('分辨率', this.resText)
            this.resultRow('时长', this.durText)
            this.resultRow('错误', this.errText)
          }
          .width('100%')
          .padding(12)
          .margin({ top: 8 })
          .backgroundColor('#171b25')
          .borderRadius(10)

          // 输入
          this.label('m3u8 地址')
          TextInput({ text: this.urlInput, placeholder: 'https://…/index.m3u8' })
            .onChange((v: string) => { this.urlInput = v; })
            .fontSize(12)
            .height(40)

          this.label('Referer（可空）')
          TextInput({ text: this.refererInput, placeholder: 'https://站点首页/' })
            .onChange((v: string) => { this.refererInput = v; })
            .fontSize(12)
            .height(40)

          this.label('Cookie（可空，整串粘贴）')
          TextArea({ text: this.cookieInput, placeholder: 'key=value; key2=value2' })
            .onChange((v: string) => { this.cookieInput = v; })
            .fontSize(12)
            .height(60)

          // 用例按钮
          Row({ space: 8 }) {
            Button('R1-1 直连')
              .fontSize(12).height(38).layoutWeight(1)
              .backgroundColor('#4f8cff')
              .onClick(() => { this.caseDirect(); })
            Button('R1-2 带 header')
              .fontSize(12).height(38).layoutWeight(1)
              .backgroundColor('#8b5cf6')
              .onClick(() => { this.caseWithHeaders(); })
          }.width('100%').margin({ top: 12 })

          Row({ space: 8 }) {
            Button('停止')
              .fontSize(12).height(34).layoutWeight(1)
              .backgroundColor('#2a3040')
              .onClick(() => { this.releasePlayer(); this.phase = '已停止'; this.busy = false; })
            Button('填入公开测试流')
              .fontSize(12).height(34).layoutWeight(1)
              .backgroundColor('#2a3040')
              .onClick(() => { this.fillDemo(); })
            Button('清空日志')
              .fontSize(12).height(34).layoutWeight(1)
              .backgroundColor('#2a3040')
              .onClick(() => { this.logs = []; })
          }.width('100%').margin({ top: 8 })

          // R2
          this.label('R2：本地 m3u8（粘贴探测脚本生成的 local-test.m3u8 全文）')
          TextArea({ text: this.playlistInput, placeholder: '#EXTM3U …（分片已是绝对 URL）' })
            .onChange((v: string) => { this.playlistInput = v; })
            .fontSize(11)
            .height(90)
          Button('写入本地并播放（file://）')
            .fontSize(12).height(38).width('100%').margin({ top: 8 })
            .backgroundColor('#f5a623')
            .onClick(() => { this.caseLocalPlaylist(); })

          // 日志
          this.label('日志')
          List({ space: 2, scroller: this.logScroller }) {
            ForEach(this.logs, (item: LogItem) => {
              ListItem() {
                Text(item.time + '  ' + item.text)
                  .fontSize(10.5)
                  .fontColor(item.level === 2 ? '#ff8f8f' : (item.level === 1 ? '#5fe39a' : '#9aa3b2'))
                  .width('100%')
              }
            }, (item: LogItem, idx: number) => idx.toString())
          }
          .width('100%')
          .height(210)
          .padding(8)
          .margin({ top: 4, bottom: 24 })
          .backgroundColor('#0f1218')
          .borderRadius(8)
        }
        .width('100%')
        .padding({ left: 16, right: 16 })
      }
      .layoutWeight(1)
      .scrollBar(BarState.Auto)
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#0b0d12')
  }
}
