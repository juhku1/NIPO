SELECT timestamp, st1, datetime(timestamp, 'unixepoch') as dt
FROM telemetry 
WHERE timestamp >= strftime('%s', 'now', '-3 days')
ORDER BY timestamp DESC
LIMIT 100;
