// API Configuration
// Auto-detect if running on ESP32 local network or hosted version
const isLocalESP32 = window.location.hostname.match(/^192\.168\.|^10\.|^172\.(1[6-9]|2[0-9]|3[01])\.|\.local$/) || 
                     window.location.hostname === 'localhost' ||
                     window.location.hostname === 'esp32.local';

const API_BASE = isLocalESP32 ? '' : 'https://telemetri-api.juhku1.workers.dev/api';

console.log('[CONFIG] Running on:', isLocalESP32 ? 'ESP32 (local)' : 'Cloudflare (hosted)');
console.log('[CONFIG] API Base:', API_BASE || 'Same origin (ESP32)');

// Show ESP32-specific UI elements
if (isLocalESP32) {
    document.addEventListener('DOMContentLoaded', () => {
        const settingsLink = document.getElementById('esp32-settings');
        if (settingsLink) {
            settingsLink.style.display = 'flex';
        }
    });
}


