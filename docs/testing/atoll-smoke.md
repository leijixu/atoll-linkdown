# 测试 Atoll 安装与 Mega 验收

本文记录 `0.1.0` 在隔离 Atoll home 中的宿主级验证。里面的 `installed-plugins.json` 和 `plugin-verified` 操作是**测试用宿主内部格式**，不是面向用户的安装器，也不保证跨 Atoll 版本稳定。**不要对真实 `.atoll` home 执行这些步骤。**

## 环境

- Atoll 3.0.1，Windows x64
- 插件：`leijixu.linkdown` `0.1.0`
- 包 SHA-256：`efc0f6242bb892814e30c0ad63e491824c7e18f8dbdd07d6d0e06e329e56332d`
- 一个独立的 `ATOLL_HOME`，与真实用户 home 分离

## 安装步骤

1. 从 GitHub Release 下载 `linkdown.atoll-plugin`，核对 `SHA256SUMS.txt`。
2. 在测试 home 下解压到：

   ```text
   host/packages/leijixu.linkdown/0.1.0/<sha256>/
   ```

   解压后根目录应包含 `plugin.json`、`service/link-core.exe`、`service/pan-engine.exe` 和 `service/ffmpeg/`。

3. 在测试 home 的：

   ```text
   host/plugin-verified/leijixu.linkdown-0.1.0-<sha256>.json
   ```

   写入宿主校验记录：`schema=1`、`id=leijixu.linkdown`、`version=0.1.0`、`digest=<sha256>`，以及包内每个文件的 `size`/`mtime`。

4. 在测试 home 的 `host/config/installed-plugins.json` 增加条目：

   ```json
   {
     "manifest": "<解压包内的 plugin.json>",
     "digest": "<sha256>",
     "official": false,
     "enabled": true,
     "autostart": false
   }
   ```

   键名为 `leijixu.linkdown`。先备份原文件，再重启 Atoll；宿主会在启动时重新校验包。

5. 用隔离的 `ATOLL_HOME` 启动 Atoll。测试时另设：

   ```powershell
   $env:ATOLL_HOME = '<隔离 home>'
   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222 --remote-allow-origins=*'
   ```

## 验收结果

2026-12-12 实测：

- Atoll 设置页的插件 tab 出现 `leijixu.linkdown/main`。
- 点击「启动」后，`linkdown.view` 返回 `state=ready`。
- `pan-engine.exe` 从 `host/packages/leijixu.linkdown/0.1.0/<sha256>/` 启动。
- 页面级 Mega 测试：
  - 分享标题：`testfile.txt`
  - 文件大小：`12 B`
  - 任务状态：`completed 100%`
  - 下载内容：`helloworld!`
- 测试结束后删除临时下载文件；测试 home 中的 Magpie 仍正常提供 `/v1/models`。

这说明第三方 ID、包校验、页面加载、backend 启动和 pan-engine 下载链路都能在真实 Atoll 中工作；不表示普通用户已经有受支持的本地安装入口。
