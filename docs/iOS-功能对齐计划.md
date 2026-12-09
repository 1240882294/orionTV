# iOS 端功能对齐计划（对照安卓 3.0.18 / 2.1.8）

> 目标：iPhone / iPad 端功能与安卓手机端 **2.1.8** 对齐。
> iOS 使用独立号段 **4.x**，与安卓手机 2.x、电视 3.x、鸿蒙 `2.1.2-harmony.N` 互不影响。
> 本文是执行清单，逐步勾选；每完成一批就出一个 `4.0.x-test.N`。

## 一、版本号与发布标注

| 端 | 号段 | 当前基线 | 测试版命名 | Release tag | 产物名 |
|---|---|---|---|---|---|
| 安卓手机 | 2.x（偶数） | 2.1.8 / 2033 | `2.1.9-test.1` | `phone-v2.1.9-test.1` | `OrionTV-Phone-…-arm64-v8a.apk` |
| 安卓电视 | 3.x（奇数） | 3.0.18 / 3035 | `3.0.19-test.1` | `tv-v3.0.19-test.1` | `OrionTV-TV-…-armeabi-v7a.apk` |
| **iOS** | **4.x** | **4.0.0-test.1 / 4001** | `4.0.0-test.N` | `ios-v4.0.0-test.N` | `OrionTV-iOS-…-unsigned.ipa` |
| 鸿蒙 | 2.1.2-harmony.N | harmony.35 / 10036 | 同左 | 本地 hap | `OrionTV-Harmony-…-signed.hap` |

规则：

1. iOS 的 `CFBundleShortVersionString` 只写 `4.0.0`（纯数字），`-test.N` 只存在于 JS 的 `BUILD_VERSION` 和 Release tag 里，因为 Xcode 不接受带后缀的版本号。
2. `buildNumber` 用 `4001` 起递增，必须大于上一次，否则覆盖安装会被拒。
3. 测试版 Release **一律勾 Pre-release**，标题加 `【iOS】` 前缀，正文首行写明「未签名 · 需侧载」。
4. 转正：`4.0.0-test.N` → `4.0.1`，tag `ios-v4.0.1`，产物 `OrionTV-iOS-4.0.1-unsigned.ipa`。
5. iOS 不写进 `version.json` 的 `phone`/`tv` 渠道，单独放 `channels.ios`，避免安卓用户读到 iOS 包。

## 二、阶段划分

### P0 · 能装能播（第一版必须）

| # | 功能 | 安卓实现 | iOS 方案 | 状态 |
|---|---|---|---|---|
| 1 | 服务器配置 / 账号登录 | `settingsStore` + AsyncStorage | 同代码，AsyncStorage 在 iOS 原生支持 | ✅ 代码复用 |
| 2 | 首页分类 + 豆瓣海报 | `/api/douban` | 同接口，无平台差异 | ✅ 代码复用 |
| 3 | 海报墙缓存 3 天 | `doubanCache.ts` 落 AsyncStorage | 同代码；iOS 沙盒路径不同但 AsyncStorage 抽象掉了 | ✅ 代码复用 |
| 4 | 搜索（多源聚合、按剧折叠） | `/api/search` | 同接口 | ✅ 代码复用 |
| 5 | 详情页（简介 / 演员 / 播放列表 / 播放源） | `app/detail.tsx` | 同代码，布局按手机分支 | ✅ 代码复用 |
| 6 | 播放（HLS、多线路、选集、续播） | `react-native-video` + ExoPlayer | 同库的 AVPlayer 后端，`react-native-video` iOS 原生支持 | ✅ 代码复用 |
| 7 | 最近播放 / 收藏 / 历史 | AsyncStorage | 同代码 | ✅ 代码复用 |
| 8 | 设置页全部卡片 | `app/settings.tsx` | 同代码；「视频缓存」卡片在 iOS 显示为不可用说明 | 🟡 需分平台文案 |
| 9 | 横竖屏切换、全屏 | `expo-screen-orientation` | iOS 支持 `OrientationLock`，需 Info.plist 允许四种方向（已配） | ✅ 已配 |

### P1 · 对齐差异项（第二批）

| # | 功能 | 安卓实现 | iOS 方案 | 状态 |
|---|---|---|---|---|
| 10 | 进度条缓存灰带 | `playableDurationMillis` | `AVPlayerItem.loadedTimeRanges` → 换算成秒，套用同一套 `cacheRanges` 合并逻辑 | ⬜ 待做 |
| 11 | 3 分钟预缓存 | `maxBufferMs 180000` | `AVPlayerItem.preferredForwardBufferDuration = 180`，`automaticallyWaitsToMinimizeStalling = false` | ⬜ 待做 |
| 12 | 线路测速 v2 | `sourceSpeedTest.ts` 分段下载 | `fetch` + Range 头，逻辑完全复用；iOS 的 `fetch` 支持 `Range` | ⬜ 待做（仅需替换 UA 注入） |
| 13 | 右上角实时网速 | 原生 `TrafficStats` 模块 | 用 `AVPlayerItem.accessLog().events.last.observedBitrate`（播放流速率），或 `NWPathMonitor` 统计本进程流量 | ⬜ 待做 |
| 14 | 广告过滤 | 正则清洗 m3u8 | 纯 JS，直接复用 | ✅ 代码复用 |
| 15 | 远程输入（手机当遥控器） | `tcpHttpServer` | 同库 iOS 支持，需用户允许「本地网络」权限（Info.plist 已加说明） | 🟡 需真机验证 |
| 16 | 检查更新 | 下载 APK 并拉起安装器 | **不能自装**：跳到 Release 页，提示用 Sideloadly 侧载（已在 `updateStore` 实现） | ✅ 已改 |
| 17 | AirPlay / 画中画 | 无 | iOS 原生能力，可在播放器开启 `allowsExternalPlayback` | ⬜ 可选 |

### P2 · 系统限制，暂不做

| # | 功能 | 为什么做不了 |
|---|---|---|
| 18 | 视频分片落盘缓存（100MB / 退出即清） | AVPlayer 没有 ExoPlayer `SimpleCache` 那种可指定目录、容量、LRU 的缓存 API。要做得自己实现 `AVAssetResourceLoaderDelegate` 拦截所有分片并落盘，工作量 3~5 天，且 HLS 加密流会失效。第一版不做，灰带只反映系统缓冲。 |
| 19 | 全设备实时流量 | iOS 没有公开的 per-UID 流量统计 API（`getifaddrs` 只能拿全机总量，且沙盒内受限）。只能算「本 App 播放流」的速率，够用但不是系统级数字。 |
| 20 | 后台静默更新 | iOS 不允许 App 自更新，侧载包 7 天过期是系统策略，无法绕过。 |

## 三、执行顺序（一步一步来）

- [x] **第 1 步**：搭 iOS 工程配置（bundle id、Info.plist、部署目标、独立号段），打通 CI 无签名编译
- [x] **第 2 步**：出第一个 `4.0.0-test.1` 未签名 IPA（10.3 MB，MD5 `4a817c84…2942`，Release `ios-v4.0.0-test.1`）
- [ ] **第 2.5 步**：真机侧载，跑通「配置服务器 → 首页 → 播放」，记录崩溃/白屏
- [ ] **第 3 步**：修 P0 里跑不通的项（预计集中在播放器手势、全屏、安全区）
- [ ] **第 4 步**：P1 第 10~12 项（灰带、预缓存、测速），出一版 `4.0.0-test.2`
- [ ] **第 5 步**：P1 第 13 项实时网速，出 `4.0.0-test.3`
- [ ] **第 6 步**：整体回归（搜索、收藏、续播、弱网），转正 `4.0.1`

## 四、验收口径

| 项 | 通过标准 |
|---|---|
| 安装 | Sideloadly 重签后能装上，图标名 `OrionTV`，不闪退 |
| 播放 | m3u8 起播 < 5s，切线路不黑屏，切集记忆进度 |
| 缓存灰带 | 拖动进度条能看到「已缓存 / 未缓存」两段颜色，且随缓冲增长 |
| 测速 | 同一线路连测 3 次，极差 < 30% |
| 海报墙 | 断网重开 App，首页仍显示上次的海报 |
| 更新 | 设置页点「检查更新」能弹出新版本，点下载会跳浏览器 |
