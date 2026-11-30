import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { api, describeApiError, normalizeRecord, type PlayRecord } from '../server/api';
import {
  findRecord,
  keyOf,
  normTitleExact,
  probeSpeed,
  saveRecord,
  searchAll,
  type RowItem,
  type SpeedSample,
} from '../data/catalog';
import { play, playerError, status as playerStatus } from '../native/OrionPlayer';
import { Poster } from '../ui/cards';
import { theme } from '../ui/theme';
import { logger } from '../log/logger';
import { kvGet } from '../server/store';

/** 10 分钟内再点播放不再重新测速：选集连点几下不该每次都等一轮 */
const SPEED_REUSE_MS = 10 * 60 * 1000;

/** 本地进度：播放层每 5 秒按 `orion.pos.<源:条目>` 写回，比服务端记录更实时 */
function readLocalProgress(source: string, id: string): { ep: number; ms: number } | null {
  try {
    const raw = kvGet('orion.pos.' + keyOf(source, id));
    if (!raw) {
      return null;
    }
    const o = JSON.parse(raw) as { i?: number; ms?: number };
    if (typeof o.ms === 'number' && o.ms > 0) {
      return { ep: typeof o.i === 'number' ? o.i : 0, ms: o.ms };
    }
  } catch (e) {
    // 解析失败就当没有
  }
  return null;
}

/**
 * 把模糊搜索结果收窄到「这部片」。
 *
 * `/api/search` 是模糊搜索，搜「熊出没·年年有熊」会连「重启未来」「小小世界」
 * 一起回来。三级收窄：标题归一化完全相同 → 互相包含（「庆余年」↔「庆余年 第一季」）
 * → 实在没有才用全量。
 */
function narrowToList(rows: RowItem[], q: string): RowItem[] {
  const qk = normTitleExact(q);
  if (!qk) {
    return rows;
  }
  const strict = rows.filter((r) => normTitleExact(r.title) === qk);
  if (strict.length > 0) {
    return strict;
  }
  const loose = rows.filter((r) => {
    const t = normTitleExact(r.title);
    return t.includes(qk) || qk.includes(t);
  });
  return loose.length > 0 ? loose : rows;
}

/**
 * 详情页：海报 + 简介 + 多播放源 + 选集。
 *
 * 豆瓣榜单的条目本身没有播放地址，所以入口统一是「标题」：
 * 进页后用 `/api/search` 把标题丢给全部资源站，谁有就用谁 ——
 * 和安卓端 detailStore 的做法一致。带 source/id 进来时优先选那条。
 */
export default function DetailScreen({
  q,
  source,
  id,
  recKey,
  recIndex,
  recPos,
  recTotal,
  onBack,
}: {
  q: string;
  source: string;
  id?: string;
  /** 从「最近播放」带入的服务端记录（见 nav.tsx 里 Route 的注释），时间单位毫秒 */
  recKey?: string;
  recIndex?: number;
  recPos?: number;
  recTotal?: number;
  onBack: () => void;
}) {
  const [list, setList] = useState<RowItem[]>([]);
  const [sel, setSel] = useState<RowItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [fav, setFav] = useState(false);
  const [favBusy, setFavBusy] = useState(false);
  const [note, setNote] = useState('');
  /**
   * 测速结果：key = 源|站点名，值 = 一次下载采样的结果（null = 不可测）。
   * 单位是 Mbps，UI 上换算成 MB/s 显示。
   */
  const [speed, setSpeed] = useState<Record<string, SpeedSample | null>>({});
  const [probing, setProbing] = useState(false);
  /** 测速进度文案（3/8），只在起播等待时显示 */
  const [pickInfo, setPickInfo] = useState('');
  /** true = 这次测速是「点播放触发的」，要盖一层等待遮罩 */
  const [pickWaiting, setPickWaiting] = useState(false);
  /** 用户点了「跳过测速」 */
  const skipPick = useRef(false);
  /** 上次测完的时间：10 分钟内再点播放直接起播，不重复测 */
  const speedAt = useRef(0);
  /** 正在跑的测速任务，避免连点播放并发测两轮 */
  const pickJob = useRef<Promise<RowItem | null> | null>(null);
  /** 测出来的最快源：静默测速不切源，但点播放时要用它 */
  const bestRef = useRef<RowItem | null>(null);
  /** 用户手动点过源 chip —— 之后不再自动替他换源 */
  const manualPick = useRef(false);
  /** 起播序号：测速要等几秒，连点五集只认最后一集，别把播放器打乱 */
  const playSeq = useRef(0);
  /** 选集是否倒序：长剧（100+ 集）从新到旧看更顺手 */
  const [desc, setDesc] = useState(false);
  /** 这部剧的播放记录：决定「继续观看」和续播起点，play_time 一律毫秒 */
  const [rec, setRec] = useState<PlayRecord | null>(null);
  /** 搜索出来的第一个源 —— 判断「还是入口那部剧」用它，换源之后就不再套入口记录 */
  const initialKey = useRef('');

  /** 入口带进来的记录：搜索没命中同一个 key 时也能立刻显示进度 */
  const hint = useMemo<PlayRecord | null>(() => {
    if (!recIndex || recIndex <= 0) {
      return null;
    }
    return {
      title: q,
      source_name: '',
      cover: '',
      index: recIndex,
      total_episodes: 0,
      play_time: Math.max(0, recPos ?? 0),
      total_time: Math.max(0, recTotal ?? 0),
      save_time: 0,
      year: '',
    };
  }, [q, recIndex, recPos, recTotal]);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const rows = await searchAll(q);
      setList(rows);
      if (rows.length === 0) {
        setErr(`各站点都没搜到「${q}」，换个名字再试`);
        setSel(null);
      } else {
        const pool = narrowToList(rows, q);
        const hit =
          pool.find((r) => r.source === source && (!id || r.id === id)) ??
          pool.find((r) => r.source === source) ??
          pool.find((r) => r.id === id) ??
          pool[0];
        initialKey.current = keyOf(hit.source, hit.id);
        setSel(hit);
      }
    } catch (e) {
      const msg = describeApiError(e);
      setErr(msg);
      logger.e('DETAIL', `加载失败 ${q}: ${msg}`);
    } finally {
      setLoading(false);
    }
  }, [q, source, id]);

  useEffect(() => {
    load();
  }, [load]);

  // 收藏状态跟着当前源走
  useEffect(() => {
    let alive = true;
    if (!sel) {
      setFav(false);
      return () => {
        alive = false;
      };
    }
    api
      .getFavorites(keyOf(sel.source, sel.id))
      .then((r) => {
        if (alive) {
          setFav(r != null);
        }
      })
      .catch(() => {
        if (alive) {
          setFav(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [sel]);

  /**
   * 取当前源的播放记录，三个来源按「谁更新」合并：
   *   1. 服务端（跨设备，秒 → 毫秒）
   *   2. 入口带进来的最近播放记录（id 被站点重新爬过、key 对不上时的兜底）
   *   3. 本机播放层写的 orion.pos.*（最实时，刚退出播放时服务端可能还没收到）
   */
  const loadRec = useCallback(
    async (target: RowItem): Promise<PlayRecord | null> => {
      const key = keyOf(target.source, target.id);
      let fromServer: PlayRecord | null = null;
      let srcKey = key;
      try {
        const all = await api.getPlayRecords();
        // 先按 key；key 对不上（站点重爬换 id）再按标题兜底
        const hit = findRecord(all, target.source, target.id, target.title);
        if (hit) {
          srcKey = hit.key;
          fromServer = normalizeRecord(hit.rec);
          let dump = '';
          try {
            dump = JSON.stringify(hit.rec);
          } catch (e) {
            dump = String(hit.rec);
          }
          logger.i(
            'REC',
            `服务端记录 ${hit.key}${hit.key === key ? '' : '（标题兜底）'} → ${dump.slice(0, 220)}`,
          );
          // 列表接口只回了集数、没回时间时，单条接口再试一次（不保证服务端支持，失败即忽略）
          if (fromServer.play_time === 0) {
            const one = await api.getPlayRecord(hit.key);
            if (one) {
              const ms1 = normalizeRecord(one);
              if (ms1.play_time > 0) {
                fromServer = ms1;
                logger.i('REC', `单条接口补到 ${Math.round(ms1.play_time / 1000)}s`);
              }
            }
          }
        } else {
          logger.w('REC', `${key} 服务端无记录（标题=${target.title}）`);
        }
      } catch (e) {
        logger.w('REC', `读取 ${key} 失败: ${String(e)}`);
      }

      let best = fromServer;
      const hintUsable =
        hint != null &&
        (key === recKey || srcKey === recKey || key === initialKey.current || srcKey === initialKey.current);
      if (hintUsable && hint) {
        if (!best || best.index < hint.index) {
          best = hint;
        } else if (best.index === hint.index && hint.play_time > best.play_time) {
          best = {
            ...best,
            play_time: hint.play_time,
            total_time: Math.max(best.total_time, hint.total_time),
          };
        }
      }

      const local = readLocalProgress(target.source, target.id);
      if (local !== null && local.ms > 0) {
        const sameEp = best != null && best.index === local.ep + 1;
        if (!best || !sameEp || local.ms > best.play_time) {
          best = {
            ...(best ?? {
              title: target.title,
              source_name: target.sourceName ?? '',
              cover: target.poster,
              index: local.ep + 1,
              total_episodes: target.episodes?.length ?? 1,
              play_time: 0,
              total_time: 0,
              save_time: 0,
              year: target.year ?? '',
            }),
            index: local.ep + 1,
            play_time: local.ms,
          };
        }
      }

      setRec(best);
      if (best) {
        logger.i(
          'REC',
          `${key} 续播 第${best.index}集 ${Math.round(best.play_time / 1000)}s/${Math.round(
            best.total_time / 1000,
          )}s${fromServer ? '' : hintUsable ? '（入口记录）' : local ? '（本地）' : ''}`,
        );
      }
      return best;
    },
    [hint, recKey],
  );

  // 播放记录跟着当前源走 —— 换源后 key 变了，进度也应该是新源自己的
  useEffect(() => {
    if (!sel) {
      setRec(null);
      return;
    }
    void loadRec(sel);
  }, [sel, loadRec]);

  /**
   * 线路列表只留这部片的。
   *
   * `/api/search` 是模糊搜索，搜「熊出没·年年有熊」会连「重启未来」「小小世界」
   * 一起回来。以前这里不过滤，点进详情能看到别的片的线路，选集时对不上。
   *
   * 三级收窄：标题归一化完全相同 → 互相包含（「庆余年」↔「庆余年 第一季」）
   * → 实在没有才用全量。同一站点同一名只留一条。
   */
  const sources = useMemo(() => {
    const pool = narrowToList(list, q);
    const seen = new Set<string>();
    const out: RowItem[] = [];
    for (const r of pool) {
      const k = r.source + '|' + (r.sourceName ?? '');
      if (seen.has(k)) {
        continue;
      }
      seen.add(k);
      out.push(r);
    }
    return out;
  }, [list, q]);

  const srcKey = (r: RowItem) => r.source + '|' + (r.sourceName ?? '');

  /**
   * 测速选源（下载速度，不是延迟）。
   *
   * 早先这版测的是首字节延迟：发 4KB Range，等响应头回来就掐断。问题是「延迟低」
   * 和「能流畅播」不是一回事 —— 有个源 30ms 就能回响应头，但下行只有 200KB/s，
   * 1080p 照样转圈；另一个源 300ms 才回，但能跑 8MB/s。按延迟排会把后者淘汰掉。
   *
   * 现在改成真下载：每个源取第 1 集地址（m3u8 先解析成首个分片），拉 384KB，
   * 用「字节数 / 耗时」算 Mbps。并发 3 一批 —— 再多就开始互相抢带宽，
   * 测出来的是自己家的出口，不是源的速度。
   *
   * 选最优的规则：Mbps 最高的那个。全部失败就保持当前源，不瞎切。
   */
  const fmtSpeed = (mbps: number | null): string => {
    if (mbps == null) {
      return '测速失败';
    }
    const mbs = mbps / 8;
    if (mbs >= 1) {
      return `${mbs.toFixed(1)}MB/s`;
    }
    return `${Math.max(1, Math.round(mbps * 128))}KB/s`;
  };

  const runSpeedTest = (waiting: boolean, silent = false, needEp = 0): Promise<RowItem | null> => {
    if (pickJob.current) {
      return pickJob.current;
    }
    const job = (async () => {
      setPickWaiting(waiting);
      setProbing(true);
      setPickInfo('');
      // 静默模式：进页面后自动测，不弹遮罩也不盖掉页面上的提示
      const say = (m: string): void => {
        if (!silent) {
          setNote(m);
        }
      };
      if (!silent) {
        setNote('');
      }
      const rows = sources.filter((r) => /^https?:\/\//i.test(r.episodes?.[0] ?? ''));
      if (rows.length === 0) {
        say('这些源没有可直接测速的地址');
        return null;
      }
      const result: Record<string, SpeedSample | null> = {};
      const CHUNK = 3;
      for (let i = 0; i < rows.length; i += CHUNK) {
        if (skipPick.current) {
          break;
        }
        const batch = rows.slice(i, i + CHUNK);
        setPickInfo(`${Math.min(i + CHUNK, rows.length)}/${rows.length}`);
        const got = await Promise.all(
          batch.map(async (r) => ({
            k: srcKey(r),
            s: await probeSpeed(String(r.episodes?.[0])),
          })),
        );
        got.forEach((g) => {
          result[g.k] = g.s;
        });
        setSpeed({ ...result });
      }
      let bestRow: RowItem | null = null;
      let best = 0;
      for (const r of rows) {
        const s = result[srcKey(r)];
        // needEp：点的是第 6 集，就不能选一个只有 3 集的源当「最快」
        if (s && s.mbps != null && s.mbps > best && (r.episodes?.length ?? 0) > needEp) {
          best = s.mbps;
          bestRow = r;
        }
      }
      setSpeed({ ...result });
      speedAt.current = Date.now();
      if (bestRow) {
        bestRef.current = bestRow;
        // 静默测速只更新数据，不夺走用户手动选中的源；真正起播时再切
        if (!silent) {
          setSel(bestRow);
        }
        say(`已选最快线路：${bestRow.sourceName || bestRow.source}（${fmtSpeed(best)}）`);
        logger.i('SPEED', `最快 ${srcKey(bestRow)} ${best.toFixed(1)}Mbps / 共测 ${rows.length} 个`);
        return bestRow;
      }
      say(skipPick.current ? '已跳过测速，用当前源起播' : '全部测速失败，保持当前源');
      logger.w('SPEED', `无可选源（跳过=${skipPick.current}）`);
      return null;
    })();
    const wrapped = job.then(
      (v) => {
        pickJob.current = null;
        setProbing(false);
        setPickWaiting(false);
        setPickInfo('');
        return v;
      },
      (e) => {
        logger.e('SPEED', `测速任务异常: ${String(e)}`);
        pickJob.current = null;
        setProbing(false);
        setPickWaiting(false);
        setPickInfo('');
        return null;
      },
    );
    pickJob.current = wrapped;
    return wrapped;
  };

  const toggleFav = async () => {
    if (!sel || favBusy) {
      return;
    }
    setFavBusy(true);
    const key = keyOf(sel.source, sel.id);
    try {
      if (fav) {
        await api.deleteFavorite(key);
        setFav(false);
        setNote('已取消收藏');
      } else {
        await api.addFavorite(key, {
          cover: sel.poster,
          title: sel.title,
          source_name: sel.sourceName ?? '',
          total_episodes: sel.episodes?.length ?? 1,
          search_title: sel.title,
          year: sel.year ?? '',
        });
        setFav(true);
        setNote('已加入收藏');
      }
      logger.i('FAV', `${fav ? '取消' : '添加'} ${key}`);
    } catch (e) {
      setNote('收藏失败：' + describeApiError(e));
      logger.e('FAV', `操作失败 ${key}: ${String(e)}`);
    } finally {
      setFavBusy(false);
    }
  };

  // 进度上报 + 收尾补报。
  //
  // 之前只有「播放中每 15 秒报一次」，有两个洞：
  //   - 用户看到一半直接点停止/退出，最后一个 15 秒窗口的进度就没了；
  //   - 暂停时（state=paused）不报，服务端永远停在最后一次播放中的位置。
  // 现在每秒读一次播放层状态：播放中每 10 秒上报；一旦 visible 从 true 变 false
  // （播放层被收起），立刻把最后一帧位置补报一次，并刷新本页的续播点。
  const selRef = useRef<RowItem | null>(null);
  selRef.current = sel;
  const lastFrame = useRef({ pos: 0, dur: 0, idx: 0 });
  const seenPlaying = useRef(false);
  const lastSavedAt = useRef(0);
  const loadRecRef = useRef(loadRec);
  loadRecRef.current = loadRec;

  useEffect(() => {
    const t = setInterval(() => {
      const target = selRef.current;
      if (!target) {
        return;
      }
      let st: ReturnType<typeof playerStatus> = null;
      try {
        st = playerStatus();
      } catch (e) {
        return; // 播放模块没就绪就等下一轮
      }
      if (!st) {
        return;
      }
      const dur = st.duration && st.duration > 0 ? st.duration : 0;
      if (st.visible) {
        const pos = st.position ?? 0;
        if (pos > 1000) {
          seenPlaying.current = true;
          lastFrame.current = { pos, dur, idx: st.queueIndex ?? 0 };
        }
        // 刚起播那几秒不报，免得把「续播点」覆盖成 0
        const now = Date.now();
        if (st.state === 'playing' && pos > 5000 && now - lastSavedAt.current > 10000) {
          lastSavedAt.current = now;
          void saveRecord(target, st.queueIndex ?? 0, pos, dur);
        }
        return;
      }
      // 播放层刚收起：补最后一笔
      if (!seenPlaying.current) {
        return;
      }
      seenPlaying.current = false;
      const f = lastFrame.current;
      if (f.pos > 5000) {
        void saveRecord(target, f.idx, f.pos, f.dur).then(() => {
          const cur = selRef.current;
          if (cur) {
            // 回到详情页时「继续观看」要立刻反映刚看到的位置
            void loadRecRef.current(cur);
          }
        });
      }
    }, 1000);
    return () => {
      clearInterval(t);
      // 直接退详情页（播放层还开着的情况）也补一笔
      const target = selRef.current;
      const f = lastFrame.current;
      if (target && f.pos > 5000) {
        void saveRecord(target, f.idx, f.pos, f.dur);
      }
    };
  }, []);

  /**
   * 起播：**先测速 → 选最优 → 再播放**。
   *
   * 和安卓对标的差别在这里：安卓 detailStore 只按 m3u8 里的分辨率排序（1080p 优先），
   * 起播前不做任何网络侧测量，降级靠「播着播着失败了再换下一个源」。
   * 鸿蒙这版把判断提前：点播放先把每个源实际下一段，挑最快的再起播。
   * 10 分钟内重复点集数不重复测（缓存见 catalog.probeSpeed）。
   */
  const playEpisode = async (i: number, forceStart?: number, target?: RowItem) => {
    const seq = ++playSeq.current;
    let src = target ?? sel;
    if (!src) {
      return;
    }
    if (!(src.episodes?.[i] ?? '')) {
      setNote('这一集没有播放地址');
      return;
    }
    // 多源：先把最优源定下来再起播（用户手动点过源就尊重他的选择）
    if (!target && sources.length > 1) {
      if (pickJob.current) {
        // 进页面时的静默测速还在跑：把等待层亮出来，等它出结果，别让用户干等
        setPickWaiting(true);
        const best = await pickJob.current;
        if (best && !manualPick.current) {
          src = best;
          setSel(best);
        }
      } else if (Date.now() - speedAt.current > SPEED_REUSE_MS) {
        skipPick.current = false;
        const best = await runSpeedTest(true, false, i);
        if (best && !manualPick.current) {
          src = best;
          setSel(best);
        }
      } else if (!manualPick.current && bestRef.current) {
        // 静默测速已经出结果了，直接用它
        const b = bestRef.current;
        const live = sources.find((x) => x.source === b.source && x.sourceName === b.sourceName);
        if (live) {
          src = live;
          setSel(live);
        }
      }
    }
    // 等待测速的这几秒里用户又点了别的集：这次请求作废，只执行最后一次
    if (seq !== playSeq.current) {
      return;
    }
    // 换源之后集数不一定一样，索引超界就退到最后一集
    const total = src.episodes?.length ?? 0;
    const idx = total > 0 ? Math.min(i, total - 1) : i;
    const url = src.episodes?.[idx] ?? '';
    if (!url) {
      setNote('这个源没有这一集');
      return;
    }
    // 同一集才续播；换集一律从头
    const sameEp = rec != null && rec.index === idx + 1;
    let resume = forceStart !== undefined ? Math.max(0, forceStart) : sameEp ? Math.max(0, rec?.play_time ?? 0) : 0;
    // 续播点超过本集时长（服务端总时长可能还是 0，或者换源后集数变了）就从头
    const knownTotal = sameEp ? Math.max(0, rec?.total_time ?? 0) : 0;
    if (knownTotal > 0 && resume > knownTotal - 3000) {
      resume = 0;
    }
    // 队列与起播点随 play 一起交给播放层（不再单开桥接方法）
    const ok = play(url, undefined, {
      queue: src.episodes ?? [],
      index: idx,
      title: src.title,
      startMs: resume,
      recKey: keyOf(src.source, src.id),
    });
    if (!ok) {
      setNote('播放模块不可用：' + playerError());
      return;
    }
    setNote(`正在播放第 ${idx + 1} 集${resume > 0 ? '（从 ' + fmtMs(resume) + ' 继续）' : ''}`);
    logger.i('DETAIL', `播放 ${src.title} 第 ${idx + 1} 集 ${url} 起点=${resume}ms`);
    // 点「从头」是明确要覆盖旧进度，不能让 saveRecord 的「保留原进度」把 12:34 又写回去
    saveRecord(src, idx, resume, sameEp ? Math.max(0, rec?.total_time ?? 0) : 0, forceStart === 0);
  };

  // 进页面 1.2 秒后静默测一轮：用户看完简介再点播放，基本能直接用最优源起播，
  // 不用在点下去那一刻才开始等。失败/只有一个源就什么都不做。
  const runRef = useRef(runSpeedTest);
  runRef.current = runSpeedTest;
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || loading || sources.length < 2) {
      return;
    }
    if (Date.now() - speedAt.current < SPEED_REUSE_MS) {
      autoRan.current = true;
      return;
    }
    autoRan.current = true;
    const t = setTimeout(() => {
      if (!pickJob.current) {
        skipPick.current = false;
        void runRef.current(false, true);
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [loading, sources.length]);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={styles.tip}>正在各站点查找「{q}」…</Text>
      </View>
    );
  }

  if (err || !sel) {
    return (
      <View style={styles.center}>
        <Text style={styles.err}>{err || '没有找到可播放的源'}</Text>
        <View style={styles.rowBtns}>
          <Pressable onPress={load} style={styles.btn}>
            <Text style={styles.btnText}>重试</Text>
          </Pressable>
          <Pressable onPress={onBack} style={[styles.btn, styles.btnGhost]}>
            <Text style={[styles.btnText, { color: theme.dim }]}>返回</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const eps = sel.episodes ?? [];
  /** 本集观看百分比（0-100），服务端没记总时长时不给，免得显示假的进度 */
  const recProgress =
    rec && rec.total_time > 0 && rec.play_time > 0
      ? Math.max(1, Math.min(99, Math.round((rec.play_time / rec.total_time) * 100)))
      : null;

  return (
    <View style={styles.root}>
      <ScrollView style={styles.root} contentContainerStyle={styles.body}>
      <View style={styles.top}>
        <Poster uri={sel.poster} width={104} height={148} title={sel.title} />
        <View style={styles.info}>
          <Text style={styles.title} numberOfLines={2}>
            {sel.title}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {[sel.year, sel.remarks, sel.sourceName].filter(Boolean).join(' · ')}
          </Text>
          {sel.rate ? <Text style={styles.rate}>豆瓣 {sel.rate}</Text> : null}
          <Pressable
            onPress={toggleFav}
            style={[styles.favBtn, fav && styles.favBtnOn]}>
            <Text style={[styles.favText, fav && { color: '#FFB300' }]}>
              {fav ? '★ 已收藏' : '☆ 收藏'}
            </Text>
          </Pressable>
        </View>
      </View>

      {rec && rec.index > 0 ? (
        <View style={styles.resumeRow}>
            <Pressable
              onPress={() => playEpisode(Math.min(rec.index - 1, Math.max(0, eps.length - 1)))}
              style={styles.resumeBtn}>
              <View style={styles.resumeLeft}>
                <Text style={styles.resumeText} numberOfLines={1}>
                  继续观看 · 第 {rec.index} 集
                </Text>
                <Text style={styles.resumeSub} numberOfLines={1}>
                  {rec.play_time > 0 ? fmtMs(rec.play_time) : '从头开始'}
                  {rec.total_time > 0 ? ' / ' + fmtMs(rec.total_time) : ''}
                  {recProgress !== null ? ` · ${recProgress}%` : ''}
                </Text>
                {recProgress !== null ? (
                  <View style={styles.resumeBar}>
                    <View style={[styles.resumeBarFill, { width: `${recProgress}%` }]} />
                  </View>
                ) : null}
              </View>
              <Text style={styles.resumeArrow}>›</Text>
            </Pressable>
            {rec.index > 1 ? (
              <Pressable
                onPress={() => playEpisode(0, 0)}
                style={styles.restartBtn}>
                <Text style={styles.restartText}>从头</Text>
              </Pressable>
            ) : null}
          </View>
      ) : null}

      {sel.desc ? <Text style={styles.desc}>{sel.desc}</Text> : null}

      <View style={styles.sectionRow}>
        <Text style={[styles.section, { marginTop: 0, marginBottom: 0 }]}>
          播放源（{sources.length}）
        </Text>
        <Pressable
          onPress={() => runSpeedTest(false)}
          disabled={probing}
          style={[styles.speedBtn, probing && { opacity: 0.55 }]}
          hitSlop={6}>
          <Text style={styles.speedBtnText}>{probing ? '测速中…' : '⚡ 重新测速'}</Text>
        </Pressable>
      </View>
      <View style={styles.chips}>
        {sources.map((s) => {
          const on = s.source === sel.source && s.sourceName === sel.sourceName;
          const k = srcKey(s);
          const sp = speed[k];
          const tested = Object.prototype.hasOwnProperty.call(speed, k);
          const mbps = sp?.mbps ?? null;
          const fastest =
            tested &&
            mbps != null &&
            Object.keys(speed).every((other) => other === k || (speed[other]?.mbps ?? -1) <= mbps);
          return (
            <Pressable
              key={s.key + '|' + (s.sourceName ?? '')}
              onPress={() => {
                manualPick.current = true;
                setSel(s);
              }}
              style={[styles.chip, on && styles.chipOn]}>
              <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
                {(s.sourceName || s.source) +
                  (s.episodes && s.episodes.length > 1 ? ' · ' + s.episodes.length + '集' : '')}
              </Text>
              {tested ? (
                <Text
                  style={[
                    styles.chipMs,
                    on && { color: theme.text },
                    mbps == null && { color: theme.error },
                    fastest && { color: theme.primary },
                  ]}>
                  {mbps == null
                    ? sp?.via === 'ttfb'
                      ? '不可测'
                      : '失败'
                    : fastest
                      ? `${fmtSpeed(mbps)} 最快`
                      : fmtSpeed(mbps)}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      <View style={styles.sectionRow}>
        <Text style={[styles.section, { marginTop: 0, marginBottom: 0 }]}>选集（{eps.length}）</Text>
        {eps.length > 1 ? (
          <Pressable onPress={() => setDesc((v) => !v)} hitSlop={10}>
            <Text style={styles.sectionAction}>{desc ? '正序排列' : '倒序排列'}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.eps}>
        {(desc
          ? eps.map((u, i) => ({ u, i })).reverse()
          : eps.map((u, i) => ({ u, i }))
        ).map(({ u, i }) => {
          const seen = rec != null && rec.index === i + 1;
          return (
            <Pressable
              key={`${i}-${u}`}
              onPress={() => playEpisode(i)}
              style={[styles.ep, seen && styles.epSeen]}>
              <Text style={[styles.epText, seen && styles.epTextSeen]}>{i + 1}</Text>
            </Pressable>
          );
        })}
        {eps.length === 0 ? <Text style={styles.tip}>这个源没给剧集列表</Text> : null}
      </View>

      {note ? <Text style={styles.note}>{note}</Text> : null}
      </ScrollView>

      {pickWaiting ? (
        <View style={styles.waitMask}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={styles.waitTitle}>
            正在测速选源{pickInfo ? `  ${pickInfo}` : ''}
          </Text>
          <Text style={styles.waitSub}>
            实际下载每个源的一段，按速度挑最快的再起播
          </Text>
          <Pressable
            onPress={() => {
              skipPick.current = true;
              setPickInfo('已跳过');
            }}
            style={styles.waitSkip}
            hitSlop={8}>
            <Text style={styles.waitSkipText}>跳过，直接播</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** 毫秒 → mm:ss / h:mm:ss */
function fmtMs(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = m < 10 ? '0' + m : String(m);
  const ss = s < 10 ? '0' + s : String(s);
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  body: { padding: 14, paddingBottom: 40 },
  top: { flexDirection: 'row', gap: 12 },
  info: { flex: 1 },
  title: { fontSize: 17, fontWeight: '700', color: theme.text, lineHeight: 23 },
  meta: { marginTop: 6, fontSize: 12, color: theme.dim2 },
  rate: { marginTop: 4, fontSize: 12.5, color: theme.warn, fontWeight: '700' },
  favBtn: {
    marginTop: 10,
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  favBtnOn: { borderColor: 'rgba(255,179,0,0.5)', backgroundColor: 'rgba(255,179,0,0.10)' },
  favText: { fontSize: 12.5, color: theme.dim, fontWeight: '600' },
  desc: { marginTop: 14, fontSize: 12.5, lineHeight: 20, color: theme.dim },
  section: {
    marginTop: 18,
    marginBottom: 8,
    fontSize: 12,
    fontWeight: '700',
    color: theme.dim2,
    letterSpacing: 0.5,
  },
  sectionRow: {
    marginTop: 18,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionAction: { fontSize: 12, color: theme.blue, fontWeight: '600' },
  resumeRow: { marginTop: 14, flexDirection: 'row', gap: 8 },
  resumeWrap: {},
  restartBtn: {
    paddingHorizontal: 14,
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  restartText: { fontSize: 12.5, fontWeight: '600', color: theme.dim },
  resumeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(0,187,94,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(0,187,94,0.42)',
  },
  resumeLeft: { flex: 1, paddingRight: 10 },
  resumeText: { fontSize: 13.5, fontWeight: '700', color: theme.primary },
  resumeSub: { marginTop: 3, fontSize: 11.5, color: 'rgba(0,187,94,0.85)' },
  resumeBar: {
    marginTop: 6,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(0,187,94,0.20)',
    overflow: 'hidden',
  },
  resumeBarFill: { height: 3, borderRadius: 2, backgroundColor: theme.primary },
  resumeArrow: { fontSize: 20, color: theme.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
    maxWidth: 158,
    alignItems: 'flex-start',
  },
  chipOn: { backgroundColor: theme.text, borderColor: theme.text },
  speedBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  speedBtnText: { fontSize: 11.5, fontWeight: '600', color: theme.blue },
  // 起播前测速的等待层：盖住内容但不拦截返回手势（返回键走原生，不经过这里）
  waitMask: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(7,11,16,0.90)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 10,
  },
  waitTitle: { marginTop: 6, fontSize: 15, fontWeight: '700', color: theme.text },
  waitSub: { fontSize: 12, color: theme.dim2, textAlign: 'center', lineHeight: 18 },
  waitSkip: {
    marginTop: 10,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  waitSkipText: { fontSize: 12.5, color: theme.dim, fontWeight: '600' },
  chipMs: { marginTop: 3, fontSize: 10, color: theme.dim2 },
  chipText: { fontSize: 12, color: theme.dim },
  chipTextOn: { color: theme.bg, fontWeight: '700' },
  eps: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  ep: {
    width: 46,
    height: 36,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.cardAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  epText: { fontSize: 12.5, color: theme.text, fontWeight: '600' },
  epSeen: { borderColor: 'rgba(0,187,94,0.7)', backgroundColor: 'rgba(0,187,94,0.16)' },
  epTextSeen: { color: theme.primary },
  note: { marginTop: 16, fontSize: 12, color: theme.primary },
  center: { flex: 1, backgroundColor: theme.bg, alignItems: 'center', justifyContent: 'center', padding: 24 },
  tip: { marginTop: 10, fontSize: 12.5, color: theme.dim2, textAlign: 'center' },
  err: { fontSize: 13, color: theme.warn, textAlign: 'center', lineHeight: 20 },
  rowBtns: { flexDirection: 'row', marginTop: 16, gap: 10 },
  btn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: theme.primary,
  },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: theme.border },
  btnText: { fontSize: 13.5, fontWeight: '700', color: '#04120A' },
});
