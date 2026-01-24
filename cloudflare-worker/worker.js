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

    // GET /cooldown-raportti - Cooldown-analyysiraportti
    if (url.pathname === '/cooldown-raportti' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '1000');
        
        // Hae cooldown-data suoraan (ei fetch)
        const data = await getCooldownData(limit);

        if (data.length === 0) {
          return new Response(`
            <!DOCTYPE html>
            <html><head><meta charset='utf-8'><title>Ei dataa</title></head>
            <body style='font-family:sans-serif;text-align:center;padding:50px;'>
              <h1>⚠️ Ei cooldown-dataa saatavilla</h1>
              <p>Odota että optimoituja jaksoja on suoritettu ja dataa kerätty.</p>
              <p><a href='/'>Palaa etusivulle</a></p>
            </body></html>
          `, {
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        }

        // Tilastot (muunnos h → min)
        const cooldownTimes = data.map(d => d.cooldown_duration_h * 60).filter(v => v != null);
        const outdoorTemps = data.map(d => d.outdoor_temp).filter(v => v != null);
        const storageTemps = data.map(d => d.storage_temp_start).filter(v => v != null);
        const cooldownRates = data.map(d => d.cooldown_rate_c_per_h).filter(v => v != null);

        const avgCooldown = (cooldownTimes.reduce((a, b) => a + b, 0) / cooldownTimes.length).toFixed(1);
        const minCooldown = Math.min(...cooldownTimes);
        const maxCooldown = Math.max(...cooldownTimes);
        const avgOutdoor = (outdoorTemps.reduce((a, b) => a + b, 0) / outdoorTemps.length).toFixed(1);
        const avgStorage = storageTemps.length > 0 
          ? (storageTemps.reduce((a, b) => a + b, 0) / storageTemps.length).toFixed(1)
          : 'N/A';
        const avgCooldownRate = cooldownRates.length > 0 
          ? (cooldownRates.reduce((a, b) => a + b, 0) / cooldownRates.length).toFixed(2)
          : 'N/A';

        // Korrelaatiot (Pearson)
        function correlation(x, y) {
          const n = Math.min(x.length, y.length);
          if (n === 0) return 0;
          const meanX = x.reduce((a, b) => a + b, 0) / n;
          const meanY = y.reduce((a, b) => a + b, 0) / n;
          let num = 0, denomX = 0, denomY = 0;
          for (let i = 0; i < n; i++) {
            num += (x[i] - meanX) * (y[i] - meanY);
            denomX += (x[i] - meanX) ** 2;
            denomY += (y[i] - meanY) ** 2;
          }
          return denomX === 0 || denomY === 0 ? 0 : num / Math.sqrt(denomX * denomY);
        }

        const corrOutdoorCooldown = correlation(outdoorTemps, cooldownTimes);
        const corrStorageCooldown = correlation(storageTemps, cooldownTimes);

        // Lineaarinen regressio: cooldown = a * outdoor + c
        function linearRegression(cooldowns, outdoors) {
          // Varmista että molemmat ovat samankokoisia ja ilman NaN-arvoja
          const validData = [];
          for (let i = 0; i < Math.min(cooldowns.length, outdoors.length); i++) {
            if (!isNaN(cooldowns[i]) && !isNaN(outdoors[i]) && 
                cooldowns[i] != null && outdoors[i] != null) {
              validData.push({ cooldown: cooldowns[i], outdoor: outdoors[i] });
            }
          }
          
          const n = validData.length;
          if (n < 2) return { a: '0.000', c: '0.0', r2: '0.000', rmse: '0.0' };

          // Keskiarvot
          const meanCooldown = validData.reduce((sum, d) => sum + d.cooldown, 0) / n;
          const meanOutdoor = validData.reduce((sum, d) => sum + d.outdoor, 0) / n;

          // Laskee kertoimet
          let sumXY = 0, sumXX = 0;
          for (let i = 0; i < n; i++) {
            sumXY += (validData[i].outdoor - meanOutdoor) * (validData[i].cooldown - meanCooldown);
            sumXX += (validData[i].outdoor - meanOutdoor) ** 2;
          }
          const a = sumXX === 0 ? 0 : sumXY / sumXX;
          const c = meanCooldown - a * meanOutdoor;

          // R² ja RMSE
          let ssRes = 0, ssTot = 0;
          for (let i = 0; i < n; i++) {
            const predicted = a * validData[i].outdoor + c;
            ssRes += (validData[i].cooldown - predicted) ** 2;
            ssTot += (validData[i].cooldown - meanCooldown) ** 2;
          }
          const r2 = ssTot === 0 ? 0 : 1 - (ssRes / ssTot);
          const rmse = Math.sqrt(ssRes / n);

          return { a: a.toFixed(3), c: c.toFixed(1), r2: r2.toFixed(3), rmse: rmse.toFixed(1) };
        }

        const regression = linearRegression(cooldownTimes, outdoorTemps);

        // Ongelma-analyysi
        const problems = [];
        if (data.length < 10) problems.push(`Vain ${data.length} datapistettä. Kerää vähintään 20 pistettä luotettavaa analyysiä varten.`);
        if (Math.abs(corrOutdoorCooldown) < 0.5) problems.push(`Heikko korrelaatio ulkolämpötilan kanssa (${corrOutdoorCooldown.toFixed(2)}). Mallin tarkkuus voi kärsiä.`);
        if (parseFloat(regression.r2) < 0.5) problems.push(`Matala R² (${regression.r2}). Mallin selitysaste alle 50%.`);
        if (parseFloat(regression.rmse) > 20) problems.push(`Suuri RMSE (${regression.rmse} min). Ennusteen tarkkuus ±${regression.rmse} minuuttia.`);
        if (cooldownRates.length === 0) problems.push(`Varaajan lämpötilatietoa (tep2) ei saatavilla. Jäähtymisvauhti-analyysi ei ole käytettävissä.`);

        // Ryhmittele ulkolämpötilan mukaan (5°C binit)
        const tempBins = {};
        for (const d of data) {
          if (d.outdoor_temp == null || d.cooldown_duration_h == null) continue;
          const bin = Math.floor(d.outdoor_temp / 5) * 5;
          if (!tempBins[bin]) tempBins[bin] = [];
          tempBins[bin].push(d.cooldown_duration_h * 60); // h → min
        }
        const binLabels = Object.keys(tempBins).sort((a, b) => a - b);
        const binAvgs = binLabels.map(bin => 
          (tempBins[bin].reduce((a, b) => a + b, 0) / tempBins[bin].length).toFixed(1)
        );
        const binCounts = binLabels.map(bin => tempBins[bin].length);

        // Jäähtymisvauhti lämpötiloittain (°C/h)
        const rateBins = {};
        for (const d of data) {
          if (d.outdoor_temp == null || d.cooldown_rate_c_per_h == null) continue;
          const bin = Math.floor(d.outdoor_temp / 5) * 5;
          if (!rateBins[bin]) rateBins[bin] = [];
          rateBins[bin].push(d.cooldown_rate_c_per_h);
        }
        const rateBinLabels = Object.keys(rateBins).sort((a, b) => a - b);
        const rateBinAvgs = rateBinLabels.map(bin => 
          (rateBins[bin].reduce((a, b) => a + b, 0) / rateBins[bin].length).toFixed(2)
        );

        // Aikasarja (päivittäin)
        const dailyData = {};
        for (const d of data) {
          const day = d.period_start.substring(0, 10);
          if (!dailyData[day]) dailyData[day] = [];
          if (d.cooldown_duration_h != null) dailyData[day].push(d.cooldown_duration_h * 60);
        }
        const days = Object.keys(dailyData).sort();
        const dailyAvgs = days.map(day => 
          (dailyData[day].reduce((a, b) => a + b, 0) / dailyData[day].length).toFixed(1)
        );

        // Hae yksityiskohtainen lämpötiladata jokaiselle cooldown-jaksolle
        const tempCurves = [];
        for (const period of data.slice(0, Math.min(30, data.length))) { // Max 30 jaksoa
          if (!period.pwr_down_time || !period.first_heating) continue;
          
          const startTs = Math.floor(new Date(period.pwr_down_time).getTime() / 1000);
          const endTs = Math.floor(new Date(period.first_heating).getTime() / 1000);
          
          const curveData = await env.DB.prepare(`
            SELECT 
              timestamp - ? AS elapsed_seconds,
              tep2 AS storage_temp
            FROM telemetry
            WHERE timestamp BETWEEN ? AND ?
              AND tep2 IS NOT NULL
            ORDER BY timestamp
          `).bind(startTs, startTs, endTs).all();

          if (curveData.results && curveData.results.length > 0) {
            tempCurves.push({
              date: period.period_start.substring(0, 10),
              outdoor_temp: period.outdoor_temp || 0,
              cooldown_duration: period.cooldown_duration_h * 60,
              curve: curveData.results.map(r => ({
                x: Math.round(r.elapsed_seconds / 60), // sekunnit -> minuutit
                y: parseFloat(r.storage_temp)
              }))
            });
          }
        }

        // HTML-raportti
        const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset='utf-8'>
  <meta name='viewport' content='width=device-width, initial-scale=1'>
  <title>Cooldown-analyysi</title>
  <script src='https://cdn.jsdelivr.net/npm/chart.js@4.4.0'></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
      color: #ffffff;
      min-height: 100vh;
      padding: 10px;
    }
    .container {
      max-width: 1400px;
      margin: 0 auto;
      padding: 20px;
    }
    h1 {
      font-size: 2.2em;
      font-weight: 700;
      background: linear-gradient(135deg, #00d9ff 0%, #667eea 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      text-align: center;
      margin-bottom: 10px;
    }
    h2 {
      color: #00d9ff;
      margin: 30px 0 15px 0;
      border-bottom: 2px solid rgba(0, 217, 255, 0.3);
      padding-bottom: 10px;
    }
    .subtitle {
      text-align: center;
      color: #a0aec0;
      margin-bottom: 20px;
      font-size: 0.95em;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 15px;
      margin: 25px 0;
    }
    .stat-card {
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 12px;
      padding: 20px;
      text-align: center;
      transition: all 0.3s ease;
    }
    .stat-card:hover {
      background: rgba(255, 255, 255, 0.1);
      border-color: #00d9ff;
      transform: translateY(-3px);
    }
    .stat-card.success {
      border-color: #22c55e;
      background: rgba(34, 197, 94, 0.1);
    }
    .stat-card.warning {
      border-color: #f5576c;
      background: rgba(245, 87, 108, 0.1);
    }
    .stat-value {
      font-size: 2em;
      font-weight: bold;
      color: #00d9ff;
      margin: 10px 0;
    }
    .stat-label {
      font-size: 0.85em;
      color: #a0aec0;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .stat-sub {
      font-size: 0.9em;
      color: #e0e0e0;
      margin-top: 8px;
    }
    .chart-container {
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(0, 217, 255, 0.3);
      padding: 20px;
      border-radius: 12px;
      margin: 20px 0;
    }
    canvas {
      max-height: 400px;
      cursor: pointer;
      transition: opacity 0.2s;
    }
    canvas:hover {
      opacity: 0.9;
    }
    .modal {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(0, 0, 0, 0.9);
      z-index: 1000;
      align-items: center;
      justify-content: center;
      animation: fadeIn 0.2s;
    }
    .modal.active {
      display: flex;
    }
    .modal-content {
      position: relative;
      width: 95%;
      height: 90%;
      max-width: 1400px;
      background: #1e293b;
      border-radius: 12px;
      padding: 20px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
    }
    .modal-close {
      position: absolute;
      top: 10px;
      right: 15px;
      font-size: 32px;
      color: #a0aec0;
      cursor: pointer;
      background: none;
      border: none;
      z-index: 1001;
      transition: color 0.2s;
    }
    .modal-close:hover {
      color: #00d9ff;
    }
    .modal canvas {
      max-height: calc(90vh - 80px) !important;
      cursor: default;
    }
    @keyframes fadeIn {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    .problems {
      background: rgba(255, 193, 7, 0.15);
      border-left: 4px solid #ffc107;
      padding: 20px;
      margin: 25px 0;
      border-radius: 8px;
    }
    .problems h3 {
      margin: 0 0 12px 0;
      color: #ffc107;
    }
    .problems ul {
      margin: 10px 0 0 20px;
      color: #e0e0e0;
      line-height: 1.8;
    }
    .success-box {
      background: rgba(34, 197, 94, 0.15);
      border-left: 4px solid #22c55e;
      padding: 20px;
      margin: 25px 0;
      border-radius: 8px;
    }
    .success-box h3 {
      margin: 0 0 10px 0;
      color: #22c55e;
    }
    .formula {
      background: rgba(102, 126, 234, 0.1);
      border: 1px solid rgba(102, 126, 234, 0.3);
      padding: 15px;
      border-radius: 8px;
      margin: 15px 0;
      font-family: 'Courier New', monospace;
      text-align: center;
      color: #667eea;
      font-size: 1.1em;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr;
      gap: 20px;
    }
    @media (min-width: 768px) {
      .grid-2 { grid-template-columns: 1fr 1fr; }
    }
    .info-btn {
      position: fixed;
      bottom: 20px;
      right: 20px;
      width: 60px;
      height: 60px;
      border-radius: 50%;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      border: none;
      color: white;
      font-size: 28px;
      cursor: pointer;
      box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4);
      z-index: 999;
      transition: all 0.3s;
    }
    .info-btn:hover {
      transform: scale(1.1);
      box-shadow: 0 6px 20px rgba(102, 126, 234, 0.6);
    }
    .info-modal {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(0, 0, 0, 0.9);
      z-index: 1000;
      align-items: center;
      justify-content: center;
    }
    .info-modal.active {
      display: flex;
    }
    .info-content {
      background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
      border: 1px solid rgba(0, 217, 255, 0.3);
      border-radius: 12px;
      padding: 30px;
      max-width: 700px;
      max-height: 90vh;
      overflow-y: auto;
      color: #ffffff;
      position: relative;
    }
    .info-content h3 {
      color: #00d9ff;
      margin-top: 20px;
      margin-bottom: 10px;
      font-size: 1.2em;
    }
    .info-content h3:first-of-type {
      margin-top: 0;
    }
    .info-content p, .info-content li {
      color: #e0e0e0;
      line-height: 1.6;
      margin-bottom: 10px;
    }
    .info-content ul {
      margin-left: 20px;
    }
    .info-content code {
      background: rgba(102, 126, 234, 0.2);
      padding: 2px 6px;
      border-radius: 4px;
      font-family: 'Courier New', monospace;
      color: #667eea;
    }
    .info-close {
      position: absolute;
      top: 15px;
      right: 20px;
      font-size: 32px;
      color: #a0aec0;
      cursor: pointer;
      background: none;
      border: none;
      transition: color 0.2s;
    }
    .info-close:hover {
      color: #00d9ff;
    }
    .timestamp {
      text-align: center;
      color: #a0aec0;
      margin-top: 40px;
      font-size: 0.85em;
    }
  </style>
</head>
<body>
  <div class='container'>
    <h1>❄️ Cooldown-analyysi</h1>
    <div class='subtitle'>
      Lämmönpudotusvaiheen kesto optimoiduissa jaksoissa
      <br>${data.length} datapistettä
      ${data.length > 0 ? `(${new Date(data[data.length-1].cooldown_start).toLocaleDateString('fi-FI')} – ${new Date(data[0].cooldown_start).toLocaleDateString('fi-FI')})` : ''}
    </div>

    <div class='stats'>
      <div class='stat-card'>
        <div class='stat-label'>Keskimääräinen cooldown</div>
        <div class='stat-value'>${avgCooldown} min</div>
        <div class='stat-sub'>${minCooldown} – ${maxCooldown} min</div>
      </div>
      <div class='stat-card'>
        <div class='stat-label'>Ulkolämpötila (ka)</div>
        <div class='stat-value'>${avgOutdoor}°C</div>
      </div>
      <div class='stat-card'>
        <div class='stat-label'>Varaajan lämpötila (ka)</div>
        <div class='stat-value'>${avgStorage !== 'N/A' ? avgStorage + '°C' : avgStorage}</div>
      </div>
      <div class='stat-card'>
        <div class='stat-label'>Jäähtymisvauhti (ka)</div>
        <div class='stat-value'>${avgCooldownRate !== 'N/A' ? avgCooldownRate + '°C/h' : avgCooldownRate}</div>
        <div class='stat-sub'>Varaajan lämpötilan lasku</div>
      </div>
      <div class='stat-card ${Math.abs(corrOutdoorCooldown) > 0.7 ? 'success' : 'warning'}' title='Pearson-korrelaatio. Mittaa lineaarista yhteyttä. Arvo -1 tai 1 = vahva yhteys, 0 = ei yhteyttä. |r| > 0.7 = vahva, 0.5-0.7 = kohtalainen, < 0.5 = heikko.'>
        <div class='stat-label'>Korrelaatio: Outdoor ↔ Cooldown</div>
        <div class='stat-value'>${corrOutdoorCooldown.toFixed(2)}</div>
        <div class='stat-sub'>${Math.abs(corrOutdoorCooldown) > 0.7 ? 'Vahva yhteys' : 'Heikohko yhteys'}</div>
      </div>
      <div class='stat-card ${Math.abs(corrStorageCooldown) > 0.5 ? 'success' : 'warning'}' title='Pearson-korrelaatio varaajan lämpötilan ja cooldown-ajan välillä.'>
        <div class='stat-label'>Korrelaatio: Storage ↔ Cooldown</div>
        <div class='stat-value'>${corrStorageCooldown.toFixed(2)}</div>
      </div>
      <div class='stat-card ${parseFloat(regression.r2) > 0.7 ? 'success' : 'warning'}' title='R² = Selitysaste. Kuinka hyvin malli ennustaa dataa. 1.0 = täydellinen, 0.7+ = hyvä, 0.5-0.7 = kohtalainen, <0.5 = heikko. Mittaa mallin tarkkuutta.'>
        <div class='stat-label'>R² Score (malli)</div>
        <div class='stat-value'>${regression.r2}</div>
        <div class='stat-sub'>Selitysaste ${(parseFloat(regression.r2) * 100).toFixed(0)}%</div>
      </div>
      <div class='stat-card ${parseFloat(regression.rmse) < 15 ? 'success' : 'warning'}' title='RMSE = Root Mean Square Error. Keskimääräinen virhe ennusteessa minuuteissa. <15 min = hyvä, 15-25 min = kohtalainen, >25 min = heikko. Pienempi on parempi!'>
        <div class='stat-label'>RMSE (virhe)</div>
        <div class='stat-value'>±${regression.rmse} min</div>
        <div class='stat-sub'>Ennusteen tarkkuus</div>
      </div>
    </div>

    ${problems.length > 0 ? `
    <div class='problems'>
      <h3>⚠️ Huomioitavaa</h3>
      <ul>${problems.map(p => `<li>${p}</li>`).join('')}</ul>
    </div>` : `
    <div class='success-box'>
      <h3>✅ Data on hyvälaatuista!</h3>
      <p>Riittävästi datapisteitä ja vahvat korrelaatiot. Malli on luotettava.</p>
    </div>`}

    <h2>📐 Ennustemalli</h2>
    <div class='formula'>
      cooldown (min) = ${regression.a} × outdoor_temp + ${regression.c}
    </div>
    <p style='text-align:center; color:#a0aec0; margin-top:10px;'>
      Esimerkki: ulkolämpötila -15°C → ${(parseFloat(regression.a) * -15 + parseFloat(regression.c)).toFixed(1)} min
    </p>

    <h2>📊 Ulkolämpötila vs Cooldown-kesto</h2>
    <div class='chart-container'>
      <canvas id='scatterChart'></canvas>
    </div>

    <h2>❄️ Jäähtymisvauhti (°C/h) eri lämpötiloissa</h2>
    <div class='chart-container'>
      <canvas id='cooldownRateChart'></canvas>
    </div>

    ${tempCurves.length > 0 ? `
    <h2>🌡️ Lämpötilakäyrät cooldown-jaksoista</h2>
    <div class='chart-container'>
      <div style='margin-bottom: 15px;'>
        <div style='display: flex; align-items: center; gap: 15px; margin-bottom: 15px;'>
          <button id='playBtn' style='background: #667eea; color: white; border: none; padding: 10px 20px; border-radius: 6px; cursor: pointer; font-size: 1em;'>▶ Play</button>
          <input type='range' id='daySlider' min='0' max='${tempCurves.length - 1}' value='0' style='flex: 1; height: 8px; border-radius: 4px; background: rgba(255,255,255,0.2); outline: none; cursor: pointer;'>
          <span id='currentDay' style='min-width: 280px; color: #a0aec0; font-size: 0.95em;'>Päivä: ${tempCurves[0].date}, Ulkolämpö: ${tempCurves[0].outdoor_temp.toFixed(1)}°C</span>
        </div>
        <div style='color: #a0aec0; font-size: 0.85em;'>
          <strong>Värikoodaus:</strong> 
          <span style='color: #0066ff'>■</span> Kylmä (&lt;-10°C) 
          <span style='color: #66b3ff'>■</span> Viileä (-10...0°C) 
          <span style='color: #ff9933'>■</span> Lämmin (0...+5°C) 
          <span style='color: #ff0000'>■</span> Kuuma (&gt;+5°C)
        </div>
      </div>
      <canvas id='tempCurvesChart' style='max-height: 520px !important;'></canvas>
    </div>
    ` : ''}

    <div class='timestamp'>
      Raportti luotu: ${new Date().toLocaleString('fi-FI')}
    </div>
  </div>

  <script>
    const scatterData = ${JSON.stringify(data.map(d => ({ x: d.outdoor_temp, y: d.cooldown_duration_h * 60 })).filter(d => d.x != null && d.y != null))};
    
    // Scatter plot
    new Chart(document.getElementById('scatterChart'), {
      type: 'scatter',
      data: {
        datasets: [{
          label: 'Cooldown-kesto',
          data: scatterData,
          backgroundColor: 'rgba(0, 217, 255, 0.6)',
          borderColor: '#00d9ff',
          pointRadius: 5,
          pointHoverRadius: 8
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { 
            title: { display: true, text: 'Ulkolämpötila (°C)', color: '#a0aec0' },
            grid: { color: 'rgba(255,255,255,0.1)' },
            ticks: { color: '#a0aec0' }
          },
          y: { 
            title: { display: true, text: 'Cooldown-kesto (min)', color: '#a0aec0' },
            beginAtZero: true,
            grid: { color: 'rgba(255,255,255,0.1)' },
            ticks: { color: '#a0aec0' }
          }
        },
        plugins: {
          legend: { labels: { color: '#a0aec0' } }
        }
      }
    });

    // Cooldown rate (°C/h) by temperature
    new Chart(document.getElementById('cooldownRateChart'), {
      type: 'bar',
      data: {
        labels: ${JSON.stringify(rateBinLabels.map(t => t + '°C'))},
        datasets: [{
          label: 'Jäähtymisvauhti (°C/h)',
          data: ${JSON.stringify(rateBinAvgs)},
          backgroundColor: 'rgba(16, 185, 129, 0.8)',
          borderColor: '#10b981',
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { 
            title: { display: true, text: 'Ulkolämpötila', color: '#a0aec0' },
            grid: { color: 'rgba(255,255,255,0.1)' },
            ticks: { color: '#a0aec0' }
          },
          y: { 
            beginAtZero: true,
            title: { display: true, text: 'Jäähtymisvauhti (°C/h)', color: '#a0aec0' },
            grid: { color: 'rgba(255,255,255,0.1)' },
            ticks: { color: '#a0aec0' }
          }
        },
        plugins: {
          legend: { labels: { color: '#a0aec0' } },
          tooltip: {
            callbacks: {
              label: function(context) {
                return context.dataset.label + ': ' + context.parsed.y.toFixed(2) + ' °C/h';
              }
            }
          }
        }
      }
    });

    // Lämpötilakäyrät cooldown-jaksoista
    const tempCurvesData = ${JSON.stringify(tempCurves)};
    
    if (tempCurvesData.length > 0) {
      function getTempColor(temp) {
        if (temp < -10) return '#0066ff';      // tummansininen
        if (temp < 0) return '#66b3ff';        // vaaleansininen
        if (temp < 5) return '#ff9933';        // oranssi
        return '#ff0000';                      // punainen
      }

      let currentDayIndex = 0;
      let playInterval = null;
      let tempCurvesChart = null;

      function createTempCurvesChart() {
        const canvas = document.getElementById('tempCurvesChart');
        if (!canvas) return;

        const datasets = tempCurvesData.map((period, index) => ({
          label: period.date + ' (' + period.outdoor_temp.toFixed(1) + '°C)',
          data: period.curve,
          borderColor: getTempColor(period.outdoor_temp),
          backgroundColor: 'transparent',
          borderWidth: index === currentDayIndex ? 3 : 1,
          pointRadius: 0,
          tension: 0.3,
          borderDash: index === currentDayIndex ? [] : [5, 5],
          opacity: index === currentDayIndex ? 1.0 : 0.3
        }));

        const config = {
          type: 'line',
          data: { datasets },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              x: {
                type: 'linear',
                title: { display: true, text: 'Aika cooldown-jakson alusta (min)', color: '#a0aec0' },
                grid: { color: 'rgba(255,255,255,0.1)' },
                ticks: { color: '#a0aec0' }
              },
              y: {
                title: { display: true, text: 'Varaajan lämpötila (°C)', color: '#a0aec0' },
                grid: { color: 'rgba(255,255,255,0.1)' },
                ticks: { color: '#a0aec0' }
              }
            },
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: {
                  label: function(context) {
                    const period = tempCurvesData[context.datasetIndex];
                    return period.date + ': ' + context.parsed.y.toFixed(1) + '°C (' + period.outdoor_temp.toFixed(1) + '°C ulkona)';
                  }
                }
              }
            },
            elements: {
              line: {
                borderJoinStyle: 'round'
              }
            }
          }
        };

        if (tempCurvesChart) tempCurvesChart.destroy();
        tempCurvesChart = new Chart(canvas, config);
      }

      function updateHighlight(index) {
        currentDayIndex = index;
        const period = tempCurvesData[index];
        document.getElementById('currentDay').textContent = 
          'Päivä: ' + period.date + ', Ulkolämpö: ' + period.outdoor_temp.toFixed(1) + '°C, Kesto: ' + period.cooldown_duration.toFixed(0) + ' min';
        
        // Päivitä datasettien tyylit
        tempCurvesChart.data.datasets.forEach((dataset, i) => {
          dataset.borderWidth = i === index ? 3 : 1;
          dataset.borderDash = i === index ? [] : [5, 5];
        });
        
        // Päivitä opacity CSS:llä (Chart.js ei tue opacity suoraan)
        const ctx = tempCurvesChart.ctx;
        tempCurvesChart.update('none'); // Ei animaatiota
      }

      // Luo graafi
      createTempCurvesChart();

      // Slider event
      const slider = document.getElementById('daySlider');
      if (slider) {
        slider.addEventListener('input', (e) => {
          updateHighlight(parseInt(e.target.value));
        });
      }

      // Play-nappi
      const playBtn = document.getElementById('playBtn');
      if (playBtn) {
        playBtn.addEventListener('click', () => {
          if (playInterval) {
            clearInterval(playInterval);
            playInterval = null;
            playBtn.textContent = '▶ Play';
          } else {
            playBtn.textContent = '⏸ Pause';
            playInterval = setInterval(() => {
              currentDayIndex = (currentDayIndex + 1) % tempCurvesData.length;
              slider.value = currentDayIndex;
              updateHighlight(currentDayIndex);
            }, 1000); // 1 sekunti per päivä
          }
        });
      }

      // Ei modal-click handleria - slider tarvitaan käyttöön
    }
  </script>

  <!-- Modal for enlarged charts -->
  <div id="chartModal" class="modal">
    <div class="modal-content">
      <button class="modal-close" onclick="closeChartModal()">&times;</button>
      <canvas id="modalCanvas"></canvas>
    </div>
  </div>

  <!-- Info button -->
  <button class="info-btn" onclick="openInfoModal()" title="Käyttöohjeet">ℹ️</button>

  <!-- Info modal -->
  <div id="infoModal" class="info-modal">
    <div class="info-content">
      <button class="info-close" onclick="closeInfoModal()">&times;</button>
      <h2 style="color: #00d9ff; margin-bottom: 20px;">📖 Cooldown-raportin käyttöohjeet</h2>
      
      <h3>📊 Mitä raportti näyttää?</h3>
      <p>Tämä raportti analysoi lämpöpumpun <strong>cooldown-jaksoja</strong> - aikaa, jonka kompressori voi pysyä sammutettuna optimoidun lämmityksen jälkeen ennen kuin seuraava lämmitys on tarpeen.</p>
      
      <h3>📈 Graafit ja niiden lukeminen</h3>
      <ul>
        <li><strong>Ulkolämpötila vs Cooldown-kesto:</strong> Pisteparvi näyttää suoraan yhteyden. Mitä kylmempi ulkona, sitä pidempi cooldown (varaaja pysyy lämpimänä).</li>
        <li><strong>Jäähtymisvauhti:</strong> Kuinka nopeasti varaajan lämpötila laskee eri ulkolämpötiloissa (°C/h).</li>
        <li><strong>Lämpötilakäyrät:</strong> Yksittäisten päivien cooldown-jaksojen varaajan lämpötilan kehitys. Käytä slideria vertaillaksesi eri päiviä.</li>
      </ul>
      <p><em>💡 Vinkki: Klikkaa mitä tahansa graafia avataksesi sen koko näytön kokoisena!</em></p>
      
      <h3>🎚️ Slider-ohjaus</h3>
      <p>Lämpötilakäyrät-graafissa voit:</p>
      <ul>
        <li><strong>Slider:</strong> Siirrä nuolia valitaksesi yksittäinen päivä korostettavaksi</li>
        <li><strong>Play-nappi:</strong> Käynnistä automaattinen animaatio, joka käy kaikki päivät läpi</li>
        <li>Korostettu käyrä näkyy paksummalla viivalla, muut katkoviivalla</li>
      </ul>
      
      <h3>🔢 Tilastot ja mittarit</h3>
      <ul>
        <li><strong>Korrelaatio:</strong> Mittaa muuttujien välistä yhteyttä. -1 = vahva käänteinen yhteys (kylmempi → pidempi cooldown). Hyvä: |r| > 0.7</li>
        <li><strong>R²:</strong> Mallin selitysaste (0-1). Kertoo kuinka hyvin malli ennustaa. Hyvä: > 0.7 eli 70%</li>
        <li><strong>RMSE:</strong> Ennusteen keskimääräinen virhe minuuteissa. Mitä pienempi, sen parempi. Hyvä: < 15 min</li>
      </ul>
      
      <h3>📐 Ennustemallin käyttö optimoinnissa</h3>
      <p>Raportti laskee kaavan:</p>
      <code>cooldown (min) = a × outdoor_temp + c</code>
      
      <p><strong>Miten käyttää ESP32-sovelluksessa?</strong></p>
      <ul>
        <li>Kopioi kaavan kertoimet (a ja c) ESP32:n koodiin</li>
        <li>Laske ennustettu cooldown-aika: <code>float cooldown = a * outdoor_temp + c;</code></li>
        <li><strong>Optimointiesimerkki:</strong> Jos seuraava kallis hintapiikki alkaa 70 min päästä ja ennustettu cooldown on 80 min → aloita lämmitys nyt, jotta cooldown osuu kalliiseen jaksoon!</li>
        <li>Kaava päivittyy automaattisesti kun lisää dataa kertyy → mallin tarkkuus paranee</li>
      </ul>
      
      <h3>⚙️ Lisäasetukset</h3>
      <p>Voit muuttaa haettavien jaksojen määrää URL-parametrilla:</p>
      <code>/cooldown-raportti?limit=2000</code>
      <p>Oletuksena: 1000 viimeisintä jaksoa</p>
      
      <h3>🎨 Värikoodaus</h3>
      <p>Lämpötilakäyrissä väri kertoo ulkolämpötilan:</p>
      <ul>
        <li>🔵 Sininen: Kylmä (< -10°C)</li>
        <li>🔷 Vaaleansininen: Viileä (-10...0°C)</li>
        <li>🟠 Oranssi: Lämmin (0...+5°C)</li>
        <li>🔴 Punainen: Kuuma (> +5°C)</li>
      </ul>
    </div>
  </div>

  <script>
    // Chart zoom modal functionality
    let currentChartInstance = null;

    function openChartModal(chartId) {
      const sourceCanvas = document.getElementById(chartId);
      const modal = document.getElementById('chartModal');
      const modalCanvas = document.getElementById('modalCanvas');
      
      // Clone the chart configuration and recreate in modal
      const sourceChart = Chart.getChart(chartId);
      if (!sourceChart) return;

      modal.classList.add('active');
      document.body.style.overflow = 'hidden';

      // Destroy previous modal chart if exists
      if (currentChartInstance) {
        currentChartInstance.destroy();
      }

      // Deep clone the chart config properly
      const sourceConfig = sourceChart.config;
      const config = {
        type: sourceConfig.type,
        data: {
          labels: sourceConfig.data.labels ? [...sourceConfig.data.labels] : undefined,
          datasets: sourceConfig.data.datasets.map(ds => ({
            ...ds,
            data: [...ds.data]
          }))
        },
        options: JSON.parse(JSON.stringify(sourceConfig.options || {}))
      };
      
      // Create new chart in modal
      currentChartInstance = new Chart(modalCanvas, config);
    }

    function closeChartModal() {
      const modal = document.getElementById('chartModal');
      modal.classList.remove('active');
      document.body.style.overflow = 'auto';
      
      if (currentChartInstance) {
        currentChartInstance.destroy();
        currentChartInstance = null;
      }
    }

    // Close modal on ESC key
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeChartModal();
    });

    // Close modal on backdrop click
    document.getElementById('chartModal').addEventListener('click', (e) => {
      if (e.target.id === 'chartModal') closeChartModal();
    });

    // Info modal functions
    function openInfoModal() {
      document.getElementById('infoModal').classList.add('active');
      document.body.style.overflow = 'hidden';
    }

    function closeInfoModal() {
      document.getElementById('infoModal').classList.remove('active');
      document.body.style.overflow = 'auto';
    }

    // Close info modal on ESC
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeInfoModal();
    });

    // Close info modal on backdrop click
    document.getElementById('infoModal').addEventListener('click', (e) => {
      if (e.target.id === 'infoModal') closeInfoModal();
    });

    // Add click handlers to all chart canvases
    ['scatterChart', 'cooldownRateChart'].forEach(chartId => {
      const chartElement = document.getElementById(chartId);
      if (chartElement) {
        chartElement.addEventListener('click', () => openChartModal(chartId));
        chartElement.style.cursor = 'pointer';
      }
    });
  </script>
</body>
</html>`;

        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });

      } catch (error) {
        return new Response('Error: ' + error.message + '\n\n' + error.stack, { 
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    }

    // GET /warmup-raportti - Lämmitysanalyysi
    if (url.pathname === '/warmup-raportti' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '1000');
        
        // Hae warmup-data
        const data = await getWarmupData(limit);

        if (data.length === 0) {
          return new Response(`
            <!DOCTYPE html>
            <html><head><meta charset='utf-8'><title>Ei dataa</title></head>
            <body style='font-family:sans-serif;text-align:center;padding:50px;'>
              <h1>⚠️ Ei lämmitys-dataa saatavilla</h1>
              <p>Odota että optimoituja jaksoja on suoritettu ja dataa kerätty.</p>
              <p><a href='/'>Palaa etusivulle</a></p>
            </body></html>
          `, {
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        }

        // Tilastot
        const warmupTimes = data.map(d => d.warmup_duration_h * 60).filter(v => v != null);
        const outdoorTemps = data.map(d => d.outdoor_temp).filter(v => v != null);
        const startTemps = data.map(d => d.storage_temp_start).filter(v => v != null);
        const tempRises = data.map(d => d.temp_rise).filter(v => v != null);
        const warmupRates = data.map(d => d.warmup_rate_c_per_h).filter(v => v != null);
        const powers = data.map(d => d.avg_power).filter(v => v != null);

        const avgWarmup = (warmupTimes.reduce((a, b) => a + b, 0) / warmupTimes.length).toFixed(1);
        const minWarmup = Math.min(...warmupTimes).toFixed(1);
        const maxWarmup = Math.max(...warmupTimes).toFixed(1);
        const avgOutdoor = (outdoorTemps.reduce((a, b) => a + b, 0) / outdoorTemps.length).toFixed(1);
        const avgTempRise = tempRises.length > 0 
          ? (tempRises.reduce((a, b) => a + b, 0) / tempRises.length).toFixed(1)
          : 'N/A';
        const avgWarmupRate = warmupRates.length > 0 
          ? (warmupRates.reduce((a, b) => a + b, 0) / warmupRates.length).toFixed(2)
          : 'N/A';
        const avgPower = powers.length > 0
          ? (powers.reduce((a, b) => a + b, 0) / powers.length).toFixed(0)
          : 'N/A';

        // Korrelaatiot (Pearson)
        function correlation(x, y) {
          const n = Math.min(x.length, y.length);
          if (n === 0) return 0;
          const meanX = x.reduce((a, b) => a + b, 0) / n;
          const meanY = y.reduce((a, b) => a + b, 0) / n;
          let num = 0, denomX = 0, denomY = 0;
          for (let i = 0; i < n; i++) {
            num += (x[i] - meanX) * (y[i] - meanY);
            denomX += (x[i] - meanX) ** 2;
            denomY += (y[i] - meanY) ** 2;
          }
          return denomX === 0 || denomY === 0 ? 0 : num / Math.sqrt(denomX * denomY);
        }

        const corrOutdoorWarmup = correlation(outdoorTemps, warmupTimes);
        const corrPowerRate = correlation(powers, warmupRates);

        // Lineaarinen regressio
        function linearRegression(y, x) {
          const validData = [];
          for (let i = 0; i < Math.min(y.length, x.length); i++) {
            if (!isNaN(y[i]) && !isNaN(x[i]) && y[i] != null && x[i] != null) {
              validData.push({ y: y[i], x: x[i] });
            }
          }
          
          const n = validData.length;
          if (n < 2) return { a: '0.000', c: '0.0', r2: '0.000', rmse: '0.0' };

          const meanY = validData.reduce((sum, d) => sum + d.y, 0) / n;
          const meanX = validData.reduce((sum, d) => sum + d.x, 0) / n;

          let sumXY = 0, sumXX = 0;
          for (let i = 0; i < n; i++) {
            sumXY += (validData[i].x - meanX) * (validData[i].y - meanY);
            sumXX += (validData[i].x - meanX) ** 2;
          }
          const a = sumXX === 0 ? 0 : sumXY / sumXX;
          const c = meanY - a * meanX;

          // R² ja RMSE
          let ssRes = 0, ssTot = 0;
          for (let i = 0; i < n; i++) {
            const predicted = a * validData[i].x + c;
            ssRes += (validData[i].y - predicted) ** 2;
            ssTot += (validData[i].y - meanY) ** 2;
          }
          const r2 = ssTot === 0 ? 0 : 1 - (ssRes / ssTot);
          const rmse = Math.sqrt(ssRes / n);

          return { a: a.toFixed(3), c: c.toFixed(1), r2: r2.toFixed(3), rmse: rmse.toFixed(1) };
        }

        const regression = linearRegression(warmupTimes, outdoorTemps);

        // Ongelma-analyysi
        const problems = [];
        if (data.length < 10) problems.push(`Vain ${data.length} datapistettä. Kerää vähintään 20 pistettä luotettavaa analyysiä varten.`);
        if (Math.abs(corrOutdoorWarmup) < 0.3) problems.push(`Heikko korrelaatio ulkolämpötilan kanssa (${corrOutdoorWarmup.toFixed(2)}). Mallin tarkkuus voi kärsiä.`);
        if (parseFloat(regression.r2) < 0.5) problems.push(`Matala R² (${regression.r2}). Mallin selitysaste alle 50%.`);
        if (parseFloat(regression.rmse) > 20) problems.push(`Suuri RMSE (${regression.rmse} min). Ennusteen tarkkuus ±${regression.rmse} minuuttia.`);
        if (warmupRates.length === 0) problems.push(`Varaajan lämpötilatietoa (tep2) ei saatavilla. Lämmitysnopeus-analyysi ei ole käytettävissä.`);

        // Ryhmittele päivittäin
        const dailyData = {};
        for (const d of data) {
          const day = d.period_start.substring(0, 10);
          if (!dailyData[day]) dailyData[day] = [];
          dailyData[day].push(d.warmup_duration_h * 60);
        }
        const days = Object.keys(dailyData).sort();
        const dailyAvgs = days.map(day => 
          (dailyData[day].reduce((a, b) => a + b, 0) / dailyData[day].length).toFixed(1)
        );

        // Hae yksityiskohtainen lämpötiladata jokaiselle lämmitykselle
        const tempCurves = [];
        for (const period of data.slice(0, Math.min(30, data.length))) {
          if (!period.heating_start || !period.heating_end) continue;
          
          // Aloita 30 min ennen warmup-jaksoa, jotta tep9:n nousu näkyy
          const preStartTime = 30 * 60; // 30 min sekunteina
          const startTs = Math.floor(new Date(period.heating_start).getTime() / 1000) - preStartTime;
          const endTs = Math.floor(new Date(period.heating_end).getTime() / 1000);
          const referenceTs = Math.floor(new Date(period.heating_start).getTime() / 1000); // Nolla-hetki
          
          const curveData = await env.DB.prepare(`
            SELECT 
              timestamp - ? AS elapsed_seconds,
              tep2 AS storage_temp,
              tep9 AS setpoint
            FROM telemetry
            WHERE timestamp BETWEEN ? AND ?
              AND tep2 IS NOT NULL
            ORDER BY timestamp
          `).bind(referenceTs, startTs, endTs).all();

          if (curveData.results && curveData.results.length > 0) {
            tempCurves.push({
              date: period.period_start.substring(0, 10),
              outdoor_temp: period.outdoor_temp || 0,
              warmup_duration: period.warmup_duration_h * 60,
              curve: curveData.results.map(r => ({
                x: Math.round(r.elapsed_seconds / 60), // sekunnit -> minuutit
                y: parseFloat(r.storage_temp)
              })),
              setpointCurve: curveData.results.map(r => ({
                x: Math.round(r.elapsed_seconds / 60),
                y: r.setpoint != null ? parseFloat(r.setpoint) : null
              })).filter(p => p.y != null) // Poista null-arvot
            });
          }
        }

        // HTML-raportti
        const html = `<!DOCTYPE html>
<html lang='fi'>
<head>
  <meta charset='UTF-8'>
  <meta name='viewport' content='width=device-width, initial-scale=1.0'>
  <title>🔥 Lämmitysraportti - Warmup-analyysi</title>
  <script src='https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js'></script>
  <script src='https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0/dist/chartjs-adapter-date-fns.bundle.min.js'></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { 
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
      color: #e0e0e0;
      padding: 20px;
      min-height: 100vh;
    }
    .container { 
      max-width: 1400px; 
      margin: 0 auto; 
      background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
      border: 1px solid rgba(0, 217, 255, 0.2);
      border-radius: 16px; 
      box-shadow: 0 20px 60px rgba(0,0,0,0.5); 
      padding: 40px; 
    }
    h1 { 
      color: #00d9ff; 
      margin-bottom: 10px; 
      font-size: 2.5em; 
      text-align: center;
      text-shadow: 0 0 20px rgba(0, 217, 255, 0.5);
    }
    .subtitle { 
      text-align: center; 
      color: #a0aec0; 
      margin-bottom: 30px; 
      font-size: 1.1em; 
    }
    .info-btn { 
      position: fixed; top: 20px; right: 20px; width: 50px; height: 50px; 
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white; border: none; border-radius: 50%; 
      font-size: 24px; cursor: pointer; 
      box-shadow: 0 6px 20px rgba(102, 126, 234, 0.6);
      z-index: 1000; transition: all 0.3s;
    }
    .info-btn:hover { transform: scale(1.1); box-shadow: 0 8px 30px rgba(102, 126, 234, 0.8); }
    .problems { 
      background: rgba(255, 193, 7, 0.15);
      border-left: 4px solid #ffc107; 
      padding: 20px; 
      margin: 25px 0; 
      border-radius: 8px; 
    }
    .problems h3 { margin: 0 0 12px 0; color: #ffc107; }
    .problems ul { margin: 10px 0 0 20px; color: #e0e0e0; line-height: 1.8; }
    .stats { 
      display: grid; 
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); 
      gap: 20px; 
      margin: 30px 0; 
    }
    .stat-card { 
      background: linear-gradient(135deg, rgba(102, 126, 234, 0.2) 0%, rgba(118, 75, 162, 0.2) 100%);
      border: 1px solid rgba(102, 126, 234, 0.3);
      padding: 20px; 
      border-radius: 12px; 
      text-align: center;
      transition: all 0.3s;
    }
    .stat-card:hover {
      transform: translateY(-5px);
      box-shadow: 0 8px 24px rgba(102, 126, 234, 0.4);
      border-color: rgba(102, 126, 234, 0.6);
    }
    .stat-label { font-size: 0.9em; color: #a0aec0; margin-bottom: 8px; }
    .stat-value { font-size: 2em; font-weight: bold; color: #00d9ff; margin: 10px 0; }
    .stat-sub { font-size: 0.85em; color: #718096; margin-top: 5px; }
    .chart-container { 
      background: rgba(30, 41, 59, 0.6);
      border: 1px solid rgba(102, 126, 234, 0.3);
      padding: 30px; 
      border-radius: 12px; 
      margin: 30px 0; 
      cursor: pointer; 
      transition: all 0.3s; 
    }
    .chart-container:hover { 
      transform: translateY(-5px); 
      box-shadow: 0 8px 24px rgba(102, 126, 234, 0.4);
      border-color: rgba(102, 126, 234, 0.6);
    }
    .chart-container h2 { color: #00d9ff; margin-bottom: 20px; font-size: 1.5em; }
    .chart-wrapper { position: relative; height: 400px; max-height: 400px; }
    .temp-curves-wrapper { position: relative; height: 520px; }
    canvas { max-height: 400px; cursor: pointer; transition: opacity 0.2s; }
    canvas:hover { opacity: 0.9; }
    .regression { 
      background: rgba(59, 130, 246, 0.15);
      border-left: 4px solid #3b82f6;
      padding: 20px; 
      border-radius: 12px; 
      margin: 30px 0; 
    }
    .regression h3 { color: #60a5fa; margin-bottom: 15px; }
    .regression .formula { 
      font-family: 'Courier New', monospace; 
      font-size: 1.2em; 
      background: rgba(30, 41, 59, 0.6);
      color: #00d9ff;
      padding: 15px; 
      border-radius: 8px; 
      margin: 15px 0; 
      text-align: center; 
    }
    .regression .metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 15px; margin-top: 15px; }
    .regression .metric { 
      background: rgba(30, 41, 59, 0.6);
      border: 1px solid rgba(102, 126, 234, 0.2);
      padding: 15px; 
      border-radius: 8px; 
      text-align: center; 
    }
    .regression .metric .label { font-size: 0.9em; color: #a0aec0; }
    .regression .metric .value { font-size: 1.8em; font-weight: bold; color: #60a5fa; margin-top: 5px; }
    .modal { 
      display: none; 
      position: fixed; 
      top: 0; 
      left: 0; 
      width: 100%; 
      height: 100%; 
      background: rgba(0, 0, 0, 0.9); 
      z-index: 1000; 
      align-items: center; 
      justify-content: center;
      animation: fadeIn 0.2s;
    }
    .modal.active { display: flex; }
    .modal-content { 
      position: relative; 
      width: 95%; 
      height: 90%; 
      max-width: 1400px;
      background: #1e293b; 
      border-radius: 12px; 
      padding: 20px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
    }
    .modal-close { 
      position: absolute; 
      top: 10px; 
      right: 15px; 
      font-size: 32px; 
      color: #a0aec0; 
      cursor: pointer;
      background: none;
      border: none;
      z-index: 1001;
      transition: color 0.2s;
    }
    .modal-close:hover { color: #00d9ff; }
    .modal canvas { max-height: calc(90vh - 80px) !important; cursor: default; }
    @keyframes fadeIn {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    .slider-container { 
      margin-top: 20px; 
      padding: 20px; 
      background: rgba(30, 41, 59, 0.6);
      border: 1px solid rgba(102, 126, 234, 0.2);
      border-radius: 8px; 
    }
    .slider-controls { display: flex; align-items: center; gap: 15px; margin-bottom: 15px; }
    .slider-controls input[type='range'] { flex: 1; }
    .play-btn { 
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white; 
      border: none; 
      padding: 10px 20px; 
      border-radius: 8px; 
      cursor: pointer; 
      font-size: 1em;
      transition: all 0.3s;
    }
    .play-btn:hover { transform: scale(1.05); box-shadow: 0 4px 12px rgba(102, 126, 234, 0.6); }
    .slider-label { font-weight: bold; color: #00d9ff; min-width: 200px; }
    .info-modal .modal-content { overflow-y: auto; padding: 40px; }
    .info-modal h2 { color: #764ba2; margin: 30px 0 15px 0; }
    .info-modal h3 { color: #667eea; margin: 20px 0 10px 0; }
    .info-modal p, .info-modal li { line-height: 1.6; margin-bottom: 10px; }
    .info-modal code { background: #f5f5f5; padding: 2px 6px; border-radius: 4px; font-family: 'Courier New', monospace; }
  </style>
</head>
<body>
  <button class='info-btn' onclick='showInfo()'>ℹ️</button>
  <div class='container'>
    <h1>🔥 Lämmitysraportti</h1>
    <p class='subtitle'>Varaajan lämmitysnopeus ja tehokkuusanalyysi</p>
    
    ${problems.length > 0 ? `
    <div class='problems'>
      <h3>⚠️ Havaitut ongelmat ja huomiot</h3>
      <ul>
        ${problems.map(p => `<li>${p}</li>`).join('')}
      </ul>
    </div>
    ` : ''}

    <div class='stats'>
      <div class='stat-box'>
        <div class='label'>Keskimääräinen lämmitysaika</div>
        <div class='value'>${avgWarmup}</div>
        <div class='unit'>minuuttia</div>
      </div>
      <div class='stat-box'>
        <div class='label'>Lyhin / Pisin</div>
        <div class='value'>${minWarmup} / ${maxWarmup}</div>
        <div class='unit'>minuuttia</div>
      </div>
      <div class='stat-box'>
        <div class='label'>Lämpötilan nousu</div>
        <div class='value'>${avgTempRise}</div>
        <div class='unit'>°C keskimäärin</div>
      </div>
      <div class='stat-box'>
        <div class='label'>Lämmitysnopeus</div>
        <div class='value'>${avgWarmupRate}</div>
        <div class='unit'>°C/h</div>
      </div>
      <div class='stat-box'>
        <div class='label'>Keskimääräinen teho</div>
        <div class='value'>${avgPower}</div>
        <div class='unit'>W</div>
      </div>
      <div class='stat-box'>
        <div class='label'>Ulkolämpötila</div>
        <div class='value'>${avgOutdoor}</div>
        <div class='unit'>°C keskimäärin</div>
      </div>
    </div>

    <div class='regression'>
      <h3>📈 Ennustemalli</h3>
      <div class='formula'>lämmitysaika (min) = ${regression.a} × ulkolämpötila + ${regression.c}</div>
      <p style='text-align:center; color:#666; margin-top:10px;'>
        Esimerkki: -10°C ulkona → ${(parseFloat(regression.a) * -10 + parseFloat(regression.c)).toFixed(1)} min lämmitysaika
      </p>
      <div class='metrics'>
        <div class='metric'>
          <div class='label'>Korrelaatio</div>
          <div class='value'>${corrOutdoorWarmup.toFixed(2)}</div>
        </div>
        <div class='metric'>
          <div class='label'>R² (selitysaste)</div>
          <div class='value'>${regression.r2}</div>
        </div>
        <div class='metric'>
          <div class='label'>RMSE (tarkkuus)</div>
          <div class='value'>±${regression.rmse} min</div>
        </div>
      </div>
    </div>

    <div class='chart-container' onclick='openModal("scatterChart")'>
      <h2>📊 Ulkolämpötila vs. Lämmitysaika</h2>
      <div class='chart-wrapper'>
        <canvas id='scatterChart'></canvas>
      </div>
    </div>

    ${warmupRates.length > 0 ? `
    <div class='chart-container' onclick='openModal("rateChart")'>
      <h2>⚡ Lämmitysnopeus lämpötilan mukaan</h2>
      <div class='chart-wrapper'>
        <canvas id='rateChart'></canvas>
      </div>
    </div>
    ` : ''}

    ${powers.length > 0 ? `
    <div class='chart-container' onclick='openModal("powerChart")'>
      <h2>🔌 Teho vs. Lämmitysnopeus</h2>
      <div class='chart-wrapper'>
        <canvas id='powerChart'></canvas>
      </div>
    </div>
    ` : ''}

    ${tempCurves.length > 0 ? `
    <div class='chart-container'>
      <h2>🌡️ Lämpötilakäyrät (${tempCurves.length} päivää)</h2>
      <div class='temp-curves-wrapper'>
        <canvas id='tempCurvesChart'></canvas>
      </div>
      <div class='slider-container'>
        <div class='slider-controls'>
          <button class='play-btn' onclick='togglePlay()'>▶️ Toista</button>
          <input type='range' id='daySlider' min='0' max='${tempCurves.length - 1}' value='0' 
                 oninput='updateTempCurve(parseInt(this.value))'>
          <span class='slider-label' id='sliderLabel'>${tempCurves[0].date} (ulkona ${tempCurves[0].outdoor_temp.toFixed(1)}°C)</span>
        </div>
      </div>
    </div>
    ` : ''}

  </div>

  <div id='chartModal' class='modal' onclick='closeModal(event)'>
    <span class='modal-close' onclick='closeModal(event)'>&times;</span>
    <div class='modal-content' onclick='event.stopPropagation()'>
      <canvas id='modalCanvas'></canvas>
    </div>
  </div>

  <div id='infoModal' class='modal info-modal' onclick='closeInfoModal(event)'>
    <span class='modal-close' onclick='closeInfoModal(event)'>&times;</span>
    <div class='modal-content' onclick='event.stopPropagation()'>
      <h1>ℹ️ Lämmitysraportin käyttöohje</h1>
      
      <h2>📊 Graafien tulkinta</h2>
      <h3>Ulkolämpötila vs. Lämmitysaika</h3>
      <p>Hajontakuvio näyttää kuinka ulkolämpötila vaikuttaa lämmitysaikaan. Yleensä kylmemmällä säällä lämmitys kestää pidempään, koska lämpöpumpun COP (lämpökerroin) heikkenee.</p>
      
      <h3>Lämmitysnopeus lämpötilan mukaan</h3>
      <p>Tämä kaavio näyttää kuinka nopeasti varaaja lämpenee eri ulkolämpötiloissa. Yksikkö on °C/h (astetta celsiusta tunnissa).</p>
      
      <h3>Teho vs. Lämmitysnopeus</h3>
      <p>Korrelaatio kompressorin tehon ja lämmitysnopeuden välillä. Suurempi teho johtaa nopeampaan lämpenemiseen.</p>
      
      <h2>🌡️ Lämpötilakäyrät</h2>
      <p>Lämpötilakäyrät näyttävät varaajan lämpötilan (tep2) kehityksen lämmityksen aikana.</p>
      <ul>
        <li><strong>Slider:</strong> Liukusäätimellä voit vaihtaa päivää ja nähdä yksittäisen lämmitysjakson</li>
        <li><strong>▶️ Toista:</strong> Animoi lämpötilakäyrät automaattisesti</li>
        <li><strong>Värikoodaus:</strong> Viileä sininen (-10°C) → Lämmin punainen (+10°C)</li>
        <li><strong>Klikkaa graafia:</strong> Avaa suurennettuna (paitsi lämpötilakäyrät, joissa slider tarvitaan)</li>
      </ul>

      <h2>📈 Ennustemalli</h2>
      <p>Lineaarinen regressiomalli ennustaa lämmitysaikaa ulkolämpötilan perusteella:</p>
      <code>lämmitysaika = a × ulkolämpötila + c</code>
      <p>Missä:</p>
      <ul>
        <li><strong>a:</strong> Kulmakerroin (negatiivinen = kylmemmällä kestää kauemmin)</li>
        <li><strong>c:</strong> Vakiotermi (peruslämmitysaika)</li>
      </ul>

      <h3>Mallin tarkkuus</h3>
      <ul>
        <li><strong>Korrelaatio (-1...+1):</strong> Kuinka vahvasti ulkolämpötila ja lämmitysaika korreloivat</li>
        <li><strong>R² (0...1):</strong> Mallin selitysaste. R²=0.8 tarkoittaa että 80% vaihtelusta selittyy mallilla</li>
        <li><strong>RMSE:</strong> Root Mean Square Error. Kertoo ennusteen keskimääräisen virheen (±minuutteina)</li>
      </ul>

      <h2>🎯 ESP32:n käyttö</h2>
      <p>ESP32 voi hyödyntää tätä mallia optimoimaan ajastuksia:</p>
      <ol>
        <li>Lue ulkolämpötila (tep8)</li>
        <li>Laske tarvittava lämmitysaika kaavalla</li>
        <li>Aseta optimointijakson kesto vastaavaksi</li>
        <li>Huomioi varaajan alku- ja tavoitelämpötila</li>
      </ol>

      <h2>❓ Yleisiä kysymyksiä</h2>
      <h3>Miksi dataa on vähän?</h3>
      <p>Raportti näyttää vain ne optimointijaksot, joissa lämpöpumppu todella lämmitti (pwr > 100W). Odota muutama päivä lisää dataa varten.</p>
      
      <h3>Miksi korrelaatio on heikko?</h3>
      <p>Lämmitysaikaan vaikuttavat monet tekijät: alkulämpötila, tavoitelämpötila, kompressorin teho, defrost-jaksot. Pelkkä ulkolämpötila ei selitä kaikkea.</p>
      
      <h3>Mikä on hyvä R²-arvo?</h3>
      <p>R² > 0.7 on hyvä, R² > 0.5 riittävä. Jos R² < 0.3, malli ei ole luotettava.</p>

      <button onclick='closeInfoModal(event)' style='margin-top:30px; padding:15px 40px; font-size:1.2em; background:#667eea; color:white; border:none; border-radius:8px; cursor:pointer;'>Sulje</button>
    </div>
  </div>

  <script>
    const data = ${JSON.stringify(data)};
    const tempCurves = ${JSON.stringify(tempCurves)};
    
    let currentDayIndex = 0;
    let playInterval = null;

    // Scatter chart: outdoor temp vs warmup time
    const scatterCtx = document.getElementById('scatterChart');
    if (scatterCtx) {
      new Chart(scatterCtx, {
        type: 'scatter',
        data: {
          datasets: [{
            label: 'Lämmitysajat',
            data: data.map(d => ({ x: d.outdoor_temp, y: d.warmup_duration_h * 60 })),
            backgroundColor: 'rgba(102, 126, 234, 0.6)',
            borderColor: 'rgba(102, 126, 234, 1)',
            borderWidth: 2,
            pointRadius: 6
          }, {
            label: 'Regressiosuora',
            data: [
              { x: Math.min(...data.map(d => d.outdoor_temp)), 
                y: ${parseFloat(regression.a)} * Math.min(...data.map(d => d.outdoor_temp)) + ${parseFloat(regression.c)} },
              { x: Math.max(...data.map(d => d.outdoor_temp)), 
                y: ${parseFloat(regression.a)} * Math.max(...data.map(d => d.outdoor_temp)) + ${parseFloat(regression.c)} }
            ],
            type: 'line',
            borderColor: 'rgba(255, 99, 132, 0.8)',
            borderWidth: 3,
            borderDash: [5, 5],
            pointRadius: 0,
            fill: false
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            title: { display: true, text: 'Ulkolämpötilan vaikutus lämmitysaikaan', font: { size: 16 } },
            legend: { display: true }
          },
          scales: {
            x: { title: { display: true, text: 'Ulkolämpötila (°C)' } },
            y: { title: { display: true, text: 'Lämmitysaika (min)' }, beginAtZero: false }
          }
        }
      });
    }

    // Rate chart (warmup rate by temperature bins)
    const rateCtx = document.getElementById('rateChart');
    if (rateCtx && data.filter(d => d.warmup_rate_c_per_h != null).length > 0) {
      const bins = {};
      data.filter(d => d.warmup_rate_c_per_h != null).forEach(d => {
        const temp = d.outdoor_temp || 0;
        const bin = Math.floor(temp / 5) * 5;
        if (!bins[bin]) bins[bin] = [];
        bins[bin].push(d.warmup_rate_c_per_h);
      });
      
      const binLabels = Object.keys(bins).sort((a, b) => parseFloat(a) - parseFloat(b));
      const binAvgs = binLabels.map(b => bins[b].reduce((a, c) => a + c, 0) / bins[b].length);

      new Chart(rateCtx, {
        type: 'bar',
        data: {
          labels: binLabels.map(b => \`\${b}°C...\${parseFloat(b) + 5}°C\`),
          datasets: [{
            label: 'Lämmitysnopeus (°C/h)',
            data: binAvgs,
            backgroundColor: 'rgba(118, 75, 162, 0.6)',
            borderColor: 'rgba(118, 75, 162, 1)',
            borderWidth: 2
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            title: { display: true, text: 'Keskimääräinen lämmitysnopeus ulkolämpötilan mukaan', font: { size: 16 } },
            legend: { display: false }
          },
          scales: {
            x: { title: { display: true, text: 'Ulkolämpötila' } },
            y: { title: { display: true, text: 'Lämmitysnopeus (°C/h)' }, beginAtZero: true }
          }
        }
      });
    }

    // Power chart
    const powerCtx = document.getElementById('powerChart');
    if (powerCtx && data.filter(d => d.avg_power != null && d.warmup_rate_c_per_h != null).length > 0) {
      new Chart(powerCtx, {
        type: 'scatter',
        data: {
          datasets: [{
            label: 'Teho vs. Lämmitysnopeus',
            data: data.filter(d => d.avg_power != null && d.warmup_rate_c_per_h != null)
                      .map(d => ({ x: d.avg_power, y: d.warmup_rate_c_per_h })),
            backgroundColor: 'rgba(76, 175, 80, 0.6)',
            borderColor: 'rgba(76, 175, 80, 1)',
            borderWidth: 2,
            pointRadius: 6
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            title: { display: true, text: 'Kompressorin teho vs. lämmitysnopeus', font: { size: 16 } },
            legend: { display: false }
          },
          scales: {
            x: { title: { display: true, text: 'Keskiteho (W)' } },
            y: { title: { display: true, text: 'Lämmitysnopeus (°C/h)' }, beginAtZero: true }
          }
        }
      });
    }

    // Temperature curves chart
    let tempCurvesChart = null;
    const tempCurvesCtx = document.getElementById('tempCurvesChart');
    if (tempCurvesCtx && tempCurves.length > 0) {
      function getTempColor(temp) {
        const normalized = Math.max(-10, Math.min(10, temp));
        const ratio = (normalized + 10) / 20;
        const r = Math.round(ratio * 255);
        const b = Math.round((1 - ratio) * 255);
        return \`rgba(\${r}, 100, \${b}, 0.8)\`;
      }

      const allDatasets = tempCurves.map((curve, idx) => ({
        label: \`\${curve.date} (\${curve.outdoor_temp.toFixed(1)}°C, \${curve.warmup_duration.toFixed(0)} min)\`,
        data: curve.curve,
        borderColor: getTempColor(curve.outdoor_temp),
        backgroundColor: 'transparent',
        borderWidth: idx === 0 ? 3 : 0.5,
        pointRadius: idx === 0 ? 3 : 0,
        tension: 0.1,
        hidden: idx !== 0,
        order: 1
      }));

      // Lisää setpoint-dataset jokaiselle käyrälle
      tempCurves.forEach((curve, idx) => {
        if (curve.setpointCurve && curve.setpointCurve.length > 0) {
          allDatasets.push({
            label: \`Setpoint (tep9)\`,
            data: curve.setpointCurve,
            borderColor: 'rgba(255, 165, 0, 0.9)',
            backgroundColor: 'transparent',
            borderWidth: idx === 0 ? 3 : 0.5,
            borderDash: [8, 4],
            pointRadius: 0,
            tension: 0,
            hidden: idx !== 0,
            order: 0
          });
        }
      });

      tempCurvesChart = new Chart(tempCurvesCtx, {
        type: 'line',
        data: { datasets: allDatasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'nearest', intersect: false },
          plugins: {
            title: { display: true, text: 'Varaajan lämpötilakehitys lämmityksen aikana', font: { size: 16 } },
            legend: { display: false },
            tooltip: {
              callbacks: {
                title: (items) => {
                  if (items.length > 0) {
                    const datasetIndex = items[0].datasetIndex;
                    return tempCurves[datasetIndex].date;
                  }
                  return '';
                }
              }
            }
          },
          scales: {
            x: { 
              type: 'linear',
              title: { display: true, text: 'Aika (min, 0 = lämmitys alkaa)' },
              min: -30
            },
            y: { 
              title: { display: true, text: 'Varaajan lämpötila (°C)' },
              beginAtZero: false
            }
          }
        }
      });
    }

    function updateTempCurve(index) {
      if (!tempCurvesChart || !tempCurves[index]) return;
      currentDayIndex = index;
      
      const numCurves = tempCurves.length;
      tempCurvesChart.data.datasets.forEach((ds, i) => {
        // Ensimmäiset numCurves datasettia ovat lämpötilakäyriä
        if (i < numCurves) {
          ds.borderWidth = i === index ? 3 : 0.5;
          ds.pointRadius = i === index ? 3 : 0;
          ds.hidden = i !== index;
        } 
        // Loput ovat setpoint-viivoja
        else {
          const setpointIndex = i - numCurves;
          ds.borderWidth = setpointIndex === index ? 2 : 0;
          ds.hidden = setpointIndex !== index;
        }
      });
      tempCurvesChart.update();
      
      const curve = tempCurves[index];
      const avgSetpoint = curve.setpointCurve && curve.setpointCurve.length > 0
        ? (curve.setpointCurve.reduce((sum, p) => sum + p.y, 0) / curve.setpointCurve.length).toFixed(1)
        : null;
      const setpointText = avgSetpoint ? \`, setpoint ~\${avgSetpoint}°C\` : '';
      document.getElementById('sliderLabel').textContent = 
        \`\${curve.date} (ulkona \${curve.outdoor_temp.toFixed(1)}°C, lämmitys \${curve.warmup_duration.toFixed(0)} min\${setpointText})\`;
    }

    function togglePlay() {
      if (playInterval) {
        clearInterval(playInterval);
        playInterval = null;
        document.querySelector('.play-btn').textContent = '▶️ Toista';
      } else {
        document.querySelector('.play-btn').textContent = '⏸️ Pysäytä';
        playInterval = setInterval(() => {
          currentDayIndex = (currentDayIndex + 1) % tempCurves.length;
          document.getElementById('daySlider').value = currentDayIndex;
          updateTempCurve(currentDayIndex);
        }, 1000);
      }
    }

    function openModal(chartId) {
      if (chartId === 'tempCurvesChart') return; // Slider needs to stay
      
      const sourceCanvas = document.getElementById(chartId);
      if (!sourceCanvas) return;
      
      const sourceChart = Chart.getChart(sourceCanvas);
      if (!sourceChart) return;

      const modal = document.getElementById('chartModal');
      const modalCanvas = document.getElementById('modalCanvas');
      modal.classList.add('active');

      const clonedConfig = {
        type: sourceChart.config.type,
        data: {
          labels: sourceChart.config.data.labels,
          datasets: sourceChart.config.data.datasets.map(ds => ({
            ...ds,
            data: Array.isArray(ds.data) ? [...ds.data] : ds.data
          }))
        },
        options: JSON.parse(JSON.stringify(sourceChart.config.options))
      };

      if (window.modalChartInstance) {
        window.modalChartInstance.destroy();
      }
      window.modalChartInstance = new Chart(modalCanvas, clonedConfig);
    }

    function closeModal(event) {
      if (event.target.id === 'chartModal' || event.target.classList.contains('modal-close')) {
        document.getElementById('chartModal').classList.remove('active');
        if (window.modalChartInstance) {
          window.modalChartInstance.destroy();
          window.modalChartInstance = null;
        }
      }
    }

    function showInfo() {
      document.getElementById('infoModal').classList.add('active');
    }

    function closeInfoModal(event) {
      if (event.target.id === 'infoModal' || event.target.classList.contains('modal-close') || 
          event.target.tagName === 'BUTTON') {
        document.getElementById('infoModal').classList.remove('active');
      }
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeModal({ target: { id: 'chartModal' } });
        closeInfoModal({ target: { id: 'infoModal' } });
      }
    });
  </script>
</body>
</html>`;

        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });

      } catch (error) {
        return new Response('Error: ' + error.message + '\n\n' + error.stack, { 
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    }

    // GET /raportti - Raporttisivu
    if (url.pathname === '/raportti' && request.method === 'GET') {
      try {
        // Aikaväli URL-parametrista (default: 24h)
        const range = url.searchParams.get('range') || '24h';
        const rangeConfig = {
          '6h':    { hours: 6,    smoothWindow: 1,  label: '6 tuntia' },
          '24h':   { hours: 24,   smoothWindow: 2,  label: '24 tuntia' },
          'week':  { hours: 168,  smoothWindow: 6,  label: 'Viikko' },
          'month': { hours: 720,  smoothWindow: 12, label: 'Kuukausi' },
          'year':  { hours: 8760, smoothWindow: 24, label: 'Vuosi' }
        };
        const config = rangeConfig[range] || rangeConfig['24h'];
        const startTimestamp = Math.floor(Date.now() / 1000) - (config.hours * 3600);
        
        // Hae telemetria ja hinnat D1:stä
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
    <h1>⚡ Lämpöpumpun optimointiraportti</h1>
    <div class='time-range-selector'>
      <button class='range-btn ${range === '6h' ? 'active' : ''}' data-range='6h'>6h</button>
      <button class='range-btn ${range === '24h' ? 'active' : ''}' data-range='24h'>24h</button>
      <button class='range-btn ${range === 'week' ? 'active' : ''}' data-range='week'>Viikko</button>
      <button class='range-btn ${range === 'month' ? 'active' : ''}' data-range='month'>Kuukausi</button>
      <button class='range-btn ${range === 'year' ? 'active' : ''}' data-range='year'>Vuosi</button>
    </div>
    <div style='text-align:center; color:#a0aec0; font-size:0.95em; margin-bottom:18px;'>
      ${merged.length > 0 ? `${merged.length} pistettä (${new Date(merged[0].timeMs).toLocaleDateString('fi-FI', {day: 'numeric', month: 'numeric'})} – ${new Date(merged[merged.length-1].timeMs).toLocaleDateString('fi-FI', {day: 'numeric', month: 'numeric', year: 'numeric'})})` : 'Ei dataa'}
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
        <h2>🕐 Tuntikohtainen keskiteho</h2>
        <div class='chart-container'>
          <canvas id='hourlyChart'></canvas>
        </div>
      </div>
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

    // Aikavälivalitsimen toiminnallisuus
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

    // Serve static files from /static directory
    try {
      // Import getAssetFromKV from kv-asset-handler
      const { getAssetFromKV } = await import('@cloudflare/kv-asset-handler');
      
      return await getAssetFromKV(
        {
          request,
          waitUntil(promise) { return promise; },
        },
        {
          ASSET_NAMESPACE: env.__STATIC_CONTENT,
          ASSET_MANIFEST: env.__STATIC_CONTENT_MANIFEST,
        }
      );
    } catch (e) {
      // If the asset is not found, return 404
      return new Response('Not found', { status: 404, headers: corsHeaders });
    }
  }
};
