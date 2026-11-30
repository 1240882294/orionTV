import React, { useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LogPanel } from '../log/LogPanel';
import { bindNative, hasNative, logger, nativeInfo } from '../log/logger';
import { getNativeLog, probeAttempts, probeChannel, probeError } from '../native/OrionLog';
import { bridgeEnvLine, snapshotBridgeEnv, type BridgeEnv } from '../native/bridgeEnv';
import {
  getPlayer,
  play as playMedia,
  playerError,
  status as playerStatus,
  stop as stopMedia,
  type PlayerStatus,
} from '../native/OrionPlayer';
import { theme } from '../ui/theme';
import { APP_BUILD, APP_VERSION } from '../constants/version';

// 版本号只留一处定义（constants/version.ts），别再写死 —— 之前这页一直显示 .16

const DEFAULT_URL =
  'https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_16x9/bipbop_16x9_variant.m3u8';

interface ProbeResult {
  ok: boolean;
  status: number;
  ms: number;
  bytes: number;
  ctype: string;
  isM3u8: boolean;
  head: string;
  error?: string;
}

function hermesVersion(): string {
  const g = global as unknown as { HermesInternal?: { getRuntimeProperties?: () => Record<string, unknown> } };
  if (!g.HermesInternal) return '非 Hermes（JSC 或其他）';
  try {
    const props = g.HermesInternal.getRuntimeProperties?.() ?? {};
    const v = props['hermesVersion'];
    return typeof v === 'string' ? `Hermes ${v}` : 'Hermes';
  } catch (err) {
    return 'Hermes';
  }
}

function deviceLabel(): string {
  const c = Platform.constants as unknown as Record<string, unknown>;
  const brand = c && c['Brand'] ? String(c['Brand']) : '';
  const model = c && c['Model'] ? String(c['Model']) : '';
  const label = `${brand} ${model}`.trim();
  return label || '未知设备';
}

function rnVersion(): string {
  const c = Platform.constants as unknown as { reactNativeVersion?: { major: number; minor: number; patch: number } };
  const v = c?.reactNativeVersion;
  if (!v) return '未知';
  return `${v.major}.${v.minor}.${v.patch}`;
}

function Row({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, color ? { color } : null]} selectable>
        {value || '—'}
      </Text>
    </View>
  );
}

/**
 * 诊断页：原来的自检内容整体降级到这里。
 *
 * 保留三个能力 —— 桥接状态、网络探测、播放直测。前两个是排障的第一现场，
 * 播放直测能在不进任何业务页的情况下验证 AVPlayer + 请求头注入。
 */
export default function DiagScreen() {
  const [url, setUrl] = useState(DEFAULT_URL);
  const [probing, setProbing] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [infoTick, setInfoTick] = useState(0);
  const [env, setEnv] = useState<BridgeEnv>(() => snapshotBridgeEnv());
  const [playUrl, setPlayUrl] = useState(DEFAULT_URL);
  const [referer, setReferer] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [pStatus, setPStatus] = useState<PlayerStatus | null>(() => playerStatus());

  const info = useMemo(() => nativeInfo(), [infoTick]);
  const native = hasNative();

  React.useEffect(() => {
    const m = getNativeLog();
    if (m && !hasNative()) {
      bindNative(m);
    }
    const e = snapshotBridgeEnv();
    setEnv(e);
    logger.i('DIAG', bridgeEnvLine(e));
    setInfoTick((v) => v + 1);
  }, []);

  React.useEffect(() => {
    const t = setInterval(() => setPStatus(playerStatus()), 800);
    return () => clearInterval(t);
  }, []);

  const expect = () => {
    const ks = Object.keys({ a: 1 } as Record<string, unknown>);
    return ks.length > 0 ? 'ok' : 'fail';
  };

  const probe = async () => {
    if (probing) return;
    const target = url.trim();
    if (!target) return;
    setProbing(true);
    setResult(null);
    const t0 = Date.now();
    logger.i('NET', `GET ${target}`);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(target, { method: 'GET', signal: controller.signal });
      const text = await res.text();
      clearTimeout(timer);
      const ms = Date.now() - t0;
      const head = text.split('\n').slice(0, 4).join('\n').slice(0, 400);
      const isM3u8 = text.trimStart().startsWith('#EXTM3U');
      setResult({ ok: res.ok, status: res.status, ms, bytes: text.length, ctype: res.headers.get('content-type') ?? '-', isM3u8, head });
      logger.i('NET', `${res.status} ${ms}ms ${text.length}B m3u8=${isM3u8}`);
    } catch (e) {
      const ms = Date.now() - t0;
      const msg = e instanceof Error ? e.message : String(e);
      setResult({ ok: false, status: 0, ms, bytes: 0, ctype: '-', isM3u8: false, head: '', error: msg });
      logger.e('NET', `${ms}ms 失败: ${msg}`);
    } finally {
      setProbing(false);
      setInfoTick((v) => v + 1);
    }
  };

  const onPlay = () => {
    const target = playUrl.trim();
    if (!target) return;
    const headers: Record<string, string> = {};
    const r = referer.trim();
    const ua = userAgent.trim();
    if (r) headers['Referer'] = r;
    if (ua) headers['User-Agent'] = ua;
    if (!playMedia(target, Object.keys(headers).length > 0 ? headers : undefined)) {
      logger.e('PLAY', `播放模块不可用: ${playerError()}`);
    }
    setPStatus(playerStatus());
  };

  const onStop = () => {
    stopMedia();
    setPStatus(playerStatus());
  };

  return (
    <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
      <Text style={styles.sectionTitle}>运行环境</Text>
      <View style={styles.card}>
        <Row label="App 版本" value={`${APP_VERSION} (${APP_BUILD})`} />
        <Row label="RN 版本" value={rnVersion()} />
        <Row label="JS 引擎" value={hermesVersion()} />
        <Row label="平台" value={`${Platform.OS} ${Platform.Version}`} />
        <Row label="设备" value={deviceLabel()} />
        <Row
          label="日志模块"
          value={native ? `OrionLog 已注册（通道 ${probeChannel()}，第 ${probeAttempts()} 次探测）` : `未注册，降级内存日志（${probeError()}）`}
          color={native ? theme.primary : theme.warn}
        />
        <Row label="bridgeless" value={`${env.bridgeless}  interop=${env.turboInterop}  unified=${env.unifiedProxy}`} />
        <Row label="对照模块" value={`PlatformConstants=${env.platformTm}  OrionLog=${env.orionTm}`} />
        <Row label="原生直取" value={`nativeModuleProxy.OrionLog=${env.orionNm}`} />
        <Row label="日志文件" value={info.path || '（不可用）'} />
        <Row label="文件大小" value={info.size ? `${(info.size / 1024).toFixed(1)} KB` : '0 KB'} />
      </View>

      <Text style={styles.sectionTitle}>网络探测</Text>
      <View style={styles.card}>
        <TextInput
          value={url}
          onChangeText={setUrl}
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          placeholder="m3u8 / json 地址"
          placeholderTextColor={theme.dim2}
        />
        <Pressable onPress={probe} style={[styles.btn, probing && { opacity: 0.6 }]}>
          <Text style={styles.btnText}>{probing ? '探测中…' : '开始探测'}</Text>
        </Pressable>
        {result ? (
          <View style={styles.result}>
            <Row
              label="结果"
              value={result.error ? `失败：${result.error}` : `${result.status} ${result.ok ? 'OK' : '非 2xx'}`}
              color={result.error ? theme.error : result.ok ? theme.primary : theme.warn}
            />
            <Row label="耗时" value={`${result.ms} ms`} />
            <Row label="大小" value={`${result.bytes} 字节`} />
            <Row label="类型" value={result.ctype} />
            <Row label="判定" value={result.error ? '请求未完成' : result.isM3u8 ? '是 HLS 播放列表' : '不是 m3u8'} />
            {result.head ? (
              <View style={styles.pre}>
                <Text style={styles.preText}>{result.head}</Text>
              </View>
            ) : null}
          </View>
        ) : (
          <Text style={styles.hint}>确认设备能联网、源站可达、返回是不是 m3u8。结果同时写进日志。</Text>
        )}
      </View>

      <Text style={styles.sectionTitle}>播放直测</Text>
      <View style={styles.card}>
        <TextInput
          value={playUrl}
          onChangeText={setPlayUrl}
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          placeholder="m3u8 地址"
          placeholderTextColor={theme.dim2}
        />
        <Text style={styles.fieldLabel}>Referer（源站校验时必填）</Text>
        <TextInput
          value={referer}
          onChangeText={setReferer}
          style={styles.inputMini}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://example.com/"
          placeholderTextColor={theme.dim2}
        />
        <Text style={styles.fieldLabel}>User-Agent（可空）</Text>
        <TextInput
          value={userAgent}
          onChangeText={setUserAgent}
          style={styles.inputMini}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Mozilla/5.0 (Linux; Android 13)…"
          placeholderTextColor={theme.dim2}
        />
        <View style={styles.btnRow}>
          <Pressable onPress={onPlay} style={[styles.btn, styles.btnHalf]}>
            <Text style={styles.btnText}>播放</Text>
          </Pressable>
          <Pressable onPress={onStop} style={[styles.btn, styles.btnHalf, styles.btnGhost]}>
            <Text style={[styles.btnText, { color: theme.dim }]}>停止</Text>
          </Pressable>
        </View>
        {pStatus ? (
          <View style={styles.result}>
            <Row label="播放模块" value={getPlayer() ? 'OrionPlayer 已连接' : `未连接（${playerError()}）`} color={getPlayer() ? theme.primary : theme.warn} />
            <Row label="状态" value={pStatus.state} />
            <Row label="画面" value={pStatus.width > 0 ? `${pStatus.width}×${pStatus.height}` : pStatus.attached ? 'surface 已挂载，等待首帧' : '—'} />
            <Row label="时长" value={pStatus.duration > 0 ? `${(pStatus.duration / 1000).toFixed(1)} s` : pStatus.state === 'playing' ? '直播或未知' : '—'} />
            <Row label="耗时" value={pStatus.ms ? `${pStatus.ms} ms` : '—'} />
            <Row label="备注" value={pStatus.note || '—'} />
            <Row label="错误" value={pStatus.err} color={pStatus.err && pStatus.err !== '-' ? theme.error : theme.dim} />
          </View>
        ) : (
          <Text style={styles.hint}>播放模块未就绪：{playerError()}</Text>
        )}
      </View>

      <Text style={styles.sectionTitle}>运行日志</Text>
      <View style={{ height: 380 }}>
        <LogPanel />
      </View>

      <Text style={styles.footnote}>
        诊断数据只在本机。桥接、探测、播放三段任一出问题，都可以在这一页直接看到读数。
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1 },
  bodyContent: { paddingHorizontal: 14, paddingBottom: 40 },
  sectionTitle: {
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
  row: { flexDirection: 'row', paddingVertical: 6, alignItems: 'flex-start' },
  rowLabel: { width: 84, fontSize: 12.5, color: theme.dim2 },
  rowValue: { flex: 1, fontSize: 12.5, color: theme.text, lineHeight: 18 },
  fieldLabel: { fontSize: 11, color: theme.dim2, marginTop: 9, marginBottom: 4 },
  inputMini: {
    backgroundColor: theme.cardAlt,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    color: theme.text,
  },
  input: {
    backgroundColor: theme.cardAlt,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12.5,
    color: theme.text,
    minHeight: 62,
    textAlignVertical: 'top',
  },
  btn: {
    marginTop: 10,
    backgroundColor: theme.primary,
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
  },
  btnText: { fontSize: 14, fontWeight: '700', color: '#04120A' },
  btnRow: { flexDirection: 'row', marginTop: 8 },
  btnHalf: { flex: 1, marginRight: 8 },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: theme.border },
  result: { marginTop: 10, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 6 },
  pre: {
    marginTop: 8,
    backgroundColor: theme.bg,
    borderRadius: 6,
    padding: 9,
    borderWidth: 1,
    borderColor: theme.border,
  },
  preText: { fontSize: 11, lineHeight: 16, color: theme.dim },
  hint: { marginTop: 10, fontSize: 11.5, lineHeight: 17, color: theme.dim2 },
  footnote: { marginTop: 18, fontSize: 11, lineHeight: 17, color: theme.dim2 },
});
