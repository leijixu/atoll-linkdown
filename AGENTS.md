# Atoll Linkdown 仓库约定

- 这是单插件独立仓，插件 ID 固定为 `leijixu.linkdown`，数据目录固定为 `.plugin.leijixu.linkdown`。
- 首版范围只包含“视频 + Mega 公开分享”，不要因为上游有能力就扩大宣传或默认启用。
- `plugins/linkdown/service/` 与 `plugins/linkdown/.tools/` 是构建产物，不进入 git。
- 构建/候选包/隔离验收 home/上游依赖等统一放在仓库内 `.work/`（已 gitignore）；不要在仓库外散落临时目录。
- 修改插件代码后先跑 `node --test plugins/linkdown/service.test.mjs`，再重新打包并执行 `node tools\verify-release.mjs --dist <dist>`。
- 发布包必须包含 GPL 许可证、对应源码说明和 SHA-256；不要提交账号、Cookie、订阅或密钥。
