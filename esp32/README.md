# Impromat Nordpool Price Optimizer for ESP32

Author: Juha-Matti Mäntylä  
License: GNU Affero General Public License v3.0 (AGPL-3.0)

A C++ implementation for ESP32 using PlatformIO and Arduino framework to optimize Impromat device operation based on Nordpool spot electricity prices.

## Quick Start - Päivitä järjestelmä

```bash
# 1. Siirry projektikansioon
cd /home/juha-matti/vilp-heatpump-system

# 2. Päivitä ESP32 (firmware + web UI)
./deploy.sh esp32

# TAI erikseen:
# - Vain firmware: cd esp32 && pio run --target upload
# - Vain filesystem: cd esp32 && pio run --target uploadfs
# - Build ilman uploadia: cd esp32 && pio run

# 3. Päivitä Cloudflare Worker (valinnainen)
./deploy.sh worker

# 4. Päivitä kaikki
./deploy.sh all
```

**Huom:** Web UI -tiedostot ovat symlinkattuja `web-ui/` ↔ `esp32/data/`, joten muutokset päivittyvät automaattisesti molemmin suuntiin.

## Hardware

- **Board**: ESP32-S3-DevKitC-1 (or compatible)
- **Flash**: 16MB
- **PSRAM**: 8MB
- **USB**: Native USB (Serial/JTAG)

## Features

- ✅ WiFi AP mode for initial configuration
- ✅ Web interface (settings, dashboard)
- ✅ Configuration stored in NVS (Preferences)
- ✅ Nordpool price fetching (Elering CSV with HTTPS)
- ✅ EET timezone handling with automatic DST support
- ✅ 30 min aggregation for device, 15 min raw retained for cloud
- ✅ Push raw 15 min prices to Cloudflare D1 (/prices)
- ✅ Device timer control (read/write optimization periods)
- ✅ Price optimization algorithm
- ✅ Settings hot-reload without device reset
- ✅ Cache-busting for web UI updates

## Installation

### 1. Install PlatformIO

```bash
pip install platformio
# or
pipx install platformio
```

### 2. Build Project

```bash
cd esp32-platformio
pio run
```

### 3. Upload to ESP32

```bash
# Find port (usually /dev/ttyACM0 or /dev/ttyUSB0)
pio device list

# Upload
pio run --target upload --upload-port /dev/ttyACM0
```

### 4. Monitor Serial Output

```bash
pio device monitor --port /dev/ttyACM0 --baud 115200
```

## First Run

1. **Power on ESP32** - LED should blink
2. **Connect to WiFi**:
   - SSID: `ESP32-Vilp`
   - Password: `configure123`
3. **Open browser**: http://192.168.4.1
4. **Configure**:
   - WiFi credentials
   - Device IP and credentials
   - Optimization settings
5. **Save** - ESP32 restarts and connects to your WiFi
6. **Access dashboard**: http://<ESP32-IP>

## Web Interface

- **/** - Dashboard (status, run job)
- **/config** - Settings page
- **/api/config** (POST) - Save configuration
- **/api/run** (POST) - Trigger job immediately
- **/api/prices** (GET) - Get prices for date (15min resolution)
- **/api/schedules** (GET) - Get optimized heating periods
- **/api/device/timer** (GET) - Read current heat pump timer
- **/api/settings/network** (POST) - Update device & network settings
- **/api/settings/optimization** (POST) - Update optimization settings
- **/api/debug/raw-prices** (GET) - Show raw/device cache counts
- **/api/test/push-raw** (POST) - Push cached 15 min prices to Cloudflare now
- **/api/refetch-prices** (POST) - Clear caches, refetch Elering, push raw

## Configuration highlights

- Stored in NVS (Preferences)
- Network and device credentials
- Optimization parameters (reduction_hours, max_periods)
- Schedule time (hour/minute)
- Cloudflare settings: `cloudflare_enabled`, `cloudflare_telemetry_url` (set in UI, base URL e.g. `https://your-worker.workers.dev/write`)
- Timezone: EET-2EEST (UTC+2/+3) with automatic DST transitions

## Time handling

- **Elering API**: Returns EET datetime strings (DD.MM.YYYY HH:MM)
- **ESP32 parsing**: Uses `mktime()` to convert EET → UTC time_t internally
- **Storage**: All time_t values stored as UTC (Unix standard)
- **Display**: Uses `localtime_r()` to convert UTC → EET for display/device
- **Heat pump**: Receives local time (EET/EEST) matching web UI display
- **API responses**: JSON timestamps in local time (EET/EEST) for chart accuracy

## Price flow and Cloudflare push

- ESP32 fetches Elering prices (15 min), aggregates 2×15→30 for device, keeps raw 15 for cloud.
- After a successful fetch, raw 15 min entries are posted to Worker `/prices` (URL built from config base URL by replacing `/write`).
- Manual push via `POST /api/test/push-raw` sends all cached raw entries again.
- D1 table: `prices(timestamp, price, area)` holds the 15 min data.

Notes
- HTTPS to Elering and Cloudflare uses WiFiClientSecure with `setInsecure()`.
- Serial log on push: `[Cloudflare] POST /prices -> <code> (items=N)`.
- Settings changes apply immediately without device reset (DeviceAPI/Optimizer reinitialize).
- Web UI includes cache-busting headers to prevent stale files after updates.

## Development

### Project Structure

```
esp32/
├── platformio.ini          # PlatformIO configuration
├── data/                   # LittleFS web UI files (index.html, css, js)
├── src/
│   ├── main.cpp           # Main application & web server
│   ├── PriceAPI.cpp       # Elering API client & price storage
│   ├── Optimizer.cpp      # Price optimization algorithm
│   └── DeviceAPI.cpp      # Heat pump communication
├── include/
│   ├── PriceAPI.h
│   ├── Optimizer.h
│   └── DeviceAPI.h
└── docs/                  # API documentation
```

### Libraries Used

- **ArduinoJson** (7.4.2) - JSON parsing
- **ESPAsyncWebServer** (3.6.0) - Async web server
- **AsyncTCP** (3.3.2) - Async TCP library for ESP32
- **Preferences** (built-in) - NVS storage
- **HTTPClient** (built-in) - HTTP requests
- **WiFiClientSecure** (built-in) - HTTPS support
- **LittleFS** (built-in) - Filesystem for web UI

### TODO

- [ ] Captive portal for AP mode
- [ ] OTA updates
- [ ] Historical data visualization
- [ ] Temperature monitoring integration
- [ ] Advanced optimization strategies

## Troubleshooting

### ESP32 not detected

- Check USB cable (must support data transfer)
- Try different USB port
- ESP32-S3 has two USB-C ports - use the one labeled "USB" (not "UART")

### Upload fails

```bash
# Hold BOOT button while uploading
pio run --target upload --upload-port /dev/ttyACM0
```

### No serial output

- Check baud rate (115200)
- Press RESET button on ESP32
- Check if correct USB port is selected

### Web server not accessible

- Ensure ESP32 connected to WiFi (check serial output)
- Find IP from router DHCP list
- In AP mode, connect to "ESP32-Vilp" first

## Memory Usage

Current build (full implementation):
- **RAM**: ~14.5% (47 KB / 320 KB)
- **Flash**: ~36.2% (1.14 MB / 3 MB)

Includes:
- Price data caching (15min + 30min aggregates)
- Full web UI with Chart.js
- Optimization algorithms
- Device communication

## License

GNU Affero General Public License v3.0 (AGPL-3.0)

This project is licensed under the GNU Affero General Public License v3.0. See LICENSE.txt for full details.

Note: There is no warranty. Use at your own risk.
