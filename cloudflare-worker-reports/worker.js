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
          LIMIT 2000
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
        
        // Suodata pois epäluotettavat jaksot
        // 1. Vähintään 2°C pudotus (muuten mittausepätarkkuus)
        // 2. Vähintään 45 min kesto (muuten liian lyhyt)
        // 3. Positiivinen laskunopeus (ei nousua)
        if (!storageTempDrop || storageTempDrop < 2) continue;
        if (cooldownMinutes < 45) continue;
        if (!cooldownRate || cooldownRate < 0.1) continue;
        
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

    async function getWarmupData(limit = 100, days = 60) {
      // Hae telemetriadata halutulta aikaväliltä
      const startTime = Math.floor(Date.now() / 1000) - (days * 24 * 60 * 60);
      
      const telemetryRaw = await env.DB.prepare(`
        SELECT timestamp, pwr, tep8, tep2, tep9
        FROM telemetry
        WHERE timestamp >= ?
        ORDER BY timestamp ASC
        LIMIT 20000
      `).bind(startTime).all();
      
      if (!telemetryRaw.results || telemetryRaw.results.length < 100) return [];
      
      // Aggregoi data 1-minuutin ikkunoihin (koska kentät ovat eri riveillä)
      const timeWindow = 60;
      const aggregated = new Map();
      
      for (const row of telemetryRaw.results) {
        const windowStart = Math.floor(row.timestamp / timeWindow) * timeWindow;
        if (!aggregated.has(windowStart)) {
          aggregated.set(windowStart, { timestamp: windowStart, pwr: null, tep8: null, tep2: null, tep9: null });
        }
        const entry = aggregated.get(windowStart);
        if (row.pwr !== null) entry.pwr = row.pwr;
        if (row.tep8 !== null) entry.tep8 = row.tep8;
        if (row.tep2 !== null) entry.tep2 = row.tep2;
        if (row.tep9 !== null) entry.tep9 = row.tep9;
      }
      
      const telemetry = Array.from(aggregated.values())
        .filter(t => t.tep9 !== null && t.tep2 !== null)
        .sort((a, b) => a.timestamp - b.timestamp);
      
      const warmupEvents = [];
      const debugInfo = {
        totalDataPoints: telemetry.length,
        setpointRises: 0,
        setpointRises1C: 0,
        setpointRises15C: 0,
        insufficientData: 0,
        success: 0
      };
      
      // Etsi kohdat missä pyyntikäyrä nousee ≥3°C
      for (let i = 1; i < telemetry.length - 1; i++) {
        const prevSetpoint = telemetry[i - 1].tep9;
        const currSetpoint = telemetry[i].tep9;
        const setpointRise = currSetpoint - prevSetpoint;
        
        // Debug: laske eri kynnykset
        if (setpointRise >= 1) debugInfo.setpointRises1C++;
        if (setpointRise >= 1.5) debugInfo.setpointRises15C++;
        
        // Jos pyyntikäyrä nousee vähintään 3°C
        if (setpointRise >= 3) {
          debugInfo.setpointRises++;
          
          const warmupStartTime = telemetry[i].timestamp;
          const warmupEndTime = warmupStartTime + (30 * 60); // 30 min
          
          // Kerää 30 min data
          const warmupData = telemetry.filter(t => 
            t.timestamp >= warmupStartTime && 
            t.timestamp <= warmupEndTime &&
            t.tep2 !== null
          );
          
          if (warmupData.length < 3) {
            debugInfo.insufficientData++;
            continue;
          }
          
          // Varmistus: tarkista että pyyntikäyrä ei putoa takaisin 15 min sisällä
          const checkTime = warmupStartTime + (15 * 60);
          const setpointAfter15min = telemetry.find(t => 
            t.timestamp >= checkTime && 
            t.timestamp <= warmupEndTime &&
            t.tep9 !== null
          );
          
          if (setpointAfter15min && setpointAfter15min.tep9 < currSetpoint - 1) {
            debugInfo.insufficientData++; // Pyyntikäyrä putosi takaisin, ei oikea warmup
            continue;
          }
          
          const warmupEnd = warmupData[warmupData.length - 1];
          const actualDurationMin = (warmupEnd.timestamp - warmupStartTime) / 60;
          const actualDurationH = actualDurationMin / 60;
          
          const startTemp = warmupData[0].tep2;
          const endTemp = warmupEnd.tep2;
          const tempRise = endTemp - startTemp;
          
          if (tempRise < 1) continue; // Liian pieni nousu
          
          const warmupRate = actualDurationH > 0 ? tempRise / actualDurationH : null;
          
          // Laske keskiteho (PWR on prosentteja 0-100%)
          const powerReadings = warmupData.filter(t => t.pwr !== null && t.pwr > 10);
          const avgPower = powerReadings.length > 0
            ? powerReadings.reduce((sum, t) => sum + t.pwr, 0) / powerReadings.length
            : null;
          
          // Laske nettoteho: P_netto = lämmitysnopeus + häviöt
          const k_coefficient = 0.020;
          const avgStorageTemp = (startTemp + endTemp) / 2;
          const temp_diff = avgStorageTemp - warmupData[0].tep8;
          const heat_loss_rate = k_coefficient * temp_diff;
          const net_heating_power = warmupRate ? warmupRate + heat_loss_rate : null;
          
          debugInfo.success++;
          
          warmupEvents.push({
            heating_start: new Date(warmupStartTime * 1000).toISOString(),
            heating_end: new Date(warmupEnd.timestamp * 1000).toISOString(),
            warmup_duration_h: parseFloat(actualDurationH.toFixed(2)),
            outdoor_temp: warmupData[0].tep8,
            storage_temp_start: startTemp,
            storage_temp_end: endTemp,
            temp_rise: parseFloat(tempRise.toFixed(2)),
            warmup_rate_c_per_h: warmupRate ? parseFloat(warmupRate.toFixed(2)) : null,
            avg_power: avgPower ? parseFloat(avgPower.toFixed(0)) : null,
            setpoint_rise: parseFloat(setpointRise.toFixed(1)),
            temp_diff: parseFloat(temp_diff.toFixed(2)),
            heat_loss_rate: parseFloat(heat_loss_rate.toFixed(2)),
            net_heating_power: net_heating_power ? parseFloat(net_heating_power.toFixed(2)) : null
          });
          
          if (warmupEvents.length >= limit) break;
          
          // Hyppää yli tämä warmup-jakso ettemme laske samaa kahteen kertaan
          i += Math.floor(30 * 60 / timeWindow);
        }
      }
      
      console.log('Warmup debug:', debugInfo);
      return warmupEvents;
    }

    // --- RAPORTTIENDPOINTIT ---

    // GET /raportti - Optimointiraportti (teho vs. hinta analyysi)
    // CORS ja iframe-tuki
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    if (url.pathname === '/raportti' && request.method === 'GET') {
      try {
        // Aikavälin valinta
        const period = url.searchParams.get('period') || 'year';
        const periodMap = {
          '24h': 1,
          '3d': 3,
          'week': 7,
          'month': 30,
          'year': 365,
          'max': 3650  // 10 vuotta = käytännössä kaikki
        };
        const days = periodMap[period] || 3;
        const periodLabels = {
          '24h': '24 tuntia',
          '3d': '3 päivää',
          'week': 'Viikko',
          'month': 'Kuukausi',
          'year': 'Vuosi',
          'max': 'Kaikki'
        };
        
        // Hae telemetria ja hinnat valitulta ajalta
        const startTime = Math.floor(Date.now() / 1000) - (days * 24 * 60 * 60);
        
        // Rajoita datamäärää estääksesi workerin kaatumisen
        const maxRows = 10000;
        const telemetryRes = await env.DB.prepare(`
          SELECT timestamp, pwr, tep8 
          FROM telemetry 
          WHERE timestamp >= ? AND pwr IS NOT NULL
          ORDER BY timestamp DESC
          LIMIT ?
        `).bind(startTime, maxRows).all();
        
        const pricesRes = await env.DB.prepare(`
          SELECT timestamp, price 
          FROM prices 
          WHERE timestamp >= datetime(?, 'unixepoch')
          ORDER BY timestamp DESC
          LIMIT ?
        `).bind(startTime, maxRows).all();

        // Yhdistä telemetria ja hinnat
        const telemetry = new Map();
        for (const row of telemetryRes.results || []) {
          telemetry.set(row.timestamp * 1000, { power: row.pwr, tep8: row.tep8 });
        }

        const prices = new Map();
        for (const row of pricesRes.results || []) {
          prices.set(new Date(row.timestamp).getTime(), row.price);
        }

        // Yhdistä data aikajanalla
        const merged = [];
        const priceTimestamps = Array.from(prices.keys()).sort((a,b) => a-b);
        
        for (const [timeMs, data] of telemetry) {
          let closestPrice = null;
          let minDiff = Infinity;
          
          for (const priceTimeMs of priceTimestamps) {
            const diff = Math.abs(timeMs - priceTimeMs);
            if (diff < minDiff) {
              minDiff = diff;
              closestPrice = prices.get(priceTimeMs);
            }
          }
          
          if (closestPrice !== null && minDiff < 3600000) {
            merged.push({ 
              time: new Date(timeMs).toISOString(),
              timeMs,
              power: data.power, 
              price: closestPrice,
              tep8: data.tep8
            });
          }
        }

        if (merged.length === 0) {
          return new Response('Ei riittävästi dataa analyysiä varten (tarvitaan telemetria + hinnat)', {
            status: 404,
            headers: { 'Content-Type': 'text/plain' }
          });
        }

        // Laske tilastot
        const totalPower = merged.reduce((sum, m) => sum + m.power, 0);
        const avgPower = (totalPower / merged.length).toFixed(2);
        const avgPrice = (merged.reduce((sum, m) => sum + m.price, 0) / merged.length).toFixed(2);
        
        // Korrelaatio teho vs. hinta (Pearson)
        const meanPower = totalPower / merged.length;
        const meanPrice = merged.reduce((sum, m) => sum + m.price, 0) / merged.length;
        let numerator = 0, denomPower = 0, denomPrice = 0;
        for (const m of merged) {
          numerator += (m.power - meanPower) * (m.price - meanPrice);
          denomPower += (m.power - meanPower) ** 2;
          denomPrice += (m.price - meanPrice) ** 2;
        }
        const correlation = numerator / Math.sqrt(denomPower * denomPrice);

        // Säästölaskuri
        const actualCost = merged.reduce((sum, m) => sum + (m.power * m.price / 100), 0);
        const flatCost = totalPower * meanPrice / 100;
        const savings = ((flatCost - actualCost) / flatCost * 100).toFixed(1);

        // Hintakvintilit (5 ryhmää)
        const priceValues = merged.map(m => m.price).sort((a, b) => a - b);
        const quintiles = [1, 2, 3, 4].map(i => priceValues[Math.floor(i * priceValues.length / 5)]);
        
        const getQuintile = (price) => {
          for (let i = 0; i < quintiles.length; i++) {
            if (price <= quintiles[i]) return i;
          }
          return 4;
        };

        const usageByQuintile = [0,0,0,0,0];
        for (const m of merged) {
          usageByQuintile[getQuintile(m.price)] += m.power;
        }
        const quintilePercents = usageByQuintile.map(usage => ((usage / totalPower) * 100).toFixed(1));

        // Ulkolämpötila
        const tempsWithTep8 = merged.filter(m => m.tep8 !== null);
        const avgTep8 = tempsWithTep8.length > 0 
          ? (tempsWithTep8.reduce((s, m) => s + m.tep8, 0) / tempsWithTep8.length).toFixed(1) 
          : 'N/A';

        // Liukuva keskiarvo teholle (2h) jos aikaväli >= 3 päivää
        const useSmoothPower = days >= 3;
        let powerData = merged.map(m => m.power);
        
        if (useSmoothPower) {
          const windowMs = 2 * 60 * 60 * 1000; // 2 tuntia
          powerData = merged.map((m, idx) => {
            const windowStart = m.timeMs - windowMs;
            const windowEnd = m.timeMs + windowMs;
            const windowPoints = merged.filter(p => p.timeMs >= windowStart && p.timeMs <= windowEnd);
            if (windowPoints.length === 0) return m.power;
            const sum = windowPoints.reduce((s, p) => s + p.power, 0);
            return sum / windowPoints.length;
          });
        }

        // Ongelmat
        const problems = [];
        if (correlation > -0.3) problems.push(`Heikko negatiivinen korrelaatio (${correlation.toFixed(2)}). Optimointi ei toimi hyvin.`);
        if (parseFloat(quintilePercents[4]) > 20) problems.push(`${quintilePercents[4]}% tehosta kalleimmassa viidenneksessä (pitäisi olla <20%).`);
        if (parseFloat(savings) < 0) problems.push(`Ei säästöjä! Todellinen hinta ${Math.abs(parseFloat(savings))}% korkeampi kuin tasainen käyttö.`);

        const html = `<!DOCTYPE html>
<html lang="fi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Optimointiraportti</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0"></script>
  <script src="https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
      color: #ffffff;
      min-height: 100vh;
      padding: 10px;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
    }
    h1 { 
      font-size: 2em;
      font-weight: 700;
      background: linear-gradient(135deg, #00d9ff 0%, #667eea 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
      text-align: center;
      margin-bottom: 20px;
    }
    h2 { 
      color: #00d9ff;
      margin-top: 30px;
      margin-bottom: 15px;
      font-size: 1.3em;
      font-weight: 600;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      margin: 20px 0;
    }
    .stat-card {
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 10px;
      padding: 15px;
      text-align: center;
      transition: all 0.3s ease;
    }
    .stat-card:hover {
      background: rgba(255, 255, 255, 0.08);
      border-color: #00d9ff;
      transform: translateY(-2px);
    }
    .stat-card.warning { 
      border-color: rgba(239, 68, 68, 0.5);
      background: rgba(239, 68, 68, 0.1);
    }
    .stat-card.success { 
      border-color: rgba(34, 197, 94, 0.5);
      background: rgba(34, 197, 94, 0.1);
    }
    .stat-value { 
      font-size: 1.8em;
      font-weight: 700;
      margin: 8px 0;
      color: #00d9ff;
    }
    .stat-label { 
      font-size: 0.85em;
      color: #a0aec0;
      line-height: 1.3;
    }
    .problems {
      background: rgba(239, 68, 68, 0.15);
      border: 1px solid rgba(239, 68, 68, 0.4);
      border-left: 4px solid #ef4444;
      padding: 15px;
      margin: 20px 0;
      border-radius: 8px;
      color: #fca5a5;
    }
    .problems h3 { margin-top: 0; color: #ef4444; }
    .problems ul { margin-left: 20px; margin-top: 10px; }
    .success-box {
      background: rgba(34, 197, 94, 0.15);
      border: 1px solid rgba(34, 197, 94, 0.4);
      border-left: 4px solid #22c55e;
      padding: 15px;
      margin: 20px 0;
      border-radius: 8px;
      color: #86efac;
    }
    .success-box h3 { margin-top: 0; color: #22c55e; }
    .chart-container {
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.2);
      padding: 20px;
      border-radius: 10px;
      margin: 15px 0;
    }
    canvas { max-height: 400px; }
    .period-selector {
      text-align: center;
      margin: 20px 0;
      padding: 15px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 10px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: center;
      align-items: center;
    }
    .period-selector label {
      width: 100%;
      margin-bottom: 8px;
      font-weight: 600;
      color: #00d9ff;
      font-size: 0.95em;
    }
    .period-btn {
      padding: 10px 18px;
      border: 2px solid rgba(0, 217, 255, 0.3);
      border-radius: 8px;
      font-size: 0.9em;
      cursor: pointer;
      background: rgba(0, 217, 255, 0.1);
      color: #00d9ff;
      transition: all 0.3s ease;
      font-weight: 500;
    }
    .period-btn:hover {
      background: rgba(0, 217, 255, 0.2);
      border-color: #00d9ff;
      transform: translateY(-1px);
    }
    .period-btn.active {
      background: rgba(0, 217, 255, 0.25);
      border-color: #00d9ff;
      color: #ffffff;
      font-weight: 600;
    }
    .nav-menu {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: center;
      margin: 20px 0;
    }
    .nav-btn {
      padding: 10px 20px;
      border: 2px solid rgba(102, 126, 234, 0.3);
      border-radius: 8px;
      background: rgba(102, 126, 234, 0.1);
      color: #a0aec0;
      text-decoration: none;
      transition: all 0.3s ease;
      font-weight: 500;
    }
    .nav-btn:hover {
      background: rgba(102, 126, 234, 0.2);
      border-color: #667eea;
      color: #ffffff;
    }
        
        .heatmap-container {
            background: rgba(255, 255, 255, 0.05);
            padding: 25px;
            border-radius: 15px;
            margin: 30px 0;
            border: 1px solid rgba(59, 130, 246, 0.3);
        }
        
        .heatmap-container h2 {
            font-size: 1.5em;
            margin-bottom: 20px;
            color: #60a5fa;
        }
        
        .heatmap {
            width: 100%;
            border-collapse: separate;
            border-spacing: 2px;
            margin-top: 15px;
        }
        
        .heatmap th {
            background: rgba(59, 130, 246, 0.2);
            padding: 10px;
            text-align: center;
            font-size: 0.85em;
            font-weight: 600;
            color: #60a5fa;
            border: none;
        }
        
        .heatmap td {
            padding: 12px 8px;
            text-align: center;
            font-weight: 600;
            font-size: 0.9em;
            border: none;
            position: relative;
            min-width: 60px;
        }
        
        .heatmap .row-header {
            background: rgba(59, 130, 246, 0.15);
            color: #60a5fa;
            font-weight: 600;
            text-align: right;
            padding-right: 12px;
        }
        
        .heatmap .empty-cell {
            background: rgba(255, 255, 255, 0.02);
            color: #4a5568;
            font-size: 0.75em;
        }
        
        .heatmap .cell-count {
            font-size: 0.7em;
            color: rgba(255, 255, 255, 0.5);
            display: block;
            margin-top: 2px;
        }
  </style>
</head>
<body>
  <div class="container">
    <h1>⚡ Optimointiraportti</h1>
    <div class="subtitle">Hintojen ja lämpötilojen analyysi (${periodLabels[period]})</div>
    
    <div class="nav-menu">
      <a href="/raportti" class="nav-btn">⚡ Optimointi</a>
      <a href="/cooldown-raportti" class="nav-btn">❄️ Cooldown</a>
      <a href="/warmup-raportti" class="nav-btn">🔥 Warmup</a>
      <a href="/sulatus-raportti" class="nav-btn">🧊 Sulatus</a>
    </div>
    
    <div class="period-selector">
      <button class="period-btn ${period === '24h' ? 'active' : ''}" onclick="changePeriod('24h')">24h</button>
      <button class="period-btn ${period === '3d' ? 'active' : ''}" onclick="changePeriod('3d')">3 päivää</button>
      <button class="period-btn ${period === 'week' ? 'active' : ''}" onclick="changePeriod('week')">Viikko</button>
      <button class="period-btn ${period === 'month' ? 'active' : ''}" onclick="changePeriod('month')">Kuukausi</button>
      <button class="period-btn ${period === 'year' ? 'active' : ''}" onclick="changePeriod('year')">Vuosi</button>
      <button class="period-btn ${period === 'max' ? 'active' : ''}" onclick="changePeriod('max')">Max</button>
    </div>
    
    <div class="stats">
      <div class="stat-card">
        <div class="stat-label">Datapisteitä</div>
        <div class="stat-value">${merged.length}</div>
        <div class="stat-label">${new Date(merged[0].timeMs).toLocaleDateString('fi-FI')} - ${new Date(merged[merged.length-1].timeMs).toLocaleDateString('fi-FI')}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Keskiteho</div>
        <div class="stat-value">${avgPower}W</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Keskihinta</div>
        <div class="stat-value">${avgPrice} c/kWh</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Ulkolämpö</div>
        <div class="stat-value">${avgTep8}°C</div>
      </div>
      <div class="stat-card ${parseFloat(correlation) < -0.3 ? 'success' : 'warning'}">
        <div class="stat-label">Korrelaatio (hinta ↔ teho)</div>
        <div class="stat-value">${correlation.toFixed(2)}</div>
        <div class="stat-label">${parseFloat(correlation) < -0.3 ? '✓ Hyvä!' : '⚠ Heikko'}</div>
      </div>
      <div class="stat-card ${parseFloat(savings) > 0 ? 'success' : 'warning'}">
        <div class="stat-label">Säästö vs. tasainen käyttö</div>
        <div class="stat-value">${savings}%</div>
        <div class="stat-label">${parseFloat(savings) > 0 ? '✓ Säästöä!' : '⚠ Tappiota'}</div>
      </div>
    </div>

    ${problems.length > 0 ? `
    <div class="problems">
      <h3>⚠️ Havaitut ongelmat</h3>
      <ul>${problems.map(p => `<li>${p}</li>`).join('')}</ul>
    </div>
    ` : `
    <div class="success-box">
      <h3>✓ Optimointi toimii hyvin!</h3>
      <p>Negatiivinen korrelaatio ja säästöjä - lämpöpumppu käyttää tehoa edullisina aikoina.</p>
    </div>
    `}

    <h2>Käyttö hintaryhmittäin</h2>
    <div class="chart-container">
      <canvas id="quintileChart"></canvas>
    </div>

    <h2>Teho vs. Hinta aikasarjana</h2>
    <div class="chart-container">
      <canvas id="timeseriesChart"></canvas>
    </div>
  </div>

  <script>
    function changePeriod(period) {
      window.location.href = '?period=' + period;
    }
    
    const quintileData = ${JSON.stringify(quintilePercents.map(parseFloat))};
    const maxQuintile = Math.max(...quintileData);
    
    // Hintaviidennekset
    new Chart(document.getElementById('quintileChart'), {
      type: 'bar',
      data: {
        labels: ['Halvin 20%', '20-40%', '40-60%', '60-80%', 'Kallein 20%'],
        datasets: [{
          label: 'Tehon osuus (%)',
          data: quintileData,
          backgroundColor: [
            'rgba(34, 197, 94, 0.8)',
            'rgba(0, 217, 255, 0.8)',
            'rgba(102, 126, 234, 0.8)',
            'rgba(251, 146, 60, 0.8)',
            'rgba(239, 68, 68, 0.8)'
          ],
          borderColor: [
            '#22c55e',
            '#00d9ff',
            '#667eea',
            '#fb923c',
            '#ef4444'
          ],
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        plugins: {
          legend: {
            labels: { color: '#ffffff' }
          }
        },
        scales: {
          y: { 
            beginAtZero: true, 
            max: Math.ceil(maxQuintile * 1.15),
            title: { display: true, text: 'Osuus kokonaistehosta (%)', color: '#00d9ff' },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          x: {
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.05)' }
          }
        }
      }
    });

    // Aikasarja
    new Chart(document.getElementById('timeseriesChart'), {
      type: 'line',
      data: {
        labels: ${JSON.stringify(merged.map(m => m.time))},
        datasets: [
          {
            label: 'Teho (W)${useSmoothPower ? ' - 2h liukuva keskiarvo' : ''}',
            data: ${JSON.stringify(powerData)},
            borderColor: '#00d9ff',
            backgroundColor: 'rgba(0, 217, 255, 0.1)',
            borderWidth: 2,
            tension: 0.1,
            yAxisID: 'y'
          },
          {
            label: 'Hinta (c/kWh)',
            data: ${JSON.stringify(merged.map(m => m.price))},
            borderColor: '#fb923c',
            backgroundColor: 'rgba(251, 146, 60, 0.1)',
            borderWidth: 2,
            tension: 0.1,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          tooltip: {
            callbacks: {
              title: function(context) {
                const date = new Date(context[0].label);
                const day = date.getDate();
                const month = date.getMonth() + 1;
                const hours = String(date.getHours()).padStart(2, '0');
                const minutes = String(date.getMinutes()).padStart(2, '0');
                return day + '.' + month + '. ' + hours + ':' + minutes;
              }
            }
          },
          legend: {
            labels: { color: '#ffffff' }
          }
        },
        scales: {
          y: { 
            type: 'linear', 
            display: true, 
            position: 'left', 
            title: { display: true, text: 'Teho (W)', color: '#00d9ff' },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          y1: { 
            type: 'linear', 
            display: true, 
            position: 'right', 
            title: { display: true, text: 'Hinta (c/kWh)', color: '#fb923c' },
            ticks: { color: '#a0aec0' },
            grid: { drawOnChartArea: false }
          },
          x: {
            type: 'time',
            time: {
              unit: 'hour',
              displayFormats: {
                hour: 'd.M. HH:mm',
                day: 'd.M.'
              }
            },
            min: ${JSON.stringify(merged[0].time)},
            max: ${JSON.stringify(merged[merged.length - 1].time)},
            ticks: { 
              color: '#a0aec0',
              callback: function(value, index, ticks) {
                const date = new Date(value);
                const day = date.getDate();
                const month = date.getMonth() + 1;
                const hours = String(date.getHours()).padStart(2, '0');
                const minutes = String(date.getMinutes()).padStart(2, '0');
                return day + '.' + month + '. ' + hours + ':' + minutes;
              }
            },
            grid: { color: 'rgba(255, 255, 255, 0.05)' }
          }
        }
      }
    });
  </script>
</body>
</html>`;
        
        return new Response(html, {
          headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8' }
        });
      } catch (error) {
        return new Response(`Virhe: ${error.message}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    }

    // GET /cooldown-raportti
    if (url.pathname === '/cooldown-raportti' && request.method === 'GET') {
      try {
        // Aikavälin valinta
        const period = url.searchParams.get('period') || 'year';
        const periodMap = {
          '24h': 1,
          '3d': 3,
          'week': 7,
          'month': 30,
          'year': 365,
          'max': 3650
        };
        const days = periodMap[period] || 3;
        const periodLabels = {
          '24h': '24 tuntia',
          '3d': '3 päivää',
          'week': 'Viikko',
          'month': 'Kuukausi',
          'year': 'Vuosi',
          'max': 'Kaikki'
        };
        const startTime = Math.floor(Date.now() / 1000) - (days * 24 * 60 * 60);
        
        const limit = parseInt(url.searchParams.get('limit') || '50');
        const data = await getCooldownData(limit);
        
        // Suodata vain valitun aikavälin jaksot
        const filteredData = data.filter(d => {
          const periodStartTime = new Date(d.period_start).getTime() / 1000;
          return periodStartTime >= startTime;
        });
        
        // Hae telemetria-data jokaiselle cooldown-jaksolle
        const periodsWithTelemetry = [];
        for (const period of filteredData) {
          const startTime = new Date(period.period_start).getTime() / 1000;
          const endTime = new Date(period.first_heating).getTime() / 1000;
          
          const telemetry = await env.DB.prepare(`
            SELECT timestamp, tep2, tep8
            FROM telemetry
            WHERE timestamp >= ? AND timestamp <= ?
            AND tep2 IS NOT NULL
            ORDER BY timestamp ASC
            LIMIT 1000
          `).bind(startTime, endTime).all();
          
          if (telemetry.results && telemetry.results.length >= 2) {
            // Laske keskimääräinen lämpötilaero
            const avgTempDiff = telemetry.results.reduce((sum, t) => 
              sum + (t.tep2 - t.tep8), 0) / telemetry.results.length;
            
            periodsWithTelemetry.push({
              ...period,
              avg_temp_diff: avgTempDiff,
              telemetry: telemetry.results.map(t => ({
                // Laske aika minuutteina jakson alusta
                minutes: (t.timestamp - startTime) / 60,
                temp: t.tep2,
                outdoor: t.tep8
              }))
            });
          }
        }
        
        // Laske lineaarinen regressio: rate = a × temp_diff + b
        const validData = periodsWithTelemetry.filter(p => 
          p.avg_temp_diff !== null && 
          p.cooldown_rate_c_per_h !== null &&
          p.avg_temp_diff > 0
        );
        
        let regression = null;
        let correlation = 0;
        if (validData.length >= 3) {
          const n = validData.length;
          const sumX = validData.reduce((sum, p) => sum + p.avg_temp_diff, 0);
          const sumY = validData.reduce((sum, p) => sum + p.cooldown_rate_c_per_h, 0);
          const sumXY = validData.reduce((sum, p) => sum + p.avg_temp_diff * p.cooldown_rate_c_per_h, 0);
          const sumX2 = validData.reduce((sum, p) => sum + p.avg_temp_diff * p.avg_temp_diff, 0);
          const sumY2 = validData.reduce((sum, p) => sum + p.cooldown_rate_c_per_h * p.cooldown_rate_c_per_h, 0);
          
          const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
          const intercept = (sumY - slope * sumX) / n;
          
          // Pearson correlation coefficient
          const numerator = n * sumXY - sumX * sumY;
          const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
          correlation = denominator !== 0 ? numerator / denominator : 0;
          
          regression = {
            slope: slope,
            intercept: intercept,
            r: correlation,
            r2: correlation * correlation
          };
        }
        
        // Laske kumulatiivinen mallin kehitys (tarvitaan vähintään 3 jaksoa)
        let modelEvolution = [];
        if (validData.length >= 3) {
          // Järjestä aikajärjestykseen (vanhimmasta uusimpaan)
          const sortedData = [...validData].sort((a, b) => 
            new Date(a.period_start).getTime() - new Date(b.period_start).getTime()
          );
          
          // Laske kumulatiivinen regressio alkaen 3. jaksosta
          for (let i = 3; i <= sortedData.length; i++) {
            const subset = sortedData.slice(0, i);
            const n = subset.length;
            const sumX = subset.reduce((sum, p) => sum + p.avg_temp_diff, 0);
            const sumY = subset.reduce((sum, p) => sum + p.cooldown_rate_c_per_h, 0);
            const sumXY = subset.reduce((sum, p) => sum + p.avg_temp_diff * p.cooldown_rate_c_per_h, 0);
            const sumX2 = subset.reduce((sum, p) => sum + p.avg_temp_diff * p.avg_temp_diff, 0);
            const sumY2 = subset.reduce((sum, p) => sum + p.cooldown_rate_c_per_h * p.cooldown_rate_c_per_h, 0);
            
            const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
            const numerator = n * sumXY - sumX * sumY;
            const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
            const r = denominator !== 0 ? numerator / denominator : 0;
            const r2 = r * r;
            
            modelEvolution.push({
              date: subset[i - 1].period_start,
              k: slope,
              r2: r2,
              dataPoints: i
            });
          }
        }
        
        const avgDuration = periodsWithTelemetry.length > 0 
          ? (periodsWithTelemetry.reduce((sum, d) => sum + d.cooldown_duration_h, 0) / periodsWithTelemetry.length).toFixed(2)
          : 0;
        const avgTempDrop = periodsWithTelemetry.length > 0
          ? (periodsWithTelemetry.reduce((sum, d) => sum + (d.storage_temp_drop || 0), 0) / periodsWithTelemetry.length).toFixed(2)
          : 0;
        const avgRate = periodsWithTelemetry.length > 0
          ? (periodsWithTelemetry.reduce((sum, d) => sum + (d.cooldown_rate_c_per_h || 0), 0) / periodsWithTelemetry.length).toFixed(2)
          : 0;

        const rows = periodsWithTelemetry.map(d => `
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
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0"></script>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
            background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
            color: #ffffff;
            min-height: 100vh;
            padding: 10px;
        }
        .container { max-width: 1200px; margin: 0 auto; }
        h1 { 
            font-size: 2em;
            font-weight: 700;
            background: linear-gradient(135deg, #00d9ff 0%, #667eea 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
            margin-bottom: 20px;
        }
        h2 {
            color: #00d9ff;
            margin-top: 30px;
            margin-bottom: 15px;
            font-size: 1.3em;
        }
        .back-link {
            display: inline-block;
            margin-bottom: 20px;
            padding: 10px 20px;
            background: rgba(0, 217, 255, 0.1);
            border: 1px solid rgba(0, 217, 255, 0.3);
            color: #00d9ff;
            text-decoration: none;
            border-radius: 8px;
            transition: all 0.3s ease;
        }
        .back-link:hover { 
            background: rgba(0, 217, 255, 0.2);
            border-color: #00d9ff;
        }
        .stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
            gap: 12px;
            margin: 20px 0;
        }
        .stat-card {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(0, 217, 255, 0.3);
            border-radius: 10px;
            padding: 15px;
            text-align: center;
        }
        .stat-card h3 { 
            color: #a0aec0;
            font-size: 0.85em;
            margin-bottom: 8px;
            font-weight: 500;
        }
        .stat-card .value { 
            color: #00d9ff;
            font-size: 1.8em;
            font-weight: 700;
        }
        .chart-container {
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(0, 217, 255, 0.2);
            padding: 20px;
            border-radius: 10px;
            margin: 20px 0;
            min-height: 500px;
        }
        .chart-container canvas { 
            height: 500px !important;
            max-height: 500px; 
        }
        .toggle-btn {
            display: inline-block;
            margin: 20px 0;
            padding: 12px 24px;
            background: rgba(0, 217, 255, 0.1);
            border: 2px solid rgba(0, 217, 255, 0.3);
            border-radius: 8px;
            color: #00d9ff;
            font-size: 1em;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.3s ease;
        }
        .toggle-btn:hover {
            background: rgba(0, 217, 255, 0.2);
            border-color: #00d9ff;
        }
        .data-table {
            display: none;
            margin-top: 20px;
        }
        .data-table.visible {
            display: block;
        }
        table {
            width: 100%;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(0, 217, 255, 0.2);
            border-radius: 10px;
            overflow: hidden;
            border-collapse: collapse;
        }
        th, td { 
            padding: 12px; 
            text-align: left; 
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        }
        th { 
            background: rgba(0, 217, 255, 0.15);
            color: #00d9ff;
            font-weight: 600;
        }
        tr:hover { background: rgba(255, 255, 255, 0.05); }
        .no-data { 
            text-align: center; 
            padding: 40px; 
            color: #a0aec0; 
        }
        .info-icon {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 20px;
            height: 20px;
            margin-left: 8px;
            background: rgba(0, 217, 255, 0.2);
            border: 2px solid #00d9ff;
            border-radius: 50%;
            color: #00d9ff;
            font-size: 14px;
            font-weight: bold;
            cursor: pointer;
            transition: all 0.3s ease;
            position: relative;
        }
        .info-icon:hover {
            background: rgba(0, 217, 255, 0.3);
            transform: scale(1.1);
        }
        .info-popup {
            display: none;
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            max-width: 600px;
            width: 90%;
            max-height: 80vh;
            overflow-y: auto;
            background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
            border: 2px solid #00d9ff;
            border-radius: 12px;
            padding: 25px;
            z-index: 1000;
            box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
        }
        .info-popup.visible {
            display: block;
        }
        .info-overlay {
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.7);
            z-index: 999;
        }
        .info-overlay.visible {
            display: block;
        }
        .info-popup h3 {
            color: #00d9ff;
            margin-top: 0;
            margin-bottom: 15px;
        }
        .info-popup p {
            color: #a0aec0;
            line-height: 1.6;
            margin: 10px 0;
        }
        .info-popup ul {
            color: #a0aec0;
            margin: 10px 0 10px 20px;
        }
        .info-popup .close-btn {
            float: right;
            background: none;
            border: none;
            color: #00d9ff;
            font-size: 24px;
            cursor: pointer;
            padding: 0;
            margin: -5px 0 0 0;
        }
        .info-popup .close-btn:hover {
            color: #ffffff;
        }
        .period-selector {
            text-align: center;
            margin: 20px 0;
            padding: 15px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(0, 217, 255, 0.3);
            border-radius: 10px;
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            justify-content: center;
            align-items: center;
        }
        .period-selector label {
            width: 100%;
            margin-bottom: 8px;
            font-weight: 600;
            color: #00d9ff;
            font-size: 0.95em;
        }
        .period-btn {
            padding: 10px 18px;
            border: 2px solid rgba(0, 217, 255, 0.3);
            border-radius: 8px;
            font-size: 0.9em;
            cursor: pointer;
            background: rgba(0, 217, 255, 0.1);
            color: #00d9ff;
            transition: all 0.3s ease;
            font-weight: 500;
        }
        .period-btn:hover {
            background: rgba(0, 217, 255, 0.2);
            border-color: #00d9ff;
            transform: translateY(-1px);
        }
        .period-btn.active {
            background: rgba(0, 217, 255, 0.25);
            border-color: #00d9ff;
            color: #ffffff;
            font-weight: 600;
        }
        .nav-menu {
            display: flex;
            flex-wrap: wrap;
            gap: 10px;
            justify-content: center;
            margin: 20px 0;
        }
        .nav-btn {
            padding: 10px 20px;
            border: 2px solid rgba(102, 126, 234, 0.3);
            border-radius: 8px;
            background: rgba(102, 126, 234, 0.1);
            color: #a0aec0;
            text-decoration: none;
            transition: all 0.3s ease;
            font-weight: 500;
        }
        .nav-btn:hover {
            background: rgba(102, 126, 234, 0.2);
            border-color: #667eea;
            color: #ffffff;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>❄️ Cooldown-raportti</h1>
        <div class="subtitle">Lauhtumisen analyysi (${periodLabels[period]})</div>
        
        <div class="nav-menu">
            <a href="/raportti" class="nav-btn">⚡ Optimointi</a>
            <a href="/cooldown-raportti" class="nav-btn">❄️ Cooldown</a>
            <a href="/warmup-raportti" class="nav-btn">🔥 Warmup</a>
            <a href="/sulatus-raportti" class="nav-btn">🧊 Sulatus</a>
        </div>
        
        <div class="period-selector">
            <button class="period-btn ${period === '24h' ? 'active' : ''}" onclick="changePeriod('24h')">24h</button>
            <button class="period-btn ${period === '3d' ? 'active' : ''}" onclick="changePeriod('3d')">3 päivää</button>
            <button class="period-btn ${period === 'week' ? 'active' : ''}" onclick="changePeriod('week')">Viikko</button>
            <button class="period-btn ${period === 'month' ? 'active' : ''}" onclick="changePeriod('month')">Kuukausi</button>
            <button class="period-btn ${period === 'year' ? 'active' : ''}" onclick="changePeriod('year')">Vuosi</button>
            <button class="period-btn ${period === 'max' ? 'active' : ''}" onclick="changePeriod('max')">Max</button>
        </div>
        
        <div class="stats">
            <div class="stat-card">
                <h3>Jaksoja yhteensä</h3>
                <div class="value">${periodsWithTelemetry.length}</div>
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
        
        ${periodsWithTelemetry.length > 0 ? `
        <h2>Cooldown-jaksot (varaajan lämpötila)</h2>
        <div class="chart-container">
            <canvas id="cooldownChart"></canvas>
        </div>

        <h2>Laskunopeus vs. Lämpötilaero (ΔT)</h2>
        <div class="chart-container">
            <canvas id="rateChart"></canvas>
        </div>

        ${modelEvolution.length > 0 ? `
        <h2>
            Mallin kehitys ajan myötä
            <span class="info-icon" onclick="toggleInfo()">i</span>
        </h2>
        <div class="chart-container">
            <canvas id="evolutionChart"></canvas>
        </div>
        ` : periodsWithTelemetry.length >= 3 && periodsWithTelemetry.length < validData.length ? `
        <div style="background: rgba(251, 146, 60, 0.1); border: 1px solid rgba(251, 146, 60, 0.3); border-left: 4px solid #fb923c; padding: 15px; margin: 20px 0; border-radius: 8px; color: #a0aec0;">
            ℹ️ Mallin kehitysgraafi vaatii vähintään 3 validia jaksoa. Tällä hetkellä: ${validData.length} validia jaksoa.
        </div>
        ` : ''}

        <div style="display: flex; gap: 12px; flex-wrap: wrap; margin: 20px 0;">
            ${regression ? `<button class="toggle-btn" onclick="toggleModel()">📐 Näytä/piilota ennustemalli</button>` : ''}
            <button class="toggle-btn" onclick="toggleTable()">📊 Näytä/piilota raakadata</button>
        </div>
        
        ${regression ? `
        <div class="data-table" id="modelData">
        <div class="success-box" style="background: rgba(0, 217, 255, 0.1); border-color: rgba(0, 217, 255, 0.3); border-left: 4px solid #00d9ff; padding: 15px; margin: 20px 0; border-radius: 8px; color: #a0aec0;">
            <h3 style="color: #00d9ff; margin-top: 0;">📊 Ennustemalli (Newton's Law of Cooling)</h3>
            <p style="margin: 8px 0;"><strong>Laskunopeus (°C/h) = ${regression.slope.toFixed(4)} × ΔT + ${regression.intercept.toFixed(4)}</strong></p>
            <p style="margin: 8px 0; font-size: 0.9em;">Missä ΔT = Varaajan lämpötila - Ulkolämpötila</p>
            <p style="margin: 8px 0; font-size: 0.9em;">Selitysaste R² = ${(regression.r2 * 100).toFixed(1)}% (${regression.r2 > 0.7 ? 'Hyvä malli' : regression.r2 > 0.4 ? 'Kohtalainen' : 'Heikko'})</p>
            <p style="margin: 12px 0 0 0; font-style: italic; font-size: 0.85em; color: #667eea;">
                Esim: Jos varaaja 50°C ja ulkona -5°C → ΔT = 55°C → Laskunopeus ≈ ${(regression.slope * 55 + regression.intercept).toFixed(2)} °C/h
            </p>
        </div>
        
        <div class="success-box" style="background: rgba(102, 126, 234, 0.1); border-color: rgba(102, 126, 234, 0.3); border-left: 4px solid #667eea; padding: 15px; margin: 20px 0; border-radius: 8px; color: #a0aec0;">
            <h3 style="color: #667eea; margin-top: 0;">💡 Miten käyttää ennustamiseen</h3>
            <p style="margin: 8px 0; font-size: 0.95em;"><strong>Vaihe 1:</strong> Tarkista nykyiset arvot</p>
            <ul style="margin: 4px 0 12px 20px; font-size: 0.9em;">
                <li>Varaajan lämpötila (esim. 50°C)</li>
                <li>Ulkolämpötila (esim. -5°C)</li>
            </ul>
            
            <p style="margin: 8px 0; font-size: 0.95em;"><strong>Vaihe 2:</strong> Laske lämpötilaero</p>
            <p style="margin: 4px 0 12px 20px; font-size: 0.9em; font-family: monospace;">
                ΔT = Varaaja - Ulko = 50 - (-5) = 55°C
            </p>
            
            <p style="margin: 8px 0; font-size: 0.95em;"><strong>Vaihe 3:</strong> Käytä mallia ennustamiseen</p>
            <p style="margin: 4px 0 12px 20px; font-size: 0.9em; font-family: monospace;">
                Laskunopeus = ${regression.slope.toFixed(4)} × 55 + ${regression.intercept.toFixed(4)} ≈ ${(regression.slope * 55 + regression.intercept).toFixed(2)} °C/h
            </p>
            
            <p style="margin: 8px 0; font-size: 0.95em;"><strong>Vaihe 4:</strong> Arvioi jäähtymisaika</p>
            <p style="margin: 4px 0 12px 20px; font-size: 0.9em;">
                Jos haluat tietää kuinka kauan kestää jäähdyttää 50°C → 45°C (5°C pudotus):
            </p>
            <p style="margin: 4px 0 12px 20px; font-size: 0.9em; font-family: monospace;">
                Aika ≈ 5°C ÷ ${(regression.slope * 55 + regression.intercept).toFixed(2)} °C/h ≈ ${(5 / (regression.slope * 55 + regression.intercept)).toFixed(1)} tuntia
            </p>
            
            <p style="margin: 12px 0 0 0; font-size: 0.85em; color: #fb923c; font-style: italic;">
                ⚠️ Huom: R² > 0.7 tarkoittaa että malli on luotettava. Jos R² < 0.4, arviot voivat olla epätarkkoja.
            </p>
        </div>
        </div>
        ` : ''}
        
        <div class="data-table" id="dataTable">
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
        </div>
        ` : '<div class="no-data">Ei cooldown-jaksoja näytettäväksi</div>'}
        
        <div class="info-overlay" id="infoOverlay" onclick="toggleInfo()"></div>
        <div class="info-popup" id="infoPopup">
            <button class="close-btn" onclick="toggleInfo()">×</button>
            <h3>📊 Mallin kehityksen tulkinta</h3>
            
            <p><strong>Kaavio näyttää kaksi mittaria ajan kuluessa:</strong></p>
            
            <p><strong style="color: #00d9ff;">1. Lämpöhäviökerroin (k)</strong> [sininen viiva, vasen akseli]</p>
            <ul>
                <li><strong>Mitä mittaa:</strong> Kuinka nopeasti varaaja menettää lämpöä suhteessa lämpötilaeroon</li>
                <li><strong>Jos k kasvaa:</strong> Lämpöhäviöt lisääntyvät (eristys huononee, käyttäytyminen muuttuu)</li>
                <li><strong>Jos k laskee:</strong> Lämpöhäviöt vähenevät (eristys paranee, parempi optimointi)</li>
                <li><strong>Jos k on vakio:</strong> Järjestelmä käyttäytyy johdonmukaisesti</li>
            </ul>
            
            <p><strong style="color: #fb923c;">2. Mallin tarkkuus (R²)</strong> [oranssi viiva, oikea akseli 0-1]</p>
            <ul>
                <li><strong>Mitä mittaa:</strong> Kuinka hyvin malli selittää havaitut jäähtymisnopeuden vaihtelut</li>
                <li><strong>R² → 1 (100%):</strong> Malli tarkentuu, lämpöhäviöt ovat ennakoitavia</li>
                <li><strong>R² vaihtelee paljon:</strong> Olosuhteet tai käyttäytyminen muuttuu ajan myötä</li>
                <li><strong>R² > 0.7:</strong> Hyvä malli, luotettavat ennusteet</li>
                <li><strong>R² < 0.4:</strong> Heikko malli, ennusteet epävarmoja</li>
            </ul>
            
            <p><strong>Miten käytetään:</strong></p>
            <ul>
                <li>Seuraa trendiä: nousevatko vai laskevatko arvot?</li>
                <li>Tarkista onko muutoksia tiettyinä ajankohtina (esim. säätöjen jälkeen)</li>
                <li>Vertaa eri aikavälien tuloksia (24h vs. vuosi)</li>
                <li>Jos k kasvaa jatkuvasti → selvitä syy (eristys, säädöt)</li>
            </ul>
            
            <p style="font-style: italic; color: #667eea; margin-top: 15px;">
                💡 Vihje: Tooltip näyttää tarkan k ja R² arvon sekä kuinka monta jaksoa mallissa oli mukana sillä hetkellä.
            </p>
        </div>
        
        ${periodsWithTelemetry.length > 0 ? `
        <script>
            function changePeriod(period) {
                window.location.href = '?period=' + period;
            }
            
            function toggleInfo() {
                document.getElementById('infoPopup').classList.toggle('visible');
                document.getElementById('infoOverlay').classList.toggle('visible');
            }
            
            function toggleModel() {
                document.getElementById('modelData').classList.toggle('visible');
            }
            
            function toggleTable() {
                document.getElementById('dataTable').classList.toggle('visible');
            }
            
            // Luodaan dataset jokaiselle jaksolle
            const datasets = ${JSON.stringify(periodsWithTelemetry.map((period, idx) => {
              const hue = (idx * 360 / periodsWithTelemetry.length);
              return {
                label: new Date(period.period_start).toLocaleDateString('fi-FI', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}),
                data: period.telemetry.map(t => ({x: t.minutes, y: t.temp})),
                borderColor: `hsl(${hue}, 70%, 60%)`,
                backgroundColor: `hsla(${hue}, 70%, 60%, 0.1)`,
                borderWidth: 2,
                tension: 0.3,
                pointRadius: 1,
                pointHoverRadius: 4
              };
            }))};
            
            new Chart(document.getElementById('cooldownChart'), {
                type: 'line',
                data: { datasets },
                options: {
                    responsive: true,
                    interaction: { 
                        mode: 'nearest',
                        intersect: false 
                    },
                    plugins: {
                        legend: {
                            display: true,
                            position: 'top',
                            labels: { 
                                color: '#ffffff',
                                boxWidth: 12,
                                padding: 8,
                                font: { size: 10 }
                            }
                        },
                        tooltip: {
                            callbacks: {
                                title: function(context) {
                                    return context[0].dataset.label;
                                },
                                label: function(context) {
                                    return [
                                        'Aika: ' + context.parsed.x.toFixed(0) + ' min',
                                        'Lämpötila: ' + context.parsed.y.toFixed(1) + ' °C'
                                    ];
                                }
                            }
                        }
                    },
                    scales: {
                        x: { 
                            type: 'linear',
                            title: { 
                                display: true, 
                                text: 'Aika (minuuttia jakson alusta)',
                                color: '#00d9ff'
                            },
                            ticks: { color: '#a0aec0' },
                            grid: { color: 'rgba(255, 255, 255, 0.1)' }
                        },
                        y: { 
                            title: { 
                                display: true, 
                                text: 'Varaajan lämpötila (°C)',
                                color: '#00d9ff'
                            },
                            ticks: { color: '#a0aec0' },
                            grid: { color: 'rgba(255, 255, 255, 0.1)' }
                        }
                    }
                }
            });
            
            // Scatter plot: Laskunopeus vs. Lämpötilaero
            const rateData = ${JSON.stringify(validData.map(p => ({
              x: p.avg_temp_diff,
              y: p.cooldown_rate_c_per_h,
              label: new Date(p.period_start).toLocaleDateString('fi-FI', {month: 'numeric', day: 'numeric'}),
              outdoor: p.outdoor_temp,
              storage: p.storage_temp_start
            })))};
            
            ${regression ? `
            // Luodaan trendilinja
            const minX = Math.min(...rateData.map(d => d.x));
            const maxX = Math.max(...rateData.map(d => d.x));
            const trendLine = [
                { x: minX, y: ${regression.slope} * minX + ${regression.intercept} },
                { x: maxX, y: ${regression.slope} * maxX + ${regression.intercept} }
            ];
            ` : ''}
            
            new Chart(document.getElementById('rateChart'), {
                type: 'scatter',
                data: {
                    datasets: [
                        {
                            label: 'Cooldown-jaksot',
                            data: rateData,
                            backgroundColor: 'rgba(0, 217, 255, 0.6)',
                            borderColor: '#00d9ff',
                            borderWidth: 2,
                            pointRadius: 6,
                            pointHoverRadius: 8
                        }
                        ${regression ? `,
                        {
                            label: 'Trendilinja (R²=' + ${regression.r2.toFixed(3)} + ')',
                            data: trendLine,
                            type: 'line',
                            borderColor: '#fb923c',
                            borderWidth: 3,
                            borderDash: [10, 5],
                            pointRadius: 0,
                            fill: false
                        }
                        ` : ''}
                    ]
                },
                options: {
                    responsive: true,
                    plugins: {
                        legend: {
                            display: true,
                            labels: { color: '#ffffff' }
                        },
                        tooltip: {
                            callbacks: {
                                title: function(context) {
                                    if (context[0].raw.label) {
                                        return context[0].raw.label;
                                    }
                                    return 'Trendilinja';
                                },
                                label: function(context) {
                                    if (context[0].raw.outdoor !== undefined) {
                                        return [
                                            'Varaaja: ' + context.raw.storage.toFixed(1) + ' °C',
                                            'Ulkona: ' + context.raw.outdoor.toFixed(1) + ' °C',
                                            'ΔT: ' + context.parsed.x.toFixed(1) + ' °C',
                                            'Laskunopeus: ' + context.parsed.y.toFixed(2) + ' °C/h'
                                        ];
                                    }
                                    return 'y = ' + context.parsed.y.toFixed(3);
                                }
                            }
                        }
                    },
                    scales: {
                        x: {
                            title: {
                                display: true,
                                text: 'Lämpötilaero ΔT = Varaaja - Ulko (°C)',
                                color: '#00d9ff'
                            },
                            ticks: { color: '#a0aec0' },
                            grid: { color: 'rgba(255, 255, 255, 0.1)' }
                        },
                        y: {
                            title: {
                                display: true,
                                text: 'Laskun nopeus (°C/h)',
                                color: '#00d9ff'
                            },
                            ticks: { color: '#a0aec0' },
                            grid: { color: 'rgba(255, 255, 255, 0.1)' }
                        }
                    }
                }
            });
            
            // Mallin kehitys ajan myötä
            ${modelEvolution.length > 0 ? `
            const evolutionData = ${JSON.stringify(modelEvolution)};
            
            new Chart(document.getElementById('evolutionChart'), {
                type: 'line',
                data: {
                    labels: evolutionData.map(e => new Date(e.date).toLocaleDateString('fi-FI', {day: 'numeric', month: 'numeric'})),
                    datasets: [
                        {
                            label: 'Lämpöhäviökerroin (k)',
                            data: evolutionData.map(e => e.k),
                            borderColor: '#00d9ff',
                            backgroundColor: 'rgba(0, 217, 255, 0.1)',
                            borderWidth: 2,
                            tension: 0.3,
                            yAxisID: 'y'
                        },
                        {
                            label: 'Mallin tarkkuus (R²)',
                            data: evolutionData.map(e => e.r2),
                            borderColor: '#fb923c',
                            backgroundColor: 'rgba(251, 146, 60, 0.1)',
                            borderWidth: 2,
                            tension: 0.3,
                            yAxisID: 'y1'
                        }
                    ]
                },
                options: {
                    responsive: true,
                    interaction: { mode: 'index', intersect: false },
                    plugins: {
                        legend: {
                            labels: { color: '#ffffff' }
                        },
                        tooltip: {
                            callbacks: {
                                title: function(context) {
                                    const idx = context[0].dataIndex;
                                    return evolutionData[idx].date.split('T')[0] + ' (' + evolutionData[idx].dataPoints + ' jaksoa)';
                                },
                                label: function(context) {
                                    if (context.datasetIndex === 0) {
                                        return 'k = ' + context.parsed.y.toFixed(4);
                                    } else {
                                        return 'R² = ' + (context.parsed.y * 100).toFixed(1) + '%';
                                    }
                                }
                            }
                        }
                    },
                    scales: {
                        y: {
                            type: 'linear',
                            display: true,
                            position: 'left',
                            title: { display: true, text: 'Lämpöhäviökerroin (k)', color: '#00d9ff' },
                            ticks: { color: '#a0aec0' },
                            grid: { color: 'rgba(255, 255, 255, 0.1)' }
                        },
                        y1: {
                            type: 'linear',
                            display: true,
                            position: 'right',
                            title: { display: true, text: 'R² (0-1)', color: '#fb923c' },
                            ticks: { color: '#a0aec0' },
                            grid: { drawOnChartArea: false },
                            min: 0,
                            max: 1
                        },
                        x: {
                            ticks: { 
                                color: '#a0aec0',
                                maxRotation: 45,
                                minRotation: 45
                            },
                            grid: { color: 'rgba(255, 255, 255, 0.05)' }
                        }
                    }
                }
            });
            ` : ''}
        </script>
        ` : ''}
    </div>
</body>
</html>`;
        return new Response(html, {
          headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8' }
        });
      } catch (error) {
        return new Response(`Virhe: ${error.message}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    }

    // GET /sulatus-raportti
    if (url.pathname === '/sulatus-raportti' && request.method === 'GET') {
      try {
        // Aikavälin valinta
        const period = url.searchParams.get('period') || 'year';
        const periodMap = {
          '24h': 1,
          '3d': 3,
          'week': 7,
          'month': 30,
          'year': 365,
          'max': 3650
        };
        const daysBack = periodMap[period] || 7;
        const periodLabels = {
          '24h': '24 tuntia',
          '3d': '3 päivää',
          'week': 'Viikko',
          'month': 'Kuukausi',
          'year': 'Vuosi',
          'max': 'Kaikki'
        };
        
        const startTime = Math.floor(Date.now() / 1000) - (daysBack * 24 * 60 * 60);
        
        // Ryhmittele peräkkäiset samat tilat jaksoksi, katko jos yli 5 min tauko
        const stateChanges = await env.DB.prepare(`
          WITH state_changes AS (
            SELECT 
              timestamp,
              st1,
              tep8 as outdoor_temp,
              tep2 as storage_temp,
              pwr,
              LAG(st1) OVER (ORDER BY timestamp) as prev_st1,
              LAG(timestamp) OVER (ORDER BY timestamp) as prev_ts
            FROM (
              SELECT timestamp, st1, tep8, tep2, pwr
              FROM telemetry 
              WHERE st1 IS NOT NULL
                AND timestamp > ?
              ORDER BY timestamp DESC
              LIMIT 10000
            )
            ORDER BY timestamp ASC
          ),
          islands AS (
            SELECT 
              timestamp,
              st1,
              outdoor_temp,
              storage_temp,
              pwr,
              CASE 
                WHEN st1 != prev_st1 OR (timestamp - prev_ts) > 300 THEN 1 
                ELSE 0 
              END as is_new_period
            FROM state_changes
          ),
          island_groups AS (
            SELECT 
              timestamp,
              st1,
              outdoor_temp,
              storage_temp,
              pwr,
              SUM(is_new_period) OVER (ORDER BY timestamp) as period_id
            FROM islands
          ),
          periods AS (
            SELECT 
              st1,
              MIN(timestamp) as start_time,
              MAX(timestamp) as end_time,
              (MAX(timestamp) - MIN(timestamp)) / 60.0 as duration_min,
              AVG(outdoor_temp) as outdoor_temp,
              AVG(storage_temp) as storage_temp,
              AVG(pwr) as pwr,
              COUNT(*) as num_readings
            FROM island_groups
            GROUP BY period_id, st1
            HAVING COUNT(*) >= 2
          )
          SELECT * FROM periods
          WHERE duration_min >= 0.5
          ORDER BY start_time ASC
        `).bind(startTime).all();
        
        // Analysoi jaksot
        const heatingPeriods = [];
        const defrostPeriods = [];
        const defrostIntervals = [];
        
        let lastDefrostEnd = null;
        let lastHeatingPwr = null;  // Tallenna edellisen lämmitysjakson PWR
        
        stateChanges.results.forEach(period => {
          const st1 = String(period.st1);
          
          if (st1 === '1') {
            // Lämmitysjakso
            heatingPeriods.push({
              duration: period.duration_min,
              outdoor_temp: period.outdoor_temp,
              pwr: period.pwr || 0,
              start_time: period.start_time,
              end_time: period.end_time
            });
            // Tallenna lämmityksen PWR - tämä aiheutti seuraavan sulatuksen!
            lastHeatingPwr = period.pwr || 0;
          } else if (st1 === '4') {
            // Sulatusjakso
            defrostPeriods.push({
              duration: period.duration_min,
              outdoor_temp: period.outdoor_temp,
              pwr: period.pwr || 0,
              start_time: period.start_time,
              end_time: period.end_time
            });
            
            // Laske aika edellisestä sulatuksesta (tämän alusta edellisen loppuun)
            if (lastDefrostEnd !== null) {
              const intervalMinutes = (period.start_time - lastDefrostEnd) / 60;
              defrostIntervals.push({
                interval: intervalMinutes,
                outdoor_temp: period.outdoor_temp,
                pwr: lastHeatingPwr,  // Käytä LÄMMITYKSEN PWR:ää, ei sulatuksen!
                frequency_per_hour: 60 / intervalMinutes
              });
            }
            lastDefrostEnd = period.end_time;
          }
        });
        
        // Heatmap: Ryhmittele sulatustiheys binneittäin (Ulkolämpö x PWR)
        const tempBins = [-25, -20, -15, -10, -5, 0, 5, 10];
        const pwrBins = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
        
        const heatmapData = {};
        defrostIntervals.forEach(interval => {
          const tempBinIndex = tempBins.findIndex((t, i) => 
            i < tempBins.length - 1 && interval.outdoor_temp >= t && interval.outdoor_temp < tempBins[i + 1]
          );
          const pwrBinIndex = pwrBins.findIndex((p, i) => 
            i < pwrBins.length - 1 && interval.pwr >= p && interval.pwr < pwrBins[i + 1]
          );
          
          if (tempBinIndex >= 0 && pwrBinIndex >= 0) {
            const key = tempBinIndex + ',' + pwrBinIndex;
            if (!heatmapData[key]) heatmapData[key] = [];
            heatmapData[key].push(interval.frequency_per_hour);
          }
        });
        
        const heatmap = {};
        for (const key in heatmapData) {
          const values = heatmapData[key];
          heatmap[key] = {
            avg: values.reduce((a, b) => a + b, 0) / values.length,
            count: values.length
          };
        }
        
        // Tilastot
        const avgHeatingDuration = heatingPeriods.length > 0 
          ? heatingPeriods.reduce((sum, p) => sum + p.duration, 0) / heatingPeriods.length 
          : 0;
        const avgDefrostDuration = defrostPeriods.length > 0 
          ? defrostPeriods.reduce((sum, p) => sum + p.duration, 0) / defrostPeriods.length 
          : 0;
        const totalDefrostTime = defrostPeriods.reduce((sum, p) => sum + p.duration, 0);
        const totalHeatingTime = heatingPeriods.reduce((sum, p) => sum + p.duration, 0);
        const totalTime = totalDefrostTime + totalHeatingTime;
        const defrostPercentage = totalTime > 0 ? (totalDefrostTime / totalTime) * 100 : 0;

        const html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Sulatus-raportti</title>
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; 
            background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%); 
            min-height: 100vh; 
            padding: 20px; 
            color: #f0f0f0; 
        }
        .container { max-width: 1400px; margin: 0 auto; }
        h1 { 
            font-size: 2.5em; 
            margin-bottom: 10px; 
            background: linear-gradient(135deg, #3b82f6 0%, #60a5fa 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }
        .subtitle { font-size: 1.1em; opacity: 0.9; margin-bottom: 20px; color: #a0aec0; }
        
        .period-selector {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
            justify-content: center;
            margin: 20px 0;
        }
        
        .period-btn {
            padding: 10px 20px;
            background: rgba(255, 255, 255, 0.1);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 8px;
            cursor: pointer;
            font-size: 0.9em;
            transition: all 0.3s ease;
        }
        
        .period-btn:hover {
            background: rgba(255, 255, 255, 0.2);
            transform: translateY(-2px);
        }
        
        .period-btn.active {
            background: linear-gradient(135deg, #3b82f6 0%, #60a5fa 100%);
            border-color: #3b82f6;
        }
        
        .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 20px; margin-bottom: 30px; }
        .stat-card { 
            background: rgba(255, 255, 255, 0.05); 
            padding: 20px; 
            border-radius: 12px; 
            backdrop-filter: blur(10px); 
            border: 1px solid rgba(59, 130, 246, 0.3); 
            transition: all 0.3s ease;
        }
        .stat-card:hover {
            background: rgba(255, 255, 255, 0.08);
            border-color: #3b82f6;
            transform: translateY(-2px);
        }
        .stat-card h3 { font-size: 0.9em; color: #a0aec0; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.5px; }
        .stat-card .value { font-size: 2em; font-weight: bold; color: #60a5fa; }
        .stat-card .detail { font-size: 0.85em; color: #a0aec0; margin-top: 5px; }
        
        .chart-container { 
            background: rgba(255, 255, 255, 0.05); 
            padding: 20px; 
            border-radius: 12px; 
            backdrop-filter: blur(10px); 
            border: 1px solid rgba(59, 130, 246, 0.2); 
            margin-bottom: 20px; 
        }
        .chart-container h2 { font-size: 1.3em; margin-bottom: 15px; color: #60a5fa; }
        .chart-wrapper { position: relative; height: 400px; }
        
        .toggle-btn {
            background: rgba(59, 130, 246, 0.2);
            color: #60a5fa;
            border: 2px solid rgba(59, 130, 246, 0.4);
            padding: 12px 24px;
            border-radius: 8px;
            cursor: pointer;
            font-size: 1em;
            font-weight: 600;
            transition: all 0.3s ease;
            margin: 20px 0;
            display: block;
            width: 100%;
        }
        
        .toggle-btn:hover {
            background: rgba(59, 130, 246, 0.3);
            border-color: #3b82f6;
            transform: translateY(-2px);
        }
        
        .data-table { 
            background: rgba(255, 255, 255, 0.05); 
            padding: 20px; 
            border-radius: 12px; 
            backdrop-filter: blur(10px); 
            border: 1px solid rgba(59, 130, 246, 0.2); 
            margin-top: 20px; 
            overflow-x: auto; 
            display: none; 
        }
        .data-table.visible { display: block; }
        table { width: 100%; border-collapse: collapse; }
        th { 
            background: rgba(59, 130, 246, 0.2); 
            padding: 12px; 
            text-align: left; 
            font-weight: 600; 
            border-bottom: 2px solid #3b82f6;
            color: #60a5fa;
        }
        td { padding: 10px 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.1); }
        tr:hover { background: rgba(255, 255, 255, 0.05); }
        
        .state-1 { color: #22c55e; font-weight: bold; }
        .state-4 { color: #3b82f6; font-weight: bold; }
        .nav-menu {
            display: flex;
            flex-wrap: wrap;
            gap: 10px;
            justify-content: center;
            margin: 20px 0;
        }
        .nav-btn {
            padding: 10px 20px;
            border: 2px solid rgba(102, 126, 234, 0.3);
            border-radius: 8px;
            background: rgba(102, 126, 234, 0.1);
            color: #a0aec0;
            text-decoration: none;
            transition: all 0.3s ease;
            font-weight: 500;
        }
        .nav-btn:hover {
            background: rgba(102, 126, 234, 0.2);
            border-color: #667eea;
            color: #ffffff;
        }
        
        .filter-controls {
            background: rgba(255, 255, 255, 0.05);
            padding: 15px 20px;
            border-radius: 12px;
            backdrop-filter: blur(10px);
            border: 1px solid rgba(59, 130, 246, 0.2);
            margin: 20px 0;
            display: flex;
            align-items: center;
            gap: 10px;
        }
        
        .filter-controls label {
            display: flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            font-size: 0.95em;
            color: #f0f0f0;
        }
        
        .filter-controls input[type="checkbox"] {
            width: 18px;
            height: 18px;
            cursor: pointer;
        }
        
        .filter-info {
            margin-left: auto;
            font-size: 0.85em;
            color: #a0aec0;
        }
        
        .heatmap-container {
            background: rgba(255, 255, 255, 0.05);
            padding: 25px;
            border-radius: 15px;
            margin: 30px 0;
            border: 1px solid rgba(59, 130, 246, 0.3);
        }
        
        .heatmap-container h2 {
            font-size: 1.5em;
            margin-bottom: 20px;
            color: #60a5fa;
        }
        
        .heatmap {
            width: 100%;
            border-collapse: separate;
            border-spacing: 2px;
            margin-top: 15px;
        }
        
        .heatmap th {
            background: rgba(59, 130, 246, 0.2);
            padding: 10px;
            text-align: center;
            font-size: 0.85em;
            font-weight: 600;
            color: #60a5fa;
            border: none;
        }
        
        .heatmap td {
            padding: 12px 8px;
            text-align: center;
            font-weight: 600;
            font-size: 0.9em;
            border: none;
            position: relative;
            min-width: 60px;
        }
        
        .heatmap .row-header {
            background: rgba(59, 130, 246, 0.15);
            color: #60a5fa;
            font-weight: 600;
            text-align: right;
            padding-right: 12px;
        }
        
        .heatmap .empty-cell {
            background: rgba(255, 255, 255, 0.02);
            color: #4a5568;
            font-size: 0.75em;
        }
        
        .heatmap .cell-count {
            font-size: 0.7em;
            color: rgba(255, 255, 255, 0.5);
            display: block;
            margin-top: 2px;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>🧊 Sulatus-raportti</h1>
        <div class="subtitle">Lämmitys- ja sulatussyklien analyysi (${periodLabels[period]})</div>
        
        <div class="nav-menu">
            <a href="/raportti" class="nav-btn">⚡ Optimointi</a>
            <a href="/cooldown-raportti" class="nav-btn">❄️ Cooldown</a>
            <a href="/warmup-raportti" class="nav-btn">🔥 Warmup</a>
            <a href="/sulatus-raportti" class="nav-btn">🧊 Sulatus</a>
        </div>
        
        <div class="period-selector">
            <button class="period-btn ${period === '24h' ? 'active' : ''}" onclick="changePeriod('24h')">24h</button>
            <button class="period-btn ${period === '3d' ? 'active' : ''}" onclick="changePeriod('3d')">3 päivää</button>
            <button class="period-btn ${period === 'week' ? 'active' : ''}" onclick="changePeriod('week')">Viikko</button>
            <button class="period-btn ${period === 'month' ? 'active' : ''}" onclick="changePeriod('month')">Kuukausi</button>
            <button class="period-btn ${period === 'year' ? 'active' : ''}" onclick="changePeriod('year')">Vuosi</button>
            <button class="period-btn ${period === 'max' ? 'active' : ''}" onclick="changePeriod('max')">Max</button>
        </div>
        
        <div class="filter-controls">
            <label>
                <input type="checkbox" id="filterOutliers" checked onchange="updateCharts()">
                Jätä 3% ääriarvoista huomiotta
            </label>
            <span class="filter-info" id="filterInfo"></span>
        </div>
        
        <div class="stats-grid">
            <div class="stat-card">
                <h3>Sulatuksia yhteensä</h3>
                <div class="value">${defrostPeriods.length}</div>
                <div class="detail">${heatingPeriods.length} lämmitysjaksoa</div>
            </div>
            <div class="stat-card">
                <h3>Keskimääräinen sulatusväli</h3>
                <div class="value">${defrostIntervals.length > 0 ? (defrostIntervals.reduce((s, p) => s + p.interval, 0) / defrostIntervals.length / 60).toFixed(1) : '0'} h</div>
                <div class="detail">${defrostIntervals.length} intervallimittausta</div>
            </div>
            <div class="stat-card">
                <h3>Keskimääräinen sulatusaika</h3>
                <div class="value">${avgDefrostDuration.toFixed(1)} min</div>
                <div class="detail">Yhteensä ${(totalDefrostTime / 60).toFixed(1)} h</div>
            </div>
            <div class="stat-card">
                <h3>Keskimääräinen lämmitysaika</h3>
                <div class="value">${avgHeatingDuration.toFixed(1)} min</div>
                <div class="detail">Yhteensä ${(totalHeatingTime / 60).toFixed(1)} h</div>
            </div>
            <div class="stat-card">
                <h3>Sulatuksen osuus ajasta</h3>
                <div class="value">${defrostPercentage.toFixed(1)}%</div>
                <div class="detail">Heikentää tehoa</div>
            </div>
        </div>
        
        <!-- Heatmap: Sulatustiheys per ulkolämpö ja PWR -->
        <div class="heatmap-container">
            <h2>🎯 Sulatustiheys: Ulkolämpötila × PWR</h2>
            <p style="color: #a0aec0; font-size: 0.9em; margin-bottom: 15px;">Näyttää kuinka usein sulatuksia tapahtuu (sulatuksia/tunti) eri olosuhteissa. Vihreä = hyvä, punainen = paljon sulatuksia.</p>
            <table class="heatmap">
                <thead>
                    <tr>
                        <th>PWR \ Temp</th>
                        ${tempBins.slice(0, -1).map((t, i) => `<th>${t} - ${tempBins[i+1]}°C</th>`).join('')}
                    </tr>
                </thead>
                <tbody>
                    ${pwrBins.slice(0, -1).reverse().map((p, revIdx) => {
                        const pwrIdx = pwrBins.length - 2 - revIdx;
                        return `<tr>
                            <th class="row-header">${pwrBins[pwrIdx]}-${pwrBins[pwrIdx+1]}%</th>
                            ${tempBins.slice(0, -1).map((t, tempIdx) => {
                                const key = `${tempIdx},${pwrIdx}`;
                                const cell = heatmap[key];
                                if (cell) {
                                    const freq = cell.avg;
                                    const hue = Math.max(0, Math.min(120, 120 - (freq * 60)));
                                    const bgColor = `hsl(${hue}, 70%, 45%)`;
                                    return `<td style="background: ${bgColor}; color: white;">
                                        ${freq.toFixed(2)}
                                        <span class="cell-count">(n=${cell.count})</span>
                                    </td>`;
                                } else {
                                    return `<td class="empty-cell">-</td>`;
                                }
                            }).join('')}
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>
        
        <!-- Lämmitysjaksojen pituus vs. ulkolämpötila -->
        <div class="chart-container">
            <h2>Lämmitysjakson pituus eri ulkolämpötiloissa</h2>
            <div class="chart-wrapper">
                <canvas id="heatingDurationChart"></canvas>
            </div>
        </div>
        
        <!-- Sulatusjaksojen pituus vs. ulkolämpötila -->
        <div class="chart-container">
            <h2>Sulatusjakson pituus eri ulkolämpötiloissa</h2>
            <div class="chart-wrapper">
                <canvas id="defrostDurationChart"></canvas>
            </div>
        </div>
        
        <!-- Lämmitysjaksojen pituus vs. PWR -->
        <div class="chart-container">
            <h2>Lämmitysjakson pituus eri PWR-tasoilla</h2>
            <div class="chart-wrapper">
                <canvas id="heatingPwrChart"></canvas>
            </div>
        </div>
        
        <!-- Sulatusjaksojen pituus vs. PWR -->
        <div class="chart-container">
            <h2>Sulatusjakson pituus eri PWR-tasoilla</h2>
            <div class="chart-wrapper">
                <canvas id="defrostPwrChart"></canvas>
            </div>
        </div>
        
        <!-- Sulatustiheys vs. ulkolämpötila -->
        <div class="chart-container">
            <h2>Sulatusten tiheys (sulatuksia/tunti) ulkolämpötilan mukaan</h2>
            <div class="chart-wrapper">
                <canvas id="defrostFrequencyChart"></canvas>
            </div>
        </div>
        
        <!-- Sulatustiheys vs. PWR -->
        <div class="chart-container">
            <h2>Sulatusten tiheys (sulatuksia/tunti) PWR-tason mukaan</h2>
            <div class="chart-wrapper">
                <canvas id="defrostFrequencyPwrChart"></canvas>
            </div>
        </div>
        
        <button class="toggle-btn" onclick="toggleRawData()">📋 Näytä raakadata (${stateChanges.results.length} jaksoa)</button>
        
        <div class="data-table" id="rawDataTable">
            <h2 style="margin-bottom: 15px;">Jaksot</h2>
            <table>
                <thead>
                    <tr>
                        <th>Alku</th>
                        <th>Loppu</th>
                        <th>Tila</th>
                        <th>Kesto</th>
                        <th>Ulkolämpö</th>
                        <th>Varaaja</th>
                        <th>PWR</th>
                        <th>Mittauksia</th>
                    </tr>
                </thead>
                <tbody>
                    ${stateChanges.results.map(row => {
                      const startDate = new Date(row.start_time * 1000);
                      const endDate = new Date(row.end_time * 1000);
                      const stateLabel = row.st1 == 1 ? 'Lämmitys' : row.st1 == 4 ? 'Sulatus' : row.st1;
                      return `
                        <tr>
                            <td>${startDate.toLocaleDateString('fi-FI')} ${startDate.toLocaleTimeString('fi-FI', {hour: '2-digit', minute: '2-digit'})}</td>
                            <td>${endDate.toLocaleTimeString('fi-FI', {hour: '2-digit', minute: '2-digit'})}</td>
                            <td><span class="state-${row.st1}">${stateLabel}</span></td>
                            <td>${row.duration_min ? row.duration_min.toFixed(1) + ' min' : '-'}</td>
                            <td>${row.outdoor_temp !== null ? row.outdoor_temp.toFixed(1) + '°C' : '-'}</td>
                            <td>${row.storage_temp !== null ? row.storage_temp.toFixed(1) + '°C' : '-'}</td>
                            <td>${row.pwr !== null ? row.pwr.toFixed(0) + '%' : '-'}</td>
                            <td>${row.num_readings || '-'}</td>
                        </tr>
                      `;
                    }).join('')}
                </tbody>
            </table>
        </div>
    </div>
    
    <script>
        const heatingPeriodsAll = ${JSON.stringify(heatingPeriods)};
        const defrostPeriodsAll = ${JSON.stringify(defrostPeriods)};
        const defrostIntervalsAll = ${JSON.stringify(defrostIntervals)};
        
        let heatingChart, defrostChart, heatingPwrChart, defrostPwrChart, defrostFrequencyChart, defrostFrequencyPwrChart;
        
        function changePeriod(period) {
            window.location.href = '?period=' + period;
        }
        
        function toggleRawData() {
            const table = document.getElementById('rawDataTable');
            table.classList.toggle('visible');
        }
        
        function percentile(arr, p) {
            if (arr.length === 0) return 0;
            const sorted = arr.slice().sort((a, b) => a - b);
            const index = (p / 100) * (sorted.length - 1);
            const lower = Math.floor(index);
            const upper = Math.ceil(index);
            const weight = index % 1;
            return sorted[lower] * (1 - weight) + sorted[upper] * weight;
        }
        
        function filterOutliers(data, filterEnabled, valueKey = 'duration') {
            if (!filterEnabled || data.length === 0) return data;
            
            const values = data.map(p => p[valueKey]);
            const p1_5 = percentile(values, 1.5);
            const p98_5 = percentile(values, 98.5);
            
            return data.filter(p => p[valueKey] >= p1_5 && p[valueKey] <= p98_5);
        }
        
        function updateCharts() {
            const filterEnabled = document.getElementById('filterOutliers').checked;
            
            const heatingPeriods = filterOutliers(heatingPeriodsAll, filterEnabled, 'duration');
            const defrostPeriods = filterOutliers(defrostPeriodsAll, filterEnabled, 'duration');
            const defrostIntervals = filterOutliers(defrostIntervalsAll, filterEnabled, 'interval');
            
            const heatingFiltered = heatingPeriodsAll.length - heatingPeriods.length;
            const defrostFiltered = defrostPeriodsAll.length - defrostPeriods.length;
            const intervalsFiltered = defrostIntervalsAll.length - defrostIntervals.length;
            
            if (filterEnabled) {
                document.getElementById('filterInfo').textContent = 
                    \`Suodatettu: \${heatingFiltered} lämmitys, \${defrostFiltered} sulatus, \${intervalsFiltered} väli\`;
            } else {
                document.getElementById('filterInfo').textContent = '';
            }
            
            // Päivitä graafit
            heatingChart.data.datasets[0].data = heatingPeriods.map(p => ({x: p.outdoor_temp, y: p.duration}));
            heatingChart.update();
            
            defrostChart.data.datasets[0].data = defrostPeriods.map(p => ({x: p.outdoor_temp, y: p.duration}));
            defrostChart.update();
            
            heatingPwrChart.data.datasets[0].data = heatingPeriods.map(p => ({x: p.pwr, y: p.duration}));
            heatingPwrChart.update();
            
            defrostPwrChart.data.datasets[0].data = defrostPeriods.map(p => ({x: p.pwr, y: p.duration}));
            defrostPwrChart.update();
            
            defrostFrequencyChart.data.datasets[0].data = defrostIntervals.map(p => ({x: p.outdoor_temp, y: p.frequency_per_hour}));
            defrostFrequencyChart.update();
            
            defrostFrequencyPwrChart.data.datasets[0].data = defrostIntervals.map(p => ({x: p.pwr, y: p.frequency_per_hour}));
            defrostFrequencyPwrChart.update();
        }
        
        // Lämmitysjaksojen pituus vs. ulkolämpötila
        heatingChart = new Chart(document.getElementById('heatingDurationChart'), {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'Lämmitysjakso',
                    data: heatingPeriodsAll.map(p => ({x: p.outdoor_temp, y: p.duration})),
                    backgroundColor: 'rgba(34, 197, 94, 0.6)',
                    borderColor: 'rgba(34, 197, 94, 1)',
                    pointRadius: 5
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#f0f0f0' } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => \`\${ctx.parsed.y.toFixed(1)} min @ \${ctx.parsed.x.toFixed(1)}°C\`
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'Ulkolämpötila (°C)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    },
                    y: {
                        title: { display: true, text: 'Jakson pituus (min)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    }
                }
            }
        });
        
        // Sulatusjaksojen pituus vs. ulkolämpötila
        defrostChart = new Chart(document.getElementById('defrostDurationChart'), {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'Sulatusjakso',
                    data: defrostPeriodsAll.map(p => ({x: p.outdoor_temp, y: p.duration})),
                    backgroundColor: 'rgba(59, 130, 246, 0.6)',
                    borderColor: 'rgba(59, 130, 246, 1)',
                    pointRadius: 5
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#f0f0f0' } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => \`\${ctx.parsed.y.toFixed(1)} min @ \${ctx.parsed.x.toFixed(1)}°C\`
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'Ulkolämpötila (°C)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    },
                    y: {
                        title: { display: true, text: 'Jakson pituus (min)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    }
                }
            }
        });
        
        // Lämmitysjaksojen pituus vs. PWR
        heatingPwrChart = new Chart(document.getElementById('heatingPwrChart'), {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'Lämmitysjakso',
                    data: heatingPeriodsAll.map(p => ({x: p.pwr, y: p.duration})),
                    backgroundColor: 'rgba(249, 115, 22, 0.6)',
                    borderColor: 'rgba(249, 115, 22, 1)',
                    pointRadius: 5
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#f0f0f0' } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => \`\${ctx.parsed.y.toFixed(1)} min @ PWR \${ctx.parsed.x.toFixed(0)}%\`
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'PWR (%)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    },
                    y: {
                        title: { display: true, text: 'Jakson pituus (min)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    }
                }
            }
        });
        
        // Sulatusjaksojen pituus vs. PWR
        defrostPwrChart = new Chart(document.getElementById('defrostPwrChart'), {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'Sulatusjakso',
                    data: defrostPeriodsAll.map(p => ({x: p.pwr, y: p.duration})),
                    backgroundColor: 'rgba(14, 165, 233, 0.6)',
                    borderColor: 'rgba(14, 165, 233, 1)',
                    pointRadius: 5
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#f0f0f0' } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => \`\${ctx.parsed.y.toFixed(1)} min @ PWR \${ctx.parsed.x.toFixed(0)}%\`
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'PWR (%)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    },
                    y: {
                        title: { display: true, text: 'Jakson pituus (min)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    }
                }
            }
        });
        
        // Sulatustiheys vs. ulkolämpötila
        defrostFrequencyChart = new Chart(document.getElementById('defrostFrequencyChart'), {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'Sulatustiheys',
                    data: defrostIntervalsAll.map(p => ({x: p.outdoor_temp, y: p.frequency_per_hour})),
                    backgroundColor: 'rgba(236, 72, 153, 0.6)',
                    borderColor: 'rgba(236, 72, 153, 1)',
                    pointRadius: 5
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#f0f0f0' } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => \`\${ctx.parsed.y.toFixed(2)} sulatusta/h @ \${ctx.parsed.x.toFixed(1)}°C\`
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'Ulkolämpötila (°C)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    },
                    y: {
                        title: { display: true, text: 'Sulatuksia tunnissa', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    }
                }
            }
        });
        
        // Sulatustiheys vs. PWR
        defrostFrequencyPwrChart = new Chart(document.getElementById('defrostFrequencyPwrChart'), {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'Sulatustiheys',
                    data: defrostIntervalsAll.map(p => ({x: p.pwr, y: p.frequency_per_hour})),
                    backgroundColor: 'rgba(168, 85, 247, 0.6)',
                    borderColor: 'rgba(168, 85, 247, 1)',
                    pointRadius: 5
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: '#f0f0f0' } },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => \`\${ctx.parsed.y.toFixed(2)} sulatusta/h @ PWR \${ctx.parsed.x.toFixed(0)}%\`
                        }
                    }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'PWR (%)', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    },
                    y: {
                        title: { display: true, text: 'Sulatuksia tunnissa', color: '#f0f0f0' },
                        ticks: { color: '#f0f0f0' },
                        grid: { color: 'rgba(255, 255, 255, 0.1)' }
                    }
                }
            }
        });
        
        // Alusta suodatus
        updateCharts();
    </script>
</body>
</html>`;

        return new Response(html, {
          headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8' }
        });
      } catch (error) {
        console.error('Sulatus report error:', error);
        return new Response(`Virhe: ${error.message}\n\nStack: ${error.stack}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    }

    // GET /warmup-raportti
    if (url.pathname === '/warmup-raportti' && request.method === 'GET') {
      try {
        // Aikavälin valinta
        const period = url.searchParams.get('period') || 'year';
        const periodMap = {
          '24h': 1,
          '3d': 3,
          'week': 7,
          'month': 30,
          'year': 365,
          'max': 3650
        };
        const days = periodMap[period] || 3;
        const periodLabels = {
          '24h': '24 tuntia',
          '3d': '3 päivää',
          'week': 'Viikko',
          'month': 'Kuukausi',
          'year': 'Vuosi',
          'max': 'Kaikki'
        };

        const limit = parseInt(url.searchParams.get('limit') || '1000');
        const data = await getWarmupData(limit, days);
        
        // Data on jo suodatettu oikealle aikavälille getWarmupData:ssa
        
        // Kvartiilitilastot lämpötilan nousulle
        const tempRises = data.map(d => d.temp_rise || 0).filter(v => v > 0).sort((a, b) => a - b);
        const tempRiseStats = tempRises.length > 0 ? {
          min: tempRises[0].toFixed(1),
          q1: tempRises[Math.floor(tempRises.length * 0.25)].toFixed(1),
          median: tempRises[Math.floor(tempRises.length * 0.5)].toFixed(1),
          q3: tempRises[Math.floor(tempRises.length * 0.75)].toFixed(1),
          max: tempRises[tempRises.length - 1].toFixed(1),
          avg: (tempRises.reduce((a, b) => a + b, 0) / tempRises.length).toFixed(1)
        } : { min: 0, q1: 0, median: 0, q3: 0, max: 0, avg: 0 };
        
        // Kvartiilitilastot lämmitysnopeudelle
        const rates = data.map(d => d.warmup_rate_c_per_h || 0).filter(v => v > 0).sort((a, b) => a - b);
        const rateStats = rates.length > 0 ? {
          min: rates[0].toFixed(1),
          q1: rates[Math.floor(rates.length * 0.25)].toFixed(1),
          median: rates[Math.floor(rates.length * 0.5)].toFixed(1),
          q3: rates[Math.floor(rates.length * 0.75)].toFixed(1),
          max: rates[rates.length - 1].toFixed(1),
          avg: (rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(1)
        } : { min: 0, q1: 0, median: 0, q3: 0, max: 0, avg: 0 };
        
        const avgDuration = data.length > 0 
          ? (data.reduce((sum, d) => sum + (d.warmup_duration_h || 0), 0) / data.length).toFixed(2)
          : 0;
        const avgPower = data.length > 0
          ? (data.reduce((sum, d) => sum + (d.avg_power || 0), 0) / data.length).toFixed(0)
          : 0;

        // Hae telemetria kullekin jaksolle graafeja varten (max 20 viimeisintä)
        const periodsWithTelemetry = [];
        const maxPeriodsToFetch = Math.min(20, data.length);
        
        for (let i = 0; i < maxPeriodsToFetch; i++) {
          const period = data[i];
          if (!period.heating_start || !period.heating_end) continue;
          
          const startTs = Math.floor(new Date(period.heating_start).getTime() / 1000);
          const endTs = Math.floor(new Date(period.heating_end).getTime() / 1000);
          
          const telemetry = await env.DB.prepare(`
            SELECT timestamp, tep2, tep9, tep8, pwr
            FROM telemetry
            WHERE timestamp >= ? AND timestamp <= ?
            AND tep2 IS NOT NULL
            ORDER BY timestamp ASC
            LIMIT 1000
          `).bind(startTs, endTs).all();
          
          if (telemetry.results && telemetry.results.length > 0) {
            periodsWithTelemetry.push({
              ...period,
              telemetry: telemetry.results.map(t => ({
                // Laske aika minuutteina jakson alusta
                minutes: (t.timestamp - startTs) / 60,
                temp: t.tep2,
                setpoint: t.tep9,
                outdoor: t.tep8,
                power: t.pwr
              }))
            });
          }
        }

        // Laske lineaarinen regressio: warmup_rate vs temp_diff (lämpötilaero)
        // Lämpötilaero = keskimääräinen varaajan lämpötila - ulkolämpö
        // Lisää myös nettoteho laskenta: P_netto = lämmitysnopeus + häviöt
        const k_coefficient = 0.020; // Lämpöhäviökerroin (arvio cooldownista)
        
        const validData = data.filter(d => 
          d.storage_temp_start !== null && 
          d.storage_temp_start !== undefined &&
          d.storage_temp_end !== null &&
          d.storage_temp_end !== undefined &&
          d.outdoor_temp !== null &&
          d.outdoor_temp !== undefined &&
          d.warmup_rate_c_per_h !== null &&
          d.warmup_rate_c_per_h !== undefined &&
          d.warmup_rate_c_per_h > 0.1 &&
          d.warmup_duration_h !== null &&
          d.warmup_duration_h !== undefined &&
          d.warmup_duration_h >= 0.5
        ).map(d => {
          const temp_diff = ((d.storage_temp_start + d.storage_temp_end) / 2) - d.outdoor_temp;
          const heat_loss_rate = k_coefficient * temp_diff; // Häviöt °C/h
          const net_heating_power = d.warmup_rate_c_per_h + heat_loss_rate; // Nettoteho
          
          return {
            ...d,
            temp_diff: temp_diff,
            heat_loss_rate: parseFloat(heat_loss_rate.toFixed(2)),
            net_heating_power: parseFloat(net_heating_power.toFixed(2))
          };
        });
        
        let regression = null;
        let correlation = 0;
        if (validData.length >= 3) {
          const n = validData.length;
          const sumX = validData.reduce((sum, p) => sum + (p.temp_diff || 0), 0);
          const sumY = validData.reduce((sum, p) => sum + (p.warmup_rate_c_per_h || 0), 0);
          const sumXY = validData.reduce((sum, p) => sum + (p.temp_diff || 0) * (p.warmup_rate_c_per_h || 0), 0);
          const sumX2 = validData.reduce((sum, p) => sum + (p.temp_diff || 0) * (p.temp_diff || 0), 0);
          const sumY2 = validData.reduce((sum, p) => sum + (p.warmup_rate_c_per_h || 0) * (p.warmup_rate_c_per_h || 0), 0);
          
          const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
          const intercept = (sumY - slope * sumX) / n;
          
          const numerator = n * sumXY - sumX * sumY;
          const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
          correlation = denominator !== 0 ? numerator / denominator : 0;
          
          // Varmista että arvot ovat valideja
          if (isFinite(slope) && isFinite(intercept) && isFinite(correlation)) {
            regression = {
              slope: slope,
              intercept: intercept,
              r: correlation,
              r2: correlation * correlation
            };
          }
        }

        const rows = data.map(d => `
          <tr>
            <td>${d.heating_start ? new Date(d.heating_start).toLocaleString('fi-FI') : '-'}</td>
            <td>${d.heating_end ? new Date(d.heating_end).toLocaleString('fi-FI') : '-'}</td>
            <td>${d.warmup_duration_h || '-'} h</td>
            <td>${d.outdoor_temp !== null && d.outdoor_temp !== undefined ? d.outdoor_temp + ' °C' : '-'}</td>
            <td>${d.storage_temp_start !== null && d.storage_temp_start !== undefined ? d.storage_temp_start + ' °C' : '-'}</td>
            <td>${d.storage_temp_end !== null && d.storage_temp_end !== undefined ? d.storage_temp_end + ' °C' : '-'}</td>
            <td>${d.temp_rise !== null && d.temp_rise !== undefined ? d.temp_rise + ' °C' : '-'}</td>
            <td>${d.warmup_rate_c_per_h !== null && d.warmup_rate_c_per_h !== undefined ? d.warmup_rate_c_per_h + ' °C/h' : '-'}</td>
            <td>${d.avg_power !== null && d.avg_power !== undefined ? d.avg_power + ' W' : '-'}</td>
            <td>${d.setpoint_rise !== null && d.setpoint_rise !== undefined ? d.setpoint_rise + ' °C' : '-'}</td>
          </tr>
        `).join('');

        const html = `<!DOCTYPE html>
<html lang="fi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Warmup-raportti</title>
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0"></script>
    <script src="https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0"></script>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
            color: #ffffff;
            padding: 20px;
            min-height: 100vh;
        }
        .container { max-width: 1400px; margin: 0 auto; }
        
        .header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 30px;
            flex-wrap: wrap;
            gap: 20px;
        }
        
        h1 { 
            color: #ffffff; 
            font-size: 2.5em;
            background: linear-gradient(135deg, #f97316 0%, #fb923c 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }
        
        .period-selector {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
        }
        
        .period-btn {
            padding: 10px 20px;
            background: rgba(255, 255, 255, 0.1);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 8px;
            cursor: pointer;
            font-size: 0.9em;
            transition: all 0.3s ease;
        }
        
        .period-btn:hover {
            background: rgba(255, 255, 255, 0.2);
            transform: translateY(-2px);
        }
        
        .period-btn.active {
            background: linear-gradient(135deg, #f97316 0%, #fb923c 100%);
            border-color: #f97316;
        }
        
        .nav-menu {
            display: flex;
            flex-wrap: wrap;
            gap: 10px;
            justify-content: center;
            margin: 20px 0;
        }
        .nav-btn {
            padding: 10px 20px;
            border: 2px solid rgba(102, 126, 234, 0.3);
            border-radius: 8px;
            background: rgba(102, 126, 234, 0.1);
            color: #a0aec0;
            text-decoration: none;
            transition: all 0.3s ease;
            font-weight: 500;
        }
        .nav-btn:hover {
            background: rgba(102, 126, 234, 0.2);
            border-color: #667eea;
            color: #ffffff;
        }
        
        .stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 20px;
            margin-bottom: 30px;
        }
        
        .stat-card {
            background: rgba(255, 255, 255, 0.05);
            backdrop-filter: blur(10px);
            padding: 20px;
            border-radius: 12px;
            border: 1px solid rgba(255, 255, 255, 0.1);
        }
        
        .stat-card h3 { 
            color: #a0aec0; 
            font-size: 0.85em; 
            margin-bottom: 10px;
            text-transform: uppercase;
            letter-spacing: 1px;
        }
        
        .stat-card .value { 
            color: #f97316; 
            font-size: 2.2em; 
            font-weight: bold; 
        }
        
        .chart-container {
            background: rgba(255, 255, 255, 0.05);
            backdrop-filter: blur(10px);
            padding: 30px;
            border-radius: 12px;
            margin-bottom: 30px;
            border: 1px solid rgba(255, 255, 255, 0.1);
            min-height: 500px;
        }
        
        .chart-container h2 {
            color: #ffffff;
            margin-bottom: 20px;
            font-size: 1.5em;
        }
        
        .chart-container canvas {
            height: 500px !important;
            max-height: 500px;
        }
        }
        
        .toggle-btn {
            margin-top: 20px;
            padding: 12px 24px;
            background: rgba(255, 255, 255, 0.1);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 8px;
            cursor: pointer;
            font-size: 1em;
            transition: all 0.3s ease;
        }
        
        .toggle-btn:hover {
            background: rgba(255, 255, 255, 0.2);
        }
        
        .data-table {
            display: none;
            margin-top: 20px;
            overflow-x: auto;
        }
        
        .data-table.visible {
            display: block;
        }
        
        table {
            width: 100%;
            background: rgba(255, 255, 255, 0.05);
            border-radius: 8px;
            overflow: hidden;
            border-collapse: collapse;
        }
        
        th, td { 
            padding: 12px; 
            text-align: left; 
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        }
        
        th { 
            background: rgba(249, 115, 22, 0.2);
            color: #f97316; 
            font-weight: 600;
        }
        
        tr:hover { 
            background: rgba(255, 255, 255, 0.05); 
        }
        
        .no-data { 
            text-align: center; 
            padding: 60px 20px; 
            color: #a0aec0;
            font-size: 1.2em;
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1>🔥 Warmup-raportti</h1>
            <div class="subtitle">Varaajan lämpenemisen analyysi (${periodLabels[period]})</div>
            
            <div class="nav-menu">
                <a href="/raportti" class="nav-btn">⚡ Optimointi</a>
                <a href="/cooldown-raportti" class="nav-btn">❄️ Cooldown</a>
                <a href="/warmup-raportti" class="nav-btn">🔥 Warmup</a>
                <a href="/sulatus-raportti" class="nav-btn">🧊 Sulatus</a>
            </div>
            
            <div class="period-selector">
                <button class="period-btn ${period === '24h' ? 'active' : ''}" onclick="changePeriod('24h')">24h</button>
                <button class="period-btn ${period === '3d' ? 'active' : ''}" onclick="changePeriod('3d')">3 päivää</button>
                <button class="period-btn ${period === 'week' ? 'active' : ''}" onclick="changePeriod('week')">Viikko</button>
                <button class="period-btn ${period === 'month' ? 'active' : ''}" onclick="changePeriod('month')">Kuukausi</button>
                <button class="period-btn ${period === 'year' ? 'active' : ''}" onclick="changePeriod('year')">Vuosi</button>
                <button class="period-btn ${period === 'max' ? 'active' : ''}" onclick="changePeriod('max')">Max</button>
            </div>
        </div>
        
        <div class="stats">
            <div class="stat-card">
                <h3>Aikaväli</h3>
                <div class="value">${periodLabels[period]}</div>
            </div>
            <div class="stat-card">
                <h3>Jaksoja</h3>
                <div class="value">${data.length}</div>
            </div>
            <div class="stat-card">
                <h3>Keskim. kesto</h3>
                <div class="value">${avgDuration} h</div>
            </div>
            <div class="stat-card">
                <h3>Lämpötilan nousu</h3>
                <div class="value">${tempRiseStats.median} °C</div>
                <div style="font-size: 0.7em; color: #a0aec0; margin-top: 4px;">
                    Min ${tempRiseStats.min} | Q1 ${tempRiseStats.q1} | Med ${tempRiseStats.median} | Q3 ${tempRiseStats.q3} | Max ${tempRiseStats.max}
                </div>
            </div>
            <div class="stat-card">
                <h3>Lämmitysnopeus</h3>
                <div class="value">${rateStats.median} °C/h</div>
                <div style="font-size: 0.7em; color: #a0aec0; margin-top: 4px;">
                    Min ${rateStats.min} | Q1 ${rateStats.q1} | Med ${rateStats.median} | Q3 ${rateStats.q3} | Max ${rateStats.max}
                </div>
            </div>
            <div class="stat-card">
                <h3>Keskim. teho</h3>
                <div class="value">${avgPower} W</div>
            </div>
        </div>

        ${periodsWithTelemetry.length > 0 ? `
        <div style="margin: 20px 0; padding: 15px; background: rgba(249, 115, 22, 0.1); border-radius: 8px;">
            <label style="display: block; color: #f97316; margin-bottom: 10px; font-weight: 600;">
                📊 Tarkastele jaksoa: <span id="rangeValue">Jakso 1/${periodsWithTelemetry.length}</span>
            </label>
            <input type="range" id="periodRange" min="1" max="${periodsWithTelemetry.length}" value="1" 
                style="width: 100%; height: 8px; border-radius: 4px; background: rgba(249, 115, 22, 0.3); outline: none;"
                oninput="updateChartRange(this.value)">
        </div>
        
        <h2>Lämmitysjakso (varaajan lämpötila)</h2>
        <div class="chart-container">
            <canvas id="warmupChart"></canvas>
        </div>

        <h2>Lämmitysnopeus vs. Lämpötilaero (Varaaja - Ulko)</h2>
        <div class="chart-container">
            <canvas id="rateChart"></canvas>
        </div>

        <h2>PWR vs. Nettoteho (P<sub>lämmitys</sub> = lämmitysnopeus + häviöt)</h2>
        <div class="chart-container">
            <canvas id="pwrNetPowerChart"></canvas>
        </div>

        <h2>PWR vs. Lämmitysnopeus (mitattu)</h2>
        <div class="chart-container">
            <canvas id="pwrRateChart"></canvas>
        </div>

        <h2>Heatmap: PWR × Ulkolämpö → Lämmitysnopeus</h2>
        <div style="background: rgba(30, 41, 59, 0.4); padding: 20px; border-radius: 8px; margin: 20px 0;">
            <p style="color: #a0aec0; margin-bottom: 15px;">Lookup-taulukko optimointiin: Valitse PWR-taso ulkolämpötilan perusteella halutun lämmitysnopeuden saavuttamiseksi.</p>
            <div id="heatmapContainer" style="overflow-x: auto;"></div>
        </div>

        <h2>Lämmityskäyrät PWR-tasoittain</h2>
        <div class="chart-container">
            <canvas id="pwrCurvesChart"></canvas>
        </div>
        ` : '<div class="no-data">Ei riittävästi dataa graafeja varten</div>'}

        <div style="display: flex; gap: 12px; flex-wrap: wrap; margin: 20px 0;">
            ${regression ? `<button class="toggle-btn" onclick="toggleModel()">📐 Näytä/piilota ennustemalli</button>` : ''}
            <button class="toggle-btn" onclick="toggleTable()">📊 Näytä/piilota raakadata</button>
        </div>
        
        ${regression ? `
        <div class="data-table" id="modelData">
        <div class="success-box" style="background: rgba(249, 115, 22, 0.1); border-color: rgba(249, 115, 22, 0.3); border-left: 4px solid #f97316; padding: 15px; margin: 20px 0; border-radius: 8px; color: #a0aec0;">
            <h3 style="color: #f97316; margin-top: 0;">🔥 Lämmityskaava</h3>
            <p style="margin: 8px 0;"><strong>dT/dt = P<sub>lämmitys</sub> - k(T<sub>varaaja</sub> - T<sub>ulko</sub>)</strong></p>
            <p style="margin: 8px 0; font-size: 0.9em; color: #a0aec0;">Lämmitysnopeus = Lämpöpumpun antama teho - Lämpöhäviöt ympäristöön</p>
            <p style="margin: 8px 0; font-size: 0.9em;">Ennustemalli: <strong>Lämmitysnopeus (°C/h) = ${regression.slope.toFixed(4)} × ΔT + ${regression.intercept.toFixed(4)}</strong></p>
            <p style="margin: 8px 0; font-size: 0.9em;">Selitysaste R² = ${(regression.r2 * 100).toFixed(1)}% (${regression.r2 > 0.7 ? 'Hyvä malli' : regression.r2 > 0.4 ? 'Kohtalainen' : 'Heikko'})</p>
            <p style="margin: 12px 0 0 0; font-style: italic; font-size: 0.85em; color: #667eea;">
                Esim: Jos varaaja 40°C ja ulkona -5°C → ΔT = 45°C → Lämmitysnopeus ≈ ${(regression.slope * 45 + regression.intercept).toFixed(2)} °C/h<br>
                ${regression.slope < 0 ? 'Negatiivinen kerroin: suurempi lämpötilaero → enemmän häviöitä → hitaampi lämmitys' : 'Positiivinen kerroin: lämpöpumpun teho dominoi'}
            </p>
        </div>
        </div>
        ` : ''}
        
        <div class="data-table" id="dataTable">
            ${data.length > 0 ? `
            <table>
                <thead>
                    <tr>
                        <th>Lämmitys alkoi</th>
                        <th>Lämmitys päättyi</th>
                        <th>Kesto</th>
                        <th>Ulkolämpö</th>
                        <th>Varaajan T (alku)</th>
                        <th>Varaajan T (loppu)</th>
                        <th>Lämpötilan nousu</th>
                        <th>Nousun nopeus</th>
                        <th>Keskim. teho</th>
                        <th>Pyyntikäyrän nousu</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
            ` : '<div class="no-data">Ei warmup-jaksoja näytettäväksi</div>'}
        </div>
    </div>

    <script>
    let warmupChart = null;
    
    function changePeriod(period) {
      window.location.href = '?period=' + period;
    }
    
    function updateChartRange(index) {
      const periodIndex = parseInt(index) - 1; // 1-based to 0-based
      const total = ${periodsWithTelemetry.length};
      document.getElementById('rangeValue').textContent = 'Jakso ' + index + '/' + total;
      
      if (warmupChart) {
        const allData = ${JSON.stringify(periodsWithTelemetry)};
        
        // Luo datasetit: kaikki himmeästi, valittu korostettuna
        const datasets = allData.map((period, idx) => {
          const hue = (idx * 137.5) % 360;
          const isSelected = idx === periodIndex;
          
          return {
            label: isSelected ? new Date(period.heating_start).toLocaleDateString('fi-FI', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '',
            data: period.telemetry.map(t => ({ x: t.minutes, y: t.temp })),
            borderColor: isSelected ? \`hsla(\${hue}, 85%, 65%, 0.9)\` : \`hsla(\${hue}, 40%, 50%, 0.2)\`,
            backgroundColor: isSelected ? \`hsla(\${hue}, 85%, 65%, 0.3)\` : \`hsla(\${hue}, 40%, 50%, 0.05)\`,
            borderWidth: isSelected ? 3 : 1,
            fill: isSelected,
            tension: 0.4,
            pointRadius: 0,
            pointHoverRadius: isSelected ? 4 : 0
          };
        });
        
        warmupChart.data.datasets = datasets;
        warmupChart.update();
      }
    }
    
    function toggleModel() {
      const model = document.getElementById('modelData');
      model.classList.toggle('visible');
    }
    
    function toggleTable() {
      const table = document.getElementById('dataTable');
      table.classList.toggle('visible');
    }
    
    // Warmup-graafi
    ${periodsWithTelemetry.length > 0 ? `
    const warmupData = ${JSON.stringify(periodsWithTelemetry)};
    const colors = [
      '#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16',
      '#22c55e', '#10b981', '#14b8a6', '#06b6d4', '#0ea5e9',
      '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#d946ef',
      '#ec4899', '#f43f5e', '#fb7185', '#fdba74', '#fcd34d'
    ];
    
    // Alusta kaikilla jaksoilla, ensimmäinen korostettuna
    const warmupDatasets = warmupData.map((period, idx) => {
      const hue = (idx * 137.5) % 360;
      const isSelected = idx === 0; // Ensimmäinen korostettu
      
      return {
        label: isSelected ? new Date(period.heating_start).toLocaleDateString('fi-FI', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '',
        data: period.telemetry.map(t => ({x: t.minutes, y: t.temp})),
        borderColor: isSelected ? \`hsla(\${hue}, 85%, 65%, 0.9)\` : \`hsla(\${hue}, 40%, 50%, 0.2)\`,
        backgroundColor: isSelected ? \`hsla(\${hue}, 85%, 65%, 0.3)\` : \`hsla(\${hue}, 40%, 50%, 0.05)\`,
        borderWidth: isSelected ? 3 : 1,
        fill: isSelected,
        tension: 0.4,
        pointRadius: 0,
        pointHoverRadius: isSelected ? 6 : 0
      };
    });
    
    warmupChart = new Chart(document.getElementById('warmupChart'), {
      type: 'line',
      data: {
        datasets: warmupDatasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { 
          mode: 'nearest',
          intersect: false 
        },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            labels: { 
              color: '#ffffff',
              boxWidth: 12,
              padding: 8,
              font: { size: 10 }
            }
          },
          tooltip: {
            callbacks: {
              title: function(context) {
                return context[0].dataset.label;
              },
              label: function(context) {
                return [
                  'Aika: ' + context.parsed.x.toFixed(0) + ' min',
                  'Lämpötila: ' + context.parsed.y.toFixed(1) + ' °C'
                ];
              }
            }
          }
        },
        scales: {
          x: {
            type: 'linear',
            title: {
              display: true,
              text: 'Aika (minuuttia jakson alusta)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          y: {
            title: {
              display: true,
              text: 'Varaajan lämpötila (°C)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          }
        }
      }
    });
    
    // Rate scatter plot - Lämpötilaero vs. Lämmitysnopeus
    const allWarmupData = ${JSON.stringify(data)};
    const rateData = allWarmupData.filter(d => 
      d.storage_temp_start !== null && 
      d.storage_temp_start !== undefined &&
      d.storage_temp_end !== null &&
      d.storage_temp_end !== undefined &&
      d.outdoor_temp !== null &&
      d.outdoor_temp !== undefined &&
      d.warmup_rate_c_per_h !== null &&
      d.warmup_rate_c_per_h !== undefined &&
      d.warmup_rate_c_per_h > 0.1 &&
      d.warmup_duration_h !== null &&
      d.warmup_duration_h !== undefined &&
      d.warmup_duration_h >= 0.5
    ).map(d => ({
      ...d,
      temp_diff: ((d.storage_temp_start + d.storage_temp_end) / 2) - d.outdoor_temp
    }));
    const scatterData = rateData.map(d => ({
      x: d.temp_diff,
      y: d.warmup_rate_c_per_h
    }));
    
    ${regression ? `
    const regression = ${JSON.stringify(regression)};
    const minX = Math.min(...rateData.map(d => d.temp_diff));
    const maxX = Math.max(...rateData.map(d => d.temp_diff));
    const trendlineData = [
      {x: minX, y: regression.slope * minX + regression.intercept},
      {x: maxX, y: regression.slope * maxX + regression.intercept}
    ];
    ` : ''}
    
    new Chart(document.getElementById('rateChart'), {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: 'Lämmitysjaksot',
            data: scatterData,
            backgroundColor: 'rgba(249, 115, 22, 0.6)',
            borderColor: '#f97316',
            borderWidth: 1,
            pointRadius: 6,
            pointHoverRadius: 8
          }
          ${regression ? `,{
            label: 'Trendi (R² = ' + (regression.r2 * 100).toFixed(1) + '%)',
            data: trendlineData,
            type: 'line',
            borderColor: '#00d9ff',
            borderWidth: 3,
            borderDash: [10, 5],
            pointRadius: 0,
            fill: false
          }` : ''}
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: '#ffffff' }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                return [
                  'Lämpötilaero: ' + context.parsed.x.toFixed(1) + ' °C',
                  'Lämmitysnopeus: ' + context.parsed.y.toFixed(2) + ' °C/h'
                ];
              }
            }
          }
        },
        scales: {
          x: {
            title: {
              display: true,
              text: 'Lämpötilaero: Varaaja - Ulkolämpö (°C)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          y: {
            title: {
              display: true,
              text: 'Lämmitysnopeus (°C/h)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          }
        }
      }
    });
    ` : ''}
    
    // PWR vs Nettoteho scatter plot
    ${periodsWithTelemetry.length > 0 ? `
    // Käytetään backendissä laskettua nettotehoa (PWR on prosentteja 0-100%)
    const pwrNetData = allWarmupData.filter(d => 
      d.avg_power && d.avg_power > 10 &&
      d.net_heating_power !== null && d.net_heating_power !== undefined
    );
    
    const pwrScatterData = pwrNetData.map(d => ({
      x: d.avg_power,
      y: d.net_heating_power,
      outdoor: d.outdoor_temp
    }));
    
    // Värikoodaus ulkolämpötilan mukaan
    const getColorForTemp = (temp) => {
      // -25°C (sininen) → -5°C (punainen)
      const normalized = (temp - (-25)) / 20; // 0..1
      const hue = 240 - (normalized * 120); // 240 (sininen) → 120 (vihreä) → 0 (punainen)
      return \`hsla(\${hue}, 80%, 60%, 0.7)\`;
    };
    
    const pwrScatterWithColors = pwrScatterData.map(d => ({
      ...d,
      backgroundColor: getColorForTemp(d.outdoor),
      borderColor: getColorForTemp(d.outdoor)
    }));
    
    // Laske lineaarinen regressio PWR → Nettoteho
    let pwrRegression = null;
    let pwrTrendlineData = [];
    if (pwrScatterData.length >= 3) {
      const n = pwrScatterData.length;
      const sumX = pwrScatterData.reduce((sum, p) => sum + p.x, 0);
      const sumY = pwrScatterData.reduce((sum, p) => sum + p.y, 0);
      const sumXY = pwrScatterData.reduce((sum, p) => sum + p.x * p.y, 0);
      const sumX2 = pwrScatterData.reduce((sum, p) => sum + p.x * p.x, 0);
      const sumY2 = pwrScatterData.reduce((sum, p) => sum + p.y * p.y, 0);
      
      const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
      const intercept = (sumY - slope * sumX) / n;
      
      const numerator = n * sumXY - sumX * sumY;
      const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
      const r = denominator !== 0 ? numerator / denominator : 0;
      
      if (isFinite(slope) && isFinite(intercept)) {
        pwrRegression = { slope: slope, intercept: intercept, r2: r * r };
        const minX = Math.min(...pwrScatterData.map(d => d.x));
        const maxX = Math.max(...pwrScatterData.map(d => d.x));
        pwrTrendlineData = [
          {x: minX, y: slope * minX + intercept},
          {x: maxX, y: slope * maxX + intercept}
        ];
      }
    }
    
    const pwrDatasets = [
      {
        label: 'Lämmitysjaksot',
        data: pwrScatterWithColors,
        backgroundColor: pwrScatterWithColors.map(d => d.backgroundColor),
        borderColor: pwrScatterWithColors.map(d => d.borderColor),
        borderWidth: 2,
        pointRadius: 7,
        pointHoverRadius: 9
      }
    ];
    
    if (pwrRegression) {
      pwrDatasets.push({
        label: 'Trendi (R² = ' + (pwrRegression.r2 * 100).toFixed(1) + '%)',
        data: pwrTrendlineData,
        type: 'line',
        borderColor: '#00d9ff',
        borderWidth: 3,
        borderDash: [10, 5],
        pointRadius: 0,
        fill: false
      });
    }
    
    new Chart(document.getElementById('pwrNetPowerChart'), {
      type: 'scatter',
      data: {
        datasets: pwrDatasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: '#ffffff' }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                const point = pwrScatterData[context.dataIndex];
                return [
                  'PWR: ' + context.parsed.x.toFixed(1) + ' %',
                  'Nettoteho: ' + context.parsed.y.toFixed(2) + ' °C/h',
                  'Ulkolämpö: ' + (point ? point.outdoor.toFixed(1) : '?') + ' °C'
                ];
              }
            }
          }
        },
        scales: {
          x: {
            title: {
              display: true,
              text: 'Keskimääräinen PWR (%)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          y: {
            title: {
              display: true,
              text: 'Nettoteho P_lämmitys (°C/h)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          }
        }
      }
    });
    ` : ''}
    
    // PWR vs Lämmitysnopeus scatter plot (raaka mitattu arvo)
    ${periodsWithTelemetry.length > 0 ? `
    // Käytetään raakaa lämmitysnopeutta (ei häviökorjausta)
    const pwrRateData = allWarmupData.filter(d => 
      d.avg_power && d.avg_power > 10 &&
      d.warmup_rate_c_per_h !== null && d.warmup_rate_c_per_h !== undefined &&
      d.warmup_rate_c_per_h > 0.1
    );
    
    const pwrRateScatterData = pwrRateData.map(d => ({
      x: d.avg_power,
      y: d.warmup_rate_c_per_h,
      outdoor: d.outdoor_temp
    }));
    
    // Sama värikoodaus kuin nettoteho-graafissa
    const pwrRateScatterWithColors = pwrRateScatterData.map(d => ({
      ...d,
      backgroundColor: getColorForTemp(d.outdoor),
      borderColor: getColorForTemp(d.outdoor)
    }));
    
    // Laske lineaarinen regressio PWR → Lämmitysnopeus
    let pwrRateRegression = null;
    let pwrRateTrendlineData = [];
    if (pwrRateScatterData.length >= 3) {
      const n = pwrRateScatterData.length;
      const sumX = pwrRateScatterData.reduce((sum, p) => sum + p.x, 0);
      const sumY = pwrRateScatterData.reduce((sum, p) => sum + p.y, 0);
      const sumXY = pwrRateScatterData.reduce((sum, p) => sum + p.x * p.y, 0);
      const sumX2 = pwrRateScatterData.reduce((sum, p) => sum + p.x * p.x, 0);
      const sumY2 = pwrRateScatterData.reduce((sum, p) => sum + p.y * p.y, 0);
      
      const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
      const intercept = (sumY - slope * sumX) / n;
      
      const numerator = n * sumXY - sumX * sumY;
      const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
      const r = denominator !== 0 ? numerator / denominator : 0;
      
      if (isFinite(slope) && isFinite(intercept)) {
        pwrRateRegression = { slope: slope, intercept: intercept, r2: r * r };
        const minX = Math.min(...pwrRateScatterData.map(d => d.x));
        const maxX = Math.max(...pwrRateScatterData.map(d => d.x));
        pwrRateTrendlineData = [
          {x: minX, y: slope * minX + intercept},
          {x: maxX, y: slope * maxX + intercept}
        ];
      }
    }
    
    const pwrRateDatasets = [
      {
        label: 'Lämmitysjaksot',
        data: pwrRateScatterWithColors,
        backgroundColor: pwrRateScatterWithColors.map(d => d.backgroundColor),
        borderColor: pwrRateScatterWithColors.map(d => d.borderColor),
        borderWidth: 2,
        pointRadius: 7,
        pointHoverRadius: 9
      }
    ];
    
    if (pwrRateRegression) {
      pwrRateDatasets.push({
        label: 'Trendi (R² = ' + (pwrRateRegression.r2 * 100).toFixed(1) + '%)',
        data: pwrRateTrendlineData,
        type: 'line',
        borderColor: '#00d9ff',
        borderWidth: 3,
        borderDash: [10, 5],
        pointRadius: 0,
        fill: false
      });
    }
    
    new Chart(document.getElementById('pwrRateChart'), {
      type: 'scatter',
      data: {
        datasets: pwrRateDatasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: '#ffffff' }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                const point = pwrRateScatterData[context.dataIndex];
                return [
                  'PWR: ' + context.parsed.x.toFixed(1) + ' %',
                  'Lämmitysnopeus: ' + context.parsed.y.toFixed(2) + ' °C/h',
                  'Ulkolämpö: ' + (point ? point.outdoor.toFixed(1) : '?') + ' °C'
                ];
              }
            }
          }
        },
        scales: {
          x: {
            title: {
              display: true,
              text: 'Keskimääräinen PWR (%)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          y: {
            title: {
              display: true,
              text: 'Lämmitysnopeus (°C/h)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          }
        }
      }
    });
    ` : ''}
    
    // Heatmap: PWR × Ulkolämpö → Lämmitysnopeus
    ${periodsWithTelemetry.length > 0 ? `
    // Määrittele binit
    const pwrBins = [
      {label: '0-20%', min: 0, max: 20},
      {label: '20-40%', min: 20, max: 40},
      {label: '40-60%', min: 40, max: 60},
      {label: '60-80%', min: 60, max: 80},
      {label: '80-100%', min: 80, max: 100}
    ];
    
    const tempBins = [
      {label: '-25..-20°C', min: -25, max: -20},
      {label: '-20..-15°C', min: -20, max: -15},
      {label: '-15..-10°C', min: -15, max: -10},
      {label: '-10..-5°C', min: -10, max: -5},
      {label: '-5..0°C', min: -5, max: 0}
    ];
    
    // Laske keskiarvot jokaiselle binille
    const heatmapData = {};
    pwrBins.forEach(pBin => {
      tempBins.forEach(tBin => {
        const key = \`\${pBin.label}_\${tBin.label}\`;
        const matching = allWarmupData.filter(d => 
          d.avg_power && d.avg_power >= pBin.min && d.avg_power < pBin.max &&
          d.outdoor_temp && d.outdoor_temp >= tBin.min && d.outdoor_temp < tBin.max &&
          d.warmup_rate_c_per_h && d.warmup_rate_c_per_h > 0.1
        );
        
        if (matching.length > 0) {
          const avgRate = matching.reduce((sum, d) => sum + d.warmup_rate_c_per_h, 0) / matching.length;
          heatmapData[key] = {
            rate: avgRate,
            count: matching.length
          };
        } else {
          heatmapData[key] = null;
        }
      });
    });
    
    // Etsi min/max lämmitysnopeudelle väriskaalausta varten
    const rates = Object.values(heatmapData).filter(d => d !== null).map(d => d.rate);
    const minRate = Math.min(...rates);
    const maxRate = Math.max(...rates);
    
    // Värifunktio: vihreä (nopea) → punainen (hidas)
    function getHeatmapColor(rate) {
      if (!rate) return '#1e293b'; // Tumma jos ei dataa
      const normalized = (rate - minRate) / (maxRate - minRate);
      // Vihreä (120) → Keltainen (60) → Punainen (0)
      const hue = normalized * 120;
      return \`hsl(\${hue}, 70%, 50%)\`;
    }
    
    // Luo HTML-taulukko
    let heatmapHTML = '<table style="border-collapse: collapse; width: 100%; color: white;">';
    heatmapHTML += '<thead><tr><th style="padding: 10px; border: 1px solid #475569;">PWR \\\\ Ulkolämpö</th>';
    tempBins.forEach(tBin => {
      heatmapHTML += \`<th style="padding: 10px; border: 1px solid #475569; text-align: center;">\${tBin.label}</th>\`;
    });
    heatmapHTML += '</tr></thead><tbody>';
    
    pwrBins.forEach(pBin => {
      heatmapHTML += \`<tr><td style="padding: 10px; border: 1px solid #475569; font-weight: bold;">\${pBin.label}</td>\`;
      tempBins.forEach(tBin => {
        const key = \`\${pBin.label}_\${tBin.label}\`;
        const data = heatmapData[key];
        const bgColor = data ? getHeatmapColor(data.rate) : '#1e293b';
        const textColor = data ? '#000' : '#64748b';
        const content = data ? \`\${data.rate.toFixed(1)} °C/h<br><span style="font-size: 0.75em;">(\${data.count} jak.)</span>\` : '-';
        heatmapHTML += \`<td style="padding: 10px; border: 1px solid #475569; background: \${bgColor}; color: \${textColor}; text-align: center;">\${content}</td>\`;
      });
      heatmapHTML += '</tr>';
    });
    
    heatmapHTML += '</tbody></table>';
    heatmapHTML += \`<div style="margin-top: 15px; color: #a0aec0; font-size: 0.9em;">
      <strong>Väriskaala:</strong> Vihreä = Nopea lämmitys (\${maxRate.toFixed(1)} °C/h) | Punainen = Hidas lämmitys (\${minRate.toFixed(1)} °C/h)
    </div>\`;
    
    document.getElementById('heatmapContainer').innerHTML = heatmapHTML;
    ` : ''}
    
    // Lämmityskäyrät PWR-tasoittain (keskiarvot)
    ${periodsWithTelemetry.length > 0 ? `
    const pwrCurveBins = [
      {label: '0-20%', min: 0, max: 20, color: '#3b82f6'},
      {label: '20-40%', min: 20, max: 40, color: '#22c55e'},
      {label: '40-60%', min: 40, max: 60, color: '#eab308'},
      {label: '60-80%', min: 60, max: 80, color: '#f97316'},
      {label: '80-100%', min: 80, max: 100, color: '#ef4444'}
    ];
    
    // Ryhmittele jaksot PWR-bineittäin
    const pwrGroups = {};
    pwrCurveBins.forEach(bin => {
      pwrGroups[bin.label] = allWarmupData.filter(d => 
        d.avg_power && d.avg_power >= bin.min && d.avg_power < bin.max
      );
    });
    
    // Laske keskiarvokäyrät
    const pwrCurveDatasets = [];
    pwrCurveBins.forEach(bin => {
      const periods = pwrGroups[bin.label];
      if (periods.length === 0) return;
      
      // Etsi maksimi kesto (minuuteissa) normalisointia varten
      const maxMinutes = Math.max(...warmupData.map(p => 
        p.telemetry && p.telemetry.length > 0 ? p.telemetry[p.telemetry.length - 1].minutes : 0
      ));
      
      // Luo aikasarja 0...maxMinutes minuutin välein
      const timePoints = [];
      for (let t = 0; t <= maxMinutes; t += 5) {
        timePoints.push(t);
      }
      
      // Laske keskiarvo kullekin aikapisteelle
      const avgCurve = timePoints.map(t => {
        const temps = [];
        periods.forEach(period => {
          if (!period.telemetry) return;
          
          // Etsi lähin mittaus tälle aikapisteelle
          const closest = period.telemetry.reduce((prev, curr) => {
            return Math.abs(curr.minutes - t) < Math.abs(prev.minutes - t) ? curr : prev;
          });
          
          if (closest && Math.abs(closest.minutes - t) <= 5) {
            temps.push(closest.temp);
          }
        });
        
        if (temps.length === 0) return null;
        const avgTemp = temps.reduce((sum, temp) => sum + temp, 0) / temps.length;
        return {x: t, y: avgTemp};
      }).filter(p => p !== null);
      
      // Laske keskimääräinen lämmitysnopeus
      const avgRate = periods.reduce((sum, p) => sum + (p.warmup_rate_c_per_h || 0), 0) / periods.length;
      
      pwrCurveDatasets.push({
        label: \`\${bin.label} (\${periods.length} jak., \${avgRate.toFixed(1)}°C/h)\`,
        data: avgCurve,
        borderColor: bin.color,
        backgroundColor: bin.color + '33',
        borderWidth: 3,
        pointRadius: 0,
        tension: 0.4,
        fill: false
      });
    });
    
    new Chart(document.getElementById('pwrCurvesChart'), {
      type: 'line',
      data: {
        datasets: pwrCurveDatasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: '#ffffff' }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                return [
                  context.dataset.label,
                  'Aika: ' + context.parsed.x.toFixed(0) + ' min',
                  'Lämpötila: ' + context.parsed.y.toFixed(1) + ' °C'
                ];
              }
            }
          }
        },
        scales: {
          x: {
            type: 'linear',
            title: {
              display: true,
              text: 'Aika lämmityksen alusta (min)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          },
          y: {
            title: {
              display: true,
              text: 'Varaajan lämpötila (°C)',
              color: '#f97316'
            },
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.1)' }
          }
        }
      }
    });
    ` : ''}
    </script>
</body>
</html>`;
        return new Response(html, {
          headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8' }
        });
      } catch (error) {
        console.error('Warmup report error:', error);
        return new Response(`Virhe: ${error.message}\n\nStack: ${error.stack}`, {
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

    // GET /api/warmup - Warmup data
    if (url.pathname === '/api/warmup' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '100');
        const data = await getWarmupData(limit);
        
        return new Response(JSON.stringify(data), {
          headers: { 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // --- Juuripolku redirect ---
    if (url.pathname === '/') {
      return Response.redirect(url.origin + '/raportti', 302);
    }

    // --- Fallback ---
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  }
};
