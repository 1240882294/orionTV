import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { boot, loadSaved, newSteps, signOut, type BootReport, type Step } from './session';
import { gateMarkReady, gateReset } from './gate';
import { selfCheck, type CheckItem } from './selfcheck';
import { K, kvGet, kvInfo, kvJson, kvKeys, kvReady, kvRemove, kvSetJson } from './store';
import { logger } from '../log/logger';
import { theme } from '../ui/theme';
import { useNav } from '../nav';
import { APP_VERSION_TEXT } from '../constants/version';
import { api, describeApiError } from './api';

/**
 * 设置页：填服务端地址、登录、看四步结果。
 *
 * 复用安卓那台服务端，所以这里不做「选服务器」的花活，只要一个地址 ——
 * 收藏、播放记录、搜索历史都由此处的会话带到服务端，和安卓端互通。
 *
 * 四步（本机配置 → 连接服务端 → 登录 → 校验会话）逐条显示耗时和结论：
 * 国内盒子网络差，「连不上」和「账号不对」必须一眼分得清，否则用户会在
 * 错误的方向反复重试。
 */
/** 一套「服务器 + 账号」，换人用或换服务端时一键切 */
interface Profile {
  name: string;
  baseUrl: string;
  username: string;
  password: string;
}

export default function ServerScreen() {
  const nav = useNav();
  const saved = loadSaved();
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl);
  const [username, setUsername] = useState(saved.username);
  const [password, setPassword] = useState(saved.password);
  const [steps, setSteps] = useState<Step[]>(newSteps());
  const [report, setReport] = useState<BootReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [kw, setKw] = useState('庆余年');
  const [checks, setChecks] = useState<CheckItem[]>([]);
  const [checking, setChecking] = useState(false);
  /** 数据管理：服务端记录数 / 搜索历史条数，-1 表示还没读到 */
  const [counts, setCounts] = useState({ rec: -1, hist: -1 });
  const [localPos, setLocalPos] = useState(0);
  const [asking, setAsking] = useState<'' | 'records' | 'history'>('');
  const [clearing, setClearing] = useState(false);
  const [note, setNote] = useState('');
  const [profiles, setProfiles] = useState<Profile[]>(() => {
    try {
      const v = kvJson<Profile[]>(K.profiles, []);
      return Array.isArray(v) ? v.filter((x) => x && typeof x.baseUrl === 'string' && typeof x.name === 'string') : [];
    } catch (e) {
      return [];
    }
  });
  /** 「切换账号」把光标送到用户名框：设置页很长，不聚焦用户找不到从哪改 */
  const userRef = useRef<TextInput>(null);
  const scrollRef = useRef<ScrollView>(null);
  const [formY, setFormY] = useState(0);
  /** 连接诊断默认收起：四步耗时、接口自检、存储详情都是排障用的，不该占主界面 */
  const [advOpen, setAdvOpen] = useState(false);

  const saveProfile = () => {
    const url = baseUrl.trim();
    if (!url) {
      setNote('先把服务器地址填上再存方案');
      return;
    }
    const host = url.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    const name = (username.trim() || '匿名') + ' @ ' + host;
    // 同名覆盖，最多留 8 套 —— 再多也不是「切换」而是「管理」了
    const next = [{ name, baseUrl: url, username, password }, ...profiles.filter((x) => x.name !== name)].slice(0, 8);
    setProfiles(next);
    kvSetJson(K.profiles, next);
    setNote('已保存方案：' + name);
    logger.i('SET', '保存账号方案 ' + name);
  };

  const applyProfile = async (p: Profile) => {
    if (busy) {
      return;
    }
    // 换人 / 换服务端之前先记下上一位：本机播放进度是按「源:条目」存的，
    // 不带账号，不主动清掉的话新用户会看到上一个人的「看到 12:34」。
    const prev = kvGet(K.username);
    const prevUrl = kvGet(K.baseUrl);
    setBaseUrl(p.baseUrl);
    setUsername(p.username);
    setPassword(p.password);
    setBusy(true);
    setReport(null);
    setSteps(newSteps());
    setNote('');
    logger.i('SET', `切换方案 ${p.name} → ${p.baseUrl}`);
    try {
      const r = await boot({ baseUrl: p.baseUrl, username: p.username, password: p.password }, (st) => setSteps(st));
      setReport(r);
      setSteps(r.steps);
      gateMarkReady(r);
      if (r.ok && (prev !== p.username.trim() || prevUrl !== p.baseUrl)) {
        clearLocalPos();
      }
      setNote(r.ok ? `已切换到 ${p.name}，收藏和记录跟着换人了` : `切换失败：${r.message}`);
    } catch (e) {
      setNote('切换异常：' + String(e));
      logger.e('SET', '切换异常: ' + String(e));
    } finally {
      setBusy(false);
    }
  };

  const dropProfile = (name: string) => {
    const next = profiles.filter((x) => x.name !== name);
    setProfiles(next);
    kvSetJson(K.profiles, next);
    setNote('已删除方案：' + name);
  };

  const onConnect = async () => {
    setBusy(true);
    setReport(null);
    setSteps(newSteps());
    const prev = kvGet(K.username);
    const prevUrl = kvGet(K.baseUrl);
    logger.i('SET', `连接 ${baseUrl.trim()}`);
    try {
      const r = await boot({ baseUrl, username, password }, (s) => setSteps(s));
      setReport(r);
      setSteps(r.steps);
      // 手动登录成功要回写到闸门，否则启动闸门还停在 failed
      gateMarkReady(r);
      // 账号或服务器换了：本机进度是上一个账号的，必须清（见 applyProfile 注释）
      if (r.ok && (prev !== username.trim() || prevUrl !== baseUrl.trim())) {
        clearLocalPos();
        setNote('已登录新账号，本机进度已清空');
      }
      logger.i('SET', `结果 ok=${r.ok} msg=${r.message}`);
    } catch (e) {
      logger.e('SET', '连接异常: ' + String(e));
    } finally {
      setBusy(false);
    }
  };

  const onSignOut = async () => {
    setBusy(true);
    try {
      await signOut(baseUrl);
      setReport(null);
      setSteps(newSteps());
      setChecks([]);
      setPassword('');
      gateReset();
      setNote('已退出登录。收藏与观看记录仍留在服务端，重新登录就会同步回来');
      logger.i('SET', '已退出登录');
    } finally {
      setBusy(false);
    }
  };

  /** 未登录时的「登录」：把光标送到账号输入框 */
  const focusLogin = () => {
    // 先滚到表单再聚焦：设置页有三屏长，光标跳到屏外等于没跳
    try {
      scrollRef.current?.scrollTo({ y: Math.max(0, formY - 10), animated: true });
    } catch (e) {
      // 滚动失败不影响聚焦
    }
    try {
      userRef.current?.focus();
    } catch (e) {
      // 聚焦失败不影响手动点输入框
    }
  };

  const onCheck = async () => {
    setChecking(true);
    setChecks([]);
    logger.i('CHK', `接口自检开始 keyword=${kw}`);
    try {
      const list = await selfCheck(kw, (items) => setChecks(items));
      setChecks(list);
      logger.i('CHK', `接口自检结束，${list.filter((x) => x.state === 'ok').length}/${list.length} 通过`);
    } finally {
      setChecking(false);
    }
  };

  // 数据管理：进来先数一遍（服务端记录 + 搜索历史 + 本机进度），
  // 清空前也让用户看见「要删多少」；失败就显示 —，不阻断设置页其它操作。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const rec = await api.getPlayRecords();
        if (alive) {
          setCounts((c) => ({ ...c, rec: Object.keys(rec ?? {}).length }));
        }
      } catch (e) {
        // 没连服务器时这里是正常现象，计数保持 —
      }
      try {
        const h = await api.getSearchHistory();
        if (alive) {
          setCounts((c) => ({ ...c, hist: Array.isArray(h) ? h.length : 0 }));
        }
      } catch (e) {
        // 同上
      }
    })();
    try {
      setLocalPos(kvKeys().filter((k) => k.indexOf('orion.pos.') === 0).length);
    } catch (e) {
      setLocalPos(0);
    }
    return () => {
      alive = false;
    };
  }, []);

  const clearLocalPos = () => {
    try {
      kvKeys()
        .filter((k) => k.indexOf('orion.pos.') === 0)
        .forEach((k) => kvRemove(k));
    } catch (e) {
      // 清不掉不影响服务端
    }
    setLocalPos(0);
  };

  const doClear = async () => {
    if (!asking || clearing) {
      return;
    }
    setClearing(true);
    setNote('');
    try {
      if (asking === 'records') {
        await api.deletePlayRecord();
        clearLocalPos();
        setCounts((c) => ({ ...c, rec: 0 }));
        setNote('已清空播放记录（服务端 + 本机进度）');
        logger.i('SET', '清空全部播放记录');
      } else {
        await api.deleteSearchHistory();
        setCounts((c) => ({ ...c, hist: 0 }));
        setNote('已清空搜索历史');
        logger.i('SET', '清空搜索历史');
      }
      setAsking('');
    } catch (e) {
      setNote('清空失败：' + describeApiError(e));
      logger.w('SET', '清空失败: ' + String(e));
    } finally {
      setClearing(false);
    }
  };

  const dot = (st: Step) => {
    if (st.state === 'ok') return { text: '✓', color: theme.primary };
    if (st.state === 'fail') return { text: '✕', color: theme.error };
    if (st.state === 'skip') return { text: '·', color: theme.dim };
    if (st.state === 'running') return { text: '…', color: theme.blue };
    return { text: '○', color: theme.dim2 };
  };

  const loggedIn = kvGet(K.loggedIn) === '1';
  /** 这一轮到底跑没跑过：没跑过就别摆四行「○ -」，那看起来像出错 */
  const stepsRan = steps.some((x) => x.state !== 'pending');
  /** 当前用户展示用：本地存储模式没有用户名，显示成「本地存储模式」 */
  const accountName = kvGet(K.accountName) || kvGet(K.username);
  const storageRaw = kvGet(K.storageType);
  const storageText =
    storageRaw === 'localstorage' ? '本地存储（免账号）' : storageRaw === 'redis' ? '多用户' : storageRaw || '未知存储';
  const lastCheck = Number(kvGet(K.lastCheck) || 0);
  const fmtTime = (t: number): string => {
    const d = new Date(t);
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const curUrl = baseUrl.trim();
  const curUser = username.trim();

  return (
    <ScrollView ref={scrollRef} style={s.body} contentContainerStyle={s.content}>
      <View style={s.head}>
        <Text style={s.h1}>设置</Text>
        <Text style={s.sub}>{loggedIn ? `已连接 ${kvGet(K.siteName) || '服务器'}` : '未连接服务器'}</Text>
      </View>

      {/* 用户：对齐安卓的「当前账号 + 退出登录」，放在最上面，进来先看见是谁在用 */}
      <Text style={s.section}>用户</Text>
      <View style={s.card}>
        <View style={s.userRow}>
          <View style={[s.userDot, { backgroundColor: loggedIn ? theme.primary : theme.dim2 }]} />
          <View style={{ flex: 1 }}>
            <Text style={s.userName} numberOfLines={1}>
              {loggedIn ? accountName || '本地存储模式' : '未登录'}
            </Text>
            <Text style={s.userSub} numberOfLines={2}>
              {loggedIn
                ? `${kvGet(K.siteName) || '服务器'} · ${storageText}`
                : accountName
                  ? `上次登录：${accountName}。重新登录即恢复收藏与观看记录`
                  : '登录后收藏、观看记录、搜索历史才会在设备和账号之间同步'}
            </Text>
          </View>
        </View>
        <View style={s.userMeta}>
          <Text style={s.userMetaText} numberOfLines={1}>
            {curUrl || '还没填服务器地址'}
          </Text>
          {loggedIn && lastCheck > 0 ? <Text style={s.userMetaText}>{fmtTime(lastCheck)} 已校验</Text> : null}
        </View>
        <View style={s.row}>
          <Pressable
            onPress={focusLogin}
            style={[s.btn, s.btnMain, busy && s.btnOff]}
            disabled={busy}>
            <Text style={s.btnText}>{loggedIn ? '换账号登录' : '登录'}</Text>
          </Pressable>
          {loggedIn ? (
            <Pressable onPress={onSignOut} style={[s.btn, s.btnGhost, busy && s.btnOff]} disabled={busy}>
              <Text style={[s.btnText, { color: theme.dim }]}>退出登录</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <Text style={s.section}>服务端</Text>
      <View style={s.card} onLayout={(e) => setFormY(e.nativeEvent.layout.y)}>
        <Text style={s.hint}>
          填安卓端同一个服务端地址。会话由服务端下发，收藏和播放记录两端共享。
        </Text>
        <Text style={s.label}>服务器地址</Text>
        <TextInput
          value={baseUrl}
          onChangeText={setBaseUrl}
          style={s.input}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          placeholder="http://192.168.1.10:3000"
          placeholderTextColor={theme.dim2}
        />
        <Text style={s.label}>用户名（本地存储模式可空）</Text>
        <TextInput
          ref={userRef}
          value={username}
          onChangeText={setUsername}
          style={s.input}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="admin"
          placeholderTextColor={theme.dim2}
        />
        <Text style={s.label}>密码（本地存储模式可空）</Text>
        <View style={s.passRow}>
          <TextInput
            value={password}
            onChangeText={setPassword}
            style={[s.input, s.passInput]}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!showPass}
            placeholder="••••••"
            placeholderTextColor={theme.dim2}
          />
          <Pressable onPress={() => setShowPass((v) => !v)} style={s.eye}>
            <Text style={s.eyeText}>{showPass ? '隐藏' : '显示'}</Text>
          </Pressable>
        </View>

        <View style={s.row}>
          <Pressable onPress={onConnect} style={[s.btn, s.btnMain, busy && s.btnOff]} disabled={busy}>
            <Text style={s.btnText}>{busy ? '连接中…' : '连接并登录'}</Text>
          </Pressable>
        </View>

        {report ? (
          <Text style={[s.note, { color: report.ok ? theme.primary : theme.warn }]}>
            {report.ok ? '✓ ' : '! '}
            {report.message}
            {report.siteName ? `　站点 ${report.siteName}` : ''}
          </Text>
        ) : null}
      </View>

      <Text style={s.section}>已保存的账号</Text>
      <View style={s.card}>
        <Text style={[s.hint, { marginBottom: 10 }]}>
          存多套「服务器 + 账号」，换人用或者换服务端时一键切。切换后收藏和观看记录跟着换，
          本机播放进度会清空 —— 那是上一个账号的进度，留着会串台。
        </Text>
        <Pressable onPress={saveProfile} style={s.profSave}>
          <Text style={s.profSaveText}>＋ 保存当前账号</Text>
        </Pressable>
        {profiles.length === 0 ? (
          <Text style={[s.hint, { marginTop: 10 }]}>还没有保存过账号。填好上面的地址与账号，点「保存当前账号」。</Text>
        ) : (
          profiles.map((p) => {
            const isCur = loggedIn && p.baseUrl === curUrl && p.username === curUser;
            return (
              <View key={p.name} style={s.profRow}>
                <Pressable onPress={() => applyProfile(p)} style={{ flex: 1 }} disabled={busy}>
                  <View style={s.profHead}>
                    <Text style={s.profName} numberOfLines={1}>
                      {p.name}
                    </Text>
                    {isCur ? <Text style={s.profCur}>当前</Text> : null}
                  </View>
                  <Text style={s.profSub} numberOfLines={1}>
                    {p.baseUrl}
                  </Text>
                </Pressable>
                <Pressable onPress={() => dropProfile(p.name)} hitSlop={8} style={s.profDel}>
                  <Text style={s.profDelText}>删</Text>
                </Pressable>
              </View>
            );
          })
        )}
      </View>

      <Text style={s.section}>数据管理</Text>
      <View style={s.card}>
        <Pressable onPress={() => nav.push({ name: 'history' })} style={s.linkRow}>
          <Text style={s.linkText}>观看记录</Text>
          <View style={s.linkRight}>
            <Text style={s.linkValue}>{counts.rec >= 0 ? `${counts.rec} 条` : '—'}</Text>
            <Text style={s.linkArrow}>›</Text>
          </View>
        </Pressable>
        <Pressable onPress={() => setAsking('records')} style={s.linkRow}>
          <Text style={s.dangerText}>清空播放记录</Text>
          <Text style={s.linkValue}>{counts.rec >= 0 ? `${counts.rec} 条` : '服务端 + 本机'}</Text>
        </Pressable>
        <Pressable onPress={() => setAsking('history')} style={s.linkRow}>
          <Text style={s.dangerText}>清空搜索历史</Text>
          <Text style={s.linkValue}>{counts.hist >= 0 ? `${counts.hist} 条` : '—'}</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            if (localPos === 0) {
              setNote('本机没有缓存的播放进度');
              return;
            }
            clearLocalPos();
            setNote('已清空本机播放进度，服务端的观看记录不受影响');
          }}
          style={[s.linkRow, { borderBottomWidth: 0 }]}>
          <Text style={s.linkText}>本机播放进度</Text>
          <View style={s.linkRight}>
            <Text style={s.linkValue}>{localPos} 条</Text>
            {localPos > 0 ? <Text style={[s.linkValue, { color: theme.blue }]}>清除</Text> : null}
          </View>
        </Pressable>
        {note.length > 0 ? (
          <Text style={[s.hint, { marginTop: 8, color: note.indexOf('失败') === 0 ? theme.warn : theme.primary }]}>
            {note}
          </Text>
        ) : null}
        {asking ? (
          <View style={s.confirmBox}>
            <Text style={s.confirmText}>
              {asking === 'records'
                ? `将删除 ${counts.rec >= 0 ? counts.rec : '全部'} 条观看记录，安卓端和电视端会一起消失，本机进度也清掉。`
                : '将清空所有设备共用的一份搜索历史，确定吗？'}
            </Text>
            <View style={s.confirmRow}>
              <Pressable
                onPress={doClear}
                disabled={clearing}
                style={[s.confirmBtn, s.confirmDanger, clearing && s.btnOff]}>
                <Text style={s.confirmDangerText}>{clearing ? '清理中…' : '确认清空'}</Text>
              </Pressable>
              <Pressable onPress={() => setAsking('')} style={s.confirmBtn}>
                <Text style={s.confirmCancelText}>取消</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>

      <Text style={s.section}>其他</Text>
      <View style={s.card}>
        <Pressable onPress={() => setAdvOpen((v) => !v)} style={s.linkRow}>
          <Text style={s.linkText}>连接诊断</Text>
          <View style={s.linkRight}>
            <Text style={s.linkValue}>{advOpen ? '收起' : '连接过程 · 接口自检'}</Text>
            <Text style={s.linkArrow}>{advOpen ? '⌄' : '›'}</Text>
          </View>
        </Pressable>
        <Pressable onPress={() => nav.push({ name: 'diag' })} style={s.linkRow}>
          <Text style={s.linkText}>运行日志</Text>
          <Text style={s.linkArrow}>›</Text>
        </Pressable>
        <Pressable onPress={() => nav.push({ name: 'playlist' })} style={s.linkRow}>
          <Text style={s.linkText}>直链播放（自测）</Text>
          <Text style={s.linkArrow}>›</Text>
        </Pressable>
        <View style={[s.linkRow, { borderBottomWidth: 0 }]}>
          <Text style={s.linkText}>版本</Text>
          <Text style={s.linkValue}>{APP_VERSION_TEXT}</Text>
        </View>
      </View>

      {advOpen ? (
        <View>
          <Text style={s.section}>连接诊断</Text>
        <View style={s.card}>
          {!stepsRan ? (
            <Text style={s.hint}>
              还没连接过。在上面点「连接并登录」之后，这里会逐条显示四步的耗时与结论。
            </Text>
          ) : null}
          {steps.map((st, i) => {
            const d = dot(st);
            return (
              <View key={st.key} style={s.stepRow}>
                <Text style={[s.stepDot, { color: d.color }]}>{d.text}</Text>
                <View style={s.stepBody}>
                  <View style={s.stepHead}>
                    <Text style={s.stepLabel}>
                      {i + 1}. {st.label}
                    </Text>
                    {st.ms > 0 ? <Text style={s.stepMs}>{st.ms}ms</Text> : null}
                  </View>
                  <Text style={[s.stepDetail, { color: st.state === 'fail' ? theme.error : theme.dim }]}>
                    {st.detail}
                  </Text>
                </View>
              </View>
            );
          })}
          <Text style={s.hint}>
            「校验会话」这一步最关键：它请求的是要鉴权的接口，能过才说明 cookie 真的被后续请求带上了。
            鸿蒙的网络层默认不带 cookie，代码里已经显式写 credentials: include。
          </Text>
        </View>

        <Text style={s.section}>接口自检（M3 契约）</Text>
        <View style={s.card}>
          <Text style={s.hint}>
            用当前服务端把首页榜单、资源站、搜索、详情各跑一遍。字段或返回结构对不上会直接显示在这里，
            不用等页面写好了才发现。
          </Text>
          <Text style={s.label}>搜索关键词</Text>
          <View style={s.row2}>
            <TextInput
              value={kw}
              onChangeText={setKw}
              style={[s.input, { flex: 1 }]}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="留空则跳过搜索与详情"
              placeholderTextColor={theme.dim2}
            />
            <Pressable
              onPress={onCheck}
              style={[s.miniBtn, checking && s.btnOff]}
              disabled={checking}>
              <Text style={s.miniBtnText}>{checking ? '…' : '自检'}</Text>
            </Pressable>
          </View>
          {checks.length === 0 ? (
            <Text style={[s.hint, { marginTop: 8 }]}>还没跑过。连上服务器后点「自检」。</Text>
          ) : (
            checks.map((c) => (
              <View key={c.key} style={s.checkRow}>
                <Text
                  style={[
                    s.stepDot,
                    { color: c.state === 'ok' ? theme.primary : c.state === 'fail' ? theme.error : theme.dim2 },
                  ]}>
                  {c.state === 'ok' ? '✓' : c.state === 'fail' ? '✕' : '·'}
                </Text>
                <View style={s.stepBody}>
                  <View style={s.stepHead}>
                    <Text style={s.stepLabel}>{c.label}</Text>
                    {c.ms > 0 ? <Text style={s.stepMs}>{c.ms}ms</Text> : null}
                  </View>
                  <Text style={[s.stepDetail, c.state === 'fail' && { color: theme.error }]}>
                    {c.detail}
                  </Text>
                </View>
              </View>
            ))
          )}
        </View>

        <Text style={s.section}>本机存储</Text>
        <View style={s.card}>
          <View style={s.statRow}>
            <Text style={s.statLabel}>状态</Text>
            <Text style={[s.statValue, { color: kvReady() ? theme.primary : theme.warn }]}>
              {kvReady() ? '可用（Preferences）' : '不可用，退化为内存（重启丢失）'}
            </Text>
          </View>
          <View style={s.statRow}>
            <Text style={s.statLabel}>详情</Text>
            <Text style={s.statValue}>{kvInfo()}</Text>
          </View>
          <View style={s.statRow}>
            <Text style={s.statLabel}>会话</Text>
            <Text style={s.statValue}>{loggedIn ? '已登录' : '未登录'}</Text>
          </View>
        </View>
        </View>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { flex: 1 },
  head: { paddingTop: 2, paddingBottom: 4 },
  h1: { fontSize: 21, fontWeight: '700', color: theme.text },
  sub: { marginTop: 3, fontSize: 11.5, color: theme.dim2 },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  linkText: { fontSize: 13, color: theme.text },
  linkValue: { fontSize: 11.5, color: theme.dim2 },
  linkArrow: { fontSize: 18, color: theme.dim2 },
  linkRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  profSave: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.cardAlt,
    alignItems: 'center',
  },
  profSaveText: { fontSize: 12, fontWeight: '600', color: theme.blue },
  profRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 10,
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: 'rgba(35,48,61,0.6)',
  },
  // 用户卡：一眼看清「谁在用、连的哪台、多久前校验过」
  userRow: { flexDirection: 'row', alignItems: 'center' },
  userDot: { width: 8, height: 8, borderRadius: 4, marginRight: 9 },
  userName: { fontSize: 14.5, fontWeight: '700', color: theme.text },
  userSub: { marginTop: 3, fontSize: 11.5, lineHeight: 16, color: theme.dim2 },
  userMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 9,
    paddingTop: 9,
    borderTopWidth: 1,
    borderTopColor: 'rgba(35,48,61,0.6)',
  },
  userMetaText: { fontSize: 10.5, color: theme.dim2, flexShrink: 1 },
  profHead: { flexDirection: 'row', alignItems: 'center' },
  profCur: {
    marginLeft: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: 'rgba(0,187,94,0.45)',
    backgroundColor: 'rgba(0,187,94,0.12)',
    fontSize: 9.5,
    fontWeight: '700',
    color: theme.primary,
  },
  profName: { fontSize: 13, fontWeight: '600', color: theme.text, flexShrink: 1 },
  profSub: { marginTop: 2, fontSize: 11, color: theme.dim2 },
  profDel: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.border,
  },
  profDelText: { fontSize: 11, color: theme.dim },
  dangerText: { fontSize: 13, color: '#FF6B60' },
  confirmBox: {
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(255,69,58,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,69,58,0.28)',
  },
  confirmText: { fontSize: 11.5, lineHeight: 17, color: theme.dim },
  confirmRow: { flexDirection: 'row', marginTop: 10 },
  confirmBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    marginRight: 8,
  },
  confirmDanger: { backgroundColor: 'rgba(255,69,58,0.16)', borderColor: 'rgba(255,69,58,0.45)' },
  confirmDangerText: { fontSize: 12.5, fontWeight: '700', color: '#FF453A' },
  confirmCancelText: { fontSize: 12.5, color: theme.dim },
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
  label: { fontSize: 11, color: theme.dim2, marginTop: 10, marginBottom: 4 },
  input: {
    backgroundColor: theme.cardAlt,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12.5,
    color: theme.text,
  },
  passRow: { flexDirection: 'row', alignItems: 'center' },
  passInput: { flex: 1 },
  eye: { paddingHorizontal: 10, paddingVertical: 8 },
  eyeText: { fontSize: 11.5, color: theme.blue },
  row: { flexDirection: 'row', marginTop: 12 },
  row2: { flexDirection: 'row', alignItems: 'center', marginTop: 0 },
  miniBtn: {
    marginLeft: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: theme.blue,
  },
  miniBtnText: { fontSize: 12.5, fontWeight: '700', color: '#04120A' },
  checkRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  btn: { flex: 1, borderRadius: 8, paddingVertical: 11, alignItems: 'center' },
  btnMain: { backgroundColor: theme.primary, marginRight: 8 },
  btnOff: { opacity: 0.5 },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: theme.border, flex: 0.62 },
  btnText: { fontSize: 13.5, fontWeight: '700', color: '#04120A' },
  note: { marginTop: 10, fontSize: 12, lineHeight: 17 },
  stepRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  stepDot: { width: 18, fontSize: 13, lineHeight: 18 },
  stepBody: { flex: 1 },
  stepHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepLabel: { fontSize: 12.5, color: theme.text, fontWeight: '600' },
  stepMs: { fontSize: 10.5, color: theme.dim2 },
  stepDetail: { marginTop: 3, fontSize: 11, lineHeight: 16 },
  statRow: { flexDirection: 'row', paddingVertical: 5 },
  statLabel: { width: 46, fontSize: 12, color: theme.dim2 },
  statValue: { flex: 1, fontSize: 11.5, color: theme.text, lineHeight: 17 },
});
