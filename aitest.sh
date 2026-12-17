#!/usr/bin/env sh
# 源码目录快捷入口：先执行 npm install && npm run build。
exec node "$(dirname "$0")/dist/cli.js" "$@"