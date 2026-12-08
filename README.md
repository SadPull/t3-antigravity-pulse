# T3 Code Antigravity Pulse

为 **T3 Code (Beta)** 深度适配的 [**Antigravity Dashboard (`wycocoyu/agy-context-dashboard`)**](https://github.com/wycocoyu/agy-context-dashboard) 独立二改发行版，内置 **每日自动同步上游发布 (GitHub Actions)** 与 **T3 Code 应用内一键校验热更新**。

A self-contained **T3 Code** edition of [**Antigravity Dashboard (`wycocoyu/agy-context-dashboard`)**](https://github.com/wycocoyu/agy-context-dashboard) featuring automated daily upstream release syncing via GitHub Actions and built-in one-click SHA-256 verified hot-updates directly inside T3 Code.

---

## 核心特性 / Highlights

- **原生 Shadow DOM 状态栏直接挂载到 T3 Code**：实时显示生成速率 (TPS)、会话 Token、缓存命中率、上下文占比（含 v1.0.24 居中分段圆环饼图）、模型池配额与耗尽预测、实时运行会话跳转、费用估算与会话审计。
- **独立 Web 仪表盘**：本地 `http://127.0.0.1:3427/` 提供完整面板（含 v1.0.24 专属配色主题预设与轻量/自定义背景壁纸、请求日志与跨会话洞察）。
- **T3 Code 配额桥接**：本地 `http://127.0.0.1:3426/quotas` 接入 T3 Code 原生 `Usage -> Limits` 面板，并生成静态 SVG 主题兜底条。
- **每日 GitHub Actions 自动捕获上游更新**：
  - 每天自动检测 `wycocoyu/agy-context-dashboard` 的最新稳定 Release，校验上游 `.sha256` 并同步至 `upstream/`。
  - 自动运行兼容性验证（`scripts/verify-t3-compat.mjs`）与更新器单元测试（`tests/test_t3_updater.py`）：
    - **通过**：自动打包自包含压缩包 `t3-antigravity-pulse-<version>.zip` + `.sha256` 并发布 GitHub Release。
    - **上游破坏性变更导致失败**：拒绝发布坏包，并自动创建 GitHub Issue 提醒适配。
- **T3 Code 内置更新源直连本仓库 Releases**：
  - 每 2 小时静默检查 `SadPull/t3-antigravity-pulse` 最新 Release，有新版时状态栏自动点亮绿色版本徽标。
  - 点击 **检查更新 → 更新 → 重新加载插件**，后台自动校验 SHA-256、备份旧版、原子替换并热重载状态栏，**无需重启 T3 Code**，且完全不触碰 `~/.gemini/config/plugins/antigravity-pulse`。

---

## 快速安装 / Install (Windows)

```powershell
irm https://raw.githubusercontent.com/SadPull/t3-antigravity-pulse/main/t3/install.ps1 | iex
```

如需重启 T3 Code 并开启本地回环调试端口以挂载交互式状态栏，运行安装好的快捷脚本：

```cmd
%USERPROFILE%\.t3\bin\relaunch-t3-pulse.cmd
```

---

## 手动触发命令行更新 / CLI Auto-Update

除了在 T3 Code 界面里直接点击 **检查更新** 外，也可以通过命令行一键更新并热重载：

```powershell
python -B "$env:USERPROFILE\.t3\plugins\t3-antigravity-pulse\t3\t3-update-worker.py" auto-update
```

---

## 目录结构 / Repository Structure

- `upstream/`：自动同步自 `wycocoyu/agy-context-dashboard` 官方 Release 的运行时代码（保持干净分离，避免合并冲突）。
- `t3/`：T3 Code 专属适配层（`t3-pulse-runtime.mjs`、`antigravity-quota-bridge.pyw`、`t3-pulse-launcher.pyw`、`t3-update-worker.py`、`relaunch-t3-pulse.cmd`、`install.ps1`）。
- `scripts/`：`sync-upstream.py`（上游同步）、`verify-t3-compat.mjs`（兼容性门禁）、`build-release.py`（发布打包与自检）。
- `.github/workflows/sync-upstream.yml`：每日自动巡检、验证并发布新版本。
- `.github/workflows/release.yml`：推送 `v*` 标签或手动触发发布（支持 `v1.0.24-t3.1` 形式的 T3 专属修补版）。

---

## 致谢与协议 / Credits & License

本项目基于 MIT 协议的 [**wycocoyu/agy-context-dashboard**](https://github.com/wycocoyu/agy-context-dashboard) 二次适配，延续 MIT License（见 [LICENSE](LICENSE)）。
