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

    return new Response('Not found', { status: 404, headers: corsHeaders });
  }
};
