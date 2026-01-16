# API Modules - Architecture

Project uses modular API design with three core modules for device control, price fetching, and optimization.

## Core Modules

### 1. device_api - Fujitsu IQCP Device Control

**Responsibilities:**
- Fujitsu IQCP heat pump HTTP API communication
- Timer schedule management (only safe writable operation)
- Device status and temperature monitoring
- Parameter metadata and safety classification

**Location:** `device_api/`

**Documentation:**
- [device_api/README.md](../device_api/README.md) - Usage guide and examples
- [DEVICE_API_SAFETY.md](DEVICE_API_SAFETY.md) - Safety analysis

**Main class:** `FujitsuDevice`

**Example usage:**
```python
from device_api import FujitsuDevice

device = FujitsuDevice('http://192.168.68.128', 'admin', '1952')

# Timer operations (SAFE)
timer = device.get_timer()
device.set_timer(timer_data)
device.set_timer_from_periods(optimized_periods)  # Direct from optimizer

# Monitoring (read-only)
status = device.get_status()
temps = device.get_temperatures()
```

**Safety levels:**
- ✅ Timer operations (p0-p55) - SAFE
- ⚠️ Parameter modification (p3-p22) - DANGEROUS (writable=False)
- 🚫 Control commands (cmd=1-6) - CRITICAL (never exposed)

---

### 2. price_api - Nordpool Spot Prices

**Responsibilities:**
- Nordpool spot price fetching from Elering API
- Price caching (speed, reduce API load)
- Unit conversions (€/MWh ↔ c/kWh)
- Price validation and interpolation

**Location:** `price_api/`

**Documentation:**
- [price_api/README.md](../price_api/README.md) - Usage guide and examples

**Main class:** `PriceProvider`

**Example usage:**
```python
from price_api import PriceProvider

provider = PriceProvider(country='fi')

# Fetch all available prices (€/MWh)
prices = provider.get_prices_for_days(days=10)  # Gets max 2 days
# → {'2026-01-10': [(datetime, 72.95), ...], '2026-01-11': [...]}

# Convert units
spot_cent_kwh = provider.convert_to_cent_kwh(72.95)  # → 7.295 c/kWh
```

**Notes:**
- Fetches **all available data** (0-96 prices/day)
- Tomorrow's prices published ~15:00 EET
- Returns datetime-based format: `[(datetime, price_eur_mwh), ...]`

---

### 3. optimize_periods - Price-Based Optimization

**Responsibilities:**
- Find most expensive price periods
- Aggregate 15-min prices into configurable slots (30 or 60 min)
- Merge adjacent slots into continuous periods
- Multi-day optimization with special handling for partial data

**Location:** `optimize_periods.py`

**Main function:** `optimize_multiple_days()`

**Example usage:**
```python
from optimize_periods import optimize_multiple_days
from price_api import PriceProvider

provider = PriceProvider(country='fi')
prices = provider.get_prices_for_days(days=10)

periods = optimize_multiple_days(
    prices_by_day=prices,
    total_hours=6.0,       # 6 hours reduction per day
    max_periods=4,         # Max 4 separate periods
    slot_minutes=30,       # 30-min slots (or 60)
    min_data_hours=12.0    # Require 12h data minimum
)
# → [{'day': '2026-01-10', 'start': datetime(16,30), 'end': datetime(22,30), ...}, ...]
```

**Parameters:**
- `total_hours`: 2-20 hours reduction per day
- `max_periods`: 1-4 separate periods per day
- `slot_minutes`: 30 or 60 (must work with 15-min API data and 10-min device precision)
- `min_data_hours`: Minimum hours required to optimize a day

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│              daemon_main.py (Main Daemon)               │
│  - Scheduled daily optimization (16:00 default)         │
│  - Fetch prices, optimize, update device                │
│  - Configuration via daemon_config.json                 │
│  - Data logging to SQLite                               │
└────────┬─────────────┬──────────────┬───────────────────┘
         │             │              │
         ▼             ▼              ▼
┌────────────────┐ ┌──────────────┐ ┌────────────────────┐
│   price_api    │ │optimize_     │ │   device_api       │
│                │ │periods       │ │                    │
│  - Spot prices │ │              │ │  - Timer control   │
│  - Caching     │ │ - Aggregate  │ │  - Monitoring      │
│  - Validation  │ │ - Find peaks │ │  - Safety          │
└────────┬───────┘ └──────────────┘ └──────────┬─────────┘
         │                                      │
         ▼                                      ▼
┌────────────────┐                    ┌────────────────────┐
│  Elering API   │                    │ Fujitsu IQCP API   │
│  (CSV, prices) │                    │ (HTTP, timer/data) │
└────────────────┘                    └────────────────────┘
```

### Data Flow

1. **Price fetching:**
   - `daemon_main.py` → `price_api.get_prices_for_days()` → Elering API
   - Automatic caching to `price_cache/`
   
2. **Optimization:**
   - `daemon_main.py` → `optimize_periods.optimize_multiple_days()`
   - Produces: `[{day, start, end, duration_hours, avg_price}, ...]`

3. **Device update:**
   - `daemon_main.py` → `device_api.set_timer_from_periods(periods)`
   - Converts datetime-based periods to timer parameters (p0-p55)
   - Sends to device with validation

4. **Data logging:**
   - All prices, optimization runs, and periods logged to `vilp_history.db`
   - `data_logger.py` handles SQLite operations

---

## Migration Status

### ✅ Completed

- **device_api module** (commit 001199e): Full device control with safety features
- **price_api module** (commit c87b8f8): Nordpool price fetching with caching
- **optimize_periods refactored** (commit c4790a3): Uses new datetime-based format
- **daemon_main.py refactored** (commit 9166332): Uses all three API modules
- **Old modules removed** (commit 6dcec96): fetch_nordpool.py, update_timer.py deleted

### ⚠️ Not migrated (future work)

- **web_gui.py**: Still uses old format, needs refactoring
  - Currently uses old `fetch_nordpool.py` and `update_timer.py` (no longer exist)
  - Future: Simpler ESP32-compatible web interface planned

---

## Configuration

Daemon uses `daemon_config.json` for runtime configuration:

```json
{
  "reduction_hours": 6.0,
  "max_periods": 4,
  "slot_minutes": 30,
  "min_data_hours": 12.0,
  "schedule_time": "16:00",
  "device_url": "http://192.168.68.128",
  "enabled": true
}
```

See [CONFIGURATION.md](CONFIGURATION.md) for detailed parameter documentation.

---

## Running the Daemon

```bash
# Test mode (dry-run, doesn't update device)
python3 daemon_main.py --test

# Run once and exit
python3 daemon_main.py --once

# Continuous mode (runs daily at scheduled time)
python3 daemon_main.py

# Systemd service
sudo systemctl start vilp_daemon
```

---

## Usage Examples

### Complete daemon flow

```python
from price_api import PriceProvider
from optimize_periods import optimize_multiple_days
from device_api import FujitsuDevice
from config_secret import BASE_URL, USERNAME, PASSWORD

# 1. Fetch prices
provider = PriceProvider(country='fi')
prices = provider.get_prices_for_days(days=10)  # Gets ~2 days

# 2. Optimize periods
periods = optimize_multiple_days(
    prices_by_day=prices,
    total_hours=6.0,
    max_periods=4,
    slot_minutes=30
)

# 3. Update device
device = FujitsuDevice(BASE_URL, USERNAME, PASSWORD)
device.set_timer_from_periods(periods)
```

### Read device status

```python
from device_api import FujitsuDevice

device = FujitsuDevice('http://192.168.68.128', 'admin', '1952')

# Get current status
status = device.get_status()
print(f"Power: {status['pwr']}W")
print(f"Outdoor temp: {status['tep8']}°C")

# Get temperatures
temps = device.get_temperatures()
print(f"Indoor: {temps['indoor']}°C")
print(f"Heating water: {temps['heating_water']}°C")
```

---

## Migration Guide (for future web_gui.py update)

### 1. fetch_nordpool.py → price_api

**Vanha:**
```python
from fetch_nordpool import fetch_prices_for_days

prices = fetch_prices_for_days(days=2)
# → {day: [(day, time, price), ...]}
```

**Uusi:**
```python
from price_api import PriceProvider

provider = PriceProvider(country='fi')
prices_dict = provider.get_prices_for_days(days=2)
# → {day: [(datetime, price), ...]}

# Muunna vanha formaatti (jos tarvitaan):
prices = {}
for day, day_prices in prices_dict.items():
    prices[day] = [
        (day, dt.strftime('%H:%M'), price)
        for dt, price in day_prices
    ]
```

### 2. Suorat device-kutsut → device_api

**Vanha:**
```python
impBenefits of New Modules

### device_api

✅ **Safety:** Writable flags prevent dangerous operations  
✅ **Metadata:** All parameters have descriptions and limits  
✅ **Validation:** Checks timer data correctness before sending  
✅ **Testability:** Separate module, easy to test  
✅ **ESP32-ready:** Same API for MicroPython  
✅ **Direct period conversion:** `set_timer_from_periods()` method

### price_api

✅ **Caching:** Avoids redundant API calls  
✅ **Retry logic:** Exponential backoff, robust error handling  
✅ **Validation:** Checks price data correctness  
✅ **Simple interface:** Fetch data, UI decides presentation  
✅ **ESP32-ready:** Same API for MicroPython  
✅ **Auto-fetch:** Gets all available days automatically

### optimize_periods

✅ **Configurable:** All parameters exposed (slot_minutes, total_hours, etc.)  
✅ **Smart aggregation:** Handles 15-min API data → 30/60-min slots  
✅ **Multi-day:** Optimizes across multiple days with special handling  
✅ **Minimal memory:** ESP32-compatible design  
✅ **Well-tested:** Validated with real Nordpool data

---

## Future Development

### Planned

1. **Web interface refactoring:**
   - Simpler, ESP32-compatible version
   - Uses new API modules
   - Focus on monitoring and manual control

2. **MicroPython versions:**
   - `device_api/micropython.py`
   - `price_api/micropython.py`
   - ESP32-S3 native daemon

### Not planned

- Desktop GUI (command-line + web interface sufficient)
- Mobile app (responsive web interface instead)

---

## Compatibility

### Python versions
- **Linux/RPi:** Python 3.7+
- **ESP32-S3:** MicroPython 1.20+ (future)

### Dependencies

**Python (Linux/RPi):**
```
requests>=2.25.0
schedule>=1.2.0
```

**MicroPython (ESP32-S3, future):**
```python
# Built-in modules only:
urequests, ujson, uos, utime
```

---

## Additional Documentation

- [device_api/README.md](../device_api/README.md) - Device API detailed guide
- [price_api/README.md](../price_api/README.md) - Price API detailed guide  
- [DEVICE_API_SAFETY.md](DEVICE_API_SAFETY.md) - Safety analysis
- [CONFIGURATION.md](CONFIGURATION.md) - Configuration parameters guide
- [fujitsu_api.md](fujitsu_api.md) - Raw HTTP API reference
- [README.md](../README.md) - Main project documentation
---

## Seuraavat askeleet

1. **Päivitä käyttävät tiedostot:**
   - [ ] `web_gui.py` - Käytä `price_api`
   - [ ] `daemon_main.py` - Käytä `price_api` ja `device_api`
   - [ ] `optimize_periods.py` - Päivitä esimerkki
   - [ ] Testit - Käytä `device_api`

2. **Poista vanhat tiedostot:**
   - [ ] `fetch_nordpool.py` (kun kaikki käyttäjät siirretty)
   - [ ] Vanhat testit (kun uudet kirjoitettu)

3. **MicroPython-versiot (ESP32-S3):**
   - [ ] `device_api/micropython.py`
   - [ ] `price_api/micropython.py`

---

## Yhteensopivuus

### Python-versiot
- **Linux/RPi:** Python 3.7+
- **ESP32-S3:** MicroPython 1.20+

### Riippuvuudet

**Python (Linux/RPi):**
```
requests>=2.25.0
```

**MicroPython (ESP32-S3):**
```python
# Sisäänrakennetut:
urequests, ujson, uos, utime
```

---

## Lisätiedot

- [device_api README](../device_api/README.md)
- [price_api README](../price_api/README.md)
- [DEVICE_API_SAFETY.md](DEVICE_API_SAFETY.md)
- [fujitsu_api.md](fujitsu_api.md) - HTTP API viite
