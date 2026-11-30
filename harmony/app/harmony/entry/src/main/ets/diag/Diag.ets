/**
 * 桥接诊断记录（仅用于排查自检版问题，S1 前可整块删除）。
 *
 * 为什么要有它：鸿蒙真机上 JS 拿不到原生日志模块，只能看到「未注册」，
 * 但「包没注册进 RNInstance」「包注册了但工厂没被调用」「模块构造抛异常」
 * 三种情况在 JS 侧表现完全一样。这里把 ArkTS 侧每一步都记账，
 * 由 Index 页在左下角常驻显示，一轮装机就能定位到具体是哪一步断的。
 *
 * 同时每条事实都会打到 hilog（TAG=PkgReg），有 hdc 的话抓日志即可。
 */
export class DiagState {
  /** getRNOHPackages 被调用次数（RNApp 的 createRNPackages 是否生效） */
  pkgCalls: number = 0;
  /** 本次交给 RNInstance 的包数量 */
  pkgCount: number = 0;
  /** OrionLogPackage 被构造次数 */
  ctorCalls: number = 0;
  /** getDebugName 被调用次数（RNInstance 真的遍历到我们的包了） */
  debugNameCalls: number = 0;
  /** eager 创建调用次数与成功次数 */
  eagerCalls: number = 0;
  eagerOk: number = 0;
  eagerErr: string = '-';
  /**
   * 自定义 TurboModulesFactory 上 hasTurboModule('OrionLog') / createTurboModule('OrionLog')
   * 的调用次数。这是判断「C++ 到底有没有来问」的关键：
   *   has>0  → C++ 确实问了，管线是通的，问题在返回值之后的环节；
   *   has=0  → C++ 从没问过，说明它拿到的 provider 不是我们装配的那个。
   */
  hasCalls: number = 0;
  newCalls: number = 0;
  /** 懒工厂被调用次数（C++ 真的来要模块了）与异常 */
  lazyCalls: number = 0;
  lazyErr: string = '-';
  /** 模块构造成功次数与异常 */
  tmOk: number = 0;
  tmErr: string = '-';
  /** ArkTS 侧文件能力 */
  filesDir: string = '-';
  logReady: number = 0;
  logSize: number = 0;
  /** 偏好设置（OrionStore）是否就绪：1 可用，0 不可用 */
  storeOk: number = 0;
  /**
   * ArkTS 侧直接问自身 TurboModuleProvider 的结果。
   * object = ArkTS 手里有这个模块，断点在 C++/JS 一段；
   * null   = ArkTS provider 里就没有，断点在包注册这一段。
   * 对照组用 PlatformConstants（RN 自带模块），用来区分「provider 整体坏了」和「只有我们的模块缺」。
   */
  arkTv: string = '-';
  arkCmp: string = '-';
  /** JS 侧环境快照（由 JS 回填到 hilog，这里只存 ArkTS 读到的部分） */
  jsEnv: string = '-';
}

export class Diag {
  static readonly s: DiagState = new DiagState();

  private static short(v: string): string {
    if (v.length <= 40) {
      return v;
    }
    return v.substring(0, 40) + '…';
  }

  static summary(): string {
    const s = Diag.s;
    return '桥接诊断(v8)\n' +
      '包注册 调用' + s.pkgCalls + ' 包数' + s.pkgCount +
      ' 构造' + s.ctorCalls + ' 取名' + s.debugNameCalls + '\n' +
      'eager 调用' + s.eagerCalls + ' 成功' + s.eagerOk + ' 错:' + Diag.short(s.eagerErr) + '\n' +
      'lazy 调用' + s.lazyCalls + ' 错:' + Diag.short(s.lazyErr) + '\n' +
      'C++来问 has' + s.hasCalls + ' new' + s.newCalls + '\n' +
      '模块构造成功' + s.tmOk + ' 错:' + Diag.short(s.tmErr) + '\n' +
      'ArkTS直查 OrionLog=' + s.arkTv + ' 对照=' + s.arkCmp + '\n' +
      '文件 ready' + s.logReady + ' ' + s.logSize + 'B\n' +
      'C++壳 OrionLog 方法表已登记(6) store=' + s.storeOk;
  }

  /** 单行版：写 hilog 和日志文件用，避免多行被日志前缀切碎 */
  static oneLine(): string {
    const s = Diag.s;
    return 'pkg=' + s.pkgCalls + '/' + s.pkgCount +
      ' name=' + s.debugNameCalls +
      ' eager=' + s.eagerCalls + '/' + s.eagerOk +
      ' eagerErr=' + Diag.short(s.eagerErr) +
      ' lazy=' + s.lazyCalls +
      ' lazyErr=' + Diag.short(s.lazyErr) +
      ' has=' + s.hasCalls +
      ' new=' + s.newCalls +
      ' tm=' + s.tmOk +
      ' tmErr=' + Diag.short(s.tmErr) +
      ' arkTv=' + s.arkTv +
      ' arkCmp=' + s.arkCmp +
      ' ready=' + s.logReady +
      ' size=' + s.logSize +
      ' store=' + s.storeOk;
  }
}
