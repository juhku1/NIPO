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

    // POST /write - ESP32 sends telemetry data
    if (url.pathname === '/write' && request.method === 'POST') {
      try {
        const data = await request.json();
        
        await env.DB.prepare(`
          INSERT INTO telemetry (
            timestamp, device_id,
            tep1, tep2, tep3, tep4, tep5, tep6, tep7, tep8, tep9,
            pwr, mode, reason,
            st1, st2, st3, st4, st5
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          data.ts || Date.now(),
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

        return new Response(JSON.stringify({ success: true }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // GET /telemetry - Frontend fetches data
    if (url.pathname === '/telemetry' && request.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '200');
        
        const result = await env.DB.prepare(`
          SELECT * FROM telemetry 
          ORDER BY timestamp DESC 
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

    return new Response('Not found', { status: 404, headers: corsHeaders });
  }
};
