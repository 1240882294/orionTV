# 播放能力验证（R1 / R2）· 三分钟接入

这个目录只做一件事：**在真机上确认鸿蒙 AVPlayer 能不能播我们的源**。
验证完就可以删，不进产品代码。

- `VerifyPage.ets` —— 单文件验证页，自带播放器、日志、四个用例
- `../tools/probe-hls.py` —— 电脑侧先跑的网络探测（可选，但强烈建议先跑）

---

## 一、为什么必须真机跑

`AVPlayer` 的核心不确定性不在 API 存不存在，而在两件事：

1. `createMediaSourceWithUrl(url, { Referer, Cookie })` 里设的 header，**会不会跟着分片请求一起发**
   （只对 playlist 生效的话，playlist 能拉、分片 403，表现就是黑屏）
2. 本地 `file://` 的 m3u8，能不能正常驱动网络分片

这两条只有真机能给答案。沙箱里没有 HarmonyOS SDK，也编不出 hap，所以这一步只能你跑。

---

## 二、接入（路径 A：新建空工程，最稳）

1. DevEco Studio → **New Project → Empty Ability**（API 12 及以上，Stage 模型）
2. 把 `VerifyPage.ets` 的内容**整份复制**，覆盖 `entry/src/main/ets/pages/Index.ets`
   - 文件里的 `@Entry struct VerifyPage` 不要求和文件名同名，直接覆盖即可
3. 打开 `entry/src/main/module.json5`，在 `requestPermissions` 里加一条：

```json5
{
  "name": "ohos.permission.INTERNET"
}
```

4. 右上角 **Signing Configs → Automatically generate signature**（需要登录华为账号）
5. 手机连上（或模拟器），点 **Run**

> 路径 B（可选）：塞进现有 `harmony/app/harmony` 骨架。
> 把本文件放到 `entry/src/main/ets/pages/Verify.ets`，`main_pages.json` 的 `src` 改成
> `["pages/Verify"]`，再把 `EntryAbility.ets` 的 `getPagePath()` 返回 `'pages/Verify'`。
> 验证完记得改回去，否则 RN 容器起不来。

---

## 三、跑之前：先在电脑上探一次（强烈建议）

```bash
python3 tools/probe-hls.py \
  --url "你的线路.m3u8" \
  --referer "https://站点首页/" \
  --cookie "k=v" \
  --emit-local ./local-test.m3u8 \
  --out ./probe-report.md
```

它会告诉你三件事，直接决定真机上该重点看什么：

| 探测结果 | 真机验证重点 |
|---|---|
| 裸请求就能拿到 playlist 和分片 | header 不影响，重点看**解码和首帧** |
| playlist 要 header，分片不要 | 风险不大，`createMediaSourceWithUrl` 够用 |
| **分片也要 header** | **生死线**：header 必须透传到分片，否则全部黑屏 |
| 分片 403 且带 header 也 403 | 源绑 IP 或签名过期，换线路，别在这条上耗 |

`--emit-local` 产出的 `local-test.m3u8` 就是 R2 的测试样本：分片已绝对化，粘进 App 里的文本框即可。

---

## 四、四个用例怎么点

| 顺序 | 按钮 | 目的 | 通过标准 |
|---|---|---|---|
| 0 | 填入公开测试流 → R1-1 直连 | 先证明播放器本身没毛病 | 出画面、首帧 < 3s |
| 1 | R1-1 直连（你的源） | 源站不校验 header 时能否直出 | 有画面 |
| 2 | R1-2 带 header（填 Referer / Cookie） | 校验型源能否过 | 有画面，且日志里 403 消失 |
| 3 | R2 写本地并播放 | 去广告方案是否成立 | 有画面 |

每个用例跑完，把结果卡上的 **阶段 / 首帧 / 分辨率 / 时长 / 错误** 记下来，填进
`docs/鸿蒙移植-进度台账.md` 的「R1/R2 验证记录」表。

---

## 五、怎么看失败

| 现象 | 说明 | 下一步 |
|---|---|---|
| 有声音没画面 | `surfaceId` 没设上，或 XComponent 在 Scroll 里被裁 | 先跑用例 0 排除；仍不行把 XComponent 移出 Scroll |
| `code=5400103` 类 IO 错误 | 网络/地址问题，或 header 没到分片 | 对比探测脚本的分片结果 |
| `prepared` 了但一直不 `playing` | 分片拉不动，典型 header 未透传 | 这条源暂时判 FAIL，换源再验 |
| 本地 m3u8 报错 | AVPlayer 不认 `file://` 的 HLS | 去广告改为起本地 HTTP 服务（+3 天，见台账 R2 备选） |
| 首次 `prepare` 就 error | 编码不支持（H.265 / 特殊封装） | 记录 code，作为源筛选条件 |

---

## 六、验证完要回填的五个数

1. R1-1 直连：通过 / 失败，首帧 ms
2. R1-2 带 header：通过 / 失败，首帧 ms，错误码
3. R2 本地 playlist：通过 / 失败
4. 是否出现「有声音无画面」
5. 失败时的 `BusinessError.code`

这五个数决定后面 8 周的计划要不要改，别只记「能播/不能播」。
