# 链接下载

Atoll 插件适配层，调用两个本机 sidecar。当前接入“视频 + Mega 公开分享 + 百度/夸克网盘分享（需登录）”：

- `service/pan-engine.exe`：网盘分享引擎。已接入 Mega 公开分享，以及百度网盘/夸克网盘的分享打开、子目录浏览、二维码登录与文件/文件夹队列下载；百度/夸克已完成扫码登录后的真实下载验证（百度大文件转存回退需账号有余量）。123云盘、磁力、Telegram 未接入页面或命令。
- `service/link-core.exe`：上游视频解析/下载核心的无头构建。
- `service/ffmpeg/`（可选）：完整包可随附 gpl-shared 构建的 `ffmpeg.exe`、`ffprobe.exe` 和运行库；`0.2.0` npm 候选包不分发该目录，后续改为首次按 SHA-256 下载到插件数据目录。`ffmpeg-runtime.mjs` 提供安装器和校验逻辑（断点续传校验 `Content-Range`、有限重试、安装锁心跳与过期接管），backend 提供 `linkdown.runtimeStatus` / `linkdown.runtimeInstall`，页面显示状态和进度，link-core 接受 `--ffmpeg-dir`。
- 设置视图：内嵌在 `page.html`，由 `settings.js` 控制显隐；通用、B 站、网盘账号（百度/夸克扫码登录）和高级设置通过 backend 持久化到插件数据目录，支持自动分文件夹、封面/字幕/弹幕保存及 B 站弹幕烧录。
- 输入区：主操作（识别 / 解析 / 粘贴）、下载目录、快捷入口分区；支持从剪贴板一键粘贴，并统一空输入 / 加载中 / 失败提示。
- 错误提示：解析失败按登录 / 不可用 / 网络 / 地区归类显示；任务失败可点「重试」，队列条目同样显示归类标签。
- 浏览器 Cookie：`从浏览器读取 Cookie` 支持 Edge/Chrome/Firefox 等；读取 Firefox/Opera Cookie 时临时使用真实 `%APPDATA%`（不改变插件数据目录隔离）。
- 网盘分享：Mega、百度网盘、夸克网盘链接识别与打开；显示下载前登录提示，支持进入子目录浏览、勾选文件或整个文件夹（文件夹按原目录结构递归加入队列）；百度/夸克在设置页用官方 App 扫码登录，凭证加密保存在插件数据目录。
- 下载队列：B 站合集/分P、我的收藏夹/稍后再看、B 站列表来源和 YouTube 频道/播放列表选集后可 1–4 路并发下载（默认 1），支持单集暂停/取消、全局暂停/继续、断点续传与失败批量重试；下载记录持久化并支持筛选、打开文件、多选批量删除、清空或重新下载；记住上次清晰度偏好。

## 首版范围

- 已接入：通用视频解析/清晰度下载；B站合集/分P、我的收藏夹/稍后再看、收藏夹/UP主主页/系列列表选集、YouTube 频道（Videos/Shorts/Streams/Playlists）与播放列表选集；Mega 公开分享文件下载；百度网盘、夸克网盘分享目录浏览、文件与整个文件夹下载（需在设置页扫码登录）。
- 未接入或未验收：123云盘、图文帖、Telegram、磁力/种子文件选择；百度非会员大文件的临时转存回退已实现，但当前测试账号剩余空间为 0 MB，成功样本需在有余量的账号上复测。

适配层、页面和测试使用 MIT；sidecar 保留上游 GPL-3.0 许可，发行包内附
`licenses/linkdown-gpl.txt`、`licenses/ffmpeg-gpl.txt` 和对应源码说明。

构建与开发步骤见 `tools/README.md`，上游锁定见 `UPSTREAM.md`，ffmpeg 分离方案见仓库根目录的 `docs/design/ffmpeg-runtime.md`。
