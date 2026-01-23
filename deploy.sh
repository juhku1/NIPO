#!/bin/bash
# deploy.sh - Deploys web UI to ESP32 (LittleFS) and Cloudflare Worker
# Ensures identical UI on both targets by syncing from web-ui folder

set -e

# Paths
ESP32_DIR="esp32"
WEBUI_DIR="web-ui"
CLOUDFLARE_DIR="cloudflare-worker"

# 1. Sync web UI to ESP32 data folder
echo "[1/4] Syncing web UI to ESP32 data folder..."
rm -rf "$ESP32_DIR/data"
mkdir -p "$ESP32_DIR/data"
cp -r "$WEBUI_DIR"/* "$ESP32_DIR/data/"

# 2. Build and upload web UI to ESP32 LittleFS
cd "$ESP32_DIR"
echo "[2/4] Uploading web UI to ESP32 LittleFS..."
pio run --target uploadfs
cd ..

echo "[3/4] Syncing web UI to Cloudflare Worker static assets..."
# Remove old assets, copy new UI
rm -rf "$CLOUDFLARE_DIR/static"
mkdir -p "$CLOUDFLARE_DIR/static"
cp -r "$WEBUI_DIR"/* "$CLOUDFLARE_DIR/static/"

# 4. Deploy Cloudflare Worker (wrangler must be configured)
echo "[4/4] Deploying Cloudflare Worker..."
cd "$CLOUDFLARE_DIR"
npx wrangler deploy
cd ..

echo "✓ Deployment complete. Web UI is now identical on ESP32 and Cloudflare."
