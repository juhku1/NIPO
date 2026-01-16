# ESP32 Local Storage Design

## Overview

This document describes the local flash storage solution for the ESP32-S3 MicroPython implementation of the Vilp daemon.

**Goal**: Store limited operational data locally on the ESP32 device without requiring cloud services or external databases.

## Storage Requirements

### What to Store

1. **Price data** (from Nordpool API)
   - 2 days of electricity prices (today + tomorrow)
   - 15-minute intervals: 192 entries
   - Used for optimization calculations

2. **Optimization results**
   - 7 days of reduction period history
   - 1-4 periods per day: max 28 entries
   - Used for monitoring and verification

3. **Temperature data** (from Fujitsu device)
   - 4 key sensors (5-day history):
     - `outdoor` (tep8): Outdoor temperature
     - `indoor` (tep4): Indoor room temperature
     - `return_water` (tep2): Heat pump return water (menovesi)
     - `setpoint` (tep9): Target temperature from heating curve
   - 10-minute sampling interval: 720 entries per 5 days
   - Used for performance analysis

### Temperature Sensor Mapping

Based on [docs/fujitsu_api.md](fujitsu_api.md):

| Sensor | tep# | XML Source | Description |
|--------|------|------------|-------------|
| `outdoor` | tep8 | status.xml | Outdoor air temperature |
| `indoor` | tep4 | status.xml | Indoor room temperature |
| `return_water` | tep2 | status.xml | Heat pump return water (menovesi) |
| `setpoint` | tep9 | temperatures.xml | Heating curve target temperature |

**Note**: Other sensors (tep1, tep3, tep5-7) are not stored to save space:
- tep1: Supply water (paluuvesi) - less critical
- tep3: DHW (domestic hot water) - not used in this system
- tep5-7: Unused/reserved (always 0.0°C)

## Storage Calculation

### Compact JSON Format

Using minimal field names and no formatting (separators=(',', ':')):

```python
# Price entry (37 bytes per entry)
{"ts": "2026-01-10T00:00", "p": 124.49}

# Period entry (62 bytes per entry)
{"d": "2026-01-10", "s": "16:30", "e": "22:30", "h": 6.0, "p": 124.49}

# Temperature entry (62 bytes per entry)
{"ts": "2026-01-10T12:00", "o": -9.0, "i": 21.5, "r": 42.8, "s": 60.0}
```

### Storage Totals

| Data Type | Entries | Size | Retention |
|-----------|---------|------|-----------|
| Prices | 192 | 6.9 KB | 2 days |
| Periods | 28 | 1.7 KB | 7 days |
| Temperatures | 720 | 43.6 KB | 5 days |
| **TOTAL** | **940** | **52.2 KB** | - |

### ESP32 Flash Capacity

- Total flash: 16 MB (ESP32-S3)
- MicroPython firmware: ~1.5 MB
- Available for user data: ~14.5 MB (14848 KB)
- **Storage usage: 52.2 KB ≈ 0.35% of available flash**

✅ **Conclusion**: Local storage is highly viable with massive room to spare. Could store 284x more data if needed.

## File Structure

Store data in separate JSON files:

```
/data/
  prices.json       # 6.9 KB - Current price data (2 days)
  periods.json      # 1.7 KB - Optimization history (7 days)
  temperatures.json # 43.6 KB - Temperature log (5 days)
```

### Rotation Strategy

- **prices.json**: Overwrite on each fetch (Nordpool provides 2 days)
- **periods.json**: Keep newest 7 days, remove older
- **temperatures.json**: Keep newest 5 days (720 entries), remove older

## Data Formats

### prices.json

```json
[
  {"ts": "2026-01-10T00:00", "p": 124.49},
  {"ts": "2026-01-10T00:15", "p": 126.32},
  ...
]
```

Fields:
- `ts`: Timestamp (ISO format, minutes only)
- `p`: Price in EUR/MWh

### periods.json

```json
[
  {"d": "2026-01-10", "s": "16:30", "e": "22:30", "h": 6.0, "p": 124.49},
  {"d": "2026-01-11", "s": "02:00", "e": "05:00", "h": 3.0, "p": 98.76},
  ...
]
```

Fields:
- `d`: Date (ISO format)
- `s`: Start time (HH:MM)
- `e`: End time (HH:MM)
- `h`: Duration in hours
- `p`: Average price in EUR/MWh

### temperatures.json

```json
[
  {"ts": "2026-01-10T12:00", "o": -9.0, "i": 21.5, "r": 42.8, "s": 60.0},
  {"ts": "2026-01-10T12:10", "o": -8.9, "i": 21.6, "r": 42.5, "s": 60.0},
  ...
]
```

Fields:
- `ts`: Timestamp (ISO format, minutes only)
- `o`: Outdoor temperature (°C)
- `i`: Indoor temperature (°C)
- `r`: Return water temperature (°C)
- `s`: Setpoint temperature (°C)

## Implementation Notes

### MicroPython Compatibility

- Use `ujson` module (MicroPython's JSON implementation)
- File operations: `open()`, `read()`, `write()` work the same
- Path: Store in `/data/` directory on flash

### Rotation Example

```python
import ujson
from utime import time, localtime

def rotate_temperatures(max_entries=720):
    """Keep only the newest 720 entries (5 days @ 10-min intervals)."""
    try:
        with open('/data/temperatures.json', 'r') as f:
            temps = ujson.load(f)
        
        if len(temps) > max_entries:
            temps = temps[-max_entries:]  # Keep newest
            
            with open('/data/temperatures.json', 'w') as f:
                ujson.dump(temps, f)
    except OSError:
        pass  # File doesn't exist yet
```

### Appending New Data

```python
def add_temperature(outdoor, indoor, return_water, setpoint):
    """Add new temperature reading to log."""
    import ujson
    from utime import localtime
    
    # Load existing data
    try:
        with open('/data/temperatures.json', 'r') as f:
            temps = ujson.load(f)
    except OSError:
        temps = []
    
    # Format timestamp
    t = localtime()
    ts = '{:04d}-{:02d}-{:02d}T{:02d}:{:02d}'.format(
        t[0], t[1], t[2], t[3], t[4]
    )
    
    # Append new entry
    temps.append({
        'ts': ts,
        'o': outdoor,
        'i': indoor,
        'r': return_water,
        's': setpoint
    })
    
    # Rotate if needed
    if len(temps) > 720:
        temps = temps[-720:]
    
    # Save
    with open('/data/temperatures.json', 'w') as f:
        ujson.dump(temps, f)
```

## Alternative: Cloud Storage

If local storage proves insufficient or backup is desired:

### Option 1: HTTP POST to Raspberry Pi

- Run Flask endpoint on RPi: `POST /api/temperatures`
- ESP32 sends data every 10 minutes
- RPi stores in SQLite (existing data_logger.py)

### Option 2: Google Sheets

- Use Google Sheets API
- Simple HTTP POST, no infrastructure needed
- Free tier: 60 requests/minute

### Option 3: InfluxDB Cloud

- Time-series database optimized for this use case
- Free tier: 30-day retention, unlimited writes
- Query via HTTP API

**Recommendation**: Start with local storage. Add cloud backup only if needed.

## Performance Considerations

### Write Frequency

- **Prices**: Once per day (when new data available)
- **Periods**: 1-4 times per day (after optimization runs)
- **Temperatures**: Every 10 minutes = 144 writes/day

**Total writes**: ~146 per day

### Flash Wear

- ESP32 flash: ~100,000 write cycles per sector
- With wear leveling: Even distribution across flash
- Expected lifetime: >10 years at current write rate

### Memory Usage

- During write: Load existing JSON (~52 KB) + append + save
- MicroPython heap: Typically 100+ KB available
- **No memory issues expected**

## Testing Checklist

- [ ] Verify JSON file creation on ESP32
- [ ] Test rotation (add >720 temperature entries)
- [ ] Measure actual flash usage
- [ ] Verify data persistence across reboots
- [ ] Test error handling (full flash, corrupted JSON)
- [ ] Benchmark write performance (should be <100ms)

## Future Enhancements

1. **Compression**: gzip JSON before writing (2-3x smaller)
2. **Binary format**: Use msgpack instead of JSON (smaller + faster)
3. **Database**: SQLite-like embedded DB (if ported to MicroPython)
4. **Web UI**: Serve stored data via ESP32 web server

## See Also

- [docs/fujitsu_api.md](fujitsu_api.md) - Temperature sensor mapping
- [docs/API_MODULES.md](API_MODULES.md) - Current daemon architecture
- [daemon_main.py](../daemon_main.py) - Reference implementation (RPi)
