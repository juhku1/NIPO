# NIPO - Nordpool Intelligent Price Optimizer

ESP32-based heat pump controller that optimizes energy usage based on Nordpool electricity prices.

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
│   │   ├── main.cpp       # Main controller + web server
│   │   ├── PriceAPI.cpp   # Nordpool API client
│   │   ├── Optimizer.cpp  # Price-based scheduling algorithm
│   │   └── DeviceAPI.cpp  # Heat pump communication
│   ├── include/
│   └── platformio.ini
│
├── cloudflare-worker/     # Cloudflare Worker (Telemetry API)
│   └── worker.js          # /write and /telemetry endpoints
│
├── web-ui/                # Frontend (to be extracted)
│   └── (coming soon)
│
└── README.md
```

## Quick Start

### ESP32 Setup

1. Install [PlatformIO](https://platformio.org/)
2. Clone repository:
   ```bash
   git clone https://github.com/juhku1/NIPO.git
   cd NIPO/esp32
   ```
3. Configure WiFi and heat pump IP in web UI after first boot
4. Upload firmware:
   ```bash
   pio run --target upload
   ```

### Cloudflare Worker Setup

1. Create Cloudflare account
2. Create D1 database: `telemetry-db`
3. Run schema (see `cloudflare-worker/schema.sql`)
4. Deploy Worker: `wrangler deploy`
5. Configure ESP32 with Worker URL in Settings

## Configuration

Access ESP32 web UI at `http://192.168.4.1` (AP mode) or device IP.

**Settings:**
- WiFi credentials
- Heat pump IP address
- Nordpool API region (FI/EE/LT/LV)
- Reduction hours per day
- Cloudflare Worker URL (optional)

## Telemetry

System logs:
- **Temperature sensors**: TEP1-TEP9
- **Power consumption**: PWR %
- **Status codes**: ST1-ST5
- **Timestamps**: Unix epoch

Data stored:
- Locally: 7 days (configurable)
- Cloudflare D1: Unlimited

## License

MIT License - see LICENSE.txt

## Credits

Built for optimizing heat pump energy costs in Nordic electricity markets.

**Technologies:**
- ESP32-S3 / Arduino
- PlatformIO
- Cloudflare Workers + D1
- Nordpool/Elering API
