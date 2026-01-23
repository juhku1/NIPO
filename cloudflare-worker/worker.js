export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // POST /api/write - ESP32 sends telemetry data
    if (url.pathname === '/api/write' && request.method === 'POST') {
      try {
        const data = await request.json();
        console.log('Received telemetry:', JSON.stringify(data));
        
        const timestamp = data.ts || Math.floor(Date.now() / 1000);
        console.log('Using timestamp:', timestamp, 'from data.ts:', data.ts);
        
        const result = await env.DB.prepare(`
          INSERT INTO telemetry (
            timestamp, device_id,
            tep1, tep2, tep3, tep4, tep5, tep6, tep7, tep8, tep9,
            pwr, mode, reason,
            st1, st2, st3, st4, st5
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          timestamp,
          data.device_id || 'esp32',
          data.temperatures?.tep1 || null,
          data.status?.tep2 || null,
          data.temperatures?.tep3 || null,
          data.status?.tep4 || null,
          data.temperatures?.tep5 || null,
          data.temperatures?.tep6 || null,
          data.temperatures?.tep7 || null,
          data.status?.tep8 || null,
          data.temperatures?.tep9 || null,
          data.status?.pwr || null,
          data.status?.mode || null,
          data.reason || null,
          data.status?.st1 || null,
          data.status?.st2 || null,
          data.status?.st3 || null,
          data.status?.st4 || null,
          data.status?.st5 || null
        ).run();

        console.log('DB result:', JSON.stringify(result.meta));
        return new Response(JSON.stringify({ success: true, inserted: result.meta.changes }), {
          headers: { 
            ...corsHeaders, 
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0'
          }
        });
      } catch (error) {
        console.error('DB INSERT error:', error);
        return new Response(JSON.stringify({ error: error.message, stack: error.stack }), {
          status: 500,
          headers: { 
            ...corsHeaders, 
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          }
        });
      }
    }

    // GET /api/telemetry - Frontend fetches data
    if (url.pathname === '/api/telemetry' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '200');
        
        const result = await env.DB.prepare(`
          SELECT * FROM telemetry 
          ORDER BY id DESC 
          LIMIT ?
        `).bind(limit).all();

        return new Response(JSON.stringify({
          entries: result.results,
          meta: { total: result.results.length, returned: result.results.length }
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // POST /api/prices - ESP32 sends price data (15-minute intervals)
    if (url.pathname === '/api/prices' && request.method === 'POST') {
      try {
        const data = await request.json();
        const prices = Array.isArray(data.prices) ? data.prices : [];
        
        // Insert/replace prices with timestamp
        for (const price of prices) {
          await env.DB.prepare(`
            INSERT OR REPLACE INTO prices (timestamp, price, area)
            VALUES (?, ?, ?)
          `).bind(
            price.timestamp,  // ISO timestamp like "2026-01-15T02:15:00.000Z"
            price.price,
            price.area || 'FI'
          ).run();
        }

        return new Response(JSON.stringify({ success: true, count: prices.length }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/prices - Frontend fetches price data
    if (url.pathname === '/api/prices' && request.method === 'GET') {
      try {
        const date = url.searchParams.get('date');
        if (!date) {
          return new Response(JSON.stringify({ error: 'Missing date parameter' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        
        const result = await env.DB.prepare(`
          SELECT timestamp, price, area 
          FROM prices 
          WHERE DATE(timestamp) = ?
          ORDER BY timestamp ASC
        `).bind(date).all();

        // Ensure timestamps have Z suffix for proper UTC handling
        const prices = result.results.map(p => ({
          ...p,
          timestamp: p.timestamp.endsWith('Z') ? p.timestamp : p.timestamp + 'Z'
        }));

        return new Response(JSON.stringify({
          prices: prices,
          count: prices.length
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // POST /api/schedules - ESP32 sends optimized heating schedules
    if (url.pathname === '/api/schedules' && request.method === 'POST') {
      try {
        const data = await request.json();
        const schedules = Array.isArray(data.schedules) ? data.schedules : [];
        
        if (schedules.length === 0) {
          return new Response(JSON.stringify({ success: true, count: 0 }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        
        // Get unique dates from schedules
        const dates = [...new Set(schedules.map(s => s.date))];
        
        // Delete old schedules for these dates (to avoid duplicates when re-optimizing same day)
        for (const date of dates) {
          await env.DB.prepare(`DELETE FROM schedules WHERE date = ?`).bind(date).run();
        }
        
        // Insert new schedules
        for (const schedule of schedules) {
          await env.DB.prepare(`
            INSERT INTO schedules (start, end, date, duration_hours, avg_price)
            VALUES (?, ?, ?, ?, ?)
          `).bind(
            schedule.start,           // "2026-01-15T02:00:00.000Z"
            schedule.end,             // "2026-01-15T04:00:00.000Z"
            schedule.date,            // "2026-01-15"
            schedule.duration_hours,  // 2.0
            schedule.avg_price        // 42.5
          ).run();
        }

        return new Response(JSON.stringify({ success: true, count: schedules.length, dates_updated: dates }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/schedules - Frontend fetches schedules
    if (url.pathname === '/api/schedules' && request.method === 'GET') {
      try {
        const date = url.searchParams.get('date');
        const limit = parseInt(url.searchParams.get('limit') || '100');
        
        console.log('[SCHEDULES] Request for date:', date, 'limit:', limit);
        
        let query, bindings;
        if (date) {
          query = `SELECT id, start, end, date, duration_hours, avg_price, created_at FROM schedules WHERE date = ? ORDER BY start ASC`;
          bindings = [date];
        } else {
          query = `SELECT id, start, end, date, duration_hours, avg_price, created_at FROM schedules ORDER BY start DESC LIMIT ?`;
          bindings = [limit];
        }
        
        console.log('[SCHEDULES] Query:', query, 'Bindings:', bindings);
        const result = await env.DB.prepare(query).bind(...bindings).all();
        console.log('[SCHEDULES] Result count:', result.results?.length);

        // Ensure start/end timestamps have Z suffix for proper UTC handling
        const schedules = (result.results || []).map(s => ({
          ...s,
          start: (s.start && !s.start.endsWith('Z')) ? s.start + 'Z' : s.start,
          end: (s.end && !s.end.endsWith('Z')) ? s.end + 'Z' : s.end
        }));

        return new Response(JSON.stringify({
          schedules: schedules,
          count: schedules.length
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /raportti - Raporttisivu
    if (url.pathname === '/raportti' && request.method === 'GET') {
      try {
        // Hae telemetria ja hinnat D1:stä (viimeiset 3 päivää)
        const threeDaysAgo = Math.floor(Date.now() / 1000) - (3 * 24 * 60 * 60);
        
        // Yksinkertaistettu: hae kaikki tiedot samalla kyselyllä
        const telemetrySql = `
          SELECT timestamp, pwr, tep8, tep5 
          FROM telemetry 
          WHERE timestamp >= ? 
          ORDER BY timestamp ASC
        `;
        const pricesSql = `SELECT timestamp, price FROM prices WHERE timestamp >= datetime('now', '-3 days') ORDER BY timestamp ASC`;

        const telemetryRes = await env.DB.prepare(telemetrySql).bind(threeDaysAgo).all();
        const pricesRes = await env.DB.prepare(pricesSql).all();

        // Muodosta aikaleima → arvo -map
        const telemetry = new Map();
        for (const row of telemetryRes.results) {
          if (row.pwr !== null) {
            const timeMs = row.timestamp * 1000;
            telemetry.set(timeMs, { 
              power: row.pwr,
              tep8: row.tep8,
              tep5: row.tep5
            });
          }
        }

        const prices = new Map();
        for (const row of pricesRes.results) {
          const timeMs = new Date(row.timestamp).getTime();
          prices.set(timeMs, row.price);
        }

        // Yhdistä data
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
            const date = new Date(timeMs);
            merged.push({ 
              time: date.toISOString(), 
              timeMs,
              hour: date.getHours(),
              power: data.power, 
              price: closestPrice,
              tep8: data.tep8,
              tep5: data.tep5
            });
          }
        }

        // Laske hintakvintiili (5 ryhmää)
        const priceValues = merged.map(m => m.price).sort((a, b) => a - b);
        const quintiles = [];
        for (let i = 1; i < 5; i++) {
          const idx = Math.floor(i * priceValues.length / 5);
          quintiles.push(priceValues[idx]);
        }

        // Ryhmittele kompressorin käyttö hintaviidenneksittäin
        function getQuintile(price) {
          for (let i = 0; i < quintiles.length; i++) {
            if (price <= quintiles[i]) return i;
          }
          return 4;
        }

        const usageByQuintile = Array(5).fill(0);
        const countByQuintile = Array(5).fill(0);
        
        for (const m of merged) {
          const q = getQuintile(m.price);
          usageByQuintile[q] += m.power;
          countByQuintile[q] += 1;
        }

        const avgUsageByQuintile = usageByQuintile.map((sum, i) => 
          countByQuintile[i] ? parseFloat((sum / countByQuintile[i]).toFixed(2)) : 0
        );

        // Yhteenvetotilastot
        const totalPower = merged.reduce((sum, m) => sum + m.power, 0);
        const avgPower = (totalPower / merged.length).toFixed(2);
        const avgPrice = (merged.reduce((sum, m) => sum + m.price, 0) / merged.length).toFixed(2);

        // Korrelaatio teho vs. hinta (Pearson)
        const meanPower = totalPower / merged.length;
        const meanPrice = merged.reduce((sum, m) => sum + m.price, 0) / merged.length;
        let numerator = 0;
        let denomPower = 0;
        let denomPrice = 0;
        for (const m of merged) {
          numerator += (m.power - meanPower) * (m.price - meanPrice);
          denomPower += (m.power - meanPower) ** 2;
          denomPrice += (m.price - meanPrice) ** 2;
        }
        const correlation = numerator / Math.sqrt(denomPower * denomPrice);

        // Säästölaskuri: todellinen vs. tasainen käyttö
        const actualCost = merged.reduce((sum, m) => sum + (m.power * m.price / 100), 0);
        const flatCost = totalPower * meanPrice / 100;
        const savings = ((flatCost - actualCost) / flatCost * 100).toFixed(1);

        // Lämpötilat
        const tempsWithTep8 = merged.filter(m => m.tep8 !== null);
        const tempsWithTep5 = merged.filter(m => m.tep5 !== null);
        const avgTep8 = tempsWithTep8.length > 0 ? (tempsWithTep8.reduce((s, m) => s + m.tep8, 0) / tempsWithTep8.length).toFixed(1) : 'N/A';
        const avgTep5 = tempsWithTep5.length > 0 ? (tempsWithTep5.reduce((s, m) => s + m.tep5, 0) / tempsWithTep5.length).toFixed(1) : 'N/A';

        // Ongelma-analyysi
        const expensiveFifth = usageByQuintile[4];
        const expensivePercent = (expensiveFifth / totalPower * 100).toFixed(1);
        const problems = [];
        if (correlation > -0.3) problems.push(`Heikko negatiivinen korrelaatio (${correlation.toFixed(2)}). Optimointi ei toimi hyvin.`);
        if (parseFloat(expensivePercent) > 20) problems.push(`${expensivePercent}% tehosta käytetään kalleimmassa viidenneksessä (pitäisi olla <20%).`);
        if (parseFloat(savings) < 0) problems.push(`Ei säästöjä! Todellinen hinta on ${Math.abs(parseFloat(savings))}% korkeampi kuin tasainen käyttö.`);
        if (tempsWithTep5.length > 0) {
          const tep5Variance = tempsWithTep5.reduce((s, m) => s + (m.tep5 - avgTep5)**2, 0) / tempsWithTep5.length;
          if (tep5Variance > 4) problems.push(`Sisälämpö vaihtelee paljon (varianssi: ${tep5Variance.toFixed(1)}). Mukavuus kärsii.`);
        }

        // Aikasarja-data
        const timeSeriesLabels = merged.map(m => m.time);
        const timeSeriesPower = merged.map(m => m.power);
        const timeSeriesPrice = merged.map(m => m.price);

        // Päiväkohtaiset metriikat historialliselle kehitykselle
        const dailyMetrics = {};
        for (const m of merged) {
          const day = m.time.substring(0, 10); // YYYY-MM-DD
          if (!dailyMetrics[day]) {
            dailyMetrics[day] = { powers: [], prices: [], tep8s: [], tep5s: [] };
          }
          dailyMetrics[day].powers.push(m.power);
          dailyMetrics[day].prices.push(m.price);
          if (m.tep8 !== null) dailyMetrics[day].tep8s.push(m.tep8);
          if (m.tep5 !== null) dailyMetrics[day].tep5s.push(m.tep5);
        }

        const days = Object.keys(dailyMetrics).sort();
        const dailyAvgPower = days.map(day => {
          const powers = dailyMetrics[day].powers;
          return (powers.reduce((a,b) => a+b, 0) / powers.length).toFixed(2);
        });
        const dailyAvgPrice = days.map(day => {
          const prices = dailyMetrics[day].prices;
          return (prices.reduce((a,b) => a+b, 0) / prices.length).toFixed(2);
        });
        const dailyCorrelation = days.map(day => {
          const powers = dailyMetrics[day].powers;
          const prices = dailyMetrics[day].prices;
          const meanP = powers.reduce((a,b) => a+b, 0) / powers.length;
          const meanPr = prices.reduce((a,b) => a+b, 0) / prices.length;
          let num = 0, denomP = 0, denomPr = 0;
          for (let i = 0; i < powers.length; i++) {
            num += (powers[i] - meanP) * (prices[i] - meanPr);
            denomP += (powers[i] - meanP) ** 2;
            denomPr += (prices[i] - meanPr) ** 2;
          }
          return (num / Math.sqrt(denomP * denomPr)).toFixed(2);
        });
        const dailySavings = days.map(day => {
          const powers = dailyMetrics[day].powers;
          const prices = dailyMetrics[day].prices;
          const totalP = powers.reduce((a,b) => a+b, 0);
          const meanPr = prices.reduce((a,b) => a+b, 0) / prices.length;
          const actualCost = powers.reduce((s, p, i) => s + (p * prices[i] / 100), 0);
          const flatCost = totalP * meanPr / 100;
          return (((flatCost - actualCost) / flatCost * 100) || 0).toFixed(1);
        });
        const dailyTep8 = days.map(day => {
          const temps = dailyMetrics[day].tep8s;
          return temps.length > 0 ? (temps.reduce((a,b) => a+b, 0) / temps.length).toFixed(1) : null;
        });
        const dailyTep5 = days.map(day => {
          const temps = dailyMetrics[day].tep5s;
          return temps.length > 0 ? (temps.reduce((a,b) => a+b, 0) / temps.length).toFixed(1) : null;
        });

        // Scatter-data
        const scatterData = merged.map(m => ({ x: m.price, y: m.power }));

        // Tuntikohtainen heatmap
        const hourlyData = Array(24).fill(0).map(() => []);
        for (const m of merged) {
          hourlyData[m.hour].push(m.power);
        }
        const hourlyAvg = hourlyData.map(powers => 
          powers.length > 0 ? powers.reduce((a,b) => a+b, 0) / powers.length : 0
        );

        // 3D-data: [hinta, ulkolämpötila, keskiteho]
        const tempPriceMap = {};
        for (const m of merged) {
          if (m.tep8 === null) continue;
          const key = `${m.tep8.toFixed(1)}-${m.price.toFixed(1)}`;
          if (!tempPriceMap[key]) tempPriceMap[key] = [];
          tempPriceMap[key].push(m.power);
        }
        const data3D = Object.entries(tempPriceMap).map(([key, powers]) => {
          const [temp, price] = key.split('-');
          return {
            temp: parseFloat(temp),
            price: parseFloat(price),
            power: powers.reduce((a,b) => a+b, 0) / powers.length
          };
        });


        // Generoi HTML-raportti
        const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset='utf-8'>
  <meta name='viewport' content='width=device-width, initial-scale=1'>
  <title>Lämpöpumpun raportti</title>
  <script src='https://cdn.jsdelivr.net/npm/chart.js@4.4.0'></script>
  <script src='https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0'></script>
  <script src='https://cdn.plot.ly/plotly-2.27.0.min.js'></script>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: #fff;
      margin: 0;
      padding: 20px;
    }
    .container {
      max-width: 1400px;
      margin: 0 auto;
      background: rgba(255,255,255,0.95);
      color: #333;
      border-radius: 12px;
      padding: 30px;
      box-shadow: 0 10px 40px rgba(0,0,0,0.3);
    }
    h1 {
      margin-top: 0;
      color: #667eea;
      text-align: center;
      font-size: 2em;
    }
    h2 {
      color: #667eea;
      margin-top: 40px;
      border-bottom: 2px solid #667eea;
      padding-bottom: 10px;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 15px;
      margin: 30px 0;
    }
    .stat-card {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px;
      border-radius: 8px;
      text-align: center;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    .stat-card.compact {
      padding: 10px 15px;
      min-height: auto;
    }
    .stat-card.compact .stat-value {
      font-size: 1.3em;
      margin: 5px 0;
    }
    .stat-card.compact .stat-label {
      font-size: 0.75em;
    }
    .stat-card.combined {
      text-align: left;
      grid-column: span 2;
    }
    .stat-card.combined .stat-row {
      display: flex;
      justify-content: space-between;
      margin: 8px 0;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255,255,255,0.2);
    }
    .stat-card.combined .stat-row:last-child {
      border-bottom: none;
    }
    .stat-card:hover {
      transform: translateY(-5px);
      box-shadow: 0 6px 20px rgba(0,0,0,0.3);
    }
    .stat-card.warning {
      background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%);
    }
    .stat-card.success {
      background: linear-gradient(135deg, #4facfe 0%, #00f2fe 100%);
    }
    .stat-value {
      font-size: 1.8em;
      font-weight: bold;
      margin: 10px 0;
    }
    .stat-label {
      font-size: 0.85em;
      opacity: 0.9;
    }
    .chart-container {
      margin: 30px 0;
      background: white;
      padding: 20px;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    }
    .problems {
      background: #fff3cd;
      border-left: 4px solid #ffc107;
      padding: 15px;
      margin: 20px 0;
      border-radius: 4px;
    }
    .problems h3 {
      margin-top: 0;
      color: #856404;
    }
    .problems ul {
      margin: 10px 0;
      color: #856404;
    }
    .success-box {
      background: #d4edda;
      border-left: 4px solid #28a745;
      padding: 15px;
      margin: 20px 0;
      border-radius: 4px;
      color: #155724;
    }
    canvas {
      max-height: 400px;
    }
    .timestamp {
      text-align: center;
      color: #888;
      margin-top: 20px;
      font-size: 0.9em;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 20px;
    }
    @media (max-width: 768px) {
      .grid-2 { grid-template-columns: 1fr; }
    }
    .chart-container {
      cursor: pointer;
      transition: transform 0.2s;
    }
    .chart-container:hover {
      transform: scale(1.02);
      box-shadow: 0 4px 20px rgba(0,0,0,0.2);
    }
    .modal {
      display: none;
      position: fixed;
      z-index: 1000;
      left: 0;
      top: 0;
      width: 100%;
      height: 100%;
      background-color: rgba(0,0,0,0.9);
      overflow: auto;
    }
    .modal-content {
      position: relative;
      margin: 2% auto;
      padding: 20px;
      width: 95%;
      height: 90%;
      background: white;
      border-radius: 8px;
    }
    .modal-close {
      position: absolute;
      right: 15px;
      top: 10px;
      color: #667eea;
      font-size: 35px;
      font-weight: bold;
      cursor: pointer;
      z-index: 1001;
    }
    .modal-close:hover {
      color: #f5576c;
    }
    .modal canvas, .modal #modalPlot3d {
      max-height: none !important;
      height: calc(100% - 60px) !important;
    }
  </style>
</head>
<body>
  <div class='container'>
    <h1>⚡ Lämpöpumpun optimointiraportti</h1>
    
    <div class='stats'>
      <div class='stat-card compact' data-metric='datapoints'>
        <div class='stat-label'>${merged.length > 0 ? new Date(merged[0].timeMs).toLocaleDateString('fi-FI', {day: 'numeric', month: 'numeric'}) + ' - ' + new Date(merged[merged.length-1].timeMs).toLocaleDateString('fi-FI', {day: 'numeric', month: 'numeric', year: 'numeric'}) : 'Ei dataa'}</div>
        <div class='stat-value'>${merged.length} pistettä</div>
      </div>
      <div class='stat-card combined' data-metric='combined'>
        <div class='stat-row'>
          <span class='stat-label'>Keskihinta:</span>
          <span class='stat-value' style='font-size: 1.2em;'>${avgPrice} c/kWh</span>
        </div>
        <div class='stat-row'>
          <span class='stat-label'>Keskiteho:</span>
          <span class='stat-value' style='font-size: 1.2em;'>${avgPower}W</span>
        </div>
        <div class='stat-row'>
          <span class='stat-label'>Ulkolämpö:</span>
          <span class='stat-value' style='font-size: 1.2em;'>${avgTep8}°C</span>
        </div>
      </div>
      <div class='stat-card ${parseFloat(correlation) < -0.3 ? 'success' : 'warning'}' data-metric='correlation'>
        <div class='stat-label'>Korrelaatio (hinta ↔ teho)</div>
        <div class='stat-value'>${correlation.toFixed(2)}</div>
        <div class='stat-label'>${parseFloat(correlation) < -0.3 ? 'Hyvä!' : 'Heikko'}</div>
      </div>
      <div class='stat-card ${parseFloat(savings) > 0 ? 'success' : 'warning'}' data-metric='savings'>
        <div class='stat-label'>Säästö vs tasainen käyttö</div>
        <div class='stat-value'>${savings}%</div>
      </div>
      <div class='stat-card ${parseFloat(expensivePercent) < 20 ? 'success' : 'warning'}' data-metric='expensive'>
        <div class='stat-label'>Käyttö kalleimmassa 20%:ssa</div>
        <div class='stat-value'>${expensivePercent}%</div>
      </div>
    </div>

    ${problems.length > 0 ? `
    <div class='problems'>
      <h3>⚠️ Havaitut ongelmat</h3>
      <ul>
        ${problems.map(p => `<li>${p}</li>`).join('')}
      </ul>
    </div>` : `
    <div class='success-box'>
      <h3>✅ Optimointi toimii hyvin!</h3>
      <p>Ei merkittäviä ongelmia havaittu. Lämpöpumppu käyttäytyy optimaalisesti.</p>
    </div>`}

    <h2>📊 Aikasarja: Teho ja hinta</h2>
    <div class='chart-container'>
      <canvas id='timeSeriesChart'></canvas>
    </div>

    <h2>📈 Käyttö hintaviidenneksittäin</h2>
    <div class='chart-container'>
      <canvas id='quintileChart'></canvas>
    </div>

    <div class='grid-2'>
      <div>
        <h2>🔵 Scatter: Hinta vs. Teho</h2>
        <div class='chart-container'>
          <canvas id='scatterChart'></canvas>
        </div>
      </div>
      <div>
        <h2>🕐 Tuntikohtainen keskiteho</h2>
        <div class='chart-container'>
          <canvas id='hourlyChart'></canvas>
        </div>
      </div>
    </div>

    <h2>🎲 3D: Ulkolämpö × Hinta × Teho</h2>
    <div class='chart-container'>
      <div id='plot3d' style='height:500px;'></div>
    </div>

    <div class='timestamp'>
      Raportti luotu: ${new Date().toLocaleString('fi-FI')}
    </div>
  </div>

  <div id='chartModal' class='modal'>
    <div class='modal-content'>
      <span class='modal-close'>&times;</span>
      <h2 id='modalTitle' style='color:#667eea;margin-top:0;'></h2>
      <canvas id='modalCanvas' style='display:none;'></canvas>
      <div id='modalPlot3d' style='display:none;height:calc(100% - 60px);'></div>
    </div>
  </div>

  <script>
    // Data
    const days = ${JSON.stringify(days)};
    const dailyAvgPower = ${JSON.stringify(dailyAvgPower)};
    const dailyAvgPrice = ${JSON.stringify(dailyAvgPrice)};
    const dailyCorrelation = ${JSON.stringify(dailyCorrelation)};
    const dailySavings = ${JSON.stringify(dailySavings)};
    const dailyTep8 = ${JSON.stringify(dailyTep8)};
    const dailyTep5 = ${JSON.stringify(dailyTep5)};

    // Modal-toiminnallisuus
    const modal = document.getElementById('chartModal');
    const modalCanvas = document.getElementById('modalCanvas');
    const modalPlot3d = document.getElementById('modalPlot3d');
    const modalTitle = document.getElementById('modalTitle');
    const closeBtn = document.querySelector('.modal-close');
    let modalChart = null;

    closeBtn.onclick = function() {
      modal.style.display = 'none';
      if (modalChart) {
        modalChart.destroy();
        modalChart = null;
      }
      modalCanvas.style.display = 'none';
      modalPlot3d.style.display = 'none';
    };

    window.onclick = function(event) {
      if (event.target == modal) {
        closeBtn.onclick();
      }
    };

    function openChartModal(title, chartConfig) {
      modalTitle.textContent = title;
      modalCanvas.style.display = 'block';
      modalPlot3d.style.display = 'none';
      modal.style.display = 'block';
      if (modalChart) modalChart.destroy();
      modalChart = new Chart(modalCanvas.getContext('2d'), chartConfig);
    }

    function openPlotModal(title, plotData, plotLayout) {
      modalTitle.textContent = title;
      modalCanvas.style.display = 'none';
      modalPlot3d.style.display = 'block';
      modal.style.display = 'block';
      Plotly.newPlot('modalPlot3d', plotData, plotLayout);
    }

    // Stat-korttien klikkaus - näytä historiallinen kehitys
    document.querySelectorAll('.stat-card').forEach(card => {
      card.addEventListener('click', function(e) {
        e.stopPropagation();
        const metric = this.dataset.metric;
        if (!metric) return;

        let config, title;
        switch(metric) {
          case 'power':
            title = 'Keskitehon kehitys';
            config = {
              type: 'line',
              data: {
                labels: days,
                datasets: [{
                  label: 'Keskiteho (W)',
                  data: dailyAvgPower,
                  borderColor: '#667eea',
                  backgroundColor: 'rgba(102, 126, 234, 0.1)',
                  tension: 0.3,
                  fill: true
                }]
              },
              options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                  y: { beginAtZero: true, title: { display: true, text: 'Teho (W)' }},
                  x: { title: { display: true, text: 'Päivä' }}
                }
              }
            };
            break;
          case 'price':
            title = 'Keskihinnan kehitys';
            config = {
              type: 'line',
              data: {
                labels: days,
                datasets: [{
                  label: 'Keskihinta (c/kWh)',
                  data: dailyAvgPrice,
                  borderColor: '#f5576c',
                  backgroundColor: 'rgba(245, 87, 108, 0.1)',
                  tension: 0.3,
                  fill: true
                }]
              },
              options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                  y: { beginAtZero: true, title: { display: true, text: 'Hinta (c/kWh)' }},
                  x: { title: { display: true, text: 'Päivä' }}
                }
              }
            };
            break;
          case 'correlation':
            title = 'Korrelaation kehitys';
            config = {
              type: 'line',
              data: {
                labels: days,
                datasets: [{
                  label: 'Korrelaatio',
                  data: dailyCorrelation,
                  borderColor: '#764ba2',
                  backgroundColor: 'rgba(118, 75, 162, 0.1)',
                  tension: 0.3,
                  fill: true
                }]
              },
              options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                  y: { 
                    min: -1, 
                    max: 1, 
                    title: { display: true, text: 'Korrelaatio' },
                    grid: {
                      color: (context) => context.tick.value === -0.3 ? '#f5576c' : 'rgba(0,0,0,0.1)'
                    }
                  },
                  x: { title: { display: true, text: 'Päivä' }}
                },
                plugins: {
                  annotation: {
                    annotations: {
                      line1: {
                        type: 'line',
                        yMin: -0.3,
                        yMax: -0.3,
                        borderColor: '#f5576c',
                        borderWidth: 2,
                        borderDash: [5, 5],
                        label: {
                          content: 'Tavoite',
                          enabled: true
                        }
                      }
                    }
                  }
                }
              }
            };
            break;
          case 'savings':
            title = 'Säästön kehitys';
            config = {
              type: 'line',
              data: {
                labels: days,
                datasets: [{
                  label: 'Säästö (%)',
                  data: dailySavings,
                  borderColor: '#00f2fe',
                  backgroundColor: 'rgba(0, 242, 254, 0.1)',
                  tension: 0.3,
                  fill: true
                }]
              },
              options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                  y: { 
                    title: { display: true, text: 'Säästö (%)' },
                    grid: {
                      color: (context) => context.tick.value === 0 ? '#000' : 'rgba(0,0,0,0.1)'
                    }
                  },
                  x: { title: { display: true, text: 'Päivä' }}
                }
              }
            };
            break;
          case 'combined':
            title = 'Keskiarvot: Hinta, Teho ja Lämpötilat';
            config = {
              type: 'line',
              data: {
                labels: days,
                datasets: [
                  {
                    label: 'Hinta (c/kWh)',
                    data: dailyAvgPrice,
                    borderColor: '#f5576c',
                    backgroundColor: 'rgba(245, 87, 108, 0.1)',
                    tension: 0.3,
                    yAxisID: 'y1'
                  },
                  {
                    label: 'Teho (W)',
                    data: dailyAvgPower,
                    borderColor: '#667eea',
                    backgroundColor: 'rgba(102, 126, 234, 0.1)',
                    tension: 0.3,
                    yAxisID: 'y2'
                  },
                  {
                    label: 'Ulkolämpö (°C)',
                    data: dailyTep8,
                    borderColor: '#4facfe',
                    backgroundColor: 'rgba(79, 172, 254, 0.1)',
                    tension: 0.3,
                    yAxisID: 'y3',
                    spanGaps: true
                  }
                ]
              },
              options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                  mode: 'index',
                  intersect: false
                },
                scales: {
                  y1: {
                    type: 'linear',
                    position: 'left',
                    title: { display: true, text: 'Hinta (c/kWh)' },
                    grid: { display: true }
                  },
                  y2: {
                    type: 'linear',
                    position: 'right',
                    title: { display: true, text: 'Teho (W)' },
                    grid: { display: false }
                  },
                  y3: {
                    type: 'linear',
                    position: 'right',
                    title: { display: true, text: 'Lämpötila (°C)' },
                    grid: { display: false },
                    offset: true
                  },
                  x: { title: { display: true, text: 'Päivä' }}
                }
              }
            };
            break;
          case 'expensive':
            // Avaa viidennekset-graafi
            openChartModal('Käyttö hintaviidenneksittäin', quintileConfig);
            return;
          default:
            return;
        }

        if (config) {
          openChartModal(title, config);
        }
      });
    });

    // Kvintiili (ladataan ensin)
    const quintileConfig = {
      type: 'bar',
      data: {
        labels: ["Halvin 20%", "Halvempi 20%", "Keskihinta 20%", "Kalliimpi 20%", "Kallein 20%"],
        datasets: [{
          label: 'Keskimääräinen teho (W)',
          data: ${JSON.stringify(avgUsageByQuintile)},
          backgroundColor: [
            'rgba(40, 167, 69, 0.8)',   // vihreä - halvin
            'rgba(102, 126, 234, 0.8)', // sininen
            'rgba(255, 193, 7, 0.8)',   // keltainen - keski
            'rgba(255, 152, 0, 0.8)',   // oranssi
            'rgba(245, 87, 108, 0.8)'   // punainen - kallein
          ],
          borderColor: [
            'rgba(40, 167, 69, 1)',
            'rgba(102, 126, 234, 1)',
            'rgba(255, 193, 7, 1)',
            'rgba(255, 152, 0, 1)',
            'rgba(245, 87, 108, 1)'
          ],
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: { beginAtZero: true, title: { display: true, text: 'Keskiteho (W)' }},
          x: { title: { display: true, text: 'Hintakvintiili' }}
        }
      }
    };
    const quintileChart = new Chart(document.getElementById('quintileChart'), quintileConfig);
    document.getElementById('quintileChart').parentElement.onclick = function() {
      openChartModal('Käyttö hintaviidenneksittäin', quintileConfig);
    };

    // Aikasarja
    const timeSeriesConfig = {
      type: 'line',
      data: {
        labels: ${JSON.stringify(timeSeriesLabels)},
        datasets: [{
          label: 'Teho (W)',
          data: ${JSON.stringify(timeSeriesPower)},
          borderColor: '#667eea',
          backgroundColor: 'rgba(102, 126, 234, 0.1)',
          yAxisID: 'y',
          tension: 0.1
        }, {
          label: 'Hinta (c/kWh)',
          data: ${JSON.stringify(timeSeriesPrice)},
          borderColor: '#f5576c',
          backgroundColor: 'rgba(245, 87, 108, 0.1)',
          yAxisID: 'y1',
          tension: 0.1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            type: 'time',
            time: { unit: 'hour', displayFormats: { hour: 'dd.MM HH:mm' } },
            display: true,
            title: { display: true, text: 'Aika' }
          },
          y: {
            type: 'linear',
            display: true,
            position: 'left',
            title: { display: true, text: 'Teho (W)' }
          },
          y1: {
            type: 'linear',
            display: true,
            position: 'right',
            title: { display: true, text: 'Hinta (c/kWh)' },
            grid: { drawOnChartArea: false }
          }
        }
      }
    };
    const timeSeriesChart = new Chart(document.getElementById('timeSeriesChart'), timeSeriesConfig);
    document.getElementById('timeSeriesChart').parentElement.onclick = function() {
      openChartModal('Aikasarja: Teho ja hinta', timeSeriesConfig);
    };

    // Scatter
    const scatterConfig = {
      type: 'scatter',
      data: {
        datasets: [{
          label: 'Hinta vs. Teho',
          data: ${JSON.stringify(scatterData)},
          backgroundColor: 'rgba(102, 126, 234, 0.5)'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { title: { display: true, text: 'Hinta (c/kWh)' }},
          y: { title: { display: true, text: 'Teho (W)' }}
        }
      }
    };
    const scatterChart = new Chart(document.getElementById('scatterChart'), scatterConfig);
    document.getElementById('scatterChart').parentElement.onclick = function() {
      openChartModal('Scatter: Hinta vs. Teho', scatterConfig);
    };

    // Tuntikohtainen
    const hourlyConfig = {
      type: 'bar',
      data: {
        labels: Array.from({length: 24}, (_, i) => i + 'h'),
        datasets: [{
          label: 'Keskiteho tunneittain',
          data: ${JSON.stringify(hourlyAvg)},
          backgroundColor: 'rgba(118, 75, 162, 0.8)'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: { beginAtZero: true, title: { display: true, text: 'Keskiteho (W)' }},
          x: { title: { display: true, text: 'Tunti' }}
        }
      }
    };
    const hourlyChart = new Chart(document.getElementById('hourlyChart'), hourlyConfig);
    document.getElementById('hourlyChart').parentElement.onclick = function() {
      openChartModal('Tuntikohtainen keskiteho', hourlyConfig);
    };

    // 3D Plot
    const data3D = ${JSON.stringify(data3D)};
    const plot3dData = [{
      x: data3D.map(d => d.temp),
      y: data3D.map(d => d.price),
      z: data3D.map(d => d.power),
      mode: 'markers',
      marker: {
        size: 5,
        color: data3D.map(d => d.power),
        colorscale: 'Viridis',
        showscale: true,
        colorbar: { title: 'Teho (W)' }
      },
      type: 'scatter3d'
    }];
    const plot3dLayout = {
      scene: {
        xaxis: { title: 'Ulkolämpö (°C)' },
        yaxis: { title: 'Hinta (c/kWh)' },
        zaxis: { title: 'Teho (W)' }
      },
      margin: { l: 0, r: 0, b: 0, t: 0 }
    };
    Plotly.newPlot('plot3d', plot3dData, plot3dLayout);
    document.getElementById('plot3d').parentElement.onclick = function() {
      openPlotModal('3D: Ulkolämpö × Hinta × Teho', plot3dData, {
        ...plot3dLayout,
        height: null,
        autosize: true
      });
    };
  </script>
</body>
</html>`;

        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });

      } catch (error) {
        return new Response('Error: ' + error.message, { 
          status: 500,
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    }

    return new Response('Not found', { status: 404, headers: corsHeaders });
  }
};
