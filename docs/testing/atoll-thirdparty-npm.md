# Atoll 第三方 npm 搜索与安装验收

日期：2026-12-12  
宿主：Atoll 3.0.1，Windows x64  
制品：`atoll-plugin-linkdown-0.2.0.tgz`  
SHA-256：`1cd4686cd3962f226f93bcd7fcae72d0e24a6b3cb4030f05f5ce4347a5fbbe9c`

## 隔离环境

- `ATOLL_HOME=G:\atoll-linkdown\.work\accept-home`
- `ATOLL_APP_HOME=G:\atoll-linkdown\.work\accept-app`
- `ATOLL_PORT=47214`
- `ATOLL_PLUGIN_NPM_REGISTRY` 与 `ATOLL_PLUGIN_NPM_MIRROR` 指向临时 HTTPS 测试源
- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 --remote-allow-origins=*`

真实 `C:\Users\李嘉轩\.atoll` 没有参与安装。测试 home 的 `host/storage.json` 是宿主要求的归属记录；`host/config/installed-plugins.json` 中的插件条目由 Atoll 安装事务写入，不是手工伪造。

## 制品检查

1. 用 `tools/build-npm-candidate.mjs` 生成 tarball，构建器自检：
   - 根路径均为 `package/...`
   - `plugin.json.files` 与实际文件数量和 SHA-256 一致
   - 包含 `README.md`、`package.json`、两个 sidecar
   - 不包含 `service/ffmpeg/`
2. 用独立目录执行 `npm install <tarball>`，标准 npm 客户端安装成功。
3. 重复构建得到相同大小和 SHA-256，tar.gz 具有确定性。

## 测试源

Atoll 只接受 HTTPS tarball。为了不改动系统证书、DNS 或公共 npm，使用了：

- 本机 npm 兼容 registry：`GET /-/v1/search`、包元数据、tarball
- 临时公共 HTTPS 隧道，把本机 registry 暴露给隔离 Atoll

这一步验证的是 Atoll 的真实第三方 npm 实现，包括：

- `atoll-plugin-*` 命名过滤
- 精确包名与搜索结果
- npm packument 的 `dist-tags` / `versions[].dist.tarball`
- tarball 同源校验、解包、插件清单和资源摘要校验
- 安装事务、插件注册、Node backend 启动和 sidecar 启动

## 验收结果

- 默认发现词 `atoll-plugin` 返回 `atoll-plugin-linkdown@0.2.0`。
- 输入精确包名 `atoll-plugin-linkdown` 后仍返回同一结果。
- 宿主确认框显示安装第三方插件 `atoll-plugin-linkdown@0.2.0`。
- 安装完成后切换到“已安装”，卡片显示：
  - 名称：链接下载
  - 状态：运行中
  - 版本：v0.2.0
  - 数据目录：`.plugin.leijixu.linkdown`
- 宿主安装路径：
  `host/packages/leijixu.linkdown/0.2.0/1cd4686cd3962f226f93bcd7fcae72d0e24a6b3cb4030f05f5ce4347a5fbbe9c/`
- `plugin-verified` 记录与 tarball SHA-256 一致。
- 安装目录有 21 个文件、`56,209,402 B`，没有 `service/ffmpeg/`。
- `pan-engine.exe` 从安装目录启动，参数指向隔离 home 的 `.plugin.leijixu.linkdown`。
- 页面 `linkdown.view` 返回 `state=ready`、`pan.version=1.1.0`。
- Mega 测试链接被识别为 `provider=mega`。
- 真实 `.atoll` 的 `installed-plugins.json` 修改时间保持为测试前的 `2026-12-12 02:21:52`。

## 不能从这个结果推出的结论

- 不能在 README 或简历里写“已发布到 npm”：公共 registry 上还没有这个包。
- 不能写“npm 镜像已同步”：临时测试源不代表 npmjs/npmmirror。
- 不能写“完整视频下载可用”：候选包没有 ffmpeg，未重跑合并/转码下载。
- 不能把第三方通道验收当成官方 catalog 或 GitHub Release 验收。

## 清理

验收结束后应停止隔离 Atoll、临时隧道和本机 registry。测试 home、候选 tarball 和截图类证据保留在 `G:\atoll-linkdown\.work` 下供复查。
