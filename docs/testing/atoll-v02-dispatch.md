# Atoll Linkdown 0.2 分发验证记录（2026-12-12）

本文件记录 v0.2 分发阶段实际做了什么、验证到什么程度、哪些结论**不能**从现有证据推出。

## 1. npm 样本包拆解

- 拉取 `@fish-under-sea/atoll-plugin-feishu@3.0.1`（49,111 B）与 `@fish-under-sea/atoll-plugin-clash@3.0.1`（27,446,601 B）。
- 结构：`*.atoll-plugin`（ZIP）+ `bin/install.mjs`（SHA-256 写死、`flag:'wx'` 复制）+ `package.json`（`type:module`、`bin`、`files`、`engines.node>=24`、`publishConfig.access=public`）。
- 详见 [`docs/design/npm-package-spec.md`](../design/npm-package-spec.md)。

## 2. 候选包（不含 ffmpeg）

旧形态（0.2.0 / 0.2.1-dev*）把插件解包成目录再放 `package.json`，与样本不符，已废弃。v0.2 起改用同一套 `tools/plugin-package.mjs` 装配：

| 制品 | 大小 | SHA-256 |
| --- | --- | --- |
| `atoll-plugin-linkdown-0.2.2.tgz`（构建产物） | 36,722,701 B | `ace43ee139784a1376cbaf4993b06da16e08e2d71474420b4e2fdc8b5bdee08a` |
| `atoll-plugin-linkdown-0.2.2.tgz`（npm 发布后下载） | 36,722,763 B | `26aaf9637711c4d921fa74ea24b7e318dd14f8b5eb48524a35026e3e443f68f7` |
| `linkdown.atoll-plugin`（包内） | 36,702,791 B | `7a661054b77d9d9d2575e65dc35a6c6e263f36a33e8f5017495479317daa7b9f` |

- npm 包 11 个文件、插件 ZIP 21 个条目、`plugin.json.files` 20 条。
- 低于 100 MB 上限；重复构建字节一致。
- 最终发布路线 C：`atoll-plugin-linkdown@0.2.2`（无 scope，账号 `pfmarin`）；npm 发布时会重新打包，所以发布 tarball 与构建器产物字节不同，包内插件 ZIP 哈希一致。
- `npm install <tarball>` 与 `npm install atoll-plugin-linkdown@0.2.2` 标准客户端均可装；`node node_modules/atoll-plugin-linkdown/bin/install.mjs --out <dir>` 成功复制并打印 SHA。
- `node tools/verify-release.mjs --npm-dist <dist>` 通过（`ffmpeg: runtime-on-demand`）。
- Windows `System.IO.Compression` 能直接读出该 ZIP（容器可移植性）。

## 3. 完整离线包（保留 GitHub Release 路径）

`tools/build-release.mjs` 改为复用同一装配模块、只多拷一层 `service/ffmpeg/`，并新增：

- `--release-url` 可显式指定目录直链，但必须匹配 `releases/download/v<version>/linkdown.atoll-plugin`（默认即该地址）；
- 构建即断言 ffmpeg 目录含 DLL 与 `LICENSE.txt`，不出“半个 runtime”；
- 产出 `release-build.json`（含 ffmpeg 字节数）。

| 制品 | 大小 | SHA-256 |
| --- | --- | --- |
| `linkdown.atoll-plugin`（0.2.2 完整包） | 116,791,679 B | `a9c033c0007cbe8e7a59a73d4a799508aab2920f1b71fcb13f6bda1efd91963a` |

其中 ffmpeg 目录 197,144,395 B；`verify-release.mjs --dist` 通过（`ffmpeg: bundled`）。**没有执行发布。**

## 4. ffmpeg runtime 首次按需下载 + 失败回退

实现（`plugins/linkdown/ffmpeg-runtime.mjs` 的 `createRuntimeAvailability` + `service.mjs`）：

- 只有“需要合并/转码的下载”才触发（`optionNeedsFfmpeg`：多流合并、`a+b` 选择器、`convert`）；
  解析、Mega 网盘下载、单流清晰度一律不触发。
- 触发条件同时满足“当前 state 不是 ready”；同一时刻只有一个下载任务（单飞），并发请求复用结果。
- 90 秒等待上限：超时只放弃等待，后台下载继续，`view().runtime.installing` 仍为 true。
- 失败回退：下载/SHA/解压/磁盘/锁任何一步失败 → 返回 `state=fallback`，不抛异常、不动已校验的旧 runtime；
  link-core 收到 `--no-ffmpeg`，对需要合并/转码的清晰度**明确拒绝**并给出可操作文案，
  而不是悄悄产出“视频一条 + 音频一条”。页面显示“已降级”说明。

单元测试（本地实测）：

- `node --test plugins\linkdown\ffmpeg-runtime.test.mjs plugins\linkdown\service.test.mjs plugins\linkdown\ffmpeg-availability.test.mjs` → **31/31 通过**
  （新增 `ffmpeg-availability.test.mjs`：跳过/已就绪不重复下载/首次安装/失败回退/安装后仍非 ready/超时不取消/并发单飞/不可用，
  以及真实安装器 + 真实 ZIP + SHA 的端到端首次安装、第二次不再请求）。
- `python plugins\linkdown\tools\test_link_core.py` → **12/12 通过**（含新增 `option_needs_ffmpeg` 用例）。
- 真实 `link_core.py`（上游 venv + 临时 `app` 桩，未改真实安装）：
  - 解析结果标出 `needsFfmpeg`：1080p 合并=True、720p 单流=False、FLAC=True；
  - `--no-ffmpeg` + 合并清晰度 → 退出 1，`download.needsFfmpeg=true` 与可操作中文错误；
  - `--no-ffmpeg` + FLAC 转码 → 同样拒绝；
  - 单流清晰度在 `--no-ffmpeg` 下通过门禁；带 `--ffmpeg-dir` 时门禁不触发。

**尚未验证**：在真实公共 Release 资产上完成一次 80 MB runtime 的下载→校验→安装（`v0.2.1` 资产未上传，之前实测为 HTTP 404）。

## 5. 隔离 home 的 Atoll 实机验收

环境：`ATOLL_HOME=G:\atoll-linkdown\.work\verify-home`、`ATOLL_APP_HOME=G:\atoll-linkdown\.work\verify-app`、
`ATOLL_PORT=47231`、`ATOLL_DEBUG=1`；真实 `C:\Users\李嘉轩\.atoll` 全程未参与。

已验证：

- 隔离实例启动，`GET /health` → `ok:true`、`pet` ready。
- 设置页「小工具 → 第三方插件」可打开、可切换视图、可输入包名并点「检索」。
- **宿主拒绝从页面直接调用插件管理命令**：`extension_thirdparty` 返回「插件管理仅允许本机设置窗口调用」，
  说明真实安装动作只能由设置窗口发出（安全边界符合预期）。
- 第三方页的检索**固定走公共 npm**（registry.npmjs.org ↔ registry.npmmirror.com），
  设置 `ATOLL_PLUGIN_NPM_REGISTRY` / `ATOLL_PLUGIN_NPM_MIRROR`（HTTP 或 HTTPS 均试过）**不影响**该通道；
  这两个变量是**官方插件**安装源。第三方通道要验证，必须先把包发到公共 npm 或 npmmirror。
- 发布后公共源现状（2026-12-12 20:10）：`atoll-plugin-linkdown@0.2.2` 已是 npmjs `latest`，npmmirror 已同步；
  旧 `0.0.0-stage` 仍在版本列表里，但 `dist-tags.latest` 指向 `0.2.2`，第三方页只读 `latest`。
- npmjs 搜索索引暂未收录（exact query 0 hit，返回 `@atollhq/*`）；npmmirror 搜索已命中 `0.2.2`。Atoll 第三方页依赖 npm 搜索，需等索引更新后再做精确/发现式检索。
- 检索可用性有隐患：Atoll 3.0.1 的检索把“发现式”应用到精确词上，输入 `atoll-plugin-linkdown`
  返回“共 316858 个结果，本页可用 0 个”，没有精确命中。发布后应同时验证 `@leijixu/atoll-plugin-linkdown`、
  `atoll-plugin-linkdown` 和发现式三条检索路径。
- 网络实测（本机直连、无系统代理）：npmjs 对 27.4 MB 的 clash tarball `HEAD` 约 5.0 s（200），npmmirror 约 0.36 s（200）。

**未完成**：第三方页「检索到候选包 → 确认 → 安装 → 启动 → 跑一次 Mega 验收」的实机全链路。
包已上线公共 npm；阻塞点变成 Atoll 全局单实例锁——隔离实例必须退出真实 Atoll，而真实 Atoll 承载 Magpie AI 服务，
主人已明确不能直接退出。等主人给出短暂停窗口后再补这一步，并记录 npmmirror/npmjs 首装耗时。

## 6. 事故与需要主人知道的事

1. 尝试“把 npm 缓存指向本地测试源”时，误删了本机 npm 缓存目录 `C:\Users\李嘉轩\AppData\Local\npm-cache\_cacache\index-v5`
   与 `content-v2\sha512\K4`，随后 `npm cache verify` 清空了整个 `content-v2`。
   影响：npm 缓存全空（约 1.9 GB），之后任何 `npm install` 都会重新下载；**没有**改动 npm 的全局配置、包、锁文件或任何已安装项目。
   已确认 npm 仍可正常工作。
2. 一次隔离 Atoll 启动带了 `ATOLL_HOME` 但漏了 `ATOLL_APP_HOME`，该实例只写了 `%LOCALAPPDATA%\Atoll\{data,state,webview}`
   （与真实实例共用的 WebView2 缓存目录），真实 `.atoll` 未变。之后严格的隔离实例单独建立，不再共用。
3. 隔离实例 317464 曾被 Windows 单实例逻辑吞掉（真实 Atoll 在跑时新实例自退），因此进程清单里它不在。

## 7. 2026-12-12 0.2.2 第三方页 E2E

测试实例使用 `G:\Atoll\Atoll.exe`，未覆盖 `ATOLL_HOME`/`ATOLL_APP_HOME`，读默认
`C:\Users\李嘉轩\.atoll`；`installed-plugins.json` 已提前备份到同目录
`installed-plugins.json.bak-20261212-204348`。

已通过：

- 精确检索 `atoll-plugin-linkdown`：约 10 s，返回 1 个可用结果，
  `atoll-plugin-linkdown@0.2.2`，发布者 `pfmarin`，更新 2026-12-12。
- 发现式检索 `atoll-plugin`：约 27 s，返回 2 个可用结果，包含 `0.2.2`。
- 安装确认框正常显示“安装第三方插件 atoll-plugin-linkdown@0.2.2？”。

安装失败：

- 确认后约 17 s 报 `这个 npm 包不是 Atoll 插件：缺少 plugin.json`。
- 根因在 Atoll 3.0.1 `plugin_thirdparty.rs::obtain`：第三方页把 npm tarball 解到
  `package/` 后，直接要求 `package/plugin.json` + `package/README.md`，并要求除
  `plugin.json` 外每个文件都列入 `plugin.json.files`；它不会解包嵌套的
  `.atoll-plugin` 单文件。官方 `@fish-under-sea/*` 样例是官方商店路径，不适用于第三方页。

修复：`0.2.3` 改为裸插件树（`package/plugin.json` + `README.md` + 资源，含
`package.json` 并列入 `plugin.json.files`，无嵌套 ZIP、无 `bin/install.mjs`）。

0.2.3 复测（2026-12-12 21:18）：

- 通过 Tauri `extension_thirdparty {action:'install', query:'atoll-plugin-linkdown@0.2.3', confirm:true}` 直接安装；
  默认 30 s 下载超时在约 42 s 失败，设置 `ATOLL_PLUGIN_DOWNLOAD_TIMEOUT_SECS=180` 后 23.4 s 成功。
- 安装登记 `leijixu.linkdown` 0.2.3，digest `59fe11f3…b36763`，插件进程运行中。
- Mega 公开文件 `MPV-VVCEasy-ArchLinux-x64.7z`：68,680,131 B，任务 `completed 100%`，
  落盘 `C:\Users\李嘉轩\Downloads\链接下载器\MPV-VVCEasy-ArchLinux-x64.7z`。
- npmmirror 在发布后仍缓存 0.2.2，Atoll 搜索仍显示 0.2.2；0.2.3 通过 npmjs 元数据/spec 安装验证。
- 测试实例已退出，主 Atoll 已重启；`/health` island/pet ready，Magpie 3.0.1 状态与切换前一致，
  linkdown 0.2.3 按主人批准保留安装。

## 8. 0.2.4 浏览器 Cookie 与平台测试

`0.2.4` 新增 `--cookies-from-browser`，link-core 走上游 `settings.cookie_mode='browser'`；
页面新增浏览器选择（Edge/Chrome/Firefox/Brave/Opera/Vivaldi/Chromium）。同时修复
`shared/dock.css` 把 radio 撑成全宽输入框导致的选中框错位。

平台测试（link-core 0.2.4，匿名）：

- 普通 B 站 `BV1GJ411x7h7`：8 个选项，1080/720/480/360。
- YouTube `dQw4w9WgXcQ`：14 个选项，2160/1440/1080/720/480/360/240/144。
- 直链 MP4：解析成功，2 个选项。
- Vimeo `76979871`：yt-dlp 报“web client only works when logged-in”，需要登录 Cookie。
- B 站番剧 `ep374530`：匿名/Edge 运行中只返回 preview 480P + MP3；yt-dlp 提示需要 premium + cookies。

浏览器 Cookie 限制：

- Edge/Chrome 正在运行时，yt-dlp 报 `Could not copy Chrome cookie database`，需要在解析前完全退出浏览器。
- Firefox 的 Cookie 库通常可读，但本机 Firefox 没有 B 站登录态时仍只有 480P。
- 即使读取到 Cookie，B 站会员番剧仍要求账号本身有 VIP。
- npm 0.2.4 tarball：`36,702,633 B`，SHA-256 `b29d10bd5fa3b58ff294c068a8b449d0b61c1a4165653171f0e2cd89cb3d2115`。

## 9. 0.2.5 B 站扫码登录

`0.2.5` 新增 link-core `--bili-login` / `--bili-status` / `--bili-logout`，页面新增扫码登录卡片；
登录 Cookie 写入 `python-appdata/VideoDownloader/bilibili.bin`，解析时由 `folder_cookies()` 自动加载。

实机（默认 `C:\Users\李嘉轩\.atoll`）：

- 0.2.5 安装成功，插件运行中，digest `3cd18ef1…e90646`。
- 扫码登录成功：`泪记叙`，`vip=True`（大会员）。
- `ep779775` 解析出 HDR 真彩 4K、SDR增强 4K、4K 超高清、1080P 高码率、1080P 高清、
  720P、480P、360P 和多条音频。
- 实际下载 1080P 高清（视频+音频合并）：
  `C:\Users\李嘉轩\Downloads\链接下载器\1 冒险的结束 [1080P高清].mp4`，`264,836,508 B`。
- 测试实例退出后主 Atoll 已恢复，Magpie 3.0.1 状态未变，linkdown 0.2.5 保留安装。

浏览器 Cookie 仍作为高级选项保留；Edge/Chrome 运行时读不到数据库，扫码登录不受此限制。

## 10. 0.2.6 界面修正

- B 站登录卡片改为状态行 + 「扫码登录」按钮；二维码区域默认隐藏，点击后才展开；扫码中提供「关闭二维码」。
- 高级浏览器 Cookie 的选择框与「保存」按钮同排，选择框自适应剩余宽度。
- 视频解析结果含 `locked` 且未登录 B 站时，显示部分清晰度需要登录的提示。
- 扫码登录 Cookie 与 0.2.5 共用，升级后无需重新扫码。
- npm 0.2.6 tarball：`36,890,495 B`，SHA-256 `595a427151506ba4e478f84ca3b9aeb45ec91d5f635a87a3bff7371dd3c36d90`。

0.2.6 的二维码隐藏和 Cookie 同行在真实 Atoll 页面中被宿主样式覆盖：`#bili-qr-wrap` 的
`display:flex` 压过 `.hidden`，通用 `.row` 也未能稳定保持横向排列。该版本保留，不再作为推荐版本。

## 11. 0.2.7 CSS 优先级修复

- `.hidden` 改为 `display:none !important`，覆盖二维码容器和图片的 ID 显示规则；二维码默认不占位，
  点击「扫码登录」后才展开。
- Cookie 行改为唯一 `#cookie-controls` flex 容器；`select` 使用 `flex:1 1 auto`，按钮
  `flex:0 0 auto`，不再依赖通用 `.row`。
- 静态渲染验证：初始态二维码区域不可见；扫码态二维码与「关闭二维码」正常；Cookie 选择框和
  「保存」按钮同一行。
- Node 33/33、Python 14/14；`verify-release --npm-dist`、tarball 安装结构断言和
  `npm publish --dry-run` 均通过。
- npm 0.2.7 tarball：`36,895,269 B`，SHA-256 `b220be4b0e61ec008418c3b446f333bb4e1c88c9838e10c5c61fbe245858eace`。

## 12. 0.2.8 设置页 MVP

- 插件清单改为两个页面：`main`（链接下载）与 `settings`（设置）。
- 通用设置：下载目录、文件名格式、编码偏好。
- B 站设置：扫码登录、登录状态、退出登录、浏览器 Cookie 备用来源。
- 高级设置：代理、每个文件连接数、分片下载线程、ffmpeg runtime 状态与下载。
- `link-core.exe` 新增 `--filename-template`、`--codec-preference`、`--connections`、
  `--fragment-threads`、`--proxy`；后端将设置校验后写入 `settings.json`。
- Node 35/35、Python 16/16；`npm install` tarball 结构断言、`verify-release --npm-dist` 和
  `npm publish --dry-run` 均通过。
- 解析冒烟：`BV1GJ411x7h7` 使用新参数正常返回清晰度列表。
- npm 0.2.8 tarball：`36,898,070 B`，SHA-256 `287da88214533c7312fb19fcc42de6641c5bbcbace15f09766a2aa059ceefc02`。

## 13. 0.2.9 设置页改回页内视图

- `0.2.8` 把设置注册成独立顶层页，Atoll 顶部出现「链接下载 / 设置」两个标签；「返回」只是切回主标签，
  不会关闭设置页。该交互不符合预期。
- `0.2.9` 只保留 `main` 顶层页；设置 DOM 内嵌到 `page.html`，`settings.js` 控制 `main-view` /
  `settings-view` 显隐。
- 页头「设置」与 B 站卡片「打开设置」进入页内设置；「返回」关闭设置并刷新主页面。
- 无头浏览器验证：初始 `main:true settings:false`；点击设置后 `main:false settings:true`；点击返回后
  `main:true settings:false`。
- Node 35/35、Python 16/16；`verify-release --npm-dist`、tarball 安装断言和 `npm publish --dry-run` 通过。
- npm 0.2.9 tarball：`36,898,183 B`，SHA-256 `a5a6f2b60835900279a430d17888e455b143a705e54763860637b946452c54c7`。

## 14. 0.3.0 选集队列与下载记录

- B 站多 P/合集：`link-core` 返回 `collection`，页面显示选集卡片，支持全选、清空和清晰度偏好。
- 顺序队列：多集逐个下载，支持取消、失败/取消重试；单集失败不阻塞后续。
- 下载记录：完成/失败视频写入 `history.json`，支持打开所在目录和重新下载/重试。
- 设置页：自动分文件夹、保存封面、封面写入视频、保存字幕、字幕语言。
- link-core 新增 `--prefer-res`、`--prefer-kind`、`--subfolder`、`--save-cover`、
  `--embed-cover`、`--save-subs`、`--sub-langs`。
- Node 39/39、Python 20/20；`BV1JGCQzMECs` 解析出 4 个分P；P1、P2 顺序音频下载成功；
  `--subfolder platform` 实际输出到 `out/B站/`。
- npm 0.3.0 tarball：`36,904,115 B`，SHA-256 `a3ac1dfd85e1048e6ba566c4379aa166ebbafff1608e33305cc2764d8ca96b0f`。

## 15. 0.4.0 队列恢复与 B 站列表入口

- 队列持久化到 `queue.json`，启动时恢复为暂停，未开始/中断任务保留；点击「继续队列」后继续。
- `link-core` 下载期间输出 `progress` 事件，页面显示百分比、速度和剩余时间。
- B 站支持 UP 主主页、收藏夹、合集/系列列表入口；UP 主多来源可切换。
- 真实解析：UP 主主页 6 个来源、770 条投稿；系列来源 84 条；收藏夹 182 条。
- Node 41/41、Python 20/20；队列恢复和进度事件测试通过。
- npm 0.4.0 tarball：`36,903,423 B`，SHA-256 `e5f316c387d5e174dfb1f0816311f96f814a6f1f7f652108d72145d415dfc4e9`。

## 16. 0.4.1 暂停恢复与落盘修复

- 队列暂停/继续：暂停保留 `.part`，重启后保持已暂停，继续按原位置恢复。
- 我的收藏夹 / 稍后再看入口：5 个来源、182 条默认收藏夹、19 条私密收藏夹、20 条稍后再看。
- 保存选项修复：`DownloadTask` 接收 `save_cover`，移除字幕/弹幕的硬编码关闭。
- 真实视频落盘：封面 JPG、字幕 SRT、弹幕 ASS（1190 条）均生成。
- Node 42/42、Python 20/20；断点续传实测通过。
- npm 0.4.1 tarball：`36,907,956 B`，SHA-256 `f8d6c5b8fe62e1efc16bbd5ac7c4ec03e85dbaf71adfebfc7b09675df2fd5db6`。

## 17. 0.4.2 记录管理、弹幕烧录与 YouTube 播放列表

- 下载记录：筛选、打开目录/文件、复制链接、重试/重新下载、删除/清空；删除和清空不删除实际文件。
- 弹幕烧录：`--burn-danmaku`，仅视频，保留原视频；真实 360P 视频生成原视频 + `[弹幕版].mp4` + ASS + XML。
- YouTube 播放列表：显式快捷入口，真实播放列表 182 条，复用选集/队列。
- Node 43/43、Python 20/20；三个功能分别经子代理审查 PASS。
- npm 0.4.2 tarball：`36,907,710 B`，SHA-256 `fc2cd21d629befbd30207e87f8a4e27e1904f6f6bf3e88c890288c7061efad76`。
