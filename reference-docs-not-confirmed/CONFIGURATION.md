# Configuration Guide

## Configuration File

The daemon uses `daemon_config.json` for runtime configuration. If the file doesn't exist, default values are used.

### Example Configuration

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

**Note:** Price data is automatically fetched for all available days from Nordpool API (typically today + tomorrow).

See `daemon_config_example.json` for a complete example with comments.

## Configuration Parameters

### Optimization Parameters

#### `reduction_hours` (float, default: 6.0)
Total hours of heating reduction per day.

**Range:** 2.0 - 20.0 hours

**Examples:**
- `2.0` = Reduce heating for 2 hours (minimal)
- `6.0` = Reduce for 6 hours (balanced, default)
- `12.0` = Reduce for 12 hours (aggressive)
- `20.0` = Reduce for 20 hours (extreme savings)

**Recommended:** 4.0 - 8.0 hours for balanced comfort and savings.

---

#### `max_periods` (int, default: 4)
Maximum number of separate reduction periods per day.

The optimizer tries to group adjacent expensive slots into continuous periods, but won't exceed this limit.

**Examples:**
- `1` = One single continuous period (simplest)
- `2` = Up to two separate periods (e.g., morning + evening peaks)
- `4` = Up to four periods (maximum flexibility)

**Note:** Device supports max 4 timer periods per day.

**Recommended:** 
- `1-2` for simplicity and predictability
- `3-4` for maximum optimization and price savings

---

#### `slot_minutes` (int, default: 30)
Duration of optimization time slots in minu)
- `30` = 30-minute slots (standard, good balance)

**Trade-offs:**
- Smaller slots (15 min) = More precise optimization, but may create more fragmented periods
- Larger slots (30 min) = Simpler periods, easier to predict

**Technical details:**
- Nordpool API provides prices in 15-minute intervals
- Device timer supports 10-minute precision
- Both 15 and 30 minute slots work perfectly

**Recommended:** `30` (good balance between precision and simplicitycreate more fragmented periods
- Larger slots (30 min) = Simpler periods, easier to predict

**Recommended:** `30` (matches typical Nordpool data intervals)

---

#### `min_data_hours` (float, default: 12.0)
Minimum hours of price data required to optimize a day.

If a day has less than this amount of data, it will be skipped in optimization.

**Examples:**
- `12.0` = Require at least 12 hours of data (half day)
- `18.0` = Require 18 hours (conservative)
- `6.0` = Require only 6 hours (aggressive, may optimize with partial data)

**Use case:** Tomorrow's prices are typically published around 14:00, so at 16:00 run time you'll have ~22 hours of tomorrow's data.

**Recommended:** `12.0` (ensures reasonable data coverage)

---

### Scheduling Parameters

#### `schedule_time` (string, default: "16:00")
Daily time to run automatic optimization (24-hour format).

**Examples:**
- `"16:00"` = 4:00 PM (after next day prices are published)
- `"14:30"` = 2:30 PM (earlier, but may have incomplete data)
- `"22:00"` = 10:00 PM (late evening)

**Note:** Nordpool publishes next day prices around 13:00-14:00 EET.

**Recommended:** `2`

---

### Device Parameters

#### `device_url` (string, required)
Heat pump device URL.

**Example:** `"http://192.168.68.128"`

**Note:** Must match `BASE_URL` in `config_secret.py`

---

#### `enabled` (boolean, default: true)
Enable or disable automatic optimization.

**Examples:**
- `true` = Daemon runs normally
- `false` = Skip optimization (manual mode)

**Use case:** Temporarily disable automation without stopping the daemon.

---

## Usage Examples

### Conservative (Simple, Predictable)
```json
{
  "reduction_hours": 4.0,
  "max_periods": 1,
  "slot_minutes": 30,
  "min_data_hours": 18.0,
  "schedule_time": "16:00"
}
```
One 4-hour period during the most expensive time.

---

### Balanced (Default)
```json
{
  "reduction_hours": 6.0,
  "max_periods": 4,
  "slot_minutes": 30,
}
```
One 4-hour period during the most expensive time.

---

### Balanced (Default)
```json
{
  "reduction_hours": 6.0,
  "max_periods": 4,
  "slot_minutes": 30,
  "min_data_hours": 12.0
}
```
Up to 6 hours across max 4 periods. Good balance of savings and comfort.

---

### Aggressive (Maximum Savings)
```json
{
  "reduction_hours": 8.0,
  "max_periods": 4,
  "slot_minutes": 15,
  "min_data_hours": 6.0est

# Run once to apply
python3 daemon_main.py --once
```

The daemon will automatically reload `daemon_config.json` on each run.
