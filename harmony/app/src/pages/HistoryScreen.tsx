import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { api, describeApiError } from '../server/api';
import { loadRecords, type RowItem } from '../data/catalog';
import { kvKeys, kvRemove } from '../server/store';
import { useNav } from '../nav';
import { Poster } from '../ui/cards';
import { theme } from '../ui/theme';
import { logger } from '../log/logger';

/**
 * 观看记录页（独立列表）。
 *
 * 之前只能在首页「最近播放」里长按单条删，看不到总共看了多少、也没法一次清干净。
 * 安卓手机端有一页完整的观看记录，这里对齐：
 *   · 按最近观看时间倒序
 *   · 每条显示「第几集 + 看到多少 / 本集总长」
 *   · 单条删除（服务端 + 本机 orion.pos.* 一起清）
 *   · 一键清空（服务端 deletePlayRecord 不带 key = 清全部）
 *
 * 时间一律以毫秒在本地流转，服务端存秒这件事只在 api.ts 里换算。
 */

function fmtClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => (n < 10 ? '0' + n : String(n));
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

function fmtDay(ts: number): string {
  if (!ts) {
    return '';
  }
  const t = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(t);
  const two = (n: number) => (n < 10 ? '0' + n : String(n));
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 清掉本机播放层写的进度，否则详情页还会把残留进度当成「继续观看」 */
function clearLocalPos(key?: string): void {
  try {
    if (key) {
      kvRemove('orion.pos.' + key);
      return;
    }
    for (const k of kvKeys()) {
      if (k.indexOf('orion.pos.') === 0) {
        kvRemove(k);
      }
    }
  } catch (e) {
    logger.w('REC', `清本机进度失败: ${String(e)}`);
  }
}

export default function HistoryScreen() {
  const nav = useNav();
  const [rows, setRows] = useState<RowItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  /** 待确认：某一条，或 'all' 表示清空 */
  const [pending, setPending] = useState<RowItem | 'all' | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setErr('');
    try {
      const list = await loadRecords();
      setRows(list);
      logger.i('REC', `观看记录 ${list.length} 条`);
    } catch (e) {
      setErr(describeApiError(e));
      logger.e('REC', '观看记录加载失败: ' + String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const doDelete = async () => {
    if (!pending || busy) {
      return;
    }
    const target = pending;
    setBusy(target === 'all' ? 'all' : target.key);
    setErr('');
    try {
      await api.deletePlayRecord(target === 'all' ? undefined : target.key);
      clearLocalPos(target === 'all' ? undefined : target.key);
      if (target === 'all') {
        setRows([]);
        logger.i('REC', '清空全部观看记录');
      } else {
        setRows((prev) => prev.filter((r) => r.key !== target.key));
        logger.i('REC', `删除观看记录 ${target.key}`);
      }
      setPending(null);
    } catch (e) {
      setErr('删除失败：' + describeApiError(e));
      logger.w('REC', `删除记录失败: ${String(e)}`);
    } finally {
      setBusy('');
    }
  };

  const open = (it: RowItem) => {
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
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={styles.tip}>正在读取观看记录…</Text>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.count}>
          {rows.length > 0 ? `共 ${rows.length} 部` : '暂无记录'}
        </Text>
        {rows.length > 0 ? (
          <Pressable onPress={() => setPending('all')} style={styles.clearBtn} hitSlop={6}>
            <Text style={styles.clearText}>清空</Text>
          </Pressable>
        ) : (
          <Pressable onPress={() => load()} style={styles.clearBtn} hitSlop={6}>
            <Text style={styles.clearText}>刷新</Text>
          </Pressable>
        )}
      </View>

      {err ? <Text style={styles.err}>{err}</Text> : null}

      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={{ paddingBottom: 28 }}
        renderItem={({ item }) => {
          const ep = item.episodeIndex ?? 1;
          const pos = item.playTime ?? 0;
          const tot = item.totalTime ?? 0;
          const pct = item.progress ?? (tot > 0 ? Math.min(1, pos / tot) : 0);
          return (
            <Pressable
              onPress={() => open(item)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.card }]}>
              <Poster uri={item.poster} width={54} height={76} title={item.title} radius={6} />
              <View style={styles.info}>
                <Text style={styles.title} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={styles.eps} numberOfLines={1}>
                  看到第 {ep} 集
                  {pos > 0 ? ` · ${fmtClock(pos)}` : ''}
                  {tot > 0 ? ` / ${fmtClock(tot)}` : ''}
                </Text>
                <View style={styles.bar}>
                  <View style={[styles.barOn, { width: `${Math.round(pct * 100)}%` }]} />
                </View>
                <Text style={styles.meta} numberOfLines={1}>
                  {[item.sourceName, fmtDay(item.lastPlayed ?? 0)].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Pressable
                onPress={() => setPending(item)}
                style={styles.del}
                hitSlop={8}>
                <Text style={styles.delText}>{busy === item.key ? '…' : '删除'}</Text>
              </Pressable>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.tip}>
              还没有观看记录。随便点开一集，这里就会记住看到第几分钟 —— 和安卓、TV 端是同一份数据。
            </Text>
            <Pressable onPress={() => load()} style={styles.retry}>
              <Text style={styles.retryText}>刷新</Text>
            </Pressable>
          </View>
        }
      />

      {pending ? (
        <View style={styles.mask}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPending(null)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle} numberOfLines={1}>
              {pending === 'all' ? '清空全部观看记录？' : pending.title}
            </Text>
            <Text style={styles.sheetDesc}>
              {pending === 'all'
                ? `将删除服务端 ${rows.length} 条记录，安卓端和电视端也会一起消失；本机进度同步清除。`
                : '删除后这台设备和其它设备都不再显示这条记录；已下载的剧集不受影响。'}
            </Text>
            {err ? <Text style={styles.sheetErr}>{err}</Text> : null}
            <Pressable
              onPress={doDelete}
              disabled={!!busy}
              style={[styles.sheetDel, busy && { opacity: 0.6 }]}>
              <Text style={styles.sheetDelText}>
                {busy ? '处理中…' : pending === 'all' ? '清空全部' : '删除这条记录'}
              </Text>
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
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  count: { fontSize: 12.5, color: theme.dim2 },
  clearBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,69,58,0.4)',
    backgroundColor: 'rgba(255,69,58,0.12)',
  },
  clearText: { fontSize: 12, fontWeight: '600', color: '#FF6B60' },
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
  eps: { marginTop: 3, fontSize: 11.5, color: theme.primary },
  bar: {
    marginTop: 5,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.1)',
    overflow: 'hidden',
  },
  barOn: { height: 3, borderRadius: 2, backgroundColor: theme.primary },
  meta: { marginTop: 5, fontSize: 11, color: theme.dim2 },
  del: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.border,
  },
  delText: { fontSize: 11.5, color: theme.dim },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  tip: { marginTop: 12, fontSize: 12.5, color: theme.dim2, textAlign: 'center', lineHeight: 19 },
  retry: {
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
  },
  retryText: { fontSize: 12.5, color: theme.dim },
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
