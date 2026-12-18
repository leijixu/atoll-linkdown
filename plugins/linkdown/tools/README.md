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

## 2. link-core

需要 Python 3.14（或可用的 3.13）和上游源码：

```powershell
pwsh -File plugins\linkdown\tools\build-link-core.ps1 `
  -UpstreamRoot G:\atoll-linkdown\.work\linkdown-phase0\upstream `
  -Python G:\python\python.exe
```

脚本会在 `.tools/pyinstaller/venv` 建隔离环境，安装固定版本依赖，再打
PyInstaller onefile。输出：`service/link-core.exe`。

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
  --url https://github.com/leijixu/atoll-linkdown/releases/download/v0.2.1/<资产名>.tar.gz
```

输出确定性 tar.gz、`runtime-manifest.json` 和 `.sha256`。构建器只收
`ffmpeg.exe`、`ffprobe.exe`、`*.dll` 和 `LICENSE.txt`，不包含 `ffplay.exe`。
安装器实现在 `plugins/linkdown/ffmpeg-runtime.mjs`，当前只提供 API，未接 UI。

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
