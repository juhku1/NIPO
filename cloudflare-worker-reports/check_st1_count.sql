SELECT st1, COUNT(*) as count, 
       MIN(datetime(timestamp, 'unixepoch')) as first_time,
       MAX(datetime(timestamp, 'unixepoch')) as last_time
FROM telemetry 
WHERE timestamp >= strftime('%s', 'now', '-1 days')
GROUP BY st1
ORDER BY st1;
