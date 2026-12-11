# 构建 linkdown sidecar

所有二进制都不进 git，产物放在 `plugins/linkdown/service/`（已忽略）。

## 1. pan-engine

需要 Go 1.27+ 和上游 `link-downloader` v2.7.0 源码：

```powershell
pwsh -File plugins\linkdown\tools\build-pan-engine.ps1 `
  -UpstreamRoot G:\codex\linkdown-phase0\upstream `
  -GoRoot G:\codex\linkdown-phase0\toolchain\go1.27.5\golang.org\toolchain@v0.0.1-go1.27.5.windows-amd64
```

输出：`service/pan-engine.exe`。

## 2. link-core

需要 Python 3.14（或可用的 3.13）和上游源码：

```powershell
pwsh -File plugins\linkdown\tools\build-link-core.ps1 `
  -UpstreamRoot G:\codex\linkdown-phase0\upstream `
  -Python G:\python\python.exe
```

脚本会在 `.tools/pyinstaller/venv` 建隔离环境，安装固定版本依赖，再打
PyInstaller onefile。输出：`service/link-core.exe`。

## 3. ffmpeg

使用 yt-dlp FFmpeg-Builds 的 `win64 gpl-shared` ZIP：

```powershell
pwsh -File plugins\linkdown\tools\build-ffmpeg.ps1 -Zip <ffmpeg-master-latest-win64-gpl-shared.zip>
```

只复制 `ffmpeg.exe`、`ffprobe.exe` 和 DLL 到 `service/ffmpeg/`，不复制
`ffplay` 和 HTML 文档。当前实测 9 个必需文件约 187.98 MB，最大
`avcodec-63.dll` 约 117.71 MB，低于 Atoll 单文件 128 MB 限制。

## 4. 打包

```powershell
node tools\build-release.mjs `
  --out G:\codex\atoll-linkdown-release `
  --linkdown plugins\linkdown\service `
  --version 0.1.0
node tools\verify-release.mjs --dist G:\codex\atoll-linkdown-release\dist
```

## 许可证

适配层 MIT；`pan-engine.exe`、`link-core.exe` 来自 GPL-3.0 上游，
`ffmpeg` 为 GPL 构建。发行包必须带：

- `licenses/linkdown-gpl.txt`
- `licenses/ffmpeg-gpl.txt`
- `licenses/yt-dlp.txt`
- `THIRD_PARTY_NOTICES.md` 里的源码与构建说明
