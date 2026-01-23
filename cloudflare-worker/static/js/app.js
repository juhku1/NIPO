// Hae viimeisimmän viikon data Cloudflare D1:stä
async function fetchD1WeekData() {
    const today = new Date();
    const days = [];
    for (let i = 0; i < 7; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        days.push(d.toISOString().slice(0, 10));
    }
    const allPrices = [];
    const allSchedules = [];
    for (const date of days) {
        try {
            const pricesResp = await fetch(`https://telemetri-api.juhku1.workers.dev/api/prices?date=${date}`);
            const pricesData = await pricesResp.json();
            if (Array.isArray(pricesData.prices)) {
                allPrices.push({ date, prices: pricesData.prices });
            }
        } catch (e) { console.warn('Hintojen haku epäonnistui', date, e); }
        try {
            const schedResp = await fetch(`https://telemetri-api.juhku1.workers.dev/api/schedules?date=${date}`);
            const schedData = await schedResp.json();
            if (Array.isArray(schedData.schedules)) {
                allSchedules.push({ date, schedules: schedData.schedules });
            }
        } catch (e) { console.warn('Aikataulujen haku epäonnistui', date, e); }
    }
    console.log('Viikon hinnat:', allPrices);
    console.log('Viikon optimoinnit:', allSchedules);
    alert('Viikon data ladattu (katso konsoli)');
}

document.addEventListener('DOMContentLoaded', () => {
    const d1Btn = document.getElementById('fetch-d1-week-btn');
    if (d1Btn) {
        d1Btn.addEventListener('click', fetchD1WeekData);
    }
});
// NIPO Dashboard - Full telemetry, prices, and schedules visualization
// API_BASE määritelty config.js-tiedostossa

let priceChart = null;
let historyChart = null;
let latestTelemetry = null;
let currentPrices = []; // Store prices for history chart
let currentSchedules = []; // Store schedules for history chart
let priceDate = new Date(); // Current date for price chart

// Job step status tracking
let jobStepStatus = {
    settings: 'pending',    // pending, success, error
    prices: 'pending',
    optimize: 'pending',
    upload: 'pending'
};

// Date navigation state
let selectedDate = new Date(); // Current selected date for optimization view

// Load saved preferences from localStorage
const savedPrefs = JSON.parse(localStorage.getItem('nipo_chart_prefs') || '{}');
let currentTimeRange = savedPrefs.timeRange || 24; // Default 24 hours
let hiddenDatasets = savedPrefs.hiddenDatasets || []; // Array of hidden dataset labels

// Tab state
let currentTab = 0;

// Telemetry visibility settings
const defaultVisibleFields = ['tep1', 'tep2', 'tep4', 'tep8', 'tep9', 'pwr', 'st1'];
let visibleTelemetryFields = JSON.parse(localStorage.getItem('nipo_visible_fields') || JSON.stringify(defaultVisibleFields));

// Save preferences to localStorage
function savePreferences() {
    localStorage.setItem('nipo_chart_prefs', JSON.stringify({
        timeRange: currentTimeRange,
        hiddenDatasets: hiddenDatasets,
        hideZeros: document.getElementById('hide-zeros')?.checked ?? true,
        selectedDate: selectedDate.toISOString(),
        currentTab: currentTab
    }));
    // Data source preference is saved separately
}

// Data source helpers
function getPreferredDataSource() {
    return localStorage.getItem('nipo_data_source') || 'cloudflare';
}

// Helper: fetch telemetry with fallback logic
async function fetchTelemetryWithFallback() {
    const primary = getPreferredDataSource();
    const secondary = primary === 'cloudflare' ? 'esp32' : 'cloudflare';
    let data = null;
    try {
        data = await fetchTelemetry(primary);
        if (data) return data;
    } catch (e) {}
    try {
        data = await fetchTelemetry(secondary);
        if (data) return data;
    } catch (e) {}
    return null;
}

// Helper: fetch prices with fallback logic (dateStr optional)
async function fetchPricesWithFallback(dateStr = null) {
    const primary = getPreferredDataSource();
    const secondary = primary === 'cloudflare' ? 'esp32' : 'cloudflare';
    let data = null;
    try {
        data = await fetchPrices(primary, dateStr);
        if (data) return data;
    } catch (e) {}
    try {
        data = await fetchPrices(secondary, dateStr);
        if (data) return data;
    } catch (e) {}
    return null;
}

// Actual fetchers for each source (dateStr optional)
async function fetchTelemetry(source) {
    if (source === 'cloudflare') {
        const url = 'https://telemetri-api.juhku1.workers.dev/api/telemetry';
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('Cloudflare fetch failed');
        return await resp.json();
    } else {
        const resp = await fetch(`${API_BASE}/telemetry?limit=10`);
        if (!resp.ok) throw new Error('ESP32 fetch failed');
        return await resp.json();
    }
}

async function fetchPrices(source, dateStr = null) {
    if (source === 'cloudflare') {
        let url = 'https://telemetri-api.juhku1.workers.dev/api/prices';
        if (dateStr) url += `?date=${dateStr}`;
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('Cloudflare fetch failed');
        return await resp.json();
    } else {
        let url = `${API_BASE}/prices`;
        if (dateStr) url += `?date=${dateStr}`;
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('ESP32 fetch failed');
        return await resp.json();
    }
}

// Initialize tabs
function initTabs() {
    const wrapper = document.querySelector('.tabs-wrapper');
    const dots = document.querySelectorAll('.tab-dot');
    const leftArrow = document.querySelector('.tab-arrow-left');
    const rightArrow = document.querySelector('.tab-arrow-right');
    const totalTabs = dots.length;
    
    // Restore saved tab
    if (savedPrefs.currentTab !== undefined) {
        currentTab = savedPrefs.currentTab;
        wrapper.scrollLeft = currentTab * wrapper.offsetWidth;
        updateTabIndicators();
    }
    
    // Update arrow states
    function updateArrowStates() {
        if (leftArrow && rightArrow) {
            leftArrow.disabled = currentTab === 0;
            rightArrow.disabled = currentTab === totalTabs - 1;
        }
    }
    
    // Navigate to specific tab
    function navigateToTab(index) {
        if (index >= 0 && index < totalTabs) {
            currentTab = index;
            wrapper.scrollLeft = index * wrapper.offsetWidth;
            updateTabIndicators();
            updateArrowStates();
            savePreferences();
        }
    }
    
    // Handle scroll events
    wrapper.addEventListener('scroll', () => {
        const scrollLeft = wrapper.scrollLeft;
        const pageWidth = wrapper.offsetWidth;
        const newTab = Math.round(scrollLeft / pageWidth);
        
        if (newTab !== currentTab) {
            currentTab = newTab;
            updateTabIndicators();
            updateArrowStates();
            savePreferences();
        }
    });
    
    // Click dots to switch tabs
    dots.forEach((dot, index) => {
        dot.addEventListener('click', () => {
            navigateToTab(index);
        });
    });
    
    // Arrow button handlers
    if (leftArrow) {
        leftArrow.addEventListener('click', () => {
            navigateToTab(currentTab - 1);
        });
    }
    
    if (rightArrow) {
        rightArrow.addEventListener('click', () => {
            navigateToTab(currentTab + 1);
        });
    }
    
    // Keyboard navigation (arrow keys)
    document.addEventListener('keydown', (e) => {
        // Only handle arrow keys if not typing in an input
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
            return;
        }
        
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            navigateToTab(currentTab - 1);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            navigateToTab(currentTab + 1);
        }
    });
    
    // Initialize arrow states
    updateArrowStates();
}

function updateTabIndicators() {
    const dots = document.querySelectorAll('.tab-dot');
    dots.forEach((dot, index) => {
        dot.classList.toggle('active', index === currentTab);
    });
}

// Telemetry settings
function initTelemetrySettings() {
    // Apply saved visibility settings
    applyTelemetryVisibility();
    
    // Listen to checkbox changes
    document.querySelectorAll('#telemetry-settings input[type="checkbox"]').forEach(checkbox => {
        checkbox.addEventListener('change', (e) => {
            const field = e.target.dataset.field;
            if (e.target.checked) {
                if (!visibleTelemetryFields.includes(field)) {
                    visibleTelemetryFields.push(field);
                }
            } else {
                visibleTelemetryFields = visibleTelemetryFields.filter(f => f !== field);
            }
            localStorage.setItem('nipo_visible_fields', JSON.stringify(visibleTelemetryFields));
            applyTelemetryVisibility();
        });
    });
}

function applyTelemetryVisibility() {
    // Handle both telemetry-card and status-card
    document.querySelectorAll('.telemetry-card[data-field], .status-card[data-field]').forEach(card => {
        const field = card.dataset.field;
        
        // Handle combined fields (comma-separated)
        if (field.includes(',')) {
            const fields = field.split(',');
            const anyVisible = fields.some(f => visibleTelemetryFields.includes(f));
            card.style.display = anyVisible ? '' : 'none';
        } else {
            const checkbox = document.querySelector(`#telemetry-settings input[data-field="${field}"]`);
            const isVisible = visibleTelemetryFields.includes(field);
            card.style.display = isVisible ? '' : 'none';
            if (checkbox) checkbox.checked = isVisible;
        }
    });
}

function toggleTelemetrySettings() {
    const modal = document.getElementById('telemetry-settings');
    if (modal.style.display === 'none') {
        modal.style.display = 'flex';
    } else {
        modal.style.display = 'none';
    }
}

// Update clock
function updateClock() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    document.getElementById('current-time').textContent = timeStr;
}
setInterval(updateClock, 1000);
updateClock();

// Change price chart date
function changePriceDate(days) {
    priceDate.setDate(priceDate.getDate() + days);
    fetchAndDisplayPrices();
    fetchSchedules();
}

// Update price date display
function updatePriceDateDisplay() {
    const display = document.getElementById('price-date-display');
    if (!display) return;
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const compareDate = new Date(priceDate);
    compareDate.setHours(0, 0, 0, 0);
    
    const options = { weekday: 'short', day: 'numeric', month: 'numeric' };
    const dateStr = priceDate.toLocaleDateString('fi-FI', options);
    
    if (compareDate.getTime() === today.getTime()) {
        display.innerHTML = `Tänään<br>${dateStr}`;
    } else if (compareDate.getTime() === today.getTime() - 86400000) {
        display.innerHTML = `Eilen<br>${dateStr}`;
    } else if (compareDate.getTime() === today.getTime() + 86400000) {
        display.innerHTML = `Huomenna<br>${dateStr}`;
    } else {
        display.innerHTML = `<br>${dateStr}`;
    }
}

// Fetch latest telemetry
async function fetchLatestTelemetry() {
    try {
        // Use fallback logic for preferred data source
        const data = await fetchTelemetryWithFallback();
        if (data && data.entries && data.entries.length > 0) {
            // Merge latest values from different entry types
            latestTelemetry = {};
            for (const entry of data.entries) {
                for (const key of Object.keys(entry)) {
                    if (entry[key] != null && latestTelemetry[key] == null) {
                        latestTelemetry[key] = entry[key];
                    }
                }
            }
            updateTelemetryDisplay();
            updateConnectionStatus();
        } else {
            console.warn('[TELEMETRY] No entries in response');
        }
    } catch (error) {
        console.error('Telemetry fetch error:', error);
        updateConnectionStatus();
    }
}

function updateTelemetryDisplay() {
    if (!latestTelemetry) {
        console.warn('[TELEMETRY] No data to display');
        return;
    }
    
    console.log('[TELEMETRY] Updating display with:', latestTelemetry);
    
    const data = latestTelemetry;
    
    // Update all temperature sensors
    updateField('tep1', data.tep1, '°C');
    updateField('tep2', data.tep2, '°C');
    updateField('tep3', data.tep3, '°C');
    updateField('tep4', data.tep4, '°C');
    updateField('tep5', data.tep5, '°C');
    updateField('tep6', data.tep6, '°C');
    updateField('tep7', data.tep7, '°C');
    updateThermometer('tep8', data.tep8);
    updateField('tep9', data.tep9, '°C');
    
    // Update power with visual indicator
    updatePowerField('pwr', data.pwr);
    
    // Update status codes with options display
    updateStatusField('st1', data.st1);
    updateStatusField('st2', data.st2);
    updateStatusField('st3', data.st3);
    updateStatusField('st4', data.st4);
    updateStatusField('st5', data.st5);
    
    console.log('[TELEMETRY] Display updated');
}

function updateField(fieldId, value, unit = '') {
    const el = document.getElementById(`${fieldId}-value`);
    if (el) {
        el.textContent = value != null ? `${value.toFixed(1)}${unit}` : '--';
    }
}

function updateThermometer(fieldId, value) {
    const el = document.getElementById(`${fieldId}-value`);
    const mercuryEl = document.getElementById(`${fieldId}-mercury`);
    const bulbEl = document.getElementById(`${fieldId}-bulb`);
    
    if (el) {
        el.textContent = value != null ? `${value.toFixed(1)}°C` : '--';
    }
    
    if (mercuryEl && value != null) {
        // Map temperature to height: -30°C = 0%, +30°C = 100%
        const minTemp = -30;
        const maxTemp = 30;
        const percentage = Math.max(0, Math.min(100, ((value - minTemp) / (maxTemp - minTemp)) * 100));
        mercuryEl.style.height = `${percentage}%`;
        
        // Color: blue for freezing, red for warm
        if (value < 0) {
            mercuryEl.classList.add('cold');
            mercuryEl.classList.remove('warm');
            if (bulbEl) {
                bulbEl.classList.add('cold');
                bulbEl.classList.remove('warm');
            }
        } else {
            mercuryEl.classList.add('warm');
            mercuryEl.classList.remove('cold');
            if (bulbEl) {
                bulbEl.classList.add('warm');
                bulbEl.classList.remove('cold');
            }
        }
    }
}

function updatePowerField(fieldId, value) {
    const el = document.getElementById(`${fieldId}-value`);
    const ledsEl = document.getElementById(`${fieldId}-leds`);
    
    if (el) {
        el.textContent = value != null ? `${value.toFixed(1)}%` : '--';
    }
    
    if (ledsEl && value != null) {
        const leds = ledsEl.querySelectorAll('.power-led');
        const activeLeds = Math.round((value / 100) * leds.length);
        
        leds.forEach((led, index) => {
            if (index < activeLeds) {
                led.classList.add('active');
            } else {
                led.classList.remove('active');
            }
        });
    }
}

// Status field definitions
const STATUS_OPTIONS = {
    st1: {
        1: 'Lämmitys',
        2: 'Jäähdytys',
        3: 'Pois päältä',
        4: 'Sulatus',
        5: 'Virhetila'
    },
    st2: {
        0: '(ei aktiivinen)',
        1: 'Matala',
        2: 'Keskitaso',
        3: 'Korkea',
        4: 'Kesätila'
    },
    st3: {
        0: 'Ei',
        1: 'Käyttövesi',
        2: 'LV + sähkö'
    },
    st4: {
        0: 'Yötila pois',
        1: 'Yötila aktiivinen'
    },
    st5: {
        0: 'Normaalitila',
        1: 'Säästötila aktiivinen'
    }
};

function updateStatusField(fieldId, value) {
    const currentEl = document.getElementById(`${fieldId}-current`);
    const optionsEl = document.getElementById(`${fieldId}-options`);
    
    if (!currentEl || !optionsEl) return;
    
    const val = value != null ? parseInt(value) : null;
    const options = STATUS_OPTIONS[fieldId];
    
    if (!options) return;
    
    // Update current value text
    if (val !== null && options[val]) {
        currentEl.textContent = options[val];
    } else if (val !== null) {
        currentEl.textContent = `Tuntematon (${val})`;
    } else {
        currentEl.textContent = '--';
    }
    
    // Build options list, skip first option for st1 and st2
    let optionsHtml = '';
    let matched = false;
    let skipFirst = (fieldId === 'st1' || fieldId === 'st2');
    let first = true;
    for (const [code, desc] of Object.entries(options)) {
        if (skipFirst && first) {
            first = false;
            continue;
        }
        const codeNum = parseInt(code);
        const isActive = val === codeNum;
        if (isActive) matched = true;
        const activeClass = isActive ? ' active' : '';
        optionsHtml += `<div class="status-option${activeClass}">`;
        optionsHtml += `<span class="code">${code}</span>`;
        optionsHtml += `<span class="desc">${desc}</span>`;
        optionsHtml += '</div>';
    }
    
    // Add "unavailable" option
    const unavailableStyle = val !== null ? ' style="display:none"' : '';
    optionsHtml += `<div class="status-option unavailable"${unavailableStyle}>`;
    optionsHtml += '<span class="desc">Ei arvoa</span>';
    optionsHtml += '</div>';
    
    // Add "unknown" option
    const unknownStyle = val === null || matched ? ' style="display:none"' : '';
    optionsHtml += `<div class="status-option unknown"${unknownStyle}>`;
    optionsHtml += `<span class="code">${val !== null ? val : ''}</span>`;
    optionsHtml += '<span class="desc">Tuntematon arvo</span>';
    optionsHtml += '</div>';
    
    optionsEl.innerHTML = optionsHtml;
}

function getStatusText(field, value) {
    if (value == null) return '--';
    
    const val = parseInt(value);
    const options = STATUS_OPTIONS[field];
    
    if (options && options[val]) {
        return options[val];
    }
    
    return `Tuntematon (${val})`;
}

function getModeText(data) {
    if (data.st1 === 1 || data.st1 === '1') return 'Käynnissä';
    if (data.st1 === 0 || data.st1 === '0') return 'Pysähdyksissä';
    return '--';
}

function updateConnectionStatus() {
    const badge = document.getElementById('connection-status');
    
    if (!latestTelemetry || !latestTelemetry.timestamp) {
        badge.textContent = '🔴 Ei dataa';
        badge.className = 'status-badge disconnected';
        return;
    }
    
    const now = Math.floor(Date.now() / 1000);
    const lastUpdate = latestTelemetry.timestamp;
    const secondsAgo = now - lastUpdate;
    
    if (secondsAgo > 360) {
        const lastUpdateDate = new Date(lastUpdate * 1000);
        const formattedTime = lastUpdateDate.toLocaleString('fi-FI', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
        badge.textContent = `🔴 Not connected (${formattedTime})`;
        badge.className = 'status-badge disconnected';
    } else {
        badge.textContent = `🟢 ${secondsAgo}s sitten`;
        badge.className = 'status-badge connected';
    }
}

// Fetch and display prices with schedules overlaid
async function fetchAndDisplayPrices() {
    try {
        // Use fallback logic for preferred data source
        const year = priceDate.getFullYear();
        const month = String(priceDate.getMonth() + 1).padStart(2, '0');
        const day = String(priceDate.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`;
        const data = await fetchPricesWithFallback(dateStr);
        updatePriceDateDisplay();
        let pricesArr = null;
        if (data) {
            if (data.prices && Array.isArray(data.prices) && data.prices.length > 0) {
                pricesArr = data.prices;
            } else if (data.days && Array.isArray(data.days)) {
                // ESP32: etsi oikea päivä
                const year = priceDate.getFullYear();
                const month = String(priceDate.getMonth() + 1).padStart(2, '0');
                const day = String(priceDate.getDate()).padStart(2, '0');
                const dateStr = `${year}-${month}-${day}`;
                const dayObj = data.days.find(d => d.date === dateStr);
                if (dayObj && Array.isArray(dayObj.prices) && dayObj.prices.length > 0) {
                    pricesArr = dayObj.prices;
                }
            }
        }
        if (pricesArr && pricesArr.length > 0) {
            currentPrices = pricesArr;
            renderPriceChart(pricesArr);
        } else {
            currentPrices = [];
            if (priceChart) priceChart.destroy();
            const canvas = document.getElementById('price-chart');
            if (canvas) canvas.style.display = 'none';
        }
    } catch (error) {
        console.error('Prices fetch error:', error);
    }
}

async function fetchSchedules() {
    try {
        // Use local date to avoid timezone issues
        const year = priceDate.getFullYear();
        const month = String(priceDate.getMonth() + 1).padStart(2, '0');
        const day = String(priceDate.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`;
        const response = await fetch(`${SCHEDULES_API_BASE}/schedules?date=${dateStr}`);
        
        if (!response.ok) {
            console.warn(`[SCHEDULES] API returned ${response.status}, skipping schedules display`);
            if (response.status === 500) {
                console.warn('[SCHEDULES] Hint: D1 schedules table may not exist. Run schema.sql in Cloudflare Dashboard.');
            }
            currentSchedules = [];
            if (currentPrices.length > 0) {
                renderPriceChart(currentPrices);
            }
            return;
        }
        
        const data = await response.json();
        
        if (data.schedules && data.schedules.length > 0) {
            currentSchedules = data.schedules;
            if (currentPrices.length > 0) {
                renderPriceChart(currentPrices);
            }
        }
    } catch (error) {
        console.error('[SCHEDULES] Fetch error:', error);
        currentSchedules = [];
        if (currentPrices.length > 0) {
            renderPriceChart(currentPrices);
        }
    }
}

function renderPriceChart(prices) {
    // Remove no-data message if it exists
    const container = document.getElementById('price-chart-container');
    const noDataDiv = container?.querySelector('.no-price-data');
    if (noDataDiv) {
        noDataDiv.remove();
    }
    
    // Show canvas if it was hidden
    const canvas = document.getElementById('price-chart');
    if (canvas) {
        canvas.style.display = 'block';
    }
    
    renderPriceChartWithSchedules(prices, currentSchedules);
}

function renderPriceChartWithSchedules(prices, schedules) {
    const ctx = document.getElementById('price-chart');
    if (!ctx) return;
    
    if (priceChart) {
        priceChart.destroy();
    }
    
    const VAT = 1.255; // 25.5% ALV
    const labels = prices.map(p => new Date(p.timestamp));
    const values = prices.map(p => p.price * VAT); // Add VAT to display prices
    
    // Create annotation boxes for each schedule period
    const annotations = {};
    schedules.forEach((schedule, index) => {
        annotations[`schedule${index}`] = {
            type: 'box',
            xMin: new Date(schedule.start),
            xMax: new Date(schedule.end),
            backgroundColor: 'rgba(248, 113, 113, 0.2)',
            borderColor: '#f87171',
            borderWidth: 2,
            label: {
                display: true,
                content: `${schedule.duration_hours}h säästö`,
                position: 'start',
                color: '#fff',
                backgroundColor: '#f87171',
                font: {
                    size: 10
                }
            }
        };
    });
    
    // Add current time indicator
    const now = new Date();
    const currentPrice = prices.find(p => {
        const pTime = new Date(p.timestamp);
        return pTime <= now && pTime > new Date(now - 30 * 60000); // Within last 30 min
    });
    
    if (currentPrice) {
        annotations.currentTime = {
            type: 'line',
            xMin: now,
            xMax: now,
            borderColor: '#10b981',
            borderWidth: 3,
            borderDash: [5, 5],
            label: {
                display: true,
                content: `Nyt: ${(currentPrice.price * VAT).toFixed(2)} snt/kWh (sis. ALV)`,
                position: 'end',
                yAdjust: -10,
                color: '#fff',
                backgroundColor: '#10b981',
                font: {
                    size: 11,
                    weight: 'bold'
                }
            }
        };
        
        // Add a point at current price
        annotations.currentPoint = {
            type: 'point',
            xValue: now,
            yValue: currentPrice.price * VAT,
            backgroundColor: '#10b981',
            borderColor: '#fff',
            borderWidth: 2,
            radius: 6
        };
    }
    
    priceChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Sähkön hinta (sis. ALV 25.5%)',
                data: values,
                borderColor: '#00d9ff',
                backgroundColor: 'rgba(0, 217, 255, 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.3
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: {
                padding: {
                    left: 0,
                    right: 0,
                    top: 0,
                    bottom: 0
                }
            },
            plugins: {
                legend: {
                    display: false
                },
                annotation: {
                    annotations: annotations
                }
            },
            scales: {
                x: {
                    type: 'time',
                    time: {
                        unit: 'hour',
                        displayFormats: {
                            hour: 'HH:mm'
                        }
                    },
                    grid: {
                        color: 'rgba(255, 255, 255, 0.1)'
                    },
                    ticks: {
                        color: '#fff'
                    }
                },
                y: {
                    grid: {
                        color: 'rgba(255, 255, 255, 0.1)'
                    },
                    ticks: {
                        color: '#fff'
                    },
                    title: {
                        display: true,
                        text: 'snt/kWh (sis. ALV)',
                        color: '#fff'
                    }
                }
            }
        }
    });
    
    // Update legend
    updateScheduleLegend(schedules);
}

function updateScheduleLegend(schedules) {
    const legendContainer = document.getElementById('schedule-legend');
    if (!legendContainer) return;
    
    if (schedules.length === 0) {
        legendContainer.innerHTML = '<p class="no-data">Ei optimoituja jaksoja tänään</p>';
        return;
    }
    
    let html = '<div class="price-summary-box" style="background: rgba(255,255,255,0.05); border-radius: 12px; padding: 15px;">';
    
    // Calculate average prices if we have current prices
    if (currentPrices.length > 0) {
        const VAT = 1.255;
        
        // Day average price
        const dayAvgPrice = currentPrices.reduce((sum, p) => sum + p.price, 0) / currentPrices.length * VAT;
        
        // Create set of timestamps in reduction periods
        const reductionTimestamps = new Set();
        schedules.forEach(schedule => {
            const start = new Date(schedule.start).getTime();
            const end = new Date(schedule.end).getTime();
            currentPrices.forEach(p => {
                const pTime = new Date(p.timestamp).getTime();
                if (pTime >= start && pTime < end) {
                    reductionTimestamps.add(p.timestamp);
                }
            });
        });
        
        // Normal heating period prices (outside reductions)
        const normalPrices = currentPrices.filter(p => !reductionTimestamps.has(p.timestamp));
        const normalAvgPrice = normalPrices.length > 0 
            ? normalPrices.reduce((sum, p) => sum + p.price, 0) / normalPrices.length * VAT
            : 0;
        
        // Add summary rows
        html += `
            <div style="display: flex; justify-content: space-between; padding: 8px 10px; border-bottom: 1px solid rgba(255,255,255,0.1);">
                <span style="color: #a0aec0;">📊 Päivän keskihinta:</span>
                <span style="color: #00d9ff; font-weight: bold;">${dayAvgPrice.toFixed(2)} snt/kWh</span>
            </div>
            <div style="display: flex; justify-content: space-between; padding: 8px 10px; border-bottom: 1px solid rgba(255,255,255,0.1);">
                <span style="color: #a0aec0;">🔥 Normaali lämmitys:</span>
                <span style="color: #10b981; font-weight: bold;">${normalAvgPrice.toFixed(2)} snt/kWh</span>
            </div>
        `;
    }
    
    // Add reduction periods header if we have average prices
    if (currentPrices.length > 0) {
        html += '<div style="margin-top: 12px; margin-bottom: 8px; font-weight: 600; color: #ef4444;">🔴 Alennusjaksot (kalliit tunnit):</div>';
    } else {
        html += '<div class="legend-title">🔴 Alennusjaksot (kalliit tunnit):</div>';
    }
    
    // Add reduction periods grid (2 columns on desktop, 1 on mobile)
    html += '<div class="reduction-periods-grid" style="display: grid; grid-template-columns: 1fr; gap: 0;">';
    
    // Add each reduction period
    schedules.forEach((schedule, index) => {
        const startTime = new Date(schedule.start).toLocaleTimeString('fi-FI', { 
            hour: '2-digit', minute: '2-digit' 
        });
        const endTime = new Date(schedule.end).toLocaleTimeString('fi-FI', { 
            hour: '2-digit', minute: '2-digit' 
        });
        
        const VAT = 1.255;
        // avg_price is already in snt/kWh (without VAT), just add VAT
        const avgPriceWithVAT = schedule.avg_price * VAT;
        
        html += `
            <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; border-bottom: 1px solid rgba(255,255,255,0.05);">
                <div style="display: flex; align-items: center; gap: 10px;">
                    <span class="legend-box" style="display: inline-block; width: 16px; height: 16px; background: rgba(248, 113, 113, 0.4); border: 2px solid #f87171; border-radius: 3px; flex-shrink: 0;"></span>
                    <span style="color: #fff;">${startTime} - ${endTime}</span>
                </div>
                <span style="color: #ef4444; font-weight: bold;">${avgPriceWithVAT.toFixed(2)} snt/kWh</span>
            </div>
        `;
    });
    
    html += '</div>'; // Close grid
    html += '</div>'; // Close summary box
    legendContainer.innerHTML = html;
    
    // Apply desktop grid layout via media query
    const style = document.createElement('style');
    style.textContent = `
        @media (min-width: 768px) {
            .reduction-periods-grid {
                grid-template-columns: 1fr 1fr !important;
            }
        }
    `;
    if (!document.querySelector('style[data-reduction-grid]')) {
        style.setAttribute('data-reduction-grid', 'true');
        document.head.appendChild(style);
    }
}

// Fetch telemetry history and render chart
async function fetchTelemetryHistory(hours = 24) {
    try {
        console.log(`[HISTORY] Fetching telemetry for ${hours}h...`);
        // Fetch maximum amount of data and filter by time
        const limit = 10000;
        console.log(`[HISTORY] Limit: ${limit} entries, URL: ${HISTORY_API_BASE}/telemetry?limit=${limit}`);
        
        const response = await fetch(`${HISTORY_API_BASE}/telemetry?limit=${limit}`);
        console.log(`[HISTORY] Response status: ${response.status}`);
        
        const data = await response.json();
        console.log(`[HISTORY] Received ${data.entries?.length || 0} entries`);
        
        if (data.entries && data.entries.length > 0) {
            // Filter entries by time window
            const now = Math.floor(Date.now() / 1000);
            const cutoffTime = now - (hours * 3600);
            const filteredEntries = data.entries.filter(e => e.timestamp >= cutoffTime);
            
            console.log(`[HISTORY] Filtered to ${filteredEntries.length} entries within ${hours}h window`);
            console.log(`[HISTORY] Time range: ${new Date(cutoffTime * 1000).toLocaleString()} - ${new Date(now * 1000).toLocaleString()}`);
            
            if (filteredEntries.length > 0) {
                renderHistoryChart(filteredEntries.reverse(), hours); // Oldest first
            } else {
                console.warn('[HISTORY] No entries in time window');
            }
        } else {
            console.warn('[HISTORY] No entries received');
        }
        
        // Update title
        const title = document.getElementById('history-title');
        if (title) {
            const label = hours === 168 ? 'Viikko' : hours === 1 ? '1h' : hours === 6 ? '6h' : '24h';
            title.textContent = `📊 Lämpötilahistoria (${label})`;
        }
        console.log('[HISTORY] Complete');
    } catch (error) {
        console.error('[HISTORY] Fetch error:', error);
    }
}

function renderHistoryChart(entries, hours = 24) {
    console.log(`[HISTORY-RENDER] Starting with ${entries.length} entries, hours=${hours}`);
    const ctx = document.getElementById('history-chart');
    if (!ctx) {
        console.warn('[HISTORY-RENDER] Canvas element not found (history-chart)');
        return;
    }
    console.log('[HISTORY-RENDER] Canvas found');
    
    if (historyChart) {
        historyChart.destroy();
    }
    
    const timestamps = entries.map(e => new Date(e.timestamp * 1000));
    const hideZeros = document.getElementById('hide-zeros')?.checked ?? true;
    
    // Helper to check if dataset has only zeros/nulls
    const isZeroDataset = (data) => {
        return data.every(val => val === null || val === 0 || val === undefined);
    };
    
    // Match prices to telemetry timestamps and convert to percentage
    const priceData = timestamps.map(timestamp => {
        const price = currentPrices.find(p => {
            const priceTime = new Date(p.timestamp);
            // Match within 15 minute window
            return Math.abs(priceTime - timestamp) < 15 * 60 * 1000;
        });
        return price ? price.price : null;
    });
    
    // Calculate max price for percentage conversion
    const maxPrice = Math.max(...currentPrices.map(p => p.price));
    const pricePercentData = priceData.map(price => {
        return price !== null ? (price / maxPrice) * 100 : null;
    });
    
    // Helper to extract nested fields
    const getField = (entry, field) => {
        // Check nested status first
        if (entry.status && entry.status[field] !== undefined) return entry.status[field];
        // Check nested temperatures
        if (entry.temperatures && entry.temperatures[field] !== undefined) return entry.temperatures[field];
        // Fallback to flat structure
        return entry[field];
    };
    
    const datasets = [
        {
            label: 'Lähtö',
            data: entries.map(e => getField(e, 'tep2')),
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y'
        },
        {
            label: 'Pyyntikäyrä',
            data: entries.map(e => getField(e, 'tep9')),
            borderColor: '#f97316',
            backgroundColor: 'rgba(249, 115, 22, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y'
        },
        {
            label: 'L-vaihdin',
            data: entries.map(e => getField(e, 'tep1')),
            borderColor: '#8b5cf6',
            backgroundColor: 'rgba(139, 92, 246, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y'
        },
        {
            label: 'Ulko',
            data: entries.map(e => getField(e, 'tep8')),
            borderColor: '#06b6d4',
            backgroundColor: 'rgba(6, 182, 212, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y'
        },
        {
            label: 'Teho',
            data: entries.map(e => getField(e, 'pwr')),
            borderColor: '#eab308',
            backgroundColor: 'rgba(234, 179, 8, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y1'
        },
        {
            label: 'Hinta / Max',
            data: pricePercentData,
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y1',
            borderDash: [5, 5]
        }
    ];
    
    // Filter out datasets with only zeros if checkbox is checked
    const filteredDatasets = hideZeros 
        ? datasets.filter(dataset => !isZeroDataset(dataset.data))
        : datasets;
    
    // Apply saved hidden state from user preferences
    filteredDatasets.forEach(dataset => {
        if (hiddenDatasets.includes(dataset.label)) {
            dataset.hidden = true;
        }
    });
    
    // Create annotation boxes for schedule periods in history chart
    const annotations = {};
    currentSchedules.forEach((schedule, index) => {
        annotations[`schedule${index}`] = {
            type: 'box',
            xMin: new Date(schedule.start),
            xMax: new Date(schedule.end),
            backgroundColor: 'rgba(248, 113, 113, 0.15)',
            borderColor: 'rgba(248, 113, 113, 0.3)',
            borderWidth: 1,
            drawTime: 'beforeDatasetsDraw',
            adjustScaleRange: false
        };
    });
    
    console.log(`[HISTORY-RENDER] About to create Chart with ${filteredDatasets.length} datasets, ${timestamps.length} timestamps`);
    try {
        historyChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: timestamps,
            datasets: filteredDatasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: {
                padding: {
                    left: 0,
                    right: 0,
                    top: 0,
                    bottom: 0
                }
            },
            interaction: {
                mode: 'index',
                intersect: false
            },
            plugins: {
                annotation: {
                    annotations: annotations
                },
                legend: {
                    display: false // Hide default legend, use custom HTML legend
                },
                zoom: {
                    zoom: {
                        wheel: {
                            enabled: true,
                        },
                        pinch: {
                            enabled: true
                        },
                        mode: 'x',
                    },
                    pan: {
                        enabled: true,
                        mode: 'x',
                        modifierKey: null,
                        threshold: 10,
                    }
                }
            },
            scales: {
                x: {
                    type: 'time',
                    time: {
                        unit: 'hour',
                        displayFormats: {
                            hour: 'HH:mm'
                        }
                    },
                    grid: {
                        color: 'rgba(255, 255, 255, 0.1)'
                    },
                    ticks: {
                        color: '#fff'
                    }
                },
                y: {
                    type: 'linear',
                    display: true,
                    position: 'left',
                    title: {
                        display: true,
                        text: 'Lämpötila (°C)',
                        color: '#fff'
                    },
                    grid: {
                        color: 'rgba(255, 255, 255, 0.1)'
                    },
                    ticks: {
                        color: '#fff'
                    }
                },
                y1: {
                    type: 'linear',
                    display: true,
                    position: 'right',
                    min: 0,
                    max: 100,
                    title: {
                        display: true,
                        text: 'Teho / Hinta (%)',
                        color: '#fff'
                    },
                    grid: {
                        drawOnChartArea: false
                    },
                    ticks: {
                        color: '#fff'
                    }
                }
            }
        }
    });
    console.log('[HISTORY-RENDER] Chart created successfully');
    
    // Create custom legend
    createCustomLegend(filteredDatasets);
    
    } catch (error) {
        console.error('[HISTORY-RENDER] Chart creation error:', error);
    }
}

// Create custom HTML legend
function createCustomLegend(datasets) {
    const legendContainer = document.getElementById('chart-legend');
    if (!legendContainer) return;
    
    legendContainer.innerHTML = '';
    
    datasets.forEach((dataset, index) => {
        const legendItem = document.createElement('div');
        legendItem.className = 'legend-item';
        legendItem.classList.add(dataset.hidden ? 'inactive' : 'active');
        legendItem.style.backgroundColor = dataset.borderColor;
        
        const label = document.createElement('span');
        label.className = 'legend-label';
        label.textContent = dataset.label;
        
        legendItem.appendChild(label);
        
        legendItem.addEventListener('click', () => {
            const meta = historyChart.getDatasetMeta(index);
            meta.hidden = !meta.hidden;
            historyChart.update();
            
            // Update visual state
            legendItem.classList.toggle('active', !meta.hidden);
            legendItem.classList.toggle('inactive', meta.hidden);
            
            // Save hidden state to preferences
            const datasetLabel = dataset.label;
            if (meta.hidden) {
                if (!hiddenDatasets.includes(datasetLabel)) {
                    hiddenDatasets.push(datasetLabel);
                }
            } else {
                hiddenDatasets = hiddenDatasets.filter(l => l !== datasetLabel);
            }
            savePreferences();
        });
        
        legendContainer.appendChild(legendItem);
    });
}

// Initialize dashboard
async function initDashboard() {
    console.log('[INIT] Starting dashboard initialization...');
    
    console.log('[INIT] Fetching initial data...');
    await fetchLatestTelemetry();
    console.log('[INIT] Latest telemetry fetched');
    
    await fetchAndDisplayPrices();
    console.log('[INIT] Prices fetched');
    
    await fetchSchedules();
    console.log('[INIT] Schedules fetched');
    
    await fetchTelemetryHistory(currentTimeRange);
    console.log('[INIT] Telemetry history fetched');
    
    // Load settings (ESP32 only)
    loadSettings();
    console.log('[INIT] Settings loaded');
    
    // Initialize tabs
    initTabs();
    console.log('[INIT] Tabs initialized');
    
    // Initialize telemetry settings
    initTelemetrySettings();
    console.log('[INIT] Telemetry settings initialized');
    
    // Apply saved time range
    document.querySelectorAll('.time-range-btn').forEach(btn => {
        if (parseInt(btn.dataset.hours) === currentTimeRange) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    
    // Apply saved hide-zeros checkbox state
    const hideZerosCheckbox = document.getElementById('hide-zeros');
    if (hideZerosCheckbox && savedPrefs.hideZeros !== undefined) {
        hideZerosCheckbox.checked = savedPrefs.hideZeros;
    }
    
    // Time range selector event listeners
    document.querySelectorAll('.time-range-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            // Remove active class from all buttons
            document.querySelectorAll('.time-range-btn').forEach(b => b.classList.remove('active'));
            // Add active class to clicked button
            btn.classList.add('active');
            // Update time range and fetch data
            currentTimeRange = parseInt(btn.dataset.hours);
            savePreferences();
            fetchTelemetryHistory(currentTimeRange);
        });
    });
    
    // Auto-refresh telemetry every 30 seconds
    setInterval(() => {
        fetchLatestTelemetry();
        fetchTelemetryHistory(currentTimeRange);
    }, 30000);
    
    // Auto-refresh prices and schedules every 5 minutes (they update once daily)
    setInterval(() => {
        fetchAndDisplayPrices();
        fetchSchedules();
    }, 300000);
    
    // Update connection status every 5 seconds to show elapsed time
    setInterval(() => {
        updateConnectionStatus();
    }, 5000);
    
    // Re-render chart when checkbox changes
    document.getElementById('hide-zeros')?.addEventListener('change', () => {
        savePreferences();
        fetchTelemetryHistory(currentTimeRange);
    });
    
    // Landscape controls toggle
    initLandscapeToggle();
}

// Landscape mode toggle for controls
function initLandscapeToggle() {
    const toggles = document.querySelectorAll('.landscape-toggle');
    if (!toggles.length) return;
    
    // Hide toggles by default (only visible in landscape)
    toggles.forEach(toggle => toggle.style.display = 'none');
    
    // Check if in landscape mode
    function checkOrientation() {
        const isLandscape = window.matchMedia('(orientation: landscape) and (max-height: 600px)').matches;
        toggles.forEach(toggle => toggle.style.display = isLandscape ? 'block' : 'none');
        
        // Request fullscreen when entering landscape
        if (isLandscape && !document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(err => {
                console.log('Fullscreen request failed:', err);
            });
        }
        // Exit fullscreen when returning to portrait
        else if (!isLandscape && document.fullscreenElement) {
            document.exitFullscreen().catch(err => {
                console.log('Exit fullscreen failed:', err);
            });
        }
        
        // Hide controls when switching back to portrait
        if (!isLandscape) {
            document.querySelectorAll('.landscape-controls-wrapper, #schedule-legend').forEach(el => {
                el.classList.remove('visible');
            });
        }
    }
    
    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    
    // Toggle controls visibility
    toggles.forEach(toggle => {
        toggle.addEventListener('click', () => {
            const target = toggle.dataset.target;
            
            if (target === 'history') {
                const wrapper = document.querySelector('.landscape-controls-wrapper');
                
                if (wrapper) {
                    wrapper.classList.toggle('visible');
                    
                    // Rotate arrow
                    if (wrapper.classList.contains('visible')) {
                        toggle.innerHTML = '&#9660;'; // Down arrow
                    } else {
                        toggle.innerHTML = '&#9650;'; // Up arrow
                    }
                }
            } else if (target === 'price') {
                const wrapper = document.getElementById('price-controls-wrapper');
                
                if (wrapper) {
                    wrapper.classList.toggle('visible');
                    
                    // Rotate arrow
                    if (wrapper.classList.contains('visible')) {
                        toggle.innerHTML = '&#9660;'; // Down arrow
                    } else {
                        toggle.innerHTML = '&#9650;'; // Up arrow
                    }
                }
            }
        });
    });
}

// ========================================================================
// SETTINGS (ESP32 only)
// ========================================================================

async function loadSettings() {
    const container = document.getElementById('settings-container');
    
    // Check if running on ESP32
    if (!isLocalESP32) {
        container.innerHTML = `
            <div class="settings-unavailable">
                <h2>⚙️ Asetukset</h2>
                <p>Asetukset ovat saatavilla vain ESP32:n paikallisessa käyttöliittymässä.</p>
                <p>Avaa käyttöliittymä osoitteesta <code>http://192.168.x.x</code></p>
            </div>
        `;
        return;
    }
    
    try {
        const response = await fetch(`${API_BASE}/config`);
        const config = await response.json();
        
        container.innerHTML = `
            <h2>⚙️ ESP32 Asetukset</h2>
            
            <div class="settings-accordion">
                <!-- Accordion 1: VERKKOASETUKSET -->
                <div class="accordion-item active">
                    <div class="accordion-header" onclick="toggleAccordion(this)">
                        <span class="accordion-title">1. VERKKOASETUKSET</span>
                        <span class="accordion-icon">▼</span>
                    </div>
                    <div class="accordion-content">
                        <div class="accordion-subsection">
                            <h4>🌐 Kotiverkko</h4>
                            <div class="setting-item">
                                <label>WiFi SSID:</label>
                                <input type="text" id="wifi_ssid" value="${config.wifi_ssid || ''}" placeholder="WiFi-verkon nimi">
                            </div>
                            <div class="setting-item">
                                <label>WiFi salasana:</label>
                                <input type="password" id="wifi_password" value="" placeholder="Jätä tyhjäksi jos ei muuteta">
                            </div>
                            <div class="setting-item">
                                <label>WiFi tila:</label>
                                <span class="status-value">${config.wifi_connected ? '✅ Yhdistetty' : '❌ Ei yhteyttä'}</span>
                            </div>
                        </div>
                        
                        <div class="accordion-subsection">
                            <h4>🌡️ Lämpöpumppu</h4>
                            <div class="setting-item">
                                <label>Laitteen IP:</label>
                                <input type="text" id="device_ip" value="${config.device_ip || ''}" placeholder="192.168.x.x">
                            </div>
                            <div class="setting-item">
                                <label>Käyttäjänimi:</label>
                                <input type="text" id="device_username" value="${config.device_username || 'admin'}" placeholder="admin">
                            </div>
                            <div class="setting-item">
                                <label>Salasana:</label>
                                <input type="password" id="device_password" value="" placeholder="Jätä tyhjäksi jos ei muuteta">
                            </div>
                        </div>
                    </div>
                </div>
                
                <!-- Accordion 2: OPTIMOINTIASETUKSET JA TALLENNUS -->
                <div class="accordion-item">
                    <div class="accordion-header" onclick="toggleAccordion(this)">
                        <span class="accordion-title">2. OPTIMOINTIASETUKSET JA TALLENNUS</span>
                        <span class="accordion-icon">▼</span>
                    </div>
                    <div class="accordion-content">
                        <div class="accordion-subsection">
                            <h4>🔧 Optimointi</h4>
                            <div class="setting-item">
                                <label>Alennustunnit/vrk:</label>
                                <input type="number" id="reduction_hours" value="${config.reduction_hours || 6}" min="0" max="24" step="0.5">
                                <span class="setting-hint">Montako tuntia lämmitystä vähennetään päivässä</span>
                            </div>
                            <div class="setting-item">
                                <label>Max jaksoja/vrk:</label>
                                <input type="number" id="max_periods" value="${config.max_periods || 4}" min="1" max="10">
                                <span class="setting-hint">Kuinka moneen jaksoon vähennetään</span>
                            </div>
                            <div class="setting-item">
                                <label>Max jakson pituus (h):</label>
                                <input type="number" id="max_period_hours" value="${config.max_period_hours || 6}" min="0.5" max="12" step="0.5">
                                <span class="setting-hint">Pisimmän jakson maksimipituus</span>
                            </div>
                            <div class="setting-item">
                                <label>Min väli jaksojen välillä (h):</label>
                                <input type="number" id="min_gap_hours" value="${config.min_gap_hours || 0}" min="0" max="12" step="0.5">
                                <span class="setting-hint">Vähimmäisväli peräkkäisten jaksojen välillä</span>
                            </div>
                            <div class="setting-item">
                                <label>Optimointi kellonaika:</label>
                                <input type="time" id="schedule_time" value="${String(config.schedule_hour || 15).padStart(2, '0')}:${String(config.schedule_minute || 0).padStart(2, '0')}">
                                <span class="setting-hint">Milloin optimointi ajetaan päivittäin</span>
                            </div>
                        </div>
                        
                        <div class="accordion-subsection">
                            <h4>🔄 Työnkulku</h4>
                            <div class="job-steps">
                                <div class="job-step" id="step-settings">
                                    <div class="step-indicator" data-status="pending">1</div>
                                    <div class="step-info">
                                        <div class="step-title">Tallenna asetukset</div>
                                        <div class="step-status">Odottaa</div>
                                    </div>
                                </div>
                                <div class="job-step" id="step-prices">
                                    <div class="step-indicator" data-status="pending">2</div>
                                    <div class="step-info">
                                        <div class="step-title">Lataa hinnat</div>
                                        <div class="step-status">Odottaa</div>
                                    </div>
                                </div>
                                <div class="job-step" id="step-optimize">
                                    <div class="step-indicator" data-status="pending">3</div>
                                    <div class="step-info">
                                        <div class="step-title">Optimoi lämmitys</div>
                                        <div class="step-status">Odottaa</div>
                                    </div>
                                </div>
                                <div class="job-step" id="step-upload">
                                    <div class="step-indicator" data-status="pending">4</div>
                                    <div class="step-info">
                                        <div class="step-title">Tallenna pilveen</div>
                                        <div class="step-status">Odottaa</div>
                                    </div>
                                </div>
                            </div>
                            
                            <div class="settings-actions">
                                <button class="job-btn save-settings-btn" onclick="saveSettingsOnly()">💾 Tallenna asetukset</button>
                                <button class="job-btn fetch-prices-btn" onclick="fetchPricesOnly()">📊 Lataa uudet hinnat</button>
                                <button class="job-btn optimize-btn" onclick="optimizeOnly()">🔧 Optimoi lämmitys</button>
                                <button class="job-btn upload-btn" onclick="uploadToCloudOnly()">☁️ Tallenna pilveen</button>
                                <button class="job-btn run-all-btn" onclick="runAllSteps()">▶️ Aja kaikki</button>
                            </div>
                        </div>
                    </div>
                </div>
                
                <!-- Accordion 3: TARKISTA NYKYISET -->
                <div class="accordion-item">
                    <div class="accordion-header" onclick="toggleAccordion(this)">
                        <span class="accordion-title">3. TARKISTA NYKYISET</span>
                        <span class="accordion-icon">▼</span>
                    </div>
                    <div class="accordion-content">
                        <div class="accordion-subsection">
                            <h4>⏰ Nykyiset ajastimet lämpöpumpussa</h4>
                            <button class="job-btn" onclick="loadDeviceTimer()" style="margin-bottom: 15px; width: 100%; background: linear-gradient(135deg, #667eea, #764ba2);">🔍 Hae laitteen ajastimet</button>
                            <div id="device-timer-display" style="color: #a0aec0; font-size: 0.9em;">Paina nappia hakeaksesi ajastimet...</div>
                        </div>
                    </div>
                </div>
                
                <!-- Accordion 4: LAITTEEN TIEDOT -->
                <div class="accordion-item">
                    <div class="accordion-header" onclick="toggleAccordion(this)">
                        <span class="accordion-title">4. LAITTEEN TIEDOT</span>
                        <span class="accordion-icon">▼</span>
                    </div>
                    <div class="accordion-content">
                        <div class="accordion-subsection">
                            <h4>💡 LED</h4>
                            <div class="setting-item">
                                <label>Kirkkaus (0-100):</label>
                                <input type="range" id="led_brightness" value="${config.led_brightness || 20}" min="0" max="100">
                                <output id="led_brightness_value">${config.led_brightness || 20}</output>
                            </div>
                        </div>
                        
                        <div class="accordion-subsection">
                            <h4>☁️ Cloudflare</h4>
                            <div class="setting-item">
                                <label>
                                    <input type="checkbox" id="cloudflare_enabled" ${config.cloudflare_enabled ? 'checked' : ''}>
                                    Lähetä data Cloudflareen
                                </label>
                            </div>
                            <div class="setting-item">
                                <label>API URL:</label>
                                <input type="text" id="cloudflare_url" value="${config.cloudflare_url || ''}" placeholder="https://...">
                            </div>
                        </div>
                        
                        <div class="accordion-subsection">
                            <h4>📊 Järjestelmätiedot</h4>
                            <div class="setting-item">
                                <label>Vapaa muisti:</label>
                                <span class="status-value">${Math.round(config.heap_free / 1024)} KB</span>
                            </div>
                            <div class="setting-item">
                                <label>Toiminta-aika:</label>
                                <span class="status-value">${Math.floor(config.uptime_seconds / 3600)}h ${Math.floor((config.uptime_seconds % 3600) / 60)}min</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        
        // LED brightness slider live update
        const brightnessSlider = document.getElementById('led_brightness');
        const brightnessOutput = document.getElementById('led_brightness_value');
        brightnessSlider.addEventListener('input', (e) => {
            brightnessOutput.textContent = e.target.value;
        });
        
    } catch (error) {
        console.error('[SETTINGS] Failed to load:', error);
        container.innerHTML = `
            <div class="settings-error">
                <h2>❌ Virhe</h2>
                <p>Asetusten lataus epäonnistui: ${error.message}</p>
            </div>
        `;
    }
}

// Update step indicator UI
function updateStepStatus(step, status, message) {
    jobStepStatus[step] = status;
    const stepEl = document.getElementById(`step-${step}`);
    if (!stepEl) return;
    
    const indicator = stepEl.querySelector('.step-indicator');
    const statusEl = stepEl.querySelector('.step-status');
    
    indicator.setAttribute('data-status', status);
    
    if (status === 'loading') {
        indicator.textContent = '⏳';
        statusEl.textContent = 'Suoritetaan...';
    } else if (status === 'success') {
        indicator.textContent = '✓';
        statusEl.textContent = message || 'Valmis';
    } else if (status === 'error') {
        indicator.textContent = '✗';
        statusEl.textContent = message || 'Virhe';
    } else {
        statusEl.textContent = 'Odottaa';
    }
}

// Step 1: Save settings only
async function saveSettingsOnly() {
    if (!isLocalESP32) {
        alert('Asetukset voi tallentaa vain ESP32:n paikallisessa käyttöliittymässä');
        return;
    }
    
    updateStepStatus('settings', 'loading');
    
    try {
        // Network settings
        const networkData = {
            wifi_ssid: document.getElementById('wifi_ssid').value,
            device_ip: document.getElementById('device_ip').value,
            device_username: document.getElementById('device_username').value
        };
        
        const wifiPassword = document.getElementById('wifi_password').value;
        if (wifiPassword) networkData.wifi_password = wifiPassword;
        
        const devicePassword = document.getElementById('device_password').value;
        if (devicePassword) networkData.device_password = devicePassword;
        
        // Optimization settings
        const [scheduleHour, scheduleMinute] = document.getElementById('schedule_time').value.split(':');
        const optimizationData = {
            reduction_hours: parseFloat(document.getElementById('reduction_hours').value),
            max_periods: parseInt(document.getElementById('max_periods').value),
            max_period_hours: parseFloat(document.getElementById('max_period_hours').value),
            min_gap_hours: parseFloat(document.getElementById('min_gap_hours').value),
            schedule_hour: parseInt(scheduleHour),
            schedule_minute: parseInt(scheduleMinute)
        };
        
        // LED settings
        const ledData = {
            brightness: parseInt(document.getElementById('led_brightness').value)
        };
        
        // Cloudflare settings
        const cloudflareData = {
            enabled: document.getElementById('cloudflare_enabled').checked,
            url: document.getElementById('cloudflare_url').value
        };
        
        // Save settings without triggering job
        const responses = await Promise.all([
            fetch(`${API_BASE}/settings/network`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(networkData)
            }),
            fetch(`${API_BASE}/settings/optimization`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(optimizationData)
            }),
            fetch(`${API_BASE}/settings/led`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(ledData)
            }),
            fetch(`${API_BASE}/settings/cloudflare`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(cloudflareData)
            })
        ]);
        
        // Check all responses
        const allOk = responses.every(r => r.ok);
        if (allOk) {
            updateStepStatus('settings', 'success', 'Tallennettu');
        } else {
            throw new Error('Jokin tallennus epäonnistui');
        }
        
    } catch (error) {
        console.error('[SETTINGS] Save failed:', error);
        updateStepStatus('settings', 'error', error.message);
    }
}

// Step 2: Fetch prices only
async function fetchPricesOnly() {
    if (!isLocalESP32) {
        alert('Hintojen haku voidaan tehdä vain ESP32:n paikallisessa käyttöliittymässä');
        return;
    }
    
    updateStepStatus('prices', 'loading');
    
    try {
        const response = await fetch(`${API_BASE}/job/fetch-prices`, { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            updateStepStatus('prices', 'success', `${data.days || 0} päivää ladattu`);
        } else {
            throw new Error(data.message || 'Haku epäonnistui');
        }
    } catch (error) {
        console.error('[JOB] Fetch prices failed:', error);
        updateStepStatus('prices', 'error', error.message);
    }
}

// Step 3: Optimize and update device only
async function optimizeOnly() {
    if (!isLocalESP32) {
        alert('Optimointi voidaan tehdä vain ESP32:n paikallisessa käyttöliittymässä');
        return;
    }
    
    updateStepStatus('optimize', 'loading');
    
    try {
        const response = await fetch(`${API_BASE}/job/optimize`, { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            updateStepStatus('optimize', 'success', `${data.periods || 0} jaksoa`);
        } else {
            throw new Error(data.message || 'Optimointi epäonnistui');
        }
    } catch (error) {
        console.error('[JOB] Optimize failed:', error);
        updateStepStatus('optimize', 'error', error.message);
    }
}

// Step 4: Upload to cloud only
async function uploadToCloudOnly() {
    if (!isLocalESP32) {
        alert('Pilveen tallennus voidaan tehdä vain ESP32:n paikallisessa käyttöliittymässä');
        return;
    }
    
    updateStepStatus('upload', 'loading');
    
    try {
        const response = await fetch(`${API_BASE}/job/upload`, { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            updateStepStatus('upload', 'success', 'Tallennettu');
        } else {
            throw new Error(data.message || 'Tallennus epäonnistui');
        }
    } catch (error) {
        console.error('[JOB] Upload failed:', error);
        updateStepStatus('upload', 'error', error.message);
    }
}

// Run all steps sequentially
async function runAllSteps() {
    if (!isLocalESP32) {
        alert('Koko prosessi voidaan ajaa vain ESP32:n paikallisessa käyttöliittymässä');
        return;
    }
    
    if (!confirm('Aja kaikki vaiheet (Lataa hinnat → Optimoi → Tallenna pilveen)?')) {
        return;
    }
    
    // Reset all statuses
    updateStepStatus('prices', 'pending');
    updateStepStatus('optimize', 'pending');
    updateStepStatus('upload', 'pending');
    
    // Run steps sequentially
    await fetchPricesOnly();
    if (jobStepStatus.prices !== 'success') return;
    
    await optimizeOnly();
    if (jobStepStatus.optimize !== 'success') return;
    
    await uploadToCloudOnly();
}

// Load and display current timer settings from device
async function loadDeviceTimer() {
    if (!isLocalESP32) {
        alert('Ajastimien haku voidaan tehdä vain ESP32:n paikallisessa käyttöliittymässä');
        return;
    }
    
    const displayEl = document.getElementById('device-timer-display');
    if (!displayEl) return;
    
    displayEl.innerHTML = '⏳ Haetaan ajastimia lämpöpumpulta...';
    
    try {
        const response = await fetch(`${API_BASE}/device/timer`);
        const data = await response.json();
        
        if (!response.ok) {
            throw new Error(data.error || 'Haku epäonnistui');
        }
        
        if (data.total_periods === 0) {
            displayEl.innerHTML = '<p style="color: #fbbf24;">⚠️ Ei aktiivisia ajastimia lämpöpumpussa</p>';
            return;
        }
        
        // Group periods by weekday
        const byWeekday = {};
        data.periods.forEach(period => {
            if (!byWeekday[period.weekday]) {
                byWeekday[period.weekday] = [];
            }
            byWeekday[period.weekday].push(period);
        });
        
        // Build display
        let html = `<p style="color: #10b981; margin-bottom: 15px;">✅ Löydettiin ${data.total_periods} ajastinjaksoa</p>`;
        html += '<div style="display: grid; gap: 10px;">';
        
        const weekdayOrder = ['Ma', 'Ti', 'Ke', 'To', 'Pe', 'La', 'Su'];
        weekdayOrder.forEach(day => {
            if (!byWeekday[day]) return;
            
            const periods = byWeekday[day];
            html += `
                <div style="background: rgba(255,255,255,0.05); padding: 12px; border-radius: 8px; border-left: 3px solid #00d9ff;">
                    <div style="font-weight: 600; margin-bottom: 8px; color: #00d9ff;">${day}</div>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px;">
            `;
            
            periods.forEach(period => {
                html += `
                    <div style="background: rgba(0,217,255,0.1); padding: 8px; border-radius: 6px; font-size: 0.9em;">
                        <span style="color: #fff;">${period.start} - ${period.end}</span>
                    </div>
                `;
            });
            
            html += '</div></div>';
        });
        
        html += '</div>';
        displayEl.innerHTML = html;
        
    } catch (error) {
        console.error('[TIMER] Load failed:', error);
        displayEl.innerHTML = `<p style="color: #ef4444;">❌ Virhe: ${error.message}</p>`;
    }
}

// Accordion toggle function
function toggleAccordion(header) {
    const accordionItem = header.parentElement;
    const allItems = document.querySelectorAll('.accordion-item');
    
    // Close all other accordions
    allItems.forEach(item => {
        if (item !== accordionItem) {
            item.classList.remove('active');
        }
    });
    
    // Toggle clicked accordion
    accordionItem.classList.toggle('active');
}

// Start when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDashboard);
} else {
    initDashboard();
}
