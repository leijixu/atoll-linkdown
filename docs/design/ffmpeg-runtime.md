# ffmpeg runtime 首次下载设计

状态：runtime 资产构建器、SHA-256 校验安装器、backend 状态/后台安装命令、页面状态与安装按钮，以及 `link-core --ffmpeg-dir` 已实现。
目标版本：`0.2.x` 后续补丁。

## 结论

npm 包只带 `link-core.exe` 和 `pan-engine.exe`，不把 ffmpeg 塞回 npm。ffmpeg 作为独立、不可变、固定 SHA-256 的 runtime 资产发布，用户第一次需要视频合并/转码时再下载到插件数据目录。

不采用以下方案：

- 不把 ffmpeg 重新塞进 npm：当前完整包 `116,777,393 B`，超过 npm 限制；候选包只有 `36,685,796 B`。
- 不在插件安装或启动时静默下载约 188 MB：体积大、慢网体验差，且用户可能只用 Mega。
- 不直接追随 yt-dlp 的 `master-latest`：URL 指向可替换资产，不能作为稳定供应链。
- 不把 runtime 写进 Atoll 的插件安装目录：插件更新会替换并重新校验包内容，运行时应放在宿主分配的插件数据根。
- 默认不信任系统 PATH 里的 ffmpeg：版本、DLL、构建选项都不可控，难以复现。

## 资产契约

在 GitHub Release 发布一个不可覆盖的 `linkdown-ffmpeg-<asset-id>.tar.gz`。压缩包根部直接放：

```text
ffmpeg.exe
ffprobe.exe
avcodec-63.dll
avdevice-63.dll
avfilter-12.dll
avformat-63.dll
avutil-61.dll
swresample-7.dll
swscale-10.dll
LICENSE.txt
```

插件内置的清单至少包含：

```json
{
  "schema": 1,
  "assetId": "ffmpeg-N-129784-gdbae3e20a8-20261210-win64-gpl-shared",
  "ffmpegVersion": "N-129784-gdbae3e20a8-20261210",
  "platform": "windows-x86_64",
  "url": "https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/<file>",
  "bytes": 0,
  "sha256": "<64 hex chars>",
  "files": {
    "ffmpeg.exe": {"bytes": 578560, "sha256": "<64 hex chars>"}
  }
}
```

`bytes` 和顶层 `sha256` 必须使用实际制品值，不能用 `latest` 资产或运行时查询结果替代。清单由构建脚本生成，并写进插件包；发布后禁止覆盖同名 release asset。

## 体积与磁盘

当前测量的 ffmpeg 文件（含许可证）约 `188.01 MB`。实际 runtime tar.gz 为
`80,091,820 B`，SHA-256
`b8a8ee96e7a03a505b82fe85e17010d16a111170ebc262fe3fdf2f8bf801a0dd`。
用同一 ffmpeg 目录重复构建会得到相同大小和 SHA-256。

下载与解包同时存在时，预留至少：

- `.part`：约 80 MB
- 解包 staging：约 188 MB
- 旧 runtime 保留一份：约 188 MB

插件应在开始前检查数据目录所在卷至少有 450 MB 可用空间；不足时直接给出需要释放的空间量。

## 数据目录

```text
.plugin.leijixu.linkdown/
  runtime/
    ffmpeg/
      current.json
      packages/
        ffmpeg-N-129784-gdbae3e20a8-20261210-win64-gpl-shared/
          ffmpeg.exe
          ...
          install.json
    downloads/
      ffmpeg-....tar.gz.part
    install.lock
```

- `packages/<assetId>/` 是不可变目录，文件哈希写进 `install.json`。
- `current.json` 只在完整校验和原子目录替换成功后写入。
- 下载临时文件和解包 staging 都放在同一数据根，避免跨卷 rename。
- 旧版本在 `current.json` 指向新版本后才清理；默认保留一份，便于回滚。

## 触发与交互

不在安装、激活或 Mega-only 使用时下载。

### 首次需要时自动安装（0.2.2 起）

`createRuntimeAvailability`（`ffmpeg-runtime.mjs`）负责“按需 + 回退”，`startVideo` 只对**需要合并/转码的下载**调用它：

1. 判断 `optionNeedsFfmpeg`：多流合并（`streams.length > 1`）、`a+b`/`bestvideo` 选择器、`convert`（FLAC/MP3）为 true；
   解析、Mega 网盘、单流清晰度一律不触发。
2. `ensure({needed:true, waitMs:90s})`：已 ready 直接返回；否则单飞执行下载→校验→解包→原子安装。
3. 等待超时只放弃等待（返回 `timeout`，后台继续）；下载/校验/磁盘失败返回 `install-failed`，**不抛异常**。
4. 未就绪时 link-core 带 `--no-ffmpeg`：需要合并/转码的清晰度被明确拒绝（`download.needsFfmpeg=true`），
   页面显示“已降级，Mega 与解析不受影响”。单测：`node --test plugins\linkdown\ffmpeg-availability.test.mjs`。

页面同时保留手动“视频合并组件”卡片和“下载组件”按钮，作为重试入口：

1. 插件页显示“视频合并组件”卡片，包含状态、版本、压缩大小、解包后大小和 SHA 提示。
2. 用户点击“下载组件”后，页面先确认下载体积；确认后调用 `linkdown.runtimeInstall`。
3. 后台任务立即返回，页面通过 `linkdown.runtimeStatus.installation` 轮询下载/校验/解包/安装进度。
4. 失败时卡片显示具体错误和“重试下载”；不静默回退到系统 ffmpeg。
5. 已就绪后卡片显示“已就绪”，安装按钮隐藏。

解析本身不需要 ffmpeg，可以继续可用；需要多流合并、音频转码、片段下载的选项必须在下载前被拦截并提示 runtime 状态。

## 状态机

```text
missing -> downloading -> verifying -> installing -> ready
              |              |            |
              +---------- error <---------+
                              |
                            retry -> downloading
```

- `missing`：没有 `current.json` 或校验失败。
- `downloading`：持有 `install.lock`，写 `.part`；允许取消。
- `verifying`：检查 HTTP 字节数、顶层 SHA-256、tar 路径和逐文件哈希。
- `installing`：解包到 staging，写 `install.json`，原子替换目标目录，再原子写 `current.json`。
- `ready`：`current.json` 指向完整目录且逐文件校验通过。
- 任何失败都清理本次临时文件；`current.json` 不会指向半成品。

## 下载算法

1. 校验内置 URL 为 HTTPS，主机只能是 `github.com`；跳转目标只允许 `github.com`、`release-assets.githubusercontent.com`、`objects.githubusercontent.com`，最多 5 跳。
2. 如果存在 `.part`，尝试 `Range: bytes=<size>-` 续传；服务端忽略 Range、返回 200 或内容范围不匹配时，从头开始。
3. 限制响应体不得超过清单顶端 `bytes`；边读边更新增量 SHA-256，写盘前检查取消标志。
4. 字节数或 SHA-256 不匹配时删除 `.part` 并报错。
5. 解压 tar.gz 时只接受普通文件；拒绝绝对路径、`..`、反斜杠、重复路径、链接、设备文件和未声明文件。
6. 每个文件的字节数和 SHA-256 必须与清单一致；总解压量不得超过上限。
7. 全部校验通过后再写 `current.json`，最后才让 link-core 使用新目录。

## link-core 接入

当前上游 `app.config.ffmpeg_dir()` 只在可执行文件旁的 `ffmpeg` 目录或 `_MEIPASS/ffmpeg` 查找。插件包目录不可作为可写 runtime 位置。

已修改 `plugins/linkdown/tools/link_core.py`：

1. 增加 `--ffmpeg-dir <absolute path>`。
2. 在 `from app import core` 之前，给 `app.config.ffmpeg_dir` 注入只读覆盖函数：
   - 只有目录内 `ffmpeg.exe` 和 `ffprobe.exe` 都是普通文件时才返回该目录。
   - 不修改 `app.config.ROOT`，避免影响其他上游路径。
3. backend 启动 link-core 时传 `--ffmpeg-dir <dataRoot>/runtime/ffmpeg/packages/<assetId>`。
4. runtime 未就绪时，link-core 不传该参数；页面或 backend 在下载前拦截需要 ffmpeg 的选项，不能让用户看到底层“找不到 ffmpeg”。

backend 的只读状态命令是 `linkdown.runtimeStatus`。它返回
`state`、`assetId`、`version`、`source`、`compressedBytes`、`installBytes`、
`installedAt`、`error` 和 `installation` 进度，不返回本机安装绝对路径，也不会触发下载。当前
manifest 随包为 `plugins/linkdown/ffmpeg-runtime.json`。

安装命令 `linkdown.runtimeInstall` 只启动后台任务并立即返回，避免 80 MB
下载超过宿主单次调用超时；页面轮询 `linkdown.runtimeStatus`。

`startVideo` 在 runtime 状态为 `ready` 时自动在 link-core 参数中加入
`--ffmpeg-dir <已校验目录>`；`missing`、`invalid` 或 `unavailable` 时不加，保持
解析和 Mega 可用。

已用重新构建的 link-core 实测：

- `--help` 包含 `--ffmpeg-dir`。
- 相对路径返回 JSON 错误并退出 2。
- 缺少 `ffprobe.exe` 返回 JSON 错误并退出 2。
- 指向完整 ffmpeg 目录解析 W3Schools MP4 成功，输出 `mp4` 和音频选项。

## 安全边界

- SHA-256 防的是传输损坏、错误镜像和中间人篡改，不防恶意发布者；插件安装本身仍是信任发布者的行为。
- 下载器不执行 shell，不把 URL、文件名或服务器错误直接拼进命令。
- 解包目录和最终目录都必须在 `runtime/` 下，且不跟随符号链接。
- 只允许清单内的可执行/DLL 文件；`ffmpeg.exe` 运行时才从已验证目录加载 DLL。
- 下载失败只影响视频合并类能力，不应让 Mega 下载和插件启动失效。

## 许可证

随包和按需下载都改变不了 GPL-3.0 义务。公开发布 runtime 前必须在同一 release 或稳定镜像提供：

- 精确构建对应的 FFmpeg 源码包，包含构建配置；或
- 符合 GPL-3.0 的书面要约。

仅写“源码看 yt-dlp/FFmpeg-Builds”不足以证明对应源码可获得。建议发布：

```text
linkdown-ffmpeg-<asset-id>.tar.gz
linkdown-ffmpeg-<asset-id>.tar.gz.sha256
linkdown-ffmpeg-source-<asset-id>.tar.xz
ffmpeg-source-info.json
```

`ffmpeg-source-info.json` 记录 FFmpeg commit、configure 参数、工具链版本、构建脚本 commit 和源码包 SHA-256。

## 测试

- 单元测试：缺失/损坏 `current.json`、取消、Range 续传、服务端忽略 Range、大小超限、SHA 错误、截断 tar、路径穿越、重复文件、未声明文件、原子切换失败、旧 runtime 保留。
- 集成测试：注入本地 HTTP 服务，确认 HTTPS/主机/跳转约束在生产路径不可关闭；测试源只通过测试专用构造传入。
- link-core 契约：`--ffmpeg-dir` 有/无、目录缺 `ffprobe.exe`、路径是相对路径、目录是链接时都拒绝。
- Atoll 实机：删除 runtime，从页面触发下载，完成后下载一个需要合并的视频；重启 Atoll 后仍识别 ready，不重复下载。
- 失败演练：下载中断、SHA 改一位、磁盘不足、取消、旧 `current.json` 指向不存在目录。

当前测试入口：

```powershell
node --test plugins\linkdown\ffmpeg-runtime.test.mjs
```

已覆盖构建确定性、SHA 错误、Range 续传、跳转白名单、路径穿越、未声明文件、重复安装跳过和安装后篡改检测。真实 runtime 资产也已在临时数据目录完成下载模拟、解包、逐文件校验和原子安装；测试后已删除临时安装目录。

Atoll 3.0.1 隔离 home 实机验收：

- 安装带新 UI/backend 的 `0.2.1` 开发包后，插件页显示“未安装”、`76.4 MB`、安装后 `188.0 MB` 和“下载组件”按钮。
- 点击按钮调用 `linkdown.runtimeInstall`，后台任务启动；因 `v0.2.1` runtime 资产尚未上传，卡片按预期显示 `HTTP 404` 错误。
- 预装真实 runtime 到隔离插件数据目录后，重新加载页面显示“已就绪”和 ffmpeg 版本，安装按钮隐藏。
- 后台安装进度状态由单元测试覆盖；成功下载进度尚未在真实公共资产上验收。

## 当前实现入口

资产构建器：

```powershell
node tools\build-ffmpeg-runtime.mjs `
  --input <ffmpeg构建目录\bin> `
  --license <ffmpeg构建目录\LICENSE.txt> `
  --out <新绝对输出目录> `
  --version N-129784-gdbae3e20a8-20261210 `
  --url https://github.com/leijixu/atoll-linkdown/releases/download/v<tag>/<资产名>.tar.gz
```

安装器：

```javascript
import {createFfmpegRuntimeInstaller} from './ffmpeg-runtime.mjs';

const installer = createFfmpegRuntimeInstaller({
  dataDirectory: context.dataDirectory,
  manifest,
});
const current = await installer.status();
if (current.state !== 'ready') {
  await installer.install({onProgress: row => console.error(row)});
}
```

安装器只使用 Node 内置模块；下载、校验、解包和写入都发生在插件数据目录，不修改 Atoll 插件安装目录。

## 发布顺序

1. 构建并测量 runtime tar.gz，生成逐文件哈希和 `linkdown-ffmpeg-source`。
2. 先把 runtime 资产和对应源码发布到不可变 release，再发布引用它们的插件包。
3. 插件包构建时把 runtime URL、大小、SHA-256 写死。
4. 在隔离 Atoll home 完成从 zero-runtime 到 ready 的验收。
5. 只有公共 npm 包和 runtime 资产都能访问，才宣传“npm 一键安装”。
