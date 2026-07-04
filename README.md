# 🌳 tml-panel

**tModLoader 专用服 Web 管理面板** —— 一键部署面板、一键安装 tModLoader、一键开服。

A web panel purpose-built for **tModLoader dedicated servers**: one-click panel deploy, one-click tModLoader install, one-click server start. *(Bilingual UI — English & 中文, switchable in the top bar; auto-detected from your browser.)*

> 📖 **图文部署教程（含每一步截图）**：[从零开一个 tModLoader 服务器 · koishivi.xyz](https://koishivi.xyz/blog/02-tml-panel-tmodloader-deploy)
> **Step-by-step tutorial with screenshots** → [koishivi.xyz](https://koishivi.xyz/blog/02-tml-panel-tmodloader-deploy)

## 功能

- **一键安装 tModLoader 服务端**：安装向导自动完成 下载本体(GitHub release) → 生成 serverconfig → 注册 systemd 服务 → 首次启动(自动装 .NET、自动生成世界)，可选装 steamcmd
- **服务管理**：启动/停止/重启、实时日志(SSE)、CPU/内存/磁盘/在线人数监控
- **游戏控制台**：网页里直接发 `save` / `say` / `kick` 等服务器命令（FIFO 直通服务端 stdin）
- **本体一键升级**：检测 GitHub 最新版 → 下载 → 自动备份 → 停服覆盖 → 健康检查 → **失败自动回滚**
- **Steam 工坊模组管理**：站内搜索（需自备 Steam Web API Key）、订阅下载、**递归自动补前置**、检查更新一键更新（带版本归档与回滚）、pin 到历史版本
- **世界存档备份**：停服/重启前自动备份、每小时增量检查、一键恢复；每个世界独立保留 N 份
- **可视化 serverconfig**：世界/难度/端口/密码等全部图形化编辑，支持开服档案（世界+配置+模组 组合预设）一键切换
- **文件管理**：默认 jail 在 tModLoader 目录内的网页文件管理器（上传/下载/在线编辑）
- **中国大陆友好**：`--cn` 模式下 Node/npm/GitHub 下载自动走国内可用源，Steam API 自动降级兼容

## 快速开始

要求：**Linux (x86_64) + systemd + root**（Debian/Ubuntu/RHEL 系已测试路径最全）。

```bash
# Debian/Ubuntu 最小系统可能没预装 git/curl：
apt update && apt install -y git curl        # (RHEL 系: dnf install -y git curl)

git clone https://github.com/KoishiVI2035/tml-panel.git
cd tml-panel
sudo bash deploy/install.sh          # 国际网络
sudo bash deploy/install.sh --cn     # 中国大陆服务器加这个
```

脚本结束会打印**访问地址**和一次性 **setup token**。因为面板默认只监听 `127.0.0.1`，从自己电脑访问云服务器时先做 SSH 端口转发：

```bash
ssh -L 8765:127.0.0.1:8765 root@<你的服务器IP>
# 然后本机浏览器打开 http://127.0.0.1:8765
```

打开面板 → 输入 token 并设置管理员密码 → 按安装向导一键安装 tModLoader → 开服。

> 装完想让玩家连上：在云厂商安全组/防火墙放行**游戏端口**（默认 7777/TCP）。**面板端口不要暴露公网**。

## 安全模型（务必阅读）

| 项 | 默认 | 说明 |
|---|---|---|
| 监听地址 | `127.0.0.1` | 远程管理请走 VPN（Tailscale/WireGuard/ZeroTier）或 TLS 反代（`PANEL_TRUST_PROXY=1`），**不要**绑 `0.0.0.0` |
| 运行用户 | root | 安装 systemd 服务/管理进程需要；这意味着**面板登录密码等同服务器管理权**，请设强密码 |
| 首次设密 | 需要 setup token | 防止"端口先可达、密码后设置"期间被抢注 |
| 文件管理 | jail 在 `TMOD_DIR` | `PANEL_FS_UNRESTRICTED=1` 可放开全盘（危险，勿在公网环境使用） |
| 鉴权 | bcrypt + session + CSRF + 登录限流 | 全部 API 需登录 |

## 配置（环境变量）

用 `sudo systemctl edit tml-panel` 创建 drop-in 覆盖（**重跑安装脚本升级面板时 drop-in 不会被覆盖**，比直接改主 unit 安全）：

```ini
[Service]
Environment=TMOD_DIR=/data/tmod
Environment=TML_GH_PROXY=https://your-mirror
```

改完 `sudo systemctl restart tml-panel`。可用变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PANEL_BIND` | `127.0.0.1` | 面板监听地址 |
| `PANEL_PORT` | `8765` | 面板端口 |
| `PANEL_REGION` | `intl` | `cn` = 大陆模式（下载源顺序/Steam API 协议） |
| `PANEL_SERVICE` | `tmodloader` | 游戏服 systemd 服务名 |
| `TMOD_DIR` | `/opt/tmod` | tModLoader 数据目录（世界/模组/配置都在这） |
| `STEAMCMD` | `/opt/steamcmd/steamcmd.sh` | steamcmd 路径 |
| `STEAM_API_BASE` | 按区域 | 自定义 Steam Web API 代理 |
| `TML_GH_PROXY` | 无 | 自定义 GitHub 加速镜像（排在最前） |
| `PANEL_FS_ROOT` | `TMOD_DIR` | 文件管理根目录（**须包含 `TMOD_DIR`**，否则模组上传等功能失效） |
| `PANEL_FS_UNRESTRICTED` | 关 | `1` = 文件管理放开全盘（危险） |
| `PANEL_TRUST_PROXY` | 关 | `1` = 在 TLS 反代之后运行（正确设置 hop 数） |
| `PANEL_SETUP_TOKEN` | 安装脚本随机生成 | 首次设密码用的一次性 token；设完密码即失效 |
| `WORLD_BACKUP_KEEP` | `5` | 每个世界保留的备份份数 |

> **镜像信任**：`--cn` 模式默认优先经第三方 GitHub 加速镜像下载 tModLoader；面板会用官方 GitHub API 返回的资产字节数校验下载内容以防篡改，但仍建议在意供应链的用户改用 `intl`（直连 GitHub）或自建可信 `TML_GH_PROXY`。

## 边界与限制

- **单实例**：一个面板管一个 tModLoader 服（多实例在 roadmap）
- **Linux + systemd + x86_64**：steamcmd 是 32 位 x86 程序，ARM 机器工坊功能不可用；不支持 Windows/macOS/无 systemd 环境
- **裸机部署**：面板通过 systemd 管理宿主机服务，暂无 Docker 方案（roadmap）
- Steam Web API Key 需自行申请（[steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey)），仅站内搜索/自动补前置需要；不填也能用粘贴工坊链接、上传 .tmod 的方式装模组

## 常见问题

**首次启动很慢/健康检查超时？** 首启要下载 .NET 运行时并生成世界，弱网下可能超过 10 分钟。看"管理"页实时日志确认进度即可，无需干预。

**大陆服务器 GitHub 下载失败？** 用 `--cn` 部署或设 `PANEL_REGION=cn`；还不行就自建镜像并设 `TML_GH_PROXY`。

**工坊搜索不可用？** 需要 Steam Web API Key（面板"添加模组"页粘贴保存）。注意 key 申请页需要能访问 steamcommunity.com。

**升级面板本身？** `cd tml-panel && git pull && sudo bash deploy/install.sh`（幂等，会重新构建并重启面板；`--cn` 记得带上）。

---

# English

**tml-panel** is a web panel purpose-built for tModLoader dedicated servers — the mod-lifecycle features generic game panels don't have:

- One-click tModLoader install wizard (GitHub release download → serverconfig → systemd unit → first boot with automatic .NET setup & world generation)
- Start/stop/restart, live logs (SSE), resource & player monitoring, in-browser **server console** (FIFO → stdin)
- One-click tModLoader engine upgrade with backup, health check and **automatic rollback**
- Steam Workshop mod management: in-panel search (bring your own Steam Web API key), **recursive dependency resolution**, one-click updates with version archive & rollback, pin to older versions
- World-aware backups (auto before stop/restart + hourly if changed), visual serverconfig editor, server profiles
- File manager jailed to the tModLoader directory by default

**Requirements**: Linux (x86_64) with systemd, root. **Quick start**:

```bash
git clone https://github.com/KoishiVI2035/tml-panel.git && cd tml-panel
sudo bash deploy/install.sh
```

The script prints the panel URL and a one-time setup token. The panel binds to `127.0.0.1` by default — access it via VPN (Tailscale/WireGuard) or a TLS reverse proxy (`PANEL_TRUST_PROXY=1`); never expose the panel port publicly. See the table above for all environment variables.

**Known limitations**: single instance, bare-metal systemd only (no Docker yet), Workshop features require 32-bit x86 steamcmd (unavailable on ARM). UI is bilingual (English/中文); server-side error messages are still Chinese-only for now.

## License

[MIT](LICENSE)
