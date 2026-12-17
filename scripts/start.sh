#!/usr/bin/env sh
# Linux / macOS 启动脚本：需要先执行 scripts/install.sh 或 npm install && npm run build。
exec node "$(dirname "$0")/../dist/cli.js" "$@"