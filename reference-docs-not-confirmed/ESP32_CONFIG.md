# ESP32 Configuration Options

## Overview

Configuration file for ESP32 local storage and data logging.

**File**: `/config/storage.json`

## Configuration Schema

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 180,
      "periods": 7,
      "temperatures": 180
    }
  },
  "sensors": {
    "temperature_interval_minutes": 10,
    "enabled_sensors": {
      "tep1": false,
      "tep2": true,
      "tep3": false,
      "tep4": true,
      "tep5": false,
      "tep6": false,
      "tep7": false,
      "tep8": true,
      "tep9": true
    }
  }
}
```

## Configuration Fields

### storage.enabled

**Type**: `boolean`  
**Default**: `true`  
**Description**: Master switch for local data storage

- `true`: Enable data logging to flash
- `false`: Disable all storage (daemon still runs, no logging)

### storage.retention_days

Controls how many days of historical data to keep.

#### prices

**Type**: `integer`  
**Default**: `180` (6 months)  
**Range**: `1-365`  
**Description**: Days of price data to retain

Storage: ~3.5 KB per day (96 entries)

#### periods

**Type**: `integer`  
**Default**: `7`  
**Range**: `1-365`  
**Description**: Days of optimization results to retain

Storage: ~0.25 KB per day (4 periods max)

#### temperatures

**Type**: `integer`  
**Default**: `180` (6 months)  
**Range**: `1-365`  
**Description**: Days of temperature data to retain

Storage depends on enabled sensors and interval:
- 9 sensors, 10-min: ~16 KB per day
- 4 sensors, 10-min: ~8.5 KB per day

### sensors.temperature_interval_minutes

**Type**: `integer`  
**Default**: `10`  
**Range**: `1-60`  
**Description**: How often to sample temperatures (minutes)

**Options**:
- `1`: Every minute (max resolution, 144 KB/day with 9 sensors)
- `5`: Every 5 minutes (28.8 KB/day with 9 sensors)
- `10`: Every 10 minutes (14.4 KB/day with 9 sensors) **← RECOMMENDED**
- `15`: Every 15 minutes (9.6 KB/day with 9 sensors)
- `30`: Every 30 minutes (4.8 KB/day with 9 sensors)

### sensors.enabled_sensors

**Type**: `object<boolean>`  
**Description**: Enable/disable individual temperature sensors

#### Sensor Mapping

| Sensor | Description | Typical Use | Default |
|--------|-------------|-------------|---------|
| `tep1` | Supply water (paluuvesi) | Optional monitoring | `false` |
| `tep2` | Return water (menovesi) | **Critical** - heat pump output | `true` |
| `tep3` | DHW (käyttövesi) | Not used in this system | `false` |
| `tep4` | Indoor temperature | **Critical** - room temp | `true` |
| `tep5` | Reserved/unused | Always 0.0°C | `false` |
| `tep6` | Reserved/unused | Always 0.0°C | `false` |
| `tep7` | Reserved/unused | Always 0.0°C | `false` |
| `tep8` | Outdoor temperature | **Critical** - outdoor air | `true` |
| `tep9` | Setpoint (käyrän pyyntö) | **Critical** - target temp | `true` |

**Recommended minimal set** (4 sensors): `tep2, tep4, tep8, tep9`

## Storage Calculation Examples

### Example 1: Default (6 months, 4 sensors)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 180,
      "periods": 7,
      "temperatures": 180
    }
  },
  "sensors": {
    "temperature_interval_minutes": 10,
    "enabled_sensors": {
      "tep2": true,
      "tep4": true,
      "tep8": true,
      "tep9": true
    }
  }
}
```

**Storage**: 2.1 MB (14.8% of 14.5 MB available)

- Prices (6 months): 624 KB
- Periods (7 days): 1.7 KB
- Temperatures (4 sensors, 6 months): 1.5 MB

### Example 2: Maximum (6 months, all 9 sensors)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 180,
      "periods": 7,
      "temperatures": 180
    }
  },
  "sensors": {
    "temperature_interval_minutes": 10,
    "enabled_sensors": {
      "tep1": true,
      "tep2": true,
      "tep3": true,
      "tep4": true,
      "tep5": true,
      "tep6": true,
      "tep7": true,
      "tep8": true,
      "tep9": true
    }
  }
}
```

**Storage**: 3.4 MB (23.3% of 14.5 MB available)

- Prices (6 months): 624 KB
- Periods (7 days): 1.7 KB
- Temperatures (9 sensors, 6 months): 2.8 MB

### Example 3: Minimal (1 month, 4 sensors)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 30,
      "periods": 7,
      "temperatures": 30
    }
  },
  "sensors": {
    "temperature_interval_minutes": 10,
    "enabled_sensors": {
      "tep2": true,
      "tep4": true,
      "tep8": true,
      "tep9": true
    }
  }
}
```

**Storage**: 360 KB (2.5% of 14.5 MB available)

- Prices (1 month): 104 KB
- Periods (7 days): 1.7 KB
- Temperatures (4 sensors, 1 month): 255 KB

### Example 4: High-resolution (1 week, 4 sensors, 1-min)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 7,
      "periods": 7,
      "temperatures": 7
    }
  },
  "sensors": {
    "temperature_interval_minutes": 1,
    "enabled_sensors": {
      "tep2": true,
      "tep4": true,
      "tep8": true,
      "tep9": true
    }
  }
}
```

**Storage**: 619 KB (4.3% of 14.5 MB available)

- Prices (1 week): 24.5 KB
- Periods (7 days): 1.7 KB
- Temperatures (4 sensors, 1 week, 1-min): 593 KB

## Implementation

### Loading Configuration

```python
import ujson

def load_storage_config():
    """Load storage configuration from file."""
    try:
        with open('/config/storage.json', 'r') as f:
            config = ujson.load(f)
        return config
    except OSError:
        # Return defaults if file doesn't exist
        return {
            'storage': {
                'enabled': True,
                'retention_days': {
                    'prices': 180,
                    'periods': 7,
                    'temperatures': 180
                }
            },
            'sensors': {
                'temperature_interval_minutes': 10,
                'enabled_sensors': {
                    'tep1': False,
                    'tep2': True,
                    'tep3': False,
                    'tep4': True,
                    'tep5': False,
                    'tep6': False,
                    'tep7': False,
                    'tep8': True,
                    'tep9': True
                }
            }
        }
```

### Using Configuration

```python
config = load_storage_config()

# Check if storage is enabled
if not config['storage']['enabled']:
    print('Storage disabled, skipping data logging')
    return

# Get enabled sensors
enabled = [
    tep for tep, enabled in config['sensors']['enabled_sensors'].items()
    if enabled
]
print(f'Logging sensors: {enabled}')

# Get temperature interval
interval = config['sensors']['temperature_interval_minutes']
print(f'Sampling every {interval} minutes')

# Get retention days
retention = config['storage']['retention_days']['temperatures']
max_entries = (1440 // interval) * retention  # entries per day × days
print(f'Keeping {max_entries} temperature entries ({retention} days)')
```

### Rotation with Configuration

```python
def rotate_temperatures(config):
    """Rotate temperature data based on config."""
    retention_days = config['storage']['retention_days']['temperatures']
    interval_min = config['sensors']['temperature_interval_minutes']
    max_entries = (1440 // interval_min) * retention_days
    
    try:
        with open('/data/temperatures.json', 'r') as f:
            temps = ujson.load(f)
        
        if len(temps) > max_entries:
            temps = temps[-max_entries:]  # Keep newest
            
            with open('/data/temperatures.json', 'w') as f:
                ujson.dump(temps, f)
                
            print(f'Rotated to {len(temps)} entries ({retention_days} days)')
    except OSError:
        pass
```

## Storage Limits

With 16 MB ESP32 flash (14.5 MB available):

| Config | Prices | Temps | Total | % Flash |
|--------|--------|-------|-------|---------|
| 1 year, 9 sensors, 10-min | 1.2 MB | 5.5 MB | 6.7 MB | 46% |
| 6 months, 9 sensors, 10-min | 624 KB | 2.8 MB | 3.4 MB | 23% |
| 6 months, 4 sensors, 10-min | 624 KB | 1.5 MB | 2.1 MB | 15% |
| 3 months, 4 sensors, 10-min | 312 KB | 765 KB | 1.1 MB | 7% |
| 1 month, 4 sensors, 10-min | 104 KB | 255 KB | 360 KB | 2.5% |

**Recommendation**: Use 6 months with 4 sensors (2.1 MB, 15% flash) for optimal balance.

## Web UI Configuration

Future enhancement: Add web interface on ESP32 to modify config:

```
http://192.168.x.x/config

═══════════════════════════════════════════
  VILP DAEMON - STORAGE CONFIGURATION
═══════════════════════════════════════════

GENERAL SETTINGS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  [x] Enable data storage
  
DATA RETENTION (days)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Electricity Prices
    Keep last: [180] days (1-365)
    Current size: 624 KB
  
  Optimization Periods  
    Keep last: [7] days (1-90)
    Current size: 1.7 KB
  
  Temperature Logs
    Keep last: [180] days (1-365)
    Current size: 1.5 MB (depends on sensors)

TEMPERATURE SENSORS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Sampling interval: [10] minutes (1-60)
  
  Critical sensors (recommended):
    [x] tep2 - Return water (menovesi)
    [x] tep4 - Indoor temperature
    [x] tep8 - Outdoor temperature
    [x] tep9 - Setpoint (heating curve target)
  
  Additional sensors (optional):
    [ ] tep1 - Supply water (paluuvesi)
    [ ] tep3 - DHW (domestic hot water)
    [ ] tep5 - Reserved/unused
    [ ] tep6 - Reserved/unused
    [ ] tep7 - Reserved/unused

STORAGE SUMMARY
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Total storage used: 2.1 MB / 14.5 MB (15%)
  Estimated lifetime: >10 years (flash wear)
  
  [Save Configuration]  [Reset to Defaults]
  [Download Data]       [Clear All Data]
═══════════════════════════════════════════
```

### GUI Features

**Individual controls for:**
1. ✅ Master enable/disable switch
2. ✅ Separate retention days for each data type:
   - Prices: 1-365 days
   - Periods: 1-90 days
   - Temperatures: 1-365 days
3. ✅ Temperature sampling interval: 1-60 minutes
4. ✅ Individual sensor enable/disable (9 checkboxes)
5. ✅ Real-time storage usage display
6. ✅ Data export and management buttons

**Dynamic updates:**
- Storage size updates when changing retention or enabled sensors
- Shows current flash usage percentage
- Warns if approaching storage limits (>80%)

## See Also

- [ESP32_STORAGE.md](ESP32_STORAGE.md) - Storage architecture
- [fujitsu_api.md](fujitsu_api.md) - Temperature sensor details
- [daemon_main.py](../daemon_main.py) - Reference implementation
