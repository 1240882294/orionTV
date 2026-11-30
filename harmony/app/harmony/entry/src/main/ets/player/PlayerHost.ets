import { media } from '@kit.MediaKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { LogSink } from '../packages/LogSink';
import { NavMirror } from '../nav/NavMirror';

const DOMAIN: number = 0x0A11;
const TAG: string = 'Player';

/**
 * initialized 之后等 surface 的上限。
 * AVPlayer 的 surfaceId **只能在 initialized 态赋值**（其他态报 5400102
 * Operate Not Permit），而 initialized 是 setMediaSource 之后才到的。
 * 所以正确时序必须是：
 *
 *   createAVPlayer -> idle
 *   setMediaSource -> (stateChange: initialized) -> surfaceId = xxx -> prepare()
 *   (stateChange: prepared) -> play() -> (stateChange: playing)
 *
 * 页面里 XComponent 的 onLoad 常常比 initialized 晚 10~30ms，
 * 所以 initialized 到了但 surface 还没到时要等一会儿；超过这个上限
 * 就先按纯音频起播（保证不卡死），surface 迟到后自动重建补画。
 */
const SURFACE_WAIT_MS: number = 1500;

/**
 * 等横屏就位的上限。
 * 竖屏窗口里建出来的 Surface 是竖的，AVPlayer 挂上去后画面会被裁；
 * 所以先转屏、拿到方向再起播。转屏本身是异步的，超过这个时间就不再等，
 * 按当前方向先播（宁可裁一点，也不能卡着不出声）。
 */
const ORIENT_WAIT_MS: number = 1000;

/**
 * 播放宿主。
 *
 *   JS --TurboModule--> 本类 --> AVPlayer --> XComponent(Surface)
 *
 * 这一版（harmony.9）修的三件事：
 *  1) surfaceId 挪到 initialized 态再赋值 —— harmony.8 是在 idle 态赋的，
 *     100% 触发 5400102，画面永远是 0x0；
 *  2) play()/attachSurface() 不再各起一次 AVPlayer —— 用 gen 令牌作废上一轮
 *     的异步回调，避免一次点击打出两路 setMediaSource；
 *  3) XComponent 销毁时清掉 surfaceId —— 旧 surface 是死句柄，复用必失败。
 */
export class PlayerHost {
  private static player: media.AVPlayer | null = null;
  /** 每一轮起播的令牌；异步回调发现令牌变了就直接退出 */
  private static gen: number = 0;
  /** 本轮是否已经发起过 start() */
  private static started: boolean = false;
  /** prepare() 是否已发出（发了就不能再改 surfaceId） */
  private static prepared: boolean = false;
  /** 真正交给 AVPlayer 的 surfaceId，用来判断是否需要重建 */
  private static attached: string = '';
  private static surfaceId: string = '';
  /** XComponent 是否还在树上 */
  private static mounted: boolean = false;
  /** 用户在片尾倒计时卡片上点了取消：这一集播完不自动跳下一集 */
  static autoNextOff: boolean = false;

  private static url: string = '';
  private static headers: string = '';
  private static state: string = 'idle';
  private static err: string = '-';
  private static note: string = '-';
  private static w: number = 0;
  private static h: number = 0;
  private static duration: number = 0;
  private static t0: number = 0;
  /** 上一次成功 prepare 的摘要，stop 之后仍保留，方便用户先停止再报结果 */
  private static last: string = '-';
  private static surfaceTimer: number = -1;
  /** 当前播放进度（毫秒），由控制条定时读取；直播恒为 0 */
  private static pos: number = 0;
  /** 播放倍速，默认 1.0 */
  private static rate: number = 1;
  /** 本轮播放的剧集地址（详情页起播时由 JS 传入，供控制条上下集） */
  private static queue: string[] = [];
  private static queueIndex: number = 0;
  private static queueTitle: string = '';
  /** 起播点（毫秒）：从「最近播放」续播时由 JS 随 play 带进来 */
  private static startMs: number = 0;

  /** 本地进度记忆的键（源:条目id），由 JS 通过 __orion.recKey 传进来 */
  private static recKey: string = '';
  private static progressTimer: number = -1;
  /** 横屏是否已就位；未就位不起播，避免 Surface 按竖屏尺寸建出来 */
  private static orientationReady: boolean = false;
  /** 已经 play 了、但还在等横屏或 surface */
  private static pendingStart: boolean = false;
  private static orientTimer: number = -1;

  static isVisible(): boolean {
    return AppStorage.get<boolean>('playerVisible') === true;
  }

  /** 状态变化统一出口：同时更新内部字段、AppStorage（页面绑定）与日志 */
  private static setState(s: string): void {
    PlayerHost.state = s;
    AppStorage.setOrCreate<string>('playerState', s);
  }

  private static setVisible(v: boolean): void {
    AppStorage.setOrCreate<boolean>('playerVisible', v);
  }

  /** 错误也写 AppStorage：控制条要直接显示，不必再绕回 JS */
  private static setErr(msg: string): void {
    PlayerHost.err = msg.length > 0 ? msg : '-';
    AppStorage.setOrCreate<string>('playerError', PlayerHost.err);
  }

  /** 记一行，同时进 hilog、日志文件、状态栏 */
  private static trace(level: string, msg: string): void {
    LogSink.log(level, TAG, msg);
    hilog.info(DOMAIN, TAG, '%{public}s', msg);
  }

  private static elapsed(): number {
    return PlayerHost.t0 > 0 ? (Date.now() - PlayerHost.t0) : 0;
  }

  /**
   * 开始播放。
   * surface 已在树上（换台/重播）就直接起；否则置 playerVisible 让 Index
   * 渲染 XComponent，等 onLoad -> attachSurface 再来。
   */
  static play(url: string, headersJson: string): void {
    if (url.length === 0) {
      PlayerHost.setErr('url 为空');
      return;
    }
    // 作废上一轮所有异步回调
    PlayerHost.gen++;
    PlayerHost.started = false;
    PlayerHost.prepared = false;
    PlayerHost.attached = '';
    PlayerHost.url = url;
    // 新一集开始，取消标记作废 —— 否则上集点了「取消」，后面每一集都不自动跳
    PlayerHost.autoNextOff = false;
    // 队列 / 起播点随 headers 一起带过来，这里剥掉，剩下的才是真请求头
    PlayerHost.headers = PlayerHost.applyMeta(headersJson);
    PlayerHost.setErr('-');
    PlayerHost.note = '-';
    PlayerHost.w = 0;
    PlayerHost.h = 0;
    PlayerHost.duration = 0;
    PlayerHost.pos = PlayerHost.startMs;
    PlayerHost.t0 = Date.now();
    PlayerHost.setState('loading');
    PlayerHost.trace('I', 'play 请求: ' + url +
      ' headers=' + (PlayerHost.headers.length > 2 ? PlayerHost.headers : '无') +
      ' 队列=' + PlayerHost.queue.length + ' 起播点=' + PlayerHost.startMs + 'ms' +
      ' surface=' + (PlayerHost.surfaceId.length > 0 ? PlayerHost.surfaceId : '未就绪'));

    PlayerHost.releasePlayer();
    // 已经在横屏播放层里切集（next/prev/jumpTo）时不要再等转屏：
    // 以前每次都把 orientationReady 打回 false，白等 1 秒超时才起播。
    const canStartNow = PlayerHost.mounted && PlayerHost.surfaceId.length > 0
      && PlayerHost.orientationReady;
    if (!canStartNow) {
      PlayerHost.beginOrientation();
    }
    PlayerHost.pendingStart = true;
    PlayerHost.setVisible(true);

    if (canStartNow) {
      PlayerHost.pendingStart = false;
      PlayerHost.start();
    } else {
      PlayerHost.note = PlayerHost.orientationReady ? '等待 surface' : '等待横屏';
      PlayerHost.trace('I', '等 ' + PlayerHost.note);
    }
  }

  /**
   * 进播放层时先置横屏门闩。页面转完屏调 onOrientationReady 放行；
   * 转屏迟迟不回调就超时放行，保证永远有兜底。
   */
  static beginOrientation(): void {
    PlayerHost.orientationReady = false;
    if (PlayerHost.orientTimer !== -1) {
      clearTimeout(PlayerHost.orientTimer);
    }
    PlayerHost.orientTimer = setTimeout(() => {
      PlayerHost.orientTimer = -1;
      if (!PlayerHost.orientationReady) {
        PlayerHost.trace('W', '等横屏超时，按当前方向起播');
        PlayerHost.onOrientationReady();
      }
    }, ORIENT_WAIT_MS);
  }

  /** 页面转屏完成后调用 */
  static onOrientationReady(): void {
    if (PlayerHost.orientationReady) {
      return;
    }
    PlayerHost.orientationReady = true;
    if (PlayerHost.orientTimer !== -1) {
      clearTimeout(PlayerHost.orientTimer);
      PlayerHost.orientTimer = -1;
    }
    PlayerHost.trace('I', '方向就位 ' + PlayerHost.elapsed() + 'ms');
    if (PlayerHost.pendingStart) {
      PlayerHost.pendingStart = false;
      if (PlayerHost.mounted && PlayerHost.surfaceId.length > 0) {
        PlayerHost.start();
      } else {
        PlayerHost.note = '等待 surface';
      }
    }
  }

  /**
   * 从 headersJson 里剥出播放层自用的元数据。
   * JS 侧只有 play(url, headersJson) 一条桥，不想为「队列 / 起播点」再加方法
   * （harmony.17 加了三个，真机点集数直接闪退），于是约定一个保留键：
   *   {"__orion":{"urls":[...],"index":0,"title":"剧名","startMs":12345}, ...真请求头}
   * 剥掉 __orion 之后剩下的才是真正发给源站的请求头。
   */
  private static applyMeta(raw: string): string {
    PlayerHost.startMs = 0;
    if (raw.length <= 2) {
      return '';
    }
    try {
      const o = JSON.parse(raw) as Record<string, Object>;
      const meta = o['__orion'];
      if (meta !== undefined && meta !== null) {
        const m = meta as Record<string, Object>;
        const urls = m['urls'];
        const list: string[] = [];
        if (Array.isArray(urls)) {
          for (let i = 0; i < urls.length; i++) {
            const u = urls[i] as string;
            if (typeof u === 'string' && u.length > 0) {
              list.push(u);
            }
          }
        }
        PlayerHost.queue = list;
        const idx = m['index'];
        PlayerHost.queueIndex = typeof idx === 'number' ? idx : 0;
        const t = m['title'];
        PlayerHost.queueTitle = typeof t === 'string' ? t : '';
        const s = m['startMs'];
        PlayerHost.startMs = typeof s === 'number' && s > 0 ? s : 0;
        const rk = m['recKey'];
        PlayerHost.recKey = typeof rk === 'string' ? rk : '';
      }
      // 只留下真正的请求头（ArkTS 不允许 delete，重建一份）
      const keys = Object.keys(o);
      const rest: Record<string, Object> = {};
      let n = 0;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k !== '__orion') {
          rest[k] = o[k];
          n++;
        }
      }
      return n > 0 ? JSON.stringify(rest) : '';
    } catch (e) {
      PlayerHost.trace('W', 'headers 解析失败，按原样使用: ' + String(e));
      return raw;
    }
  }

  /** XComponent 就绪后由页面调用 */
  static attachSurface(id: string): void {
    PlayerHost.mounted = true;
    PlayerHost.surfaceId = id;
    PlayerHost.trace('I', 'surface 就绪: ' + id + ' state=' + PlayerHost.state);

    if (PlayerHost.attached === id) {
      return;
    }
    // 还没起播 → 现在可以起了，但仍要等横屏就位
    if (!PlayerHost.started) {
      if (PlayerHost.url.length > 0) {
        if (PlayerHost.orientationReady) {
          PlayerHost.pendingStart = false;
          PlayerHost.start();
        } else {
          PlayerHost.note = '等待横屏';
          PlayerHost.trace('I', 'surface 到了，等横屏再起播');
        }
      }
      return;
    }
    // 起播流程在跑：只有已经到 initialized 才允许写 surfaceId（其他态写必报 5400102）；
    // 没到的话只更新字段，等 initialized 回调里统一挂
    const p = PlayerHost.player;
    if (p !== null && !PlayerHost.prepared) {
      if (PlayerHost.state === 'initialized') {
        PlayerHost.attachAndPrepare(p, PlayerHost.gen);
      } else {
        PlayerHost.note = '等 initialized';
        PlayerHost.trace('I', 'surface 记住了，等 initialized 再挂: ' + id + ' state=' + PlayerHost.state);
      }
      return;
    }
    // 已经 prepare/playing 才来 surface（超时降级过）→ 只能重建
    if (p !== null) {
      PlayerHost.note = 'surface 迟到，重建';
      PlayerHost.trace('W', 'surface 迟到（已 prepare），重建播放器补画');
      PlayerHost.restart();
    }
  }

  /** 重建一轮：换令牌、释放旧播放器、按当前 surface 重新走一遍时序 */
  private static restart(): void {
    PlayerHost.gen++;
    PlayerHost.started = false;
    PlayerHost.prepared = false;
    PlayerHost.attached = '';
    PlayerHost.releasePlayer();
    PlayerHost.start();
  }

  /** XComponent 销毁：旧 surface 是死句柄，必须清掉 */
  static detachSurface(): void {
    if (PlayerHost.mounted || PlayerHost.surfaceId.length > 0) {
      PlayerHost.trace('I', 'surface 销毁: ' + PlayerHost.surfaceId);
    }
    PlayerHost.mounted = false;
    PlayerHost.surfaceId = '';
    PlayerHost.attached = '';
  }

  /** 真正创建 AVPlayer 并按正确时序起播 */
  private static start(): void {
    // 同一轮里重复调用直接忽略（play 与 attachSurface 可能撞上）
    if (PlayerHost.started && PlayerHost.player !== null) {
      return;
    }
    PlayerHost.releasePlayer();
    PlayerHost.started = true;
    PlayerHost.prepared = false;
    PlayerHost.attached = '';
    const my = PlayerHost.gen;
    PlayerHost.trace('I', 'start: 创建 AVPlayer');

    media.createAVPlayer().then((p: media.AVPlayer) => {
      if (my !== PlayerHost.gen) {
        // 已被新一轮取代，把刚建出来的扔掉
        try {
          p.release();
        } catch (e) {
          // 忽略
        }
        return;
      }
      PlayerHost.player = p;
      PlayerHost.startProgressSave();

      p.on('stateChange', (s: string) => {
        if (my !== PlayerHost.gen) {
          return;
        }
        PlayerHost.setState(s);
        PlayerHost.trace('I', 'state=' + s + ' ' + PlayerHost.elapsed() + 'ms');
        if (s === 'initialized') {
          // 唯一允许写 surfaceId 的时机
          PlayerHost.attachAndPrepare(p, my);
        } else if (s === 'prepared') {
          PlayerHost.w = p.width;
          PlayerHost.h = p.height;
          PlayerHost.duration = p.duration;
          // 交给容器页去算显示尺寸。鸿蒙 AVPlayer 的 FIT 是「拉伸铺满」，
          // 想不变形只能让 Surface 本身就是视频的比例（SCALED_ASPECT 要 API 20）。
          AppStorage.setOrCreate<number>('videoW', p.width);
          AppStorage.setOrCreate<number>('videoH', p.height);
          PlayerHost.last = p.width + 'x' + p.height + ' / ' + PlayerHost.elapsed() + 'ms';
          PlayerHost.trace('I', 'prepared ' + p.width + 'x' + p.height +
            ' duration=' + p.duration + 'ms ' + PlayerHost.elapsed() + 'ms');
          // 保持画面比例：竖屏容器里先出黑边而不是拉成竖条，
          // 转横屏后正好铺满（harmony.16 真机画面被压成竖条就是缺这一条）
          try {
            p.videoScaleType = media.VideoScaleType.VIDEO_SCALE_TYPE_FIT;
          } catch (e) {
            PlayerHost.trace('W', 'videoScaleType 设置失败: ' + String(e));
          }
          // 切集重建了 AVPlayer，倍速要补设回来
          if (PlayerHost.rate !== 1) {
            try {
              p.setSpeed(PlayerHost.rate);
            } catch (e) {
              PlayerHost.trace('W', '恢复倍速失败: ' + String(e));
            }
          }
          p.play().catch((e: Error) => {
            if (my !== PlayerHost.gen) {
              return;
            }
            PlayerHost.setErr('play: ' + String(e));
            PlayerHost.setState('error');
            PlayerHost.trace('E', PlayerHost.err);
          });
          // 断点续播：先起播再回进度。2.1.5 的教训是 seek 会把 play 卡住，
          // 所以延后 350ms 再跳，跳失败也只记一行日志，不影响正在播的画面。
          if (PlayerHost.startMs > 0) {
            const target = PlayerHost.startMs;
            setTimeout(() => {
              if (my !== PlayerHost.gen) {
                return;
              }
              try {
                const dur = PlayerHost.duration;
                if (dur > 0 && target >= dur - 2000) {
                  PlayerHost.trace('I', '距结尾不足 2s，从头播');
                  return;
                }
                p.seek(target);
                PlayerHost.pos = target;
                PlayerHost.trace('I', '续播 seek ' + target + 'ms');
              } catch (e) {
                PlayerHost.trace('W', '续播 seek 失败: ' + String(e));
              }
            }, 350);
          }
        } else if (s === 'completed') {
          // 播完自动下一集（安卓端就是这个行为）；最后一集停在结尾，不循环。
          // 片尾 10 秒的倒计时卡片上点了「取消」，这一集就不自动跳（autoNextOff）。
          PlayerHost.pos = PlayerHost.duration;
          if (PlayerHost.hasNext() && !PlayerHost.autoNextOff) {
            PlayerHost.trace('I', '本集播完，0.8s 后自动下一集');
            setTimeout(() => {
              if (my === PlayerHost.gen) {
                PlayerHost.next();
              }
            }, 800);
          } else {
            PlayerHost.setState('completed');
            PlayerHost.trace('I', PlayerHost.autoNextOff ? '用户取消了自动下一集' : '最后一集播完');
          }
        }
      });

      p.on('error', (e: BusinessError) => {
        if (my !== PlayerHost.gen) {
          return;
        }
        PlayerHost.setErr(PlayerHost.describe(e.code, e.message));
        PlayerHost.setState('error');
        PlayerHost.trace('E', 'AVPlayer error: ' + e.message + ' code=' + String(e.code));
      });

      // setMediaSource 在 d.ts 里声明成 Promise<void>，但本 SDK 运行时返回的是
      // undefined（同步 void）。写成 .then() 会抛 TypeError，而且异常会被外层
      // createAVPlayer 的 catch 接到，打成一条假错误（harmony.9 真机就这样：
      // 明明已经 1920x1080/playing，面板上却红着一行 createAVPlayer: TypeError）。
      // 起播流程本来就完全由 stateChange 驱动，这里只发命令、只兜同步异常。
      try {
        p.setMediaSource(PlayerHost.buildSource());
        PlayerHost.trace('I', 'setMediaSource 已调用，等 initialized');
      } catch (e) {
        PlayerHost.setErr('setMediaSource: ' + String(e));
        PlayerHost.setState('error');
        PlayerHost.trace('E', PlayerHost.err);
      }
    }).catch((e: Error) => {
      if (my !== PlayerHost.gen) {
        return;
      }
      PlayerHost.setErr('createAVPlayer: ' + String(e));
      PlayerHost.setState('error');
      PlayerHost.trace('E', PlayerHost.err);
    });
  }

  /**
   * initialized 态里做两件事：挂 surface、prepare。
   * surface 还没来时挂一个 1.5s 的兜底定时器 —— 到点就先出声，
   * 画面等 attachSurface 走了「重建」分支补。
   */
  private static attachAndPrepare(p: media.AVPlayer, my: number): void {
    if (my !== PlayerHost.gen || PlayerHost.prepared) {
      return;
    }
    if (PlayerHost.surfaceId.length === 0) {
      PlayerHost.note = '等待 surface';
      PlayerHost.trace('W', 'initialized 但 surface 未就绪，最多等 ' + SURFACE_WAIT_MS + 'ms');
      PlayerHost.armSurfaceTimer(p, my);
      return;
    }
    try {
      p.surfaceId = PlayerHost.surfaceId;
      PlayerHost.attached = PlayerHost.surfaceId;
      PlayerHost.note = 'surface 已挂载';
      PlayerHost.trace('I', 'surfaceId 已挂载: ' + PlayerHost.attached);
    } catch (e) {
      PlayerHost.setErr('setSurfaceId: ' + String(e));
      PlayerHost.trace('E', PlayerHost.err);
    }
    PlayerHost.doPrepare(p, my);
  }

  private static armSurfaceTimer(p: media.AVPlayer, my: number): void {
    if (PlayerHost.surfaceTimer !== -1) {
      clearTimeout(PlayerHost.surfaceTimer);
    }
    PlayerHost.surfaceTimer = setTimeout(() => {
      PlayerHost.surfaceTimer = -1;
      if (my !== PlayerHost.gen || PlayerHost.prepared) {
        return;
      }
      PlayerHost.note = 'surface 超时，纯音频';
      PlayerHost.trace('W', '等 surface 超时，先按纯音频起播');
      PlayerHost.doPrepare(p, my);
    }, SURFACE_WAIT_MS);
  }

  private static doPrepare(p: media.AVPlayer, my: number): void {
    if (my !== PlayerHost.gen || PlayerHost.prepared) {
      return;
    }
    PlayerHost.prepared = true;
    if (PlayerHost.surfaceTimer !== -1) {
      clearTimeout(PlayerHost.surfaceTimer);
      PlayerHost.surfaceTimer = -1;
    }
    if (PlayerHost.orientTimer !== -1) {
      clearTimeout(PlayerHost.orientTimer);
      PlayerHost.orientTimer = -1;
    }
    PlayerHost.pendingStart = false;
    PlayerHost.orientationReady = false;
    PlayerHost.setState('preparing');
    p.prepare().then(() => {
      if (my !== PlayerHost.gen) {
        return;
      }
      PlayerHost.trace('I', 'prepare 返回 ' + PlayerHost.elapsed() + 'ms');
    }).catch((e: Error) => {
      if (my !== PlayerHost.gen) {
        return;
      }
      PlayerHost.setErr('prepare: ' + String(e));
      PlayerHost.setState('error');
      PlayerHost.trace('E', PlayerHost.err);
    });
  }

  /**
   * 构造 MediaSource。
   * MediaSource 是类不是字面量，必须走 createMediaSourceWithUrl(url, headers) ——
   * 第二个参数就是 HTTP 请求头，Referer / User-Agent 从这里注入。
   */
  private static buildSource(): media.MediaSource {
    const raw = PlayerHost.headers;
    if (raw.length > 2) {
      try {
        const headers = JSON.parse(raw) as Record<string, string>;
        return media.createMediaSourceWithUrl(PlayerHost.url, headers);
      } catch (e) {
        // headers 解析失败不能阻断播放，退化成无头请求，原因进日志
        PlayerHost.trace('W', 'headers 解析失败，按无头播放: ' + String(e));
      }
    }
    return media.createMediaSourceWithUrl(PlayerHost.url);
  }

  /** 停止并隐藏，回到 RN 页面 */
  static stop(): void {
    // 退出播放前落一次进度，免得「播到一半返回」丢最后几秒
    PlayerHost.saveProgress();
    PlayerHost.stopProgressSave();
    PlayerHost.gen++;
    PlayerHost.started = false;
    PlayerHost.prepared = false;
    PlayerHost.attached = '';
    PlayerHost.url = '';
    PlayerHost.headers = '';
    PlayerHost.w = 0;
    PlayerHost.h = 0;
    PlayerHost.duration = 0;
    AppStorage.setOrCreate<number>('videoW', 0);
    AppStorage.setOrCreate<number>('videoH', 0);
    if (PlayerHost.surfaceTimer !== -1) {
      clearTimeout(PlayerHost.surfaceTimer);
      PlayerHost.surfaceTimer = -1;
    }
    // 真出过错就留着错误原文（用户可能先按停止再来报结果），
    // 没出错才清干净 —— harmony.9 的假 TypeError 就是靠这一条不再残留。
    const wasError = PlayerHost.state === 'error';
    PlayerHost.releasePlayer();
    PlayerHost.setState('stopped');
    PlayerHost.setVisible(false);
    if (!wasError) {
      PlayerHost.setErr('-');
    }
    PlayerHost.note = '-';
    PlayerHost.t0 = 0;
    PlayerHost.trace('I', 'stop' + (PlayerHost.last !== '-' ? '（上次 ' + PlayerHost.last + '）' : ''));
  }

  private static releasePlayer(): void {
    PlayerHost.stopProgressSave();
    const p = PlayerHost.player;
    PlayerHost.player = null;
    if (p === null) {
      return;
    }
    try {
      p.off('stateChange');
      p.off('error');
      p.release();
    } catch (e) {
      PlayerHost.trace('W', 'release 异常: ' + String(e));
    }
  }

  /**
   * 把 AVPlayer 的错误翻译成一句人话。
   * 播放页要靠这句话决定「重试」还是「换源」，所以 403/404 这类
   * HTTP 语义必须从 message 里认出来 —— AVPlayer 只会给一个笼统的 code。
   */
  private static describe(code: number, msg: string): string {
    if (msg.indexOf('403') >= 0) {
      return '源站拒绝访问（403）：可能需要 Referer / UA，或地址已失效';
    }
    if (msg.indexOf('404') >= 0) {
      return '地址不存在（404），换源';
    }
    if (code === 5400104) {
      return '网络超时，重试';
    }
    if (code === 5400103) {
      return '分片拉取失败（IO），换源或重试';
    }
    if (code === 5400106) {
      return '格式不支持：这条流 AVPlayer 解不了';
    }
    if (code === 5400102) {
      return '播放器状态不允许该操作：' + msg;
    }
    return msg;
  }

  /** 暂停 / 继续：播放层控制条直接调用，不走 JS 桥 */
  static pause(): void {
    const p = PlayerHost.player;
    if (p === null || PlayerHost.state !== 'playing') {
      return;
    }
    // 不接 .then：这个 SDK 里 setMediaSource 就出现过「声明 Promise 实为 void」，
    // 控制类命令一律只发不收，状态以 stateChange 为准
    try {
      p.pause();
      PlayerHost.trace('I', 'pause');
    } catch (e) {
      PlayerHost.trace('W', 'pause 失败: ' + String(e));
    }
  }

  static resume(): void {
    const p = PlayerHost.player;
    if (p === null || PlayerHost.state !== 'paused') {
      return;
    }
    try {
      p.play();
      PlayerHost.trace('I', 'resume');
    } catch (e) {
      PlayerHost.trace('W', 'resume 失败: ' + String(e));
    }
  }

  /** 用同一地址重来一遍（错误页的「重试」） */
  static retry(): void {
    if (PlayerHost.url.length === 0) {
      PlayerHost.trace('W', 'retry 忽略：没有上次地址');
      return;
    }
    const u = PlayerHost.url;
    const h = PlayerHost.headers;
    PlayerHost.trace('I', 'retry: ' + u);
    PlayerHost.play(u, h);
  }

  /** 给 JS 的状态快照 */
  static status(): string {
    const o: Record<string, Object> = {
      'visible': PlayerHost.isVisible(),
      'state': PlayerHost.state,
      'url': PlayerHost.url,
      'width': PlayerHost.w,
      'height': PlayerHost.h,
      'duration': PlayerHost.duration,
      'err': PlayerHost.err,
      'surface': PlayerHost.surfaceId.length > 0,
      'attached': PlayerHost.attached.length > 0,
      'ms': PlayerHost.t0 > 0 ? PlayerHost.elapsed() : 0,
      'note': PlayerHost.note,
      'last': PlayerHost.last,
      'position': PlayerHost.pos,
      'speed': PlayerHost.rate,
      'queueIndex': PlayerHost.queueIndex,
      'queueLen': PlayerHost.queue.length,
      'title': PlayerHost.queueTitle,
      // 返回事件的第二通道：ArkTS 收到底层侧滑时给 backSeq 加一，
      // JS 除了轮询 OrionStore，还能从 status 里读到同一个值。
      // C++ 桥（play/stop/status）是这条链路上最稳的一条，双通道互为备份。
      'back': NavMirror.backSeq
    };
    return JSON.stringify(o);
  }

  /**
   * 当前播放进度（毫秒）。
   * 控制条每秒读一次；直播流 duration 为 -1，进度恒 0，进度条直接隐藏。
   */
  /**
   * 每 5 秒把进度写进 AppStorage。
   * 存成 `orion.pos.<源:条目>`，JS 的 OrionStore.get 会直接从这里取，
   * 不落盘、不经过 Preferences —— 详情页的「继续观看」用它补服务端的延迟。
   */
  private static saveProgress(): void {
    if (PlayerHost.recKey.length === 0) {
      return;
    }
    const ms = Math.round(PlayerHost.pos);
    if (ms <= 0) {
      return;
    }
    try {
      const json = '{"i":' + PlayerHost.queueIndex + ',"ms":' + ms + '}';
      AppStorage.setOrCreate<string>('orion.pos.' + PlayerHost.recKey, json);
    } catch (e) {
      // 存不下不影响播放
    }
  }

  private static startProgressSave(): void {
    if (PlayerHost.progressTimer !== -1) {
      return;
    }
    PlayerHost.progressTimer = setInterval(() => {
      PlayerHost.saveProgress();
    }, 5000);
  }

  private static stopProgressSave(): void {
    if (PlayerHost.progressTimer !== -1) {
      clearInterval(PlayerHost.progressTimer);
      PlayerHost.progressTimer = -1;
    }
  }

  static position(): number {
    const p = PlayerHost.player;
    if (p !== null && (PlayerHost.state === 'playing' || PlayerHost.state === 'paused')) {
      try {
        const t = p.currentTime;
        if (t >= 0) {
          PlayerHost.pos = t;
        }
      } catch (e) {
        // 状态切换瞬间读 currentTime 会抛，保留上次值即可
      }
    }
    return PlayerHost.pos;
  }

  static durationMs(): number {
    return PlayerHost.duration;
  }

  /** 拖动进度条。直播（duration <= 0）忽略。 */
  static seek(ms: number): void {
    const p = PlayerHost.player;
    if (p === null || PlayerHost.duration <= 0) {
      return;
    }
    let target = Math.round(ms);
    if (target < 0) {
      target = 0;
    }
    if (target > PlayerHost.duration) {
      target = PlayerHost.duration;
    }
    try {
      p.seek(target);
      PlayerHost.pos = target;
      PlayerHost.trace('I', 'seek ' + target + 'ms');
    } catch (e) {
      PlayerHost.trace('W', 'seek 失败: ' + String(e));
    }
  }

  /** 倍速。切集后 play 会重建 AVPlayer，prepared 时会按这里的值补设。 */
  static setSpeed(x: number): void {
    let v = x;
    if (!(v > 0)) {
      v = 1;
    }
    PlayerHost.rate = v;
    const p = PlayerHost.player;
    if (p === null) {
      return;
    }
    try {
      p.setSpeed(v);
      PlayerHost.trace('I', 'setSpeed ' + v);
    } catch (e) {
      PlayerHost.trace('W', 'setSpeed 失败: ' + String(e));
    }
  }

  static speed(): number {
    return PlayerHost.rate;
  }

  /**
   * 记录本轮剧集列表，供控制条上下集。
   * json: {"urls":["..."],"index":0,"title":"剧名"}
   * 由 JS 在起播前调用；从「最近播放」直接起播时可能没有队列，
   * 此时 hasNext/hasPrev 均为 false，控制条对应按钮置灰。
   */
  static setQueue(json: string): void {
    try {
      const o = JSON.parse(json) as Record<string, Object>;
      const arr = o['urls'];
      if (Array.isArray(arr)) {
        const list: string[] = [];
        for (let i = 0; i < arr.length; i++) {
          const u = arr[i] as string;
          if (u !== undefined && u !== null && u.length > 0) {
            list.push(u);
          }
        }
        PlayerHost.queue = list;
      } else {
        PlayerHost.queue = [];
      }
      const idx = o['index'];
      PlayerHost.queueIndex = typeof idx === 'number' ? idx : 0;
      const t = o['title'];
      PlayerHost.queueTitle = typeof t === 'string' ? t : '';
      PlayerHost.trace('I', 'setQueue ' + PlayerHost.queue.length + ' 集，index=' + PlayerHost.queueIndex);
    } catch (e) {
      PlayerHost.trace('W', 'setQueue 解析失败: ' + String(e));
    }
  }

  static hasNext(): boolean {
    return PlayerHost.queue.length > 0 && PlayerHost.queueIndex + 1 < PlayerHost.queue.length;
  }

  static hasPrev(): boolean {
    return PlayerHost.queue.length > 0 && PlayerHost.queueIndex > 0;
  }

  /** 选集面板用：总集数与当前集号（0 基） */
  static queueSize(): number {
    return PlayerHost.queue.length;
  }

  static queuePos(): number {
    return PlayerHost.queueIndex;
  }

  /** 点集号直接切。队列外的下标忽略，避免越界把 AVPlayer 拖挂 */
  static jumpTo(index: number): void {
    if (index < 0 || index >= PlayerHost.queue.length) {
      return;
    }
    if (index === PlayerHost.queueIndex && PlayerHost.player !== null) {
      return;
    }
    PlayerHost.saveProgress();
    PlayerHost.queueIndex = index;
    const url = PlayerHost.queue[index];
    PlayerHost.trace('I', '选集跳到 #' + (index + 1));
    PlayerHost.play(url, PlayerHost.headers);
  }

  /** 下一集：同一份 headers、同一份队列，直接换地址重播 */
  static next(): void {
    if (!PlayerHost.hasNext()) {
      return;
    }
    // 切集前把这一集的进度落一次
    PlayerHost.saveProgress();
    PlayerHost.queueIndex++;
    const url = PlayerHost.queue[PlayerHost.queueIndex];
    PlayerHost.trace('I', '切到下一集 #' + (PlayerHost.queueIndex + 1));
    PlayerHost.play(url, PlayerHost.headers);
  }

  static prev(): void {
    if (!PlayerHost.hasPrev()) {
      return;
    }
    PlayerHost.saveProgress();
    PlayerHost.queueIndex--;
    const url = PlayerHost.queue[PlayerHost.queueIndex];
    PlayerHost.trace('I', '切到上一集 #' + (PlayerHost.queueIndex + 1));
    PlayerHost.play(url, PlayerHost.headers);
  }

  /** 控制条标题：有队列时带集号 */
  static title(): string {
    if (PlayerHost.queueTitle.length === 0) {
      return '';
    }
    if (PlayerHost.queue.length <= 1) {
      return PlayerHost.queueTitle;
    }
    return PlayerHost.queueTitle + ' · 第 ' + (PlayerHost.queueIndex + 1) + ' 集';
  }
}
