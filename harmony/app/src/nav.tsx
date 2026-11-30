import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { kvSet } from './server/store';

/**
 * 极简路由栈。
 *
 * 不引 expo-router / react-navigation：鸿蒙端的页面只有 6 个，层级也只有
 * 「Tab 根页 → 详情」一层。自己维护一个数组，行为可控、没有额外依赖，
 * 冷启动也少一层初始化。
 *
 * 返回语义：栈深 > 1 就退一层，否则返回 false 交给系统。
 * 鸿蒙侧滑手势由 ArkTS 的 onBackPress 接住 —— RN 自带的 BackHandler
 * 在鸿蒙上是空实现，所以这里把栈深写给原生，让 onBackPress 能同步判断
 * 「退栈」还是「交还系统」。
 *
 * 注意：写栈深必须发生在 push/back 的同一拍，不能只靠 useEffect ——
 * effect 在渲染后才跑，用户「点进详情立刻侧滑」时原生还读着旧值，
 * 就会直接退出应用。这里用 ref 记账，进/退栈时同步写。
 */

export type Route =
  | { name: 'home' }
  | { name: 'search' }
  | { name: 'favorites' }
  | { name: 'settings' }
  | {
      name: 'detail';
      q: string;
      source: string;
      id?: string;
      /**
       * 从「最近播放」进来时把服务端记录一起带上。
       *
       * 详情页会重新按标题搜一遍源，站点重新爬过之后 id 可能变了 ——
       * 那时 key 对不上，续播点就丢了（用户看到的就是「只知道第几集」）。
       * 带着这几个值进来，搜索没命中也能立刻显示正确的进度。
       */
      recKey?: string;
      recIndex?: number;
      /** 毫秒 */
      recPos?: number;
      /** 毫秒 */
      recTotal?: number;
    }
  | { name: 'diag' }
  | { name: 'history' }
  | { name: 'playlist' };

export const TAB_ROUTES: Route['name'][] = ['home', 'search', 'favorites', 'settings'];

export function routeKey(r: Route): string {
  if (r.name === 'detail') {
    return `detail:${r.source}:${r.id ?? r.q}`;
  }
  return r.name;
}

interface Nav {
  route: Route;
  depth: number;
  push: (r: Route) => void;
  back: () => boolean;
  /** 切 Tab：把栈重置成单个根页 */
  reset: (r: Route) => void;
}

const Ctx = createContext<Nav | null>(null);

/** 判断某个路由是不是首页（根层的四个 Tab 里，只有首页侧滑才退出应用） */
function homeOf(r: Route | undefined): boolean {
  return (r?.name ?? 'home') === 'home';
}

export function NavProvider({ children }: { children: React.ReactNode }) {
  const [stack, setStack] = useState<Route[]>([{ name: 'home' }]);
  // 与 stack 同步的镜像：给原生读的那份不能等 render
  const depthRef = useRef(1);
  const stackRef = useRef<Route[]>([{ name: 'home' }]);

  /**
   * 同步给原生：栈深 + 是否停在首页。
   *
   * 原生的 onBackPress 靠这两个值决定「拦住」还是「交还系统」：
   *   depth > 1        → 一定拦住，等 JS 退栈
   *   depth == 1 且非首页 → 拦住，JS 切回首页
   *   首页             → 交还系统（退出应用）
   * 这样原生永远不会自己把应用关掉，避免「子页侧滑直接回桌面」。
   */
  const syncDepth = useCallback((n: number, atHome: boolean) => {
    depthRef.current = n;
    try {
      kvSet('nav.depth', String(n));
      kvSet('nav.home', atHome ? '1' : '0');
    } catch (e) {
      // 存不下去最多是根页退不出去，不影响页面切换
    }
  }, []);

  const push = useCallback((r: Route) => {
    const next = [...stackRef.current, r];
    stackRef.current = next;
    setStack(next);
    syncDepth(next.length, false);
  }, [syncDepth]);

  const back = useCallback(() => {
    const s = stackRef.current;
    if (s.length > 1) {
      const next = s.slice(0, -1);
      stackRef.current = next;
      setStack(next);
      syncDepth(next.length, homeOf(next[next.length - 1]));
      return true;
    }
    // 根层但不在首页（搜索 / 收藏 / 设置）：侧滑回首页，而不是退出应用。
    // 安卓端在这几个 Tab 上侧滑是退应用，但鸿蒙的系统手势更容易误触边缘，
    // 退应用代价太大 —— 回首页更符合「返回上一级」的直觉。
    if (s.length === 1 && !homeOf(s[0])) {
      const next: Route[] = [{ name: 'home' }];
      stackRef.current = next;
      setStack(next);
      syncDepth(1, true);
      return true;
    }
    return false;
  }, [syncDepth]);

  const reset = useCallback((r: Route) => {
    const next: Route[] = [r];
    stackRef.current = next;
    setStack(next);
    syncDepth(1, homeOf(r));
  }, [syncDepth]);

  // 兜底：栈真被别处改动时把 ref 拉回来（正常路径上面已经写过了）
  useEffect(() => {
    if (depthRef.current !== stack.length) {
      stackRef.current = stack;
      syncDepth(stack.length, homeOf(stack[stack.length - 1]));
    }
  }, [stack, syncDepth]);

  const value = useMemo<Nav>(
    () => ({ route: stack[stack.length - 1], depth: stack.length, push, back, reset }),
    [stack, push, back, reset],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useNav(): Nav {
  const v = useContext(Ctx);
  if (!v) {
    throw new Error('useNav 必须在 NavProvider 内使用');
  }
  return v;
}
