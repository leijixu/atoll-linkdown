# 上游与许可证

## link-downloader

- 仓库：https://github.com/MoyerZhang-Claude/link-downloader
- 版本：`v2.7.0`
- commit：`fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa`
- 许可证：GPL-3.0

本插件不改上游源码，按固定 tag 构建两个独立程序：

- `pan-engine.exe`：`pan/cmd/pan-engine`，用于网盘分享/队列。
- `link-core.exe`：用 PyInstaller 打包 `app/core.py` 等无头模块，PySide GUI 不进入包。

对应源码和构建脚本可从上述仓库 tag 与本目录的 `tools/` 取得。修改上游时必须
同步提供修改后的完整源码。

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
