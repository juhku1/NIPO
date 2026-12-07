## WiFi Access Point (AP) test use only!!!!

ESP32 käynnistää aina oman WiFi Access Pointin (AP), jonka avulla laitteeseen voi yhdistää suoraan esimerkiksi ensiasetuksia tai vianmääritystä varten. AP on päällä riippumatta siitä, onko laite yhdistetty kotiverkkoon.

- **SSID:** ESP32-Vilp
- **Salasana:** nipo2026
- **AP-tila:** Käytössä aina (myös kun laite on yhdistetty WiFi-verkkoon)

Tämän lisäksi laite yrittää yhdistää konfiguroituun WiFi-verkkoon (STA-tila), jos SSID on asetettu asetuksissa. Molemmat tilat ovat käytössä samanaikaisesti (WIFI_AP_STA).
# NIPO - Nordpool Intelligent Price Optimizer


NIPO on ESP32-pohjainen lämpöpumppuohjain, joka optimoi energiankulutusta Nordpoolin sähköhintojen perusteella. Käyttöliittymä (Web UI) toimii sekä paikallisesti ESP32-laitteessa että pilvessä Cloudflare Pagesin kautta.

## Quick Deployment

### Linux/Mac (bash)

**ESP32 firmware update:**
```bash
cd scripts
./deploy.sh             # Lataa firmware ja Web UI ESP32:lle
```

**Cloudflare Worker update:**
```bash
cd scripts
./deploy.sh worker      # Päivitä Cloudflare Worker
```

### Windows (PowerShell)

**Web UI päivitys ESP32:lle:**
```powershell
# Siirry projektin juurihakemistoon (esim. F:\Platformio\heatpump\NIPO)
cd F:\Platformio\heatpump\NIPO

# Kopioi Web UI tiedostot ESP32:n data-kansioon ja lataa laitteelle
Copy-Item -Recurse -Force web-ui\* esp32\data\
cd esp32
pio run --target uploadfs
```

**Firmware päivitys ESP32:lle:**
```powershell
# Siirry projektin juurihakemistoon
cd F:\Platformio\heatpump\NIPO\esp32

# Käännä ja lataa firmware
pio run --target upload
```

**Päivitä pilvipalvelu (Cloudflare Pages):**
```powershell
# Siirry projektin juurihakemistoon
cd F:\Platformio\heatpump\NIPO

# Tallenna muutokset Gitiin
git add web-ui
git commit -m "UI: kuvaus muutoksesta"
git push

# Cloudflare Pages päivittyy automaattisesti Gitistä
```

**Cloudflare Worker päivitys:**
```powershell
cd cloudflare-worker
wrangler deploy
```

### Schedule audit tool

Kun haluat varmistaa, että optimizerin tuottamat jaksot näkyvät identtisinä sekä Cloudflaren UI:ssa että lämpöpumpun ajastimessa, käytä uutta tarkistusskriptiä:

```bash
python3 scripts/schedule_audit.py --date 2026-01-30 \\
   --local-url http://192.168.68.140/api \\
   --cloudflare-url https://nipo.juhku1.workers.dev/api
```

Skripti hakee kolme eri lähdettä (ESP32:n `/api/schedules`, Cloudflare Worker ja `/api/device/timer`) ja raportoi mahdolliset erot, joten näet heti, jos jokin vaihe ei vastaa optimizerin tuottamia arvoja.

**Web UI päivitys:**
Web UI:n lähdekoodi löytyy kansiosta `web-ui/`. Kaikki muutokset (HTML, CSS, JS) päivittyvät sekä ESP32:lle että Cloudflare Pagesiin.

> **Huom:** Web UI ei ole enää upotettuna C++-koodiin, vaan erillisinä tiedostoina.

## Features

- 🔌 **ESP32-S3 Controller** - Direct integration with Fujitsu heat pumps
- 📊 **Nordpool Price API** - Real-time electricity pricing from Elering API
- ⚡ **Smart Optimization** - Automatically schedules heat pump during cheapest hours
- ☁️ **Cloudflare D1 Storage** - Unlimited telemetry history in the cloud
- 📱 **Web UI** - Mobile-friendly control panel and history visualization
- 🔒 **Dual Storage** - Local backup + cloud synchronization


## Arkkitehtuuri

```
┌─────────────┐
│   ESP32-S3  │ ←──── Fujitsu Heat Pump API
│  Controller │
└──────┬──────┘
       │
       ├──→ Paikallinen LittleFS (Web UI + data)
       │
       ├──→ Cloudflare Worker ──→ D1 Database
       │                              │
       └──────────────────────────────┘
          ↑
       Web UI (Cloudflare Pages)
```

### Web UI:n elinkaari
- Web UI:n lähdekoodi (HTML, CSS, JS) sijaitsee `web-ui/`-kansiossa.
- Skripti `scripts/deploy.sh` kopioi Web UI -tiedostot ESP32:n tiedostojärjestelmään (LittleFS), jolloin laitteeseen yhdistävä käyttäjä saa käyttöliittymän suoraan laitteelta.
- Sama `web-ui/`-kansio toimii Cloudflare Pagesin lähteenä, jolloin käyttöliittymä on saatavilla myös pilvestä.
- Käyttäjä voi käyttää järjestelmää paikallisesti (ESP32) tai etänä (Cloudflare Pages).

## Repository Structure

```
├── esp32/                  # ESP32 firmware (PlatformIO)
│   ├── src/
│   │   ├── main.cpp       # Main controller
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
├── scripts/               # Skriptit (mm. deploy.sh, extract-webui.sh)
└── README.md
```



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

1. **Upload firmware ja Web UI:**
   ```bash
   cd scripts
   ./deploy.sh
   # tai manuaalisesti:
   # cd ../esp32 && pio run --target upload
   ```

2. **Laitteen konfigurointi:**
   - Yhdistä WiFi-verkkoon: `NIPO-XXXXXX`
   - Avaa selain: `http://192.168.4.1`
   - Syötä WiFi-tiedot ja lämpöpumpun IP
   - Laite käynnistyy uudelleen ja liittyy verkkoon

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
5. Web UI fetches from both local and cloud sources every 30 seconds

**Update intervals:**
- **Nordpool prices:** Updated once daily (new prices available ~14:00 EET)
- **Optimization schedules:** Calculated once daily or on manual trigger
- **Telemetry data:** Polled from heat pump every 15 minutes
- **Web UI refresh:** 
  - Telemetry: every 30 seconds
  - Prices/schedules: every 5 minutes


## Kehitys

**Web UI muutokset:**
1. Muokkaa HTML/CSS/JS-tiedostoja kansiossa `web-ui/`
2. Päivitä ESP32 ja/tai Cloudflare Pages käyttämään uusia tiedostoja:
   - ESP32: `cd scripts && ./deploy.sh`
   - Cloudflare Pages: julkaise `web-ui/`-kansio

**ESP32 firmware muutokset:**

**ESP32 firmware changes:**
1. Edit files in `esp32/src/`
2. Build and upload: `./deploy.sh esp32`


**Cloudflare Worker muutokset:**
1. Muokkaa `cloudflare-worker/worker.js`
2. Julkaise: `cd scripts && ./deploy.sh worker`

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
