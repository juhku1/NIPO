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
  mode TEXT,          -- Logging mode (general/detailed)
  profile INTEGER     -- Active optimization profile (1=avoid expensive, 2=use cheap)
);

-- Index for fast queries by timestamp
CREATE INDEX IF NOT EXISTS idx_timestamp ON telemetry(timestamp DESC);

-- Index for device filtering (if multiple devices in future)
CREATE INDEX IF NOT EXISTS idx_device ON telemetry(device_id);

-- ========================================================================
-- PRICES TABLE - Nordpool electricity prices (15-minute intervals)
-- ========================================================================

CREATE TABLE IF NOT EXISTS prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL UNIQUE,  -- ISO 8601: "2026-01-15T02:15:00.000Z"
  price REAL NOT NULL,              -- Price in cents/kWh or €/MWh
  area TEXT DEFAULT 'FI',           -- Price area (FI, SE, NO, etc.)
  created_at INTEGER DEFAULT (unixepoch())
);

-- Index for fast queries by date
CREATE INDEX IF NOT EXISTS idx_prices_timestamp ON prices(timestamp);
CREATE INDEX IF NOT EXISTS idx_prices_date ON prices(DATE(timestamp));

-- ========================================================================
-- SCHEDULES TABLE - Optimized heating schedules
-- ========================================================================

CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  start TEXT NOT NULL,              -- ISO 8601: "2026-01-15T02:00:00.000Z"
  end TEXT NOT NULL,                -- ISO 8601: "2026-01-15T04:00:00.000Z"
  date TEXT NOT NULL,               -- Date: "2026-01-15"
  duration_hours REAL,              -- Duration in hours (e.g., 2.0)
  avg_price REAL,                   -- Average price during period
  created_at INTEGER DEFAULT (unixepoch()),
  
  UNIQUE(start, end)                -- Prevent duplicates
);

-- Index for fast queries by date
CREATE INDEX IF NOT EXISTS idx_schedules_date ON schedules(date);
CREATE INDEX IF NOT EXISTS idx_schedules_start ON schedules(start);
