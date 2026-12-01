#!/usr/bin/env bash
# 在 Linux 上编译 Tabby 的 release 安装包（deb、rpm、pacman、AppImage 和 tar.gz），产物在 dist/ 目录。
# 用法：./build-release.sh [--skip-build] [--dry-run]
#   --skip-build    沿用之前 `yarn run build` 的产物，只做打包
#   --dry-run       做完检查、列出要执行的步骤，但不真的执行
# 环境变量：
#   TARGETS=deb,tar.gz   只生成这些格式的包，逗号分隔；默认 deb,tar.gz,rpm,pacman,appimage
#                        没装 fpm 时可以只留 tar.gz,appimage
#   ARCH=arm64           目标架构，默认 x64
set -Eeu

cd "$(dirname "$0")"

skip_build=false
dry_run=false
for arg in "$@"; do
    case "$arg" in
        --skip-build) skip_build=true ;;
        --dry-run) dry_run=true ;;
        *) echo "未知参数：$arg" >&2; echo "用法：$0 [--skip-build] [--dry-run]" >&2; exit 1 ;;
    esac
done

if ! command -v yarn >/dev/null 2>&1; then
    echo "没有找到 yarn。请先安装 Node.js 和 Yarn 1：https://yarnpkg.com" >&2
    exit 1
fi
if [ ! -d node_modules ]; then
    echo "还没有安装依赖。先运行：yarn" >&2
    exit 1
fi
# 版本号取自最近的一个 git tag（scripts/vars.mjs 里的 git describe --tags）
if ! git describe --tags >/dev/null 2>&1; then
    echo "这个仓库没有 git tag，而版本号是从最近的 tag 得到的。先拉一次：" >&2
    echo "    git fetch https://github.com/Eugeny/tabby.git --tags" >&2
    exit 1
fi

export ARCH="${ARCH:-x64}"
export TARGETS="${TARGETS:-deb,tar.gz,rpm,pacman,appimage}"
export USE_SYSTEM_FPM=true   # 和 CI 一样：用系统里的 fpm，而不是 electron-builder 自带的那个

echo "编译 Tabby $(git describe --tags | sed 's/^v//')，Linux $ARCH，包的格式：$TARGETS"
echo

# --- 工具链检查 ------------------------------------------------------------------------------------
# 以下是 Ubuntu/Debian 的包名；别的发行版请装对应的包
apt_line='sudo apt install build-essential python3 make pkg-config libfontconfig1-dev libsecret-1-dev libarchive-tools libnss3 libatk1.0-0 libatk-bridge2.0-0 libgdk-pixbuf2.0-0 libgtk-3-0 libgbm1'
missing_tools=()
for tool in cc make python3 pkg-config; do
    command -v "$tool" >/dev/null 2>&1 || missing_tools+=("$tool")
done
if ! pkg-config --exists fontconfig libsecret-1 2>/dev/null; then
    missing_tools+=("libfontconfig-dev" "libsecret-1-dev")
fi
if [ "${#missing_tools[@]}" -gt 0 ]; then
    echo "缺少编译原生模块要用的工具或开发库：${missing_tools[*]}" >&2
    echo "在 Ubuntu/Debian 上可以这样装：" >&2
    echo "    $apt_line" >&2
    exit 1
fi

# deb、rpm、pacman 这三种包是用 fpm（一个 Ruby 程序）打的
if printf '%s' "$TARGETS" | /usr/bin/env grep -Eq '(^|,)(deb|rpm|pacman)(,|$)'; then
    if ! command -v fpm >/dev/null 2>&1; then
        echo "生成 deb、rpm 或 pacman 包需要 fpm，但没有找到。可以这样装：" >&2
        echo "    sudo apt install ruby-dev && sudo gem install fpm" >&2
        echo "或者只生成别的格式，例如：TARGETS=tar.gz,appimage $0" >&2
        exit 1
    fi
fi

# --- 要执行的步骤 ---------------------------------------------------------------------------------
# 有一步失败时就停（set -e），下面这些话在那种情况下才打印
on_failure () {
    echo
    echo "编译中断了。" >&2
    echo "打包时要从 GitHub 下载 Electron 和它的工具，网络慢的话一次下载超过十分钟就会超时：再运行一次即可，已经下载的会留着。" >&2
    echo "自己有镜像的话，可以用 ELECTRON_BUILDER_BINARIES_MIRROR 指给那些工具。" >&2
}
trap on_failure ERR

step () {
    # $1 要执行的命令；$2 这一步做什么；$3 为 "skip" 时跳过
    if [ "${3:-}" = skip ]; then
        return
    fi
    if $dry_run; then
        echo "将执行：$1"
        return
    fi
    echo "=== $2 ..."
    eval "$1"
    echo
}

step 'yarn run build' '编译主程序和各个插件（webpack）' "$($skip_build && echo skip)"
step 'node scripts/prepackage-plugins.mjs' '把各个插件连同它们的生产依赖收进 builtin-plugins/'
step 'node scripts/build-linux.mjs' '用 electron-builder 打包'

if $dry_run; then
    echo
    echo "这是演练，什么都没有编译。去掉 --dry-run 再运行一次。"
    exit 0
fi

echo
echo "完成，安装包在 dist/ 目录："
ls -lh dist/tabby-* 2>/dev/null || { echo "没有找到产物" >&2; exit 1; }
