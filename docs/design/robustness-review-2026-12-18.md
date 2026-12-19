# 健壮性全量扫描记录（2026-12-18）

基线：`0.4.6`（commit `e7165e7`）。方法：4 个只读协作者并行扫描（service / link_core+backend+settings / 构建打包+ffmpeg-runtime / 前端+仓库卫生），再由主会话筛选并修复高/中危及低成本低危项。

## 本次已修复

### service.mjs（队列/设置/历史）
- `spawnVideoTask` 的 `mkdirSync`/`buildVideoArgs`/`spawn` 全包进 try，失败统一清理 `runningTasks`（原 high：下载目录不可写会永久占死队列并产生 unhandledRejection）。
- `pauseQueue` 跳过无 `batchId` 的单条交互任务（原会冻结后无法恢复）。
- `retryVideo`：重置 `historyRecorded`（重试成功可重新写历史）、拒绝非队列任务。
- `pruneTaskCache()` + `videoQueueView`/`readQueue` 上限 200（长会话 tasks/batchTaskIds 无界增长）。
- `readSettings` 的 `mkdirSync` 纳入 try，坏目录回退默认目录。
- `selectionNeedsFfmpeg` 仅在同 URL 的 `lastParsed` 上使用；`saveSettings` 加 `settingsWrite` 串行链；`cancel` paused 分支清理 `videoQueue`。

### link_core.py
- `__main__` 顶层 try/except：未预期异常也输出 `{ok:false,error,message,errorKind}` JSON。
- 下载超时分支 `os._exit(1)` 前补 `sys.stdout.flush()`。
- `choose_download_option([])` 抛 `ValueError`（原 `options[-1]` IndexError）。
- `--max-seconds` clamp≥1；`updates` 改 `deque(maxlen=10)`；`normalize_proxy` 校验 hostname。

### 前端 page.js/page.css
- 轮询重绘不再清空分享勾选与清晰度单选（`state.shareSelected` / `state.videoQualityIndex`）。
- 本地动作错误用 `state.actionError` 优先显示，不再被 `settings.error`/轮询覆盖。
- `starting` 纳入轮询、取消按钮与「运行中」状态；`startVideo` 先置临时 starting 任务。
- 选集/下载/分享/来源切换加重入保护（busy）；批量重试/取消在 finally 里 refresh 同步。
- 进度百分比读取实时 `task.progress`；对比度修正（`button.primary` 文字 `#04122b`、`.error` `#ff6b7a`）；`.history-tools` 允许换行；`.hint` 与 `<small>` 顺序修正；设置保存失败可见。

### 构建 / 发布门禁
- `plugin-package.mjs` 打包时排除 `service/`、`__pycache__`（避免把默认输出目录再复制进包）。
- `verify-release.mjs`：npm 包必需文件清单、`schema/hostApi/storage`、semver、SHA256SUMS 文件名禁路径穿越。
- `build-npm-candidate.mjs`：`--version` 必填（不再静默回退 `0.2.0`）。
- 文档：README 构建示例版本、插件 README「单集暂停/取消」措辞、`docs/design/ffmpeg-runtime.md` 旧状态与资产命名。

## 回归测试

- Node 52/52、Python 34/34。
- 新增：`下载目录不可写时任务报错但不卡死队列`、`全局暂停不影响单条交互下载任务`、空 options 拒绝、代理缺 hostname 拒绝。
- 页面冒烟（真实页面 + mock 宿主）：无 JS 异常，清晰度选项/勾选渲染正常。

## 遗留待办（本次未改，记录在案）

- **发布合规**：`build-ffmpeg-runtime.mjs` 不生成/校验 FFmpeg 对应源码包；`THIRD_PARTY_NOTICES.md` 的源码链接写死 `v0.2.1`。换 FFmpeg 版本前必须补齐。
- **完整包构建**：`build-release.mjs` 未按 `ffmpeg-runtime.json` 校验离线 ffmpeg 目录（文件集/大小/SHA）；`build-ffmpeg.ps1` 未强制 `-Sha256`、不清理旧输出。
- **ffmpeg runtime**：`install.lock` 无心跳/所有权；Range 未校验 `Content-Range`；`writeAtomic` 失败不清理 `.tmp`；空间预算与设计文档不一致。
- **供应链/可复现**：`requirements-linkcore.txt` 未锁传递依赖与哈希；`build-link-core.ps1`/`build-pan-engine.ps1` 不校验上游 commit；Go 未用 `-buildvcs=false/-mod=readonly`。
- **打包校验器**：tar/zip 解析规则分散且偏宽松；`verify-release` 未解析 ZIP 中央目录；校验临时目录落在系统盘（C:）。
- **APPDATA 覆盖**：`link_core.py` 设置 `APPDATA=--data-dir` 可能影响 firefox/opera 的浏览器 Cookie 读取，需真机验证后再改。
- **前端次要**：轮询重建列表会丢焦点/滚动；`settings.js` 选择目录/保存 Cookie 会重置其他未保存编辑；部分死 CSS/未使用状态字段。

## 后续收口状态（2026-12-19）

以下四项随 `0.4.9` 发布（`0.4.8` 已完成项见各自发布记录）。

- **发布合规**：`build-ffmpeg-runtime.mjs` 默认要求对应源码包与 HTTPS 直链并输出 `ffmpeg-source-info.json`，拒绝保留产物名冲突；`verify-release.mjs` 复用 runtime 清单校验，强制 `THIRD_PARTY_NOTICES.md` 写明当前 `ffmpegVersion`、链接同一 Release tag 的源码入口与 `ffmpeg-source-info.json`，完整包同时校验许可证文件与 notices 本地链接。
- **完整包构建 / ffmpeg runtime / APPDATA 覆盖**：已在 `0.4.8` 完成，见 [`docs/releases/0.4.8.md`](../releases/0.4.8.md)。
- **供应链 / 可复现**：`build-link-core.ps1` 与 `build-pan-engine.ps1` 增加 `-ExpectedCommit` 与上游干净工作树门禁，并用 `git archive` 从固定 commit 导出干净快照构建；Go 固定 `-buildvcs=false -mod=readonly`；link-core 每次新建干净 venv、强制 CPython 3.14 x64，并使用 `requirements-linkcore.lock.txt` 完整传递依赖与 `--require-hashes`。
- **打包校验器**：tar/zip 共用严格路径校验（Windows 保留名、ADS、控制字符、尾点尾空格、大小写重复与路径冲突）；tar 校验严格八进制字段与 1024 字节零结束块；ZIP 校验 EOCD 与中央目录/本地文件头一致；`verify-release` 模块语法检查改走 stdin，不再写 C 盘临时目录。
- **前端次要**：轮询重绘保留列表焦点与滚动位置，历史复制提示不被轮询覆盖；设置页选择目录、保存 Cookie 与分区保存只回填受影响字段；删除死样式和未使用 `state.busy`；全局暂停期间入队/重试保持暂停，`stop()` 等待历史与设置写盘完成。
