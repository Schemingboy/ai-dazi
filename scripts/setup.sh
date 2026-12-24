#!/usr/bin/env bash
# 用途：给采集和生成脚本找一个运行环境。有能用的 Python 或 Node 就直接用，没有才下载。
# 用法：bash setup.sh
# 为什么：有些电脑两样都没有。下载的是 Node 官方便携版，只放在技能目录的 .runtime 里，
#         不要管理员权限，不改 PATH 和系统设置，删掉文件夹就干净。
set -u

VERSION='v24.24.0'
# 镜像排前面：国内连官网常只有几十 KB/s（12-24 在 Mac 上实测镜像 9 秒，官网要十分钟）。校验值写死，来源不影响安全
SOURCES='https://cdn.npmmirror.com/binaries/node/ https://nodejs.org/dist/'
SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
RUNTIME="$(dirname "$SCRIPTS")/.runtime"

show() {
  echo "运行环境：$1"
  echo "采集命令：$2 \"$SCRIPTS/collect.$3\""
  echo "生成命令：$2 \"$SCRIPTS/finish.$3\" \"<材料目录>\""
}

for c in python3 python; do
  p="$(command -v "$c" 2>/dev/null)" || continue
  # Mac 没装命令行工具时，/usr/bin/python3 一运行就弹安装窗口，不能碰
  if [ "$(uname -s)" = Darwin ] && [ "$p" = "/usr/bin/$c" ] && ! xcode-select -p >/dev/null 2>&1; then continue; fi
  if "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
    show "$("$c" --version 2>&1)" "$c" py
    exit 0
  fi
done
if command -v node >/dev/null 2>&1; then
  v="$(node --version 2>/dev/null)"
  major="${v#v}"; major="${major%%.*}"
  if [ -n "$major" ] && [ "$major" -ge 18 ] 2>/dev/null; then show "Node $v" node mjs; exit 0; fi
fi
NODE="$RUNTIME/node"
if [ -x "$NODE" ] && [ "$("$NODE" --version 2>/dev/null)" = "$VERSION" ]; then
  show "Node $VERSION（本文件夹里的便携版）" "\"$NODE\"" mjs
  exit 0
fi

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "没法准备运行环境：不认识的系统 $(uname -s)。Windows 请用 setup.ps1。"; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "没法准备运行环境：这台电脑的处理器是 $(uname -m)，没有对应的 Node 便携版。"; exit 1 ;;
esac
case "$os-$arch" in
  darwin-arm64) want='a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14' ;;
  darwin-x64) want='584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272' ;;
  linux-arm64) want='b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8' ;;
  linux-x64) want='dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937' ;;
esac

echo '缺一个运行环境，我下载一份放在这个文件夹里。'
mkdir -p "$RUNTIME" || exit 1
name="node-$VERSION-$os-$arch"
pack="$RUNTIME/node.tar.gz"
got=0
for base in $SOURCES; do
  url="$base$VERSION/$name.tar.gz"
  for n in 1 2; do
    echo "下载（第 $n 次）：$url"
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL --connect-timeout 15 --max-time 420 --speed-limit 40000 --speed-time 20 -o "$pack" "$url" && got=1
    elif command -v wget >/dev/null 2>&1; then
      wget -q -T 60 -t 1 -O "$pack" "$url" && got=1
    else
      echo '这台电脑没有 curl 也没有 wget，下载不了。'; exit 1
    fi
    [ "$got" = 1 ] && break
  done
  [ "$got" = 1 ] && break
done
if [ "$got" != 1 ]; then rm -f "$pack"; echo '两个下载源都连不上，没法准备运行环境。'; exit 1; fi

if command -v shasum >/dev/null 2>&1; then actual="$(shasum -a 256 "$pack" | cut -d ' ' -f 1)"
else actual="$(sha256sum "$pack" | cut -d ' ' -f 1)"; fi
if [ "$actual" != "$want" ]; then
  rm -f "$pack"
  echo '下载的文件校验不对，已经删掉。不要使用，请换个网络再试。'
  exit 1
fi
tar -xzf "$pack" -C "$RUNTIME" "$name/bin/node" && mv -f "$RUNTIME/$name/bin/node" "$NODE" || { echo '解压失败。'; exit 1; }
rmdir "$RUNTIME/$name/bin" "$RUNTIME/$name" 2>/dev/null
rm -f "$pack"
chmod +x "$NODE"
if [ "$("$NODE" --version 2>/dev/null)" != "$VERSION" ]; then echo '下载的 Node 在这台电脑上运行不起来。'; exit 1; fi
show "Node $VERSION（本文件夹里的便携版）" "\"$NODE\"" mjs
