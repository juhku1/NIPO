#!/bin/bash
# Export data from Cloudflare D1 database to CSV files
# Usage: ./scripts/export-d1-data.sh [days]

set -e

DAYS=${1:-3}  # Default 3 days if not specified
EXPORT_DIR="data-exports"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

echo "📊 Exporting D1 data from last $DAYS days..."
echo "Export directory: $EXPORT_DIR"

# Create export directory if it doesn't exist
mkdir -p "$EXPORT_DIR"

# ========================================================================
# 1. Export telemetry data (temperatures + power)
# ========================================================================
echo ""
echo "[1/2] Exporting telemetry data..."

TELEMETRY_FILE="$EXPORT_DIR/telemetry_${DAYS}d_${TIMESTAMP}.csv"

npx wrangler d1 execute telemetry-db --remote --command \
  "SELECT 
    datetime(timestamp, 'unixepoch') as time,
    tep1 as heat_exchanger_temp,
    tep2 as water_outlet_temp,
    tep4 as water_inlet_temp,
    tep8 as outdoor_temp,
    tep9 as heat_curve_temp,
    pwr as power_percent,
    st1, st2, st3
  FROM telemetry 
  WHERE timestamp >= unixepoch('now', '-${DAYS} days')
  ORDER BY timestamp ASC" \
  --json | jq -r '.[] | .results[] | [.time, .heat_exchanger_temp, .water_outlet_temp, .water_inlet_temp, .outdoor_temp, .heat_curve_temp, .power_percent, .st1, .st2, .st3] | @csv' > "$TELEMETRY_FILE"

# Add header
sed -i '1i"time","heat_exchanger_temp","water_outlet_temp","water_inlet_temp","outdoor_temp","heat_curve_temp","power_percent","st1","st2","st3"' "$TELEMETRY_FILE"

echo "✅ Telemetry exported to: $TELEMETRY_FILE"
ROWS=$(wc -l < "$TELEMETRY_FILE")
echo "   Rows: $((ROWS - 1))"

# ========================================================================
# 2. Export prices data
# ========================================================================
echo ""
echo "[2/2] Exporting prices data..."

PRICES_FILE="$EXPORT_DIR/prices_${DAYS}d_${TIMESTAMP}.csv"

npx wrangler d1 execute telemetry-db --remote --command \
  "SELECT 
    timestamp as time,
    price,
    area
  FROM prices 
  WHERE timestamp >= datetime('now', '-${DAYS} days')
  ORDER BY timestamp ASC" \
  --json | jq -r '.[] | .results[] | [.time, .price, .area] | @csv' > "$PRICES_FILE"

# Add header
sed -i '1i"time","price","area"' "$PRICES_FILE"

echo "✅ Prices exported to: $PRICES_FILE"
ROWS=$(wc -l < "$PRICES_FILE")
echo "   Rows: $((ROWS - 1))"

# ========================================================================
# Summary
# ========================================================================
echo ""
echo "✨ Export complete!"
echo ""
echo "Files created:"
ls -lh "$EXPORT_DIR"/*_${TIMESTAMP}.csv
echo ""
echo "To export different time range, run:"
echo "  ./scripts/export-d1-data.sh 7  # for 7 days"
