#!/usr/bin/env bash
set -euo pipefail

SHA="${1:?commit sha required}"
APP_DIR="${APP_DIR:-/opt/sleukmon}"
REPO_URL="${REPO_URL:-https://github.com/VandethMeng/SleukMonMart.git}"
NODE_BIN="${NODE_BIN:-/opt/node22/bin}"

if [ ! -x "$NODE_BIN/node" ] || [ ! -x "$NODE_BIN/npm" ]; then
  echo "Node 22 is required at $NODE_BIN"
  exit 1
fi

export PATH="$NODE_BIN:/usr/bin:$PATH"

if [ ! -d "$APP_DIR/.git" ]; then
  sudo mkdir -p "$APP_DIR"
  sudo chown "$(id -un):$(id -gn)" "$APP_DIR"
  git clone "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"
git fetch origin
git fetch origin "$SHA" || true
git checkout --force "$SHA"
git reset --hard "$SHA"

# Keep live sales, stock, photos, and receipts. Only code is replaced.
mkdir -p data/product-photos data/receipts data/labels

npm ci
npm run build

if [ -f deploy/sleukmon.service ]; then
  sudo cp deploy/sleukmon.service /etc/systemd/system/sleukmon.service
  sudo systemctl daemon-reload
  sudo systemctl enable sleukmon
fi

# Keep the Certbot HTTPS site if it already exists.
if [ ! -f /etc/nginx/conf.d/sleukmon.conf ] && [ -f deploy/nginx-sleukmon.conf ]; then
  sudo cp deploy/nginx-sleukmon.conf /etc/nginx/conf.d/sleukmon.conf
  sudo nginx -t
  sudo systemctl reload nginx
fi

sudo systemctl restart sleukmon
sleep 2
curl -fsS http://127.0.0.1:8787/api/health
echo
echo "Deployed $SHA"
