# Configuration Refactoring (10.1.2026)

## Overview

Major refactoring to centralize all configuration and use universal JSON storage.

## Changes Made

### 1. Environment Variables (.env)

**Created**: `.env` and `.env.example`

Secrets moved from `config_secret.py` to `.env`:
```bash
DEVICE_BASE_URL=http://192.168.68.128
DEVICE_USERNAME=admin
DEVICE_PASSWORD=1952
```

**Benefits**:
- Never commit secrets to git (.env in .gitignore)
- Standard practice for credentials
- Easy to change per environment

### 2. Unified Configuration (daemon_config.json)

**Restructured** configuration into logical sections:

```json
{
  "optimization": {
    "reduction_hours": 6.0,
    "max_periods": 4,
    "slot_minutes": 30,
    "min_data_hours": 12.0
  },
  "schedule": {
    "enabled": true,
    "time": "16:00"
  },
  "device": {
    "timeout": 10,
    "post_wait": 5.0,
    "_post_wait_warning": "Fujitsu recommends 5s...",
    "retry_attempts": 3,
    "cache_ttl": 300
  },
  "storage": {
    "enabled": true,
    "retention_days": {...},
    "temperature_interval_minutes": 10,
    "enabled_sensors": {...}
  },
  "logging": {
    "level": "INFO",
    "file": "vilp_daemon.log",
    "console": true
  }
}
```

**Benefits**:
- All settings in one place
- Warnings for critical settings (post_wait)
- Self-documenting structure
- Easy to extend

### 3. Universal JSON Storage (json_storage.py)

**Created**: `json_storage.py` - replaces `data_logger.py`

**Features**:
- ✅ Works on both RPi and ESP32 (no SQLite dependency)
- ✅ Compact JSON format (no indentation)
- ✅ Automatic rotation (configurable retention)
- ✅ Atomic writes (write to .tmp, then rename)
- ✅ Per-sensor enable/disable
- ✅ Configurable sampling intervals

**Storage files** (in `data/` directory):
- `prices.json` - Electricity prices
- `periods.json` - Optimization results
- `temperatures.json` - Temperature readings
- `device_status.json` - Latest device status

**Storage capacity** (ESP32 16MB flash):
- 6 months, 4 sensors: 2.1 MB (15% flash)
- 6 months, 9 sensors: 3.4 MB (23% flash)

### 4. Device API Config Integration

**Updated**: `device_api/core.py`

```python
# Old way
device = FujitsuDevice("http://...", "admin", "1952", timeout=10, post_wait=5.0)

# New way
device = FujitsuDevice(config=config)  # Reads .env and config automatically
```

**Features**:
- Reads credentials from .env file
- Reads timeout, post_wait, etc. from daemon_config.json
- Warns if post_wait differs from Fujitsu recommendation (5.0s)
- No hardcoded values

### 5. Updated daemon_main.py

**Changes**:
- Removed `data_logger` dependency
- Uses `JSONStorage` instead of SQLite
- Reads all settings from `daemon_config.json`
- Configurable logging (level, file, console)
- Saves temperatures and device status automatically

### 6. Removed/Deprecated

**Moved to OLD/**:
- `data_logger.py` - SQLite logger (RPi only)
- `vilp_history.db` - SQLite database
- `config_secret.py` - Replaced by .env

**Added to requirements.txt**:
- `python-dotenv` - For .env file support

## Migration Guide

### For Existing Users

1. **Create .env file**:
```bash
cp .env.example .env
# Edit .env with your credentials
```

2. **Update daemon_config.json**:
```bash
# Backup old config
cp daemon_config.json daemon_config.json.backup

# Use new structure (see daemon_config_example.json)
```

3. **Install new dependency**:
```bash
pip install python-dotenv
```

4. **Old data preserved**:
- SQLite database moved to `OLD/vilp_history.db`
- Can be converted to JSON if needed

5. **Test**:
```bash
python daemon_main.py --test
```

## Benefits of New Architecture

### 1. Cross-Platform
- Same code works on RPi and ESP32
- No platform-specific dependencies (SQLite)
- JSON is universally supported

### 2. Simpler Deployment
- One config file for all settings
- Secrets in .env (never committed)
- No database migrations

### 3. Easier Configuration
- All settings documented in place
- Warnings for critical values
- Hierarchical structure

### 4. Better for ESP32
- Minimal memory usage
- Configurable retention
- Selective sensor logging
- Atomic file writes (safe for flash)

### 5. Developer Friendly
- No hardcoded values
- Easy to test (--test flag)
- Clear separation of concerns
- Type hints and documentation

## Configuration Reference

### Optimization Settings

| Setting | Range | Default | Description |
|---------|-------|---------|-------------|
| reduction_hours | 2-20 | 6.0 | Hours of heating reduction per day |
| max_periods | 1-4 | 4 | Max separate periods per day |
| slot_minutes | 30, 60 | 30 | Optimization slot duration |
| min_data_hours | 1-24 | 12.0 | Min price data hours required |

### Device Settings

| Setting | Range | Default | Warning |
|---------|-------|---------|---------|
| timeout | 5-60 | 10 | HTTP request timeout (seconds) |
| post_wait | 1-10 | 5.0 | **Fujitsu recommends 5.0s!** |
| retry_attempts | 1-5 | 3 | HTTP retry count |
| cache_ttl | 60-600 | 300 | Status cache lifetime (seconds) |

### Storage Settings

| Setting | Range | Default | Description |
|---------|-------|---------|-------------|
| enabled | true/false | true | Enable/disable data storage |
| retention_days.prices | 1-365 | 180 | Price data retention (days) |
| retention_days.periods | 1-365 | 365 | Optimization results retention |
| retention_days.temperatures | 1-365 | 180 | Temperature data retention |
| temperature_interval_minutes | 1-60 | 10 | Sampling interval |

### Sensor Selection

Enable/disable individual temperature sensors:
- `tep1`: Supply water (paluuvesi)
- `tep2`: **Return water (menovesi)** ← Recommended
- `tep3`: DHW (käyttövesi)
- `tep4`: **Indoor temperature** ← Recommended
- `tep5-7`: Reserved/unused
- `tep8`: **Outdoor temperature** ← Recommended
- `tep9`: **Setpoint (käyrän pyyntö)** ← Recommended

## Testing

```bash
# Test mode (dry run, no device update)
python daemon_main.py --test

# Run once and exit
python daemon_main.py --once

# Normal daemon mode
python daemon_main.py
```

## Storage Stats

Check storage usage:
```python
from json_storage import JSONStorage

storage = JSONStorage('data', config)
stats = storage.get_stats()

print(stats)
# {
#   'prices': {'entries': 192, 'size_kb': 6.9},
#   'periods': {'entries': 28, 'size_kb': 1.7},
#   'temperatures': {'entries': 720, 'size_kb': 43.6},
#   'device_status': {'entries': 1, 'size_kb': 0.5}
# }
```

## See Also

- [ESP32_STORAGE.md](ESP32_STORAGE.md) - ESP32 storage architecture
- [ESP32_CONFIG.md](ESP32_CONFIG.md) - ESP32 configuration
- [CONFIGURATION.md](CONFIGURATION.md) - General configuration guide
- [API_MODULES.md](API_MODULES.md) - Module architecture
