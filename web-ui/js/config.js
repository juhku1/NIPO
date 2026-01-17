// API Configuration
// Auto-detect if running on ESP32 local network or hosted version
const isLocalESP32 = window.location.hostname.match(/^192\.168\.|^10\.|^172\.(1[6-9]|2[0-9]|3[01])\.|\.local$/) || 
                     window.location.hostname === 'localhost' ||
                     window.location.hostname === 'esp32.local';

// Current data (telemetry, prices) from local or hosted
const API_BASE = isLocalESP32 ? '/api' : 'https://telemetri-api.juhku1.workers.dev/api';

// History and schedules ALWAYS from Cloudflare (ESP32 doesn't store these)
const HISTORY_API_BASE = 'https://telemetri-api.juhku1.workers.dev/api';
const SCHEDULES_API_BASE = 'https://telemetri-api.juhku1.workers.dev/api';

console.log('[CONFIG] Running on:', isLocalESP32 ? 'ESP32 (local)' : 'Cloudflare (hosted)');
console.log('[CONFIG] Current data API:', API_BASE);
console.log('[CONFIG] History data API:', HISTORY_API_BASE);
console.log('[CONFIG] Schedules data API:', SCHEDULES_API_BASE);

