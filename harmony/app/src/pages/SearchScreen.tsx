import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { api, describeApiError, type Favorite } from '../server/api';
import { loadRecords, normTitleExact, searchAll, type RowItem } from '../data/catalog';
import { useNav } from '../nav';
import { Poster } from '../ui/cards';
import { theme } from '../ui/theme';
import { logger } from '../log/logger';

/**
 * 合并后的一部影片。
 *
 * 一次搜索会从十几个站点各回一批，同一部片往往有七八条 —— 平铺出来就是一墙
 * 重复海报，还得自己比哪条集数全。这里按片名归一化合并成一部，只留最全的
 * 集数和年份；站点不出现在搜索页，进详情再让播放器去测速挑线路。
 */
interface Merged {
  key: string;
  title: string;
  poster: string;
  year: string;
  /** 组内最大集数，0 = 所有线路都没给集数 */
  eps: number;
  /** 这部片有几条线路（详情页会全部列出来） */
  lines: number;
  /** 代表线路：集数最全的那条，进详情时作为默认选中 */
  pick: RowItem;
  exact: boolean;
  first: number;
}

/**
 * 按片名合并。
 *
 * 两级键：片名归一化（抹空格标点、**保留「第 N 季」**）+ 年份。
 * 同名但年份不同算两部 —— 搜「熊出没」会同时出 2023/2025/2026 几部，
 * 合成一张卡就分不清点的是哪一部。片名不同（哪怕只差一个副标题）也分开，
 * 「小小世界」和「小小世界 第二季」本来就是两部。
 */
function mergeResults(rows: RowItem[], q: string): Merged[] {
  const byName = new Map<string, { items: RowItem[]; first: number }>();
  rows.forEach((it, idx) => {
    const name = normTitleExact(it.title) || it.title.trim();
    if (!name) {
      return;
    }
    const g = byName.get(name);
    if (g) {
      g.items.push(it);
    } else {
      byName.set(name, { items: [it], first: idx });
    }
  });

  const qk = normTitleExact(q);
  const out: Merged[] = [];
  byName.forEach((g, name) => {
    const years = Array.from(
      new Set(g.items.map((x) => (x.year ?? '').trim()).filter((y) => y.length > 0)),
    );
    // 只有真的出现两个以上年份才拆，否则「有的站点填了年份、有的没填」会被拆成两部
    const buckets: Array<{ year: string; items: RowItem[] }> = [];
    if (years.length > 1) {
      const m = new Map<string, RowItem[]>();
      g.items.forEach((x) => {
        const y = (x.year ?? '').trim();
        const arr = m.get(y);
        if (arr) {
          arr.push(x);
        } else {
          m.set(y, [x]);
        }
      });
      m.forEach((items, year) => buckets.push({ year, items }));
    } else {
      buckets.push({ year: years[0] ?? '', items: g.items });
    }

    buckets.forEach((b) => {
      const eps = b.items.reduce(
        (n, x) => Math.max(n, x.episodes?.length ?? x.totalEpisodes ?? 0),
        0,
      );
      // 代表线路取集数最多的那条：同一部片有的站点只爬到 2 集，默认选它会显得「只有两集」
      const pick = b.items.reduce(
        (best, x) => ((x.episodes?.length ?? 0) > (best.episodes?.length ?? 0) ? x : best),
        b.items[0],
      );
      out.push({
        key: name + '|' + b.year,
        title: b.items[0].title,
        poster: b.items.find((x) => !!x.poster)?.poster ?? '',
        year: b.year,
        eps,
        lines: b.items.length,
        pick,
        exact: name === qk,
        first: g.first,
      });
    });
  });

  // 完全匹配的片置顶，其余保持服务端返回顺序（那边已按相关度排过）
  return out.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || a.first - b.first);
}

/**
 * 搜索页：一次搜全部站点，结果按影片合并成海报墙。
 *
 * 服务端 `/api/search` 是聚合接口（并发问所有资源站再合并），同一部片会有
 * 多条线路。这里只呈现「一部片一张海报」，线路数留到详情页再展开。
 */
export default function SearchScreen() {
  const nav = useNav();
  const { width } = useWindowDimensions();
  const [kw, setKw] = useState('');
  const [rows, setRows] = useState<RowItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [searched, setSearched] = useState('');
  /** 联想词库：收藏 + 最近播放的标题，进页面拉一次 */
  const [pool, setPool] = useState<{ t: string; from: string }[]>([]);

  // 手机三列；平板/横屏按宽度加到四、五列，免得一张海报占半屏
  const cols = width >= 720 ? 5 : width >= 520 ? 4 : 3;
  const gap = 8;
  const padH = 12;
  const cardW = Math.floor((width - padH * 2 - gap * (cols - 1)) / cols);
  const cardH = Math.round(cardW * 1.45);

  useEffect(() => {
    api
      .getSearchHistory()
      .then((h) => setHistory(Array.isArray(h) ? h.slice(0, 10) : []))
      .catch(() => setHistory([]));

    // 收藏：接口在不带 key 时返回 Record<string, Favorite>，带 key 时返回单条，
    // 这里两种情况都兜住，避免把对象当数组遍历出一道空
    api
      .getFavorites()
      .then((raw) => {
        const arr: Favorite[] =
          raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw as Favorite).title
            ? Object.values(raw as Record<string, Favorite>)
            : raw
              ? [raw as Favorite]
              : [];
        const favs = arr
          .map((f) => String(f?.search_title || f?.title || ''))
          .filter(Boolean)
          .map((t) => ({ t, from: '收藏' }));
        setPool((old) => [...favs, ...old.filter((x) => x.from !== '收藏')]);
      })
      .catch(() => {});

    loadRecords()
      .then((list) => {
        const recs = list
          .map((r) => r.title)
          .filter(Boolean)
          .slice(0, 40)
          .map((t) => ({ t, from: '看过' }));
        setPool((old) => [...old.filter((x) => x.from !== '看过'), ...recs]);
      })
      .catch(() => {});
  }, []);

  /**
   * 联想：本地词库（历史 / 收藏 / 看过）里做包含匹配。
   *
   * 不做拼音首字母 —— 安卓端那张 20853 字的拼音表在鸿蒙上要额外背 300 KB 包体，
   * 而鸿蒙是系统输入法直接输中文，收益不如安卓电视遥控器那么明显。
   * 前缀命中排在包含命中前面，同一条只出现一次（历史优先）。
   */
  const suggestions = useMemo(() => {
    const q = kw.trim().toLowerCase();
    if (!q || loading || rows.length > 0) {
      return [];
    }
    const seen = new Set<string>();
    const out: { t: string; from: string; rank: number }[] = [];
    const push = (t: string, from: string) => {
      const k = t.toLowerCase();
      if (!t || seen.has(k)) {
        return;
      }
      if (!k.includes(q)) {
        return;
      }
      seen.add(k);
      out.push({ t, from, rank: k.startsWith(q) ? 0 : 1 });
    };
    history.forEach((t) => push(t, '历史'));
    pool.forEach((p) => push(p.t, p.from));
    return out.sort((a, b) => a.rank - b.rank || a.t.length - b.t.length).slice(0, 8);
  }, [kw, loading, rows.length, history, pool]);

  const doSearch = useCallback(
    async (word: string) => {
      const q = word.trim();
      if (!q || loading) {
        return;
      }
      setLoading(true);
      setErr('');
      setSearched(q);
      try {
        const list = await searchAll(q);
        setRows(list);
        if (list.length === 0) {
          setErr(`没搜到「${q}」`);
        }
        api.addSearchHistory(q).then((h) => setHistory(Array.isArray(h) ? h.slice(0, 10) : [])).catch(() => {});
      } catch (e) {
        const msg = describeApiError(e);
        setErr(msg);
        logger.e('SEARCH', `失败 ${q}: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [loading],
  );

  const merged = useMemo(() => mergeResults(rows, searched), [rows, searched]);
  const lineCount = rows.length;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.h1}>搜索</Text>
      </View>

      <View style={styles.searchBar}>
        <TextInput
          value={kw}
          onChangeText={setKw}
          onSubmitEditing={() => doSearch(kw)}
          style={styles.input}
          placeholder="剧名 / 电影名"
          placeholderTextColor={theme.dim2}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Pressable onPress={() => doSearch(kw)} style={styles.go}>
          <Text style={styles.goText}>搜索</Text>
        </Pressable>
      </View>

      {suggestions.length > 0 ? (
        <View style={styles.sugBox}>
          {suggestions.map((s) => (
            <Pressable
              key={s.from + '|' + s.t}
              onPress={() => {
                setKw(s.t);
                doSearch(s.t);
              }}
              style={({ pressed }) => [styles.sugRow, pressed && { backgroundColor: theme.card }]}>
              <Text style={styles.sugText} numberOfLines={1}>
                {s.t}
              </Text>
              <Text style={styles.sugFrom}>{s.from}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {history.length > 0 && rows.length === 0 && !loading ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hisRow}>
          {history.map((h) => (
            <Pressable
              key={h}
              onPress={() => {
                setKw(h);
                doSearch(h);
              }}
              style={styles.hisChip}>
              <Text style={styles.hisText} numberOfLines={1}>
                {h}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={styles.tip}>正在问所有站点…</Text>
        </View>
      ) : err && rows.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.err}>{err}</Text>
        </View>
      ) : (
        <FlatList
          key={'grid-' + cols}
          data={merged}
          numColumns={cols}
          keyExtractor={(it) => it.key}
          contentContainerStyle={{ paddingHorizontal: padH, paddingBottom: 26 }}
          columnWrapperStyle={cols > 1 ? { gap } : undefined}
          ListHeaderComponent={
            merged.length > 0 ? (
              <View style={styles.headWrap}>
                <Text style={styles.count} numberOfLines={1}>
                  {merged.length} 部 · 共 {lineCount} 条线路
                </Text>
              </View>
            ) : null
          }
          renderItem={({ item }) => (
            <Pressable
              // 片名让详情页重新搜一遍拿全部线路；source/id 只作默认选中，起播前仍会测速挑最快的
              onPress={() =>
                nav.push({ name: 'detail', q: item.title, source: item.pick.source, id: item.pick.id })
              }
              style={({ pressed }) => [{ width: cardW, marginBottom: 14 }, pressed && { opacity: 0.72 }]}>
              <View style={[styles.posterBox, { width: cardW, height: cardH }]}>
                <Poster uri={item.poster} width={cardW} height={cardH} title={item.title} radius={7} />
                {item.eps > 0 ? (
                  <View style={styles.epsTag}>
                    <Text style={styles.tagText}>共{item.eps}集</Text>
                  </View>
                ) : null}
                {item.year ? (
                  <View style={styles.yearTag}>
                    <Text style={styles.tagText}>{item.year}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.cardTitle} numberOfLines={2}>
                {item.title}
              </Text>
            </Pressable>
          )}
          ListEmptyComponent={
            <Text style={styles.tip}>输入片名开始搜索，结果来自你配置的服务端</Text>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  header: { paddingHorizontal: 12, paddingBottom: 6 },
  h1: { fontSize: 21, fontWeight: '700', color: theme.text },
  searchBar: { flexDirection: 'row', paddingHorizontal: 12, gap: 8, alignItems: 'center' },
  input: {
    flex: 1,
    backgroundColor: theme.cardAlt,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 14,
    color: theme.text,
  },
  go: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 9,
    backgroundColor: theme.primary,
  },
  goText: { fontSize: 13.5, fontWeight: '700', color: '#04120A' },
  hisRow: { paddingHorizontal: 12, gap: 8, paddingTop: 10, alignItems: 'center' },
  sugBox: {
    marginHorizontal: 12,
    marginTop: 8,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    overflow: 'hidden',
  },
  sugRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(35,48,61,0.5)',
  },
  sugText: { flex: 1, fontSize: 13.5, color: theme.text },
  sugFrom: { marginLeft: 10, fontSize: 10.5, color: theme.dim2 },
  hisChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    maxWidth: 160,
  },
  hisText: { fontSize: 12, color: theme.dim },
  headWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  count: { flex: 1, fontSize: 11.5, color: theme.dim2 },
  posterBox: {
    borderRadius: 7,
    overflow: 'hidden',
    backgroundColor: theme.cardAlt,
  },
  epsTag: {
    position: 'absolute',
    left: 5,
    bottom: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: 'rgba(0,0,0,0.66)',
  },
  yearTag: {
    position: 'absolute',
    right: 5,
    bottom: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: 'rgba(0,0,0,0.66)',
  },
  tagText: { fontSize: 10, fontWeight: '700', color: '#FFFFFF' },
  cardTitle: {
    marginTop: 6,
    fontSize: 12.5,
    lineHeight: 17,
    color: theme.text,
    height: 34,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  tip: { marginTop: 12, fontSize: 12.5, color: theme.dim2, textAlign: 'center' },
  err: { fontSize: 13, color: theme.warn, textAlign: 'center' },
});
