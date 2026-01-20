#!/bin/bash
# deploy.sh - Deploys web UI to ESP32 (LittleFS) and Cloudflare Worker
# Ensures identical UI on both targets and uploads Cloudflare Worker code

set -e

# Paths
ESP32_DIR="esp32"
WEBUI_DIR="web-ui"
CLOUDFLARE_DIR="cloudflare-worker"

# 1. Build and upload web UI to ESP32 LittleFS
cd "$ESP32_DIR"
echo "[1/3] Uploading web UI to ESP32 LittleFS..."
pio run --target uploadfs
cd ..

echo "[2/3] Syncing web UI to Cloudflare Worker static assets..."
# Remove old assets, copy new UI
rm -rf "$CLOUDFLARE_DIR/static"
mkdir -p "$CLOUDFLARE_DIR/static"
cp -r "$WEBUI_DIR"/* "$CLOUDFLARE_DIR/static/"

# 3. Deploy Cloudflare Worker (wrangler must be configured)
echo "[3/3] Deploying Cloudflare Worker..."
cd "$CLOUDFLARE_DIR"
wrangler publish
cd ..

echo "✓ Deployment complete. Web UI is now identical on ESP32 and Cloudflare."
