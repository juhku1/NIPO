// NIPO Dashboard - Full telemetry, prices, and schedules visualization

let priceChart = null;
let historyChart = null;
let latestTelemetry = null;
let currentPrices = []; // Store prices for history chart
let currentSchedules = []; // Store schedules for history chart

// Load saved preferences from localStorage
const savedPrefs = JSON.parse(localStorage.getItem('nipo_chart_prefs') || '{}');
let currentTimeRange = savedPrefs.timeRange || 24; // Default 24 hours
let hiddenDatasets = savedPrefs.hiddenDatasets || []; // Array of hidden dataset labels

// Save preferences to localStorage
function savePreferences() {
    localStorage.setItem('nipo_chart_prefs', JSON.stringify({
        timeRange: currentTimeRange,
        hiddenDatasets: hiddenDatasets,
        hideZeros: document.getElementById('hide-zeros')?.checked ?? true
    }));
}

// Tab Navigation
function setupTabNavigation() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');
    
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tabName = btn.dataset.tab;
            
            // Remove active class from all buttons and contents
            tabButtons.forEach(b => b.classList.remove('active'));
            tabContents.forEach(c => c.classList.remove('active'));
            
            // Add active class to clicked button and corresponding content
            btn.classList.add('active');
            document.getElementById(`${tabName}-tab`).classList.add('active');
            
            // Trigger chart refresh if needed
            if (tabName === 'prices') {
                setTimeout(() => priceChart?.resize?.(), 100);
            } else if (tabName === 'history') {
                setTimeout(() => historyChart?.resize?.(), 100);
            }
        });
    });
}

// Update clock
function updateClock() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    document.getElementById('current-time').textContent = timeStr;
}
setInterval(updateClock, 1000);
updateClock();

// Fetch latest telemetry
async function fetchLatestTelemetry() {
    try {
        const response = await fetch(`${API_BASE}/telemetry?limit=1`);
        const data = await response.json();
        
        if (data.entries && data.entries.length > 0) {
            latestTelemetry = data.entries[0];
            updateTelemetryDisplay();
            updateConnectionStatus();
        }
    } catch (error) {
        console.error('Telemetry fetch error:', error);
        updateConnectionStatus();
    }
}

function updateTelemetryDisplay() {
    if (!latestTelemetry) return;
    
    // Extract status and temperatures (may be nested or flat)
    const status = latestTelemetry.status || latestTelemetry;
    const temps = latestTelemetry.temperatures || latestTelemetry;
    
    // Temperature/Power values
    document.getElementById('tep2-value').textContent = 
        status.tep2 != null ? `${status.tep2.toFixed(1)}°C` : '--';
    document.getElementById('tep8-value').textContent = 
        status.tep8 != null ? `${status.tep8.toFixed(1)}°C` : '--';
    document.getElementById('pwr-value').textContent = 
        status.pwr != null ? `${status.pwr.toFixed(0)}W` : '--';
    
    // Mode display
    const modeText = getModeText(status);
    document.getElementById('mode-value').textContent = modeText;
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
async function fetchPricesAndSchedules() {
    try {
        const today = new Date().toISOString().split('T')[0];
        
        // Fetch both prices and schedules in parallel
        const [pricesResponse, schedulesResponse] = await Promise.all([
            fetch(`${API_BASE}/prices?date=${today}`),
            fetch(`${API_BASE}/schedules?date=${today}`)
        ]);
        
        const pricesData = await pricesResponse.json();
        const schedulesData = await schedulesResponse.json();
        
        if (pricesData.prices && pricesData.prices.length > 0) {
            currentPrices = pricesData.prices; // Store for history chart
            currentSchedules = schedulesData.schedules || []; // Store for history chart
            renderPriceChartWithSchedules(pricesData.prices, currentSchedules);
        }
    } catch (error) {
        console.error('Prices/schedules fetch error:', error);
    }
}

function renderPriceChartWithSchedules(prices, schedules) {
    const ctx = document.getElementById('price-chart');
    if (!ctx) return;
    
    if (priceChart) {
        priceChart.destroy();
    }
    
    const labels = prices.map(p => new Date(p.timestamp));
    const values = prices.map(p => p.price);
    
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
    
    priceChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Sähkön hinta (€/MWh)',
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
            plugins: {
                legend: {
                    display: true,
                    labels: {
                        color: '#fff'
                    }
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
                        text: '€/MWh',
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
    
    let html = '<div class="legend-title">📅 Säästöjaksot (halvat tunnit):</div><div class="legend-items">';
    schedules.forEach((schedule, index) => {
        const startTime = new Date(schedule.start).toLocaleTimeString('fi-FI', { 
            hour: '2-digit', minute: '2-digit' 
        });
        const endTime = new Date(schedule.end).toLocaleTimeString('fi-FI', { 
            hour: '2-digit', minute: '2-digit' 
        });
        
        html += `
            <div class="legend-item">
                <span class="legend-box"></span>
                <span>${startTime} - ${endTime}</span>
                <span class="legend-details">(${schedule.duration_hours}h, ka. ${schedule.avg_price.toFixed(2)} €/MWh)</span>
            </div>
        `;
    });
    html += '</div>';
    legendContainer.innerHTML = html;
}

// Fetch telemetry history and render chart
async function fetchTelemetryHistory(hours = 24) {
    try {
        // Calculate limit based on hours (4 entries per hour at 15min intervals)
        // Use higher multiplier to account for data collection frequency variations
        const limit = Math.min(Math.ceil(hours * 10), 10000);
        const response = await fetch(`${API_BASE}/telemetry?limit=${limit}`);
        const data = await response.json();
        
        if (data.entries && data.entries.length > 0) {
            renderHistoryChart(data.entries.reverse(), hours); // Oldest first
        }
        
        // Update title
        const title = document.getElementById('history-title');
        if (title) {
            const label = hours === 168 ? 'Viikko' : hours === 1 ? '1h' : hours === 6 ? '6h' : '24h';
            title.textContent = `📊 Lämpötilahistoria (${label})`;
        }
    } catch (error) {
        console.error('History fetch error:', error);
    }
}

function renderHistoryChart(entries, hours = 24) {
    const ctx = document.getElementById('history-chart');
    if (!ctx) return;
    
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
            label: 'Lähtevä vesi (°C)',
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
            label: 'Saapuva vesi (°C)',
            data: entries.map(e => getField(e, 'tep4')),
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
            label: 'Lämmönvaihdin (°C)',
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
            label: 'Lämpökäyrä (°C)',
            data: entries.map(e => getField(e, 'tep9')),
            borderColor: '#14b8a6',
            backgroundColor: 'rgba(20, 184, 166, 0.1)',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 6,
            fill: false,
            spanGaps: true,
            yAxisID: 'y'
        },
        {
            label: 'Ulkolämpö (°C)',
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
            label: 'Tehokuorma (%)',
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
            label: 'Sähkön hinta (% päivän max)',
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
    
    historyChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: timestamps,
            datasets: filteredDatasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                mode: 'index',
                intersect: false
            },
            plugins: {
                annotation: {
                    annotations: annotations
                },
                legend: {
                    labels: {
                        color: '#fff'
                    },
                    onClick: (e, legendItem, legend) => {
                        const index = legendItem.datasetIndex;
                        const chart = legend.chart;
                        const meta = chart.getDatasetMeta(index);
                        meta.hidden = !meta.hidden;
                        chart.update();
                        
                        // Save hidden state to preferences
                        const datasetLabel = chart.data.datasets[index].label;
                        if (meta.hidden) {
                            if (!hiddenDatasets.includes(datasetLabel)) {
                                hiddenDatasets.push(datasetLabel);
                            }
                        } else {
                            hiddenDatasets = hiddenDatasets.filter(l => l !== datasetLabel);
                        }
                        savePreferences();
                    }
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
}

// Initialize dashboard
async function initDashboard() {
    // Setup tab navigation
    setupTabNavigation();
    
    await fetchLatestTelemetry();
    await fetchPricesAndSchedules();
    await fetchTelemetryHistory(currentTimeRange);
    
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
        fetchPricesAndSchedules();
        fetchTelemetryHistory(currentTimeRange);
    }, 30000);
    
    // Update connection status every 5 seconds to show elapsed time
    setInterval(() => {
        updateConnectionStatus();
    }, 5000);
    
    // Re-render chart when checkbox changes
    document.getElementById('hide-zeros')?.addEventListener('change', () => {
        savePreferences();
        fetchTelemetryHistory(currentTimeRange);
    });
}

// Start when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDashboard);
} else {
    initDashboard();
}
