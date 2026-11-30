import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { play, playerError, status, type PlayerStatus } from '../native/OrionPlayer';
import { logger } from '../log/logger';
import { resolveEntries, type Entry } from './parse';
import { theme } from '../ui/theme';
import { kvGet, kvSet } from '../server/store';

const KEY_PLAYLIST = 'oriontv.playlist';

/**
 * 片单页。
 *
 * M1 的定位：把已经验证过的播放内核变成一个「能天天用」的入口 ——
 * 粘一批地址（或订阅），点一条就播，播放层是 ArkTS 侧的全屏 XComponent。
 *
 * 片单原文落到 OrionStore（Preferences），重进应用自动恢复并解析一次；
 * 条目本身不存，因为订阅地址每次都要重新展开。
 */
export default function PlaylistScreen() {
  const [text, setText] = useState(() => kvGet(KEY_PLAYLIST));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [ps, setPs] = useState<PlayerStatus | null>(null);
  const [current, setCurrent] = useState('');

  useEffect(() => {
    const t = setInterval(() => setPs(status()), 800);
    return () => clearInterval(t);
  }, []);

  const count = entries.length;
  const summary = useMemo(() => {
    if (!ps) return '播放模块未就绪';
    if (ps.state === 'playing') return `正在播放${current ? ' · ' + current : ''}`;
    if (ps.state === 'stopped') return current ? `已停止 · 上次 ${current}` : '空闲';
    return `${ps.state}${ps.ms ? ' · ' + ps.ms + 'ms' : ''}`;
  }, [ps, current]);

  const onLoad = async () => {
    const raw = text.trim();
    if (!raw) return;
    setBusy(true);
    setNote('');
    logger.i('LIST', `解析片单，输入 ${raw.split(/\r?\n/).length} 行`);
    try {
      const list = await resolveEntries(raw);
      setEntries(list);
      kvSet(KEY_PLAYLIST, raw);
      setNote(list.length > 0 ? `载入 ${list.length} 条` : '没解析出条目，检查格式');
      logger.i('LIST', `解析完成 ${list.length} 条`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setNote('解析失败: ' + msg);
      logger.e('LIST', '解析失败: ' + msg);
    } finally {
      setBusy(false);
    }
  };

  const onPick = (e: Entry, i: number) => {
    logger.i('LIST', `播放第 ${i + 1} 条: ${e.name} ${e.url}`);
    const ok = play(e.url);
    if (ok) {
      setCurrent(e.name);
      setNote('');
    } else {
      setNote('播放模块不可用: ' + playerError());
    }
  };

  // 恢复上次的片单：原文存在本地，挂载时解析一次。
  // 放在 onLoad 之后定义，避免闭包引用到尚未初始化的 const。
  useEffect(() => {
    if (text.trim().length > 0) {
      logger.i('LIST', '恢复上次片单');
      onLoad();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <ScrollView style={s.body} contentContainerStyle={s.content}>
      <Text style={s.section}>片单</Text>
      <View style={s.card}>
        <Text style={s.hint}>
          一行一条，支持三种写法：纯地址、`名称,地址`、m3u 订阅地址（会自动展开）。
        </Text>
        <TextInput
          value={text}
          onChangeText={setText}
          style={s.input}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={'CCTV1,https://host/live/cctv1.m3u8\nhttps://host/vod/movie.m3u8'}
          placeholderTextColor={theme.dim2}
        />
        <View style={s.row}>
          <Pressable onPress={onLoad} style={[s.btn, s.btnMain, busy && s.btnOff]} disabled={busy}>
            <Text style={s.btnText}>{busy ? '解析中…' : '解析并载入'}</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setText('');
              setEntries([]);
              setNote('');
              kvSet(KEY_PLAYLIST, '');
            }}
            style={[s.btn, s.btnGhost]}>
            <Text style={[s.btnText, { color: theme.dim }]}>清空</Text>
          </Pressable>
        </View>
        {note.length > 0 ? <Text style={s.note}>{note}</Text> : null}
      </View>

      <Text style={s.section}>
        条目 {count > 0 ? `· ${count}` : ''}
      </Text>
      <View style={s.card}>
        {count === 0 ? (
          <Text style={s.hint}>还没有条目。把地址贴上去点「解析并载入」。</Text>
        ) : (
          entries.map((e, i) => (
            <Pressable key={`${i}-${e.url}`} onPress={() => onPick(e, i)} style={s.item}>
              <Text style={s.idx}>{String(i + 1).padStart(2, '0')}</Text>
              <View style={s.itemBody}>
                <Text style={s.name} numberOfLines={1}>
                  {e.name}
                </Text>
                <Text style={s.url} numberOfLines={1}>
                  {e.url}
                </Text>
              </View>
              <Text style={s.play}>▶</Text>
            </Pressable>
          ))
        )}
      </View>

      <Text style={s.section}>播放器</Text>
      <View style={s.card}>
        <View style={s.statRow}>
          <Text style={s.statLabel}>状态</Text>
          <Text style={s.statValue}>{summary}</Text>
        </View>
        {ps && ps.err && ps.err !== '-' ? (
          <View style={s.statRow}>
            <Text style={s.statLabel}>错误</Text>
            <Text style={[s.statValue, { color: theme.error }]}>{ps.err}</Text>
          </View>
        ) : null}
        {ps && ps.last && ps.last !== '-' ? (
          <View style={s.statRow}>
            <Text style={s.statLabel}>上次</Text>
            <Text style={s.statValue}>{ps.last}</Text>
          </View>
        ) : null}
        <Text style={s.hint}>
          点条目后画面切到原生全屏层，左上「← 返回」回到这里；暂停/继续、出错重试都在那一层上。
        </Text>
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 40 },
  section: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.dim2,
    marginTop: 14,
    marginBottom: 8,
    letterSpacing: 0.6,
  },
  card: {
    backgroundColor: theme.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 12,
  },
  hint: { fontSize: 11.5, lineHeight: 17, color: theme.dim2 },
  input: {
    marginTop: 10,
    backgroundColor: theme.cardAlt,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
    color: theme.text,
    minHeight: 96,
    textAlignVertical: 'top',
  },
  row: { flexDirection: 'row', marginTop: 10 },
  btn: { flex: 1, borderRadius: 8, paddingVertical: 11, alignItems: 'center' },
  btnMain: { backgroundColor: theme.primary, marginRight: 8 },
  btnOff: { opacity: 0.5 },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: theme.border, flex: 0.5 },
  btnText: { fontSize: 13.5, fontWeight: '700', color: '#04120A' },
  note: { marginTop: 8, fontSize: 11.5, color: theme.warn },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  idx: { width: 26, fontSize: 11, color: theme.dim2 },
  itemBody: { flex: 1 },
  name: { fontSize: 13, color: theme.text, fontWeight: '600' },
  url: { marginTop: 2, fontSize: 10.5, color: theme.dim2 },
  play: { fontSize: 13, color: theme.primary, marginLeft: 8 },
  statRow: { flexDirection: 'row', paddingVertical: 5 },
  statLabel: { width: 56, fontSize: 12, color: theme.dim2 },
  statValue: { flex: 1, fontSize: 12, color: theme.text, lineHeight: 17 },
});
