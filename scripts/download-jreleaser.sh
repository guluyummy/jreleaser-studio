#!/usr/bin/env bash
# [注] CI 与 Windows 请优先使用跨平台脚本 `node scripts/download-jreleaser.mjs`
#      （见 .github/workflows/release.yml；零额外依赖，不依赖 curl/unzip/python3）。
#      本 .sh 保留供本地 Unix（macOS/Linux）使用，与 .mjs 行为一致：默认最新版，
#      可用 JRELEASER_VERSION 固定版本；Windows 的 Git Bash 仍可运行但非首选。
# 下载最新版 JReleaser standalone 资产，解压到 src-tauri/resources/jreleaser/
# 支持：macOS (Darwin) arm64/x86_64、Windows (MINGW/MSYS/CYGWIN/PowerShell Git-Bash) x86_64/aarch64
# 不使用任何 token（公开 release 资产无需鉴权）。
set -euo pipefail

REPO="jreleaser/jreleaser"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DEST_DIR="$ROOT_DIR/src-tauri/resources/jreleaser"

# ---- 按当前系统/架构选择资产 ----
uname_s="$(uname -s)"
uname_m="$(uname -m)"
case "$uname_m" in
  arm64|aarch64) ARCH="aarch64" ;;
  x86_64|amd64)  ARCH="x86_64" ;;
  *) echo "不支持的架构: $uname_m" >&2; exit 1 ;;
esac
case "$uname_s" in
  Darwin) OS="osx" ;;
  Linux)  OS="linux" ;;
  MINGW*|MSYS*|CYGWIN*) OS="windows" ;;
  *) echo "不支持的操作系统: $uname_s（Windows 请在 Git Bash / MSYS2 中运行本脚本）" >&2; exit 1 ;;
esac

# ---- 定位最新版（GitHub API，无 token）----
API_URL="https://api.github.com/repos/${REPO}/releases/latest"
API_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$API_URL")"

TAG="$(printf '%s' "$API_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"])' 2>/dev/null \
  || printf '%s' "$API_JSON" | grep -oE '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' | head -n1 | sed -E 's/.*"([^"]+)"$/\1/')"
VERSION="${TAG#v}"
ASSET="jreleaser-standalone-${VERSION}-${OS}-${ARCH}.zip"
URL="https://github.com/${REPO}/releases/download/${TAG}/${ASSET}"

echo "JReleaser 最新版: ${TAG}"
echo "目标资产: ${ASSET}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
ZIP_PATH="$TMP_DIR/$ASSET"

echo "下载: $URL"
curl -fL --progress-bar -o "$ZIP_PATH" "$URL"

echo "解压到: $DEST_DIR"
rm -rf "$DEST_DIR"
mkdir -p "$DEST_DIR"
unzip -q -o "$ZIP_PATH" -d "$TMP_DIR/extracted"

# 官方 zip 内部结构：jreleaser-standalone-<ver>-<os>-<arch>/{bin,lib}/...
# 展平一层，使 bin/jreleaser(.bat/.exe) 直接位于 resources/jreleaser/bin/ 下。
SRC_DIR="$(find "$TMP_DIR/extracted" -maxdepth 1 -type d -name '*standalone*' | head -n1)"
if [ -z "$SRC_DIR" ] || [ ! -d "$SRC_DIR/bin" ]; then
  SRC_DIR="$TMP_DIR/extracted"
fi
cp -R "$SRC_DIR/." "$DEST_DIR/"

# Unix 侧赋予可执行权限；Windows 的 jreleaser.bat 由 cmd 直接执行，无需 chmod，先行兼容即可。
chmod +x "$DEST_DIR/bin/jreleaser" 2>/dev/null || true
chmod +x "$DEST_DIR/bin/"* 2>/dev/null || true

echo "已安装到: $DEST_DIR"
ls -la "$DEST_DIR/bin" | head -n 20

# ---- 版本验证（Windows 运行 .bat 需经 cmd）----
if [ -f "$DEST_DIR/bin/jreleaser" ]; then
  "$DEST_DIR/bin/jreleaser" --version
elif [ -f "$DEST_DIR/bin/jreleaser.bat" ]; then
  cmd.exe //c "$(cygpath -w "$DEST_DIR/bin/jreleaser.bat" 2>/dev/null || echo "$DEST_DIR/bin/jreleaser.bat") --version" || \
    "$DEST_DIR/bin/jreleaser.bat" --version
else
  echo "错误: 未在 $DEST_DIR/bin 找到 jreleaser 可执行文件" >&2
  exit 1
fi
