import { UITurboModule, UITurboModuleContext } from '@rnoh/react-native-openharmony';
import { preferences } from '@kit.ArkData';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { Diag } from '../diag/Diag';
import { NavMirror } from '../nav/NavMirror';

const DOMAIN: number = 0x0A11;
const TAG: string = 'OrionStore';
const STORE_NAME: string = 'oriontv_store';

interface StoreInfo {
  ready: boolean;
  name: string;
  keys: number;
  err: string;
}

/**
 * 本机键值存储（Preferences）。
 *
 * JS 侧靠它记住：服务器地址、账号、会话标记、片单。
 * 方法全部同步返回，JS 侧用 try/catch 兜底 —— 存储不可用时退化成内存 Map，
 * 应用仍能用，只是重启后要重新填服务器地址。
 *
 * 注意 getPreferencesSync 必须拿到 AbilityContext；拿不到就置 ready=false，
 * 让 JS 侧立刻知道「这台机器存不住」，而不是静默丢数据。
 */
export class OrionStoreTurboModule extends UITurboModule {
  static readonly NAME: string = 'OrionStore';

  private store: preferences.Preferences | null = null;
  private err: string = '';

  constructor(ctx: UITurboModuleContext) {
    super(ctx);
    try {
      const abilityContext = ctx.uiAbilityContext;
      if (abilityContext === undefined || abilityContext === null) {
        this.err = 'uiAbilityContext 为空';
        hilog.error(DOMAIN, TAG, 'uiAbilityContext 为空，偏好设置不可用');
      } else {
        const opt: preferences.Options = { name: STORE_NAME };
        this.store = preferences.getPreferencesSync(abilityContext, opt);
        Diag.s.storeOk = 1;
        hilog.info(DOMAIN, TAG, '偏好设置就绪: %{public}s', STORE_NAME);
      }
    } catch (e) {
      this.err = String(e);
      hilog.error(DOMAIN, TAG, '初始化失败: %{public}s', String(e));
    }
  }

  /** 读一个键；不存在返回空串（JS 侧用 length 判断，不用 undefined） */
  get(key: string): string {
    // 返回手势的实时值只存在于内存，不落盘，必须在这里直接给
    if (key === 'nav.backSeq') {
      return String(NavMirror.backSeq);
    }
    if (key === 'nav.depth') {
      return String(NavMirror.depth);
    }
    if (key === 'nav.home') {
      return NavMirror.atHome ? '1' : '0';
    }
    if (key === 'nav.pageBack') {
      return NavMirror.pageCanBack ? '1' : '0';
    }
    // 播放进度只活在内存里（每 5 秒由 PlayerHost 写 AppStorage），不落盘
    if (key.startsWith('orion.pos.')) {
      const v = AppStorage.get<string>(key);
      return v === undefined || v === null ? '' : v;
    }
    if (this.store === null) {
      return '';
    }
    try {
      const v = this.store.getSync(key, '') as string;
      return v === undefined || v === null ? '' : v;
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'get 失败: %{public}s', String(e));
      return '';
    }
  }

  /** 写一个键；返回是否成功。落盘是异步的，这里只保证写进内存并触发 flush */
  set(key: string, value: string): boolean {
    // 返回手势的跨端协议，先于偏好库处理 —— 即使存储不可用，这几条也照常生效。
    //   nav.depth        JS 路由栈深
    //   nav.home         当前是否停在首页（只有首页的侧滑才允许退出应用）
    //   nav.backHandled  JS 已处理过一次返回（仅用于日志）
    if (key === 'nav.depth') {
      const n = parseInt(value, 10);
      if (!isNaN(n) && n > 0) {
        NavMirror.depth = n;
      }
    } else if (key === 'nav.home') {
      NavMirror.atHome = value === '1';
    } else if (key === 'nav.pageBack') {
      NavMirror.pageCanBack = value === '1';
    } else if (key === 'nav.backHandled') {
      NavMirror.lastBackHandled = Date.now();
    } else if (key === 'nav.exit') {
      // harmony.22 起不再由这条路径退出应用：判错一次用户就丢一次上下文，
      // 代价远大于「侧滑没反应」。真正该退出时原生 onBackPress 会 return false，
      // 交给系统自己退。
      hilog.info(DOMAIN, TAG, '收到 nav.exit，但已改为交还系统处理');
      return true;
    }
    if (this.store === null) {
      return false;
    }
    try {
      this.store.putSync(key, value === undefined || value === null ? '' : value);
      this.store.flush().catch((e: Error) => {
        hilog.error(DOMAIN, TAG, 'flush 失败: %{public}s', String(e));
      });
      return true;
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'set 失败: %{public}s', String(e));
      return false;
    }
  }

  remove(key: string): boolean {
    if (this.store === null) {
      return false;
    }
    try {
      this.store.deleteSync(key);
      this.store.flush().catch(() => {
      });
      return true;
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'remove 失败: %{public}s', String(e));
      return false;
    }
  }

  clear(): boolean {
    if (this.store === null) {
      return false;
    }
    try {
      this.store.clearSync();
      this.store.flush().catch(() => {
      });
      return true;
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'clear 失败: %{public}s', String(e));
      return false;
    }
  }

  /** 所有键名，JSON 数组字符串（排查存储里到底有什么） */
  keys(): string {
    if (this.store === null) {
      return '[]';
    }
    try {
      const all = this.store.getAllSync();
      const list: string[] = [];
      for (const k of Object.keys(all)) {
        list.push(k);
      }
      return JSON.stringify(list);
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'keys 失败: %{public}s', String(e));
      return '[]';
    }
  }

  /** 存储是否可用，JSON 字符串 */
  info(): string {
    let count: number = 0;
    if (this.store !== null) {
      try {
        count = Object.keys(this.store.getAllSync()).length;
      } catch (e) {
        count = -1;
      }
    }
    const info: StoreInfo = {
      ready: this.store !== null,
      name: STORE_NAME,
      keys: count,
      err: this.err
    };
    return JSON.stringify(info);
  }
}
