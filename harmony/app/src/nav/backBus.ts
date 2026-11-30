/**
 * 页面级返回处理。
 *
 * 路由栈只记录「页面」，但首页里面还有一层状态：分类 / 标签。
 * 用户在「电影」里侧滑，直觉上是回上一个分类，而不是退出应用 ——
 * 这一层状态只有页面自己知道，所以由页面注册一个处理器，
 * 返回事件到来时先问它，没人接手再走路由栈。
 *
 * 只保留一个处理器：同一时刻只有当前页面在屏幕上，多注册只会打架。
 */
type Handler = () => boolean;

let handler: Handler | null = null;

export function setPageBackHandler(h: Handler | null): void {
  handler = h;
}

/** 返回 true 表示页面自己消费掉了这次返回（不会再退路由栈） */
export function runPageBack(): boolean {
  if (!handler) {
    return false;
  }
  try {
    return handler();
  } catch (e) {
    return false;
  }
}

/** 供诊断面板展示：当前是否有页面级的返回处理器 */
export function hasPageBackHandler(): boolean {
  return handler !== null;
}
