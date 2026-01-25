SELECT COUNT(*) as total_schedules FROM schedules;
SELECT COUNT(*) as recent_month FROM schedules WHERE start >= datetime('now', '-30 days');
SELECT date, start, end, duration_hours, avg_price 
FROM schedules 
WHERE start >= datetime('now', '-30 days')
ORDER BY start DESC 
LIMIT 10;
