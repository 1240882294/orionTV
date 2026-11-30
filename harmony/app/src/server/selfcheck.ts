import { api, describeApiError } from './api';
import { logger } from '../log/logger';

/**
 * 接口自检：拿真实服务端把 M3 要用的接口跑一遍。
 *
 * 存在的意义是「先验契约再写页面」。首页榜单一挂上去就可能出三种问题：
 * 字段名对不上、图片要走代理、搜索返回结构变了。与其在 UI 里猜，
 * 不如在设置页一次性把每条接口的耗时和条数打出来 —— 一眼能看出是数据没回来
 * 还是渲染写错了。
 */

export interface CheckItem {
  key: string;
  label: string;
  state: 'ok' | 'fail' | 'skip';
  ms: number;
  detail: string;
}

type Emit = (items: CheckItem[]) => void;

async function timed<T>(
  label: string,
  key: string,
  fn: () => Promise<T>,
  summarize: (v: T) => string,
  items: CheckItem[],
  emit?: Emit,
): Promise<T | null> {
  const idx = items.length;
  items.push({ key, label, state: 'skip', ms: 0, detail: '…' });
  emit?.(items.slice());
  const t0 = Date.now();
  try {
    const v = await fn();
    const ms = Date.now() - t0;
    items[idx] = { key, label, state: 'ok', ms, detail: summarize(v) };
    emit?.(items.slice());
    logger.i('CHK', `${label} ok ${ms}ms ${items[idx].detail}`);
    return v;
  } catch (e) {
    const ms = Date.now() - t0;
    items[idx] = { key, label, state: 'fail', ms, detail: describeApiError(e) };
    emit?.(items.slice());
    logger.e('CHK', `${label} 失败 ${ms}ms: ${String(e)}`);
    return null;
  }
}

export async function selfCheck(keyword: string, emit?: Emit): Promise<CheckItem[]> {
  const items: CheckItem[] = [];
  const kw = keyword.trim();

  await timed('电影榜单', 'douban-movie', () => api.getDoubanData('movie', '热门', 6, 0),
    (r) => `${r.list?.length ?? 0} 部${r.list?.[0] ? '，首条「' + r.list[0].title + '」' : ''}`,
    items, emit);

  await timed('剧集榜单', 'douban-tv', () => api.getDoubanData('tv', '热门', 6, 0),
    (r) => `${r.list?.length ?? 0} 部${r.list?.[0] ? '，首条「' + r.list[0].title + '」' : ''}`,
    items, emit);

  await timed('资源站列表', 'resources', () => api.getResources(),
    (r) => `${Array.isArray(r) ? r.length : 0} 个源${Array.isArray(r) && r[0] ? '：' + r[0].name : ''}`,
    items, emit);

  if (kw.length === 0) {
    items.push({ key: 'search', label: '搜索', state: 'skip', ms: 0, detail: '没填关键词，跳过' });
    emit?.(items.slice());
    items.push({ key: 'detail', label: '详情', state: 'skip', ms: 0, detail: '依赖搜索结果，跳过' });
    emit?.(items.slice());
    return items;
  }

  const searchRes = await timed('搜索', 'search', () => api.searchVideos(kw),
    (r) => {
      const n = r.results?.length ?? 0;
      return n === 0 ? '0 条（换个关键词试试）' : `${n} 条，首条「${r.results[0].title}」${r.results[0].episodes?.length ?? 0} 集`;
    }, items, emit);

  const first = searchRes?.results?.[0];
  if (!first) {
    items.push({ key: 'detail', label: '详情', state: 'skip', ms: 0, detail: '没有搜索结果，跳过' });
    emit?.(items.slice());
    return items;
  }

  await timed('详情', 'detail', () => api.getVideoDetail(first.source, String(first.id)),
    (d) => `${d.title}${d.year ? ' / ' + d.year : ''}${d.remarks ? ' / ' + d.remarks : ''}`,
    items, emit);

  return items;
}
