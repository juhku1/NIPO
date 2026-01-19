#!/bin/bash
# Extract Web UI from main.cpp to separate files

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MAIN_CPP="$ROOT_DIR/esp32/src/main.cpp"
WEB_UI_DIR="$ROOT_DIR/web-ui"

echo "Extracting Web UI from main.cpp..."

# Create directories
mkdir -p "$WEB_UI_DIR"/{css,js}

# Extract CSS (lines 2264-2370)
echo "Extracting CSS..."
sed -n '2264,2370p' "$MAIN_CPP" | \
    sed '1d;$d' | \  # Remove first and last line (style tags)
    sed 's/^        //' > "$WEB_UI_DIR/css/style.css"

echo "✓ CSS extracted to $WEB_UI_DIR/css/style.css"

# JavaScript extraction will be added after we identify the exact lines

echo "
Next steps:
1. Manually create web-ui/js/app.js with the JavaScript from main.cpp
2. Update main.cpp handleRoot() to serve from LittleFS
3. Update deploy.sh to sync and upload filesystem
"
