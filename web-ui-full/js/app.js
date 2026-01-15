// NIPO Dashboard - Full telemetry, prices, and schedules visualization

let priceChart = null;
let historyChart = null;
let latestTelemetry = null;
let currentSchedules = [];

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
            updateConnectionStatus(true);
        }
    } catch (error) {
        console.error('Telemetry fetch error:', error);
        updateConnectionStatus(false);
    }
}

function updateTelemetryDisplay() {
    if (!latestTelemetry) return;
    
    // Temperature/Power values
    document.getElementById('tep2-value').textContent = 
        latestTelemetry.tep2 != null ? `${latestTelemetry.tep2.toFixed(1)}°C` : '--';
    document.getElementById('tep8-value').textContent = 
        latestTelemetry.tep8 != null ? `${latestTelemetry.tep8.toFixed(1)}°C` : '--';
    document.getElementById('pwr-value').textContent = 
        latestTelemetry.pwr != null ? `${latestTelemetry.pwr}%` : '--';
    
    // Mode display
    const modeText = getModeText(latestTelemetry);
    document.getElementById('mode-value').textContent = modeText;
}

function getModeText(data) {
    if (data.st1 === '1') return 'Käynnissä';
    if (data.st1 === '0') return 'Pysähdyksissä';
    return '--';
}

function updateConnectionStatus(connected) {
    const badge = document.getElementById('connection-status');
    if (connected) {
        badge.textContent = '🟢 Yhdistetty';
        badge.className = 'status-badge connected';
    } else {
        badge.textContent = '🔴 Ei yhteyttä';
        badge.className = 'status-badge disconnected';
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
            currentSchedules = schedulesData.schedules || [];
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
            backgroundColor: 'rgba(102, 126, 234, 0.2)',
            borderColor: '#667eea',
            borderWidth: 2,
            label: {
                display: true,
                content: `${schedule.duration_hours}h säästö`,
                position: 'start',
                color: '#fff',
                backgroundColor: '#667eea',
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
async function fetchTelemetryHistory() {
    try {
        const response = await fetch(`${API_BASE}/telemetry?limit=200`);
        const data = await response.json();
        
        if (data.entries && data.entries.length > 0) {
            renderHistoryChart(data.entries.reverse()); // Oldest first
        }
    } catch (error) {
        console.error('History fetch error:', error);
    }
}

function renderHistoryChart(entries) {
    const ctx = document.getElementById('history-chart');
    if (!ctx) return;
    
    if (historyChart) {
        historyChart.destroy();
    }
    
    const timestamps = entries.map(e => new Date(e.timestamp * 1000));
    
    const datasets = [
        {
            label: 'Lähtevä vesi (°C)',
            data: entries.map(e => e.tep2),
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            borderWidth: 2,
            fill: false,
            yAxisID: 'y'
        },
        {
            label: 'Ulkolämpö (°C)',
            data: entries.map(e => e.tep8),
            borderColor: '#06b6d4',
            backgroundColor: 'rgba(6, 182, 212, 0.1)',
            borderWidth: 2,
            fill: false,
            yAxisID: 'y'
        },
        {
            label: 'Tehokuorma (%)',
            data: entries.map(e => e.pwr),
            borderColor: '#eab308',
            backgroundColor: 'rgba(234, 179, 8, 0.1)',
            borderWidth: 2,
            fill: false,
            yAxisID: 'y1'
        }
    ];
    
    historyChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: timestamps,
            datasets: datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                mode: 'index',
                intersect: false
            },
            plugins: {
                legend: {
                    labels: {
                        color: '#fff'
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
                    title: {
                        display: true,
                        text: 'Teho (%)',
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
    await fetchLatestTelemetry();
    await fetchPricesAndSchedules();
    await fetchTelemetryHistory();
    
    // Auto-refresh telemetry every 30 seconds
    setInterval(fetchLatestTelemetry, 30000);
}

// Start when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDashboard);
} else {
    initDashboard();
}
