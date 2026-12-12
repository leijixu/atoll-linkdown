# Atoll 第三方 npm 包结构规范（实测对照）

日期：2026-12-12
样例：`@fish-under-sea/atoll-plugin-feishu@3.0.1`（49,111 B）、`@fish-under-sea/atoll-plugin-clash@3.0.1`（27,446,601 B）
宿主：Atoll 3.0.1，Windows x64

## 结论先行

Atoll「第三方插件」页只从 npm registry（官方源 + npmmirror）检索 `atoll-plugin-*` 命名的包。
**能被安装的 npm 包 = 包根目录放一个 `<名字>.atoll-plugin` 单文件 + 一个只做 SHA-256 校验与复制的 `bin/install.mjs`。**
0.2.0 的“解包目录 + plugin.json 清单”形态不符合这份样例，v0.2 已改为样例形态。

## 样例逐项拆解

`npm pack @fish-under-sea/atoll-plugin-feishu@3.0.1` 解包后：

```text
package/
  package.json
  feishu.atoll-plugin        ← 45,735 B，ZIP 容器
  bin/install.mjs            ← 888 B，可执行入口
  README.md
  LICENSE
  THIRD_PARTY_NOTICES.md
  licenses/                  ← clash 包里有 licenses/mihomo.txt
```

`package.json`（逐字字段）：

```json
{
  "name": "@fish-under-sea/atoll-plugin-feishu",
  "version": "3.0.1",
  "description": "Atoll 官方飞书通知插件（按需单包）",
  "type": "module",
  "bin": {"atoll-plugin-feishu": "bin/install.mjs"},
  "files": ["feishu.atoll-plugin", "bin/install.mjs", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "licenses"],
  "engines": {"node": ">=24.0.0"},
  "license": "MIT",
  "repository": {"type": "git", "url": "git+https://github.com/Fish-under-sea/Atoll-Plugins.git"},
  "homepage": "https://github.com/Fish-under-sea/Atoll-Plugins/releases/tag/v3.0.1",
  "publishConfig": {"access": "public"}
}
```

`bin/install.mjs`：读取同包根目录的 `*.atoll-plugin`，用**写死的 SHA-256** 比对，不匹配即抛错；
通过后 `mkdir -p --out` 并以 `flag:'wx'` 写出 `--out/<同名文件>`（已存在就停止，不覆盖）；
不跑 npm 安装脚本、不联网、不执行插件代码。

`*.atoll-plugin` 容器：**ZIP**（`PK\x03\x04`，deflate，UTF-8 名字标志 `0x0800`），
根目录直接是 `plugin.json` + 资源，有一份 `plugin.json.files` 的 SHA-256 清单（`plugin.json` 自己不在清单里）。
飞书包共 16 个条目：`LICENSE`、`README.md`、`THIRD_PARTY_NOTICES.md`、`bridge.js`、`plugin.json`、
`plugins/feishu/*`、`shared/*`。这与 0.1.0 完整包的 `linkdown.atoll-plugin` 是同一容器格式。

## 给 leijixu.linkdown 的落点

| 项 | 取值 |
| --- | --- |
| 包名 | `@leijixu/atoll-plugin-linkdown`（scope 按官方 `@fish-under-sea/*` 惯例；`bin` 名仍为 `atoll-plugin-linkdown`） |
| 版本 | `0.2.2` |
| 容器 | `linkdown.atoll-plugin`（ZIP） |
| bin | `atoll-plugin-linkdown → bin/install.mjs` |
| 装了什么 | 只含插件树，不含 `service/ffmpeg/` |
| 数据目录 | `.plugin.leijixu.linkdown`（沿用，不改） |

## 构建与校验

```powershell
node tools\build-npm-candidate.mjs --out G:\codex\atoll-linkdown-npm-candidate-v0.2.2-verify `
  --linkdown G:\codex\atoll-linkdown-service-0.2.1-dev3 --version 0.2.2 `
  --package-name @leijixu/atoll-plugin-linkdown
node tools\verify-release.mjs --npm-dist G:\codex\atoll-linkdown-npm-candidate-v0.2.2-verify\dist
```

包名带 scope 时，tarball 文件名按 npm 惯例去掉 scope：
`leijixu-atoll-plugin-linkdown-0.2.2.tgz`。

构建器自检：ZIP 读写回环、`plugin.json.files` 与实际文件互证、`package.json` 字段契约、
`bin/install.mjs` 的 SHA 与 ZIP 一致、tarball < 100 MB、重复构建字节一致（确定性）。
