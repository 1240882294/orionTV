#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
probe-hls.py —— OrionTV 鸿蒙端移植 · R1/R2 风险前置探测

在做鸿蒙 AVPlayer 验证之前，先在电脑上把「网络层能不能过」问清楚：
  R1 源站到底校不校验 Referer / Cookie？
  R2 清洗后的 m3u8（分片是绝对 URL）单独放本地还能不能拉到片？

它不替代真机验证，但能把结论从「三种猜测」收敛成「两条确定事实」：
  - 源站不校验 header  → R1 风险自动降级，真机只要验证 HLS 本身
  - 源站校验 header    → 真机必须验证 header 是否透传到分片请求
  - 分片可独立带 header 访问 → 本地化方案成立，R2 只剩「AVPlayer 认不认 file://」

用法：
  python3 probe-hls.py --url "https://xxx.m3u8"
  python3 probe-hls.py --url "https://xxx.m3u8" --referer "https://site.com/" --cookie "k=v"
  python3 probe-hls.py --url "..." --referer "..." --emit-local ./local-test.m3u8 --out report.md

只用标准库，不装依赖。
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA_DEFAULT = (
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
)


# ---------- 基础请求 ----------

def build_headers(referer=None, cookie=None, ua=None):
    h = {"User-Agent": ua or UA_DEFAULT, "Accept": "*/*"}
    if referer:
        h["Referer"] = referer
    if cookie:
        h["Cookie"] = cookie
    return h


def fetch(url, headers, timeout=12, max_bytes=4 * 1024 * 1024):
    """返回 (status, body_text, final_url, elapsed_ms, error)"""
    req = urllib.request.Request(url, headers=headers)
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(max_bytes)
            elapsed = int((time.time() - started) * 1000)
            charset = resp.headers.get_content_charset() or "utf-8"
            return resp.status, raw.decode(charset, "replace"), resp.geturl(), elapsed, None
    except urllib.error.HTTPError as e:
        elapsed = int((time.time() - started) * 1000)
        return e.code, "", url, elapsed, "HTTP %s" % e.code
    except Exception as e:  # noqa: BLE001
        elapsed = int((time.time() - started) * 1000)
        return 0, "", url, elapsed, "%s: %s" % (type(e).__name__, e)


def probe_segment(url, headers, timeout=12):
    """只取前 1KB，判断分片本身能不能拿到（等价于播放器拉首片）"""
    h = dict(headers)
    h["Range"] = "bytes=0-1023"
    req = urllib.request.Request(url, headers=h)
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read(2048)
            return resp.status, len(data), int((time.time() - started) * 1000), None
    except urllib.error.HTTPError as e:
        return e.code, 0, 0, "HTTP %s" % e.code
    except Exception as e:  # noqa: BLE001
        return 0, 0, 0, "%s: %s" % (type(e).__name__, e)


# ---------- m3u8 解析 ----------

def is_master(text):
    return "#EXT-X-STREAM-INF" in text


def parse_master(text, base_url):
    """返回 [(bandwidth, resolution, abs_url), ...]，按带宽降序"""
    out = []
    lines = [ln.strip() for ln in text.splitlines()]
    for i, ln in enumerate(lines):
        if not ln.startswith("#EXT-X-STREAM-INF"):
            continue
        bw = 0
        res = ""
        m = re.search(r"BANDWIDTH=(\d+)", ln)
        if m:
            bw = int(m.group(1))
        m = re.search(r"RESOLUTION=([0-9x]+)", ln)
        if m:
            res = m.group(1)
        for j in range(i + 1, len(lines)):
            nxt = lines[j]
            if not nxt or nxt.startswith("#"):
                continue
            out.append((bw, res, urllib.parse.urljoin(base_url, nxt)))
            break
    out.sort(key=lambda x: x[0], reverse=True)
    return out


def parse_media(text, base_url):
    segs, keys, dur_total = [], [], 0.0
    for ln in text.splitlines():
        ln = ln.strip()
        if ln.startswith("#EXT-X-KEY"):
            keys.append(ln)
        elif ln.startswith("#EXTINF:"):
            try:
                dur_total += float(ln.split(":", 1)[1].split(",")[0])
            except ValueError:
                pass
        elif ln and not ln.startswith("#"):
            segs.append(urllib.parse.urljoin(base_url, ln))
    return segs, keys, dur_total, "#EXT-X-ENDLIST" in text


def absolutize(text, base_url):
    """把 playlist 里所有相对 URI 改成绝对 URI（去广告落地到本地时必需）"""
    lines = []
    for ln in text.splitlines():
        s = ln.strip()
        if not s:
            continue
        if s.startswith("#"):
            # 属性里的 URI="..." 也要绝对化（EXT-X-MEDIA / EXT-X-KEY / EXT-X-MAP）
            def repl(m):
                return 'URI="%s"' % urllib.parse.urljoin(base_url, m.group(1))
            lines.append(re.sub(r'URI="([^"]+)"', repl, s))
        else:
            lines.append(urllib.parse.urljoin(base_url, s))
    return "\n".join(lines) + "\n"


# ---------- 主流程 ----------

def main():
    ap = argparse.ArgumentParser(description="HLS 源站 header 校验与可播性探测")
    ap.add_argument("--url", required=True, help="m3u8 地址")
    ap.add_argument("--referer", default="", help="Referer")
    ap.add_argument("--cookie", default="", help="Cookie 整串")
    ap.add_argument("--ua", default="", help="User-Agent")
    ap.add_argument("--emit-local", default="", help="把清洗后的 playlist 写到该路径")
    ap.add_argument("--out", default="", help="把 Markdown 报告写到该路径")
    args = ap.parse_args()

    hdr = build_headers(args.referer or None, args.cookie or None, args.ua or None)
    bare = build_headers(None, None, None)  # 不带任何自定义 header

    rep = []
    def w(s=""):
        print(s)
        rep.append(s)

    w("# HLS 探测报告")
    w()
    w("- 时间：%s" % time.strftime("%Y-%m-%d %H:%M:%S"))
    w("- 地址：`%s`" % args.url)
    w("- 携带：%s" % (", ".join(k for k, v in
        [("Referer", args.referer), ("Cookie", args.cookie), ("UA", args.ua)] if v) or "无（仅默认 UA）"))
    w()

    # 1. 裸请求 vs 带 header
    w("## 1. 源站是否校验 header")
    w()
    w("| 请求方式 | HTTP | 耗时 | 结果 |")
    w("|---|---|---|---|")
    s0, body0, final0, ms0, err0 = fetch(args.url, bare)
    w("| 裸请求（无 Referer/Cookie） | %s | %sms | %s |" % (s0 or "-", ms0, err0 or "OK"))
    s1, body1, final1, ms1, err1 = fetch(args.url, hdr)
    w("| 带自定义 header | %s | %sms | %s |" % (s1 or "-", ms1, err1 or "OK"))
    w()

    if err0 and not err1:
        verdict1 = "源站**强校验** header：裸请求 %s，带 header 才通。→ 真机必须验证 header 是否透传到**分片**请求" % err0
    elif not err0 and not err1:
        verdict1 = "源站**不校验** header：裸请求即可拿到 playlist。→ R1 风险降级，真机只需验证 HLS 本身"
    elif err0 and err1:
        verdict1 = "两种方式都失败（%s / %s）：地址失效或需要登录态，换一条线路再测" % (err0, err1)
    else:
        verdict1 = "裸请求通、带 header 反而不通：header 可能触发防盗链策略，按带 header 的结果继续"
    w("> 结论：%s" % verdict1)
    w()

    if err1:
        w("playlist 拉取失败，后续步骤跳过。")
        emit(rep, args.out)
        return 2

    text = body1
    base = final1

    # 2. 结构
    w("## 2. 播放列表结构")
    w()
    master = is_master(text)
    if master:
        variants = parse_master(text, base)
        w("- 类型：**master（多码率）**，%d 条子流" % len(variants))
        for bw, res, u in variants:
            w("  - %s kbps %s `%s`" % (int(bw / 1000), res or "-", u))
        w()
        if not variants:
            w("master 里没解析出子流，终止。")
            emit(rep, args.out)
            return 2
        target = variants[0][2]
        s2, text, base, ms2, err2 = fetch(target, hdr)
        w("- 取最高码率子流：HTTP %s，%sms，%d 字节" % (s2 or "-", ms2, len(text)))
        w()
        if err2:
            w("子流拉取失败：%s" % err2)
            emit(rep, args.out)
            return 2
    else:
        w("- 类型：**media（单码率）**")
        w()

    segs, keys, dur, has_end = parse_media(text, base)
    w("## 3. 分片与可播性")
    w()
    w("| 指标 | 值 |")
    w("|---|---|")
    w("| 分片数 | %d |" % len(segs))
    w("| 总时长 | %.1f 秒 |" % dur)
    w("| 是否点播（有 ENDLIST） | %s |" % ("是" if has_end else "否（直播/滚动列表）"))
    w("| 加密 | %s |" % ("是，%d 条 EXT-X-KEY" % len(keys) if keys else "否"))
    w()

    if keys:
        w("> 加密流：去广告改写后仍需保留 KEY 行，且 KEY 的 URI 要绝对化；AVPlayer 对 AES-128 支持需单独验证。")
        w()

    if not segs:
        w("没解析到分片，无法继续。")
        emit(rep, args.out)
        return 2

    probe_idx = sorted(set([0, len(segs) // 2, len(segs) - 1]))
    w("| 位置 | 分片 | 裸请求 | 带 header | 首包耗时 |")
    w("|---|---|---|---|---|")
    seg_fail_bare = 0
    seg_fail_hdr = 0
    for i in probe_idx:
        u = segs[i]
        b0, n0, t0, e0 = probe_segment(u, bare)
        b1, n1, t1, e1 = probe_segment(u, hdr)
        if e0:
            seg_fail_bare += 1
        if e1:
            seg_fail_hdr += 1
        short = u.split("?")[0].split("/")[-1]
        w("| %s | `%s` | %s | %s | %sms |" % (
            "#%d" % i, short[:42], (b0 or e0 or "-"), (b1 or e1 or "-"), t1))
    w()

    if seg_fail_hdr == 0 and seg_fail_bare == 0:
        verdict2 = "分片**不校验** header，任意方式可取。→ 去广告落地本地方案成立（R2 上游无障碍）"
    elif seg_fail_bare > 0 and seg_fail_hdr == 0:
        verdict2 = "分片**校验** header：裸请求 %d/%d 失败，带 header 全通。→ AVPlayer 必须能把 header 带到分片请求，这是 R1 的生死线" % (seg_fail_bare, len(probe_idx))
    elif seg_fail_hdr > 0:
        verdict2 = "带 header 仍有 %d/%d 分片失败：该源可能绑 IP / 有时效签名（expires），换线路或刷新地址再测" % (seg_fail_hdr, len(probe_idx))
    else:
        verdict2 = "结果混合，需人工判断"
    w("> 结论：%s" % verdict2)
    w()

    # 4. 本地化样本
    if args.emit_local:
        local_text = absolutize(text, base)
        with open(args.emit_local, "w", encoding="utf-8") as f:
            f.write(local_text)
        w("## 4. 本地化样本（给 R2 用）")
        w()
        w("已写出：`%s`（%d 字节）" % (os.path.abspath(args.emit_local), len(local_text.encode("utf-8"))))
        w()
        w("这个文件里的分片已改为绝对 URL、去掉了注释里的相对路径问题。把它放进 App 的 `filesDir`，")
        w("用 `file://` 播放，就能单独验证「AVPlayer 认不认本地 playlist + 网络分片」这一件事。")
        w()

    # 5. 结论矩阵
    w("## 5. 给真机验证的输入")
    w()
    w("| 项 | 值 |")
    w("|---|---|")
    w("| 源站校验 header | %s |" % ("是" if err0 else "否"))
    w("| 分片校验 header | %s |" % ("是" if seg_fail_bare > 0 else "否"))
    w("| 点播/直播 | %s |" % ("点播" if has_end else "直播"))
    w("| 加密 | %s |" % ("是" if keys else "否"))
    w("| 建议真机重点看 | %s |" % (
        "header 是否透传到分片（否则黑屏）" if seg_fail_bare > 0
        else "HLS 解码与首帧耗时"))
    w()

    emit(rep, args.out)
    return 0 if seg_fail_hdr == 0 else 1


def emit(rep, out_path):
    if out_path:
        with open(out_path, "w", encoding="utf-8") as f:
            f.write("\n".join(rep) + "\n")
        print("\n[已写入] %s" % os.path.abspath(out_path))


if __name__ == "__main__":
    sys.exit(main())
