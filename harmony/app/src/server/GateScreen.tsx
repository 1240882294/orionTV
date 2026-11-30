import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { GateSnapshot } from './gate';
import { theme } from '../ui/theme';

/**
 * 启动闸门页：挡住内容区，给一句人话 + 三条出路。
 *
 * 这里刻意不显示原始堆栈、不显示错误码 —— 用户看到「连不上服务器」时
 * 需要的是「重试还是去改地址」，不是 JSON。诊断信息在设置页和日志页里。
 */
export default function GateScreen({
  gate,
  onRetry,
  onSkip,
  onSettings,
}: {
  gate: GateSnapshot;
  onRetry: () => void;
  onSkip: () => void;
  onSettings: () => void;
}) {
  if (gate.phase === 'checking') {
    return (
      <View style={s.center}>
        <Text style={s.big}>正在连接服务器…</Text>
        <Text style={s.sub}>校验地址、会话与登录状态</Text>
        {gate.report ? null : null}
      </View>
    );
  }

  const msg = gate.report?.message ?? '连接失败';
  const steps = gate.report?.steps ?? [];
  const failedStep = steps.find((x) => x.state === 'fail');

  return (
    <ScrollView style={s.body} contentContainerStyle={s.content}>
      <Text style={s.big}>暂时连不上</Text>
      <Text style={s.sub}>{msg}</Text>

      {failedStep ? (
        <View style={s.tagRow}>
          <Text style={s.tag}>卡在：{failedStep.label}</Text>
        </View>
      ) : null}

      <View style={s.card}>
        {steps.length === 0 ? (
          <Text style={s.hint}>没有拿到步骤明细，去设置页重新连一次能看到具体断在哪。</Text>
        ) : (
          steps.map((st, i) => (
            <View key={st.key} style={s.row}>
              <Text
                style={[
                  s.dot,
                  {
                    color:
                      st.state === 'ok'
                        ? theme.primary
                        : st.state === 'fail'
                          ? theme.error
                          : theme.dim2,
                  },
                ]}>
                {st.state === 'ok' ? '✓' : st.state === 'fail' ? '✕' : '·'}
              </Text>
              <View style={s.rowBody}>
                <Text style={s.rowLabel}>
                  {i + 1}. {st.label}
                  {st.ms > 0 ? `　${st.ms}ms` : ''}
                </Text>
                <Text style={[s.rowDetail, st.state === 'fail' && { color: theme.error }]}>
                  {st.detail}
                </Text>
              </View>
            </View>
          ))
        )}
      </View>

      <View style={s.actions}>
        <Pressable onPress={onRetry} style={[s.btn, s.btnMain]}>
          <Text style={s.btnTextMain}>重试</Text>
        </Pressable>
        <Pressable onPress={onSkip} style={[s.btn, s.btnGhost]}>
          <Text style={[s.btnTextMain, { color: theme.dim }]}>稍后再说</Text>
        </Pressable>
      </View>
      <Pressable onPress={onSettings} style={s.link}>
        <Text style={s.linkText}>去设置改服务器地址 / 账号 →</Text>
      </Pressable>

      <Text style={s.foot}>
        「稍后再说」可以直接进应用，片单和播放不依赖服务器；只是收藏、记录暂时不可用。
      </Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { flex: 1 },
  content: { paddingHorizontal: 18, paddingTop: 48, paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  big: { fontSize: 19, fontWeight: '700', color: theme.text, textAlign: 'center' },
  sub: { marginTop: 8, fontSize: 12.5, lineHeight: 19, color: theme.dim, textAlign: 'center' },
  tagRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 14 },
  tag: {
    fontSize: 11,
    color: theme.warn,
    borderWidth: 1,
    borderColor: theme.warn,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  card: {
    marginTop: 18,
    backgroundColor: theme.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 12,
  },
  row: { flexDirection: 'row', paddingVertical: 7 },
  dot: { width: 18, fontSize: 13, lineHeight: 18 },
  rowBody: { flex: 1 },
  rowLabel: { fontSize: 12.5, color: theme.text, fontWeight: '600' },
  rowDetail: { marginTop: 2, fontSize: 11, lineHeight: 16, color: theme.dim2 },
  hint: { fontSize: 11.5, lineHeight: 17, color: theme.dim2 },
  actions: { flexDirection: 'row', marginTop: 18 },
  btn: { flex: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnMain: { backgroundColor: theme.primary, marginRight: 10 },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: theme.border },
  btnTextMain: { fontSize: 14, fontWeight: '700', color: '#04120A' },
  link: { marginTop: 16, alignItems: 'center' },
  linkText: { fontSize: 12, color: theme.blue },
  foot: { marginTop: 22, fontSize: 11, lineHeight: 17, color: theme.dim2, textAlign: 'center' },
});
