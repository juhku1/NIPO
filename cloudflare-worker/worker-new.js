import { getAssetFromKV } from '@cloudflare/kv-asset-handler';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Yleiset CORS-headerit
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    // OPTIONS
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // Favicon handler
    if (url.pathname === '/favicon.ico') {
      return new Response(null, { status: 204 });
    }

    // --- API ENDPOINTIT ---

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

    // POST /api/prices - ESP32 lähettää hintadataa
    if (url.pathname === '/api/prices' && request.method === 'POST') {
      try {
        const data = await request.json();
        const prices = Array.isArray(data.prices) ? data.prices : [];

        for (const price of prices) {
          await env.DB.prepare(`
            INSERT OR REPLACE INTO prices (timestamp, price, area)
            VALUES (?, ?, ?)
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
        const result = await env.DB.prepare(`
          SELECT timestamp, price, area 
          FROM prices 
          WHERE DATE(timestamp) = ?
          ORDER BY timestamp ASC
        `).bind(date).all();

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
            VALUES (?, ?, ?, ?, ?)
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

    // GET /api/cooldown-analysis - API-versio cooldown-datasta
    if (url.pathname === '/api/cooldown-analysis' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '50');
        
        // Jos debug-parametri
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
        
        // Placeholder - todellinen analyysi raporttiworkerissa
        return new Response(JSON.stringify({
          message: 'Use raporttiworker for full analysis',
          data: [],
          count: 0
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

    // GET /api/cooldown-debug - Debug endpoint
    if (url.pathname === '/api/cooldown-debug' && request.method === 'GET') {
      try {
        const schedRes = await env.DB.prepare(`
          SELECT * FROM schedules ORDER BY start DESC LIMIT 2
        `).all();
        const telRes = await env.DB.prepare(`
          SELECT * FROM telemetry ORDER BY timestamp DESC LIMIT 10
        `).all();
        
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

    // GET /api/status - Worker status
    if (url.pathname === '/api/status' && request.method === 'GET') {
      return new Response(JSON.stringify({
        status: 'ok',
        worker: 'nipo-api',
        version: '1.0',
        timestamp: new Date().toISOString()
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- STATIC ASSETIT ---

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
