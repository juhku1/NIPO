# ESP32 Configuration Examples

## Individual Parameter Control

Each storage parameter can be configured independently:

### Example 1: Different retention for each data type

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 365,
      "periods": 30,
      "temperatures": 90
    }
  },
  "sensors": {
    "temperature_interval_minutes": 15,
    "enabled_sensors": {
      "tep2": true,
      "tep4": true,
      "tep8": true,
      "tep9": true
    }
  }
}
```

**Use case**: Long price history for analysis (1 year), moderate temperature data (3 months), short optimization history (1 month)

**Storage**: 
- Prices (365 days): 1.2 MB
- Periods (30 days): 7.3 KB
- Temperatures (4 sensors, 90 days, 15-min): 584 KB
- **Total: 1.8 MB**

---

### Example 2: High-resolution monitoring (debugging)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 7,
      "periods": 7,
      "temperatures": 14
    }
  },
  "sensors": {
    "temperature_interval_minutes": 1,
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

**Use case**: Troubleshooting heat pump behavior with all sensors at maximum resolution

**Storage**:
- Prices (7 days): 24.5 KB
- Periods (7 days): 1.7 KB
- Temperatures (9 sensors, 14 days, 1-min): 2.7 MB
- **Total: 2.7 MB**

---

### Example 3: Minimal storage (space-constrained)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 2,
      "periods": 7,
      "temperatures": 7
    }
  },
  "sensors": {
    "temperature_interval_minutes": 30,
    "enabled_sensors": {
      "tep4": true,
      "tep8": true
    }
  }
}
```

**Use case**: Only essential data - current prices and outdoor/indoor temps

**Storage**:
- Prices (2 days): 6.9 KB
- Periods (7 days): 1.7 KB
- Temperatures (2 sensors, 7 days, 30-min): 30 KB
- **Total: 38.6 KB**

---

### Example 4: Seasonal analysis (winter heating season)

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 180,
      "periods": 180,
      "temperatures": 180
    }
  },
  "sensors": {
    "temperature_interval_minutes": 10,
    "enabled_sensors": {
      "tep1": true,
      "tep2": true,
      "tep4": true,
      "tep8": true,
      "tep9": true
    }
  }
}
```

**Use case**: Full 6-month heating season analysis with 5 key sensors

**Storage**:
- Prices (180 days): 624 KB
- Periods (180 days): 44 KB
- Temperatures (5 sensors, 180 days, 10-min): 1.8 MB
- **Total: 2.5 MB**

---

### Example 5: Price optimization focus

```json
{
  "storage": {
    "enabled": true,
    "retention_days": {
      "prices": 365,
      "periods": 365,
      "temperatures": 30
    }
  },
  "sensors": {
    "temperature_interval_minutes": 60,
    "enabled_sensors": {
      "tep8": true
    }
  }
}
```

**Use case**: Long-term price pattern analysis, minimal temperature logging

**Storage**:
- Prices (365 days): 1.2 MB
- Periods (365 days): 90 KB
- Temperatures (1 sensor, 30 days, 60-min): 42 KB
- **Total: 1.3 MB**

---

## GUI Parameter Independence

### Configuration Matrix

| Parameter | Type | Independent Control | GUI Element |
|-----------|------|---------------------|-------------|
| `storage.enabled` | boolean | ✅ Master switch | Checkbox |
| `retention_days.prices` | int (1-365) | ✅ Separate slider | Number input |
| `retention_days.periods` | int (1-365) | ✅ Separate slider | Number input |
| `retention_days.temperatures` | int (1-365) | ✅ Separate slider | Number input |
| `temperature_interval_minutes` | int (1-60) | ✅ Separate slider | Number input / Select |
| `enabled_sensors.tep1` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep2` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep3` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep4` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep5` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep6` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep7` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep8` | boolean | ✅ Individual toggle | Checkbox |
| `enabled_sensors.tep9` | boolean | ✅ Individual toggle | Checkbox |

**Total**: 14 independently configurable parameters

---

## GUI Interaction Examples

### Scenario 1: User wants long price history but short temperature logs

**Steps**:
1. Set "Electricity Prices - Keep last:" to `365` days
2. Set "Temperature Logs - Keep last:" to `30` days
3. Keep "Optimization Periods" at `7` days
4. Click "Save Configuration"

**Result**: Config saved with different retention for each data type

---

### Scenario 2: User wants to disable unused sensors

**Steps**:
1. Uncheck `tep5`, `tep6`, `tep7` (unused sensors)
2. Uncheck `tep1` (supply water - not critical)
3. Uncheck `tep3` (DHW - not used)
4. Keep only `tep2`, `tep4`, `tep8`, `tep9` checked
5. Click "Save Configuration"

**Result**: Only 4 critical sensors logged, saves ~50% storage

---

### Scenario 3: User wants higher resolution during troubleshooting

**Steps**:
1. Change "Sampling interval" from `10` to `1` minute
2. Enable all sensors (check all tep1-tep9)
3. Reduce "Temperature Logs - Keep last:" from `180` to `7` days
4. Click "Save Configuration"
5. *After troubleshooting*: Revert to normal settings

**Result**: High-resolution data for 1 week, then return to efficient long-term storage

---

### Scenario 4: User wants to disable storage temporarily

**Steps**:
1. Uncheck "Enable data storage"
2. Click "Save Configuration"

**Result**: Daemon continues running (optimization, device control) but no data is saved to flash. Existing data remains intact.

---

## Dynamic Storage Calculator (GUI Feature)

The GUI can show real-time storage estimates as user changes settings:

```javascript
// Pseudo-code for GUI calculator
function calculateStorage(config) {
    const PRICE_PER_DAY = 3.5;  // KB
    const PERIOD_PER_DAY = 0.25;  // KB
    const TEMP_PER_SENSOR_DAY_10MIN = 1.6;  // KB
    
    let pricesKB = config.retention_days.prices * PRICE_PER_DAY;
    let periodsKB = config.retention_days.periods * PERIOD_PER_DAY;
    
    let enabledCount = Object.values(config.enabled_sensors).filter(e => e).length;
    let samplesPerDay = 1440 / config.temperature_interval_minutes;
    let tempKB = config.retention_days.temperatures * 
                 enabledCount * 
                 TEMP_PER_SENSOR_DAY_10MIN * 
                 (samplesPerDay / 144);
    
    let totalMB = (pricesKB + periodsKB + tempKB) / 1024;
    let percentUsed = (totalMB / 14.5) * 100;
    
    return {
        prices: pricesKB,
        periods: periodsKB,
        temperatures: tempKB,
        total: totalMB,
        percent: percentUsed
    };
}

// Update display on any config change
updateStorageDisplay(calculateStorage(currentConfig));
```

**GUI Display**:
```
Storage Summary
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Prices:       624 KB
Periods:      1.7 KB
Temperatures: 1.5 MB
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Total: 2.1 MB / 14.5 MB (15%)
[████████░░░░░░░░░░░░] 15%
```

Updates instantly when user changes any setting!

---

## Configuration Presets

GUI can offer quick presets:

```
┌─────────────────────────────────────────┐
│ Quick Presets                           │
├─────────────────────────────────────────┤
│ ( ) Minimal (38 KB)                     │
│     2d prices, 7d periods, 7d temps     │
│     2 sensors, 30-min interval          │
│                                         │
│ (•) Balanced (2.1 MB) ← RECOMMENDED     │
│     6mo prices, 7d periods, 6mo temps   │
│     4 sensors, 10-min interval          │
│                                         │
│ ( ) Maximum (3.4 MB)                    │
│     6mo prices, 7d periods, 6mo temps   │
│     9 sensors, 10-min interval          │
│                                         │
│ ( ) Debug (2.7 MB)                      │
│     7d prices, 7d periods, 14d temps    │
│     9 sensors, 1-min interval           │
│                                         │
│ ( ) Custom                              │
│     Configure manually below            │
└─────────────────────────────────────────┘
```

When user selects a preset, all individual parameters are updated accordingly. User can then fine-tune from there.

---

## See Also

- [ESP32_CONFIG.md](ESP32_CONFIG.md) - Full configuration reference
- [ESP32_STORAGE.md](ESP32_STORAGE.md) - Storage architecture
