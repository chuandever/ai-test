#!/usr/bin/env sh
# Linux / macOS 安装脚本：检查 Node 版本、安装依赖并构建。
set -e
cd "$(dirname "$0")/.."

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js。请先安装 Node.js 22 或更高版本：https://nodejs.org/"
  exit 1
fi

MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$MAJOR" -lt 22 ]; then
  echo "需要 Node.js 22 或更高版本，当前为 $(node -v)。"
  exit 1
fi

# 默认使用系统 Edge / Chrome；需要内置 Chromium 时再执行 npx playwright install chromium。
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

npm run build

echo ""
echo "安装完成。运行方式："
echo "  ./scripts/start.sh --help"
echo "  node dist/cli.js --help"