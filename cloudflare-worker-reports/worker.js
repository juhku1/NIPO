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

    // GET /raportti - Optimointiraportti (teho vs. hinta analyysi)
    if (url.pathname === '/raportti' && request.method === 'GET') {
      try {
        // Aikavälin valinta
        const period = url.searchParams.get('period') || '3d';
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
        
        const telemetryRes = await env.DB.prepare(`
          SELECT timestamp, pwr, tep8 
          FROM telemetry 
          WHERE timestamp >= ? AND pwr IS NOT NULL
          ORDER BY timestamp ASC
        `).bind(startTime).all();
        
        const pricesRes = await env.DB.prepare(`
          SELECT timestamp, price 
          FROM prices 
          WHERE timestamp >= datetime(?, 'unixepoch')
          ORDER BY timestamp ASC
        `).bind(startTime).all();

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
  </style>
</head>
<body>
  <div class="container">
    <h1>⚡ Optimointiraportti</h1>
    
    <div class="period-selector">
      <label>Aikaväli:</label>
      <button class="period-btn ${period === '24h' ? 'active' : ''}" onclick="changePeriod('24h')">24h</button>
      <button class="period-btn ${period === '3d' ? 'active' : ''}" onclick="changePeriod('3d')">3 pv</button>
      <button class="period-btn ${period === 'week' ? 'active' : ''}" onclick="changePeriod('week')">Viikko</button>
      <button class="period-btn ${period === 'month' ? 'active' : ''}" onclick="changePeriod('month')">Kk</button>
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
            label: 'Teho (W)',
            data: ${JSON.stringify(merged.map(m => m.power))},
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
            ticks: { color: '#a0aec0' },
            grid: { color: 'rgba(255, 255, 255, 0.05)' }
          }
        }
      }
    });
  </script>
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

    // GET /cooldown-raportti
    if (url.pathname === '/cooldown-raportti' && request.method === 'GET') {
      try {
        // Aikavälin valinta
        const period = url.searchParams.get('period') || '3d';
        const periodMap = {
          '24h': 1,
          '3d': 3,
          'week': 7,
          'month': 30,
          'year': 365,
          'max': 3650
        };
        const days = periodMap[period] || 3;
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
        }
        canvas { max-height: 500px; }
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
    </style>
</head>
<body>
    <div class="container">
        <a href="/raportti" class="back-link">← Takaisin</a>
        <h1>❄️ Cooldown-raportti</h1>
        
        <div class="period-selector">
            <label>Aikaväli:</label>
            <button class="period-btn ${period === '24h' ? 'active' : ''}" onclick="changePeriod('24h')">24h</button>
            <button class="period-btn ${period === '3d' ? 'active' : ''}" onclick="changePeriod('3d')">3 pv</button>
            <button class="period-btn ${period === 'week' ? 'active' : ''}" onclick="changePeriod('week')">Viikko</button>
            <button class="period-btn ${period === 'month' ? 'active' : ''}" onclick="changePeriod('month')">Kk</button>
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
