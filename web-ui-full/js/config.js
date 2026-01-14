// API Configuration
// Will auto-detect: if on localhost/local network, use ESP32, otherwise use Cloudflare
const API_BASE = window.location.hostname.match(/192\.168\.|localhost/) 
    ? `http://${window.location.hostname}` 
    : 'https://telemetri-api.juhku1.workers.dev';

console.log('[CONFIG] API Base:', API_BASE);
