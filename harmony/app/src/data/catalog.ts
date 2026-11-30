import {
  api,
  isLegacyMsRecord,
  msToSeconds,
  normalizeRecord,
  type DoubanItem,
  type PlayRecord,
  type SearchResult,
} from '../server/api';
import { logger } from '../log/logger';
import { kvGet, kvSet } from '../server/store';

/**
 * 首页目录模型 —— 与安卓 2.1.6 的 homeStore 对齐。
 *
 * 分类和标签是硬编码的，因为服务端 `/api/douban` 只认 type + tag 两个参数，
 * 没有「分类列表」接口。这里的顺序就是手机端的顺序，改一处两边一起变。
 */

export type CategoryType = 'movie' | 'tv' | 'record';

export interface Category {
  title: string;
  type?: CategoryType;
  tag?: string;
  tags?: string[];
}

export const CATEGORIES: Category[] = [
  { title: '最近播放', type: 'record' },
  // 「热门剧集」原本只有 tag 没有 tags，点进去上面没有子标签栏，
  // 而服务端对 tv+热门 的组合又经常给空 —— 看起来就是「这一类没有内容」。
  // 补一组标签，空的时候用户还能自己往下切。
  {
    title: '热门剧集',
    type: 'tv',
    tags: ['热门', '国产剧', '美剧', '韩剧', '日剧'],
  },
  {
    title: '电视剧',
    type: 'tv',
    tags: ['国产剧', '美剧', '英剧', '韩剧', '日剧', '港剧', '日本动画', '动画'],
  },
  {
    title: '电影',
    type: 'movie',
    tags: [
      '热门',
      '最新',
      '经典',
      '豆瓣高分',
      '冷门佳片',
      '华语',
      '欧美',
      '韩国',
      '日本',
      '动作',
      '喜剧',
      '爱情',
      '科幻',
      '悬疑',
      '恐怖',
    ],
  },
  { title: '综艺', type: 'tv', tag: '综艺' },
  { title: '豆瓣 Top250', type: 'movie', tag: 'top250' },
];

export interface RowItem {
  key: string;
  id: string;
  source: string;
  title: string;
  poster: string;
  year?: string;
  rate?: string;
  remarks?: string;
  desc?: string;
  episodes?: string[];
  sourceName?: string;
  /** 0~1，仅最近播放有 */
  progress?: number;
  episodeIndex?: number;
  totalEpisodes?: number;
  /** 已观看位置（毫秒，UI 用；服务端存的是秒，见 api.ts 的说明） */
  playTime?: number;
  /** 本集总时长（毫秒），0 表示服务端没记 */
  totalTime?: number;
  lastPlayed?: number;
}

export const PAGE_SIZE = 20;

function keyOf(source: string, id: string): string {
  return `${source}+${id}`;
}

function fromDouban(item: DoubanItem): RowItem {
  // 豆瓣条目没有站点 id，标题就是它的身份；点进去再用标题去搜资源站
  return {
    key: keyOf('douban', item.title),
    id: item.title,
    source: 'douban',
    title: item.title,
    poster: item.poster,
    rate: item.rate,
  };
}

function fromSearch(item: SearchResult): RowItem {
  return {
    key: keyOf(item.source, String(item.id)),
    id: String(item.id),
    source: item.source,
    title: item.title,
    poster: item.poster,
    year: item.year,
    remarks: item.class ?? item.type_name,
    desc: item.desc,
    episodes: item.episodes,
    sourceName: item.source_name,
    totalEpisodes: item.episodes?.length,
  };
}

export { fromSearch };

/** 拉一页分类内容。返回是否还有更多由调用方按「本页条数 == pageSize」判断。 */
export async function loadCategory(
  cat: Category,
  tag: string | undefined,
  pageStart: number,
): Promise<RowItem[]> {
  if (cat.type === 'record') {
    return loadRecords();
  }
  if (!cat.type || !tag) {
    return [];
  }
  const res = await api.getDoubanData(cat.type, tag, PAGE_SIZE, pageStart);
  let list = Array.isArray(res?.list) ? res.list : [];
  // 兜底：服务端对「热门」这个标签偶尔返回空（安卓端也遇到过）。
  // 首页空着比数据不准更糟，退到国产剧再拉一次，并留日志。
  if (list.length === 0 && tag === '热门' && pageStart === 0) {
    logger.w('HOME', `${cat.type}/热门 返回 0 条，回退到 国产剧`);
    try {
      const alt = await api.getDoubanData(cat.type, '国产剧', PAGE_SIZE, 0);
      list = Array.isArray(alt?.list) ? alt.list : [];
    } catch (e) {
      logger.w('HOME', `回退国产剧也失败: ${String(e)}`);
    }
  }
  return list.map(fromDouban);
}

/** 最近播放：服务端 `playrecords` 是 Record<key, record>，key = source+id */
export async function loadRecords(): Promise<RowItem[]> {
  const raw = await api.getPlayRecords();
  const entries = Object.entries(raw ?? {});

  // 诊断：把第一条原始记录打出来。跨端时间对不上时，这是唯一能看出
  // 「字段叫什么、是秒还是毫秒、是不是字符串」的地方。
  if (entries.length > 0) {
    const [k0, v0] = entries[0];
    let dump = '';
    try {
      dump = JSON.stringify(v0);
    } catch (e) {
      dump = String(v0);
    }
    logger.i('REC', `原始记录 ${k0} → ${dump.slice(0, 240)}`);
  } else {
    logger.w('REC', '服务端返回 0 条播放记录');
  }

  const items = entries.map(([key, r]) => {
    const plus = key.indexOf('+');
    const source = plus > 0 ? key.slice(0, plus) : '';
    const id = plus > 0 ? key.slice(plus + 1) : key;
    // 服务端字段名/类型/单位都不完全可控，统一在这里归一化（见 normalizeRecord）
    const ms = normalizeRecord(r as PlayRecord);
    const p = ms.total_time > 0 ? Math.min(1, ms.play_time / ms.total_time) : 0;
    return {
      key,
      id,
      source,
      title: ms.title,
      poster: ms.cover,
      year: ms.year,
      progress: p,
      episodeIndex: ms.index,
      totalEpisodes: ms.total_episodes,
      playTime: ms.play_time,
      totalTime: ms.total_time,
      lastPlayed: ms.save_time,
      sourceName: ms.source_name,
    } as RowItem;
  });

  repairLegacyRecords(entries.map(([k, r]) => [k, r as PlayRecord] as [string, PlayRecord]));

  // 同一部剧只留最近一次，避免换源后在首页出现两张一样的卡
  const byTitle = new Map<string, RowItem>();
  for (const it of items) {
    const k = `${it.title}|${it.sourceName ?? ''}`;
    const old = byTitle.get(k);
    if (!old || (it.lastPlayed ?? 0) > (old.lastPlayed ?? 0)) {
      byTitle.set(k, it);
    }
  }
  return [...byTitle.values()].sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
}

/**
 * 一次性的脏数据自愈。
 *
 * h24 及更早把毫秒当秒写进了服务端，这些记录安卓端读出来是几百小时的进度，
 * 等于把人家的续播点也一起弄坏了。读到「明显是按毫秒写的」就按 1000 折算回写，
 * 每个进程只扫一次，失败不重试（不能因为修数据把网络打爆）。
 */
let repairing = false;
function repairLegacyRecords(entries: [string, PlayRecord][]): void {
  if (repairing) {
    return;
  }
  const bad = entries.filter(([, r]) => isLegacyMsRecord(r));
  if (bad.length === 0) {
    return;
  }
  repairing = true;
  logger.w('REC', `${bad.length} 条记录是按毫秒写入的，按秒回写修正`);
  (async () => {
    for (const [key, r] of bad) {
      try {
        await api.savePlayRecord(key, {
          title: r.title,
          source_name: r.source_name,
          cover: r.cover,
          index: r.index,
          total_episodes: r.total_episodes,
          play_time: msToSeconds(r.play_time),
          total_time: msToSeconds(r.total_time),
          year: r.year,
        });
      } catch (e) {
        logger.w('REC', `修正 ${key} 失败: ${String(e)}`);
      }
    }
  })();
}

/** 搜索：一次拿全部站点，按标题完全匹配优先排序 */
export async function searchAll(q: string): Promise<RowItem[]> {
  const res = await api.searchVideos(q);
  const list = Array.isArray(res?.results) ? res.results : [];
  const items = list.map(fromSearch);
  const exact = items.filter((i) => i.title === q);
  const rest = items.filter((i) => i.title !== q);
  logger.i('SEARCH', `${q} → ${items.length} 条（完全匹配 ${exact.length}）`);
  return [...exact, ...rest];
}

// ---------------------------------------------------------------------------
// 下载测速（替代首字节延迟）
// ---------------------------------------------------------------------------

/**
 * 一次测速的结果。
 *
 * 单位说明：`mbps` 是**兆比特每秒**（Mbps），不是 MB/s —— 线路标称、码率都用这个单位，
 * UI 上再按需换算成 MB/s（1 MB/s = 8 Mbps）。
 */
export interface SpeedSample {
  /** Mbps；null = 没测出来（超时 / 不认 Range / 拿不到分片） */
  mbps: number | null;
  /** 实际读到的字节数 */
  bytes: number;
  /** 从发请求到读完全部采样字节的耗时 */
  ms: number;
  /** range = 真下载了一段；ttfb = 只拿到首包，速度不可信 */
  via: 'range' | 'ttfb';
  /** 实际测的地址：m3u8 会被换成首个分片 */
  target: string;
}

/** 采样大小：384KB。太小会被首包延迟主导，太大既拖时间又白吃流量 */
const SPEED_SAMPLE = 384 * 1024;
const SPEED_MAX_MS = 4500;

/** 同一地址 10 分钟内不重复测 —— 选集时连点几下不该把同一个源测四遍 */
const SPEED_TTL = 10 * 60 * 1000;
const speedCache = new Map<string, { s: SpeedSample; ts: number; ttl: number }>();

/** 把 m3u8 里的相对地址补成绝对地址（Hermes 没有 URL 构造器，只能自己拼） */
function absUrl(base: string, rel: string): string {
  const r = rel.trim();
  if (/^https?:\/\//i.test(r)) {
    return r;
  }
  const m = /^(https?):\/\/([^/?#]+)([^?#]*)/i.exec(base);
  if (!m) {
    return r;
  }
  const origin = `${m[1]}://${m[2]}`;
  if (r.startsWith('//')) {
    return `${m[1]}:${r}`;
  }
  if (r.startsWith('/')) {
    return origin + r;
  }
  const path = m[3] || '/';
  const dir = path.slice(0, path.lastIndexOf('/') + 1) || '/';
  return origin + dir + r;
}

/**
 * 从 m3u8 里找出「第一个真正能下载的分片」。
 *
 * 为什么要多这一步：直接对 .m3u8 测速只能测到几 KB 的播放列表，那点大小的请求
 * 速度完全是首包延迟，跟画质能不能撑住毫无关系。真正的吞吐要看分片（ts/fmp4）。
 *
 * 两级播放列表都要处理：master（#EXT-X-STREAM-INF）取带宽最高的子列表，
 * media（直接列分片）取第一行非注释。递归只下探一层，避免死循环。
 */
async function firstSegment(url: string, depth = 0): Promise<string> {
  // 播放列表本身也要限时：卡在这里会让整个测速任务挂住，用户点「跳过」也退不出来
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  let txt = '';
  try {
    const res = await fetch(url, { credentials: 'include', signal: ctrl.signal });
    if (!res.ok) {
      throw new Error('playlist ' + res.status);
    }
    txt = await res.text();
  } finally {
    clearTimeout(timer);
  }
  const lines = txt
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (depth < 2) {
    let bestBw = -1;
    let bestUri = '';
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF')) {
        continue;
      }
      const bw = Number((/BANDWIDTH=(\d+)/.exec(lines[i]) ?? [])[1] ?? 0);
      let j = i + 1;
      while (j < lines.length && lines[j].startsWith('#')) {
        j++;
      }
      if (j < lines.length && bw >= bestBw) {
        bestBw = bw;
        bestUri = lines[j];
      }
    }
    if (bestUri) {
      return firstSegment(absUrl(url, bestUri), depth + 1);
    }
  }
  const seg = lines.find((l) => !l.startsWith('#'));
  if (!seg) {
    throw new Error('playlist 里没有分片');
  }
  return absUrl(url, seg);
}

/**
 * 测一个源的**下载速度**。
 *
 * 做法：取该集地址（m3u8 先换成首个分片）→ `Range: bytes=0-393215` 拉 384KB →
 * 用「收到的字节数 / 耗时」算 Mbps。
 *
 * 三个必须处理的现实情况：
 *   1. 很多源不认 Range，会回 200 + 整段视频。fetch 要等整个响应下完才 resolve，
 *      所以这里用 XHR 的 onprogress：凑够 384KB 立刻 abort，绝不等整集下完。
 *   2. 分片可能加密（#EXT-X-KEY）。我们也只测字节流速度，不解密，测速照样有效。
 *   3. 分片只有十几 KB 时速度没有代表性，一律标成不可测，不拿它去跟别的源比。
 */
export async function probeSpeed(rawUrl: string, timeoutMs = SPEED_MAX_MS): Promise<SpeedSample> {
  const fail = (ms: number, target = rawUrl): SpeedSample => ({
    mbps: null,
    bytes: 0,
    ms,
    via: 'ttfb',
    target,
  });
  if (!/^https?:\/\//i.test(rawUrl)) {
    return fail(0);
  }
  const cached = speedCache.get(rawUrl);
  if (cached && Date.now() - cached.ts < cached.ttl) {
    return cached.s;
  }

  let target = rawUrl;
  // URL 里带 m3u8 就尝试解析分片；万一解析失败，退回按这个地址本身测
  if (/m3u8/i.test(rawUrl)) {
    try {
      target = await firstSegment(rawUrl);
    } catch (e) {
      logger.w('SPEED', `取分片失败，按直链测 ${rawUrl.slice(0, 60)}: ${String(e)}`);
      target = rawUrl;
    }
  }

  const s = await downloadSample(target, timeoutMs);
  // 太小的一段（比如分片只有 20KB）速度没有代表性，标成不可测
  if (s.bytes > 0 && s.bytes < 64 * 1024) {
    s.mbps = null;
    s.via = 'ttfb';
  }
  // 测成功缓存 10 分钟；失败只压 90 秒 —— 网络抖一下不该让这个源被判十分钟死刑
  speedCache.set(rawUrl, { s, ts: Date.now(), ttl: s.mbps != null ? SPEED_TTL : 90 * 1000 });
  logger.i(
    'SPEED',
    `${target.slice(0, 56)} → ${s.mbps == null ? '失败' : s.mbps.toFixed(1) + 'Mbps'} ${s.bytes}B/${s.ms}ms`,
  );
  return s;
}

/**
 * 真正下载一段并测速 —— 用 XHR 而不是 fetch。
 *
 * 为什么不用 fetch：RN 的 fetch 是 XHR 的包壳，`await fetch()` 要等**整个响应体**
 * 下完才 resolve。视频源里有相当一部分不认 Range，会回 200 + 整集几百 MB；
 * 等 fetch 返回时流量已经烧完了，再 cancel 也来不及。
 *
 * XHR 的 onprogress 能拿到「已经收到多少字节」，凑够 384KB 立刻 abort，
 * 慢源则在超时后按已收字节数折算 —— 两种情况都不会把整集拉下来。
 */
function downloadSample(target: string, timeoutMs: number): Promise<SpeedSample> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    let loaded = 0;
    let xhr: XMLHttpRequest | null = null;
    const done = (r: SpeedSample): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(r);
    };
    const stop = (): void => {
      try {
        xhr?.abort();
      } catch (e) {
        // 已经结束的请求 abort 会抛，忽略
      }
    };
    const sample = (bytes: number, via: 'range' | 'ttfb'): SpeedSample => {
      const ms = Math.max(1, Date.now() - t0);
      return { mbps: (bytes * 8) / 1e6 / (ms / 1000), bytes, ms, via, target };
    };

    try {
      xhr = new XMLHttpRequest();
      xhr.open('GET', target, true);
      xhr.responseType = 'arraybuffer';
      try {
        xhr.setRequestHeader('Range', `bytes=0-${SPEED_SAMPLE - 1}`);
      } catch (e) {
        // 个别实现不让设 Range，照样能测，只是可能被整段返回
      }
      // 每个响应分片都会回调：够了就掐，别等它下完
      xhr.onprogress = (e: ProgressEvent) => {
        loaded = e.loaded;
        if (loaded >= SPEED_SAMPLE) {
          stop();
          done(sample(loaded, 'range'));
        }
      };
      xhr.onload = () => {
        const bytes = xhr?.response ? (xhr.response as ArrayBuffer).byteLength : loaded;
        const status = xhr?.status ?? 0;
        // 200 + 远超采样量 = 不认 Range 且整段都下来了，这个数不能代表带宽
        if (status !== 206 && bytes > SPEED_SAMPLE * 2) {
          done({ mbps: null, bytes, ms: Date.now() - t0, via: 'ttfb', target });
          return;
        }
        done(sample(bytes, status === 206 ? 'range' : 'ttfb'));
      };
      xhr.onerror = () => done({ mbps: null, bytes: loaded, ms: Date.now() - t0, via: 'ttfb', target });
      xhr.ontimeout = () => done(loaded > 0 ? sample(loaded, 'range') : { mbps: null, bytes: 0, ms: Date.now() - t0, via: 'ttfb', target });
      // abort 之后不能再 resolve 一个空结果覆盖已算好的样本
      xhr.onabort = () => {
        if (!settled) {
          done(loaded > 0 ? sample(loaded, 'range') : { mbps: null, bytes: 0, ms: Date.now() - t0, via: 'ttfb', target });
        }
      };
      setTimeout(() => {
        if (settled) {
          return;
        }
        stop();
        done(loaded > 0 ? sample(loaded, 'range') : { mbps: null, bytes: 0, ms: Date.now() - t0, via: 'ttfb', target });
      }, timeoutMs);
      xhr.send();
    } catch (e) {
      done({ mbps: null, bytes: 0, ms: Date.now() - t0, via: 'ttfb', target });
    }
  });
}

/**
 * 严格标题归一化：只抹掉空格与标点，**保留「第 N 季」**。
 *
 * findRecord 里用的是宽松版（连季数一起抹掉），那是为了资源站重爬后 id 变了还能认出来；
 * 但拿它删记录会误伤 —— 「庆余年」和「庆余年第二季」会被当成同一部，
 * 用户刚看完第二季，第一季的记录就被抹了。所以去重单独用这个严格版。
 */
export function normTitleExact(s: string): string {
  return s
    .replace(/[\s【】\[\]()（）:：·\-—_、,，.。!！?？"'“”‘’]/g, '')
    .toLowerCase();
}

/**
 * 从全量记录里找这部片子的记录。
 *
 * 先按 `source+id`，找不到再按「标题归一化后相同」兜底 —— 资源站重爬之后 id 会变，
 * 安卓端也遇到过同样的问题（它靠 key 直接查，所以换源就丢记录）。
 */
export function findRecord(
  all: Record<string, PlayRecord> | null | undefined,
  source: string,
  id: string,
  title?: string,
): { key: string; rec: PlayRecord } | null {
  if (!all) {
    return null;
  }
  const key = keyOf(source, id);
  if (all[key]) {
    return { key, rec: all[key] };
  }
  if (!title) {
    return null;
  }
  const norm = (s: string): string =>
    s
      .replace(/[\s【】\[\]()（）:：·\-—_]/g, '')
      .replace(/第[一二三四五六七八九十\d]+季/g, '')
      .toLowerCase();
  const t = norm(title);
  let best: { key: string; rec: PlayRecord } | null = null;
  for (const [k, r] of Object.entries(all)) {
    if (!r || norm(String(r.title ?? '')) !== t) {
      continue;
    }
    if (!best || Number(r.save_time ?? 0) > Number(best.rec.save_time ?? 0)) {
      best = { key: k, rec: r };
    }
  }
  return best;
}

/** 播放记录上报。失败不阻断播放，只记日志。时间参数一律是毫秒，出口折算成秒。 */
export async function saveRecord(
  item: RowItem,
  episodeIndex: number,
  playTime: number,
  totalTime: number,
  /** true = 明确「从头看」，不要保留旧进度（用户点了「从头」按钮） */
  reset = false,
): Promise<void> {
  const key = keyOf(item.source, item.id);
  const idx = episodeIndex + 1;
  const playSec = msToSeconds(playTime);
  const totalSec = msToSeconds(totalTime);

  // 读旧记录：同一集重播时保留原进度（否则「点开再退出」会把看到一半抹成 0），
  // 并且用归一化后的毫秒值比较，不再假设服务端一定是数字秒。
  let keepPlaySec = 0;
  let keepTotalSec = 0;
  // 全量记录读一次，既用来保留旧进度，也用来做「换源去重」。
  // 读失败不影响写入，只是这两件事都不做。
  let all: Record<string, PlayRecord> | null = null;
  try {
    all = await api.getPlayRecords();
  } catch (e) {
    logger.w('REC', `读旧记录失败: ${String(e)}`);
  }
  if (!reset && all) {
    const hit = findRecord(all, item.source, item.id, item.title);
    if (hit && !isLegacyMsRecord(hit.rec)) {
      const old = normalizeRecord(hit.rec);
      if (old.index === idx) {
        keepPlaySec = msToSeconds(old.play_time);
        keepTotalSec = msToSeconds(old.total_time);
      }
    }
  }

  // playSec 为 0 且旧记录同一集已有进度 → 这次是「刚起播还没播」，直接不写。
  // 以前无条件 POST 会把安卓端刚存的 12:34 覆盖成 0，这是跨端时间丢失的直接原因之一。
  if (!reset && playSec === 0 && keepPlaySec > 0) {
    logger.i('REC', `跳过写入 ${key}：新位置 0s，保留旧进度 ${keepPlaySec}s`);
    return;
  }

  try {
    await api.savePlayRecord(key, {
      title: item.title,
      source_name: item.sourceName ?? '',
      cover: item.poster,
      index: idx,
      total_episodes: item.episodes?.length ?? item.totalEpisodes ?? 1,
      play_time: Math.max(keepPlaySec, playSec),
      total_time: Math.max(keepTotalSec, totalSec),
      year: item.year ?? '',
    });
    logger.i('REC', `记录 ${key} 第 ${idx} 集 ${Math.max(keepPlaySec, playSec)}s/${Math.max(keepTotalSec, totalSec)}s`);

    // 换源去重：同一个片名在别的源留下的旧记录删掉，列表里只留刚写的这条。
    // 只删标题（严格归一化后）完全相同的，且绝不删当前 key。
    if (all) {
      const t = normTitleExact(item.title);
      const dups = Object.keys(all).filter((k) => {
        if (k === key) {
          return false;
        }
        const r = all ? all[k] : null;
        return !!r && normTitleExact(String(r.title ?? '')) === t;
      });
      for (const old of dups) {
        try {
          await api.deletePlayRecord(old);
          logger.i('REC', `换源去重：删除旧记录 ${old}`);
        } catch (e) {
          logger.w('REC', `换源去重失败 ${old}: ${String(e)}`);
        }
      }
    }
  } catch (e) {
    logger.w('REC', `播放记录上报失败: ${String(e)}`);
  }
}

export { keyOf };

/**
 * 海报左上角的总集数角标。
 *
 * 三个来源按可信度排：
 *   1. 条目自带的 `remarks`（「更新至 12 集」这类站点原文案，最贴近实际更新状态）
 *   2. `episodes` 数组长度 / 播放记录里的 `total_episodes`
 *   3. 都没有 → 空串，卡片不画角标。写「未知」只会糊住半张海报，不如不画
 */
export function epBadge(it: RowItem): string {
  const r = (it.remarks ?? '').trim();
  if (r) {
    const m = /(全\s*\d+\s*集|更新至\s*\d+\s*集|更新\s*\d+\s*集|\d+\s*集全|完结)/.exec(r);
    if (m) {
      return m[0].replace(/\s+/g, '');
    }
  }
  const n = it.episodes && it.episodes.length > 0 ? it.episodes.length : it.totalEpisodes ?? 0;
  if (n > 1) {
    return `全${n}集`;
  }
  if (n === 1) {
    return '单集';
  }
  return '';
}

/**
 * 集数补全缓存。
 *
 * 首页数据来自 `/api/douban`，服务端那层只解析出标题/海报/评分 —— 集数根本不在
 * 返回体里（安卓端首页同样没有集数角标，原因一样）。想在海报上显示总集数，只能
 * 拿标题去 `/api/search` 反查一次，代价是每个条目一次全站搜索，所以必须缓存：
 *   - 内存 Map：切分类、翻页时秒回
 *   - kv（7 天）：重启 App 不用再查一遍
 *   - 失败退避 10 分钟：服务端搜不动时不能每翻一页就重打一轮
 */
const EP_TTL = 7 * 24 * 3600 * 1000;
const EP_FAIL_GAP = 10 * 60 * 1000;
const epMem = new Map<string, number>();
const epFailAt = new Map<string, number>();

/** 命中返回集数，0 表示查过确实没有，-1 表示没缓存 */
function epCacheGet(title: string): number {
  const k = normTitleExact(title);
  const hit = epMem.get(k);
  if (hit !== undefined) {
    return hit;
  }
  const raw = kvGet('orion.eps.' + k);
  if (!raw) {
    return -1;
  }
  const bar = raw.indexOf('|');
  const n = Number(bar > 0 ? raw.slice(0, bar) : raw);
  const ts = bar > 0 ? Number(raw.slice(bar + 1)) : 0;
  if (!Number.isFinite(n) || Date.now() - ts > EP_TTL) {
    return -1;
  }
  epMem.set(k, n);
  return n;
}

/** 按片名反查总集数。查不到返回 0，网络异常直接抛（由调用方决定是否退避）。 */
export async function probeEpisodeCount(title: string): Promise<number> {
  const k = normTitleExact(title);
  if (!k) {
    return 0;
  }
  const cached = epCacheGet(title);
  if (cached >= 0) {
    return cached;
  }
  const failedAt = epFailAt.get(k) ?? 0;
  if (failedAt > 0 && Date.now() - failedAt < EP_FAIL_GAP) {
    return 0;
  }
  let list: SearchResult[] = [];
  try {
    const res = await api.searchVideos(title);
    list = Array.isArray(res?.results) ? res.results : [];
  } catch (e) {
    epFailAt.set(k, Date.now());
    throw e;
  }
  // 只认标题归一化后完全相同的：搜「庆余年」会带出「庆余年第二季」，
  // 拿它的集数当第一季的角标就错了，宁可空着。
  let best = 0;
  for (const r of list) {
    if (normTitleExact(String(r.title ?? '')) !== k) {
      continue;
    }
    const n = Array.isArray(r.episodes) ? r.episodes.length : 0;
    if (n > best) {
      best = n;
    }
  }
  epMem.set(k, best);
  kvSet('orion.eps.' + k, `${best}|${Date.now()}`);
  return best;
}
