var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// .wrangler/tmp/bundle-U9S5ip/checked-fetch.js
var urls = /* @__PURE__ */ new Set();
function checkURL(request, init) {
  const url = request instanceof URL ? request : new URL(
    (typeof request === "string" ? new Request(request, init) : request).url
  );
  if (url.port && url.port !== "443" && url.protocol === "https:") {
    if (!urls.has(url.toString())) {
      urls.add(url.toString());
      console.warn(
        `WARNING: known issue with \`fetch()\` requests to custom HTTPS ports in published Workers:
 - ${url.toString()} - the custom port will be ignored when the Worker is published using the \`wrangler deploy\` command.
`
      );
    }
  }
}
__name(checkURL, "checkURL");
globalThis.fetch = new Proxy(globalThis.fetch, {
  apply(target, thisArg, argArray) {
    const [request, init] = argArray;
    checkURL(request, init);
    return Reflect.apply(target, thisArg, argArray);
  }
});

// worker.js
var worker_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }
    if (url.pathname === "/api/write" && request.method === "POST") {
      try {
        const data = await request.json();
        console.log("Received telemetry:", JSON.stringify(data));
        const timestamp = data.ts || Math.floor(Date.now() / 1e3);
        console.log("Using timestamp:", timestamp, "from data.ts:", data.ts);
        const result = await env.DB.prepare(`
          INSERT INTO telemetry (
            timestamp, device_id,
            tep1, tep2, tep3, tep4, tep5, tep6, tep7, tep8, tep9,
            pwr, mode, reason,
            st1, st2, st3, st4, st5
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          timestamp,
          data.device_id || "esp32",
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
        console.log("DB result:", JSON.stringify(result.meta));
        return new Response(JSON.stringify({ success: true, inserted: result.meta.changes }), {
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
            "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
            "Pragma": "no-cache",
            "Expires": "0"
          }
        });
      } catch (error) {
        console.error("DB INSERT error:", error);
        return new Response(JSON.stringify({ error: error.message, stack: error.stack }), {
          status: 500,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
          }
        });
      }
    }
    if (url.pathname === "/api/telemetry" && request.method === "GET") {
      try {
        const limit = parseInt(url.searchParams.get("limit") || "200");
        const result = await env.DB.prepare(`
          SELECT * FROM telemetry 
          ORDER BY id DESC 
          LIMIT ?
        `).bind(limit).all();
        return new Response(JSON.stringify({
          entries: result.results,
          meta: { total: result.results.length, returned: result.results.length }
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/api/prices" && request.method === "POST") {
      try {
        const data = await request.json();
        const prices = Array.isArray(data.prices) ? data.prices : [];
        for (const price of prices) {
          await env.DB.prepare(`
            INSERT OR REPLACE INTO prices (timestamp, price, area)
            VALUES (?, ?, ?)
          `).bind(
            price.timestamp,
            // ISO timestamp like "2026-01-15T02:15:00.000Z"
            price.price,
            price.area || "FI"
          ).run();
        }
        return new Response(JSON.stringify({ success: true, count: prices.length }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/api/prices" && request.method === "GET") {
      try {
        const date = url.searchParams.get("date");
        if (!date) {
          return new Response(JSON.stringify({ error: "Missing date parameter" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" }
          });
        }
        const result = await env.DB.prepare(`
          SELECT timestamp, price, area 
          FROM prices 
          WHERE DATE(timestamp) = ?
          ORDER BY timestamp ASC
        `).bind(date).all();
        const prices = result.results.map((p) => ({
          ...p,
          timestamp: p.timestamp.endsWith("Z") ? p.timestamp : p.timestamp + "Z"
        }));
        return new Response(JSON.stringify({
          prices,
          count: prices.length
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/api/schedules" && request.method === "POST") {
      try {
        const data = await request.json();
        const schedules = Array.isArray(data.schedules) ? data.schedules : [];
        if (schedules.length === 0) {
          return new Response(JSON.stringify({ success: true, count: 0 }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" }
          });
        }
        const dates = [...new Set(schedules.map((s) => s.date))];
        for (const date of dates) {
          await env.DB.prepare(`DELETE FROM schedules WHERE date = ?`).bind(date).run();
        }
        for (const schedule of schedules) {
          await env.DB.prepare(`
            INSERT INTO schedules (start, end, date, duration_hours, avg_price)
            VALUES (?, ?, ?, ?, ?)
          `).bind(
            schedule.start,
            // "2026-01-15T02:00:00.000Z"
            schedule.end,
            // "2026-01-15T04:00:00.000Z"
            schedule.date,
            // "2026-01-15"
            schedule.duration_hours,
            // 2.0
            schedule.avg_price
            // 42.5
          ).run();
        }
        return new Response(JSON.stringify({ success: true, count: schedules.length, dates_updated: dates }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/api/schedules" && request.method === "GET") {
      try {
        const date = url.searchParams.get("date");
        const limit = parseInt(url.searchParams.get("limit") || "100");
        console.log("[SCHEDULES] Request for date:", date, "limit:", limit);
        let query, bindings;
        if (date) {
          query = `SELECT id, start, end, date, duration_hours, avg_price, created_at FROM schedules WHERE date = ? ORDER BY start ASC`;
          bindings = [date];
        } else {
          query = `SELECT id, start, end, date, duration_hours, avg_price, created_at FROM schedules ORDER BY start DESC LIMIT ?`;
          bindings = [limit];
        }
        console.log("[SCHEDULES] Query:", query, "Bindings:", bindings);
        const result = await env.DB.prepare(query).bind(...bindings).all();
        console.log("[SCHEDULES] Result count:", result.results?.length);
        const schedules = (result.results || []).map((s) => ({
          ...s,
          start: s.start && !s.start.endsWith("Z") ? s.start + "Z" : s.start,
          end: s.end && !s.end.endsWith("Z") ? s.end + "Z" : s.end
        }));
        return new Response(JSON.stringify({
          schedules,
          count: schedules.length
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/api/cooldown-debug" && request.method === "GET") {
      try {
        const schedRes = await env.DB.prepare(`SELECT * FROM schedules ORDER BY start DESC LIMIT 2`).all();
        const telRes = await env.DB.prepare(`SELECT * FROM telemetry ORDER BY timestamp LIMIT 10`).all();
        return new Response(JSON.stringify({
          schedules: schedRes.results,
          telemetry: telRes.results
        }, null, 2), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/api/cooldown-analysis" && request.method === "GET") {
      try {
        const limit = parseInt(url.searchParams.get("limit") || "50");
        const schedules = await env.DB.prepare(`
          SELECT id, start, end, date, duration_hours, avg_price
          FROM schedules
          ORDER BY start DESC
          LIMIT ?
        `).bind(limit).all();
        const cooldownData = [];
        for (const schedule of schedules.results) {
          const periodStart = Math.floor(new Date(schedule.start).getTime() / 1e3);
          const periodEnd = Math.floor(new Date(schedule.end).getTime() / 1e3);
          const startTemps = await env.DB.prepare(`
            SELECT tep8, tep3, timestamp
            FROM telemetry
            WHERE timestamp >= ? AND timestamp <= ?
            ORDER BY timestamp ASC
            LIMIT 1
          `).bind(periodStart, periodStart + 300).all();
          if (startTemps.results.length === 0) {
            console.log(`No start temps for period ${schedule.id}, period_start=${periodStart}`);
            continue;
          }
          const startData = startTemps.results[0];
          const firstHeating = await env.DB.prepare(`
            SELECT timestamp, pwr
            FROM telemetry
            WHERE timestamp > ? AND pwr > 30
            ORDER BY timestamp ASC
            LIMIT 1
          `).bind(periodEnd).all();
          if (firstHeating.results.length === 0) {
            console.log(`No heating found after period ${schedule.id}, period_end=${periodEnd}`);
            continue;
          }
          const heatingStart = firstHeating.results[0].timestamp;
          const cooldownMinutes = Math.round((heatingStart - periodEnd) / 60);
          cooldownData.push({
            schedule_id: schedule.id,
            period_start: schedule.start,
            period_end: schedule.end,
            period_duration_hours: schedule.duration_hours,
            avg_price: schedule.avg_price,
            outdoor_temp_start: startData.tep8,
            storage_temp_start: startData.tep3,
            cooldown_minutes: cooldownMinutes,
            heating_power: firstHeating.results[0].pwr,
            first_heating_timestamp: new Date(heatingStart * 1e3).toISOString()
          });
        }
        const stats = {
          total_periods: cooldownData.length,
          avg_cooldown: cooldownData.length > 0 ? Math.round(cooldownData.reduce((sum, d) => sum + d.cooldown_minutes, 0) / cooldownData.length) : 0,
          min_cooldown: cooldownData.length > 0 ? Math.min(...cooldownData.map((d) => d.cooldown_minutes)) : 0,
          max_cooldown: cooldownData.length > 0 ? Math.max(...cooldownData.map((d) => d.cooldown_minutes)) : 0,
          avg_outdoor_temp: cooldownData.length > 0 ? (cooldownData.reduce((sum, d) => sum + d.outdoor_temp_start, 0) / cooldownData.length).toFixed(1) : 0,
          avg_storage_temp: cooldownData.length > 0 ? (cooldownData.reduce((sum, d) => sum + d.storage_temp_start, 0) / cooldownData.length).toFixed(1) : 0
        };
        return new Response(JSON.stringify({
          cooldown_data: cooldownData,
          statistics: stats
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({
          error: error.message,
          stack: error.stack
        }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/raportti" && request.method === "GET") {
      try {
        let getQuintile = function(price) {
          for (let i = 0; i < quintiles.length; i++) {
            if (price <= quintiles[i]) return i;
          }
          return 4;
        };
        __name(getQuintile, "getQuintile");
        const range = url.searchParams.get("range") || "24h";
        const rangeConfig = {
          "6h": { hours: 6, smoothWindow: 1, label: "6 tuntia" },
          "24h": { hours: 24, smoothWindow: 2, label: "24 tuntia" },
          "week": { hours: 168, smoothWindow: 6, label: "Viikko" },
          "month": { hours: 720, smoothWindow: 12, label: "Kuukausi" },
          "year": { hours: 8760, smoothWindow: 24, label: "Vuosi" }
        };
        const config = rangeConfig[range] || rangeConfig["24h"];
        const startTimestamp = Math.floor(Date.now() / 1e3) - config.hours * 3600;
        const telemetrySql = `
          SELECT timestamp, pwr, tep8, tep5 
          FROM telemetry 
          WHERE timestamp >= ? 
          ORDER BY timestamp ASC
        `;
        const pricesSql = `
          SELECT timestamp, price 
          FROM prices 
          WHERE timestamp >= datetime(?, 'unixepoch') 
          ORDER BY timestamp ASC
        `;
        const telemetryRes = await env.DB.prepare(telemetrySql).bind(startTimestamp).all();
        const pricesRes = await env.DB.prepare(pricesSql).bind(startTimestamp).all();
        const telemetry = /* @__PURE__ */ new Map();
        for (const row of telemetryRes.results) {
          if (row.pwr !== null) {
            const timeMs = row.timestamp * 1e3;
            telemetry.set(timeMs, {
              power: row.pwr,
              tep8: row.tep8,
              tep5: row.tep5
            });
          }
        }
        const prices = /* @__PURE__ */ new Map();
        for (const row of pricesRes.results) {
          const timeMs = new Date(row.timestamp).getTime();
          prices.set(timeMs, row.price);
        }
        const merged = [];
        const priceTimestamps = Array.from(prices.keys()).sort((a, b) => a - b);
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
          if (closestPrice !== null && minDiff < 36e5) {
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
        const priceValues = merged.map((m) => m.price).sort((a, b) => a - b);
        const quintiles = [];
        for (let i = 1; i < 5; i++) {
          const idx = Math.floor(i * priceValues.length / 5);
          quintiles.push(priceValues[idx]);
        }
        const usageByQuintile = Array(5).fill(0);
        const countByQuintile = Array(5).fill(0);
        for (const m of merged) {
          const q = getQuintile(m.price);
          usageByQuintile[q] += m.power;
          countByQuintile[q] += 1;
        }
        const avgUsageByQuintile = usageByQuintile.map(
          (sum, i) => countByQuintile[i] ? parseFloat((sum / countByQuintile[i]).toFixed(2)) : 0
        );
        const totalPower = merged.reduce((sum, m) => sum + m.power, 0);
        const avgPower = (totalPower / merged.length).toFixed(2);
        const avgPrice = (merged.reduce((sum, m) => sum + m.price, 0) / merged.length).toFixed(2);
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
        const actualCost = merged.reduce((sum, m) => sum + m.power * m.price / 100, 0);
        const flatCost = totalPower * meanPrice / 100;
        const savings = ((flatCost - actualCost) / flatCost * 100).toFixed(1);
        const tempsWithTep8 = merged.filter((m) => m.tep8 !== null);
        const tempsWithTep5 = merged.filter((m) => m.tep5 !== null);
        const avgTep8 = tempsWithTep8.length > 0 ? (tempsWithTep8.reduce((s, m) => s + m.tep8, 0) / tempsWithTep8.length).toFixed(1) : "N/A";
        const avgTep5 = tempsWithTep5.length > 0 ? (tempsWithTep5.reduce((s, m) => s + m.tep5, 0) / tempsWithTep5.length).toFixed(1) : "N/A";
        const expensiveFifth = usageByQuintile[4];
        const expensivePercent = (expensiveFifth / totalPower * 100).toFixed(1);
        const problems = [];
        if (correlation > -0.3) problems.push(`Heikko negatiivinen korrelaatio (${correlation.toFixed(2)}). Optimointi ei toimi hyvin.`);
        if (parseFloat(expensivePercent) > 20) problems.push(`${expensivePercent}% tehosta k\xE4ytet\xE4\xE4n kalleimmassa viidenneksess\xE4 (pit\xE4isi olla <20%).`);
        if (parseFloat(savings) < 0) problems.push(`Ei s\xE4\xE4st\xF6j\xE4! Todellinen hinta on ${Math.abs(parseFloat(savings))}% korkeampi kuin tasainen k\xE4ytt\xF6.`);
        if (tempsWithTep5.length > 0) {
          const tep5Variance = tempsWithTep5.reduce((s, m) => s + (m.tep5 - avgTep5) ** 2, 0) / tempsWithTep5.length;
          if (tep5Variance > 4) problems.push(`Sis\xE4l\xE4mp\xF6 vaihtelee paljon (varianssi: ${tep5Variance.toFixed(1)}). Mukavuus k\xE4rsii.`);
        }
        const timeSeriesLabels = merged.map((m) => m.time);
        const timeSeriesPower = merged.map((m) => m.power);
        const timeSeriesPrice = merged.map((m) => m.price);
        const dailyMetrics = {};
        for (const m of merged) {
          const day = m.time.substring(0, 10);
          if (!dailyMetrics[day]) {
            dailyMetrics[day] = { powers: [], prices: [], tep8s: [], tep5s: [] };
          }
          dailyMetrics[day].powers.push(m.power);
          dailyMetrics[day].prices.push(m.price);
          if (m.tep8 !== null) dailyMetrics[day].tep8s.push(m.tep8);
          if (m.tep5 !== null) dailyMetrics[day].tep5s.push(m.tep5);
        }
        const days = Object.keys(dailyMetrics).sort();
        const dailyAvgPower = days.map((day) => {
          const powers = dailyMetrics[day].powers;
          return (powers.reduce((a, b) => a + b, 0) / powers.length).toFixed(2);
        });
        const dailyAvgPrice = days.map((day) => {
          const prices2 = dailyMetrics[day].prices;
          return (prices2.reduce((a, b) => a + b, 0) / prices2.length).toFixed(2);
        });
        const dailyCorrelation = days.map((day) => {
          const powers = dailyMetrics[day].powers;
          const prices2 = dailyMetrics[day].prices;
          const meanP = powers.reduce((a, b) => a + b, 0) / powers.length;
          const meanPr = prices2.reduce((a, b) => a + b, 0) / prices2.length;
          let num = 0, denomP = 0, denomPr = 0;
          for (let i = 0; i < powers.length; i++) {
            num += (powers[i] - meanP) * (prices2[i] - meanPr);
            denomP += (powers[i] - meanP) ** 2;
            denomPr += (prices2[i] - meanPr) ** 2;
          }
          return (num / Math.sqrt(denomP * denomPr)).toFixed(2);
        });
        const dailySavings = days.map((day) => {
          const powers = dailyMetrics[day].powers;
          const prices2 = dailyMetrics[day].prices;
          const totalP = powers.reduce((a, b) => a + b, 0);
          const meanPr = prices2.reduce((a, b) => a + b, 0) / prices2.length;
          const actualCost2 = powers.reduce((s, p, i) => s + p * prices2[i] / 100, 0);
          const flatCost2 = totalP * meanPr / 100;
          return ((flatCost2 - actualCost2) / flatCost2 * 100 || 0).toFixed(1);
        });
        const dailyTep8 = days.map((day) => {
          const temps = dailyMetrics[day].tep8s;
          return temps.length > 0 ? (temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1) : null;
        });
        const dailyTep5 = days.map((day) => {
          const temps = dailyMetrics[day].tep5s;
          return temps.length > 0 ? (temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1) : null;
        });
        const scatterData = merged.map((m) => ({ x: m.price, y: m.power }));
        const hourlyData = Array(24).fill(0).map(() => []);
        for (const m of merged) {
          hourlyData[m.hour].push(m.power);
        }
        const hourlyAvg = hourlyData.map(
          (powers) => powers.length > 0 ? powers.reduce((a, b) => a + b, 0) / powers.length : 0
        );
        const tempPriceMap = {};
        for (const m of merged) {
          if (m.tep8 === null) continue;
          const key = `${m.tep8.toFixed(1)}-${m.price.toFixed(1)}`;
          if (!tempPriceMap[key]) tempPriceMap[key] = [];
          tempPriceMap[key].push(m.power);
        }
        const data3D = Object.entries(tempPriceMap).map(([key, powers]) => {
          const [temp, price] = key.split("-");
          return {
            temp: parseFloat(temp),
            price: parseFloat(price),
            power: powers.reduce((a, b) => a + b, 0) / powers.length
          };
        });
        const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset='utf-8'>
  <meta name='viewport' content='width=device-width, initial-scale=1'>
  <title>L\xE4mp\xF6pumpun raportti</title>
  <script src='https://cdn.jsdelivr.net/npm/chart.js@4.4.0'><\/script>
  <script src='https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0'><\/script>
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
      color: #ffffff;
      min-height: 100vh;
      padding: 10px;
    }
    .container {
      width: 90vw;
      max-width: 90vw;
      margin: 0 auto;
      padding: 10px;
    }
    h1 {
      font-size: 2em;
      font-weight: 700;
      background: linear-gradient(135deg, #00d9ff 0%, #667eea 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
      text-align: center;
      margin-bottom: 10px;
    }
    h2 {
      color: #00d9ff;
      margin-top: 30px;
      margin-bottom: 15px;
      border-bottom: 2px solid rgba(0, 217, 255, 0.3);
      padding-bottom: 10px;
      font-size: 1.3em;
    }
    .subtitle {
      text-align: center;
      font-size: 0.9em;
      color: #a0aec0;
      margin-bottom: 20px;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
      margin: 20px 0;
    }
    .stat-card {
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 10px;
      padding: 15px;
      text-align: center;
      cursor: pointer;
      transition: all 0.3s ease;
    }
    .stat-card:hover {
      background: rgba(255, 255, 255, 0.1);
      border-color: #00d9ff;
      transform: translateY(-2px);
    }
    .stat-card.combined {
      text-align: left;
      grid-column: span 2;
    }
    .stat-card.combined .stat-row {
      display: flex;
      justify-content: space-between;
      margin: 6px 0;
      padding: 6px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    }
    .stat-card.combined .stat-row:last-child {
      border-bottom: none;
    }
    .stat-card.warning {
      border-color: #f5576c;
      background: rgba(245, 87, 108, 0.1);
    }
    .stat-card.success {
      border-color: #22c55e;
      background: rgba(34, 197, 94, 0.1);
    }
    .stat-value {
      font-size: 1.5em;
      font-weight: bold;
      margin: 8px 0;
      color: #00d9ff;
    }
    .stat-label {
      font-size: 0.8em;
      color: #a0aec0;
    }
    .chart-container {
      margin: 20px 0;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      padding: 15px;
      border-radius: 10px;
      cursor: pointer;
      transition: all 0.3s ease;
    }
    .chart-container:hover {
      background: rgba(255, 255, 255, 0.08);
      border-color: #00d9ff;
      transform: scale(1.01);
    }
    .problems {
      background: rgba(255, 193, 7, 0.1);
      border-left: 4px solid #ffc107;
      padding: 15px;
      margin: 20px 0;
      border-radius: 8px;
    }
    .problems h3 {
      margin-top: 0;
      color: #ffc107;
      margin-bottom: 10px;
    }
    .problems ul {
      margin: 10px 0 0 20px;
      color: #e0e0e0;
    }
    .success-box {
      background: rgba(34, 197, 94, 0.1);
      border-left: 4px solid #22c55e;
      padding: 15px;
      margin: 20px 0;
      border-radius: 8px;
    }
    .success-box h3 {
      margin-top: 0;
      color: #22c55e;
      margin-bottom: 10px;
    }
    .success-box p {
      color: #e0e0e0;
      margin: 0;
    }
    canvas {
      max-height: 350px;
    }
    .timestamp {
      text-align: center;
      color: #a0aec0;
      margin-top: 30px;
      font-size: 0.85em;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr;
      gap: 20px;
    }
    .modal {
      display: none;
      position: fixed;
      z-index: 1000;
      left: 0;
      top: 0;
      width: 100%;
      height: 100%;
      background-color: rgba(0, 0, 0, 0.95);
      overflow: auto;
    }
    .modal-content {
      position: relative;
      margin: 2% auto;
      padding: 20px;
      width: 95%;
      height: 90%;
      background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 12px;
    }
    .modal-close {
      position: absolute;
      right: 15px;
      top: 10px;
      color: #00d9ff;
      font-size: 35px;
      font-weight: bold;
      cursor: pointer;
      z-index: 1001;
    }
    .modal-close:hover {
      color: #f5576c;
    }
    .modal canvas {
      max-height: none !important;
      height: calc(100% - 60px) !important;
    }
    @media (max-width: 768px) {
      body {
        padding: 5px;
      }
      .container {
        width: 100%;
        max-width: 100%;
        padding: 8px;
      }
      h1 {
        font-size: 1.5em;
      }
      h2 {
        font-size: 1.1em;
        margin-top: 25px;
      }
      .stats {
        grid-template-columns: 1fr;
        gap: 10px;
      }
      .stat-card.combined {
        grid-column: span 1;
      }
      .stat-value {
        font-size: 1.3em;
      }
      .chart-container {
        padding: 10px;
      }
      canvas {
        max-height: 250px;
      }
      .modal-content {
        width: 98%;
        height: 95%;
        padding: 15px;
      }
      .modal-close {
        font-size: 28px;
      }
    }
    @media (min-width: 768px) {
      .grid-2 {
        grid-template-columns: 1fr 1fr;
      }
    }
    .time-range-selector {
      display: flex;
      gap: 8px;
      justify-content: center;
      margin: 15px 0;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
    }
    .time-range-selector::-webkit-scrollbar {
      display: none;
    }
    .range-btn {
      padding: 8px 16px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 20px;
      color: #a0aec0;
      cursor: pointer;
      transition: all 0.3s ease;
      white-space: nowrap;
      font-size: 0.9em;
    }
    .range-btn:hover {
      background: rgba(255, 255, 255, 0.1);
    }
    .range-btn.active {
      background: rgba(0, 217, 255, 0.2);
      border-color: #00d9ff;
      color: #00d9ff;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class='container'>
    <h1>\u26A1 L\xE4mp\xF6pumpun optimointiraportti</h1>
    <div class='time-range-selector'>
      <button class='range-btn ${range === "6h" ? "active" : ""}' data-range='6h'>6h</button>
      <button class='range-btn ${range === "24h" ? "active" : ""}' data-range='24h'>24h</button>
      <button class='range-btn ${range === "week" ? "active" : ""}' data-range='week'>Viikko</button>
      <button class='range-btn ${range === "month" ? "active" : ""}' data-range='month'>Kuukausi</button>
      <button class='range-btn ${range === "year" ? "active" : ""}' data-range='year'>Vuosi</button>
    </div>
    <div style='text-align:center; color:#a0aec0; font-size:0.95em; margin-bottom:18px;'>
      ${merged.length > 0 ? `${merged.length} pistett\xE4 (${new Date(merged[0].timeMs).toLocaleDateString("fi-FI", { day: "numeric", month: "numeric" })} \u2013 ${new Date(merged[merged.length - 1].timeMs).toLocaleDateString("fi-FI", { day: "numeric", month: "numeric", year: "numeric" })})` : "Ei dataa"}
    </div>
    <div class='stats'>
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
          <span class='stat-label'>Ulkol\xE4mp\xF6:</span>
          <span class='stat-value' style='font-size: 1.2em;'>${avgTep8}\xB0C</span>
        </div>
      </div>
      <div class='stat-card ${parseFloat(correlation) < -0.3 ? "success" : "warning"}' data-metric='correlation'>
        <div class='stat-label'>Korrelaatio (hinta \u2194 teho)</div>
        <div class='stat-value'>${correlation.toFixed(2)}</div>
        <div class='stat-label'>${parseFloat(correlation) < -0.3 ? "Hyv\xE4!" : "Heikko"}</div>
      </div>
      <div class='stat-card ${parseFloat(savings) > 0 ? "success" : "warning"}' data-metric='savings'>
        <div class='stat-label'>S\xE4\xE4st\xF6 vs tasainen k\xE4ytt\xF6</div>
        <div class='stat-value'>${savings}%</div>
      </div>
      <div class='stat-card ${parseFloat(expensivePercent) < 20 ? "success" : "warning"}' data-metric='expensive'>
        <div class='stat-label'>K\xE4ytt\xF6 kalleimmassa 20%:ssa</div>
        <div class='stat-value'>${expensivePercent}%</div>
      </div>
    </div>

    ${problems.length > 0 ? `
    <div class='problems'>
      <h3>\u26A0\uFE0F Havaitut ongelmat</h3>
      <ul>
        ${problems.map((p) => `<li>${p}</li>`).join("")}
      </ul>
    </div>` : `
    <div class='success-box'>
      <h3>\u2705 Optimointi toimii hyvin!</h3>
      <p>Ei merkitt\xE4vi\xE4 ongelmia havaittu. L\xE4mp\xF6pumppu k\xE4ytt\xE4ytyy optimaalisesti.</p>
    </div>`}

    <h2>\u{1F4CA} Aikasarja: Teho ja hinta</h2>
    <div class='chart-container'>
      <canvas id='timeSeriesChart'></canvas>
    </div>

    <h2>\u{1F4C8} K\xE4ytt\xF6 hintaviidenneksitt\xE4in</h2>
    <div class='chart-container'>
      <canvas id='quintileChart'></canvas>
    </div>

    <div class='grid-2'>
      <div>
        <h2>\u{1F550} Tuntikohtainen keskiteho</h2>
        <div class='chart-container'>
          <canvas id='hourlyChart'></canvas>
        </div>
      </div>
    </div>



    <div class='timestamp'>
      Raportti luotu: ${(/* @__PURE__ */ new Date()).toLocaleString("fi-FI")}
    </div>
  </div>

  <div id='chartModal' class='modal'>
    <div class='modal-content'>
      <span class='modal-close'>&times;</span>
      <h2 id='modalTitle' style='color:#667eea;margin-top:0;'></h2>
      <canvas id='modalCanvas' style='display:none;'></canvas>
    </div>
  </div>

  <script>
    // Smoothing-funktio
    function smoothData(data, windowSize) {
      if (windowSize <= 1) return data;
      
      const smoothed = [];
      const halfWindow = Math.floor(windowSize / 2);
      
      for (let i = 0; i < data.length; i++) {
        const start = Math.max(0, i - halfWindow);
        const end = Math.min(data.length, i + halfWindow + 1);
        const window = data.slice(start, end);
        const avg = window.reduce((sum, val) => sum + val, 0) / window.length;
        smoothed.push(avg);
      }
      
      return smoothed;
    }

    // Aikav\xE4livalitsimen toiminnallisuus
    document.querySelectorAll('.range-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        const range = this.dataset.range;
        window.location.href = '/raportti?range=' + range;
      });
    });

    // Data
    const smoothWindow = ${config.smoothWindow};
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
    };

    window.onclick = function(event) {
      if (event.target == modal) {
        closeBtn.onclick();
      }
    };

    function openChartModal(title, chartConfig) {
      modalTitle.textContent = title;
      modalCanvas.style.display = 'block';
      modal.style.display = 'block';
      if (modalChart) modalChart.destroy();
      modalChart = new Chart(modalCanvas.getContext('2d'), chartConfig);
    }

    // Stat-korttien klikkaus - n\xE4yt\xE4 historiallinen kehitys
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
                  x: { title: { display: true, text: 'P\xE4iv\xE4' }}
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
                  x: { title: { display: true, text: 'P\xE4iv\xE4' }}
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
                  x: { title: { display: true, text: 'P\xE4iv\xE4' }}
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
            title = 'S\xE4\xE4st\xF6n kehitys';
            config = {
              type: 'line',
              data: {
                labels: days,
                datasets: [{
                  label: 'S\xE4\xE4st\xF6 (%)',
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
                    title: { display: true, text: 'S\xE4\xE4st\xF6 (%)' },
                    grid: {
                      color: (context) => context.tick.value === 0 ? '#000' : 'rgba(0,0,0,0.1)'
                    }
                  },
                  x: { title: { display: true, text: 'P\xE4iv\xE4' }}
                }
              }
            };
            break;
          case 'combined':
            title = 'Keskiarvot: Hinta, Teho ja L\xE4mp\xF6tilat';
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
                    label: 'Ulkol\xE4mp\xF6 (\xB0C)',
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
                    title: { display: true, text: 'L\xE4mp\xF6tila (\xB0C)' },
                    grid: { display: false },
                    offset: true
                  },
                  x: { title: { display: true, text: 'P\xE4iv\xE4' }}
                }
              }
            };
            break;
          case 'expensive':
            // Avaa viidennekset-graafi
            openChartModal('K\xE4ytt\xF6 hintaviidenneksitt\xE4in', quintileConfig);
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
          label: 'Keskim\xE4\xE4r\xE4inen teho (W)',
          data: ${JSON.stringify(avgUsageByQuintile)},
          backgroundColor: [
            'rgba(40, 167, 69, 0.8)',   // vihre\xE4 - halvin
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
      openChartModal('K\xE4ytt\xF6 hintaviidenneksitt\xE4in', quintileConfig);
    };

    // Aikasarja (smoothattu)
    const rawTimeSeriesPower = ${JSON.stringify(timeSeriesPower)};
    const rawTimeSeriesPrice = ${JSON.stringify(timeSeriesPrice)};
    const smoothedPower = smoothData(rawTimeSeriesPower, smoothWindow);
    const smoothedPrice = smoothData(rawTimeSeriesPrice, smoothWindow);

    const timeSeriesConfig = {
      type: 'line',
      data: {
        labels: ${JSON.stringify(timeSeriesLabels)},
        datasets: [{
          label: 'Teho (W)',
          data: smoothedPower,
          borderColor: '#667eea',
          backgroundColor: 'rgba(102, 126, 234, 0.1)',
          yAxisID: 'y',
          tension: 0.3
        }, {
          label: 'Hinta (c/kWh)',
          data: smoothedPrice,
          borderColor: '#f5576c',
          backgroundColor: 'rgba(245, 87, 108, 0.1)',
          yAxisID: 'y1',
          tension: 0.3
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
        xaxis: { title: 'Ulkol\xE4mp\xF6 (\xB0C)' },
        yaxis: { title: 'Hinta (c/kWh)' },
        zaxis: { title: 'Teho (W)' }
      },
      margin: { l: 0, r: 0, b: 0, t: 0 }
    };
    Plotly.newPlot('plot3d', plot3dData, plot3dLayout);
    document.getElementById('plot3d').parentElement.onclick = function() {
      openPlotModal('3D: Ulkol\xE4mp\xF6 \xD7 Hinta \xD7 Teho', plot3dData, {
        ...plot3dLayout,
        height: null,
        autosize: true
      });
    };
  <\/script>
</body>
</html>`;
        return new Response(html, {
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      } catch (error) {
        return new Response("Error: " + error.message, {
          status: 500,
          headers: { "Content-Type": "text/plain" }
        });
      }
    }
    return new Response("Not found", { status: 404, headers: corsHeaders });
  }
};

// C:/Users/juhku/AppData/Roaming/npm/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// C:/Users/juhku/AppData/Roaming/npm/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    return Response.json(error, {
      status: 500,
      headers: { "MF-Experimental-Error-Stack": "true" }
    });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-U9S5ip/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// C:/Users/juhku/AppData/Roaming/npm/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-U9S5ip/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=worker.js.map
