# OrionTV 鸿蒙端（HarmonyOS NEXT）

> **状态：测试版（Beta）** · 版本 `2.1.2-harmony.34`（versionCode `10035`）· 2026-11-30
>
> ⚠️ 鸿蒙端未上架应用市场，**只能自签侧载**。仓库 Release 里的 `.hap` 使用 OpenHarmony 社区
> 证书签名，装到真机上大概率被系统拒装，请按 [BUILD.md](./BUILD.md) 用你自己的华为账号重新签名
> 后再安装。功能、UI、播放内核仍在迭代，遇到问题请提 Issue 并附日志。

用 React Native for OpenHarmony 把 OrionTV 的手机端能力搬到鸿蒙上：ArkTS 外壳 + RN 业务层 +
原生 `AVPlayer` 播放内核，离线打包 `hermes_bundle.hbc`，装机即用，不依赖 Metro。

---

## 一、现在能做什么

| 模块 | 状态 | 说明 |
|---|---|---|
| 服务器接入 | ✅ | 地址 → 账号密码 → 站点/存储模式展示 → 连接诊断（DNS/端口/登录逐项打点） |
| 首页 | ✅ | 继续观看、最近更新、分类横滑，海报墙 |
| 搜索 | ✅ | 按片名合并多站点结果，一部片一张海报，角标显示总集数 + 年份 |
| 详情 | ✅ | 简介、演员、线路列表；进页面静默测速，自动选最优线路起播 |
| 播放 | ✅ | 原生 `AVPlayer` + `XComponent`，HLS/MP4，支持 seek、倍速、选集、断点续播 |
| 收藏 / 历史 | ✅ | 本地持久化，与服务器侧进度对齐 |
| 播放列表 | ✅ | m3u 导入与切换 |
| 日志与诊断 | ✅ | 环形缓冲 + 原生落盘 + 剪贴板导出，`ErrorUtils` 全局兜底 |

## 二、与 Android 端的差距（未对齐项）

| 能力 | 现状 |
|---|---|
| 独立登录弹窗 | 未做，登录收敛在「服务器」页内联表单 |
| 多账号同时在线 | 未做，单账号 + 401 静默重登 |
| 扫码遥控 / DLNA 投屏 | 未做 |
| 应用内更新 | 未做，需手动换包 |
| 音量手势、长按倍速 | 未做 |
| 切集黑屏 | 存在 1.5–2s 空档，待优化 |

## 三、装到手机上（自签侧载）

最短路径（DevEco 自动签名，推荐）：

1. DevEco Studio 打开 `harmony/app/harmony`（注意不是外层目录），等 Sync 完成
2. `File → Project Structure → Signing Configs` → 勾选 **Automatically generate signature**，登录华为账号
3. 手机进开发者模式（设置 → 关于本机 → 连点版本号）并打开 USB 调试
4. 顶部选 `entry` + 你的设备 → Run

命令行侧载：`hdc install -r OrionTV-Harmony-2.1.2.34-signed.hap`

完整环境要求、`compatibleSdkVersion` 对照、常见编译/安装报错，见 [BUILD.md](./BUILD.md)。

## 四、目录结构

```
harmony/
├── README.md                 # 本文件
├── BUILD.md                  # 构建、签名、侧载、报错对照
├── CHANGELOG.md              # 鸿蒙端修复记录
└── app/
    ├── index.js              # RN 入口
    ├── package.json          # RN 0.82.1 + RNOH 0.82.30
    ├── scripts/              # 构建前导入检查
    ├── src/                  # 业务层（TS/TSX）
    │   ├── pages/            # 首页 / 搜索 / 详情 / 收藏 / 历史 / 诊断
    │   ├── server/           # 服务器接入、会话、API
    │   ├── playlist/         # m3u 解析
    │   ├── native/           # 播放器与日志的 TurboModule 封装
    │   └── ui/               # 主题、卡片、错误边界
    └── harmony/              # ArkTS 原生工程（DevEco 打开这一层）
        ├── AppScope/         # 应用名、图标、versionName/versionCode
        └── entry/src/main/
            ├── ets/          # EntryAbility、RN 容器、播放器页面、诊断桥
            ├── cpp/          # RNOH 原生胶水
            └── resources/    # 图标、字体、离线 hbc
```

## 五、版本对应

| 版本 | 主要变化 |
|---|---|
| `2.1.2-harmony.34` | 搜索按片合并、详情页线路收窄、静默预跑测速、连点防抖 |
| `2.1.2-harmony.33` | 重绘桌面图标（深蓝渐变 + 播放三角）、设置页用户卡片 |
| `2.1.2-harmony.32` | 会话静默重登（401 自动重放一次）、退出登录保留账号名 |
| `2.1.2-harmony.31` | 下载式测速替换延迟探测（XHR 采样 384KB 即中断） |
| `2.1.2-harmony.30` | 海报集数角标（反查搜索接口，缓存 7 天） |

逐条明细见 [CHANGELOG.md](./CHANGELOG.md)。

## 六、说明

- 本工程是个人自用改造，播放内容来自用户自行配置的第三方源，仓库不提供、不存储任何影片资源。
- 鸿蒙端与 Android 端共享同一套服务端接口，服务端需自行部署。
- 二次分发请保留本说明与 [BUILD.md](./BUILD.md) 中的签名警示，避免他人误以为可直接安装。
