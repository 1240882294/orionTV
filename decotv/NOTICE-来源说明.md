# 来源与许可说明

本目录是 **DecoTV v1.5.0** 的源码副本，用于自建镜像，未做任何代码修改。

| 项 | 值 |
|---|---|
| 上游仓库 | https://github.com/Decohererk/DecoTV |
| 版本 | v1.5.0（tag `v1.5.0`，commit `ad0a98b163b2ac2264431d0652f8b900dc66920d`） |
| 拉取日期 | 2026-12-11 |
| 原始许可证 | **CC BY-NC-SA 4.0**（Attribution-NonCommercial-ShareAlike 4.0 International），见同目录 `LICENSE`，未做改动 |
| 上游描述 | 基于最新版 LunaTV 二次开发的开箱即用、跨平台影视聚合播放站【原 KatelyaTV】 |

## 许可要点（CC BY-NC-SA 4.0）

- **署名**：再分发必须保留原作者署名与本说明，不得移除 `LICENSE`。
- **非商业**：不得用于商业目的（包括带广告、付费、导流变现的公开服务）。
- **相同方式共享**：修改后的分发必须沿用 CC BY-NC-SA 4.0。

## 与上游的差异

仅为部署需要新增了两个文件，未改动任何上游源码：

- `docker-compose.yml` —— 仅把镜像地址换成自建镜像 `ghcr.io/1240882294/decotv:latest`，其余（卷、端口、环境变量）与上游部署示例一致。
- `NOTICE-来源说明.md` —— 本文件。

`.github/workflows/decotv-image.yml`（在仓库根目录）负责构建并推送镜像。
