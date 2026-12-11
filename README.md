# Atoll Linkdown

第三方 Atoll 插件，插件 ID：`leijixu.linkdown`。当前是 `0.1.0` 最小闭环版本，不是 Atoll 官方插件。

## 上游与归属

本仓是独立第三方插件，不属于 `Fish-under-sea/Atoll` 或 `MoyerZhang-Claude/link-downloader`，也不代表上游官方发行。

- 视频/网盘核心来自 `MoyerZhang-Claude/link-downloader` v2.7.0（commit `fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa`），按其 GPL-3.0 许可构建 `link-core.exe` 和 `pan-engine.exe`；不包含上游 PySide GUI。
- Atoll 适配层、页面和测试为本仓 MIT 代码；Atoll SDK 与 `shared/dock.css` 以 MIT 来源随包，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- 上游版本、构建方式和源码入口见 [`plugins/linkdown/UPSTREAM.md`](plugins/linkdown/UPSTREAM.md)。

## 当前范围

- 已接入：通用视频解析/清晰度下载；Mega 公开分享文件下载。
- 未接入或未验收：B站主页/收藏夹批量选集、图文帖、百度/夸克/123 真实分享、整个文件夹下载、Telegram、磁力/种子文件选择。

## 安装

1. 从本仓 GitHub Release 下载 `linkdown.atoll-plugin` 和同名 `SHA256SUMS.txt`。
2. 在 Atoll 的「插件」页导入 `.atoll-plugin`，启用后按需启动 sidecar。
3. 第三方插件没有官方 catalog 的自动更新保证；升级时重新下载并导入新包。

首版范围与验证记录见 [`docs/releases/0.1.0.md`](docs/releases/0.1.0.md)。

## 构建

需要 Node.js 24、PowerShell，以及构建 sidecar 所需的 Go / Python / ffmpeg 环境。

```powershell
# 1. 构建 sidecar 到 plugins/linkdown/service/
pwsh -File plugins\linkdown\tools\build-pan-engine.ps1 `
  -UpstreamRoot <link-downloader源码目录> `
  -GoRoot <Go1.27根目录>
pwsh -File plugins\linkdown\tools\build-link-core.ps1 `
  -UpstreamRoot <link-downloader源码目录> `
  -Python <Python3.14>
pwsh -File plugins\linkdown\tools\build-ffmpeg.ps1 -Zip <ffmpeg gpl-shared zip>

# 2. 打包并校验
node tools\build-release.mjs `
  --out G:\codex\atoll-linkdown-release `
  --linkdown plugins\linkdown\service `
  --version 0.1.0
node tools\verify-release.mjs --dist G:\codex\atoll-linkdown-release\dist
```

发行包内包含 `linkdown.atoll-plugin`、`stable.json` 和 `SHA256SUMS.txt`。sidecar 二进制不进入 git。

## 许可证

适配层、页面和测试为 MIT；`pan-engine.exe`、无头 `link-core.exe` 与 ffmpeg 为独立 GPL-3.0 sidecar。许可证、固定上游版本和对应源码入口见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`licenses/`](licenses/)。

运行时不会自动附带个人账号、Cookie、订阅或密钥。
