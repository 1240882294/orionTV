import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  clear,
  copyToClipboard,
  exportText,
  getEntries,
  logger,
  stamp,
  subscribe,
  type Entry,
  type Level,
} from './logger';
import { theme, levelColor } from '../ui/theme';

type Filter = 'ALL' | Level;

const FILTERS: Filter[] = ['ALL', 'D', 'I', 'W', 'E'];

export function LogPanel() {
  const [version, setVersion] = useState(0);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [keyword, setKeyword] = useState('');
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribe(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        setVersion((v) => v + 1);
      }, 150);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const flash = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2000);
  };

  const list = useMemo<Entry[]>(() => {
    const all = getEntries();
    const kw = keyword.trim().toLowerCase();
    const filtered = all.filter((e) => {
      if (filter !== 'ALL' && e.level !== filter) return false;
      if (kw) {
        const hay = (e.tag + ' ' + e.msg).toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    // inverted 列表：最新一条排在最前（显示在底部）
    return filtered.slice().reverse();
  }, [filter, keyword, version]);

  const onCopy = async () => {
    const text = exportText();
    const ok = copyToClipboard(text);
    if (ok) {
      logger.i('LOG', `复制日志 ${text.length} 字符，剪贴板写入成功`);
      flash(`已复制 ${text.length} 字到剪贴板`);
      return;
    }
    // 剪贴板走的是原生日志模块，模块没起来时改用系统分享，至少能把日志带出去
    try {
      await Share.share({ message: text, title: 'OrionTV 鸿蒙自检日志' });
      logger.i('LOG', `剪贴板不可用，已调起系统分享 ${text.length} 字符`);
      flash(`已调起系统分享（${text.length} 字）`);
    } catch (err) {
      logger.e('LOG', `复制与分享都失败: ${String(err)}`);
      flash('复制失败：原生日志模块不可用');
    }
  };

  const onClear = () => {
    clear();
    logger.i('LOG', '用户清空日志');
    flash('已清空');
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.toolbar}>
        <View style={styles.chips}>
          {FILTERS.map((f) => (
            <Pressable
              key={f}
              onPress={() => setFilter(f)}
              style={[styles.chip, filter === f && styles.chipOn]}
            >
              <Text style={[styles.chipText, filter === f && styles.chipTextOn]}>
                {f === 'ALL' ? '全部' : f}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.count}>{list.length} 条</Text>
      </View>

      <View style={styles.searchRow}>
        <TextInput
          value={keyword}
          onChangeText={setKeyword}
          placeholder="过滤关键字，如 NET / crash"
          placeholderTextColor={theme.dim2}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      <View style={styles.actions}>
        <Pressable onPress={onCopy} style={[styles.btn, styles.btnPrimary]}>
          <Text style={styles.btnText}>复制全部</Text>
        </Pressable>
        <Pressable onPress={onClear} style={styles.btn}>
          <Text style={[styles.btnText, { color: theme.dim }]}>清空</Text>
        </Pressable>
      </View>

      {toast ? (
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      <FlatList
        style={styles.list}
        contentContainerStyle={styles.listContent}
        data={list}
        inverted
        keyExtractor={(item) => String(item.id)}
        initialNumToRender={60}
        maxToRenderPerBatch={40}
        windowSize={11}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyText}>暂无日志</Text>
          </View>
        }
        renderItem={({ item }) => (
          <Text style={styles.line} selectable>
            <Text style={{ color: theme.dim2 }}>{stamp(item.t)} </Text>
            <Text style={{ color: levelColor[item.level] ?? theme.text }}>{item.level} </Text>
            <Text style={{ color: theme.primary }}>{item.tag} </Text>
            <Text style={{ color: theme.text }}>{item.msg}</Text>
          </Text>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 10,
  },
  chips: { flexDirection: 'row', gap: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  chipOn: { backgroundColor: theme.primary, borderColor: theme.primary },
  chipText: { fontSize: 12, color: theme.dim },
  chipTextOn: { color: '#04120A', fontWeight: '700' },
  count: { fontSize: 12, color: theme.dim2 },
  searchRow: { paddingHorizontal: 14, paddingTop: 8 },
  search: {
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: theme.text,
  },
  actions: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingTop: 8 },
  btn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  btnPrimary: { backgroundColor: theme.primary, borderColor: theme.primary },
  btnText: { fontSize: 13, fontWeight: '600', color: '#04120A' },
  toast: {
    marginHorizontal: 14,
    marginTop: 8,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 6,
    backgroundColor: 'rgba(0,187,94,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(0,187,94,0.35)',
  },
  toastText: { fontSize: 12, color: theme.primary },
  list: { flex: 1, marginTop: 8 },
  listContent: { paddingHorizontal: 14, paddingBottom: 24 },
  line: { fontSize: 11.5, lineHeight: 17, color: theme.text, marginBottom: 2 },
  empty: { paddingVertical: 40, alignItems: 'center' },
  emptyText: { fontSize: 13, color: theme.dim2 },
});
