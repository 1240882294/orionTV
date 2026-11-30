import {
  AnyJSBundleProvider,
  ResourceJSBundleProvider,
  RNApp,
  RNOHCoreContext
} from '@rnoh/react-native-openharmony';
import { window } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { getRNOHPackages } from '../PackageProvider';
import { LogSink } from '../packages/LogSink';
import { Diag } from '../diag/Diag';
import { PlayerHost } from '../player/PlayerHost';
import { NavMirror } from '../nav/NavMirror';

/** 与 OrionStore 用同一个偏好库，JS 把路由栈深写进来，返回键据此决定退栈还是退出 */
const STORE_NAME: string = 'oriontv_store';
const KEY_NAV_DEPTH: string = 'nav.depth';

/**
 * RN 容器页。
 * 只加载 rawfile 里的离线 bundle（hermes_bundle.hbc），不连 Metro，
 * 保证装机后不依赖开发机也能起来。
 *
 * harmony.17 起：诊断浮层不再常驻在屏幕上（它压住了 RN 的底部 Tab），
 * 诊断信息只进日志文件，以及设置页里的「诊断与日志」。
 */
@Entry
@Component
struct Index {
  @StorageLink('RNOHCoreContext') rnohCoreContext: RNOHCoreContext | undefined = undefined;
  private bundleFileName: string = 'hermes_bundle.hbc';
  private appKey: string = 'OrionTV';
  private diagTimer: number = -1;
  // 播放层显隐与状态：由 PlayerHost 写 AppStorage，这里只负责画
  @StorageLink('playerVisible') @Watch('onPlayerVisible') playerVisible: boolean = false;
  @StorageLink('playerState') playerState: string = 'idle';
  @StorageLink('playerError') playerError: string = '-';
  private xController: XComponentController = new XComponentController();
  /** 底部导航条高度（vp）。Dock 栏原来压在系统返回条上，靠它把内容顶起来 */
  @State bottomInset: number = 0;
  /** 视频原始宽高（prepared 后由 PlayerHost 写入）与容器实测尺寸，用来算显示框 */
  @StorageLink('videoW') vw: number = 0;
  @StorageLink('videoH') vh: number = 0;
  @State boxW: number = 0;
  @State boxH: number = 0;
  private store: preferences.Preferences | null = null;

  // 控制条读数
  @State posMs: number = 0;
  @State durMs: number = 0;
  @State speed: number = 1;
  @State posText: string = '00:00';
  @State durText: string = '00:00';
  @State title: string = '';
  @State hasNext: boolean = false;
  @State hasPrev: boolean = false;
  @State dragging: boolean = false;
  /** 长按快进中：按住画面 = 2 倍速，松手回到原倍速（安卓端同款交互） */
  @State boosting: boolean = false;
  private speedBeforeBoost: number = 1;
  private tickTimer: number = -1;

  // 播放层交互：控制条自动隐藏、锁屏、手势提示、选集弹层
  @State chromeVisible: boolean = true;
  @State locked: boolean = false;
  /** 锁屏后只保留同位置的开锁按钮：点屏幕唤出，2.5s 自动收 */
  @State lockHintVisible: boolean = false;
  private lockHintTimer: number = -1;
  @State hintText: string = '';
  @State sheetOpen: boolean = false;
  /** 倍速弹层：对齐安卓最新版的 SpeedSelectionModal，点倍速不再是循环切换 */
  @State speedSheetOpen: boolean = false;
  private speedOptions: number[] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
  @State epCount: number = 0;
  @State epNow: number = 0;
  /** 片尾 10 秒倒计时：>0 时右下角显示「N 秒后播放下一集」，-1 表示不显示 */
  @State countdown: number = -1;
  @State brightPct: number = -1;
  private chromeTimer: number = -1;
  private hintTimer: number = -1;
  private win: window.Window | null = null;
  // 手势过程量：起点进度、起点亮度、主轴判定、是否已算作拖动
  private panStartPos: number = 0;
  private panStartDur: number = 0;
  private panStartBright: number = 0.5;
  private panStartX: number = 0;
  private panStartY: number = 0;
  private panAxis: string = '';
  private panMoved: boolean = false;

  aboutToAppear(): void {
    // @StorageLink 绑定的键必须先存在，否则首帧可能取不到默认值
    AppStorage.setOrCreate<string>('playerState', 'idle');
    AppStorage.setOrCreate<string>('playerError', '-');
    AppStorage.setOrCreate<boolean>('playerVisible', false);
    AppStorage.setOrCreate<number>('videoW', 0);
    AppStorage.setOrCreate<number>('videoH', 0);
    // RN 起不来时，这行是唯一能证明「容器页加载了」的证据
    try {
      const filesDir = getContext(this).filesDir;
      Diag.s.filesDir = filesDir;
      LogSink.init(filesDir);
      Diag.s.logReady = LogSink.isReady() ? 1 : 0;
      LogSink.log('I', 'ARKUI', 'Index 容器页已加载，bundle=' + this.bundleFileName);
    } catch (e) {
      Diag.s.filesDir = 'filesDir 取不到: ' + String(e);
    }
    // 诊断探针继续在后台跑，只写日志、不再画到屏幕上
    this.diagTimer = setInterval(() => {
      Diag.s.logSize = LogSink.size();
      Diag.s.logReady = LogSink.isReady() ? 1 : 0;
      this.probeArk();
      LogSink.log('I', 'DIAG', Diag.oneLine());
    }, 5000);

    // 偏好库：返回键要靠它读 JS 写的栈深
    try {
      const opt: preferences.Options = { name: STORE_NAME };
      this.store = preferences.getPreferencesSync(getContext(this), opt);
    } catch (e) {
      LogSink.log('W', 'BACK', '偏好库不可用: ' + String(e));
    }

    // 底部安全区：手势条高度因机型不同，读一次就够（转屏时重读）
    this.measureInsets();
  }

  /** 读系统栏高度，换算成 vp */
  private measureInsets(): void {
    window.getLastWindow(getContext(this)).then((w: window.Window) => {
      this.win = w;
      try {
        const nav = w.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
        const h = px2vp(nav.bottomRect.height);
        if (h > 0 && h !== this.bottomInset) {
          this.bottomInset = h;
          LogSink.log('I', 'UI', '底部安全区 ' + h + 'vp');
        }
      } catch (e) {
        // 老设备没有这个枚举，按 0 处理
      }
    }).catch(() => {
      // 拿不到窗口就保持默认
    });
  }

  // ---------- 播放层交互（对齐安卓手机端的手势习惯） ----------

  private setLocked(v: boolean): void {
    this.locked = v;
    AppStorage.setOrCreate<boolean>('playerLocked', v);
    if (this.lockHintTimer !== -1) {
      clearTimeout(this.lockHintTimer);
      this.lockHintTimer = -1;
    }
    if (v) {
      this.chromeVisible = false;
      this.sheetOpen = false;
      // 锁上和开锁都用同一个位置的按钮表示：刚锁上时露 2.5 秒开锁图标，
      // 让用户知道「点这里能解锁」，然后自动隐去，不挡画面。
      this.lockHintVisible = true;
      this.lockHintTimer = setTimeout(() => {
        this.lockHintTimer = -1;
        this.lockHintVisible = false;
      }, 2500);
    } else {
      this.lockHintVisible = false;
      this.chromeVisible = true;
      this.scheduleHideChrome();
    }
  }

  /** 锁屏下点屏幕任意位置：只把开锁图标唤出来（2.5s 自动收），解锁要点那个按钮 */
  private onLockedTap(): void {
    this.lockHintVisible = true;
    if (this.lockHintTimer !== -1) {
      clearTimeout(this.lockHintTimer);
    }
    this.lockHintTimer = setTimeout(() => {
      this.lockHintTimer = -1;
      this.lockHintVisible = false;
    }, 2500);
  }

  /** 点一下唤出控制条，4 秒没动作自动收起来（播放中才收） */
  private wakeChrome(): void {
    this.chromeVisible = true;
    this.scheduleHideChrome();
  }

  private scheduleHideChrome(): void {
    if (this.chromeTimer !== -1) {
      clearTimeout(this.chromeTimer);
      this.chromeTimer = -1;
    }
    this.chromeTimer = setTimeout(() => {
      this.chromeTimer = -1;
      if (this.playerVisible && this.playerState === 'playing'
        && !this.sheetOpen && !this.speedSheetOpen && !this.dragging && !this.locked) {
        this.chromeVisible = false;
      }
    }, 4000);
  }

  private showHint(t: string, holdMs: number): void {
    this.hintText = t;
    if (this.hintTimer !== -1) {
      clearTimeout(this.hintTimer);
      this.hintTimer = -1;
    }
    this.hintTimer = setTimeout(() => {
      this.hintTimer = -1;
      this.hintText = '';
    }, holdMs);
  }

  private togglePlay(): void {
    if (this.locked) {
      return;
    }
    if (this.playerState === 'playing') {
      PlayerHost.pause();
      this.showHint('暂停', 800);
    } else if (this.playerState === 'paused') {
      PlayerHost.resume();
      this.showHint('继续', 800);
    }
    this.wakeChrome();
  }

  /** 窗口亮度 0.05–1，不需要权限；退到后台会自动恢复系统亮度 */
  private applyBrightness(v: number): void {
    let b = v;
    if (!(b > 0.05)) {
      b = 0.05;
    }
    if (b > 1) {
      b = 1;
    }
    this.brightPct = Math.round(b * 100);
    const w = this.win;
    if (w !== null) {
      w.setWindowBrightness(b).catch(() => {
        // 个别机型不支持，忽略即可，不影响播放
      });
    }
  }

  private onPanStart(ev: GestureEvent): void {
    this.panAxis = '';
    this.panMoved = false;
    this.panStartPos = this.posMs;
    this.panStartDur = this.durMs;
    this.panStartBright = this.brightPct >= 0 ? this.brightPct / 100 : 0.5;
    this.dragging = false;
  }

  private onPanUpdate(ev: GestureEvent): void {
    const dx = ev.offsetX;
    const dy = ev.offsetY;
    if (this.panAxis.length === 0) {
      // 8vp 死区内不判主轴，避免手指刚落下就被当成拖动
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
        return;
      }
      this.panAxis = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
      this.panStartPos = this.posMs;
      this.panStartDur = this.durMs;
      this.panStartBright = this.brightPct >= 0 ? this.brightPct / 100 : 0.5;
      if (this.panAxis === 'h') {
        this.chromeVisible = true;
      }
    }
    this.panMoved = true;
    if (this.panAxis === 'h') {
      if (this.panStartDur <= 0) {
        return;
      }
      // 全屏宽度 = 整段时长，够直观
      const span = this.boxW > 0 ? this.boxW : 360;
      let t = this.panStartPos + (dx / span) * this.panStartDur;
      if (t < 0) {
        t = 0;
      }
      if (t > this.panStartDur) {
        t = this.panStartDur;
      }
      this.posMs = t;
      this.posText = this.fmt(t);
      this.dragging = true;
      this.showHint(this.fmt(t) + ' / ' + this.fmt(this.panStartDur), 900);
    } else {
      // 竖屏高度的一半 = 80% 亮度量程，向上拖变亮
      const span = this.boxH > 0 ? this.boxH : 640;
      this.applyBrightness(this.panStartBright - (dy / span) * 0.8);
      this.showHint('亮度 ' + this.brightPct + '%', 900);
    }
  }

  private onPanEnd(ev: GestureEvent): void {
    if (this.panAxis === 'h' && this.panMoved) {
      PlayerHost.seek(this.posMs);
    }
    this.dragging = false;
    this.panAxis = '';
    this.panMoved = false;
    this.scheduleHideChrome();
  }

  private openSheet(): void {
    this.epCount = PlayerHost.queueSize();
    this.epNow = PlayerHost.queuePos();
    if (this.epCount <= 0) {
      this.showHint('当前没有选集', 1200);
      return;
    }
    this.sheetOpen = true;
    this.chromeVisible = true;
  }

  /** ForEach 要一个实体数组，不能直接传长度 */
  private epList(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.epCount; i++) {
      out.push(i);
    }
    return out;
  }

  /**
   * 侧滑 / 返回键。
   *
   * harmony.19 的教训：让原生自己判「该不该退出」这条路走不通 —— depth 一旦
   * 读错（偏好库实例不一致、写入晚于手势），子页侧滑就会把整个应用关掉。
   * harmony.20/21 改成「转给 JS + 700ms 没回话就退出」，结果更糟：
   * JS 只要慢一拍，用户侧滑一次就丢一次上下文。
   *
   * harmony.22 定下的规则是「原生永不主动退出」：
   *   - 有上一页（depth > 1）      -> 拦住，等 JS 退栈
   *   - 停在根层但不在首页          -> 拦住，JS 切回首页
   *   - 停在首页且无处可退          -> return false，交还系统退出
   * 最坏情况是「侧滑没反应」（用户还能点左上角返回），而不是「应用消失」。
   */
  onBackPress(): boolean {
    // 播放层打开时，返回手势先关播放、回到详情页 —— 和安卓端一致。
    if (AppStorage.get<boolean>('playerVisible') === true) {
      if (this.locked) {
        this.setLocked(false);
        LogSink.log('I', 'BACK', '锁屏中，先解锁');
        return true;
      }
      LogSink.log('I', 'BACK', '播放层打开，先关播放');
      PlayerHost.stop();
      return true;
    }
    // pageCanBack：首页内部还有分类历史（电影 → 最近播放），也要拦住。
    // 路由栈看不到这一层，不判它的话「在电影里侧滑」会被当成根页直接退应用。
    if (NavMirror.depth > 1 || !NavMirror.atHome || NavMirror.pageCanBack) {
      // 只自增序号，**绝不再调 dispatchBackPress**。
      //
      // 2026-11-30 的日志实锤：每次侧滑后 2~4 秒必然出现
      // 「Index 容器页已加载 → index.js 开始执行 → GATE 启动校验」，
      // 也就是整个 UIAbility 被销毁重建了。触发点就在这一行 ——
      // RNOH 的 dispatchBackPress 会把返回事件转给 RN 的 BackHandler，
      // JS 没有注册监听（BackHandler 在鸿蒙是空实现），它内部判定
      // 「没人处理」后直接退了应用，onBackPress 返回 true 也拦不住。
      // 播放层那次没重启，正是因为它走的是上面那条不 dispatch 的分支。
      //
      // 现在改成纯序号：JS 每 150ms 轮询一次，读到变化就退栈 / 回首页。
      NavMirror.backSeq++;
      LogSink.log('I', 'BACK',
        'seq=' + NavMirror.backSeq + ' depth=' + NavMirror.depth
          + ' home=' + NavMirror.atHome + ' page=' + NavMirror.pageCanBack);
      return true;
    }
    LogSink.log('I', 'BACK', '首页且无处可退，交还系统');
    return false;
  }


  /**
   * 播放层出现/消失时切屏幕方向。
   * 竖屏 APP 里播 16:9 的流，画面会被压成竖条；进播放层强制横屏，
   * 退出时收回竖屏，RN 页面按原方向重排。
   */
  onPlayerVisible(): void {
    const wantLandscape = this.playerVisible;
    window.getLastWindow(getContext(this)).then((w: window.Window) => {
      try {
        w.setPreferredOrientation(wantLandscape ? window.Orientation.LANDSCAPE : window.Orientation.PORTRAIT);
      } catch (e) {
        LogSink.log('W', 'PLAY', '设置方向失败: ' + String(e));
      }
      try {
        // 播放时隐藏状态栏，退出时恢复
        w.setWindowLayoutFullScreen(wantLandscape);
      } catch (e) {
        LogSink.log('W', 'PLAY', '全屏设置失败: ' + String(e));
      }
      if (wantLandscape) {
        // 转屏是异步的，留一帧给窗口重排，再放行起播 ——
        // 这样 XComponent 建出来的 Surface 就是横的，画面不会被裁
        setTimeout(() => {
          PlayerHost.onOrientationReady();
          this.measureInsets();
        }, 120);
      } else {
        this.measureInsets();
      }
    }).catch((e: Error) => {
      LogSink.log('W', 'PLAY', '取窗口失败: ' + String(e));
      // 转屏失败也得让播放继续，否则一直卡在转圈
      if (wantLandscape) {
        PlayerHost.onOrientationReady();
      }
    });

    if (wantLandscape) {
      // 每次进播放层都从「控制条可见」开始，4 秒后自动收
      this.locked = false;
      AppStorage.setOrCreate<boolean>('playerLocked', false);
      this.lockHintVisible = false;
      this.brightPct = -1;
      this.sheetOpen = false;
      this.chromeVisible = true;
      this.scheduleHideChrome();
      this.startTick();
    } else {
      this.stopTick();
      this.chromeVisible = true;
      this.sheetOpen = false;
      if (this.chromeTimer !== -1) {
        clearTimeout(this.chromeTimer);
        this.chromeTimer = -1;
      }
      if (this.hintTimer !== -1) {
        clearTimeout(this.hintTimer);
        this.hintTimer = -1;
      }
      this.hintText = '';
    }
  }

  private startTick(): void {
    this.stopTick();
    this.tickTimer = setInterval(() => {
      if (this.playerVisible) {
        this.refresh();
      }
    }, 500);
  }

  private stopTick(): void {
    if (this.tickTimer !== -1) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
    }
  }

  /** 从 PlayerHost 拉一次读数（同步静态方法，不过 JS 桥） */
  private refresh(): void {
    this.durMs = PlayerHost.durationMs();
    if (!this.dragging) {
      this.posMs = PlayerHost.position();
    }
    this.posText = this.fmt(this.posMs);
    this.durText = this.durMs > 0 ? this.fmt(this.durMs) : '直播';
    this.speed = PlayerHost.speed();
    this.title = PlayerHost.title();
    this.hasNext = PlayerHost.hasNext();
    this.hasPrev = PlayerHost.hasPrev();
    // 队列长度必须每秒同步：dock 栏的「选集」按钮靠 epCount > 1 决定出不出，
    // 早先只在 openSheet() 里赋值，等于永远不给它机会变成非 0 ——
    // 结果就是按钮从来不出现（harmony.23 截图里 dock 只有倍速）。
    this.epCount = PlayerHost.queueSize();
    this.epNow = PlayerHost.queuePos();

    // 片尾 10 秒倒计时。只在「播放中 + 有下一集 + 没锁屏」时出现；
    // 用户点「取消」后 PlayerHost.autoNextOff=true，这一集播完就停在结尾。
    if (this.hasNext && !this.locked && this.playerState === 'playing'
      && this.durMs > 0 && this.posMs > 0) {
      const remain = this.durMs - this.posMs;
      this.countdown = remain > 0 && remain <= 10000 ? Math.ceil(remain / 1000) : -1;
    } else {
      this.countdown = -1;
    }
  }

  /** 片尾卡片上的「取消」：本集不自动跳，手动点「下一集」才走 */
  private cancelAutoNext(): void {
    PlayerHost.autoNextOff = true;
    this.countdown = -1;
    this.showHint('已取消自动播放下一集', 1600);
  }

  /**
   * 显示框宽度。
   * 鸿蒙 AVPlayer 在 API 12 上只有「拉伸铺满」和「裁切填满」两种，
   * 没有保持比例留黑边（那要 API 20 的 SCALED_ASPECT）。所以不指望播放器，
   * 直接让 XComponent 长成视频的比例 —— 拉伸铺满一个同比例的框，画面就是不形的。
   */
  private fitW(): Length {
    if (this.vw <= 0 || this.vh <= 0 || this.boxW <= 0 || this.boxH <= 0) {
      return '100%';
    }
    const va = this.vw / this.vh;
    const ba = this.boxW / this.boxH;
    return va > ba ? this.boxW : this.boxH * va;
  }

  private fitH(): Length {
    if (this.vw <= 0 || this.vh <= 0 || this.boxW <= 0 || this.boxH <= 0) {
      return '100%';
    }
    const va = this.vw / this.vh;
    const ba = this.boxW / this.boxH;
    return va > ba ? this.boxW / va : this.boxH;
  }

  /** 1 → 1.0x，1.25 → 1.25x */
  private speedText(): string {
    const v = Math.round(this.speed * 100) / 100;
    let t = '' + v;
    if (t.indexOf('.') < 0) {
      t = t + '.0';
    }
    return t + 'x';
  }

  /** 倍速弹层里那一排按钮的文字：0.5× / 1.0× / 1.25× */
  private speedLabel(v: number): string {
    const r = Math.round(v * 100) / 100;
    let t = '' + r;
    if (t.indexOf('.') < 0) {
      t = t + '.0';
    }
    return t + '×';
  }

  private fmt(ms: number): string {
    if (ms <= 0) {
      return '00:00';
    }
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = m < 10 ? '0' + m : '' + m;
    const ss = s < 10 ? '0' + s : '' + s;
    if (h > 0) {
      const hh = h < 10 ? '0' + h : '' + h;
      return hh + ':' + mm + ':' + ss;
    }
    return mm + ':' + ss;
  }

  /** 起播中（要转圈）的三个状态 */
  private isLoading(): boolean {
    return this.playerState === 'loading' || this.playerState === 'initialized'
      || this.playerState === 'preparing';
  }

  private stateText(): string {
    if (this.playerState === 'loading') {
      return '正在打开…';
    }
    if (this.playerState === 'initialized' || this.playerState === 'preparing') {
      return '正在解析流…';
    }
    if (this.playerState === 'prepared') {
      return '准备播放…';
    }
    if (this.playerState === 'playing') {
      return '播放中';
    }
    if (this.playerState === 'paused') {
      return '已暂停';
    }
    if (this.playerState === 'completed') {
      return '已播完';
    }
    if (this.playerState === 'error') {
      return '出错';
    }
    return this.playerState;
  }

  private probeArk(): void {
    const ctx = this.rnohCoreContext;
    if (!ctx) {
      return;
    }
    try {
      ctx._rnohCoreContextDeps.rnInstanceRegistry.forEach((inst) => {
        try {
          const mod = inst.getTurboModule<Object>('OrionLog');
          Diag.s.arkTv = mod ? 'object' : 'null';
        } catch (e) {
          Diag.s.arkTv = 'throw:' + String(e).substring(0, 18);
        }
        try {
          const cmp = inst.getTurboModule<Object>('PlatformConstants');
          Diag.s.arkCmp = cmp ? 'object' : 'null';
        } catch (e) {
          Diag.s.arkCmp = 'throw';
        }
      });
    } catch (e) {
      Diag.s.arkTv = 'outer:' + String(e).substring(0, 18);
    }
  }

  aboutToDisappear(): void {
    if (this.diagTimer !== -1) {
      clearInterval(this.diagTimer);
      this.diagTimer = -1;
    }
    if (this.lockHintTimer !== -1) {
      clearTimeout(this.lockHintTimer);
      this.lockHintTimer = -1;
    }
    this.stopTick();
  }

  @Builder
  PlayerBar() {
    Column({ space: 6 }) {
      // 进度：点播才有
      if (this.durMs > 0) {
        Row({ space: 8 }) {
          Text(this.posText)
            .fontSize(11)
            .fontColor('#D5DEE8')
            .width(46)
            .textAlign(TextAlign.Center)
          Slider({
            value: this.posMs,
            min: 0,
            max: this.durMs,
            step: 1000,
            style: SliderStyle.OutSet
          })
            .layoutWeight(1)
            .selectedColor('#00BB5E')
            .blockColor('#FFFFFF')
            .trackColor('#4A5560')
            .onChange((v: number, mode: SliderChangeMode) => {
              this.posMs = v;
              this.posText = this.fmt(v);
              if (mode === SliderChangeMode.Begin) {
                this.dragging = true;
              } else if (mode === SliderChangeMode.Moving) {
                this.dragging = true;
              } else {
                this.dragging = false;
                PlayerHost.seek(v);
              }
            })
          Text(this.durText)
            .fontSize(11)
            .fontColor('#8B98A5')
            .width(46)
            .textAlign(TextAlign.Center)
        }
        .width('100%')
      }

      // 控制按钮
      Row({ space: 8 }) {
        Button('上一集')
          .height(32)
          .fontSize(12)
          .padding({ left: 12, right: 12 })
          .backgroundColor('#B31E1E1E')
          .fontColor(this.hasPrev ? '#FFFFFF' : '#5A6470')
          .enabled(this.hasPrev)
          .onClick(() => {
            PlayerHost.prev();
            this.refresh();
          })
        Button(this.playerState === 'paused' ? '继续' : '暂停')
          .height(32)
          .fontSize(12)
          .padding({ left: 20, right: 20 })
          .backgroundColor('#E600BB5E')
          .fontColor('#04120A')
          .enabled(this.playerState === 'playing' || this.playerState === 'paused')
          .onClick(() => {
            if (this.playerState === 'paused') {
              PlayerHost.resume();
            } else {
              PlayerHost.pause();
            }
          })
        Button('下一集')
          .height(32)
          .fontSize(12)
          .padding({ left: 12, right: 12 })
          .backgroundColor('#B31E1E1E')
          .fontColor(this.hasNext ? '#FFFFFF' : '#5A6470')
          .enabled(this.hasNext)
          .onClick(() => {
            PlayerHost.next();
            this.refresh();
          })
        Blank()
        // 选集：安卓最新版把它放在 dock 栏里，和倍速并排。
        // 有剧集才出现，单集影片不占位置。
        if (this.epCount > 1) {
          Button('选集')
            .height(32)
            .fontSize(12)
            .padding({ left: 12, right: 12 })
            .backgroundColor('#B31E1E1E')
            .fontColor('#FFFFFF')
            .onClick(() => {
              this.openSheet();
            })
        }
        Button(this.speedText())
          .height(32)
          .fontSize(12)
          .padding({ left: 12, right: 12 })
          .backgroundColor('#B31E1E1E')
          .fontColor('#FFFFFF')
          .onClick(() => {
            // 安卓最新版是弹层选速度（0.5~3.0），点一下循环切太容易切过头
            this.speedSheetOpen = true;
            this.wakeChrome();
          })
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 8, bottom: 10 })
    .backgroundColor('#99000000')
  }

  build() {
    Stack({ alignContent: Alignment.BottomStart }) {
      // 底部按系统手势条高度留白，否则 RN 的 Dock 栏会压在返回条上
      Column() {
        if (this.rnohCoreContext) {
          RNApp({
            rnInstanceConfig: {
              createRNPackages: getRNOHPackages,
              enableDebugger: false
            },
            appKey: this.appKey,
            jsBundleProvider: new AnyJSBundleProvider([
              new ResourceJSBundleProvider(
                this.rnohCoreContext.uiAbilityContext.resourceManager,
                this.bundleFileName
              )
            ])
          })
            .width('100%')
            .layoutWeight(1)
        } else {
          Column({ space: 12 }) {
            LoadingProgress()
              .width(48)
              .height(48)
              .color('#00BB5E')
            Text('正在初始化 React Native…')
              .fontSize(14)
              .fontColor('#8B98A5')
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
        }
      }
      .width('100%')
      .height('100%')
      .padding({ bottom: this.bottomInset })

      // 播放层：条件渲染，JS 调 play 时出现，stop 时销毁。
      // XComponent 必须在这里（ArkUI 侧）创建，surfaceId 才能在 onLoad 里交给 AVPlayer。
      if (this.playerVisible) {
        Stack({ alignContent: Alignment.Center }) {
          XComponent({
            id: 'orionVideo',
            type: XComponentType.SURFACE,
            controller: this.xController
          })
            .width(this.fitW())
            .height(this.fitH())
            .onLoad(() => {
              PlayerHost.attachSurface(this.xController.getXComponentSurfaceId());
            })
            .onDestroy(() => {
              // 旧 surface 是死句柄，销毁时必须清掉，否则下一轮 play 会挂到它上面
              PlayerHost.detachSurface();
            })

          // 手势层：垫在控件下面，空白处才吃手势。
          // 双击暂停、左右拖进度、上下拖亮度，都是这一层接的 ——
          // 安卓端 MobilePlayerControls 也是这套操作。
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor('#00000001')
            .gesture(
              GestureGroup(GestureMode.Exclusive,
                // 长按快进：按住画面 400ms 提到 2 倍，松手恢复原倍速。
                // 放在最前面，抢在 Tap/Pan 之前识别 —— 按住不动不会触发 Pan
                // （Pan 要移动 6vp 才成立），所以三者不会打架。
                LongPressGesture({ repeat: false, duration: 400 })
                  .onAction(() => {
                    // 只在真正播放中才加速：暂停/结束时长按没有意义，
                    // 还会让用户以为「倍速卡住了」
                    if (this.locked || !this.playerVisible || this.playerState !== 'playing') {
                      return;
                    }
                    this.speedBeforeBoost = this.speed > 0 ? this.speed : 1;
                    this.boosting = true;
                    PlayerHost.setSpeed(3);
                    this.speed = 3;
                    this.wakeChrome();
                    LogSink.log('I', 'PLAY', '长按快进 3x');
                  })
                  .onActionEnd(() => {
                    if (!this.boosting) {
                      return;
                    }
                    this.boosting = false;
                    const back = this.speedBeforeBoost > 0 ? this.speedBeforeBoost : 1;
                    PlayerHost.setSpeed(back);
                    this.speed = back;
                    LogSink.log('I', 'PLAY', '松开恢复 ' + back + 'x');
                  })
                  .onActionCancel(() => {
                    if (!this.boosting) {
                      return;
                    }
                    this.boosting = false;
                    const back = this.speedBeforeBoost > 0 ? this.speedBeforeBoost : 1;
                    PlayerHost.setSpeed(back);
                    this.speed = back;
                  }),
                TapGesture({ count: 2 })
                  .onAction(() => {
                    this.togglePlay();
                  }),
                TapGesture({ count: 1 })
                  .onAction(() => {
                    if (this.locked) {
                      return;
                    }
                    if (this.chromeVisible) {
                      this.chromeVisible = false;
                    } else {
                      this.wakeChrome();
                    }
                  }),
                PanGesture({ fingers: 1, direction: PanDirection.All, distance: 6 })
                  .onActionStart((ev: GestureEvent) => {
                    this.onPanStart(ev);
                  })
                  .onActionUpdate((ev: GestureEvent) => {
                    this.onPanUpdate(ev);
                  })
                  .onActionEnd((ev: GestureEvent) => {
                    this.onPanEnd(ev);
                  })
                  .onActionCancel(() => {
                    this.dragging = false;
                    this.panAxis = '';
                    this.panMoved = false;
                  })
              )
            )

          // 长按快进提示：只在按住时出现，不挡画面
          if (this.boosting) {
            Stack({ alignContent: Alignment.Top }) {
              Row({ space: 5 }) {
                Text('▶▶')
                  .fontSize(11)
                  .fontColor('#04120A')
                Text('3× 快进中')
                  .fontSize(12)
                  .fontWeight(FontWeight.Bold)
                  .fontColor('#04120A')
              }
              .margin({ top: 26 })
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .backgroundColor('#F2FFFFFF')
              .borderRadius(14)
            }
            .width('100%')
            .height('100%')
            .hitTestBehavior(HitTestMode.None)
          }

          // 锁屏：全屏只负责「点一下唤出开锁按钮」，画面中央不再写任何文字。
          // 之前那行常驻「点击解锁」会一直压在画面上，锁屏的意义就没了。
          if (this.locked) {
            Column()
              .width('100%')
              .height('100%')
              .onClick(() => {
                this.onLockedTap();
              })
          }

          // 顶部条：只留返回 + 标题。
          // 选集和锁屏按安卓最新版挪到下方 dock 与屏幕左侧，这里不再重复。
          if (this.chromeVisible && !this.locked) {
            Stack({ alignContent: Alignment.TopStart }) {
              Row({ space: 8 }) {
                Button('← 返回')
                  .fontSize(13)
                  .height(32)
                  .padding({ left: 12, right: 12 })
                  .backgroundColor('#B31E1E1E')
                  .fontColor('#FFFFFF')
                  .onClick(() => {
                    PlayerHost.stop();
                  })
                Text(this.title.length > 0 ? this.title : this.stateText())
                  .fontSize(12)
                  .fontColor('#D5DEE8')
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
                Text(this.stateText())
                  .fontSize(11)
                  .fontColor('#7A8794')
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 10 })
            }
            .width('100%')
            .height('100%')
            .hitTestBehavior(HitTestMode.Transparent)
          }

          // 锁屏按钮：未锁时显示「闭锁」（点它上锁），锁定后同一位置显示「开锁」（点它解锁）。
          // 两个状态共用一个位置和尺寸，避免解锁时按钮跳到别处找不着。
          //
          // 图形重画说明（h27）：之前锁扣是一条 11×6、四角半径 5.5 的窄条，
          // 高比半径还小，弧被压成一条横杠，再叠加 rotate + 位移，
          // 在 52vp 的圆里就是一根歪钩子 —— 这就是「图标扭曲」的来源。
          // 现在锁扣由左右两段「四分之一圆弧 + 直腿」拼成（各 8×16，圆角 6.5），
          // 接缝靠重叠 2vp 的顶边遮住；闭锁两腿都插进锁体 4vp，
          // 开锁时右腿只留到 y=10（离锁体顶 2vp），用「右腿悬空」表示打开，
          // 全程只用 border，不做旋转、不用路径，不会再被拉伸。
          if ((this.chromeVisible && !this.locked) || (this.locked && this.lockHintVisible)) {
            Stack({ alignContent: Alignment.Start }) {
              Column() {
                Column() {
                  Stack({ alignContent: Alignment.TopStart }) {
                    // 左半拱 + 左腿
                    Column()
                      .width(8)
                      .height(16)
                      .border({
                        width: { top: 2, left: 2 },
                        color: '#FFFFFF',
                        radius: { topLeft: 6.5 }
                      })
                      .position({ x: 6, y: 0 })
                    // 右半拱 + 右腿（开锁时变短，腿离开锁体）
                    Column()
                      .width(8)
                      .height(this.locked ? 10 : 16)
                      .border({
                        width: { top: 2, right: 2 },
                        color: '#FFFFFF',
                        radius: { topRight: 6.5 }
                      })
                      .position({ x: 12, y: 0 })
                    // 锁体 + 钥匙孔
                    Stack() {
                      Row()
                        .width(18)
                        .height(14)
                        .backgroundColor('#FFFFFF')
                        .borderRadius(3.5)
                      Row()
                        .width(3.6)
                        .height(3.6)
                        .backgroundColor(this.locked ? '#8B98A5' : '#2B3945')
                        .borderRadius(1.8)
                    }
                    .width(18)
                    .height(14)
                    .position({ x: 4, y: 12 })
                  }
                  .width(26)
                  .height(26)
                }
                .width(52)
                .height(52)
                .justifyContent(FlexAlign.Center)
                .backgroundColor(this.locked ? '#73000000' : '#66000000')
                .borderRadius(26)
                .onClick(() => {
                  this.setLocked(!this.locked);
                })
              }
              .width('100%')
              .height('100%')
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Start)
              // 位置：安卓端贴左边 16dp；鸿蒙这几台机器横屏时前置摄像头在左侧，
              // 挖孔胶囊压在 0~45vp，所以不能贴边。
              // h26 = 96（太靠中间），h27 = 68（左半圆压在视频画面裁切区里，只能看见半个），
              // h28 = 90 —— 比「太靠中间」那只左 6vp，同时圆整体退出裁切区。
              .padding({ left: 90 })
            }
            .width('100%')
            .height('100%')
            .hitTestBehavior(HitTestMode.Transparent)
          }

          // 片尾倒计时卡片：右下角，压在 dock 上方，不挡字幕
          if (this.countdown > 0 && !this.locked) {
            Stack({ alignContent: Alignment.BottomEnd }) {
              Row({ space: 10 }) {
                Text(this.countdown + ' 秒后播放下一集')
                  .fontSize(12.5)
                  .fontColor('#FFFFFF')
                Button('取消')
                  .fontSize(12)
                  .fontColor('#FFFFFF')
                  .height(28)
                  .padding({ left: 12, right: 12 })
                  .backgroundColor('#33FFFFFF')
                  .borderRadius(14)
                  .onClick(() => {
                    this.cancelAutoNext();
                  })
              }
              .padding({ left: 14, right: 8, top: 8, bottom: 8 })
              .backgroundColor('#B3000000')
              .borderRadius(10)
            }
            .width('100%')
            .height('100%')
            .padding({ right: 24, bottom: 96 })
            .hitTestBehavior(HitTestMode.Transparent)
          }

          // 底部条：进度 + 控制
          if (this.chromeVisible && !this.locked) {
            Stack({ alignContent: Alignment.Bottom }) {
              this.PlayerBar()
            }
            .width('100%')
            .height('100%')
            .hitTestBehavior(HitTestMode.Transparent)
          }

          // 手势提示：拖动进度/亮度时浮在中间
          if (this.hintText.length > 0) {
            Text(this.hintText)
              .fontSize(13)
              .fontColor('#FFFFFF')
              .padding({ left: 16, right: 16, top: 8, bottom: 8 })
              .backgroundColor('#CC000000')
              .borderRadius(8)
              .hitTestBehavior(HitTestMode.None)
          }

          // 中央：起播过程
          if (this.isLoading()) {
            Column({ space: 10 }) {
              LoadingProgress()
                .width(38)
                .height(38)
                .color('#00BB5E')
              Text(this.stateText())
                .fontSize(12)
                .fontColor('#C9D4DF')
            }
            .width('100%')
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .hitTestBehavior(HitTestMode.None)
          }

          // 错误浮层：一句话人话 + 重试/返回
          if (this.playerError !== '-') {
            Column({ space: 12 }) {
              Text('播放失败')
                .fontSize(15)
                .fontWeight(FontWeight.Bold)
                .fontColor('#FF6B6B')
              Text(this.playerError)
                .fontSize(12)
                .lineHeight(18)
                .fontColor('#E6EDF3')
                .textAlign(TextAlign.Center)
                .padding({ left: 24, right: 24 })
              Row({ space: 12 }) {
                Button('重试')
                  .height(32)
                  .fontSize(13)
                  .padding({ left: 18, right: 18 })
                  .backgroundColor('#00BB5E')
                  .fontColor('#04120A')
                  .onClick(() => {
                    PlayerHost.retry();
                  })
                Button('返回')
                  .height(32)
                  .fontSize(13)
                  .padding({ left: 18, right: 18 })
                  .backgroundColor('#CC2A2A2A')
                  .fontColor('#FFFFFF')
                  .onClick(() => {
                    PlayerHost.stop();
                  })
              }
            }
            .width('100%')
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .backgroundColor('#CC000000')
          }

          // 选集：底部抽屉，点集号直接切，和安卓端的选集弹窗一致
          if (this.sheetOpen) {
            Stack({ alignContent: Alignment.Bottom }) {
              Column()
                .width('100%')
                .height('100%')
                .backgroundColor('#66000000')
                .onClick(() => {
                  this.sheetOpen = false;
                })
              Column({ space: 10 }) {
                Row({ space: 10 }) {
                  Text('选集')
                    .fontSize(15)
                    .fontWeight(FontWeight.Bold)
                    .fontColor('#E6EDF3')
                  Text('共 ' + this.epCount + ' 集 · 当前第 ' + (this.epNow + 1) + ' 集')
                    .fontSize(11)
                    .fontColor('#8B98A5')
                  Blank()
                  Button('关闭')
                    .height(28)
                    .fontSize(12)
                    .padding({ left: 12, right: 12 })
                    .backgroundColor('#26FFFFFF')
                    .fontColor('#D5DEE8')
                    .onClick(() => {
                      this.sheetOpen = false;
                    })
                }
                .width('100%')

                Scroll() {
                  Flex({ wrap: FlexWrap.Wrap }) {
                    ForEach(this.epList(), (i: number) => {
                      // 用自定义内容而不是 Button('文字')：系统按钮自带左右 padding，
                      // 宽度 46 时两位数会被压成省略号（harmony.19 真机截图那排 “...”）。
                      Button({ type: ButtonType.Normal }) {
                        Text('' + (i + 1))
                          .fontSize(12)
                          .fontColor(i === this.epNow ? '#04120A' : '#E6EDF3')
                          .maxLines(1)
                          .textAlign(TextAlign.Center)
                      }
                      .width(46)
                      .height(34)
                      .padding(0)
                      .borderRadius(8)
                      .margin({ right: 8, bottom: 8 })
                      .backgroundColor(i === this.epNow ? '#00BB5E' : '#26FFFFFF')
                      .onClick(() => {
                        this.sheetOpen = false;
                        PlayerHost.jumpTo(i);
                        this.refresh();
                        this.wakeChrome();
                      })
                    }, (i: number) => 'ep' + i)
                  }
                  .width('100%')
                }
                .width('100%')
                .height(292)
                .scrollBar(BarState.Off)
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 18 })
              .backgroundColor('#F21A1F26')
              .borderRadius({ topLeft: 14, topRight: 14 })
            }
            .width('100%')
            .height('100%')
          }

          // 倍速：底部抽屉，和安卓最新版的 SpeedSelectionModal 一致
          if (this.speedSheetOpen) {
            Stack({ alignContent: Alignment.Bottom }) {
              Column()
                .width('100%')
                .height('100%')
                .backgroundColor('#66000000')
                .onClick(() => {
                  this.speedSheetOpen = false;
                })
              Column({ space: 12 }) {
                Row({ space: 10 }) {
                  Text('播放速度')
                    .fontSize(15)
                    .fontWeight(FontWeight.Bold)
                    .fontColor('#E6EDF3')
                  Text('长按画面可临时 3 倍')
                    .fontSize(11)
                    .fontColor('#8B98A5')
                  Blank()
                  Button('关闭')
                    .height(28)
                    .fontSize(12)
                    .padding({ left: 12, right: 12 })
                    .backgroundColor('#26FFFFFF')
                    .fontColor('#D5DEE8')
                    .onClick(() => {
                      this.speedSheetOpen = false;
                    })
                }
                .width('100%')

                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(this.speedOptions, (v: number) => {
                    Button({ type: ButtonType.Normal }) {
                      Text(this.speedLabel(v))
                        .fontSize(13)
                        .fontColor(Math.abs(v - this.speed) < 0.01 ? '#04120A' : '#E6EDF3')
                        .maxLines(1)
                    }
                    .width(76)
                    .height(38)
                    .padding(0)
                    .borderRadius(8)
                    .margin({ right: 8, bottom: 8 })
                    .backgroundColor(Math.abs(v - this.speed) < 0.01 ? '#00BB5E' : '#26FFFFFF')
                    .onClick(() => {
                      PlayerHost.setSpeed(v);
                      this.speedSheetOpen = false;
                      this.refresh();
                      this.wakeChrome();
                      LogSink.log('I', 'PLAY', '倍速选为 ' + v + 'x');
                    })
                  }, (v: number) => 'sp' + v)
                }
                .width('100%')
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 18 })
              .backgroundColor('#F21A1F26')
              .borderRadius({ topLeft: 14, topRight: 14 })
            }
            .width('100%')
            .height('100%')
          }
        }
        .width('100%')
        .height('100%')
        .backgroundColor('#000000')
        .onAreaChange((oldV: Area, newV: Area) => {
          const w = newV.width as number;
          const h = newV.height as number;
          if (w > 0 && h > 0 && (w !== this.boxW || h !== this.boxH)) {
            this.boxW = w;
            this.boxH = h;
          }
        })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#0B0F14')
  }
}
