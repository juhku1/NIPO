# Impromat Nordpool Price Optimizer for ESP32

Author: Juha-Matti Sotalo  
License: GNU Affero General Public License v3.0 (AGPL-3.0)

A C++ implementation for ESP32 using PlatformIO and Arduino framework to optimize device operation based on Nordpool spot electricity prices.

## Credits

Price data fetching implementation utilizes the [shelly-porssisahko-en](https://github.com/jisotalo/shelly-porssisahko-en) project for Elering API integration and CSV parsing logic.

## Hardware

- **Board**: ESP32-S3-DevKitC-1 (or compatible)
- **Flash**: 16MB
- **PSRAM**: 8MB
- **USB**: Native USB (Serial/JTAG)

## Features

- ✅ WiFi AP mode for initial configuration
- ✅ Web interface (settings, dashboard)
- ✅ Configuration stored in NVS (Preferences)
- ⏳ Nordpool price fetching (TODO)
- ⏳ Period optimization (TODO)
- ⏳ Device timer control (TODO)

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

## Configuration

Configuration is stored in ESP32's NVS (Non-Volatile Storage):

```cpp
struct Config {
    char wifi_ssid[32];
    char wifi_password[64];
    char device_ip[16];
    char device_username[32];
    char device_password[32];
    float reduction_hours;      // Default: 6.0
    int max_periods;            // Default: 4
    int schedule_hour;          // Default: 16
    int schedule_minute;        // Default: 0
};
```

## Development

### Project Structure

```
esp32-platformio/
├── platformio.ini          # PlatformIO configuration
├── src/
│   └── main.cpp           # Main application
├── include/               # Header files (empty for now)
├── lib/                   # Custom libraries (empty for now)
└── test/                  # Unit tests (empty for now)
```

### Libraries Used

- **ArduinoJson** (7.4.2) - JSON parsing
- **ESPAsyncWebServer** - Async web server
- **AsyncTCP** - Async TCP library for ESP32
- **Preferences** (built-in) - NVS storage
- **HTTPClient** (built-in) - HTTP requests

### TODO

- [ ] Port Nordpool price API (HTTPClient + CSV parsing)
- [ ] Port optimization logic from Python
- [ ] Device timer control (HTTP POST with Basic Auth)
- [ ] Data storage to SPIFFS/LittleFS
- [ ] Scheduled tasks (ESP32 Timer)
- [ ] Temperature monitoring
- [ ] Captive portal for AP mode
- [ ] OTA updates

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

Current build (basic version):
- **RAM**: 13.7% (45 KB / 320 KB)
- **Flash**: 25.2% (791 KB / 3 MB)

Plenty of room for:
- Price data (6 months ≈ 2-3 MB)
- Optimization algorithms
- Web assets (HTML/CSS/JS)

## License

GNU Affero General Public License v3.0 (AGPL-3.0)

This project is licensed under the GNU Affero General Public License v3.0. See LICENSE.txt for full details.

Note: There is no warranty. Use at your own risk.
