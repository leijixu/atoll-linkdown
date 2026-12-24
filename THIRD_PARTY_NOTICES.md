# 第三方组件

本仓的 Atoll 适配层、页面和测试使用 MIT 许可；随包 sidecar 和 SDK 保留各自许可证与版权声明。

| 组件 | 固定版本／来源 | 许可与源码 |
| --- | --- | --- |
| link-downloader | `MoyerZhang-Claude/link-downloader` v2.7.0，commit `fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa`；`pan-engine.exe` 与无头 `link-core.exe` 由本仓构建脚本从该源码生成；`pan-engine` 应用了 [`0001-baidu-client-only-transfer.patch`](https://github.com/leijixu/atoll-linkdown/blob/main/plugins/linkdown/tools/patches/0001-baidu-client-only-transfer.patch)（回移上游 v2.9.5 的百度大文件转存回退） | [GPL-3.0 原文](licenses/linkdown-gpl.txt)；[基线源码](https://github.com/MoyerZhang-Claude/link-downloader/tree/v2.7.0)；构建与补丁见 `plugins/linkdown/tools/` |
| yt-dlp | 2026.11.23；link-core 的视频解析依赖 | [Unlicense 原文](licenses/yt-dlp.txt)；[源码](https://github.com/yt-dlp/yt-dlp) |
| yt-dlp-ejs | 0.8.0；YouTube JS 运行时依赖 | [源码与许可证](https://github.com/yt-dlp/ejs) |
| curl_cffi | 0.16.3；HTTP 指纹依赖 | [MIT 源码](https://github.com/lexiforest/curl_cffi) |
| FFmpeg | yt-dlp FFmpeg-Builds `win64 gpl-shared`，当前 runtime 构建 `N-129784-gdbae3e20a8-20261210`；`0.1.0` 完整包随附 `ffmpeg.exe`、`ffprobe.exe` 与 DLL，`0.2.0` 起 npm 包改为首次需要时按固定 SHA-256 下载 | [GPL-3.0 原文](licenses/ffmpeg-gpl.txt)；[构建来源](https://github.com/yt-dlp/FFmpeg-Builds)；当前构建对应源码、外部依赖缓存和工具链源码见 [`v0.2.1` Release](https://github.com/leijixu/atoll-linkdown/releases/tag/v0.2.1) 与 [`ffmpeg-source-info.json`](https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/ffmpeg-source-info.json) |
| Atoll Node／浏览器 SDK | `vendor/atoll-sdk/`；插件清单与页面桥接 | [MIT 原文](licenses/atoll-sdk.txt)；[Atoll](https://github.com/Fish-under-sea/Atoll) |
| Atoll shared/dock.css | `shared/dock.css`；沿用宿主页面基础样式 | [MIT 原文](licenses/atoll-sdk.txt)；[Atoll](https://github.com/Fish-under-sea/Atoll) |

`pan-engine.exe` 与 `link-core.exe` 为 GPL-3.0 上游的独立构建；适配层仍为 MIT。发行包另以 `SHA256SUMS.txt` 记录摘要。运行时不会自动附带个人账号、Cookie、订阅或密钥。
