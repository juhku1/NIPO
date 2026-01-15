// NIPO - Nordpool Impromat Optimization UI
// Full JavaScript logic extracted from ESP32 embedded HTML

const deviceTabMeta = document.getElementById('device-tab-meta');
const historyTabMeta = document.getElementById('history-tab-meta');
const DEVICE_TAB_INDEX = deviceTabMeta ? parseInt(deviceTabMeta.dataset.deviceIndex || '-1', 10) : -1;
const HISTORY_TAB_INDEX = historyTabMeta ? parseInt(historyTabMeta.dataset.historyIndex || '-1', 10) : -1;
const DEVICE_POLL_INTERVAL = 60000; // 60 s
const HISTORY_FETCH_LIMIT = 200;
const HISTORY_STATUS_KEYS = ['pwr','tep2','tep4','tep8','st1','st2','st3','st4','st5'];
const HISTORY_TEMP_KEYS = ['tep1','tep5','tep6','tep7','tep9'];
const HISTORY_LABELS = {
    pwr: 'Tehokuorma',
    tep1: 'Lämmönvaihdin',
    tep2: 'Lähtevä vesi',
    tep4: 'Saapuva vesi',
    tep5: 'ETS-E',
    tep6: 'ETS-F',
    tep7: 'ETS-G',
    tep8: 'Ulkotila',
    tep9: 'Lämpökäyrä',
    st1: 'Käyntitila (st1)',
    st2: 'Tehotaso (st2)',
    st3: 'Käyttövesi (st3)',
    st4: 'Yö-/hiljainen (st4)',
    st5: 'Säästötila (st5)'
};
let devicePollTimer = null;
let historyLoaded = false;
let historyLoading = false;
let historyEntries = [];
const METRIC_COLORS = {
    tep2: '#ef4444',
    tep4: '#3b82f6',
    tep1: '#8b5cf6',
    tep8: '#06b6d4',
    tep5: '#10b981',
    tep6: '#f59e0b',
    tep7: '#ec4899',
    tep9: '#14b8a6',
    pwr: '#eab308'
};
const METRIC_UNITS = {
    pwr: '%'
};

window.addEventListener('storage', (event) => {
    if (event.key === 'nipo-refresh-chart' && event.newValue) {
        location.reload();
    }
});

function switchTab(tabIndex) {
    const contents = document.querySelectorAll('.tab-content');
    contents.forEach(content => content.classList.remove('active'));
    const buttons = document.querySelectorAll('.tab-button');
    buttons.forEach(button => button.classList.remove('active'));
    document.getElementById('day-' + tabIndex).classList.add('active');
    buttons[tabIndex].classList.add('active');
    handleDeviceTabVisibility(tabIndex);
    handleHistoryTabVisibility(tabIndex);
}

async function runNow() {
    if (confirm('Aja optimointi nyt?')) {
        const response = await fetch(`${API_BASE}/api/run`, { method: 'POST' });
        const data = await response.json();
        alert(data.message || 'Job started');
        setTimeout(() => location.reload(), 2000);
    }
}

function handleDeviceTabVisibility(tabIndex) {
    if (DEVICE_TAB_INDEX === -1) return;
    if (tabIndex === DEVICE_TAB_INDEX) startDevicePolling(); else stopDevicePolling();
}

function handleHistoryTabVisibility(tabIndex) {
    if (HISTORY_TAB_INDEX === -1) return;
    if (tabIndex === HISTORY_TAB_INDEX && !historyLoaded && !historyLoading) reloadTelemetryHistory();
}

function startDevicePolling() {
    if (devicePollTimer !== null) return;
    fetchDeviceTelemetry();
    devicePollTimer = setInterval(fetchDeviceTelemetry, DEVICE_POLL_INTERVAL);
}

function stopDevicePolling() {
    if (devicePollTimer !== null) {
        clearInterval(devicePollTimer);
        devicePollTimer = null;
    }
}

async function fetchDeviceTelemetry() {
    try {
        // Check if we're using Cloudflare (external access)
        const isCloudflare = API_BASE.includes('workers.dev') || API_BASE.includes('pages.dev');
        
        if (isCloudflare) {
            // Pseudo-realtime: use latest telemetry entry from history
            await fetchDeviceFromHistory();
        } else {
            // Local network: direct device access
            const response = await fetch(`${API_BASE}/api/device-telemetry`);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const data = await response.json();
            applyDeviceTelemetry(data);
        }
    } catch (error) {
        updateDeviceSummary('Laitteen päivitys epäonnistui');
    }
}

async function fetchDeviceFromHistory() {
    try {
        const cloudflareUrl = 'https://telemetri-api.juhku1.workers.dev/telemetry?limit=1';
        const response = await fetch(cloudflareUrl);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const payload = await response.json();
        
        if (payload.entries && payload.entries.length > 0) {
            const latest = payload.entries[0];
            
            // Convert to device-telemetry format
            const data = {
                deviceConfigured: true,
                status: {
                    available: true,
                    fields: {
                        pwr: { display: latest.pwr || '--' },
                        tep2: { display: latest.tep2 || '--' },
                        tep4: { display: latest.tep4 || '--' },
                        tep8: { display: latest.tep8 || '--' }
                    },
                    codes: {
                        st1: latest.st1,
                        st2: latest.st2,
                        st3: latest.st3,
                        st4: latest.st4,
                        st5: latest.st5
                    },
                    descriptions: {
                        st1: latest.st1,
                        st2: latest.st2,
                        st3: latest.st3,
                        st4: latest.st4,
                        st5: latest.st5
                    }
                },
                temperatures: {
                    available: true,
                    fields: {
                        tep1: { display: latest.tep1 || '--' },
                        tep5: { display: latest.tep5 || '--' },
                        tep6: { display: latest.tep6 || '--' },
                        tep7: { display: latest.tep7 || '--' },
                        tep9: { display: latest.tep9 || '--' }
                    }
                },
                fetchedAt: latest.timestamp
            };
            
            applyDeviceTelemetry(data);
            
            // Update summary with timestamp
            const timestamp = new Date(latest.timestamp * 1000);
            const now = new Date();
            const minutesAgo = Math.floor((now - timestamp) / 60000);
            updateDeviceSummary(`Päivitetty ${minutesAgo} min sitten (Cloudflare, historia)`);
        } else {
            updateDeviceSummary('Ei telemetria-dataa saatavilla');
        }
    } catch (error) {
        updateDeviceSummary('Historia-haku epäonnistui: ' + error.message);
    }
}

function updateDeviceSummary(text) {
    const summary = document.getElementById('device-summary');
    if (summary && text) summary.textContent = text;
}

function setDeviceField(key, entry) {
    const el = document.querySelector('[data-device-field="' + key + '"]');
    if (!el) return;
    const value = entry && entry.display ? entry.display : '--';
    el.innerHTML = value;
}

function setTempField(key, entry) {
    const el = document.querySelector('[data-temp-field="' + key + '"]');
    if (!el) return;
    const value = entry && entry.display ? entry.display : '--';
    el.innerHTML = value;
}

function updateStatusCardUI(fieldKey, rawValue, description) {
    const card = document.querySelector('.device-status-card[data-status-field="' + fieldKey + '"]');
    if (!card) return;
    const current = card.querySelector('.current-value');
    if (current) current.textContent = description || '--';
    const trimmed = (rawValue || '').toString().trim();
    let matched = false;
    card.querySelectorAll('.status-option[data-status-code]').forEach(option => {
        const code = option.dataset.statusCode || '';
        const isActive = trimmed && code === trimmed;
        option.classList.toggle('active', !!isActive);
        if (isActive) matched = true;
    });
    const unavailable = card.querySelector('.status-option.unavailable');
    if (unavailable) unavailable.style.display = trimmed ? 'none' : 'flex';
    const unknown = card.querySelector('.status-option.unknown');
    if (unknown) {
        if (trimmed && !matched) {
            const codeSpan = unknown.querySelector('.code');
            if (codeSpan) codeSpan.textContent = trimmed;
            unknown.style.display = 'flex';
        } else {
            unknown.style.display = 'none';
        }
    }
}

function applyDeviceTelemetry(data) {
    if (!data) return;
    if (!data.deviceConfigured) {
        updateDeviceSummary('Laite ei ole määritetty');
        stopDevicePolling();
        return;
    }
    if (data.status) {
        if (data.status.available) {
            const fields = data.status.fields || {};
            setDeviceField('pwr', fields.pwr);
            setDeviceField('tep2', fields.tep2);
            setDeviceField('tep4', fields.tep4);
            setDeviceField('tep8', fields.tep8);
            setDeviceField('statusBits', fields.statusBits);
            const codes = data.status.codes || {};
            const descriptions = data.status.descriptions || {};
            updateStatusCardUI('st1', codes.st1, descriptions.st1);
            updateStatusCardUI('st2', codes.st2, descriptions.st2);
            updateStatusCardUI('st3', codes.st3, descriptions.st3);
            updateStatusCardUI('st4', codes.st4, descriptions.st4);
            updateStatusCardUI('st5', codes.st5, descriptions.st5);
            const timestamp = data.fetchedAt ? new Date(data.fetchedAt * 1000) : new Date();
            updateDeviceSummary('Päivitetty ' + timestamp.toLocaleTimeString('fi-FI', { hour12: false }) + ' – tiedot haettu suoraan lämpöpumpulta.');
        } else if (data.status.error) {
            updateDeviceSummary(data.status.error);
        }
    }
    if (data.temperatures && data.temperatures.available) {
        const temps = data.temperatures.fields || {};
        ['tep1','tep5','tep6','tep7','tep9'].forEach(key => setTempField(key, temps[key]));
    }
}

let historyDataSource = 'unknown';

async function reloadTelemetryHistory() {
    if (HISTORY_TAB_INDEX === -1) return;
    if (historyLoading) return;
    const statusEl = document.getElementById('history-status');
    const tableBody = document.getElementById('history-table-body');
    if (!statusEl || !tableBody) return;
    historyLoading = true;
    statusEl.textContent = 'Ladataan historiaa...';
    statusEl.classList.remove('error');
    tableBody.innerHTML = '';
    try {
        try {
            const cloudflareUrl = 'https://telemetri-api.juhku1.workers.dev/telemetry?limit=' + HISTORY_FETCH_LIMIT;
            const cloudflareResponse = await fetch(cloudflareUrl, { signal: AbortSignal.timeout(3000) });
            if (cloudflareResponse.ok) {
                const payload = await cloudflareResponse.json();
                historyEntries = Array.isArray(payload.entries) ? payload.entries : [];
                historyDataSource = 'cloudflare';
                renderTelemetryHistory(payload);
                historyLoaded = true;
                return;
            }
        } catch (cloudflareError) {
            console.log('Cloudflare not available, falling back to local:', cloudflareError.message);
        }
        const localUrl = `${API_BASE}/api/telemetry?limit=` + HISTORY_FETCH_LIMIT;
        const localResponse = await fetch(localUrl);
        if (!localResponse.ok) throw new Error('HTTP ' + localResponse.status);
        const payload = await localResponse.json();
        historyEntries = Array.isArray(payload.entries) ? payload.entries : [];
        historyDataSource = 'local';
        renderTelemetryHistory(payload);
        historyLoaded = true;
    } catch (error) {
        statusEl.textContent = 'Historiaa ei saatu ladattua: ' + (error && error.message ? error.message : 'tuntematon virhe');
        statusEl.classList.add('error');
    } finally {
        historyLoading = false;
    }
}

function toggleHistorySource() {
    reloadTelemetryHistory();
}

function renderTelemetryHistory(payload) {
    const statusEl = document.getElementById('history-status');
    if (!statusEl) return;
    const entries = Array.isArray(payload && payload.entries) ? payload.entries : [];
    const total = payload && payload.meta && typeof payload.meta.total === 'number' ? payload.meta.total : entries.length;
    const source = historyDataSource === 'cloudflare' ? '☁️ Cloudflare' : '📱 ESP32';
    if (!entries.length) {
        statusEl.textContent = `Ei telemetry-historiaa saatavilla (${source})`;
        statusEl.classList.remove('error');
        clearHistoryViews();
        return;
    }
    const statusEntriesCount = entries.filter(hasStatusFields).length;
    if (statusEntriesCount === 0) {
        statusEl.textContent = `Lämpötiladataa ${entries.length} (statusmerkintöjä ei löytynyt) • ${source}`;
    } else {
        statusEl.textContent = `Statusmerkintöjä ${statusEntriesCount} / ${total} lokiriviä • ${source}`;
    }
    statusEl.classList.remove('error');
    renderHistoryChart(entries.slice().reverse());
    updateMetricVisibility(entries);
}

function clearHistoryViews() {
    const tableBody = document.getElementById('history-table-body');
    if (tableBody) tableBody.innerHTML = '';
    const canvas = document.getElementById('history-chart-canvas');
    if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    const empty = document.getElementById('history-chart-empty');
    if (empty) empty.style.display = 'block';
    const summary = document.getElementById('history-chart-summary');
    if (summary) summary.textContent = '';
}

function renderHistoryTable(entries) {
    const body = document.getElementById('history-table-body');
    if (!body) return;
    body.innerHTML = '';
    const statusEntries = entries.filter(hasStatusFields);
    if (!statusEntries.length) {
        const empty = document.createElement('div');
        empty.className = 'history-detail-empty';
        empty.textContent = 'Ei statusmerkintöjä tällä aikavälillä. Tarkastele lämpötiloja graafinäkymässä.';
        body.appendChild(empty);
        return;
    }
    statusEntries.forEach(entry => {
        const node = buildHistoryTableEntry(entry);
        if (node) body.appendChild(node);
    });
}

function buildHistoryTableEntry(entry) {
    if (!entry) return null;
    const container = document.createElement('div');
    container.className = 'history-table-entry';
    const row = document.createElement('div');
    row.className = 'history-table-row';
    row.innerHTML = `
        <span>${formatHistoryTimestamp(entry.ts)}</span>
        <span>${formatHistoryValue(entry.reason || '--')}</span>
        <span>${describeHistoryScope(entry)}</span>
        <span>${entry.mode === 'detailed' ? 'Tarkka' : 'Yleinen'}</span>
        <span>${formatHistorySummary(entry)}</span>
        <span class="history-row-arrow">&#9662;</span>
    `;
    row.addEventListener('click', () => toggleHistoryDetails(container));
    row.addEventListener('keypress', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggleHistoryDetails(container);
        }
    });
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    const detail = document.createElement('div');
    detail.className = 'history-detail';
    const detailGrid = document.createElement('div');
    detailGrid.className = 'history-detail-grid';
    const statusFields = HISTORY_STATUS_KEYS
        .map(key => ({ key, value: resolveStatusField(entry, key) }))
        .filter(field => field.value !== undefined && field.value !== null && field.value !== '');
    if (statusFields.length) {
        statusFields.forEach(field => detailGrid.appendChild(createHistoryField(labelForKey(field.key), field.value)));
        detail.appendChild(detailGrid);
    } else {
        const empty = document.createElement('div');
        empty.className = 'history-detail-empty';
        empty.textContent = 'Ei statuskenttiä tässä merkinnässä.';
        detail.appendChild(empty);
    }
    container.appendChild(row);
    container.appendChild(detail);
    return container;
}

function toggleHistoryDetails(entryNode) {
    if (!entryNode) return;
    entryNode.classList.toggle('expanded');
}

function formatHistorySummary(entry) {
    if (!entry) return '--';
    const parts = [];
    const pwr = formatHistoryValue(resolveStatusField(entry, 'pwr'));
    if (pwr && pwr !== '--') parts.push(`PWR ${pwr}`);
    const out = formatHistoryValue(resolveStatusField(entry, 'tep2'));
    const inVal = formatHistoryValue(resolveStatusField(entry, 'tep4'));
    if (out && out !== '--') parts.push(`Tep2 ${out}`);
    if (inVal && inVal !== '--') parts.push(`Tep4 ${inVal}`);
    return parts.length ? parts.join(' · ') : '--';
}

function createHistoryField(label, value) {
    const field = document.createElement('div');
    field.className = 'history-field';
    const labelEl = document.createElement('span');
    labelEl.className = 'label';
    labelEl.textContent = label;
    const valueEl = document.createElement('span');
    valueEl.className = 'value';
    valueEl.textContent = formatHistoryValue(value);
    field.appendChild(labelEl);
    field.appendChild(valueEl);
    return field;
}

function resolveStatusField(entry, key) {
    if (!entry || !entry.status) return undefined;
    return entry.status[key];
}

function hasStatusFields(entry) {
    if (!entry || !entry.status) return false;
    return HISTORY_STATUS_KEYS.some(key => {
        const value = entry.status[key];
        return value !== undefined && value !== null && value !== '';
    });
}

function resolveHistoryField(entry, key) {
    if (!entry || !key) return undefined;
    if (entry[key] !== undefined && entry[key] !== null) return entry[key];
    if (entry.status && entry.status[key] !== undefined) return entry.status[key];
    if (entry.temperatures && entry.temperatures[key] !== undefined) return entry.temperatures[key];
    return undefined;
}

function renderHistoryChart(entries) {
    const canvas = document.getElementById('history-chart-canvas');
    const empty = document.getElementById('history-chart-empty');
    const summary = document.getElementById('history-chart-summary');
    const legend = document.getElementById('history-chart-legend');
    if (!canvas || !empty || !summary || !legend) return;
    const selectedMetrics = getSelectedMetrics();
    if (!selectedMetrics.length) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        empty.style.display = 'block';
        empty.textContent = 'Valitse ainakin yksi mittari näytettäväksi.';
        summary.textContent = '';
        legend.innerHTML = '';
        return;
    }
    empty.style.display = 'none';
    const datasets = prepareMultiMetricData(entries, selectedMetrics);
    if (!datasets.length || !datasets.some(ds => ds.points.length > 0)) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        empty.style.display = 'block';
        empty.textContent = 'Ei dataa valituille mittareille.';
        summary.textContent = '';
        legend.innerHTML = '';
        return;
    }
    drawMultiMetricChart(canvas, datasets);
    updateChartLegend(legend, datasets);
    updateChartSummary(summary, datasets);
}

function getSelectedMetrics() {
    const checkboxes = document.querySelectorAll('.metric-check:checked');
    return Array.from(checkboxes).map(cb => cb.value);
}

function prepareMultiMetricData(entries, metrics) {
    return metrics.map(metric => {
        let points = entries
            .map(entry => ({
                ts: entry.ts || entry.timestamp,
                value: parseHistoryNumber(resolveHistoryField(entry, metric))
            }))
            .filter(item => item.ts && item.value !== null);
        if (points.length > 500) {
            const decimationFactor = Math.ceil(points.length / 300);
            points = points.filter((_, index) => index % decimationFactor === 0);
        }
        return {
            metric,
            label: HISTORY_LABELS[metric] || metric,
            color: METRIC_COLORS[metric] || '#00d9ff',
            unit: METRIC_UNITS[metric] || '°C',
            points
        };
    }).filter(ds => ds.points.length > 0);
}

function drawMultiMetricChart(canvas, datasets) {
    const ctx = canvas.getContext('2d');
    const padding = { left: 50, right: 50, top: 20, bottom: 40 };
    const width = canvas.width;
    const height = canvas.height;
    const plotWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;
    ctx.clearRect(0, 0, width, height);
    let minTs = Infinity, maxTs = -Infinity;
    datasets.forEach(ds => {
        ds.points.forEach(p => {
            if (p.ts < minTs) minTs = p.ts;
            if (p.ts > maxTs) maxTs = p.ts;
        });
    });
    const tsRange = maxTs - minTs || 1;
    const tempDatasets = datasets.filter(ds => ds.unit === '°C');
    const pctDatasets = datasets.filter(ds => ds.unit === '%');
    let tempMin = Infinity, tempMax = -Infinity;
    tempDatasets.forEach(ds => {
        ds.points.forEach(p => {
            if (p.value < tempMin) tempMin = p.value;
            if (p.value > tempMax) tempMax = p.value;
        });
    });
    const tempRange = tempMax - tempMin || 1;
    let pctMin = 0, pctMax = 100;
    const pctRange = pctMax - pctMin || 1;
    ctx.strokeStyle = '#1f2d45';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padding.left, padding.top);
    ctx.lineTo(padding.left, height - padding.bottom);
    ctx.lineTo(width - padding.right, height - padding.bottom);
    if (pctDatasets.length > 0) {
        ctx.moveTo(width - padding.right, padding.top);
        ctx.lineTo(width - padding.right, height - padding.bottom);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    const gridLines = 5;
    for (let i = 0; i <= gridLines; i++) {
        const y = padding.top + (plotHeight / gridLines) * i;
        ctx.beginPath();
        ctx.moveTo(padding.left, y);
        ctx.lineTo(width - padding.right, y);
        ctx.stroke();
    }
    if (tempDatasets.length > 0) {
        ctx.fillStyle = '#9fb2d4';
        ctx.font = '10px monospace';
        ctx.textAlign = 'right';
        for (let i = 0; i <= gridLines; i++) {
            const value = tempMax - (tempRange / gridLines) * i;
            const y = padding.top + (plotHeight / gridLines) * i;
            ctx.fillText(value.toFixed(0) + '°', padding.left - 8, y + 4);
        }
    }
    if (pctDatasets.length > 0) {
        ctx.fillStyle = '#eab308';
        ctx.font = '10px monospace';
        ctx.textAlign = 'left';
        for (let i = 0; i <= gridLines; i++) {
            const value = pctMax - (pctRange / gridLines) * i;
            const y = padding.top + (plotHeight / gridLines) * i;
            ctx.fillText(value.toFixed(0) + '%', width - padding.right + 8, y + 4);
        }
    }
    tempDatasets.forEach(ds => {
        ctx.strokeStyle = ds.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ds.points.forEach((point, index) => {
            const x = padding.left + ((point.ts - minTs) / tsRange) * plotWidth;
            const y = padding.top + (1 - ((point.value - tempMin) / tempRange)) * plotHeight;
            if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.fillStyle = ds.color;
        ds.points.forEach(point => {
            const x = padding.left + ((point.ts - minTs) / tsRange) * plotWidth;
            const y = padding.top + (1 - ((point.value - tempMin) / tempRange)) * plotHeight;
            ctx.beginPath();
            ctx.arc(x, y, 2.5, 0, Math.PI * 2);
            ctx.fill();
        });
    });
    pctDatasets.forEach(ds => {
        ctx.strokeStyle = ds.color;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ds.points.forEach((point, index) => {
            const x = padding.left + ((point.ts - minTs) / tsRange) * plotWidth;
            const y = padding.top + (1 - ((point.value - pctMin) / pctRange)) * plotHeight;
            if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = ds.color;
        ds.points.forEach(point => {
            const x = padding.left + ((point.ts - minTs) / tsRange) * plotWidth;
            const y = padding.top + (1 - ((point.value - pctMin) / pctRange)) * plotHeight;
            ctx.beginPath();
            ctx.arc(x, y, 2.5, 0, Math.PI * 2);
            ctx.fill();
        });
    });
    ctx.fillStyle = '#9fb2d4';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    const timeLabels = 6;
    for (let i = 0; i <= timeLabels; i++) {
        const ts = minTs + (tsRange / timeLabels) * i;
        const x = padding.left + (plotWidth / timeLabels) * i;
        const date = new Date(ts * 1000);
        const label = date.toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' });
        ctx.fillText(label, x, height - padding.bottom + 20);
    }
}

function updateChartLegend(legend, datasets) {
    legend.innerHTML = '';
    datasets.forEach(ds => {
        const item = document.createElement('div');
        item.className = 'legend-item';
        const colorBox = document.createElement('div');
        colorBox.className = 'legend-color';
        colorBox.style.backgroundColor = ds.color;
        const label = document.createElement('span');
        label.textContent = ds.label;
        item.appendChild(colorBox);
        item.appendChild(label);
        legend.appendChild(item);
    });
}

function updateChartSummary(summary, datasets) {
    const parts = datasets.map(ds => {
        const values = ds.points.map(p => p.value);
        const min = Math.min(...values);
        const max = Math.max(...values);
        return `${ds.label}: ${min.toFixed(1)}-${max.toFixed(1)}${ds.unit}`;
    });
    summary.textContent = parts.join(' · ');
}

function updateMetricVisibility(entries) {
    const hideZeros = document.getElementById('hide-zero-metrics');
    if (!hideZeros || !hideZeros.checked) {
        document.querySelectorAll('.metric-check').forEach(cb => {
            cb.parentElement.classList.remove('metric-hidden');
        });
        return;
    }
    const allMetrics = ['tep1', 'tep2', 'tep4', 'tep5', 'tep6', 'tep7', 'tep8', 'tep9', 'pwr'];
    allMetrics.forEach(metric => {
        const hasNonZeroValues = entries.some(entry => {
            const value = parseHistoryNumber(resolveHistoryField(entry, metric));
            return value !== null && value !== 0;
        });
        const checkbox = document.querySelector(`.metric-check[value="${metric}"]`);
        if (checkbox && checkbox.parentElement) {
            if (hasNonZeroValues) {
                checkbox.parentElement.classList.remove('metric-hidden');
            } else {
                checkbox.parentElement.classList.add('metric-hidden');
            }
        }
    });
}

function parseHistoryNumber(value) {
    if (value === undefined || value === null) return null;
    const cleaned = value.toString().replace(/[^0-9.,-]/g, '').replace(',', '.');
    if (!cleaned.length || cleaned === '-' || cleaned === '.') return null;
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
}

function setHistoryView(view) {
    const views = document.querySelectorAll('.history-view');
    const buttons = document.querySelectorAll('.history-view-button');
    views.forEach(el => {
        if (el) el.classList.toggle('active', el.id === (view === 'chart' ? 'history-chart-view' : 'history-table-view'));
    });
    buttons.forEach(btn => {
        const targetView = btn && btn.dataset ? btn.dataset.historyView : '';
        if (btn) btn.classList.toggle('active', targetView === view);
    });
    if (view === 'table' && historyEntries.length > 0) {
        const tableBody = document.getElementById('history-table-body');
        if (tableBody && !tableBody.hasChildNodes()) {
            renderHistoryTable(historyEntries);
        }
    }
}

function saveChartSettings() {
    const selectedMetrics = getSelectedMetrics();
    const hideZeros = document.getElementById('hide-zero-metrics');
    const settings = {
        metrics: selectedMetrics,
        hideZeros: hideZeros ? hideZeros.checked : false
    };
    try {
        localStorage.setItem('nipo-chart-settings', JSON.stringify(settings));
    } catch (e) {}
}

function loadChartSettings() {
    try {
        const saved = localStorage.getItem('nipo-chart-settings');
        if (!saved) return;
        const settings = JSON.parse(saved);
        if (settings.metrics && Array.isArray(settings.metrics)) {
            document.querySelectorAll('.metric-check').forEach(cb => {
                cb.checked = settings.metrics.includes(cb.value);
            });
        }
        const hideZeros = document.getElementById('hide-zero-metrics');
        if (hideZeros && typeof settings.hideZeros === 'boolean') {
            hideZeros.checked = settings.hideZeros;
        }
    } catch (e) {}
}

document.addEventListener('change', (event) => {
    if (event.target.classList.contains('metric-check')) {
        if (historyEntries.length > 0) {
            renderHistoryChart(historyEntries.slice().reverse());
        }
        saveChartSettings();
    }
    if (event.target.id === 'hide-zero-metrics') {
        if (historyEntries.length > 0) {
            updateMetricVisibility(historyEntries);
        }
        saveChartSettings();
    }
});

function labelForKey(key) {
    return HISTORY_LABELS[key] || (key ? key.toUpperCase() : '--');
}

function formatHistoryValue(value) {
    if (value === undefined || value === null) return '--';
    const str = value.toString().trim();
    return str.length ? str : '--';
}

function formatHistoryTimestamp(ts) {
    if (!ts) return '--';
    const date = new Date(ts * 1000);
    if (isNaN(date.getTime())) return '--';
    return date.toLocaleString('fi-FI', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function describeHistoryScope(entry) {
    const hasStatus = entry && entry.status && Object.keys(entry.status).length > 0;
    const hasTemps = entry && entry.temperatures && Object.keys(entry.temperatures).length > 0;
    if (hasStatus && hasTemps) return 'Status + lämpötilat';
    if (hasStatus) return 'Status';
    if (hasTemps) return 'Lämpötilat';
    return 'Metatieto';
}

handleDeviceTabVisibility(0);
handleHistoryTabVisibility(0);
setHistoryView('chart');
loadChartSettings();

// Fetch prices and schedule from Cloudflare if using cloud UI
async function fetchPricesFromCloudflare(date) {
    try {
        const url = `https://telemetri-api.juhku1.workers.dev/prices?date=${date}`;
        const response = await fetch(url);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        return data.prices || [];
    } catch (error) {
        console.error('Failed to fetch prices:', error);
        return [];
    }
}

async function fetchScheduleFromCloudflare(date) {
    try {
        const url = `https://telemetri-api.juhku1.workers.dev/schedule?date=${date}`;
        const response = await fetch(url);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        return data.schedule || [];
    } catch (error) {
        console.error('Failed to fetch schedule:', error);
        return [];
    }
}

// Initialize price/schedule loading on page load
(async function initCloudData() {
    const isCloudflare = API_BASE.includes('workers.dev') || API_BASE.includes('pages.dev');
    if (isCloudflare) {
        const today = new Date().toISOString().split('T')[0];
        const prices = await fetchPricesFromCloudflare(today);
        const schedule = await fetchScheduleFromCloudflare(today);
        
        console.log(`Loaded ${prices.length} prices and ${schedule.length} schedule entries from Cloudflare`);
        // These would be rendered if price/schedule UI elements exist
    }
})();
