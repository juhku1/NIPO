-- Cloudflare D1 Database Schema for NIPO Telemetry
-- Run this in Cloudflare Dashboard → D1 → telemetry-db → Console

CREATE TABLE IF NOT EXISTS telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  device_id TEXT DEFAULT 'pump',
  
  -- Status fields (from status.xml)
  pwr REAL,           -- Power consumption %
  tep2 REAL,          -- Water outlet temperature
  tep4 REAL,          -- Water inlet temperature  
  tep8 REAL,          -- Outdoor temperature
  
  -- Temperature fields (from temperatures.xml)
  tep1 REAL,          -- Heat exchanger temperature
  tep3 REAL,          -- (Reserved)
  tep5 REAL,          -- (Additional sensor)
  tep6 REAL,          -- (Additional sensor)
  tep7 REAL,          -- (Additional sensor)
  tep9 REAL,          -- Heat curve temperature
  
  -- Status codes
  st1 TEXT,           -- Status code 1
  st2 TEXT,           -- Status code 2
  st3 TEXT,           -- Status code 3
  st4 TEXT,           -- Status code 4
  st5 TEXT,           -- Status code 5
  
  -- Metadata
  reason TEXT,        -- Log reason (boot, snapshot, interval, etc.)
  mode TEXT           -- Logging mode (general/detailed)
);

-- Index for fast queries by timestamp
CREATE INDEX IF NOT EXISTS idx_timestamp ON telemetry(timestamp DESC);

-- Index for device filtering (if multiple devices in future)
CREATE INDEX IF NOT EXISTS idx_device ON telemetry(device_id);
