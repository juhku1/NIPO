export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // --- getCooldownData ja getWarmupData ---
    async function getCooldownData(limit = 100) {
      const schedules = await env.DB.prepare(`
        SELECT id, date, start, end, duration_hours, avg_price
        FROM schedules
        ORDER BY start DESC
        LIMIT 500
      `).all();
      if (!schedules.results || schedules.results.length === 0) return [];
      const cooldownEvents = [];
      for (const schedule of schedules.results) {
        const startTime = new Date(schedule.start).getTime() / 1000;
        const endTime = new Date(schedule.end).getTime() / 1000;
        const telemetry = await env.DB.prepare(`
          SELECT timestamp, pwr, tep8, tep2
          FROM telemetry
          WHERE timestamp >= ? AND timestamp <= ?
          AND pwr IS NOT NULL
          ORDER BY timestamp ASC
        `).bind(startTime, endTime).all();
        if (!telemetry.results || telemetry.results.length < 2) continue;
        const pwrDown = telemetry.results.find(t => t.pwr < 20);
        if (!pwrDown) continue;
        const pwrUp = telemetry.results.find(t => t.timestamp > pwrDown.timestamp && t.pwr > 20);
        if (!pwrUp) continue;
        const cooldownSeconds = pwrUp.timestamp - startTime;
        const cooldownHours = cooldownSeconds / 3600;
        const cooldownMinutes = cooldownSeconds / 60;
        if (cooldownMinutes < 20) continue;
        const startTelemetry = telemetry.results[0];
        const endTelemetry = pwrUp;
        const storageTempDrop = startTelemetry.tep2 && endTelemetry.tep2
          ? startTelemetry.tep2 - endTelemetry.tep2
          : null;
        const cooldownRate = storageTempDrop && cooldownHours > 0
          ? storageTempDrop / cooldownHours
          : null;
        cooldownEvents.push({
          schedule_id: schedule.id,
          period_start: schedule.start,
          period_end: schedule.end,
          pwr_down_time: new Date(pwrDown.timestamp * 1000).toISOString(),
          first_heating: new Date(pwrUp.timestamp * 1000).toISOString(),
          cooldown_duration_h: parseFloat(cooldownHours.toFixed(2)),
          outdoor_temp: startTelemetry.tep8,
          storage_temp_start: startTelemetry.tep2,
          storage_temp_end: endTelemetry.tep2,
          storage_temp_drop: storageTempDrop ? parseFloat(storageTempDrop.toFixed(2)) : null,
          cooldown_rate_c_per_h: cooldownRate ? parseFloat(cooldownRate.toFixed(2)) : null,
          avg_price: schedule.avg_price,
          duration_hours: schedule.duration_hours
        });
        if (cooldownEvents.length >= limit) break;
      }
      return cooldownEvents;
    }

    async function getWarmupData(limit = 100) {
      const schedules = await env.DB.prepare(`
        SELECT id, date, start, end, duration_hours, avg_price
        FROM schedules
        ORDER BY start DESC
        LIMIT 500
      `).all();
      if (!schedules.results || schedules.results.length === 0) return [];
      const warmupEvents = [];
      for (const schedule of schedules.results) {
        const warmupStartTime = new Date(schedule.end).getTime() / 1000;
        const searchEndTime = warmupStartTime + (8 * 3600);
        const telemetry = await env.DB.prepare(`
          SELECT timestamp, pwr, tep8, tep2, tep9
          FROM telemetry
          WHERE timestamp >= ? AND timestamp <= ?
          AND tep2 IS NOT NULL AND tep9 IS NOT NULL
          ORDER BY timestamp ASC
        `).bind(warmupStartTime, searchEndTime).all();
        if (!telemetry.results || telemetry.results.length < 5) continue;
        const startTemp = telemetry.results[0].tep2;
        const startSetpoint = telemetry.results[0].tep9;
        const maxSetpoint = Math.max(...telemetry.results.map(t => t.tep9));
        const setpointRise = maxSetpoint - startSetpoint;
        if (setpointRise < 3) continue;
        let warmupEndIndex = telemetry.results.length - 1;
        let foundSetpointDrop = false;
        for (let i = 1; i < telemetry.results.length; i++) {
          if (telemetry.results[i].tep9 < startSetpoint - 2) {
            warmupEndIndex = i - 1;
            foundSetpointDrop = true;
            break;
          }
        }
        if (!foundSetpointDrop) {
          let maxTemp = startTemp;
          telemetry.results.forEach((t, idx) => {
            if (t.tep2 > maxTemp) {
              maxTemp = t.tep2;
              warmupEndIndex = idx;
            }
          });
        }
        const firstHeating = telemetry.results[0];
        const lastHeating = telemetry.results[warmupEndIndex];
        const warmupSeconds = lastHeating.timestamp - firstHeating.timestamp;
        const warmupHours = warmupSeconds / 3600;
        const warmupMinutes = warmupSeconds / 60;
        if (warmupMinutes < 10) continue;
        const endTemp = lastHeating.tep2;
        const tempRise = startTemp && endTemp ? endTemp - startTemp : null;
        const warmupRate = tempRise && warmupHours > 0
          ? tempRise / warmupHours
          : null;
        const avgPower = telemetry.results
          .filter(t => t.pwr > 50)
          .reduce((sum, t) => sum + t.pwr, 0) / 
          telemetry.results.filter(t => t.pwr > 50).length;
        warmupEvents.push({
          schedule_id: schedule.id,
          period_start: schedule.start,
          period_end: schedule.end,
          heating_start: new Date(firstHeating.timestamp * 1000).toISOString(),
          heating_end: new Date(lastHeating.timestamp * 1000).toISOString(),
          warmup_duration_h: parseFloat(warmupHours.toFixed(2)),
          outdoor_temp: firstHeating.tep8,
          storage_temp_start: startTemp,
          storage_temp_end: endTemp,
          temp_rise: tempRise ? parseFloat(tempRise.toFixed(2)) : null,
          warmup_rate_c_per_h: warmupRate ? parseFloat(warmupRate.toFixed(2)) : null,
          avg_power: avgPower ? parseFloat(avgPower.toFixed(0)) : null,
          avg_price: schedule.avg_price,
          duration_hours: schedule.duration_hours
        });
        if (warmupEvents.length >= limit) break;
      }
      return warmupEvents;
    }

    // --- RAPORTTIENDPOINTIT ---

    // GET /raportti - Päävalikko
    if (url.pathname === '/raportti' && request.method === 'GET') {
      const html = `<!DOCTYPE html>
<html lang="fi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Lämpöpumpun raportit</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            padding: 40px 20px;
        }
        .container { max-width: 1200px; margin: 0 auto; }
        h1 { 
            color: white; 
            text-align: center; 
            margin-bottom: 50px; 
            font-size: 2.5em;
            text-shadow: 2px 2px 4px rgba(0,0,0,0.2);
        }
        .reports-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
            gap: 30px;
            margin-top: 30px;
        }
        .report-card {
            background: white;
            border-radius: 12px;
            padding: 30px;
            box-shadow: 0 10px 30px rgba(0,0,0,0.3);
            transition: transform 0.3s ease, box-shadow 0.3s ease;
        }
        .report-card:hover {
            transform: translateY(-5px);
            box-shadow: 0 15px 40px rgba(0,0,0,0.4);
        }
        .report-card h2 {
            color: #2c3e50;
            margin-bottom: 15px;
            font-size: 1.5em;
        }
        .report-card p {
            color: #7f8c8d;
            line-height: 1.6;
            margin-bottom: 20px;
        }
        .report-card a {
            display: inline-block;
            padding: 12px 24px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
            text-decoration: none;
            border-radius: 6px;
            font-weight: 600;
            transition: opacity 0.3s ease;
        }
        .report-card a:hover {
            opacity: 0.9;
        }
        .icon { font-size: 2em; margin-bottom: 15px; }
    </style>
</head>
<body>
    <div class="container">
        <h1>📊 Lämpöpumpun raportit</h1>
        <div class="reports-grid">
            <div class="report-card">
                <div class="icon">❄️</div>
                <h2>Cooldown-raportti</h2>
                <p>Analysoi jäähdytysjaksojen kestoa, lämpötilan laskua ja tehokkuutta eri ulkolämpötiloissa.</p>
                <a href="/cooldown-raportti">Avaa raportti →</a>
            </div>
            <div class="report-card">
                <div class="icon">🔥</div>
                <h2>Warmup-raportti</h2>
                <p>Analysoi lämmitysjaksojen kestoa, lämpötilan nousua ja energiankulutusta.</p>
                <a href="/warmup-raportti">Avaa raportti →</a>
            </div>
        </div>
    </div>
</body>
</html>`;
      return new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    // GET /cooldown-raportti
    if (url.pathname === '/cooldown-raportti' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '1000');
        const data = await getCooldownData(limit);
        
        const avgDuration = data.length > 0 
          ? (data.reduce((sum, d) => sum + d.cooldown_duration_h, 0) / data.length).toFixed(2)
          : 0;
        const avgTempDrop = data.length > 0
          ? (data.reduce((sum, d) => sum + (d.storage_temp_drop || 0), 0) / data.length).toFixed(2)
          : 0;
        const avgRate = data.length > 0
          ? (data.reduce((sum, d) => sum + (d.cooldown_rate_c_per_h || 0), 0) / data.length).toFixed(2)
          : 0;

        const rows = data.map(d => `
          <tr>
            <td>${new Date(d.period_start).toLocaleString('fi-FI')}</td>
            <td>${new Date(d.pwr_down_time).toLocaleString('fi-FI')}</td>
            <td>${new Date(d.first_heating).toLocaleString('fi-FI')}</td>
            <td>${d.cooldown_duration_h} h</td>
            <td>${d.outdoor_temp !== null ? d.outdoor_temp + ' °C' : '-'}</td>
            <td>${d.storage_temp_start !== null ? d.storage_temp_start + ' °C' : '-'}</td>
            <td>${d.storage_temp_end !== null ? d.storage_temp_end + ' °C' : '-'}</td>
            <td>${d.storage_temp_drop !== null ? d.storage_temp_drop + ' °C' : '-'}</td>
            <td>${d.cooldown_rate_c_per_h !== null ? d.cooldown_rate_c_per_h + ' °C/h' : '-'}</td>
            <td>${d.avg_price !== null ? d.avg_price.toFixed(2) + ' c/kWh' : '-'}</td>
          </tr>
        `).join('');

        const html = `<!DOCTYPE html>
<html lang="fi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Cooldown-raportti</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: #f5f7fa;
            padding: 20px;
        }
        .container { max-width: 1600px; margin: 0 auto; }
        h1 { 
            color: #2c3e50; 
            margin-bottom: 30px;
            font-size: 2em;
        }
        .back-link {
            display: inline-block;
            margin-bottom: 20px;
            padding: 10px 20px;
            background: #3498db;
            color: white;
            text-decoration: none;
            border-radius: 5px;
        }
        .back-link:hover { background: #2980b9; }
        .stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
            gap: 20px;
            margin-bottom: 30px;
        }
        .stat-card {
            background: white;
            padding: 20px;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        }
        .stat-card h3 { color: #7f8c8d; font-size: 0.9em; margin-bottom: 10px; }
        .stat-card .value { color: #2c3e50; font-size: 2em; font-weight: bold; }
        table {
            width: 100%;
            background: white;
            border-radius: 8px;
            overflow: hidden;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
            border-collapse: collapse;
        }
        th, td { 
            padding: 12px; 
            text-align: left; 
            border-bottom: 1px solid #ecf0f1;
        }
        th { 
            background: #3498db; 
            color: white; 
            font-weight: 600;
            position: sticky;
            top: 0;
        }
        tr:hover { background: #f8f9fa; }
        .no-data { 
            text-align: center; 
            padding: 40px; 
            color: #7f8c8d; 
        }
    </style>
</head>
<body>
    <div class="container">
        <a href="/raportti" class="back-link">← Takaisin</a>
        <h1>❄️ Cooldown-raportti</h1>
        
        <div class="stats">
            <div class="stat-card">
                <h3>Jaksoja yhteensä</h3>
                <div class="value">${data.length}</div>
            </div>
            <div class="stat-card">
                <h3>Keskimääräinen kesto</h3>
                <div class="value">${avgDuration} h</div>
            </div>
            <div class="stat-card">
                <h3>Keskim. lämpötilan lasku</h3>
                <div class="value">${avgTempDrop} °C</div>
            </div>
            <div class="stat-card">
                <h3>Keskim. laskun nopeus</h3>
                <div class="value">${avgRate} °C/h</div>
            </div>
        </div>

        ${data.length > 0 ? `
        <table>
            <thead>
                <tr>
                    <th>Jakso alkoi</th>
                    <th>Pwr alas</th>
                    <th>Lämmitys alkoi</th>
                    <th>Kesto</th>
                    <th>Ulkolämpö</th>
                    <th>Varaajan T (alku)</th>
                    <th>Varaajan T (loppu)</th>
                    <th>Lämpötilan lasku</th>
                    <th>Laskun nopeus</th>
                    <th>Keskim. hinta</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        ` : '<div class="no-data">Ei cooldown-jaksoja näytettäväksi</div>'}
    </div>
</body>
</html>`;
        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      } catch (error) {
        return new Response(`Virhe: ${error.message}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    }

    // GET /warmup-raportti
    if (url.pathname === '/warmup-raportti' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '1000');
        const data = await getWarmupData(limit);
        
        const avgDuration = data.length > 0 
          ? (data.reduce((sum, d) => sum + d.warmup_duration_h, 0) / data.length).toFixed(2)
          : 0;
        const avgTempRise = data.length > 0
          ? (data.reduce((sum, d) => sum + (d.temp_rise || 0), 0) / data.length).toFixed(2)
          : 0;
        const avgRate = data.length > 0
          ? (data.reduce((sum, d) => sum + (d.warmup_rate_c_per_h || 0), 0) / data.length).toFixed(2)
          : 0;
        const avgPower = data.length > 0
          ? (data.reduce((sum, d) => sum + (d.avg_power || 0), 0) / data.length).toFixed(0)
          : 0;

        const rows = data.map(d => `
          <tr>
            <td>${new Date(d.period_end).toLocaleString('fi-FI')}</td>
            <td>${new Date(d.heating_start).toLocaleString('fi-FI')}</td>
            <td>${new Date(d.heating_end).toLocaleString('fi-FI')}</td>
            <td>${d.warmup_duration_h} h</td>
            <td>${d.outdoor_temp !== null ? d.outdoor_temp + ' °C' : '-'}</td>
            <td>${d.storage_temp_start !== null ? d.storage_temp_start + ' °C' : '-'}</td>
            <td>${d.storage_temp_end !== null ? d.storage_temp_end + ' °C' : '-'}</td>
            <td>${d.temp_rise !== null ? d.temp_rise + ' °C' : '-'}</td>
            <td>${d.warmup_rate_c_per_h !== null ? d.warmup_rate_c_per_h + ' °C/h' : '-'}</td>
            <td>${d.avg_power !== null ? d.avg_power + ' W' : '-'}</td>
            <td>${d.avg_price !== null ? d.avg_price.toFixed(2) + ' c/kWh' : '-'}</td>
          </tr>
        `).join('');

        const html = `<!DOCTYPE html>
<html lang="fi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Warmup-raportti</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: #f5f7fa;
            padding: 20px;
        }
        .container { max-width: 1600px; margin: 0 auto; }
        h1 { 
            color: #2c3e50; 
            margin-bottom: 30px;
            font-size: 2em;
        }
        .back-link {
            display: inline-block;
            margin-bottom: 20px;
            padding: 10px 20px;
            background: #27ae60;
            color: white;
            text-decoration: none;
            border-radius: 5px;
        }
        .back-link:hover { background: #229954; }
        .stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
            gap: 20px;
            margin-bottom: 30px;
        }
        .stat-card {
            background: white;
            padding: 20px;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        }
        .stat-card h3 { color: #7f8c8d; font-size: 0.9em; margin-bottom: 10px; }
        .stat-card .value { color: #2c3e50; font-size: 2em; font-weight: bold; }
        table {
            width: 100%;
            background: white;
            border-radius: 8px;
            overflow: hidden;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
            border-collapse: collapse;
        }
        th, td { 
            padding: 12px; 
            text-align: left; 
            border-bottom: 1px solid #ecf0f1;
        }
        th { 
            background: #27ae60; 
            color: white; 
            font-weight: 600;
            position: sticky;
            top: 0;
        }
        tr:hover { background: #f8f9fa; }
        .no-data { 
            text-align: center; 
            padding: 40px; 
            color: #7f8c8d; 
        }
    </style>
</head>
<body>
    <div class="container">
        <a href="/raportti" class="back-link">← Takaisin</a>
        <h1>🔥 Warmup-raportti</h1>
        
        <div class="stats">
            <div class="stat-card">
                <h3>Jaksoja yhteensä</h3>
                <div class="value">${data.length}</div>
            </div>
            <div class="stat-card">
                <h3>Keskimääräinen kesto</h3>
                <div class="value">${avgDuration} h</div>
            </div>
            <div class="stat-card">
                <h3>Keskim. lämpötilan nousu</h3>
                <div class="value">${avgTempRise} °C</div>
            </div>
            <div class="stat-card">
                <h3>Keskim. nousun nopeus</h3>
                <div class="value">${avgRate} °C/h</div>
            </div>
            <div class="stat-card">
                <h3>Keskim. teho</h3>
                <div class="value">${avgPower} W</div>
            </div>
        </div>

        ${data.length > 0 ? `
        <table>
            <thead>
                <tr>
                    <th>Jakso päättyi</th>
                    <th>Lämmitys alkoi</th>
                    <th>Lämmitys päättyi</th>
                    <th>Kesto</th>
                    <th>Ulkolämpö</th>
                    <th>Varaajan T (alku)</th>
                    <th>Varaajan T (loppu)</th>
                    <th>Lämpötilan nousu</th>
                    <th>Nousun nopeus</th>
                    <th>Keskim. teho</th>
                    <th>Keskim. hinta</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        ` : '<div class="no-data">Ei warmup-jaksoja näytettäväksi</div>'}
    </div>
</body>
</html>`;
        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      } catch (error) {
        return new Response(`Virhe: ${error.message}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    }

    // --- Analyysit ja debug-endpointit ---

    // GET /api/cooldown-analysis
    if (url.pathname === '/api/cooldown-analysis' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '100');
        const data = await getCooldownData(limit);
        
        const analysis = {
          total_events: data.length,
          avg_duration_h: data.length > 0 
            ? (data.reduce((sum, d) => sum + d.cooldown_duration_h, 0) / data.length).toFixed(2)
            : 0,
          avg_temp_drop: data.length > 0
            ? (data.reduce((sum, d) => sum + (d.storage_temp_drop || 0), 0) / data.length).toFixed(2)
            : 0,
          avg_rate_c_per_h: data.length > 0
            ? (data.reduce((sum, d) => sum + (d.cooldown_rate_c_per_h || 0), 0) / data.length).toFixed(2)
            : 0
        };

        return new Response(JSON.stringify({ analysis, events: data }), {
          headers: { 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/cooldown-debug
    if (url.pathname === '/api/cooldown-debug' && request.method === 'GET') {
      try {
        const limit = 20;
        const schedulesResult = await env.DB.prepare(`
          SELECT * FROM schedules ORDER BY start DESC LIMIT ?
        `).bind(limit).all();

        const telemetryResult = await env.DB.prepare(`
          SELECT * FROM telemetry ORDER BY timestamp DESC LIMIT ?
        `).bind(limit).all();

        return new Response(JSON.stringify({
          schedules: schedulesResult.results || [],
          telemetry: telemetryResult.results || [],
          meta: { limit }
        }), {
          headers: { 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // --- Fallback ---
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  }
};
