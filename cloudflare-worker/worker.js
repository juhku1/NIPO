import { getAssetFromKV } from '@cloudflare/kv-asset-handler';

const ELERING_PRICE_URL = 'https://dashboard.elering.ee/api/nps/price';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Yleiset CORS-headerit
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    // OPTIONS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // Favicon
    if (url.pathname === '/favicon.ico') {
      return new Response(null, { status: 204 });
    }

    // --- API ENDPOINTS ---

    // POST /api/write - ESP32 lähettää telemetriaa
    if (url.pathname === '/api/write' && request.method === 'POST') {
      try {
        const data = await request.json();
        const timestamp = data.ts || Math.floor(Date.now() / 1000);

        const result = await env.DB.prepare(`
          INSERT INTO telemetry (
            timestamp, device_id,
            tep1, tep2, tep3, tep4, tep5, tep6, tep7, tep8, tep9,
            pwr, mode, reason,
            st1, st2, st3, st4, st5
          ) VALUES (CAST(? AS INTEGER), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

        return new Response(JSON.stringify({ success: true, inserted: result.meta.changes }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message, stack: error.stack }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/telemetry - Frontend hakee dataa
    if (url.pathname === '/api/telemetry' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '200');
        const result = await env.DB.prepare(`
          SELECT * FROM telemetry 
          ORDER BY id DESC 
          LIMIT ?
        `).bind(limit).all();

        // D1 returns REAL as string - convert to integer
        const entries = result.results.map(row => ({
          id: row.id,
          timestamp: Math.floor(parseFloat(row.timestamp)),
          tep1: row.tep1,
          tep2: row.tep2,
          tep4: row.tep4,
          tep5: row.tep5,
          tep6: row.tep6,
          tep7: row.tep7,
          tep8: row.tep8,
          tep9: row.tep9,
          st1: row.st1,
          pwr: row.pwr
        }));

        return new Response(JSON.stringify({
          entries: entries,
          meta: { total: entries.length, returned: entries.length }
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

    // POST /api/prices - ESP32 lähettää hintadataa
    if (url.pathname === '/api/prices' && request.method === 'POST') {
      try {
        const data = await request.json();
        const prices = Array.isArray(data.prices) ? data.prices : [];

        for (const price of prices) {
          await env.DB.prepare(`
            INSERT OR REPLACE INTO prices (timestamp, price, area)
            VALUES (CAST(? AS INTEGER), ?, ?)
          `).bind(
            price.timestamp,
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

    // GET /api/prices - Frontend hakee hintadataa
    if (url.pathname === '/api/prices' && request.method === 'GET') {
      try {
        const date = url.searchParams.get('date');
        if (!date) {
          return new Response(JSON.stringify({ error: 'Missing date parameter' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        
        // Convert EET date to UTC timestamp range
        // User provides EET date (e.g., "2026-01-29"), need to query UTC timestamps
        // EET = UTC+2, so subtract 2 hours from the date string to get correct UTC range
        const result = await env.DB.prepare(`
          SELECT timestamp, price, area 
          FROM prices 
          WHERE timestamp >= unixepoch(? || ' 00:00:00', '-2 hours')
            AND timestamp <= unixepoch(? || ' 23:59:59', '-2 hours')
          ORDER BY timestamp ASC
        `).bind(date, date).all();

        // D1 stores as REAL (1769644800.0) - convert string to integer
        const prices = result.results.map(row => ({
          timestamp: Math.floor(parseFloat(row.timestamp)),
          price: row.price,
          area: row.area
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

    // GET /api/elering/prices - Proxy Elering JSON API (avoids CORS in browsers)
    if (url.pathname === '/api/elering/prices' && request.method === 'GET') {
      try {
        const eleringResponse = await fetch(ELERING_PRICE_URL, {
          cf: {
            cacheTtl: 300,
            cacheEverything: true
          }
        });

        if (!eleringResponse.ok) {
          return new Response(JSON.stringify({
            error: 'Failed to fetch Elering prices',
            status: eleringResponse.status
          }), {
            status: 502,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        const data = await eleringResponse.text();

        return new Response(data, {
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=300'
          }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // POST /api/schedules - ESP32 lähettää optimoidut jaksot
    if (url.pathname === '/api/schedules' && request.method === 'POST') {
      try {
        const data = await request.json();
        const schedules = Array.isArray(data.schedules) ? data.schedules : [];
        if (schedules.length === 0) {
          return new Response(JSON.stringify({ success: true, count: 0 }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const dates = [...new Set(schedules.map(s => s.date))];
        for (const date of dates) {
          await env.DB.prepare(`DELETE FROM schedules WHERE date = ?`).bind(date).run();
        }
        for (const schedule of schedules) {
          await env.DB.prepare(`
            INSERT INTO schedules (start, end, date, duration_hours, avg_price)
            VALUES (CAST(? AS INTEGER), CAST(? AS INTEGER), ?, ?, ?)
          `).bind(
            schedule.start,
            schedule.end,
            schedule.date,
            schedule.duration_hours,
            schedule.avg_price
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

    // GET /api/schedules - Frontend hakee jaksot
    if (url.pathname === '/api/schedules' && request.method === 'GET') {
      try {
        const date = url.searchParams.get('date');
        const limit = parseInt(url.searchParams.get('limit') || '100');
        let query, bindings;
        if (date) {
          query = `SELECT id, start, end, date, duration_hours, avg_price, created_at FROM schedules WHERE date = ? ORDER BY start ASC`;
          bindings = [date];
        } else {
          query = `SELECT id, start, end, date, duration_hours, avg_price, created_at FROM schedules ORDER BY start DESC LIMIT ?`;
          bindings = [limit];
        }
        const result = await env.DB.prepare(query).bind(...bindings).all();
        
        // D1 returns REAL as string - convert to integer
        const schedules = (result.results || []).map(row => ({
          id: row.id,
          start: Math.floor(parseFloat(row.start)),
          end: Math.floor(parseFloat(row.end)),
          date: row.date,
          duration_hours: row.duration_hours,
          avg_price: row.avg_price,
          created_at: row.created_at
        }));
        
        return new Response(JSON.stringify({
          schedules: schedules,
          count: result.results?.length || 0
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

    // GET /api/cooldown-analysis - Analysoi cooldown-jaksoja
    if (url.pathname === '/api/cooldown-analysis' && request.method === 'GET') {
      try {
        const debugMode = url.searchParams.get('debug') === 'true';
        const lookbackDays = parseInt(url.searchParams.get('days') || '14');
        const afterTimestamp = Math.floor(Date.now() / 1000) - (lookbackDays * 86400);

        // Hae telemetria
        const telemetryResult = await env.DB.prepare(`
          SELECT * FROM telemetry 
          WHERE timestamp > ? 
          ORDER BY timestamp ASC
        `).bind(afterTimestamp).all();

        const telemetry = telemetryResult.results || [];

        // Tunnista cooldown-jaksot (pwr OFF ja mode != lämmitys)
        const cooldowns = [];
        let currentCooldown = null;

        for (let i = 0; i < telemetry.length; i++) {
          const row = telemetry[i];
          const isCoolingDown = row.pwr === 0 && row.mode !== 2; // 2 = lämmitystila

          if (isCoolingDown && !currentCooldown) {
            currentCooldown = { start: row, readings: [row] };
          } else if (isCoolingDown && currentCooldown) {
            currentCooldown.readings.push(row);
          } else if (!isCoolingDown && currentCooldown) {
            currentCooldown.end = telemetry[i - 1];
            cooldowns.push(currentCooldown);
            currentCooldown = null;
          }
        }

        // Laske tilastot
        const stats = cooldowns.map(cd => {
          const duration = cd.end.timestamp - cd.start.timestamp;
          const tempDrop = cd.start.tep1 - cd.end.tep1;
          return {
            start_time: new Date(cd.start.timestamp * 1000).toISOString(),
            end_time: new Date(cd.end.timestamp * 1000).toISOString(),
            duration_minutes: Math.round(duration / 60),
            temp_drop: tempDrop.toFixed(2),
            start_temp: cd.start.tep1,
            end_temp: cd.end.tep1,
            readings_count: cd.readings.length
          };
        });

        const response = {
          analysis: {
            total_cooldowns: cooldowns.length,
            avg_duration_minutes: stats.length > 0 
              ? Math.round(stats.reduce((sum, s) => sum + s.duration_minutes, 0) / stats.length)
              : 0,
            avg_temp_drop: stats.length > 0
              ? (stats.reduce((sum, s) => sum + parseFloat(s.temp_drop), 0) / stats.length).toFixed(2)
              : 0,
            lookback_days: lookbackDays,
            telemetry_points: telemetry.length
          },
          cooldowns: stats
        };

        if (debugMode) {
          response.debug = {
            raw_telemetry_sample: telemetry.slice(0, 5),
            detection_params: { pwr: 0, mode_not: 2 }
          };
        }

        return new Response(JSON.stringify(response), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /api/cooldown-debug - Debug-näkymä schedules + telemetria
    if (url.pathname === '/api/cooldown-debug' && request.method === 'GET') {
      try {
        const date = url.searchParams.get('date');
        const limit = 50;

        const schedulesResult = date
          ? await env.DB.prepare(`SELECT * FROM schedules WHERE date = ? ORDER BY start`).bind(date).all()
          : await env.DB.prepare(`SELECT * FROM schedules ORDER BY created_at DESC LIMIT ?`).bind(limit).all();

        const telemetryResult = await env.DB.prepare(`
          SELECT * FROM telemetry ORDER BY timestamp DESC LIMIT ?
        `).bind(limit).all();

        return new Response(JSON.stringify({
          schedules: schedulesResult.results || [],
          telemetry: telemetryResult.results || [],
          query: { date, limit }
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

    // --- STATIC ASSET HANDLING (esim. index.html, JS, CSS) ---
    try {
      return await getAssetFromKV(
        {
          request,
          waitUntil(promise) { return promise; },
        },
        {
          ASSET_NAMESPACE: env.__STATIC_CONTENT,
          ASSET_MANIFEST: JSON.parse(env.__STATIC_CONTENT_MANIFEST || '{}'),
        }
      );
    } catch (e) {
      return new Response('Not found: ' + e.message, { status: 404, headers: corsHeaders });
    }
  }
};
