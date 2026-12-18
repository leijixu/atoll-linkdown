# 隔离 Atoll 宿主验收脚本

用独立的 `ATOLL_HOME` 装候选包，启动隔离 Atoll，`/health` 确认、CDP 截图，再 `/quit` 关闭；不触碰真实 `.atoll`。

## 前提

- **必须先关闭主 Atoll**：Atoll 3.0.1 的任务栏/岛只能有一个 owner；主实例运行时第二个实例不会起独立 UI（实测会自行退出，`/health` 也不在指定端口）。
- 隔离 home 已存在（例如 `G:\atoll-linkdown\.work\accept-home`，含 `host/config/installed-plugins.json`）。
- 需要 `ATOLL_DEBUG=1`（脚本已设置）与 WebView2 远程调试端口。

## 步骤

```powershell
# 1) 装候选包进隔离 home（按宿主 plugin_install::verify 规则校验每个文件 sha256）
node tools\accept-isolated-atoll\install-into-home.mjs `
  G:\atoll-linkdown\.work\accept-home `
  G:\atoll-linkdown\.work\candidates\v0.4.7\package `
  0.4.7 `
  31c70ded11b668b05987aa69e46de40e9f5a0ccfe134895bd3eafecda1679e4d

# 2) 启动隔离 Atoll、截图、退出（主 Atoll 必须已关闭，否则会以退出码 3 拒绝）
node tools\accept-isolated-atoll\run-acceptance.mjs `
  G:\atoll-linkdown\.work\accept-home 47315 9334 G:\atoll-linkdown\.work\accept-out
```

产物：`out/health.json`、`out/targets.json`、`out/page-N.png`。

## 已验证范围

- `install-into-home.mjs`：在隔离 home 上实跑，23 个文件 sha256 全匹配（0 mismatch）。
- `run-acceptance.mjs`：安全护栏实跑（主 Atoll 在运行时退出码 3，不启动第二实例）。
- 启动 + `/health` + CDP 截图 + `/quit` 路径已实现，但尚未在「主 Atoll 已关闭」的条件下端到端跑通（0.4.4 发布时主 Atoll 正在使用）。
