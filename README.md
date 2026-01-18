# NIPO - Nordpool Intelligent Price Optimizer

ESP32-based heat pump controller that optimizes energy usage based on Nordpool electricity prices.

## Quick Deployment

**ESP32 firmware update:**
```bash
./deploy.sh esp32        # Upload firmware (Web UI embedded in code)
```

**Cloudflare Worker update:**
```bash
./deploy.sh worker       # Deploy telemetry API
```

**Deploy everything:**
```bash
./deploy.sh all          # ESP32 + Cloudflare Worker
```

> **Note:** Web UI is currently embedded in [esp32/src/main.cpp](esp32/src/main.cpp) as C++ string literals, not separate files.

## Features

- 🔌 **ESP32-S3 Controller** - Direct integration with Fujitsu heat pumps
- 📊 **Nordpool Price API** - Real-time electricity pricing from Elering API
- ⚡ **Smart Optimization** - Automatically schedules heat pump during cheapest hours
- ☁️ **Cloudflare D1 Storage** - Unlimited telemetry history in the cloud
- 📱 **Web UI** - Mobile-friendly control panel and history visualization
- 🔒 **Dual Storage** - Local backup + cloud synchronization

## Architecture

```
┌─────────────┐
│   ESP32-S3  │ ←──── Fujitsu Heat Pump API
│  Controller │
└──────┬──────┘
       │
       ├──→ Local LittleFS (JSONL backup)
       │
       ├──→ Cloudflare Worker ──→ D1 Database
       │                              │
       └──────────────────────────────┘
                    ↑
            Web UI (Cloudflare Pages)
```

## Repository Structure

```
├── esp32/                  # ESP32 firmware (PlatformIO)
│   ├── src/
│   │   ├── main.cpp       # Main controller + embedded Web UI
│   │   ├── PriceAPI.cpp   # Nordpool API client
│   │   ├── Optimizer.cpp  # Price-based scheduling algorithm
│   │   └── DeviceAPI.cpp  # Heat pump communication
│   ├── include/
│   └── platformio.ini
│
├── cloudflare-worker/     # Cloudflare Worker (Telemetry API)
│   ├── worker.js          # /write and /telemetry endpoints
│   ├── schema.sql         # D1 database schema
│   └── wrangler.toml      # Cloudflare configuration
│
├── deploy.sh              # Automated deployment script
└── README.md
```

**Note:** Web UI (HTML/CSS/JS) is embedded in [esp32/src/main.cpp](esp32/src/main.cpp) as string literals for simplicity and single-upload deployment.

## Quick Start

### Initial Setup

1. **Install dependencies:**
   ```bash
   # PlatformIO for ESP32
   pip install platformio
   
   # Wrangler for Cloudflare (optional)
   npm install -g wrangler
   ```

2. **Clone repository:**
   ```bash
   git clone https://github.com/juhku1/NIPO.git
   cd NIPO
   ```

### ESP32 Setup

1. **Upload firmware:**
   ```bash
   ./deploy.sh esp32
   # or manually:
   # cd esp32 && pio run --target upload
   ```

2. **Configure device:**
   - Connect to WiFi AP: `NIPO-XXXXXX`
   - Open browser: `http://192.168.4.1`
   - Enter WiFi credentials and heat pump IP
   - Device will reboot and connect to your network

### Cloudflare Worker Setup (Optional)

1. **Create D1 database:**
   ```bash
   cd cloudflare-worker
   wrangler d1 create telemetry-db
   ```

2. **Update wrangler.toml** with database ID

3. **Initialize schema:**
   ```bash
   wrangler d1 execute telemetry-db --file=schema.sql
   ```

4. **Deploy Worker:**
   ```bash
   wrangler deploy
   ```

5. **Configure ESP32** with Worker URL in Settings tab

## Configuration

Access ESP32 web UI:
- **AP mode (first boot):** `http://192.168.4.1`
- **Network mode:** `http://<device-ip>` (check router or serial monitor)

**Required Settings:**
- WiFi SSID and password
- Heat pump IP address (Fujitsu ATW Mini web panel)
- Nordpool region (FI/EE/LT/LV)

**Optional Settings:**
- Reduction hours per day (price optimization)
- Cloudflare Worker URL (for cloud telemetry)
- Temperature thresholds and schedules

**Tabs:**
1. **Dashboard** - Current status, temperatures, power usage
2. **Prices** - Nordpool electricity price chart
3. **History** - Telemetry graphs (local + cloud)
4. **Settings** - Configuration and device control

## Telemetry

**Logged data:**
- Temperature sensors (TEP1-TEP9)
- Power consumption (PWR %)
- Compressor status
- Heat pump status codes (ST1-ST5)
- Nordpool prices
- Unix timestamps

**Storage:**
- **ESP32 Local:** 7 days in LittleFS (JSONL format, survives reboots)
- **Cloudflare D1:** Unlimited history (optional cloud sync)

**Data flow:**
1. ESP32 polls heat pump every 15 minutes
2. Stores locally in JSONL files
3. Aggregates to 30-minute intervals for heat pump control
4. Optionally pushes raw 15-minute data to Cloudflare Worker
5. Web UI fetches from both local and cloud sources

## Development

**Web UI changes:**
1. Edit HTML/CSS/JS in [esp32/src/main.cpp](esp32/src/main.cpp) (embedded in C++ strings)
2. Build and upload: `./deploy.sh esp32`

> **Future improvement:** Extract Web UI to separate files for easier editing

**ESP32 firmware changes:**
1. Edit files in `esp32/src/`
2. Build and upload: `./deploy.sh esp32`

**Cloudflare Worker changes:**
1. Edit `cloudflare-worker/worker.js`
2. Deploy: `./deploy.sh worker`

**Monitoring:**
```bash
# ESP32 serial output
cd esp32
pio device monitor

# Cloudflare Worker logs
cd cloudflare-worker
wrangler tail
```

## License

GNU Affero General Public License v3.0 (AGPL-3.0) - see [LICENSE.txt](esp32/LICENSE.txt)

## Credits

**Author:** Juha-Matti Sotalo

Built for optimizing heat pump energy costs in Nordic electricity markets.

**Technologies:**
- ESP32-S3 / Arduino / PlatformIO
- Cloudflare Workers + D1 Database
- Chart.js for data visualization
- Nordpool/Elering API for electricity prices

**Acknowledgments:**
- Price data fetching based on [shelly-porssisahko-en](https://github.com/jisotalo/shelly-porssisahko-en) project
- Fujitsu heat pump API reverse-engineered from UTI-IQCP web panel
