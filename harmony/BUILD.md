# 鸿蒙端构建、签名与侧载

> 适用版本：`2.1.2-harmony.34`（versionCode `10035`）
> 产物：`OrionTV-Harmony-2.1.2.34-signed.hap`（约 22 MB）

---

## 一、环境要求

| 项 | 版本 / 说明 |
|---|---|
| DevEco Studio | 5.0 及以上（自带 hvigor、ohpm、hdc） |
| HarmonyOS SDK | API 12（`5.0.0(12)`）起，工程默认 compatible/target 均为 12 |
| Node.js | 18 / 20 LTS |
| 手机系统 | HarmonyOS NEXT 5.0 及以上 |

> `compatibleSdkVersion` 高于手机系统版本时 hap 装不上，会报版本不兼容。改版本要同时改
> `harmony/build-profile.json5` 里的 `compatibleSdkVersion` 与 `products[].targetSdkVersion`。

| 手机系统 | 写法 |
|---|---|
| HarmonyOS 5.0 | `'5.0.0(12)'` ← 当前默认 |
| HarmonyOS 5.0.5 | `'5.0.5(17)'` |
| HarmonyOS 6.0 | `'6.0.0(20)'` 或 `'26.0.0(26)'` |

## 二、构建

```bash
cd harmony/app
npm install                 # RN 依赖
npm run precheck            # 导入检查（防止引用不存在的模块，可选）
npm run bundle              # 产出 harmony/entry/src/main/resources/rawfile/hermes_bundle.hbc
```

`npm run bundle` 用 `react-native bundle-harmony` 打离线包，`--dev false --minify true`。
**只要改了 `src/**` 就必须重跑**，否则装到手机上还是旧代码。

然后用 DevEco 打开 `harmony/app/harmony`（原生工程在这一层，不是外层 `app`），等 Sync 完成
（首次会拉 `@rnoh/react-native-openharmony`，约 300 MB），再 `Build → Build Hap(s)`。

命令行构建：

```bash
cd harmony/app/harmony
hvigorw assembleHap --mode module -p product=default -p buildMode=release
```

产物在 `entry/build/default/outputs/default/entry-default-signed.hap`（已配签名时）或
`entry-default-unsigned.hap`。

## 三、签名（必读）

鸿蒙安装 hap 会校验证书链，**没有有效签名装不上**。三种情况：

### 3.1 DevEco 自动签名（推荐，真机可用）

1. `File → Project Structure → Signing Configs`
2. 勾选 **Automatically generate signature**，登录华为账号
3. 首次会自动申请调试证书 + 生成 `build-profile.json5` 的 `signingConfigs` 段

这样签出来的包带你的调试证书，能直接装到自己账号下已注册的设备。

### 3.2 命令行签名（已有证书）

用 OpenHarmony SDK 自带的 `hap-sign-tool.jar`：

```bash
LIB=$DEVECO_SDK/sdk/default/openharmony/toolchains/lib

# 1) 签 profile
java -jar $LIB/hap-sign-tool.jar sign-profile \
  -keyAlias "your alias" -signAlg SHA256withECDSA -mode localSign \
  -profileCertFile your-profile-cert.pem \
  -inFile profile.json -keystoreFile your.p12 \
  -outFile profile.p7b -keyPwd *** -keystorePwd ***

# 2) 签 hap
java -jar $LIB/hap-sign-tool.jar sign-app \
  -keyAlias "your alias" -signAlg SHA256withECDSA -mode localSign \
  -appCertFile your-app-cert.pem -profileFile profile.p7b \
  -inFile entry-default-unsigned.hap -keystoreFile your.p12 \
  -outFile OrionTV-Harmony-2.1.2.34-signed.hap -keyPwd *** -keystorePwd ***

# 3) 校验
java -jar $LIB/hap-sign-tool.jar verify-app \
  -inFile OrionTV-Harmony-2.1.2.34-signed.hap \
  -outCertChain verify.cer -outProfile verify.p7b
```

看到 `verify-app success` 即签名有效。

> Release 里分发的 hap 就是走第 3.2 条、用 **OpenHarmony 社区证书**签的。这类证书不在
> HarmonyOS 真机的信任链里，直接 `hdc install` 通常报 `9568289 / signature verify failed`。
> 想装到自己手机上，请改用 3.1 自动签名重签一遍 —— 这就是「自签侧载」。

### 3.3 改版本号

两处必须同步，否则关于页与安装器显示不一致：

- `app/src/constants/version.ts` → `APP_VERSION` / `APP_BUILD`
- `harmony/AppScope/app.json5` → `versionName` / `versionCode`（每次 +1）

## 四、侧载安装

```bash
hdc list targets                          # 确认设备已连
hdc install -r OrionTV-Harmony-2.1.2.34-signed.hap
hdc shell aa start -a EntryAbility -b com.oriontv.harmony
```

看到 `install bundle successfully` 即成功。卸载：`hdc uninstall com.oriontv.harmony`。

手机侧准备：设置 → 关于本机 → 连点「版本号」7 次进开发者模式 → 系统和更新 → 开发者选项 →
打开「USB 调试」。

## 五、报错对照

| 报错 | 原因 | 处理 |
|---|---|---|
| `signingConfig 'default' not found` | 工程没配签名 | 走 3.1 自动签名 |
| `9568289` / `signature verify failed` | 包是社区证书或证书与设备不匹配 | 用自己账号重签（3.1） |
| `9568322` / `device not in profile` | 调试证书没登记这台设备 | 自动签名会写入当前设备，重签即可 |
| `compatibleSdkVersion` 相关 / 找不到 API | 本机没装对应 SDK | 按第一节表格改版本号 |
| hvigor Sync 卡住 / 下载超时 | 网络 | 挂代理或换 ohpm 镜像 |
| 装上后白屏 | 忘了重打 hbc | 重跑 `npm run bundle` 再构建 |
| 播放黑屏但有声音 | 解码器不支持该编码 | 换线路，或反馈具体片源 |

## 六、出包自检

- [ ] `AppScope/app.json5` 的 versionName/versionCode 与 `version.ts` 一致
- [ ] `hermes_bundle.hbc` 时间戳晚于最后一次改 `src/**`
- [ ] `verify-app` 通过
- [ ] 装机后「诊断」页能读到版本号、RN 版本、日志路径
- [ ] 服务器页能登录并显示站点/存储模式
- [ ] 首页有海报、搜索能出结果、详情能起播
