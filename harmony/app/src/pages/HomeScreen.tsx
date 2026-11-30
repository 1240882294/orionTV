import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  CATEGORIES,
  PAGE_SIZE,
  epBadge,
  loadCategory,
  normTitleExact,
  probeEpisodeCount,
  type Category,
  type RowItem,
} from '../data/catalog';
import { useNav } from '../nav';
import { api, describeApiError } from '../server/api';
import { VideoCard } from '../ui/cards';
import { theme } from '../ui/theme';
import { logger } from '../log/logger';
import { setPageBackHandler } from '../nav/backBus';
import { kvSet } from '../server/store';

const PAD = 12;
const GAP = 10;
const COLS = 3;
const W = Dimensions.get('window').width;
const CARD_W = Math.floor((W - PAD * 2 - GAP * (COLS - 1)) / COLS);

/** 放大镜：圆环 + 45° 斜柄，纯 View 画，不吃字体字形 */
function SearchGlyph() {
  return (
    <View style={styles.glyph}>
      <View style={styles.lens} />
      <View style={styles.handle} />
    </View>
  );
}

/** 收藏星：中文字体里都有 ★，直接排版 */
function StarGlyph() {
  return <Text style={styles.starGlyph}>★</Text>;
}

/**
 * 首页：分类 → 标签 → 海报网格。
 *
 * 数据源是服务端 `/api/douban`（type + tag + pageStart 分页），
 * 「最近播放」走 `/api/playrecords`，不缓存 —— 播放完回到首页必须立刻看到进度。
 */
/**
 * 某个分类默认该用哪个标签。
 *
 * 「综艺」「豆瓣 Top250」只有一个固定 tag、没有 tags 数组，早先这里写成
 * `c.tags ? c.tags[0] : undefined`，等于把它们的 tag 抹成了 undefined，
 * loadCategory 第一行 `if (!tag) return []` 直接返回空 ——
 * 表现就是「该分类下暂无内容」。固定 tag 必须自己顶上。
 */
export function defaultTagOf(c: Category): string | undefined {
  if (c.tags && c.tags.length > 0) {
    return c.tags[0];
  }
  return c.tag;
}

/** 毫秒 → mm:ss / h:mm:ss（最近播放卡片上的「看到 12:34」） */
function fmtClock(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = m < 10 ? '0' + m : String(m);
  const ss = s < 10 ? '0' + s : String(s);
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 首页的跨挂载状态：分类、标签、以及走过哪些分类 */
const HOME: { cat: Category; tag?: string; hist: { cat: Category; tag?: string }[] } = {
  cat: CATEGORIES[0],
  tag: defaultTagOf(CATEGORIES[0]),
  hist: [],
};

export default function HomeScreen() {
  const nav = useNav();
  const [cat, setCat] = useState<Category>(HOME.cat);
  const [tag, setTag] = useState<string | undefined>(HOME.tag);
  const [items, setItems] = useState<RowItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [err, setErr] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  /** 长按「最近播放」卡片：待确认删除的记录 */
  const [pending, setPending] = useState<RowItem | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState('');
  /** 长按之后系统还会补一次 onPress，用它吃掉，免得删完又跳详情 */
  const longFired = useRef(false);
  /** 补出来的集数：key = 归一化片名，value = 总集数 */
  const [eps, setEps] = useState<Record<string, number>>({});
  /** eps 的同步镜像：补全 effect 只依赖 items，闭包里读 state 会是旧值 */
  const epsRef = useRef<Record<string, number>>({});

  // ---- 分类历史：让「同级」也能返回 ----
  // 路由栈只认页面，首页里面的分类切换在它看来是同一个页面，
  // 于是「在电影里侧滑」被判成根页 → 直接退到桌面。这里自己记一份，
  // 返回时先退分类，退到第一个分类才把控制权交回路由层。
  //
  // 存在模块级（不是组件 state）的原因：进详情页时 HomeScreen 会卸载，
  // 用组件内的 ref 会把「看到电影第 3 页」这件事丢掉 —— 返回后回到
  // 最近播放，用户还得重新点一遍。
  const histRef = useRef<{ cat: Category; tag?: string }[]>(HOME.hist);
  const curRef = useRef<{ cat: Category; tag?: string }>({ cat: HOME.cat, tag: HOME.tag });
  const pageBackOn = useRef(false);

  /** 把「能否退分类」同步给原生：原生据此决定拦住侧滑还是交还系统 */
  function syncPageBack(): void {
    const can = histRef.current.length > 0;
    if (can === pageBackOn.current) {
      return;
    }
    pageBackOn.current = can;
    try {
      kvSet('nav.pageBack', can ? '1' : '0');
    } catch (e) {
      // 写不进去最多是「分类里侧滑直接退出」，不影响其它
    }
  }

  const select = useCallback((c: Category, t: string | undefined, remember: boolean) => {
    if (remember) {
      const cur = curRef.current;
      if (cur.cat.title !== c.title || cur.tag !== t) {
        histRef.current.push(cur);
        if (histRef.current.length > 40) {
          histRef.current.shift();
        }
      }
    }
    curRef.current = { cat: c, tag: t };
    HOME.cat = c;
    HOME.tag = t;
    HOME.hist = histRef.current;
    setCat(c);
    setTag(t);
    syncPageBack();
  }, []);

  const fetchPage = useCallback(
    async (target: Category, targetTag: string | undefined, pageStart: number, append: boolean) => {
      if (busy.current) {
        return;
      }
      busy.current = true;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setErr('');
      }
      try {
        const rows = await loadCategory(target, targetTag, pageStart);
        setItems((prev) => (append ? [...prev, ...rows] : rows));
        setHasMore(rows.length >= PAGE_SIZE);
        logger.i('HOME', `${target.title}${targetTag ? '/' + targetTag : ''} 第 ${pageStart} 页 → ${rows.length} 条`);
      } catch (e) {
        const msg = describeApiError(e);
        logger.e('HOME', `加载失败: ${msg}`);
        if (!append) {
          setErr(msg);
          setItems([]);
        }
      } finally {
        busy.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  // 切分类 / 换标签：重置分页重拉
  useEffect(() => {
    setItems([]);
    setHasMore(true);
    fetchPage(cat, tag, 0, false);
  }, [cat, tag, fetchPage]);

  // 最近播放是个「活的」列表：播放层盖在 RN 上面，关掉后本页不会重新挂载，
  // 光靠挂载时拉一次会一直显示旧数据。这里每 10 秒静默补一次。
  useEffect(() => {
    if (cat.type !== 'record') {
      return;
    }
    const t = setInterval(() => {
      if (!busy.current) {
        fetchPage(cat, tag, 0, false);
      }
    }, 10000);
    return () => clearInterval(t);
  }, [cat, tag, fetchPage]);

  /**
   * 集数补全。
   *
   * 首页走豆瓣接口，服务端只回标题/海报/评分，**没有集数**（安卓端首页同样没有，
   * 原因在服务端不在客户端）。要满足「海报左上角显示总集数」，只能拿片名去
   * `/api/search` 反查一次，拿第一条标题完全相同的结果的剧集数。
   *
   * 代价与节流：
   *   - 一次全站搜索很贵，所以并发 3、命中缓存直接跳过、每轮最多补一页（20 条）；
   *   - 缓存 7 天（内存 + kv），失败退避 10 分钟，见 catalog.probeEpisodeCount；
   *   - 组件卸载 / 切分类立刻停手，避免后台把请求打空。
   *
   * 为什么按「一页」而不是「首屏」补：只补 9 条的话，一屏里一半卡片有角标、
   * 一半空着，看起来像坏了。整页补齐才整齐，代价是第一次进分类要等十几秒。
   */
  useEffect(() => {
    let alive = true;
    const done = epsRef.current;
    const todo: string[] = [];
    for (const it of items) {
      if (todo.length >= PAGE_SIZE) {
        break;
      }
      if (epBadge(it)) {
        continue;
      }
      const k = normTitleExact(it.title);
      if (k && done[k] === undefined) {
        todo.push(it.title);
      }
    }
    if (todo.length === 0) {
      return;
    }
    (async () => {
      for (let i = 0; i < todo.length && alive; i += 3) {
        const batch = todo.slice(i, i + 3);
        const got = await Promise.all(
          batch.map((t) => probeEpisodeCount(t).catch(() => 0)),
        );
        if (!alive) {
          return;
        }
        const patch: Record<string, number> = {};
        batch.forEach((t, j) => {
          if (got[j] > 0) {
            patch[normTitleExact(t)] = got[j];
          }
        });
        if (Object.keys(patch).length > 0) {
          // 立刻记进 ref：本页 effect 只跟 items 走，靠它防止下一轮把补过的再排一遍
          epsRef.current = { ...epsRef.current, ...patch };
          setEps((prev) => ({ ...prev, ...patch }));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [items]);

  // 侧滑 / 返回键：在分类里先退分类，退到第一个分类再交回路由层
  useEffect(() => {
    setPageBackHandler(() => {
      const prev = histRef.current.pop();
      if (!prev) {
        return false;
      }
      curRef.current = { cat: prev.cat, tag: prev.tag };
      HOME.cat = prev.cat;
      HOME.tag = prev.tag;
      HOME.hist = histRef.current;
      setCat(prev.cat);
      setTag(prev.tag);
      syncPageBack();
      logger.i('HOME', `返回上一分类 → ${prev.cat.title}${prev.tag ? '/' + prev.tag : ''}`);
      return true;
    });
    return () => {
      setPageBackHandler(null);
      try {
        kvSet('nav.pageBack', '0');
      } catch (e) {
        // 卸载时写不进去也不影响：下次挂载会重新算
      }
      pageBackOn.current = false;
    };
  }, []);

  // 从详情页回来时 HOME.hist 还有内容，原生那边被清成 0 了，这里补回来
  useEffect(() => {
    if (HOME.hist.length > 0 && !pageBackOn.current) {
      pageBackOn.current = true;
      try {
        kvSet('nav.pageBack', '1');
      } catch (e) {
        pageBackOn.current = false;
      }
    }
  }, []);

  // 下拉刷新：安卓端首页支持，鸿蒙这边之前只能切走再切回来。
  // 拉的是当前分类第一页，不动分页位置（刷新后回到顶部更符合预期）。
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchPage(curRef.current.cat, curRef.current.tag, 0, false);
    setRefreshing(false);
  }, [fetchPage]);

  const pickCat = (c: Category) => {
    const t = defaultTagOf(c);
    const same = c.title === cat.title && t === tag;
    select(c, t, !same);
    // 点的还是当前分类时 setState 不会触发重渲染，这里手动重拉 ——
    // 播放完回到首页，最近播放要能立刻看到刚看的那部
    if (same) {
      fetchPage(c, t, 0, false);
    }
  };

  const openItem = (it: RowItem) => {
    if (it.progress !== undefined && it.episodeIndex !== undefined) {
      // 最近播放：带上服务端记录一起进详情。
      // 只带标题的话，站点重新爬过之后 id 会变，详情页按 key 查不到记录，
      // 表现就是「知道第几集、不知道看到哪」——所以把时间也一起带过去。
      nav.push({
        name: 'detail',
        q: it.title,
        source: it.source,
        id: it.id,
        recKey: it.key,
        recIndex: it.episodeIndex,
        recPos: it.playTime,
        recTotal: it.totalTime,
      });
      return;
    }
    nav.push({ name: 'detail', q: it.title, source: it.source });
  };

  /**
   * 删除一条观看记录（安卓手机端长按卡片是同一个功能）。
   *
   * 服务端删掉之后，本地播放层的 `orion.pos.*` 也得清 —— 否则详情页还会
   * 把本机残留的进度当成「继续观看」，删了个寂寞。
   */
  const removeRecord = async () => {
    if (!pending || delBusy) {
      return;
    }
    setDelBusy(true);
    setDelErr('');
    try {
      await api.deletePlayRecord(pending.key);
      try {
        kvSet('orion.pos.' + pending.key, '');
      } catch (e) {
        // 本地清不掉也不影响服务端
      }
      logger.i('REC', `删除观看记录 ${pending.key}`);
      setPending(null);
      fetchPage(curRef.current.cat, curRef.current.tag, 0, false);
    } catch (e) {
      logger.w('REC', `删除记录失败 ${pending.key}: ${String(e)}`);
      setDelErr(`删除失败：${describeApiError(e)}`);
    } finally {
      setDelBusy(false);
    }
  };

  /** 卡片左上角角标：条目自带集数优先，其次是反查补出来的 */
  const epOf = (it: RowItem): string => {
    const own = epBadge(it);
    if (own) {
      return own;
    }
    const n = eps[normTitleExact(it.title)] ?? 0;
    if (n > 1) {
      return `全${n}集`;
    }
    if (n === 1) {
      return '单集';
    }
    return '';
  };

  const renderItem = ({ item }: { item: RowItem }) => (
    <View style={styles.cell}>
      <VideoCard
        title={item.title}
        poster={item.poster}
        width={CARD_W}
        badge={item.rate ? item.rate : undefined}
        corner={epOf(item) || undefined}
        progress={item.progress}
        sub={
          item.progress !== undefined
            ? `看到第 ${item.episodeIndex ?? 1} 集${
                item.playTime ? ' · ' + fmtClock(item.playTime) : ''
              }`
            : item.sourceName ?? item.year
        }
        onPress={() => {
          if (longFired.current) {
            longFired.current = false;
            return;
          }
          openItem(item);
        }}
        onLongPress={
          item.progress !== undefined
            ? () => {
                longFired.current = true;
                // 有些平台长按后不补 onPress，700ms 后自动解锁，免得吞掉下一次点击
                setTimeout(() => {
                  longFired.current = false;
                }, 700);
                setPending(item);
              }
            : undefined
        }
      />
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.h1}>首页</Text>
        <View style={styles.headerBtns}>
          <Pressable
            onPress={() => nav.reset({ name: 'search' })}
            style={styles.iconBtn}
            hitSlop={6}>
            <SearchGlyph />
            <Text style={styles.iconText}>搜索</Text>
          </Pressable>
          <Pressable
            onPress={() => nav.reset({ name: 'favorites' })}
            style={styles.iconBtn}
            hitSlop={6}>
            <StarGlyph />
            <Text style={styles.iconText}>收藏</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}
        style={styles.chipScroll}>
        {CATEGORIES.map((c) => {
          const on = c.title === cat.title;
          return (
            <Pressable
              key={c.title}
              onPress={() => pickCat(c)}
              style={[styles.chip, on && styles.chipOn]}>
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{c.title}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {cat.tags ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={styles.subChipScroll}>
          {cat.tags.map((t) => {
            const on = t === tag;
            return (
              <Pressable
                key={t}
                onPress={() => select(cat, t, true)}
                style={[styles.subChip, on && styles.subChipOn]}>
                <Text style={[styles.subChipText, on && styles.subChipTextOn]}>{t}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {cat.type === 'record' ? (
        <View style={styles.recBar}>
          <Text style={styles.recBarText}>
            {items.length > 0 ? `共 ${items.length} 部在追 · 长按卡片可删单条` : '还没有观看记录'}
          </Text>
          <Pressable
            onPress={() => nav.push({ name: 'history' })}
            style={styles.recBarBtn}
            hitSlop={6}>
            <Text style={styles.recBarLink}>全部记录 ›</Text>
          </Pressable>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={styles.tip}>加载中…</Text>
        </View>
      ) : err ? (
        <View style={styles.center}>
          <Text style={styles.errText}>{err}</Text>
          <Pressable onPress={() => fetchPage(cat, tag, 0, false)} style={styles.retry}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(it) => it.key}
          renderItem={renderItem}
          numColumns={COLS}
          columnWrapperStyle={{ paddingHorizontal: PAD, justifyContent: 'flex-start', gap: GAP }}
          contentContainerStyle={{ paddingBottom: 24 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={theme.primary}
              colors={[theme.primary]}
            />
          }
          onEndReachedThreshold={0.4}
          onEndReached={() => {
            if (hasMore && !loadingMore && items.length > 0) {
              fetchPage(cat, tag, items.length, true);
            }
          }}
          ListEmptyComponent={<Text style={styles.tip}>该分类下暂无内容</Text>}
          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator style={{ marginVertical: 16 }} color={theme.primary} />
            ) : items.length > 0 && hasMore ? (
              <Pressable
                onPress={() => fetchPage(cat, tag, items.length, true)}
                style={styles.more}>
                <Text style={styles.moreText}>加载更多</Text>
              </Pressable>
            ) : items.length > 0 ? (
              <Text style={styles.tip}>没有更多了</Text>
            ) : null
          }
        />
      )}

      {/* 长按最近播放卡片弹出的删除确认（不用 Modal：鸿蒙上自己画更稳） */}
      {pending ? (
        <View style={styles.mask}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPending(null)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle} numberOfLines={1}>
              {pending.title}
            </Text>
            <Text style={styles.sheetDesc}>
              删除后，这台设备和其它设备都不再显示这条观看记录；已下载的剧集不受影响。
            </Text>
            {delErr ? <Text style={styles.sheetErr}>{delErr}</Text> : null}
            <Pressable
              onPress={removeRecord}
              disabled={delBusy}
              style={[styles.sheetDel, delBusy && { opacity: 0.6 }]}>
              <Text style={styles.sheetDelText}>{delBusy ? '删除中…' : '删除观看记录'}</Text>
            </Pressable>
            <Pressable onPress={() => setPending(null)} style={styles.sheetCancel}>
              <Text style={styles.sheetCancelText}>取消</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: PAD,
    paddingBottom: 6,
  },
  h1: { fontSize: 21, fontWeight: '700', color: theme.text },
  headerBtns: { flexDirection: 'row', gap: 8 },
  iconBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  iconText: { fontSize: 12.5, color: theme.dim },
  glyph: { width: 13, height: 13, marginRight: 5 },
  lens: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderWidth: 1.5,
    borderColor: theme.dim,
  },
  handle: {
    position: 'absolute',
    right: 0,
    bottom: 1,
    width: 5.5,
    height: 1.6,
    borderRadius: 1,
    backgroundColor: theme.dim,
    transform: [{ rotate: '45deg' }],
  },
  starGlyph: { fontSize: 12.5, color: theme.dim, marginRight: 5 },
  chipScroll: { flexGrow: 0, maxHeight: 42 },
  subChipScroll: { flexGrow: 0, maxHeight: 38 },
  chipRow: { paddingHorizontal: PAD, gap: 8, alignItems: 'center' },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  chipOn: { backgroundColor: theme.text, borderColor: theme.text },
  chipText: { fontSize: 13.5, fontWeight: '600', color: theme.dim },
  chipTextOn: { color: theme.bg },
  subChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 },
  subChipOn: { backgroundColor: 'rgba(0,187,94,0.14)' },
  subChipText: { fontSize: 12.5, color: theme.dim2 },
  subChipTextOn: { color: theme.primary, fontWeight: '700' },
  recBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: PAD,
    paddingBottom: 8,
  },
  recBarText: { fontSize: 11.5, color: theme.dim2 },
  recBarBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  recBarLink: { fontSize: 11.5, fontWeight: '600', color: theme.blue },
  cell: { marginBottom: 14 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  tip: { marginTop: 10, fontSize: 12.5, color: theme.dim2, textAlign: 'center' },
  errText: { fontSize: 13, color: theme.warn, textAlign: 'center', lineHeight: 20 },
  retry: {
    marginTop: 14,
    paddingHorizontal: 18,
    paddingVertical: 9,
    backgroundColor: theme.primary,
    borderRadius: 8,
  },
  retryText: { fontSize: 13.5, fontWeight: '700', color: '#04120A' },
  more: { alignSelf: 'center', paddingVertical: 12, paddingHorizontal: 20 },
  moreText: { fontSize: 12.5, color: theme.blue },
  mask: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#1C1C1E',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 22,
    borderTopWidth: 0.5,
    borderColor: '#38383A',
  },
  sheetTitle: { fontSize: 15, fontWeight: '700', color: theme.text },
  sheetDesc: { marginTop: 8, fontSize: 12, lineHeight: 18, color: theme.dim2 },
  sheetErr: { marginTop: 8, fontSize: 12, color: theme.warn },
  sheetDel: {
    marginTop: 14,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(255,69,58,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,69,58,0.45)',
    alignItems: 'center',
  },
  sheetDelText: { fontSize: 14, fontWeight: '700', color: '#FF453A' },
  sheetCancel: { marginTop: 8, paddingVertical: 12, alignItems: 'center' },
  sheetCancelText: { fontSize: 14, color: theme.dim },
});
