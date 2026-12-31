#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/sleukmon}"
REPO_URL="${REPO_URL:-https://github.com/VandethMeng/SleukMonMart.git}"
NODE_VERSION="${NODE_VERSION:-v22.24.0}"
NODE_DIR="${NODE_DIR:-/opt/node22}"

sudo dnf install -y nginx git curl tar xz

if [ ! -x "$NODE_DIR/bin/node" ]; then
  TMP_TGZ="/tmp/node-${NODE_VERSION}-linux-x64.tar.xz"
  curl -fsSLo "$TMP_TGZ" "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-x64.tar.xz"
  sudo mkdir -p "$NODE_DIR"
  sudo tar -xJf "$TMP_TGZ" -C "$NODE_DIR" --strip-components=1
fi

sudo mkdir -p "$APP_DIR"
sudo chown "$(id -un):$(id -gn)" "$APP_DIR"

if [ ! -d "$APP_DIR/.git" ]; then
  git clone "$REPO_URL" "$APP_DIR"
fi

echo "Bootstrap done. Keep system Node 20 for other apps. Sleuk Mon uses $NODE_DIR."
echo "Add GitHub secrets, then push to main to deploy."
