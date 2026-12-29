#!/usr/bin/env bash
# MedChat Next 启动脚本（Git Bash / macOS / Linux）
# 用法：./start.sh [--two] [--fresh] [-p 9527] [--server-only] ...
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[MedChat] 未找到 node，请安装 Node.js 22+" >&2
  exit 1
fi

exec node scripts/dev-start.mjs "$@"
