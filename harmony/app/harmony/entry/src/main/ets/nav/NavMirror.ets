/**
 * 返回手势的跨端状态镜像（同进程静态字段，不走磁盘）。
 *
 * 为什么不用偏好库直接读：`preferences` 是异步 flush，且 Index 里
 * `getPreferencesSync` 拿到的实例与 TurboModule 侧的实例是否同一份，
 * 依赖 Context 与缓存策略 —— harmony.18 的侧滑仍直接退桌面，就是这条
 * 链路在真机上没兑现。这里改用静态字段：JS 每次路由变化 ->
 * OrionStore.set('nav.depth' / 'nav.home') -> 写这里，Index.onBackPress 同步读。
 *
 * harmony.22 起原生不再主动退出应用：只在「首页且无处可退」时
 * return false 交还系统。其余情况一律拦住，靠 backSeq 通知 JS 退栈。
 */
export class NavMirror {
  /** 1 = 根层，>1 = 还有上一页 */
  static depth: number = 1;
  /** 当前是否停在首页 Tab —— 只有首页的侧滑才允许退出应用 */
  static atHome: boolean = true;
  /**
   * 当前页面内部还有没有「上一级」（首页的分类/标签历史）。
   * 路由栈看不到这一层：在「电影」里对路由来说仍是根页，直接交还系统
   * 就会退出应用。JS 每次切换分类/标签时把结果写进来。
   */
  static pageCanBack: boolean = false;
  /** 返回事件序号：JS 轮询它来判断「原生刚收到一次侧滑」 */
  static backSeq: number = 0;
  /** JS 处理过一次返回的时间戳；仅用于日志与排查 */
  static lastBackHandled: number = 0;
}
