# 构建 linkdown sidecar

所有二进制都不进 git，产物放在 `plugins/linkdown/service/`（已忽略）。

## 1. pan-engine

需要 Go 1.27+ 和上游 `link-downloader` v2.7.0 源码：

```powershell
pwsh -File plugins\linkdown\tools\build-pan-engine.ps1 `
  -UpstreamRoot G:\atoll-linkdown\.work\linkdown-phase0\upstream `
  -GoRoot G:\atoll-linkdown\.work\linkdown-phase0\toolchain\go1.27.5\golang.org\toolchain@v0.0.1-go1.27.5.windows-amd64
```

输出：`service/pan-engine.exe`。

脚本构建前会校验上游 `HEAD` 必须等于 `-ExpectedCommit`（默认
`fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa`）且工作树干净，并用 `git archive` 从该
commit 导出干净源码快照构建（不读取工作树中被 gitignore 的文件）；Go 构建固定使用
`-buildvcs=false -mod=readonly`，避免把本机 VCS 状态或隐式依赖变更打进二进制。

构建前会自动按文件名顺序应用本目录 `patches/*.patch`。当前只有一个补丁：

- `patches/0001-baidu-client-only-transfer.patch`：回移上游 v2.9.5 的百度大文件处理，识别 2026-12 起 `sharedownload` 返回的客户端加密串，改为临时转存后从自己网盘取下载地址。补丁只改 `pan/internal/provider/baidu/`。

## 2. link-core

需要 CPython 3.14 x64 和上游源码（脚本会校验解释器版本与位数）：

```powershell
pwsh -File plugins\linkdown\tools\build-link-core.ps1 `
  -UpstreamRoot G:\atoll-linkdown\.work\linkdown-phase0\upstream `
  -Python G:\python\python.exe
```

脚本每次都会用 `git archive` 从 `-ExpectedCommit` 导出干净源码快照到缓存目录，避免
上游被 gitignore 的文件影响产物；并在 `.tools/pyinstaller/venv-build` 新建干净 venv，
按哈希锁安装依赖后再打 PyInstaller onefile。输出：`service/link-core.exe`。构建前同样
校验上游 commit 与工作树干净；依赖优先使用 `requirements-linkcore.lock.txt`（完整传递
依赖 + `--require-hashes`，锁文件只含 Windows x64 + CPython 3.14 的轮子哈希），锁文件
缺失时才回退到 `requirements-linkcore.txt`。锁文件在 Windows x64 + Python 3.14 下用
`pip install --dry-run --ignore-installed --report <报告>` 解析生成；修改直接依赖后需在
相同环境重新生成锁文件。

link-core 也接受插件在 ffmpeg runtime 已校验后传入的
`--ffmpeg-dir <绝对路径>`。wrapper 只在该目录包含普通 `ffmpeg.exe` 和
`ffprobe.exe` 时把 `app.config.ffmpeg_dir` 指过去；不修改上游 `ROOT`。

```powershell
python -m unittest discover -s plugins\linkdown\tools -p "test_*.py"
```

## 3. ffmpeg

使用 yt-dlp FFmpeg-Builds 的 `win64 gpl-shared` ZIP：

```powershell
pwsh -File plugins\linkdown\tools\build-ffmpeg.ps1 -Zip <ffmpeg-master-latest-win64-gpl-shared.zip> -Sha256 <64位十六进制>
```

只复制 `ffmpeg.exe`、`ffprobe.exe`、DLL 和 `LICENSE.txt` 到 `service/ffmpeg/`，不复制
`ffplay` 和 HTML 文档；`-Sha256` 必填并校验 ZIP 摘要，输出的文件集/大小/SHA-256 需与
`plugins/linkdown/ffmpeg-runtime.json` 清单一致。

## 4. ffmpeg runtime 资产

从已经构建好的 `ffmpeg` 目录生成可独立下载的 runtime：

```powershell
node tools\build-ffmpeg-runtime.mjs `
  --input <ffmpeg构建目录\bin> `
  --license <ffmpeg构建目录\LICENSE.txt> `
  --out G:\atoll-linkdown\.work\ffmpeg-runtime `
  --version N-129784-gdbae3e20a8-20261210 `
  --url https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/<资产名>.tar.gz `
  --source <ffmpeg源码包.tar.gz> `
  --source-url https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/<源码包名>.tar.gz
```

输出确定性 tar.gz、`runtime-manifest.json` 和 `.sha256`。构建器只收
`ffmpeg.exe`、`ffprobe.exe`、`*.dll` 和 `LICENSE.txt`，不包含 `ffplay.exe`。
构建器默认要求提供源码包与 HTTPS 直链（文件名需一致，且不得与 runtime/manifest 产物
重名），并把源码包、其 `.sha256` 和 `ffmpeg-source-info.json` 写入 `dist/`，同时记录到
`runtime-build.json`；仅本地实验可显式传 `--allow-no-source`。`verify-release` 会校验
`ffmpeg-runtime.json` 清单本身，并要求 `THIRD_PARTY_NOTICES.md` 用完整 token 写明当前
`ffmpegVersion`、存在指向当前 tag 的 `releases/tag/<tag>` 源码入口链接，以及指向同一
tag 的 `releases/download/<tag>/ffmpeg-source-info.json` 链接；升级 FFmpeg 版本或更换
Release tag 时必须同步更新该文件。
安装器实现在 `plugins/linkdown/ffmpeg-runtime.mjs`，页面已接入状态查询与按需下载。

## 5. npm 候选包（无 ffmpeg）

Atoll 第三方 npm 通道直接解包 tarball 根部的 `package/` 内容，不读取其中的
`.atoll-plugin`。候选构建器会生成对应的 `plugin.json`、npm `package.json` 和
确定性 tar.gz，并在返回前校验清单摘要、sidecar 和 ffmpeg 缺失约束：

```powershell
node tools\build-npm-candidate.mjs `
  --out G:\atoll-linkdown\.work\candidates\v0.2.0 `
  --linkdown plugins\linkdown\service `
  --version 0.2.0
```

输出：`atoll-plugin-linkdown-0.2.0.tgz` 与 `SHA256SUMS.txt`。

## 6. 完整发行包

```powershell
node tools\build-release.mjs `
  --out G:\atoll-linkdown\.work\release `
  --linkdown plugins\linkdown\service `
  --version 0.1.0
node tools\verify-release.mjs --dist G:\atoll-linkdown\.work\release\dist
```

## 许可证

适配层 MIT；`pan-engine.exe`、`link-core.exe` 来自 GPL-3.0 上游，
`ffmpeg` 为 GPL 构建。发行包必须带：

- `licenses/linkdown-gpl.txt`
- `licenses/ffmpeg-gpl.txt`
- `licenses/yt-dlp.txt`
- `THIRD_PARTY_NOTICES.md` 里的源码与构建说明
