# Atoll Linkdown

第三方 Atoll 插件，插件 ID：`leijixu.linkdown`。当前维护 `0.1.0` 完整包和 `0.4.15` npm 包，不是 Atoll 官方插件。

## 上游与归属

本仓是独立第三方插件，不属于 `Fish-under-sea/Atoll` 或 `MoyerZhang-Claude/link-downloader`，也不代表上游官方发行。

- 视频/网盘核心来自 `MoyerZhang-Claude/link-downloader` v2.7.0（commit `fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa`），按其 GPL-3.0 许可构建 `link-core.exe` 和 `pan-engine.exe`；不包含上游 PySide GUI。
- Atoll 适配层、页面和测试为本仓 MIT 代码；Atoll SDK 与 `shared/dock.css` 以 MIT 来源随包，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- 上游版本、构建方式和源码入口见 [`plugins/linkdown/UPSTREAM.md`](plugins/linkdown/UPSTREAM.md)。

## 当前范围

- 已接入：通用视频解析/清晰度下载；B站合集/分P、我的收藏夹/稍后再看、收藏夹/UP主主页/系列列表选集、YouTube 播放列表选集；Mega 公开分享文件下载；百度网盘、夸克网盘分享目录浏览、文件与整个文件夹下载（需在设置页扫码登录）。
- 未接入或未验收：123云盘、图文帖、Telegram、磁力/种子文件选择；百度/夸克登录后的真实文件下载待用户扫码后实机验收。

## 分发状态

- `0.1.0`：完整的 GitHub Release 包，包含 ffmpeg；适合维护者验收，不适合直接发 npm。
- `0.2.0`：无 ffmpeg 的 npm 候选包 `atoll-plugin-linkdown-0.2.0.tgz`，`36,685,796 B`。已在 Atoll 3.0.1 隔离 home 中完成第三方 npm 搜索、安装、启动和 Mega 识别；**尚未发布到公共 npm**。
- `0.2.1`：ffmpeg runtime 正式 Release，`80,091,820 B`，SHA-256 `b8a8ee96e7a03a505b82fe85e17010d16a111170ebc262fe3fdf2f8bf801a0dd`。同一 Release 已提供 FFmpeg/Builds 源码、127/127 外部依赖源码缓存（2,256,127,376 B，两分卷）和 crosstool-NG 工具链源码，公网重下验哈希通过。
- `0.2.2`：无 scope npm 包 `atoll-plugin-linkdown@0.2.2`，发布 tarball `36,722,763 B`，SHA-256 `26aaf9637711c4d921fa74ea24b7e318dd14f8b5eb48524a35026e3e443f68f7`。它是按官方商店样例做的嵌套 `.atoll-plugin` 单文件，**不符合 Atoll 第三方页契约**，安装会报“缺少 plugin.json”，已被 `0.2.3` 取代；npm 上已标记 **deprecated**，勿用。
- `0.2.3`：修正为第三方页要求的裸插件树（`package/plugin.json` + `README.md` + 资源，`package.json` 也列入 `plugin.json.files`）。发布 tarball `36,697,943 B`，SHA-256 `59fe11f3c3bb5853f11d1a9ab7e1c0c34b3c7270d5f04aef66d3da4cb22f85a3`，npmjs `latest`。Atoll 3.0.1 隔离实机已完成安装、启动和 Mega 文件下载（`68,680,131 B`，100%）。
- `0.2.4`：修复清晰度单选框对齐，并新增“从浏览器读取 Cookie”选项（Edge/Chrome/Firefox 等），用于 B 站等需要登录的视频。发布 tarball `36,702,633 B`，SHA-256 `b29d10bd5fa3b58ff294c068a8b449d0b61c1a4165653171f0e2cd89cb3d2115`，npmjs `latest`。普通 B 站视频可列 1080P，YouTube 可列 2160P；B 站会员番剧仍需可读取的登录 Cookie 且账号有 VIP。
- `0.2.5`：新增 B 站扫码登录（App 扫码，Cookie 加密存插件数据目录，解析自动使用），不再依赖浏览器 Cookie 数据库。发布 tarball `36,890,211 B`，SHA-256 `3cd18ef1a3629546e85f3337a49f5ddedb721241dc7b69afe3560ed789e90646`，npmjs `latest`。大会员账号实测解析出 HDR/4K/1080P 高码率，并成功下载 1080P 高清 `264,836,508 B`。
- `0.2.6`：界面修正——B 站二维码默认隐藏，点“扫码登录”才展开；高级 Cookie 的浏览器选择与保存按钮同排；未登录时对 `locked` 清晰度给出提示。发布 tarball `36,890,495 B`，SHA-256 `595a427151506ba4e478f84ca3b9aeb45ec91d5f635a87a3bff7371dd3c36d90`。其中二维码显隐和 Cookie 同行样式被宿主 CSS 优先级覆盖，实际未生效，由 `0.2.7` 修复。
- `0.2.7`：修复 `0.2.6` 的 CSS 优先级回归——`.hidden` 现在强制隐藏二维码容器，二维码只在点击「扫码登录」后展开；Cookie 选择框改用唯一 `#cookie-controls` flex 容器，不再依赖通用 `.row`，与「保存」按钮保持同一行。发布 tarball `36,895,269 B`，SHA-256 `b220be4b0e61ec008418c3b446f333bb4e1c88c9838e10c5c61fbe245858eace`。
- `0.2.8`：新增设置功能（通用：下载目录/文件名格式/编码偏好；B 站：扫码登录/浏览器 Cookie；高级：代理/连接数/分片线程/runtime），设置持久化到插件数据目录，link-core 接受对应参数。发布 tarball `36,898,070 B`，SHA-256 `287da88214533c7312fb19fcc42de6641c5bbcbace15f09766a2aa059ceefc02`。该版把设置做成了独立顶层插件页，返回按钮只是切标签，交互不符合预期，已被 `0.2.9` 取代。
- `0.2.9`：改为单顶层页——插件清单只保留 `main`（链接下载），设置作为链接下载页内的子视图；页头「设置」和 B 站卡片「打开设置」进入设置视图，设置页「返回」真正关闭设置视图并恢复主视图。发布 tarball `36,898,183 B`，SHA-256 `a5a6f2b60835900279a430d17888e455b143a705e54763860637b946452c54c7`。
- `0.3.0`：B 站合集/分P选集 + 顺序下载队列；下载记录持久化、打开所在目录、重新下载/重试；设置页新增自动分文件夹（平台/平台+作者）、保存封面、封面写入视频、保存字幕和字幕语言。发布 tarball `36,904,115 B`，SHA-256 `a3ac1dfd85e1048e6ba566c4379aa166ebbafff1608e33305cc2764d8ca96b0f`。
- `0.4.0`：队列持久化与重启恢复（待继续/继续队列）、下载实时进度/速度/剩余时间；新增 B 站收藏夹、UP 主主页、合集/系列列表入口，多来源可切换。发布 tarball `36,903,423 B`，SHA-256 `e5f316c387d5e174dfb1f0816311f96f814a6f1f7f652108d72145d415dfc4e9`。
- `0.4.1`：队列暂停/继续与断点续传；新增 B 站「我的收藏夹」「稍后再看」入口；设置页新增保存弹幕（ASS），并修复封面/字幕实际不落盘的问题。发布 tarball `36,907,956 B`，SHA-256 `f8d6c5b8fe62e1efc16bbd5ac7c4ec03e85dbaf71adfebfc7b09675df2fd5db6`。
- `0.4.2`：下载记录管理（筛选、打开文件、复制链接、删除/清空且不删除文件）；B 站弹幕烧录（保留原视频，需 ffmpeg）；显式 YouTube 播放列表入口与选集复用。发布 tarball `36,907,710 B`，SHA-256 `fc2cd21d629befbd30207e87f8a4e27e1904f6f6bf3e88c890288c7061efad76`。
- `0.4.3`：修复解析失败错误信息透传（不再只显示「视频核心退出 1」，改为输出真实原因）；新增 YouTube 频道入口（`@handle`、`/channel/UC...`、`/c/...`），频道根地址自动落到 `/videos`，并支持 Videos/Shorts/Streams/Playlists 来源切换。发布 tarball `36,913,596 B`，SHA-256 `c722aee02daf084df943a2051d025c57d4e5461cb728b327113967415049a0fa`。
- `0.4.4`：输入区改版——主操作 / 下载目录 / 快捷入口三段式，按钮不再堆叠换行；新增「粘贴」按钮（从剪贴板一键填入，读不到时聚焦提示 Ctrl+V）；统一空输入 / 加载中 / 失败的状态提示，任务运行期间禁用重复提交。发布 tarball `36,915,539 B`，SHA-256 `e58f386d3613b1690b9ac8ce935f80ebd4c61289a7de8cdce392a119f23468ef`。
- `0.4.5`：解析失败按登录/不可用/网络/地区归类并在任务卡与队列显示标签；失败任务可一键「重试」；修复 backend 未转发 `needsFfmpeg` 的旧问题。发布 tarball `36,918,616 B`，SHA-256 `c7f01cd347272164817cc07e3ffbdbe2ed95a07050080331f8f12b5d49fdd6a9`。
- `0.4.6`：记住上次清晰度；下载记录多选批量删除、队列批量重试/取消排队；队列支持 1–4 路并发与全局暂停/继续（默认并发 1，与旧串行一致）。发布 tarball `36,919,529 B`，SHA-256 `340ac5f4fd37fc3cf96e4fce428246026a119ddcff56490496d69e24c6cf079d`。
- `0.4.7`：健壮性补丁——全量扫描后的 service / link_core / 前端 / 构建发布门禁加固（坏目录不卡死队列、全局暂停不冻结单条任务、重试写历史、顶层异常回 JSON、轮询不重置勾选/清晰度等）。发布 tarball `36,919,972 B`，SHA-256 `31c70ded11b668b05987aa69e46de40e9f5a0ccfe134895bd3eafecda1679e4d`。
- `0.4.8`：修复 Firefox/Opera 浏览器 Cookie 读取（APPDATA）；ffmpeg runtime 增加 Content-Range 校验、有限重试、锁 token/心跳/过期接管与 450MB 空间预算；build-release/verify-release 按 ffmpeg 清单校验，build-ffmpeg 强制 SHA 并原子替换输出。发布 tarball `37,170,253 B`，SHA-256 `14c7b650637336b6aecc86e1b62d15932a9b5294b92ad9e11df5dc19913d00b4`。
- `0.4.9`：发布合规与可复现补丁——FFmpeg 对应源码包生成/校验与 notices 强校验；构建脚本固定上游 commit、干净源码快照与每次新建 venv，link-core 使用完整传递依赖哈希锁；tar/zip 严格解析与宿主路径规则对齐；前端轮询保留焦点/滚动、设置局部回填，全局暂停期间入队/重试不再自动恢复。发布 tarball `37,170,626 B`，SHA-256 `8c6aed4da17a1bde35e4dd4823086056d71c1339002a0e5ee8cd7400cda64ff4`。
- `0.4.10`：新增百度网盘、夸克网盘——设置页扫码登录、分享目录浏览、文件与整个文件夹递归下载；补充分享 18 秒超时与取消、登录/分享并发保护、验证码快速失败、父子目录去重与 provider 白名单。发布 tarball `37,177,993 B`，SHA-256 `476e67ab48d3e0048c2b8c6e5b89931449bb74eb725394d938e768294cf095f8`。
- `0.4.11`：外观切换（玻璃/简约，跟随宿主）、设置保存串行化；记录百度大文件回退方案。该版构建脚本实际跳过了上游补丁，`pan-engine.exe` 未生效，已由 `0.4.12` 取代；发布 tarball `37,180,849 B`，SHA-256 `aade3798ef330d9ac884329e1b2b33e1baa3cb6ea1b378f6cd35b33b7da59847`。
- `0.4.12`：修复 0.4.11 的 `pan-engine` 构建补丁实际被 Git 跳过的问题；重新构建带补丁的 sidecar，并补上百度临时转存串行化、设置页临时副本数量/大小显示。真实百度非会员大文件 `54,904,280 B` 已转存下载成功。发布 tarball `37,202,095 B`，SHA-256 `207a5e2e33bd8adc182bed2409f11c9a962f83cb904e8dad2fea26d740cd974a`。
- `0.4.13`：设置页新增百度临时副本“清理临时副本”入口，确认后只清理 `/PanDL临时转存（可删除）` 中未被未完成任务引用的文件；真实清理 `2` 个 / `109,808,560 B` 后复查为 `0`。发布 tarball `37,205,868 B`，SHA-256 `bc4c4030c75f2211ce29117cd56409c7cf00119e64be80b2d02bd7d0eb4e3405`。
- `0.4.14`：补齐百度/夸克网盘任务控制与下载记录——任务卡片支持暂停、继续、失败重试、取消，完成后写入下载记录；清理失败任务临时副本、提高百度目录分页上限。发布 tarball `37,207,933 B`，SHA-256 `5bf1f0820cd39f073671aa91701fd1ba9e5ea92da85f01296b36b82409f01fe0`。
- `0.4.15`：网盘任务新增“清空已完成”（`clearCompleted`）；修复网盘记录对应任务丢失时的死重试（自动移除旧记录并提示重新打开分享）；新增 jsdom 页面回归 5 项与网盘失败路径回归 2 项。发布 tarball `37,208,365 B`，SHA-256 `a4d12e1f72e85ded504c9828ed416a66f656da871dd5bba39a82e61381d9063a`。
- npm 候选包不包含 ffmpeg，只用于验证分发和安装链路。需要音视频合并、剪辑或转码的视频下载仍依赖后续的首装 runtime；方案见 [`docs/design/ffmpeg-runtime.md`](docs/design/ffmpeg-runtime.md)。

隔离宿主验收使用 [`docs/testing/atoll-thirdparty-npm.md`](docs/testing/atoll-thirdparty-npm.md)，不要对真实 `.atoll` home 手工改配置。第三方插件没有官方 catalog 的自动更新保证。

验证记录见 [`docs/releases/0.1.0.md`](docs/releases/0.1.0.md)、[`docs/releases/0.2.0.md`](docs/releases/0.2.0.md)、[`docs/releases/0.2.1.md`](docs/releases/0.2.1.md)、[`docs/releases/0.2.2.md`](docs/releases/0.2.2.md)、[`docs/releases/0.2.3.md`](docs/releases/0.2.3.md)、[`docs/releases/0.2.4.md`](docs/releases/0.2.4.md)、[`docs/releases/0.2.5.md`](docs/releases/0.2.5.md)、[`docs/releases/0.2.6.md`](docs/releases/0.2.6.md)、[`docs/releases/0.2.7.md`](docs/releases/0.2.7.md)、[`docs/releases/0.2.8.md`](docs/releases/0.2.8.md)、[`docs/releases/0.2.9.md`](docs/releases/0.2.9.md)、[`docs/releases/0.3.0.md`](docs/releases/0.3.0.md)、[`docs/releases/0.4.0.md`](docs/releases/0.4.0.md)、[`docs/releases/0.4.1.md`](docs/releases/0.4.1.md)、[`docs/releases/0.4.2.md`](docs/releases/0.4.2.md)、[`docs/releases/0.4.3.md`](docs/releases/0.4.3.md)、[`docs/releases/0.4.4.md`](docs/releases/0.4.4.md)、[`docs/releases/0.4.5.md`](docs/releases/0.4.5.md)、[`docs/releases/0.4.6.md`](docs/releases/0.4.6.md)、[`docs/releases/0.4.7.md`](docs/releases/0.4.7.md)、[`docs/releases/0.4.8.md`](docs/releases/0.4.8.md)、[`docs/releases/0.4.9.md`](docs/releases/0.4.9.md)、[`docs/releases/0.4.10.md`](docs/releases/0.4.10.md)、[`docs/releases/0.4.11.md`](docs/releases/0.4.11.md)、[`docs/releases/0.4.12.md`](docs/releases/0.4.12.md)、[`docs/releases/0.4.13.md`](docs/releases/0.4.13.md)、[`docs/releases/0.4.14.md`](docs/releases/0.4.14.md) 和 [`docs/releases/0.4.15.md`](docs/releases/0.4.15.md)。

ffmpeg runtime 资产构建器、SHA-256 校验安装器、`linkdown.runtimeStatus` 查询、`linkdown.runtimeInstall` 后台安装任务和 `link-core --ffmpeg-dir` 已经实现。插件页会显示 runtime 状态、体积、下载进度和错误重试；不会在解析、Mega 或启动时自动下载。公共 runtime 资产和完整对应源码已在 `v0.2.1` 发布并完成公网下载验收。当前实现与测试入口见 [`docs/design/ffmpeg-runtime.md`](docs/design/ffmpeg-runtime.md)。

## 构建

需要 Node.js 24、PowerShell，以及构建 sidecar 所需的 Go / Python / ffmpeg 环境。

前端页面回归测试（首次需 `npm install` 安装仅开发用的 jsdom）：

```powershell
npm install
node --test plugins/linkdown/page.test.mjs
```

```powershell
# 1. 构建 sidecar 到 plugins/linkdown/service/
pwsh -File plugins\linkdown\tools\build-pan-engine.ps1 `
  -UpstreamRoot <link-downloader源码目录> `
  -GoRoot <Go1.27根目录>
pwsh -File plugins\linkdown\tools\build-link-core.ps1 `
  -UpstreamRoot <link-downloader源码目录> `
  -Python <Python3.14>
pwsh -File plugins\linkdown\tools\build-ffmpeg.ps1 -Zip <ffmpeg gpl-shared zip> -Sha256 <64位十六进制>

# 2. 完整 GitHub Release 包（含 ffmpeg）
node tools\build-release.mjs `
  --out G:\atoll-linkdown\.work\release `
  --linkdown plugins\linkdown\service `
  --version 0.1.0
node tools\verify-release.mjs --dist G:\atoll-linkdown\.work\release\dist

# 3. 无 ffmpeg 的 npm 候选包
node tools\build-npm-candidate.mjs `
  --out G:\atoll-linkdown\.work\candidates\v0.4.15 `
  --linkdown plugins\linkdown\service `
  --version 0.4.15
```

完整包内包含 `linkdown.atoll-plugin`、`stable.json` 和 `SHA256SUMS.txt`。npm 候选包是 Atoll 第三方通道要求的 `package/plugin.json` 结构，并在打包后自动校验清单、摘要和“无 ffmpeg”约束。sidecar 二进制不进入 git。

## 许可证

适配层、页面和测试为 MIT；`pan-engine.exe`、无头 `link-core.exe` 与 ffmpeg 为独立 GPL-3.0 sidecar。许可证、固定上游版本和对应源码入口见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`licenses/`](licenses/)。

运行时不会自动附带个人账号、Cookie、订阅或密钥。
