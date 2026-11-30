import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../server/api';
import { theme } from './theme';
import { logger } from '../log/logger';

/**
 * 海报卡片。
 *
 * 图片有三条路径，按顺序回退：
 *   1. 服务端 `/api/image-proxy`（豆瓣图有防盗链，安卓端也走这条）
 *   2. 原图直连
 *   3. 自己 fetch 取字节转 data URI
 *   4. 色块 + 标题（兜底，不让位置空着）
 *
 * 为什么要第 3 条：
 * `/api/image-proxy` 后面是带会话的接口，鉴权靠 cookie。RN 的 Image 交给
 * 原生 ImageKnife 去下载，**不会带 cookie**，服务端回 401/403；豆瓣原图
 * 又有防盗链。两条都挂，结果就是 harmony.23 截图里那种「有标题、有评分、
 * 一张图都不显示」。fetch 走 RN 自己的网络栈（credentials: include），
 * 拿到的字节转成 data URI 再交给 Image，就绕开了这两个坑。
 *
 * 另外还有一条 8 秒看门狗：ImageKnife 在个别情况下既不回调 onLoad 也不
 * 回调 onError，位置就一直空着。超时也当成失败处理。
 */

export function posterUrl(uri: string): string {
  if (!uri) {
    return '';
  }
  if (/^https?:\/\//i.test(uri) && !/doubanio|douban\.com/i.test(uri)) {
    // 资源站自己的图，直连一般没问题，少绕一跳
    return uri;
  }
  try {
    return api.getImageProxyUrl(uri);
  } catch (e) {
    return uri;
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 不依赖 btoa：Hermes 上 btoa 时有时无，自己编更稳 */
function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;
    parts.push(
      B64[(a >> 2) & 63] +
        B64[((a & 3) << 4) | ((b >> 4) & 15)] +
        (i + 1 < len ? B64[((b & 15) << 2) | ((c >> 6) & 3)] : '=') +
        (i + 2 < len ? B64[c & 63] : '='),
    );
  }
  return parts.join('');
}

/** 把图片下载成 data URI；失败抛错由调用方换下一条 */
async function fetchAsDataUri(url: string): Promise<string> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) {
    throw new Error('http ' + res.status);
  }
  // arrayBuffer 在个别 RN 版本上缺失，缺失就直接失败，别把整个页面拖住
  if (typeof res.arrayBuffer !== 'function') {
    throw new Error('no-arraybuffer');
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // 代理鉴权失败时服务端常回一小段 JSON，长度能区分出来
  if (bytes.length < 256) {
    throw new Error('too-small ' + bytes.length);
  }
  const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0];
  if (ct.indexOf('image') < 0) {
    throw new Error('content-type ' + ct);
  }
  return `data:${ct};base64,${toBase64(bytes)}`;
}

/** 直读 Image 的条数；再往后是 fetch 兜底 */
const DIRECT = 2;

export function Poster({
  uri,
  width,
  height,
  title,
  radius = 8,
}: {
  uri: string;
  width: number;
  height: number;
  title: string;
  radius?: number;
}) {
  // 0/1 = 代理 / 直连，2 = fetch 兜底，3 = 放弃
  const [stage, setStage] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [dataUri, setDataUri] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const proxy = posterUrl(uri);
  // useMemo 稳引用：effect 依赖里带上它，每次渲染新建数组会无限重跑
  const sources = useMemo(() => (proxy === uri ? [uri] : [proxy, uri]), [proxy, uri]);
  const box = { width, height, borderRadius: radius };

  useEffect(() => {
    setStage(0);
    setLoaded(false);
    setDataUri('');
    if (!uri) {
      logger.w('IMG', `海报为空 ${title.slice(0, 10)}`);
    }
  }, [uri, title]);

  const direct = stage < DIRECT ? sources[stage] ?? '' : '';
  const src = direct || (stage === 2 ? dataUri : '');

  // 看门狗：4 秒还没 onLoad 就换下一条路径
  useEffect(() => {
    if (loaded || !direct) {
      return;
    }
    timer.current = setTimeout(() => {
      logger.w('IMG', `超时 ${stage === 0 ? '代理' : '直连'} ${title.slice(0, 8)}`);
      setStage(stage + 1);
    }, 4000);
    return () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [direct, loaded, stage, title]);

  // 两条直读都失败 -> 自己下载转 data URI
  useEffect(() => {
    if (stage !== DIRECT) {
      return;
    }
    let alive = true;
    (async () => {
      for (const u of sources) {
        if (!u) {
          continue;
        }
        try {
          const d = await fetchAsDataUri(u);
          if (alive) {
            logger.i('IMG', `兜底成功 ${title.slice(0, 8)} ${Math.round(d.length / 1024)}KB`);
            setDataUri(d);
          }
          return;
        } catch (e) {
          logger.w('IMG', `兜底失败 ${u.slice(0, 48)}: ${String(e)}`);
        }
      }
      if (alive) {
        logger.w('IMG', `放弃 ${title.slice(0, 8)} ${uri.slice(0, 60)}`);
        setStage(3);
      }
    })();
    return () => {
      alive = false;
    };
  }, [stage, sources, title, uri]);

  if (!src) {
    return (
      <View style={[styles.ph, box]}>
        <Text style={styles.phText} numberOfLines={2}>
          {title.slice(0, 6)}
        </Text>
      </View>
    );
  }

  return (
    <Image
      source={{ uri: src }}
      style={[styles.img, box]}
      resizeMode="cover"
      onLoad={() => setLoaded(true)}
      onError={() => {
        if (stage < DIRECT) {
          logger.w('IMG', `失败 ${stage === 0 ? '代理' : '直连'} ${title.slice(0, 8)}`);
          setStage(stage + 1);
        } else {
          logger.w('IMG', `放弃 ${title.slice(0, 8)}`);
          setStage(3);
        }
      }}
    />
  );
}

export function VideoCard({
  title,
  poster,
  width,
  badge,
  corner,
  sub,
  progress,
  onPress,
  onLongPress,
}: {
  title: string;
  poster: string;
  width: number;
  badge?: string;
  /** 左上角角标：总集数（全 24 集 / 更新至 12 集 / 单集），无则不占位 */
  corner?: string;
  sub?: string;
  /** 0~1，仅「最近播放」传入：卡片底部一条观看进度 */
  progress?: number;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const h = Math.round(width * 1.42);
  const p = progress === undefined ? 0 : Math.max(0, Math.min(1, progress));
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={450}
      style={({ pressed }) => [{ width }, pressed && { opacity: 0.7 }]}>
      <View>
        <Poster uri={poster} width={width} height={h} title={title} />
        {badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{badge}</Text>
          </View>
        ) : null}
        {corner ? (
          <View style={styles.corner}>
            <Text style={styles.cornerText} numberOfLines={1}>
              {corner}
            </Text>
          </View>
        ) : null}
        {progress !== undefined && p > 0 ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${Math.max(2, Math.round(p * 100))}%` }]} />
          </View>
        ) : null}
      </View>
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      {sub ? (
        <Text style={styles.sub} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  img: { backgroundColor: theme.cardAlt },
  ph: {
    backgroundColor: theme.cardAlt,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 6,
    borderWidth: 1,
    borderColor: theme.border,
  },
  phText: { fontSize: 11, color: theme.dim2, textAlign: 'center' },
  badge: {
    position: 'absolute',
    right: 4,
    top: 4,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  badgeText: { fontSize: 10, color: theme.warn, fontWeight: '700' },
  // 左上角：总集数。和右上角评分分开摆，互不遮挡
  corner: {
    position: 'absolute',
    left: 4,
    top: 4,
    maxWidth: '72%',
    backgroundColor: 'rgba(0,0,0,0.66)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  cornerText: { fontSize: 10, color: '#FFFFFF', fontWeight: '700' },
  // 观看进度：压在封面最底部，和安卓手机端卡片一致
  progressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  progressFill: { height: 3, backgroundColor: theme.primary },
  title: { marginTop: 6, fontSize: 12.5, color: theme.text, fontWeight: '600' },
  sub: { marginTop: 2, fontSize: 10.5, color: theme.dim2 },
});
