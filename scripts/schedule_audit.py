#!/usr/bin/env python3
"""
Schedule audit helper.

Fetches optimized periods from the ESP32, verifies what Cloudflare exposes to the UI,
reads the actual Fujitsu timer state via the ESP32 proxy endpoint, and highlights
any mismatches between the three sources.
"""

import argparse
import datetime as dt
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, Iterable, List, Sequence, Tuple

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover (Python <3.9)
    print("This script requires Python 3.9+ (zoneinfo module missing).", file=sys.stderr)
    sys.exit(2)

FINNISH_WEEKDAYS = ["Ma", "Ti", "Ke", "To", "Pe", "La", "Su"]
FINNISH_WEEKDAY_TO_INDEX = {name: idx for idx, name in enumerate(FINNISH_WEEKDAYS)}
TZ = ZoneInfo("Europe/Helsinki")


class FetchError(RuntimeError):
    pass


def fetch_json(url: str) -> Dict:
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            payload = response.read().decode("utf-8")
            return json.loads(payload)
    except urllib.error.HTTPError as exc:  # pragma: no cover (network)
        raise FetchError(f"HTTP {exc.code} for {url}") from exc
    except urllib.error.URLError as exc:  # pragma: no cover (network)
        raise FetchError(f"Failed to reach {url}: {exc.reason}") from exc


def parse_timestamp(value) -> int:
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str):
        string_value = value.strip()
        if string_value.endswith("Z"):
            string_value = string_value[:-1] + "+00:00"
        return int(dt.datetime.fromisoformat(string_value).timestamp())
    raise ValueError(f"Unsupported timestamp value: {value!r}")


def normalize_schedule_entries(entries: Sequence[Dict]) -> List[Dict]:
    normalized: List[Dict] = []
    for entry in entries:
        try:
            start_ts = parse_timestamp(entry["start"])
            end_ts = parse_timestamp(entry["end"])
        except (KeyError, ValueError) as exc:
            raise ValueError(f"Invalid schedule entry: {entry}") from exc

        start_local = dt.datetime.fromtimestamp(start_ts, TZ)
        end_local = dt.datetime.fromtimestamp(end_ts, TZ)

        normalized.append({
            "weekday": start_local.weekday(),
            "weekday_label": FINNISH_WEEKDAYS[start_local.weekday()],
            "start_minutes": start_local.hour * 60 + start_local.minute,
            "end_minutes": end_local.hour * 60 + end_local.minute,
            "start_iso": start_local.isoformat(timespec="minutes"),
            "end_iso": end_local.isoformat(timespec="minutes"),
            "source": entry,
        })
    return normalized


def device_periods_for_weekday(device_data: Dict, weekday_index: int) -> List[Dict]:
    periods = []
    for period in device_data.get("periods", []):
        if FINNISH_WEEKDAY_TO_INDEX.get(period.get("weekday")) != weekday_index:
            continue
        start_str = period.get("start", "00:00")
        end_str = period.get("end", "00:00")
        start_minutes = _hhmm_to_minutes(start_str)
        end_minutes = _hhmm_to_minutes(end_str)
        periods.append({
            "weekday": weekday_index,
            "weekday_label": FINNISH_WEEKDAYS[weekday_index],
            "start_minutes": start_minutes,
            "end_minutes": end_minutes,
            "start_hhmm": start_str,
            "end_hhmm": end_str,
            "source": period,
        })
    return periods


def _hhmm_to_minutes(value: str) -> int:
    hour, minute = value.split(":")
    return int(hour) * 60 + int(minute)


def to_slot_set(periods: Iterable[Dict]) -> List[Tuple[int, int, int]]:
    return sorted({(p["weekday"], p["start_minutes"], p["end_minutes"]) for p in periods})


def describe_slot(slot: Tuple[int, int, int]) -> str:
    weekday, start_minutes, end_minutes = slot
    return f"{FINNISH_WEEKDAYS[weekday]} {minutes_to_hhmm(start_minutes)}-{minutes_to_hhmm(end_minutes)}"


def minutes_to_hhmm(value: int) -> str:
    hour = value // 60
    minute = value % 60
    return f"{hour:02d}:{minute:02d}"


def compare_slots(reference: List[Tuple[int, int, int]], other: List[Tuple[int, int, int]]):
    ref_set = set(reference)
    other_set = set(other)
    missing_in_other = sorted(ref_set - other_set)
    extra_in_other = sorted(other_set - ref_set)
    return missing_in_other, extra_in_other


def build_url(base: str, path: str, **params) -> str:
    query = urllib.parse.urlencode(params)
    return f"{base.rstrip('/')}{path}?{query}" if query else f"{base.rstrip('/')}{path}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare optimizer, Cloudflare, and device timer schedules.")
    parser.add_argument("--date", help="Date to inspect (YYYY-MM-DD). Defaults to today in Europe/Helsinki.")
    parser.add_argument("--local-url", default="http://192.168.68.140/api",
                        help="Base URL for the ESP32 API (default: %(default)s)")
    parser.add_argument("--cloudflare-url", default="https://nipo.juhku1.workers.dev/api",
                        help="Base URL for the Cloudflare Worker API (default: %(default)s)")
    args = parser.parse_args()

    target_date = args.date
    if not target_date:
        target_date = dt.datetime.now(TZ).strftime("%Y-%m-%d")

    weekday_index = dt.datetime.strptime(target_date, "%Y-%m-%d").weekday()

    local_url = build_url(args.local_url, "/schedules", date=target_date)
    cf_url = build_url(args.cloudflare_url, "/schedules", date=target_date)
    device_url = build_url(args.local_url, "/device/timer")

    print(f"Fetching local schedules: {local_url}")
    local_data = fetch_json(local_url)
    print(f"Fetching Cloudflare schedules: {cf_url}")
    cf_data = fetch_json(cf_url)
    print(f"Fetching device timer state: {device_url}")
    device_data = fetch_json(device_url)

    local_periods = normalize_schedule_entries(local_data.get("schedules", []))
    cf_periods = normalize_schedule_entries(cf_data.get("schedules", []))
    device_periods = device_periods_for_weekday(device_data, weekday_index)

    local_slots = to_slot_set(local_periods)
    cf_slots = to_slot_set(cf_periods)
    device_slots = to_slot_set(device_periods)

    print_summary("Local ↔ Cloudflare", local_slots, cf_slots)
    print_summary("Local ↔ Device Timer", local_slots, device_slots)

    if not local_slots:
        print("No local optimized periods found for the selected date.")
    return 0


def print_summary(title: str, reference_slots, other_slots):
    missing, extra = compare_slots(reference_slots, other_slots)
    print(f"\n== {title} ==")
    if not missing and not extra:
        print("✔ Data matches")
        return
    if missing:
        print("✖ Missing in target:")
        for slot in missing:
            print(f"   - {describe_slot(slot)}")
    if extra:
        print("✖ Extra in target:")
        for slot in extra:
            print(f"   + {describe_slot(slot)}")


if __name__ == "__main__":
    sys.exit(main())
