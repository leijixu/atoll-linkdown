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

## 安装状态

当前测试的 Atoll 3.0.1 第三方插件页只提供 npm registry 搜索，没有显示本地 `.atoll-plugin` 导入入口。因此 `0.1.0` 目前是测试版，尚未提供普通用户的一键安装路径。

- 隔离测试和维护者验收使用 [`docs/testing/atoll-smoke.md`](docs/testing/atoll-smoke.md)，不要对真实 `.atoll` home 手工改配置。
- 正式用户安装要等 Atoll 提供本地包导入，或本仓提供符合体积限制的 npm 分发。
- 第三方插件没有官方 catalog 的自动更新保证。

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
