#!/bin/bash
# NIPO Deployment Script
# Automates firmware and worker deployment

set -e  # Exit on error

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ESP32_DIR="$ROOT_DIR/esp32"
WEBUI_DIR="$ROOT_DIR/web-ui"
WORKER_DIR="$ROOT_DIR/cloudflare-worker"

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${BLUE}╔════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║   NIPO Deployment Script              ║${NC}"
echo -e "${BLUE}╚════════════════════════════════════════╝${NC}"
echo ""

# Function to sync Web UI files to ESP32 data directory
sync_web_ui() {
    echo -e "${YELLOW}[Web UI] Syncing files to ESP32 data directory...${NC}"
    
    # Create data directory if it doesn't exist
    mkdir -p "$ESP32_DIR/data"
    
    # Sync web-ui files to esp32/data
    rsync -av --delete \
        "$WEBUI_DIR/" "$ESP32_DIR/data/" \
        --exclude='.git' \
        --exclude='README.md'
    
    echo -e "${GREEN}✓ Web UI files synced to esp32/data/${NC}"
}

# Function to upload ESP32 firmware
upload_esp32_firmware() {
    echo -e "${YELLOW}[ESP32] Uploading firmware and filesystem...${NC}"
    
    cd "$ESP32_DIR"
    
    # Check if PlatformIO is installed
    if ! command -v pio &> /dev/null; then
        echo -e "${RED}Error: PlatformIO not found. Install with: pip install platformio${NC}"
        exit 1
    fi
    
    # Sync Web UI files before uploading
    sync_web_ui
    
    # Upload filesystem (LittleFS with Web UI files)
    echo -e "${BLUE}→ Uploading filesystem...${NC}"
    pio run --target uploadfs
    
    # Upload firmware (serves static files from LittleFS)
    echo -e "${BLUE}→ Uploading firmware...${NC}"
    pio run --target upload
    
    echo -e "${GREEN}✓ Firmware and filesystem uploaded to ESP32${NC}"
}

# Function to deploy Cloudflare Worker
deploy_cloudflare_worker() {
    echo -e "${YELLOW}[Cloudflare] Deploying Worker...${NC}"
    
    if [ ! -f "$WORKER_DIR/wrangler.toml" ]; then
        echo -e "${YELLOW}Warning: wrangler.toml not found. Skipping Cloudflare deployment.${NC}"
        return
    fi
    
    cd "$WORKER_DIR"
    
    # Check if wrangler is installed
    if ! command -v wrangler &> /dev/null; then
        echo -e "${YELLOW}Warning: Wrangler not found. Skipping Cloudflare deployment.${NC}"
        return
    fi
    
    # Deploy worker
    wrangler deploy
    
    echo -e "${GREEN}✓ Worker deployed to Cloudflare${NC}"
}

# Main deployment flow
main() {
    # Parse command line arguments
    case "${1:-esp32}" in
        esp32)
            upload_esp32_firmware
            ;;
        worker|cloudflare)
            deploy_cloudflare_worker
            ;;
        all)
            upload_esp32_firmware
            echo ""
            deploy_cloudflare_worker
            ;;
        *)
            echo "Usage: $0 {esp32|worker|all}"
            echo ""
            echo "  esp32      - Upload ESP32 firmware (default)"
            echo "  worker     - Deploy Cloudflare Worker"
            echo "  all        - Upload firmware + deploy worker"
            exit 1
            ;;
    esac
    
    echo ""
    echo -e "${GREEN}╔════════════════════════════════════════╗${NC}"
    echo -e "${GREEN}║   Deployment Complete!                 ║${NC}"
    echo -e "${GREEN}╚════════════════════════════════════════╝${NC}"
}

main "$@"
