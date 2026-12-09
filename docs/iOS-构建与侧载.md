# iOS 构建与侧载说明

## 一、为什么用 GitHub Actions 编译

这套工程在 Linux 上开发，**Linux 没有 Xcode，不出不了 iOS 包**。所以 iOS 包由 GitHub 的 macOS 机器编译：

```
.github/workflows/ios-build.yml   →  macos-15-intel（x64）+ Xcode 16.4
                                  →  expo prebuild (ios)
                                  →  pod install
                                  →  xcodebuild archive（CODE_SIGNING_ALLOWED=NO）
                                  →  Payload/OrionTV.app 压成 .ipa
```

产出的是**未签名 IPA**：可以安装，但必须先用自己的 Apple ID 重签。这是侧载的常规做法，不是缺陷。

## 一点五、第一次启用（只需做一次）

工作流文件在仓库里放了两份：

| 位置 | 用途 |
|---|---|
| `ci/ios-build.yml` | 源文件（普通路径，任何人可提交） |
| `.github/workflows/ios-build.yml` | **真正生效的位置**，只有带 `workflow` 权限的令牌能写 |

当前自动化令牌只有 `repo` 权限，GitHub 明确拒绝写入 `.github/workflows/`（返回 403/404），所以这一步需要手动做一次：

1. 打开 <https://github.com/1240882294/orionTV/new/main?filename=.github/workflows/ios-build.yml>
2. 文件名确认为 `ios-build.yml`
3. 把 <https://raw.githubusercontent.com/1240882294/orionTV/main/ci/ios-build.yml> 的内容整段粘进去
4. Commit 到 `main`

之后 Actions 里就会出现 **Build iOS IPA (unsigned, sideload)**，可以反复手动触发。

> 或者在本机执行 `gh auth refresh -s workflow` 授权后，由自动化直接推送，省掉粘贴。

## 二、出包

### 方式 A：网页点一下

仓库 → **Actions** → 左侧 **Build iOS IPA (unsigned, sideload)** → **Run workflow**：

| 输入 | 说明 | 示例 |
|---|---|---|
| `version` | iOS 版本号，可带 `-test.N` | `4.0.0-test.1` |
| `version_code` | buildNumber，纯数字，必须递增 | `4001` |
| `publish` | 是否顺手创建 Release | 勾上 |

约 45~55 分钟（首次全量编译）。完成后：

- Actions 页面底部 Artifacts 下载 `OrionTV-iOS-unsigned`
- Release 页出现 `ios-v4.0.0-test.1`，标题带 `【iOS】`，标注「未签名 · 需侧载」

### 方式 B：命令行

```bash
gh workflow run ios-build.yml -R 1240882294/orionTV \
  -f version=4.0.0-test.1 -f version_code=4001 -f publish=true

gh run watch -R 1240882294/orionTV          # 看进度
gh run download -R 1240882294/orionTV       # 下产物
```


## 二点五、首个包实绩（2026-12-09）

| 项 | 值 |
|---|---|
| 工作流运行 | `48224966661`（成功） |
| 产物 | `OrionTV-iOS-4.0.0-test.1-unsigned.ipa` |
| 大小 | 10,791,994 B（约 10.3 MB） |
| MD5 | `4a817c841c29fe25bdacbafd87db2942` |
| 结构 | `Payload/OrionTV.app`，Mach-O arm64，`main.jsbundle` 为 Hermes 字节码（6.4 MB） |
| 版本 | `CFBundleShortVersionString 4.0.0` / `CFBundleVersion 4001` / `com.oriontv.ios` / 最低 iOS 13.4 |
| Release | `ios-v4.0.0-test.1`（Pre-release，标题带【iOS】） |

构建机选择说明：`macos-14` / `macos-latest` 在本账号会解析成 `macos-14-arm64-us-default`，直接报
「configuration is not supported」；`macos-13` / `macos-12` 标签已下线，任务会一直排队。
**只有 `macos-15-intel` 可用**，工作流已固定为该标签，不要改回去。

## 三、侧载安装（三选一）

> 前提：IPA 未签名，**不能**直接双击、不能丢进「文件」点开装。

### 1. Sideloadly（推荐，Windows / macOS 都能用）

1. 电脑装 [Sideloadly](https://sideloadly.io/)，同时装 iTunes（Windows）或直接用 macOS
2. iPhone 用数据线连电脑，信任此电脑
3. Sideloadly 里拖入 `OrionTV-iOS-4.0.0-test.1-unsigned.ipa`
4. Apple ID 填自己的（免费账号即可），点 Start
5. 首次安装后：iPhone → 设置 → 通用 → VPN 与设备管理 → 信任你的开发者证书
6. 打开 App

**免费 Apple ID 的限制**：签名 7 天过期，到期 App 打不开，重新用 Sideloadly 签一次即可（数据保留）。付费开发者账号（$99/年）为 1 年。

### 2. AltStore / SideStore（手机端自签，需电脑装一次 AltServer）

适合不想每次连电脑的人。AltStore 会在同一 Wi-Fi 下自动续签（7 天周期）。

### 3. TrollStore（仅特定系统版本）

仅支持 iOS 14.0–16.6.1 等特定版本，安装后永久有效、不过期。系统版本不符不要尝试。

## 四、安装后首次配置

1. 打开 App → 设置 → 接口配置 → 填 DecoTV 地址（`http://ip:端口`）与账号
2. 首页下拉刷新，确认分类有海报
3. 随便点一部片 → 选集 → 播放，确认能起播
4. 设置 → 关于，版本应显示 `4.0.0-test.1`

## 五、常见报错

| 现象 | 原因 | 处理 |
|---|---|---|
| Sideloadly 报 `Unable to install ... application-identifier` | 免费账号同时签的 App 超过 3 个 | 删掉一个旧的，或换账号 |
| 装完点开闪退 | 证书没信任 | 设置 → 通用 → VPN 与设备管理 → 信任 |
| 提示「App 不再可用」 | 7 天签名到期 | 重新侧载，数据不丢 |
| 首页一直转圈 | 服务器地址填错 / http 被拦 | 确认地址可在外网访问；App 已开启 ATS 允许 http |
| 播放黑屏但有声音 | HLS 编码不被 AVPlayer 支持（如 HEVC + 特殊封装） | 换线路；仍不行请反馈具体源 |
| 看不到「本地网络」授权弹窗 | 用了远程输入功能才需要 | 设置 → 隐私 → 本地网络 → 打开 OrionTV |

## 六、注意

- **不要在 iOS 上做自动更新**：`updateStore` 在 iOS 已改为「打开 Release 页」，因为系统不允许 App 自装 ipa。
- **bundle id 是 `com.oriontv.ios`**，与安卓包名 `com.oriontv` 无关；换 bundle id 会导致重签后变成两个 App。
- 每次改 bundle id 或证书，iOS 会当成新 App，**本地数据（播放记录、收藏）不迁移**。
