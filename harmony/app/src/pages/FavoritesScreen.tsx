import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { api, describeApiError, type Favorite } from '../server/api';
import { useNav } from '../nav';
import { Poster } from '../ui/cards';
import { theme } from '../ui/theme';
import { logger } from '../log/logger';

interface FavRow extends Favorite {
  key: string;
  source: string;
  id: string;
}

/**
 * 收藏页：数据全在服务端（`/api/favorites`），和安卓端共用同一份。
 *
 * key 是 `source+id`，拆开就能直接跳详情；标题用 search_title（搜不到原名时兜底）。
 */
export default function FavoritesScreen() {
  const nav = useNav();
  const [rows, setRows] = useState<FavRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  /** 批量管理：进入后点行=勾选，底部出「全选 / 取消收藏」 */
  const [editing, setEditing] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const raw = await api.getFavorites();
      const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Favorite>;
      const list: FavRow[] = Object.entries(obj).map(([key, f]) => {
        const plus = key.indexOf('+');
        return {
          ...(f as Favorite),
          key,
          source: plus > 0 ? key.slice(0, plus) : '',
          id: plus > 0 ? key.slice(plus + 1) : key,
        };
      });
      list.sort((a, b) => (b.save_time ?? 0) - (a.save_time ?? 0));
      setRows(list);
      logger.i('FAV', `收藏 ${list.length} 条`);
    } catch (e) {
      setErr(describeApiError(e));
      logger.e('FAV', '加载失败: ' + String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (row: FavRow) => {
    if (busy) {
      return;
    }
    setBusy(row.key);
    try {
      await api.deleteFavorite(row.key);
      setRows((prev) => prev.filter((r) => r.key !== row.key));
      logger.i('FAV', `取消收藏 ${row.key}`);
    } catch (e) {
      setErr('取消收藏失败：' + describeApiError(e));
    } finally {
      setBusy('');
    }
  };

  const toggleSel = (key: string) => {
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const allSelected = rows.length > 0 && sel.size === rows.length;

  const toggleAll = () => {
    setSel(allSelected ? new Set<string>() : new Set(rows.map((r) => r.key)));
  };

  /**
   * 批量取消收藏：服务端没有批量接口，只能一条一条删。
   * 串行而不是 Promise.all —— 自建服务端多半是单线程的，
   * 并发十几条 DELETE 反而更容易超时；串行还能在按钮上显示 i/N 进度。
   * 删失败的保留在列表里，不假装成功。
   */
  const removeSelected = async () => {
    if (bulk || sel.size === 0) {
      return;
    }
    const keys = rows.filter((r) => sel.has(r.key)).map((r) => r.key);
    setBulk(`0/${keys.length}`);
    const failed: string[] = [];
    for (let i = 0; i < keys.length; i += 1) {
      try {
        await api.deleteFavorite(keys[i]);
      } catch (e) {
        failed.push(keys[i]);
        logger.w('FAV', `批量取消失败 ${keys[i]}: ${String(e)}`);
      }
      setBulk(`${i + 1}/${keys.length}`);
    }
    setRows((prev) => prev.filter((r) => !sel.has(r.key) || failed.includes(r.key)));
    logger.i('FAV', `批量取消 ${keys.length - failed.length}/${keys.length}`);
    setBulk('');
    setEditing(false);
    setSel(new Set());
    if (failed.length > 0) {
      setErr(`${failed.length} 条没删掉，已留在列表里，可以再试一次`);
    }
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.primary} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.h1}>收藏</Text>
        <View style={styles.headRight}>
          <Text style={styles.count}>
            {editing ? `已选 ${sel.size}` : `${rows.length} 部`}
          </Text>
          {rows.length > 0 ? (
            <Pressable
              onPress={() => {
                setEditing((v) => !v);
                setSel(new Set());
                setErr('');
              }}
              style={styles.editBtn}
              hitSlop={6}>
              <Text style={styles.editText}>{editing ? '完成' : '管理'}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {err ? <Text style={styles.err}>{err}</Text> : null}

      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: editing ? 16 : 24 }}
        renderItem={({ item }) => {
          const picked = sel.has(item.key);
          return (
            <Pressable
              onPress={() => {
                if (editing) {
                  toggleSel(item.key);
                } else {
                  nav.push({ name: 'detail', q: item.search_title || item.title, source: item.source, id: item.id });
                }
              }}
              style={({ pressed }) => [
                styles.row,
                pressed && { backgroundColor: theme.card },
                editing && picked && styles.rowPicked,
              ]}>
              {editing ? (
                <View style={[styles.check, picked && styles.checkOn]}>
                  {picked ? <Text style={styles.checkMark}>✓</Text> : null}
                </View>
              ) : null}
              <Poster uri={item.cover} width={54} height={76} title={item.title} radius={6} />
              <View style={styles.info}>
                <Text style={styles.title} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={styles.meta} numberOfLines={1}>
                  {[item.source_name, item.year].filter(Boolean).join(' · ')}
                </Text>
                <Text style={styles.eps}>{item.total_episodes > 1 ? `${item.total_episodes} 集` : '单集'}</Text>
              </View>
              {editing ? null : (
                <Pressable onPress={() => remove(item)} style={styles.del} hitSlop={8}>
                  <Text style={styles.delText}>{busy === item.key ? '…' : '移除'}</Text>
                </Pressable>
              )}
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.tip}>还没有收藏。在详情页点「☆ 收藏」就会同步到这里。</Text>
            <Pressable onPress={load} style={styles.retry}>
              <Text style={styles.retryText}>刷新</Text>
            </Pressable>
          </View>
        }
      />

      {editing ? (
        <View style={styles.bulkBar}>
          <Pressable onPress={toggleAll} style={styles.bulkBtn} hitSlop={6}>
            <Text style={styles.bulkBtnText}>{allSelected ? '取消全选' : '全选'}</Text>
          </Pressable>
          <Text style={styles.bulkCount}>
            {bulk ? `正在删 ${bulk}` : sel.size > 0 ? `已选 ${sel.size} 部` : '点条目勾选'}
          </Text>
          <Pressable
            onPress={removeSelected}
            disabled={sel.size === 0 || !!bulk}
            style={[styles.bulkBtn, styles.bulkDanger, (sel.size === 0 || !!bulk) && styles.bulkOff]}>
            <Text style={styles.bulkDangerText}>
              {bulk ? '删除中…' : `取消收藏${sel.size > 0 ? ` (${sel.size})` : ''}`}
            </Text>
          </Pressable>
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
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  h1: { fontSize: 21, fontWeight: '700', color: theme.text },
  count: { fontSize: 12, color: theme.dim2, marginRight: 10 },
  headRight: { flexDirection: 'row', alignItems: 'center' },
  editBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  editText: { fontSize: 11.5, fontWeight: '600', color: theme.blue },
  check: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: theme.primary, borderColor: theme.primary },
  checkMark: { fontSize: 12, fontWeight: '800', color: '#04120A', lineHeight: 14 },
  rowPicked: { backgroundColor: 'rgba(74,222,128,0.10)' },
  bulkBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: theme.border,
    backgroundColor: theme.cardAlt,
  },
  bulkCount: { flex: 1, fontSize: 12, color: theme.dim },
  bulkBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
  },
  bulkBtnText: { fontSize: 12, color: theme.dim },
  bulkDanger: { backgroundColor: 'rgba(255,69,58,0.16)', borderColor: 'rgba(255,69,58,0.45)' },
  bulkDangerText: { fontSize: 12, fontWeight: '700', color: '#FF453A' },
  bulkOff: { opacity: 0.42 },
  err: { marginHorizontal: 12, marginBottom: 8, fontSize: 12, color: theme.warn },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(35,48,61,0.5)',
  },
  info: { flex: 1 },
  title: { fontSize: 14, fontWeight: '600', color: theme.text },
  meta: { marginTop: 3, fontSize: 11.5, color: theme.dim2 },
  eps: { marginTop: 3, fontSize: 11, color: theme.dim },
  del: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.border,
  },
  delText: { fontSize: 11.5, color: theme.dim },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  tip: { fontSize: 12.5, color: theme.dim2, textAlign: 'center', lineHeight: 19 },
  retry: {
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
  },
  retryText: { fontSize: 12.5, color: theme.dim },
});
