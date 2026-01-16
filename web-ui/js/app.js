// NIPO Dashboard - Full telemetry, prices, and schedules visualization

let priceChart = null;
let historyChart = null;
let latestTelemetry = null;
let currentPrices = []; // Store prices for history chart
let currentSchedules = []; // Store schedules for history chart

// Date navigation state
let selectedDate = new Date(); // Current selected date for optimization view

// Load saved preferences from localStorage
const savedPrefs = JSON.parse(localStorage.getItem('nipo_chart_prefs') || '{}');
let currentTimeRange = savedPrefs.timeRange || 24; // Default 24 hours
let hiddenDatasets = savedPrefs.hiddenDatasets || []; // Array of hidden dataset labels

// Save preferences to localStorage
function savePreferences() {
    localStorage.setItem('nipo_chart_prefs', JSON.stringify({
        timeRange: currentTimeRange,
        hiddenDatasets: hiddenDatasets,
        hideZeros: document.getElementById('hide-zeros')?.checked ?? true,
        selectedDate: selectedDate.toISOString()
    }));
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
        console.log('[TELEMETRY] Fetching from API...');
        // Fetch more entries to find one with status data (not just temperature-interval)
        const response = await fetch(`${API_BASE}/telemetry?limit=10`);
        const data = await response.json();
        console.log('[TELEMETRY] Received:', data);
        
        if (data.entries && data.entries.length > 0) {
            // Find first entry with status data (snapshot or status-interval)
            latestTelemetry = data.entries.find(e => 
                e.reason === 'snapshot' || 
                e.reason === 'status-interval' ||
                e.tep2 != null || 
                e.pwr != null
            ) || data.entries[0]; // Fallback to first entry
            
            console.log('[TELEMETRY] Latest entry:', latestTelemetry);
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
    
    // Extract status and temperatures (may be nested or flat)
    const status = latestTelemetry.status || latestTelemetry;
    const temps = latestTelemetry.temperatures || latestTelemetry;
    
    // Temperature/Power values
    const tep2El = document.getElementById('tep2-value');
    const tep8El = document.getElementById('tep8-value');
    const pwrEl = document.getElementById('pwr-value');
    const modeEl = document.getElementById('mode-value');
    
    console.log('[TELEMETRY] Elements found:', {
        tep2: !!tep2El,
        tep8: !!tep8El,
        pwr: !!pwrEl,
        mode: !!modeEl
    });
    
    if (tep2El) tep2El.textContent = 
        status.tep2 != null ? `${status.tep2.toFixed(1)}°C` : '--';
    if (tep8El) tep8El.textContent = 
        status.tep8 != null ? `${status.tep8.toFixed(1)}°C` : '--';
    if (pwrEl) pwrEl.textContent = 
        status.pwr != null ? `${status.pwr.toFixed(1)}%` : '--';
    
    // Mode display
    const modeText = getModeText(status);
    if (modeEl) modeEl.textContent = modeText;
    
    console.log('[TELEMETRY] Values set:', {
        tep2: status.tep2,
        tep8: status.tep8,
        pwr: status.pwr,
        mode: modeText
    });
    
    console.log('[TELEMETRY] Display updated');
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
// Fetch prices and schedules - now handled by date-specific functions below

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
        console.log(`[HISTORY] Fetching telemetry for ${hours}h...`);
        // Calculate limit based on hours (4 entries per hour at 15min intervals)
        // Use higher multiplier to account for data collection frequency variations
        const limit = Math.min(Math.ceil(hours * 10), 10000);
        console.log(`[HISTORY] Limit: ${limit} entries, URL: ${API_BASE}/telemetry?limit=${limit}`);
        
        const response = await fetch(`${API_BASE}/telemetry?limit=${limit}`);
        console.log(`[HISTORY] Response status: ${response.status}`);
        
        const data = await response.json();
        console.log(`[HISTORY] Received ${data.entries?.length || 0} entries`);
        
        if (data.entries && data.entries.length > 0) {
            console.log(`[HISTORY] Rendering chart with ${data.entries.length} entries`);
            renderHistoryChart(data.entries.reverse(), hours); // Oldest first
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
    console.log('[HISTORY-RENDER] Chart created successfully');
    } catch (error) {
        console.error('[HISTORY-RENDER] Chart creation error:', error);
    }
}

// Initialize dashboard
async function initDashboard() {
    console.log('[INIT] Starting dashboard initialization...');
    
    // Initialize tabs and date navigation
    try {
        initTabs();
        console.log('[INIT] Tabs initialized');
    } catch (e) {
        console.error('[INIT] Tabs init failed:', e);
    }
    
    try {
        initDateNavigation();
        console.log('[INIT] Date navigation initialized');
    } catch (e) {
        console.error('[INIT] Date navigation init failed:', e);
    }
    
    console.log('[INIT] Fetching initial data...');
    await fetchLatestTelemetry();
    console.log('[INIT] Latest telemetry fetched');
    
    await fetchPricesAndSchedulesForDate(selectedDate);
    console.log('[INIT] Prices/schedules fetched');
    
    await fetchTelemetryHistory(currentTimeRange);
    console.log('[INIT] Telemetry history fetched');
    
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
        fetchPricesAndSchedulesForDate(selectedDate);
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

// ============================================================================
// TAB NAVIGATION
// ============================================================================

function initTabs() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');
    
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tabName = btn.dataset.tab;
            
            // Remove active class from all
            tabButtons.forEach(b => b.classList.remove('active'));
            tabContents.forEach(c => c.classList.remove('active'));
            
            // Add active class to clicked
            btn.classList.add('active');
            document.getElementById(`${tabName}-tab`)?.classList.add('active');
        });
    });
}

// ============================================================================
// DATE NAVIGATION
// ============================================================================

function formatDateDisplay(date) {
    const weekdays = ['su', 'ma', 'ti', 'ke', 'to', 'pe', 'la'];
    const day = weekdays[date.getDay()];
    const dateStr = date.toLocaleDateString('fi-FI', { day: '2-digit', month: '2-digit', year: 'numeric' });
    return `${day} ${dateStr}`;
}

function updateDateDisplay() {
    const dateElement = document.getElementById('current-date');
    if (dateElement) {
        dateElement.textContent = formatDateDisplay(selectedDate);
    }
}

function changeDate(days) {
    const newDate = new Date(selectedDate);
    newDate.setDate(newDate.getDate() + days);
    
    // Don't allow navigation beyond tomorrow (prices available for today and tomorrow)
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(23, 59, 59, 999); // End of tomorrow
    
    if (newDate > tomorrow) {
        return; // Can't go further into future
    }
    
    selectedDate = newDate;
    updateDateDisplay();
    updateNavigationButtons();
    savePreferences();
    fetchPricesAndSchedulesForDate(selectedDate);
}

function updateNavigationButtons() {
    const nextBtn = document.getElementById('next-day');
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(23, 59, 59, 999);
    
    if (nextBtn) {
        if (selectedDate >= tomorrow) {
            nextBtn.disabled = true;
            nextBtn.style.opacity = '0.3';
            nextBtn.style.cursor = 'not-allowed';
        } else {
            nextBtn.disabled = false;
            nextBtn.style.opacity = '1';
            nextBtn.style.cursor = 'pointer';
        }
    }
}

function goToToday() {
    selectedDate = new Date();
    updateDateDisplay();
    updateNavigationButtons();
    savePreferences();
    fetchPricesAndSchedulesForDate(selectedDate);
}

function fetchPricesAndSchedulesForDate(date) {
    const dateStr = date.toISOString().split('T')[0]; // YYYY-MM-DD
    fetchPrices(dateStr);
    fetchSchedules(dateStr);
}

function initDateNavigation() {
    // Load saved date or use today
    if (savedPrefs.selectedDate) {
        selectedDate = new Date(savedPrefs.selectedDate);
    }
    updateDateDisplay();
    updateNavigationButtons();
    
    // Previous day button
    document.getElementById('prev-day')?.addEventListener('click', () => changeDate(-1));
    
    // Next day button
    document.getElementById('next-day')?.addEventListener('click', () => changeDate(1));
    
    // Today button
    document.getElementById('today-btn')?.addEventListener('click', goToToday);
    
    // Swipe detection
    initSwipeDetection();
}

// ============================================================================
// SWIPE DETECTION
// ============================================================================

function initSwipeDetection() {
    const container = document.getElementById('price-chart-container');
    if (!container) return;
    
    let touchStartX = 0;
    let touchEndX = 0;
    const minSwipeDistance = 50;
    
    container.addEventListener('touchstart', (e) => {
        touchStartX = e.changedTouches[0].screenX;
    }, { passive: true });
    
    container.addEventListener('touchend', (e) => {
        touchEndX = e.changedTouches[0].screenX;
        handleSwipe();
    }, { passive: true });
    
    function handleSwipe() {
        const swipeDistance = touchEndX - touchStartX;
        
        if (Math.abs(swipeDistance) < minSwipeDistance) return;
        
        if (swipeDistance > 0) {
            // Swiped right -> previous day
            changeDate(-1);
        } else {
            // Swiped left -> next day
            changeDate(1);
        }
    }
}

// ============================================================================
// MODIFY FETCH FUNCTIONS TO ACCEPT DATE
// ============================================================================

async function fetchPrices(dateStr = null) {
    try {
        const date = dateStr || new Date().toISOString().split('T')[0];
        const response = await fetch(`${API_BASE}/prices?date=${date}`);
        const data = await response.json();
        
        if (data.prices && data.prices.length > 0) {
            currentPrices = data.prices;
            renderPriceChart(data.prices);
        } else {
            // No price data available
            currentPrices = [];
            showNoPriceData(date);
        }
    } catch (error) {
        console.error('Prices fetch error:', error);
        showNoPriceData(dateStr);
    }
}

function showNoPriceData(date) {
    if (priceChart) {
        priceChart.destroy();
        priceChart = null;
    }
    
    const container = document.getElementById('price-chart-container');
    if (container) {
        // Save canvas if it exists, or create placeholder
        const existingCanvas = container.querySelector('canvas');
        if (existingCanvas) {
            existingCanvas.style.display = 'none';
        }
        
        // Add or update no-data message
        let noDataDiv = container.querySelector('.no-price-data');
        if (!noDataDiv) {
            noDataDiv = document.createElement('div');
            noDataDiv.className = 'no-price-data';
            container.appendChild(noDataDiv);
        }
        
        noDataDiv.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: center; height: 300px; color: #a0aec0;">
                <div style="text-align: center;">
                    <div style="font-size: 3rem; margin-bottom: 10px;">📊</div>
                    <div style="font-size: 1.2rem;">Ei hintatietoja tälle päivälle</div>
                    <div style="font-size: 0.9rem; margin-top: 5px;">${date}</div>
                </div>
            </div>
        `;
    }
}

async function fetchSchedules(dateStr = null) {
    try {
        const date = dateStr || new Date().toISOString().split('T')[0];
        const response = await fetch(`${API_BASE}/schedules?date=${date}`);
        const data = await response.json();
        
        if (data.schedules && data.schedules.length > 0) {
            currentSchedules = data.schedules;
            if (priceChart) {
                renderPriceChart(currentPrices);
            }
        }
    } catch (error) {
        console.error('Schedules fetch error:', error);
    }
}

// Start when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDashboard);

} else {
    initDashboard();
}
