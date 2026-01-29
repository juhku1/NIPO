import { getAssetFromKV } from '@cloudflare/kv-asset-handler';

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

    // Favicon handler
    if (url.pathname === '/favicon.ico') {
      return new Response(null, { status: 204 });
    }

    // Yhteinen funktio cooldown-datan hakuun
    async function getCooldownData(limit = 100) {
      // Hae schedules (optimointijaksot)
      const schedules = await env.DB.prepare(`
        SELECT id, date, start, end, duration_hours, avg_price
        FROM schedules
        ORDER BY start DESC
        LIMIT 500
      `).all();
      
      if (!schedules.results || schedules.results.length === 0) {
        console.log('No schedules found');
        return [];
      }

      const cooldownEvents = [];

      // Jokaiselle jaksolle
      for (const schedule of schedules.results) {
        const startTime = new Date(schedule.start).getTime() / 1000; // Unix timestamp
        const endTime = new Date(schedule.end).getTime() / 1000;
        
        // Hae telemetria jakson aikana
        const telemetry = await env.DB.prepare(`
          SELECT timestamp, pwr, tep8, tep2
          FROM telemetry
          WHERE timestamp >= ? AND timestamp <= ?
          AND pwr IS NOT NULL
          ORDER BY timestamp ASC
        `).bind(startTime, endTime).all();
        
        if (!telemetry.results || telemetry.results.length < 2) {
          continue;
        }
        
        // Etsi: 1) Ensimmäinen hetki kun pwr < 20% (kompressori sammuu)
        const pwrDown = telemetry.results.find(t => t.pwr < 20);
        if (!pwrDown) continue; // Kompressori ei sammunut
        
        // Etsi: 2) SEN JÄLKEEN ensimmäinen hetki kun pwr > 20% (kompressori käynnistyy)
        const pwrUp = telemetry.results.find(t => t.timestamp > pwrDown.timestamp && t.pwr > 20);
        if (!pwrUp) continue; // Kompressori ei käynnistynyt jakson aikana
        
        // Cooldown kesto = jakson alusta kompressorin käynnistymiseen
        const cooldownSeconds = pwrUp.timestamp - startTime;
        const cooldownHours = cooldownSeconds / 3600;
        const cooldownMinutes = cooldownSeconds / 60;
        
        // Rajaus: vähintään 20 minuuttia
        if (cooldownMinutes < 20) {
          continue;
        }
        
        // Hae lämpötilat jakson alussa ja lopussa
        const startTelemetry = telemetry.results[0];
        const endTelemetry = pwrUp;
        
        // Laske lämpötilan pudotusnopeus (°C/h)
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

    // Funktio warmup-datan hakuun
    async function getWarmupData(limit = 100) {
      // Hae schedules - HUOM: lämmitys alkaa schedule.end:stä (alennusjakson päättyminen)
      const schedules = await env.DB.prepare(`
        SELECT id, date, start, end, duration_hours, avg_price
        FROM schedules
        ORDER BY start DESC
        LIMIT 500
      `).all();
      
      if (!schedules.results || schedules.results.length === 0) {
        console.log('No schedules found');
        return [];
      }

      const warmupEvents = [];

      // Jokaiselle jaksolle
      for (const schedule of schedules.results) {
        // Warmup alkaa kun optimoitu jakso päättyy (schedule.end) ja setpoint nousee
        const warmupStartTime = new Date(schedule.end).getTime() / 1000;
        // Haetaan max 8h dataa eteenpäin
        const searchEndTime = warmupStartTime + (8 * 3600);
        
        // Hae telemetria warmup-jakson aikana
        const telemetry = await env.DB.prepare(`
          SELECT timestamp, pwr, tep8, tep2, tep9
          FROM telemetry
          WHERE timestamp >= ? AND timestamp <= ?
          AND tep2 IS NOT NULL AND tep9 IS NOT NULL
          ORDER BY timestamp ASC
        `).bind(warmupStartTime, searchEndTime).all();
        
        if (!telemetry.results || telemetry.results.length < 5) {
          continue;
        }
        
        // Aloituslämpötila ja setpoint
        const startTemp = telemetry.results[0].tep2;
        const startSetpoint = telemetry.results[0].tep9;
        
        // Validoi että tep9 todella nousee (vähintään 3°C rappu)
        const maxSetpoint = Math.max(...telemetry.results.map(t => t.tep9));
        const setpointRise = maxSetpoint - startSetpoint;
        if (setpointRise < 3) {
          console.log(`Skipping: setpoint rise only ${setpointRise.toFixed(1)}°C, need ≥3°C`);
          continue;
        }
        
        // Etsi warmup-jakson loppu: kun tep9 laskee merkittävästi (>2°C)
        // = uusi optimointijakso alkaa tai normaali käyttö palaa
        let warmupEndIndex = telemetry.results.length - 1;
        let foundSetpointDrop = false;
        
        for (let i = 1; i < telemetry.results.length; i++) {
          // Jos setpoint laskee > 2°C, warmup päättyy
          if (telemetry.results[i].tep9 < startSetpoint - 2) {
            warmupEndIndex = i - 1; // Edellinen piste oli vielä warmupissa
            foundSetpointDrop = true;
            break;
          }
        }
        
        // Jos setpoint ei laske, käytä hetkeä kun lämpötila on korkeimmillaan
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
        
        // Lämmityksen kesto
        const warmupSeconds = lastHeating.timestamp - firstHeating.timestamp;
        const warmupHours = warmupSeconds / 3600;
        const warmupMinutes = warmupSeconds / 60;
        
        // Rajaus: vähintään 10 minuuttia
        if (warmupMinutes < 10) {
          continue;
        }
        
        // Lämpötilan nousu (startTemp jo määritelty aiemmin rivillä 145)
        const endTemp = lastHeating.tep2;
        const tempRise = startTemp && endTemp ? endTemp - startTemp : null;
        
        // Lämmitysnopeus (°C/h)
        const warmupRate = tempRise && warmupHours > 0
          ? tempRise / warmupHours
          : null;
        
        // Keskiteho jakson aikana (lämmitys = pwr > 50W)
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

    // GET /api/cooldown-analysis - Analysoi lämmönpudotusajat olemassa olevasta datasta
    if (url.pathname === '/api/cooldown-analysis' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '100');
        
        // Debug mode: näytä tep9 muutokset
        if (url.searchParams.get('debug') === 'changes') {
          const telemetry = await env.DB.prepare(`
            SELECT timestamp, tep9, pwr, tep8, tep3
            FROM telemetry
            WHERE tep9 IS NOT NULL
            ORDER BY timestamp DESC
            LIMIT 500
          `).all();
          
          const results = telemetry.results.reverse();
          const changes = [];
          const tep9Values = new Set();
          
          for (let i = 1; i < results.length; i++) {
            const prev = results[i - 1];
            const curr = results[i];
            const change = curr.tep9 - prev.tep9;
            
            tep9Values.add(curr.tep9);
            
            if (Math.abs(change) >= 0.5) {
              changes.push({
                timestamp: new Date(curr.timestamp * 1000).toISOString(),
                prev_tep9: prev.tep9,
                curr_tep9: curr.tep9,
                change: change.toFixed(1),
                pwr: curr.pwr
              });
            }
          }
          
          return new Response(JSON.stringify({
            total_rows: telemetry.results.length,
            unique_tep9_values: Array.from(tep9Values).sort((a, b) => a - b),
            changes_over_0_5C: changes.length,
            first_20_changes: changes.slice(0, 20),
            last_20_changes: changes.slice(-20)
          }, null, 2), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        
        // Yksinkertainen testi: hae vain telemetria
        const telemetry = await env.DB.prepare(`
          SELECT timestamp, tep9, pwr, tep8, tep3
          FROM telemetry
          WHERE tep9 IS NOT NULL
          ORDER BY timestamp DESC
          LIMIT 100
        `).all();
        
        return new Response(JSON.stringify({
          data: [],
          count: 0,
          debug: {
            telemetry_rows: telemetry.results.length,
            sample: telemetry.results.slice(0, 3)
          },
          message: 'Debug mode - tarkista että telemetria toimii'
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
        
      } catch (error) {
        return new Response(JSON.stringify({ 
          error: error.message,
          stack: error.stack,
          name: error.name
        }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/cooldown-debug - Debug endpoint  
    if (url.pathname === '/api/cooldown-debug' && request.method === 'GET') {
      try {
        const schedRes = await env.DB.prepare(`SELECT * FROM schedules ORDER BY start DESC LIMIT 2`).all();
        const telRes = await env.DB.prepare(`SELECT * FROM telemetry ORDER BY timestamp LIMIT 10`).all();
        
        return new Response(JSON.stringify({
          schedules: schedRes.results,
          telemetry: telRes.results
        }, null, 2), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/cooldown-analysis - Analysoi lämmönpudotusajat
    if (url.pathname === '/api/cooldown-analysis' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '50');
        
        // Hae viimeisimmät optimoidut jaksot schedules-taulusta
        const schedules = await env.DB.prepare(`
          SELECT id, start, end, date, duration_hours, avg_price
          FROM schedules
          ORDER BY start DESC
          LIMIT ?
        `).bind(limit).all();

        const cooldownData = [];

        // Käy läpi jokainen jakso
        for (const schedule of schedules.results) {
          // Muunna ISO timestamp Unix timestampiksi
          const periodStart = Math.floor(new Date(schedule.start).getTime() / 1000);
          const periodEnd = Math.floor(new Date(schedule.end).getTime() / 1000);
          
          // Hae lämpötilat jakson alusta (ensimmäiset 5 min)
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
          
          // Etsi ensimmäinen lämmitys (pwr > 30) jakson päättymisen jälkeen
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
            first_heating_timestamp: new Date(heatingStart * 1000).toISOString()
          });
        }

        // Laske tilastot
        const stats = {
          total_periods: cooldownData.length,
          avg_cooldown: cooldownData.length > 0 
            ? Math.round(cooldownData.reduce((sum, d) => sum + d.cooldown_minutes, 0) / cooldownData.length)
            : 0,
          min_cooldown: cooldownData.length > 0 
            ? Math.min(...cooldownData.map(d => d.cooldown_minutes))
            : 0,
          max_cooldown: cooldownData.length > 0
            ? Math.max(...cooldownData.map(d => d.cooldown_minutes))
            : 0,
          avg_outdoor_temp: cooldownData.length > 0
            ? (cooldownData.reduce((sum, d) => sum + d.outdoor_temp_start, 0) / cooldownData.length).toFixed(1)
            : 0,
          avg_storage_temp: cooldownData.length > 0
            ? (cooldownData.reduce((sum, d) => sum + d.storage_temp_start, 0) / cooldownData.length).toFixed(1)
            : 0
        };

        return new Response(JSON.stringify({
          cooldown_data: cooldownData,
          statistics: stats
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ 
          error: error.message,
          stack: error.stack 
        }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }


    // RAPORTIT SIIRRETTY ERILLISEEN WORKERIIN: nipo-reports
    // Katso: cloudflare-worker-reports/worker.js
    // - /cooldown-raportti
    // - /warmup-raportti
    // - /raportti

    // Serve static files
    try {
      return await getAssetFromKV(
        {
          request,
          waitUntil: () => {},
        },
        {
          ASSET_NAMESPACE: env.__STATIC_CONTENT,
          ASSET_MANIFEST: {},
        }
      );
    } catch (e) {
      console.error('Asset error:', e.message);
      return new Response('Not found: ' + e.message, { status: 404, headers: corsHeaders });
    }
  }
};
