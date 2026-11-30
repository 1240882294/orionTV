import {
  RNOHPackage,
  RNPackageContext,
  TurboModulesFactory,
  UITurboModule,
  UITurboModuleContext
} from '@rnoh/react-native-openharmony';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { OrionLogTurboModule } from './OrionLogTurboModule';
import { OrionPlayerTurboModule } from './OrionPlayerTurboModule';
import { OrionStoreTurboModule } from './OrionStoreTurboModule';
import { Diag } from '../diag/Diag';

const DOMAIN: number = 0x0A11;
const TAG: string = 'PkgReg';

/**
 * 手写的 TurboModulesFactory，直接交给 RNInstance。
 *
 * 为什么不用框架的 Map 适配器：`createEagerUITurboModuleByNameMap` 走的是
 * `TurboModulesFactoryFromPackageAdapter`，中间隔了一层闭包和参数属性初始化，
 * 出问题时 ArkTS 侧看不到任何痕迹。这里自己实现，hasTurboModule /
 * createTurboModule 一被调用就记账，能不能被 C++ 问到一目了然。
 *
 * 现在承载三个模块：OrionLog（日志落盘）、OrionPlayer（播放控制）、
 * OrionStore（偏好设置落盘，存服务器地址/账号/会话）。
 */
class OrionLogFactory extends TurboModulesFactory<UITurboModule, UITurboModuleContext> {
  private logMod: UITurboModule | null = null;
  private playerMod: UITurboModule | null = null;
  private storeMod: UITurboModule | null = null;

  constructor(ctx: UITurboModuleContext) {
    super(ctx);
  }

  hasTurboModule(name: string): boolean {
    if (name !== OrionLogTurboModule.NAME && name !== OrionPlayerTurboModule.NAME
      && name !== OrionStoreTurboModule.NAME) {
      return false;
    }
    Diag.s.hasCalls += 1;
    hilog.info(DOMAIN, TAG, 'hasTurboModule(%{public}s) 被问到 第%{public}d次', name, Diag.s.hasCalls);
    return true;
  }

  createTurboModule(name: string): UITurboModule | null {
    Diag.s.newCalls += 1;
    hilog.info(DOMAIN, TAG, 'createTurboModule(%{public}s) 被调用 第%{public}d次', name, Diag.s.newCalls);
    try {
      if (name === OrionLogTurboModule.NAME) {
        if (this.logMod === null) {
          this.logMod = new OrionLogTurboModule(this.ctx);
        }
        return this.logMod;
      }
      if (name === OrionPlayerTurboModule.NAME) {
        if (this.playerMod === null) {
          this.playerMod = new OrionPlayerTurboModule(this.ctx);
        }
        return this.playerMod;
      }
      if (name === OrionStoreTurboModule.NAME) {
        if (this.storeMod === null) {
          this.storeMod = new OrionStoreTurboModule(this.ctx);
        }
        return this.storeMod;
      }
    } catch (e) {
      Diag.s.lazyErr = String(e);
      hilog.error(DOMAIN, TAG, 'createTurboModule 构造失败: %{public}s', String(e));
      return null;
    }
    return null;
  }
}

/**
 * 把 OrionLog / OrionPlayer 注册进 RNOH。
 * JS 侧通过 TurboModuleRegistry.get('OrionLog' | 'OrionPlayer') 拿到实例。
 *
 * 三条注册路径都走，互为备份，且各自记账：
 *  1. createTurboModulesFactory —— 手写 factory，能记录 C++ 是否来问过；
 *  2. createEagerUITurboModuleByNameMap —— 包初始化时就把实例建好；
 *  3. getUITurboModuleFactoryByNameMap —— 懒工厂，真来要模块时兜底。
 */
export class OrionLogPackage extends RNOHPackage {
  constructor(ctx: RNPackageContext) {
    super(ctx);
    Diag.s.ctorCalls += 1;
    hilog.info(DOMAIN, TAG, 'OrionLogPackage 构造完成');
  }

  override getDebugName(): string {
    Diag.s.debugNameCalls += 1;
    hilog.info(DOMAIN, TAG, 'OrionLogPackage.getDebugName 被调用');
    return 'OrionLogPackage';
  }

  override createTurboModulesFactory(ctx: UITurboModuleContext): TurboModulesFactory {
    hilog.info(DOMAIN, TAG, 'createTurboModulesFactory 被调用，返回手写 factory');
    return new OrionLogFactory(ctx);
  }

  override async createEagerUITurboModuleByNameMap(
    ctx: UITurboModuleContext
  ): Promise<Map<string, UITurboModule>> {
    Diag.s.eagerCalls += 1;
    const map = new Map<string, UITurboModule>();
    try {
      map.set(OrionLogTurboModule.NAME, new OrionLogTurboModule(ctx));
      Diag.s.eagerOk += 1;
      hilog.info(DOMAIN, TAG, 'OrionLog 已 eager 创建');
    } catch (e) {
      Diag.s.eagerErr = String(e);
      hilog.error(DOMAIN, TAG, 'OrionLog eager 创建失败: %{public}s', String(e));
    }
    try {
      map.set(OrionPlayerTurboModule.NAME, new OrionPlayerTurboModule(ctx));
      hilog.info(DOMAIN, TAG, 'OrionPlayer 已 eager 创建');
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'OrionPlayer eager 创建失败: %{public}s', String(e));
    }
    try {
      map.set(OrionStoreTurboModule.NAME, new OrionStoreTurboModule(ctx));
      hilog.info(DOMAIN, TAG, 'OrionStore 已 eager 创建');
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'OrionStore eager 创建失败: %{public}s', String(e));
    }
    return map;
  }

  override getUITurboModuleFactoryByNameMap()
    : Map<string, (ctx: UITurboModuleContext) => UITurboModule> {
    const map = new Map<string, (ctx: UITurboModuleContext) => UITurboModule>();
    map.set(OrionLogTurboModule.NAME,
      (ctx: UITurboModuleContext) => {
        // C++ 真来要模块时才会走到这里；走进来却抛异常，Diag 会把原因留下来
        Diag.s.lazyCalls += 1;
        try {
          return new OrionLogTurboModule(ctx);
        } catch (e) {
          Diag.s.lazyErr = String(e);
          throw new Error(String(e));
        }
      });
    map.set(OrionPlayerTurboModule.NAME,
      (ctx: UITurboModuleContext) => new OrionPlayerTurboModule(ctx));
    map.set(OrionStoreTurboModule.NAME,
      (ctx: UITurboModuleContext) => new OrionStoreTurboModule(ctx));
    return map;
  }
}
