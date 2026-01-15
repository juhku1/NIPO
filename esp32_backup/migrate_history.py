#!/usr/bin/env python3
"""
Migrate local telemetry history from ESP32 to Cloudflare D1 database
"""

import requests
import json
import time

# Configuration
ESP32_IP = "192.168.68.140"  # Change to your ESP32 IP
CLOUDFLARE_URL = "https://telemetri-api.juhku1.workers.dev/write"

def fetch_local_history():
    """Fetch telemetry history from ESP32"""
    print(f"Fetching history from ESP32 at {ESP32_IP}...")
    print("(This may take 10-30 seconds due to ESP32 memory limitations...)")
    url = f"http://{ESP32_IP}/api/telemetry?limit=10000"
    
    try:
        response = requests.get(url, timeout=120)  # 2 minute timeout
        response.raise_for_status()
        data = response.json()
        entries = data.get('entries', [])
        print(f"✓ Fetched {len(entries)} entries from ESP32")
        return entries
    except Exception as e:
        print(f"✗ Failed to fetch from ESP32: {e}")
        return []

def upload_to_cloudflare(entry):
    """Upload single entry to Cloudflare"""
    try:
        # Convert entry format if needed
        payload = {
            "ts": entry.get("ts") or entry.get("timestamp"),
            "device_id": "esp32",
            "reason": entry.get("reason"),
            "mode": entry.get("mode"),
            "status": {},
            "temperatures": {}
        }
        
        # Handle nested vs flat format
        if "status" in entry and isinstance(entry["status"], dict):
            payload["status"] = entry["status"]
        if "temperatures" in entry and isinstance(entry["temperatures"], dict):
            payload["temperatures"] = entry["temperatures"]
        
        # If flat format, organize fields
        for key in ["pwr", "tep2", "tep4", "tep8", "st1", "st2", "st3", "st4", "st5"]:
            if key in entry and entry[key] is not None:
                payload["status"][key] = entry[key]
        
        for key in ["tep1", "tep3", "tep5", "tep6", "tep7", "tep9"]:
            if key in entry and entry[key] is not None:
                payload["temperatures"][key] = entry[key]
        
        response = requests.post(CLOUDFLARE_URL, json=payload, timeout=5)
        return response.status_code == 200
    except Exception as e:
        print(f"  ✗ Upload failed: {e}")
        return False

def main():
    print("=" * 60)
    print("Telemetry History Migration: ESP32 → Cloudflare D1")
    print("=" * 60)
    
    # Fetch from ESP32
    entries = fetch_local_history()
    if not entries:
        print("No entries to migrate. Exiting.")
        return
    
    # Upload to Cloudflare
    print(f"\nUploading {len(entries)} entries to Cloudflare...")
    success_count = 0
    failed_count = 0
    
    for i, entry in enumerate(entries, 1):
        if upload_to_cloudflare(entry):
            success_count += 1
        else:
            failed_count += 1
        
        # Progress update every 10 entries
        if i % 10 == 0:
            print(f"  Progress: {i}/{len(entries)} ({success_count} OK, {failed_count} failed)")
        
        # Rate limiting (don't hammer Cloudflare)
        time.sleep(0.1)
    
    print("\n" + "=" * 60)
    print(f"Migration complete!")
    print(f"  ✓ Successfully uploaded: {success_count}")
    print(f"  ✗ Failed: {failed_count}")
    print("=" * 60)

if __name__ == "__main__":
    main()
