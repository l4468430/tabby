#!/usr/bin/env bash
# 在 Linux 上从源码启动 Tabby（开发模式）。
# 用法：./run.sh [传给 electron 的额外参数...]
set -eu

cd "$(dirname "$0")"

if ! command -v yarn >/dev/null 2>&1; then
    echo "没有找到 yarn。请先安装 Node.js 和 Yarn 1：https://yarnpkg.com" >&2
    exit 1
fi
if [ ! -d node_modules ]; then
    echo "还没有安装依赖。先运行：yarn" >&2
    exit 1
fi
if [ ! -f app/dist/main.js ]; then
    echo "还没有编译。先运行：yarn run build" >&2
    exit 1
fi

# Linux 上 Chromium 的沙箱要求有 root 所有的 setuid 助手程序，或者允许用户命名空间，
# 两者都没有时会在启动时直接退出。Tabby 自己在 Linux 上也会关闭这个沙箱，所以在这里显式关掉。
if [ "$(uname -s)" = "Linux" ]; then
    set -- --no-sandbox "$@"
fi

exec yarn start "$@"
