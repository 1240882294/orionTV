import React, { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { NavProvider, TAB_ROUTES, useNav, type Route } from './nav';
import HomeScreen from './pages/HomeScreen';
import SearchScreen from './pages/SearchScreen';
import FavoritesScreen from './pages/FavoritesScreen';
import DetailScreen from './pages/DetailScreen';
import DiagScreen from './pages/DiagScreen';
import HistoryScreen from './pages/HistoryScreen';
import ServerScreen from './server/ServerScreen';
import GateScreen from './server/GateScreen';
import PlaylistScreen from './playlist/PlaylistScreen';
import { gateRun, gateSkip, useGate } from './server/gate';
import { bindNative, hasNative, logger } from './log/logger';
import { getNativeLog } from './native/OrionLog';
import { status as playerStatus } from './native/OrionPlayer';
import { runPageBack } from './nav/backBus';
import { kvGet, kvSet } from './server/store';
import { theme } from './ui/theme';

/**
 * 应用壳。
 *
 * 结构对齐安卓手机端：底部四个 Tab（首页 / 搜索 / 收藏 / 设置），
 * 详情是压在 Tab 之上的子页，返回键退栈。
 *
 * 播放层不在 RN 里 —— 它是 ArkTS 侧的全屏 XComponent（Index.ets），
 * 由 PlayerHost 驱动，JS 只负责「点哪一集、播哪个地址」。
 */

/**
 * 底部导航图标。
 *
 * 安卓正式版用的是 lucide 的 Home / Search / Heart / Settings，24 号字形、
 * 描边 2、激活色 #007AFF、未激活 #8E8E93。鸿蒙没有 svg 运行时（不引原生
 * 依赖），这里用 View 手绘同构图形，尺寸全部落在 24×24 网格内。
 *
 * 之前用的是「2×2 方块 / 星形 / 三条横线」，其中星形和安卓的心形差得最远 ——
 * 这也是用户看着「图标不对」的主要原因。
 */

/** 首页：实心房子（屋顶 + 主体 + 门洞） */
function HomeGlyph({ color, bg }: { color: string; bg: string }) {
  return (
    <View style={styles.glyphBox}>
      <View style={[styles.roof, { borderBottomColor: color }]} />
      <View style={[styles.houseBody, { backgroundColor: color }]}>
        <View style={[styles.houseDoor, { backgroundColor: bg }]} />
      </View>
    </View>
  );
}

/** 搜索：圆环 + 斜柄 */
function SearchGlyph({ color }: { color: string }) {
  return (
    <View style={styles.glyphBox}>
      <View style={[styles.lens, { borderColor: color }]} />
      <View style={[styles.handle, { backgroundColor: color }]} />
    </View>
  );
}

/**
 * 收藏：实心心形（对应安卓的 Heart）。
 *
 * 之前用「两个圆 + 一个 rotate 45° 的圆角方块」拼心尖，鸿蒙的 RN 把那个
 * 方块画丢了（或画成了圆角团），只剩两个圆贴在一起 —— 看上去就是一个
 * 又宽又扁的疙瘩。现在改成「两个圆 + 一个向下的三角形（border 三角）」，
 * 全程不用 transform，形状在任何实现上都稳定。
 *
 * 几何：圆直径 12、圆心在 y=7；三角底边与两圆的水平直径重合（x 1.4→22.6），
 * 尖角落在 y=18.5，正好在 24×20 的格子内。
 */
function HeartGlyph({ color }: { color: string }) {
  return (
    <View style={styles.heartBox}>
      <View style={[styles.heartLobe, { left: 1.4, backgroundColor: color }]} />
      <View style={[styles.heartLobe, { left: 10.6, backgroundColor: color }]} />
      <View style={[styles.heartTip, { borderTopColor: color }]} />
    </View>
  );
}

/** 设置：三条带滑块的横线（对应 lucide 的 sliders，比纯横线更像「设置」） */
function SettingsGlyph({ color }: { color: string }) {
  return (
    <View style={styles.glyphBox}>
      <View style={[styles.track, { top: 4.5, backgroundColor: color }]} />
      <View style={[styles.knob, { top: 2, left: 4, backgroundColor: color }]} />
      <View style={[styles.track, { top: 10.5, backgroundColor: color }]} />
      <View style={[styles.knob, { top: 8, left: 11, backgroundColor: color }]} />
      <View style={[styles.track, { top: 16.5, backgroundColor: color }]} />
      <View style={[styles.knob, { top: 14, left: 7, backgroundColor: color }]} />
    </View>
  );
}

const TAB_BG = '#1C1C1E';
const TAB_ON = '#007AFF';
const TAB_OFF = '#8E8E93';

const TABS: {
  route: Route;
  label: string;
  glyph: (p: { color: string }) => React.ReactElement;
}[] = [
  { route: { name: 'home' }, label: '首页', glyph: (p) => <HomeGlyph color={p.color} bg={TAB_BG} /> },
  { route: { name: 'search' }, label: '搜索', glyph: SearchGlyph },
  { route: { name: 'favorites' }, label: '收藏', glyph: HeartGlyph },
  { route: { name: 'settings' }, label: '设置', glyph: SettingsGlyph },
];

function TabBar() {
  const nav = useNav();
  const current = nav.route.name;
  return (
    <View style={styles.tabBar}>
      {TABS.map((t) => {
        const on = t.route.name === current;
        return (
          <Pressable key={t.label} onPress={() => nav.reset(t.route)} style={styles.tabItem}>
            {t.glyph({ color: on ? TAB_ON : TAB_OFF })}
            <Text style={[styles.tabText, { color: on ? TAB_ON : TAB_OFF }]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 子页统一头部：返回 + 标题 */
function SubPage({ title, children }: { title: string; children: React.ReactNode }) {
  const nav = useNav();
  return (
    <View style={styles.fill}>
      <View style={styles.subHeader}>
        <Pressable onPress={() => nav.back()} style={styles.backBtn} hitSlop={10}>
          <Text style={styles.backText}>‹ 返回</Text>
        </Pressable>
        <Text style={styles.subTitle} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.backBtn} />
      </View>
      <View style={styles.fill}>{children}</View>
    </View>
  );
}

function Body() {
  const nav = useNav();
  const route = nav.route;

  switch (route.name) {
    case 'home':
      return <HomeScreen />;
    case 'search':
      return <SearchScreen />;
    case 'favorites':
      return <FavoritesScreen />;
    case 'settings':
      return <ServerScreen />;
    case 'detail':
      return (
        <SubPage title="详情">
          <DetailScreen
            q={route.q}
            source={route.source}
            id={route.id}
            recKey={route.recKey}
            recIndex={route.recIndex}
            recPos={route.recPos}
            recTotal={route.recTotal}
            onBack={() => nav.back()}
          />
        </SubPage>
      );
    case 'diag':
      return (
        <SubPage title="诊断与日志">
          <DiagScreen />
        </SubPage>
      );
    case 'history':
      return (
        <SubPage title="观看记录">
          <HistoryScreen />
        </SubPage>
      );
    case 'playlist':
      return (
        <SubPage title="直链播放">
          <PlaylistScreen />
        </SubPage>
      );
    default:
      return <HomeScreen />;
  }
}

function Shell() {
  const gate = useGate();
  const nav = useNav();
  const isTab = TAB_ROUTES.includes(nav.route.name);
  // interval 里要拿到最新的 nav，但又不能让 effect 依赖它 —— 一旦依赖，
  // 每次渲染都会重建定时器并把「已处理序号」重置成当前值，正好把刚到的
  // 那次侧滑吞掉。用 ref 保存，定时器只建一次。
  const navRef = useRef(nav);
  navRef.current = nav;

  // 启动即校验：没配地址会立刻放行，不会卡在转圈
  useEffect(() => {
    gateRun();
  }, []);

  // 侧滑 / 返回键。
  //
  // 原生收到手势后把 `nav.backSeq` 加一（内存计数），这里每 150ms 读一次，
  // 变了就执行一次返回。为什么不用 DeviceEventEmitter：harmony.19 实测
  // `hardwareBackPress` 在 bridgeless 下没送到 JS，回调一次都没进。
  // 轮询走 TurboModule 同步调用，不经过 RN 的事件层。
  //
  // 依赖数组刻意留空：定时器整个进程只需一个，生命周期与组件重渲染无关。
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // -1 表示还没建立基线：第一次读到什么值都记成基线，不触发返回，
    // 否则冷启动时会把历史计数当成本次手势。
    let last = -1;
    let round = 0;

    const tick = () => {
      if (!alive) {
        return;
      }
      // 通道 A：OrionStore 的同步读（走 Preferences 那个 TurboModule）
      let v = -1;
      try {
        const n = parseInt(kvGet('nav.backSeq'), 10);
        if (!isNaN(n)) {
          v = n;
        }
      } catch (e) {
        v = -1;
      }
      // 通道 B：播放状态的 JSON（C++ 桥 -> PlayerHost.status），
      // 每 4 轮核对一次即可。两条通道取较大值，任一条断了都还能退。
      if (round % 4 === 0) {
        try {
          const st = playerStatus();
          if (st && typeof st.back === 'number' && st.back > v) {
            v = st.back;
          }
        } catch (e) {
          // 播放模块没就绪就跳过
        }
      }
      round++;
      if (v >= 0) {
        if (last < 0) {
          last = v;
        } else if (v !== last) {
          last = v;
          // 先问页面自己（首页的分类历史），没人接手才退路由栈。
          // 「在电影分类里侧滑直接回桌面」就是因为这一层缺失：
          // 路由栈认为已经在根页，原生于是把手势交还系统。
          const byPage = runPageBack();
          const handled = byPage || navRef.current.back();
          logger.i(
            'APP',
            `返回 seq=${v} -> ${byPage ? '页面内后退' : handled ? '已退一层' : '已在根页'}`,
          );
          try {
            // 无论成功与否都回报「JS 收到了」，原生据此只打日志、不退出
            kvSet('nav.backHandled', String(Date.now()));
          } catch (e) {
            // 写不进去不影响退栈本身
          }
        }
      }
      timer = setTimeout(tick, 150);
    };

    tick();
    return () => {
      alive = false;
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, []);

  if (gate.phase === 'checking' || gate.phase === 'failed') {
    return (
      <GateScreen
        gate={gate}
        onRetry={gateRun}
        onSkip={gateSkip}
        onSettings={() => {
          gateSkip();
          nav.reset({ name: 'settings' });
        }}
      />
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.fill}>
        <Body />
      </View>
      {isTab ? <TabBar /> : null}
    </View>
  );
}

export default function App() {
  // 原生日志模块可能在 JS 首帧之后才就绪，这里补一次绑定
  useEffect(() => {
    const m = getNativeLog();
    if (m && !hasNative()) {
      bindNative(m);
    }
  }, []);

  return (
    <NavProvider>
      <Shell />
    </NavProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg, paddingTop: 40 },
  fill: { flex: 1 },
  // 底部导航完全对齐安卓正式版：底色 #1C1C1E、上边框 #38383A、
  // 图标 24、文字 11/500、图标与文字间距 2。安全区仍由 ArkTS 侧补。
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 0.5,
    borderTopColor: '#38383A',
    backgroundColor: TAB_BG,
    paddingTop: 6,
    paddingBottom: 4,
    paddingHorizontal: 8,
  },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 2 },
  tabText: { marginTop: 2, fontSize: 11, fontWeight: '500' },
  glyphBox: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  // 房子：三角屋顶 + 主体 + 门洞（门洞用导航栏底色挖出来）
  roof: {
    position: 'absolute',
    top: 1.5,
    left: 2.5,
    width: 0,
    height: 0,
    borderLeftWidth: 9.5,
    borderRightWidth: 9.5,
    borderBottomWidth: 9,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
  houseBody: {
    position: 'absolute',
    top: 9.5,
    left: 4.5,
    width: 15,
    height: 11,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
  },
  houseDoor: {
    position: 'absolute',
    bottom: 0,
    left: 5,
    width: 5,
    height: 7,
    borderTopLeftRadius: 2.5,
    borderTopRightRadius: 2.5,
  },
  // 搜索：圆环 + 柄
  lens: {
    position: 'absolute',
    left: 4.5,
    top: 3,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    borderWidth: 2,
  },
  handle: {
    position: 'absolute',
    right: 2,
    bottom: 3.5,
    width: 8,
    height: 2.2,
    borderRadius: 1.1,
    transform: [{ rotate: '45deg' }],
  },
  // 心形：两瓣圆 + 一个 45° 方块，容器裁掉方块露在顶部的小尖
  heartBox: { width: 24, height: 20 },
  heartLobe: { position: 'absolute', top: 1, width: 12, height: 12, borderRadius: 6 },
  heartTip: {
    position: 'absolute',
    left: 1.4,
    top: 7,
    width: 0,
    height: 0,
    borderLeftWidth: 10.6,
    borderRightWidth: 10.6,
    borderTopWidth: 11.5,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
  // 设置：三条横线各带一个滑块
  track: { position: 'absolute', left: 3, width: 18, height: 2.2, borderRadius: 1.1 },
  knob: { position: 'absolute', width: 5.5, height: 5.5, borderRadius: 2.75 },
  subHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(35,48,61,0.6)',
  },
  backBtn: { width: 64, paddingVertical: 6 },
  backText: { fontSize: 14, color: theme.blue },
  subTitle: { flex: 1, textAlign: 'center', fontSize: 14.5, fontWeight: '700', color: theme.text },
});
