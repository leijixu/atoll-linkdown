# 上游与许可证

## link-downloader

- 仓库：https://github.com/MoyerZhang-Claude/link-downloader
- 版本：`v2.7.0`
- commit：`fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa`
- 许可证：GPL-3.0

本插件按固定 tag 构建两个独立程序，并对 `pan-engine` 的百度适配层应用一个已随仓库提供的最小补丁：

- `pan-engine.exe`：`pan/cmd/pan-engine`，用于网盘分享/队列。
- `link-core.exe`：用 PyInstaller 打包 `app/core.py` 等无头模块，PySide GUI 不进入包。

补丁：

- [`tools/patches/0001-baidu-client-only-transfer.patch`](tools/patches/0001-baidu-client-only-transfer.patch)

该补丁回移了上游 `v2.9.5` 对百度 2026-12 新返回格式的处理：百度对非会员大文件不再返回网页直链，而是返回客户端专用加密串；补丁识别这种响应，改为临时转存到用户自己的百度网盘后再取下载地址，并在空间不足时给出可读错误。补丁还给同一账号的“额度检查 + 转存”加了串行锁，并提供临时副本统计和确认后的清理接口。补丁改 `pan/internal/provider/baidu/`（`download.go`、`transfer.go`、`diag.go`）、`pan/internal/core/accounts.go`、`pan/internal/queue/manager.go` 和 `pan/cmd/pan-engine/main.go`，不改变 `link-core`。

对应源码和构建脚本可从上述仓库 tag 与本目录的 `tools/` 取得。构建时 `build-pan-engine.ps1` 会自动把 `tools/patches/` 下的补丁应用到干净源码快照；修改上游时必须同步提供修改后的完整源码和补丁。

## 视频依赖

- yt-dlp：Unlicense，https://github.com/yt-dlp/yt-dlp
- yt-dlp-ejs：随 yt-dlp 生态使用，见包内许可证
- curl_cffi：MIT，https://github.com/lexiforest/curl_cffi
- PyInstaller：GPL-2.0-or-later with bootloader exception，仅用于构建

## ffmpeg

使用 yt-dlp FFmpeg-Builds 的 Windows x64 `gpl-shared` 构建：

https://github.com/yt-dlp/FFmpeg-Builds/releases

当前验收构建为 `N-129784-gdbae3e20a8-20261210`，只使用 `ffmpeg.exe`、
`ffprobe.exe` 和运行所需 DLL。`0.1.0` 完整包随附这些文件；`0.2.0` npm
候选包不分发 ffmpeg，后续改为从固定版本、固定 SHA-256 的运行时资产下载到插件
数据目录。

无论随包还是按需下载，分发 ffmpeg 二进制都必须同时满足 GPL-3.0 的许可证与对应
源码义务。只附许可证文本和上游链接不自动等于完成对应源码义务；公开发布前必须
提供精确构建对应的源码包，或提供符合许可证的书面要约。许可证原文见
`licenses/ffmpeg-gpl.txt`，来源登记见 `THIRD_PARTY_NOTICES.md`。
