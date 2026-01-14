// NIPO Web Application - Main Logic
// Extracts from ESP32 embedded version, adapted for standalone use

// Update current time
function updateCurrentTime() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('fi-FI', { 
        hour: '2-digit', 
        minute: '2-digit',
        hour12: false 
    });
    const timeEl = document.getElementById('current-time');
    if (timeEl) timeEl.textContent = timeStr;
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
    console.log('[NIPO] Application starting...');
    console.log('[NIPO] API Base:', API_BASE);
    
    updateCurrentTime();
    setInterval(updateCurrentTime, 10000); // Update every 10s
    
    // Load initial data
    loadPrices();
    loadDeviceStatus();
    loadSchedule();
    
    // Auto-refresh every 60s
    setInterval(() => {
        loadPrices();
        loadDeviceStatus();
        loadSchedule();
    }, 60000);
});

async function loadPrices() {
    try {
        const response = await fetch(`${API_BASE}/api/prices`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        renderPriceChart(data);
    } catch (error) {
        console.error('[PRICES] Failed to load:', error);
    }
}

async function loadDeviceStatus() {
    try {
        const response = await fetch(`${API_BASE}/api/device-telemetry`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        updateDeviceStatus(data);
    } catch (error) {
        console.error('[DEVICE] Failed to load:', error);
    }
}

async function loadSchedule() {
    try {
        const response = await fetch(`${API_BASE}/api/schedule`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        updateSchedule(data);
    } catch (error) {
        console.error('[SCHEDULE] Failed to load:', error);
    }
}

function renderPriceChart(data) {
    // Price chart rendering (simplified - full version from ESP32)
    console.log('[PRICES] Rendering chart...');
    const container = document.getElementById('price-chart-container');
    if (!container) return;
    
    // Placeholder - full implementation would be extracted from ESP32
    container.innerHTML = '<div class="price-chart">Price chart rendering...</div>';
}

function updateDeviceStatus(data) {
    console.log('[DEVICE] Updating status:', data);
    // Device status update logic
}

function updateSchedule(data) {
    console.log('[SCHEDULE] Updating schedule:', data);
    // Schedule update logic
}
