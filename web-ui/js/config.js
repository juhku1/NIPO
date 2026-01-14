// Configuration
const CONFIG = {
    WORKER_URL: 'https://telemetri-api.juhku1.workers.dev',
    HISTORY_LIMIT: 200,
    REFRESH_INTERVAL: 30000, // 30 seconds
    CHART_MAX_POINTS: 500
};

// Load config from localStorage
function loadConfig() {
    const saved = localStorage.getItem('nipo-config');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            Object.assign(CONFIG, parsed);
        } catch (e) {
            console.error('Failed to load config:', e);
        }
    }
}

// Save config to localStorage
function saveConfig() {
    localStorage.setItem('nipo-config', JSON.stringify(CONFIG));
}

// Initialize
loadConfig();
