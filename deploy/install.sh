#!/usr/bin/env bash
# tml-panel 一键部署脚本 / one-click panel installer
#
# 用法 / Usage:
#   sudo bash deploy/install.sh [--cn] [--bind IP] [--port N]
#
#   --cn     中国大陆模式: Node/npm 走国内镜像, 面板区域设为 cn(GitHub/Steam 下载自动加速)
#            China mainland mode: use CN mirrors for Node/npm, set panel region to cn
#   --bind   面板监听地址(默认 127.0.0.1, 最安全; 经 VPN/反代访问请保持默认)
#   --port   面板端口(默认 8765)
#
# 脚本只部署"面板"本身; tModLoader 服务端由面板里的安装向导一键安装。
set -euo pipefail

CN=0; BIND=127.0.0.1; PORT=8765
while [[ $# -gt 0 ]]; do case "$1" in
  --cn) CN=1 ;;
  --bind) BIND="$2"; shift ;;
  --port) PORT="$2"; shift ;;
  -h|--help) grep -E '^#( |$)' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "未知参数/unknown arg: $1"; exit 1 ;;
esac; shift; done

# 仓库根目录 = 脚本所在目录的上一级
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=tml-panel
NODE_MIN=20

# ---- preflight ----
[[ $EUID -eq 0 ]] || { echo "请以 root 运行 / please run as root: sudo bash deploy/install.sh"; exit 1; }
command -v systemctl >/dev/null || { echo "需要基于 systemd 的 Linux / requires a systemd-based Linux"; exit 1; }
for b in curl tar; do command -v "$b" >/dev/null || { echo "缺少命令 $b, 请先安装"; exit 1; }; done
# unzip 是面板安装/升级 tModLoader 的硬依赖, 缺了顺手装上
if ! command -v unzip >/dev/null; then
  echo "[tml-panel] 安装 unzip ..."
  if command -v apt-get >/dev/null; then apt-get update -y >/dev/null && apt-get install -y unzip
  elif command -v dnf >/dev/null; then dnf install -y unzip
  elif command -v yum >/dev/null; then yum install -y unzip
  else echo "请手动安装 unzip 后重跑"; exit 1; fi
fi

# ---- Node >= 20: 优先用系统现成的; 否则装一份隔离版到 <repo>/.node(不污染系统) ----
NODE_BIN=""
if command -v node >/dev/null; then
  V="$(node -v | sed 's/^v//' | cut -d. -f1)"
  [[ "$V" -ge "$NODE_MIN" ]] && NODE_BIN="$(command -v node)"
fi
if [[ -z "$NODE_BIN" ]]; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64) NARCH=x64 ;;
    aarch64) NARCH=arm64 ;;
    *) echo "不支持的 CPU 架构: $ARCH"; exit 1 ;;
  esac
  NODE_VER=v20.18.1
  if [[ $CN -eq 1 ]]; then NODE_URL="https://npmmirror.com/mirrors/node/$NODE_VER/node-$NODE_VER-linux-$NARCH.tar.xz"
  else NODE_URL="https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-$NARCH.tar.xz"; fi
  echo "[tml-panel] 下载隔离版 Node $NODE_VER -> $DIR/.node"
  mkdir -p "$DIR/.node"
  curl -fL --retry 3 "$NODE_URL" -o /tmp/tmlpanel-node.tar.xz
  tar xJf /tmp/tmlpanel-node.tar.xz -C "$DIR/.node" --strip-components=1
  rm -f /tmp/tmlpanel-node.tar.xz
  NODE_BIN="$DIR/.node/bin/node"
fi
# 关键: 把选定 Node 的目录放到 PATH 最前 —— npm/vite 的 shebang 是 '#!/usr/bin/env node',
# 必须让它们解析到"这一个" Node(否则系统旧 Node 会导致 npm/vite 崩, 或完全找不到 node)
export PATH="$(cd "$(dirname "$NODE_BIN")" && pwd):$PATH"
NPM_BIN="$(dirname "$NODE_BIN")/npm"
if [[ ! -x "$NPM_BIN" ]]; then
  echo "错误: 与 Node 配套的 npm 不存在($NPM_BIN)。若用发行版 nodejs 包请另装 npm, 或删掉系统 Node 让脚本自动装隔离版。"; exit 1
fi
echo "[tml-panel] Node: $("$NODE_BIN" -v) ($NODE_BIN)"

# ---- 装依赖 + 构建前端 ----
[[ $CN -eq 1 ]] && export npm_config_registry=https://registry.npmmirror.com
cd "$DIR"
echo "[tml-panel] 安装后端依赖 ..."
"$NPM_BIN" install --no-audit --no-fund
echo "[tml-panel] 安装前端依赖并构建 ..."
( cd web && "$NPM_BIN" install --no-audit --no-fund && "$NODE_BIN" ./node_modules/vite/bin/vite.js build )

# ---- 一次性 setup token(首次打开面板设置管理员密码时输入) ----
TOKEN="$(head -c8 /dev/urandom | od -An -tx1 | tr -d ' \n')"

# ---- 生成 systemd 单元(按本机实际路径渲染) ----
REGION_LINE=""
[[ $CN -eq 1 ]] && REGION_LINE="Environment=PANEL_REGION=cn"
cat > "/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=tml-panel - tModLoader server web panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=$DIR
Environment=PANEL_BIND=$BIND
Environment=PANEL_PORT=$PORT
Environment=PANEL_SETUP_TOKEN=$TOKEN
$REGION_LINE
ExecStart=$NODE_BIN $DIR/server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
systemctl restart "$SERVICE"
sleep 2
STATE="$(systemctl is-active "$SERVICE" || true)"

echo
echo "======================================================="
echo " tml-panel 部署完成 (服务状态: $STATE)"
echo
echo "   访问地址 : http://$BIND:$PORT"
echo "   setup token(首次设置密码需要): $TOKEN"
echo
echo " ⚠ 面板默认只监听 $BIND。远程访问请用 VPN(Tailscale/"
echo "   WireGuard/ZeroTier)或 TLS 反向代理; 切勿把面板端口"
echo "   直接暴露到公网。"
echo " ▸ 打开面板后, 按安装向导一键安装 tModLoader 服务端。"
echo "======================================================="
