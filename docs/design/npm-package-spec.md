# Atoll 第三方 npm 包结构规范（实测对照）

日期：2026-12-12
样例：`@fish-under-sea/atoll-plugin-feishu@3.0.1`（49,111 B）、`@fish-under-sea/atoll-plugin-clash@3.0.1`（27,446,601 B）
宿主：Atoll 3.0.1，Windows x64

## 结论先行（2026-12-12 修正）

官方样例 `@fish-under-sea/atoll-plugin-*` 是**官方商店**的 npm 来源格式：包根放一个
`<名字>.atoll-plugin` 单文件 + `bin/install.mjs`。它**不是**第三方页的安装契约。

Atoll 3.0.1 第三方页的 `plugin_thirdparty.rs::obtain` 要求的是**裸插件树**：
npm tarball 的 `package/` 根直接是 `plugin.json` + `README.md` + 所有资源；除
`plugin.json` 外，tarball 里每个文件都必须列入 `plugin.json.files`，宿主会做数量与
SHA-256 校验。它不会解包嵌套的 `.atoll-plugin`。

`0.2.2` 按官方样例做成嵌套单文件，第三方页安装报“这个 npm 包不是 Atoll 插件：缺少
plugin.json”。`0.2.3` 起改为裸插件树。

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

## 给 leijixu.linkdown 的落点（0.2.3）

| 项 | 取值 |
| --- | --- |
| 包名 | `atoll-plugin-linkdown`（无 scope，发布账号 `pfmarin`） |
| 版本 | `0.2.3` |
| 容器 | 裸插件树：`package/plugin.json` + `package/README.md` + 资源；无嵌套 `.atoll-plugin`、无 `bin/` |
| bin | 无（第三方页直接解包插件树） |
| 装了什么 | 只含插件树，不含 `service/ffmpeg/` |
| 数据目录 | `.plugin.leijixu.linkdown`（沿用，不改） |

## 构建与校验

```powershell
node tools\build-npm-candidate.mjs --out G:\codex\atoll-linkdown-npm-candidate-v0.2.3-verify `
  --linkdown G:\codex\atoll-linkdown-service-0.2.1-dev3 --version 0.2.3
node tools\verify-release.mjs --npm-dist G:\codex\atoll-linkdown-npm-candidate-v0.2.3-verify\dist
```

构建器也支持 `--package-name @scope/atoll-plugin-<名字>`，但本阶段最终采用无 scope 名；
tarball 文件名为 `atoll-plugin-linkdown-0.2.3.tgz`。`plugin.json.files` 必须包含
`package.json` 与 `README.md`，否则 Atoll 的数量校验会失败。

构建器自检：ZIP 读写回环、`plugin.json.files` 与实际文件互证、`package.json` 字段契约、
`bin/install.mjs` 的 SHA 与 ZIP 一致、tarball < 100 MB、重复构建字节一致（确定性）。
