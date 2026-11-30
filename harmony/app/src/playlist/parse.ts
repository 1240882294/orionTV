/**
 * 片单解析。
 *
 * 支持三种输入，混着写也行，一行一条：
 *   1. `https://host/a.m3u8`                      —— 纯地址
 *   2. `CCTV1,https://host/a.m3u8`                 —— 名称,地址
 *   3. `https://host/playlist.m3u`                 —— m3u 订阅，会拉下来展开
 *
 * 为什么要展开 m3u：IPTV 订阅基本都是 `#EXTINF:-1 tvg-name="CCTV1",CCTV1`
 * 后面跟流地址，直接当一条播只会播到第一个。
 */

export interface Entry {
  name: string;
  url: string;
}

const HTTP = /^https?:\/\//i;

function nameFromUrl(u: string): string {
  try {
    const noQuery = u.split('?')[0];
    const parts = noQuery.split('/').filter(Boolean);
    const last = parts.length > 0 ? parts[parts.length - 1] : u;
    return last.replace(/\.(m3u8?|mp4|flv|mkv)$/i, '') || u;
  } catch (e) {
    return u;
  }
}

/** 解析 m3u/m3u8 文本里的条目；分片列表（.ts）会被丢掉 */
export function parseM3u(text: string): Entry[] {
  const out: Entry[] = [];
  let pending = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const i = line.lastIndexOf(',');
      pending = i >= 0 ? line.slice(i + 1).trim() : '';
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!HTTP.test(line)) continue;
    if (/\.ts(\?|$)/i.test(line)) {
      pending = '';
      continue;
    }
    out.push({ name: pending || nameFromUrl(line), url: line });
    pending = '';
  }
  return out;
}

/** 解析用户粘贴的多行文本（不联网） */
export function parseLines(text: string): Entry[] {
  const out: Entry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (!HTTP.test(line)) {
      const m = line.match(/^(.*?)[,|]\s*(https?:\/\/\S+)$/i);
      if (m) {
        out.push({ name: m[1].trim() || nameFromUrl(m[2]), url: m[2] });
      }
      continue;
    }
    out.push({ name: nameFromUrl(line), url: line });
  }
  return out;
}

/**
 * 解析 + 把 m3u 订阅展开成条目。
 * 单片 m3u8 的「多清晰度列表」（带 #EXT-X-STREAM-INF）不展开 ——
 * 那是同一个片子的不同码率，展开只会变成一堆重复条目。
 */
export async function resolveEntries(text: string): Promise<Entry[]> {
  const base = parseLines(text);
  const out: Entry[] = [];
  for (const e of base) {
    if (/\.(m3u|m3u8)(\?|$)/i.test(e.url)) {
      try {
        const res = await fetch(e.url);
        const body = await res.text();
        if (res.ok && body.trimStart().startsWith('#EXTM3U') && body.indexOf('#EXT-X-STREAM-INF') < 0) {
          const inner = parseM3u(body);
          if (inner.length > 0) {
            for (const it of inner) {
              out.push(it);
            }
            continue;
          }
        }
      } catch (err) {
        // 拉不到就当普通直链播，别把用户的整批输入废掉
      }
    }
    out.push(e);
  }
  return out;
}
