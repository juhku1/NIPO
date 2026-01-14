// Main application
class NIPOApp {
    constructor() {
        this.historyData = [];
        this.chart = new HistoryChart('history-canvas');
        this.refreshTimer = null;
        
        this.init();
    }

    init() {
        this.setupTabs();
        this.setupHistoryControls();
        this.setupSettings();
        this.loadInitialData();
        this.startAutoRefresh();
    }

    setupTabs() {
        const tabButtons = document.querySelectorAll('.tab-button');
        tabButtons.forEach(button => {
            button.addEventListener('click', () => {
                const tabName = button.dataset.tab;
                this.switchTab(tabName);
            });
        });
    }

    switchTab(tabName) {
        // Update buttons
        document.querySelectorAll('.tab-button').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === tabName);
        });

        // Update content
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.toggle('active', content.id === `tab-${tabName}`);
        });

        // Load tab-specific data
        if (tabName === 'history' && !this.historyData.length) {
            this.loadHistory();
        }
    }

    setupHistoryControls() {
        // Load saved metric selections
        this.loadMetricSelections();

        // View toggle (chart/table)
        const viewButtons = document.querySelectorAll('.view-btn');
        viewButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const view = btn.dataset.view;
                this.setHistoryView(view);
            });
        });

        // Metric checkboxes
        const metricCheckboxes = document.querySelectorAll('.metric-check');
        metricCheckboxes.forEach(cb => {
            cb.addEventListener('change', () => {
                this.saveMetricSelections();
                this.renderHistoryChart();
            });
        });
    }

    loadMetricSelections() {
        const saved = localStorage.getItem('nipo-metrics');
        if (saved) {
            try {
                const metrics = JSON.parse(saved);
                document.querySelectorAll('.metric-check').forEach(cb => {
                    if (metrics.hasOwnProperty(cb.value)) {
                        cb.checked = metrics[cb.value];
                    }
                });
            } catch (e) {
                console.error('Failed to load metric selections:', e);
            }
        }
    }

    saveMetricSelections() {
        const metrics = {};
        document.querySelectorAll('.metric-check').forEach(cb => {
            metrics[cb.value] = cb.checked;
        });
        localStorage.setItem('nipo-metrics', JSON.stringify(metrics));
    }

    setHistoryView(view) {
        document.querySelectorAll('.view-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.view === view);
        });

        document.querySelectorAll('.history-view').forEach(viewEl => {
            const isChartView = viewEl.id === 'history-chart-view';
            const isTableView = viewEl.id === 'history-table-view';
            
            if ((view === 'chart' && isChartView) || (view === 'table' && isTableView)) {
                viewEl.classList.add('active');
            } else {
                viewEl.classList.remove('active');
            }
        });

        if (view === 'chart') {
            this.renderHistoryChart();
        } else {
            this.renderHistoryTable();
        }
    }

    setupSettings() {
        const form = document.getElementById('settings-form');
        const workerUrlInput = document.getElementById('worker-url');
        const historyLimitInput = document.getElementById('history-limit');

        // Load current settings
        workerUrlInput.value = CONFIG.WORKER_URL;
        historyLimitInput.value = CONFIG.HISTORY_LIMIT;

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            CONFIG.WORKER_URL = workerUrlInput.value;
            CONFIG.HISTORY_LIMIT = parseInt(historyLimitInput.value);
            saveConfig();
            
            // Reinitialize API
            window.api = new API(CONFIG.WORKER_URL);
            
            alert('Asetukset tallennettu!');
        });
    }

    async loadInitialData() {
        try {
            await this.loadStatus();
            this.updateConnectionStatus(true);
        } catch (error) {
            console.error('Failed to load initial data:', error);
            this.updateConnectionStatus(false);
        }
    }

    async loadStatus() {
        // For now, we'll get latest telemetry entry as status
        try {
            const data = await api.getTelemetry(1);
            if (data.entries && data.entries.length) {
                this.updateStatus(data.entries[0]);
            }
        } catch (error) {
            console.error('Failed to load status:', error);
        }
    }

    async loadHistory() {
        const statusEl = document.getElementById('history-status');
        statusEl.textContent = 'Ladataan historiaa...';

        try {
            const data = await api.getTelemetry(CONFIG.HISTORY_LIMIT);
            this.historyData = data.entries || [];
            
            const source = '☁️ Cloudflare';
            if (this.historyData.length) {
                statusEl.textContent = `${this.historyData.length} merkintää • ${source}`;
                this.renderHistoryChart();
            } else {
                statusEl.textContent = `Ei dataa saatavilla • ${source}`;
            }
        } catch (error) {
            console.error('Failed to load history:', error);
            statusEl.textContent = 'Virhe historiaa ladattaessa: ' + error.message;
        }
    }

    updateStatus(entry) {
        const fields = {
            'status-pwr': entry.pwr || entry.status?.pwr,
            'status-tep2': entry.tep2 || entry.status?.tep2,
            'status-tep4': entry.tep4 || entry.status?.tep4,
            'status-tep8': entry.tep8 || entry.status?.tep8
        };

        Object.entries(fields).forEach(([id, value]) => {
            const el = document.getElementById(id);
            if (el) {
                if (value !== null && value !== undefined) {
                    const unit = id === 'status-pwr' ? '%' : '°C';
                    el.textContent = `${parseFloat(value).toFixed(1)} ${unit}`;
                } else {
                    el.textContent = '-';
                }
            }
        });
    }

    updateConnectionStatus(connected) {
        const statusEl = document.getElementById('connection-status');
        if (connected) {
            statusEl.textContent = '● Connected';
            statusEl.classList.add('connected');
        } else {
            statusEl.textContent = '○ Disconnected';
            statusEl.classList.remove('connected');
        }
    }

    renderHistoryChart() {
        const selectedMetrics = Array.from(document.querySelectorAll('.metric-check:checked'))
            .map(cb => cb.value);

        // Reverse data for chronological order
        const chronologicalData = [...this.historyData].reverse();
        
        this.chart.render(chronologicalData, selectedMetrics);
    }

    renderHistoryTable() {
        const tbody = document.getElementById('history-tbody');
        if (!tbody) return;

        tbody.innerHTML = this.historyData.slice(0, 50).map(entry => {
            const timestamp = entry.timestamp || entry.ts;
            const date = new Date(timestamp * 1000);
            const timeStr = date.toLocaleString('fi-FI');

            return `
                <tr>
                    <td>${timeStr}</td>
                    <td>${this.formatValue(entry.tep1)}</td>
                    <td>${this.formatValue(entry.tep2)}</td>
                    <td>${this.formatValue(entry.tep4)}</td>
                    <td>${this.formatValue(entry.tep8)}</td>
                    <td>${this.formatValue(entry.pwr, '%')}</td>
                </tr>
            `;
        }).join('');
    }

    formatValue(value, unit = '°C') {
        if (value === null || value === undefined) return '-';
        return `${parseFloat(value).toFixed(1)} ${unit}`;
    }

    startAutoRefresh() {
        this.refreshTimer = setInterval(() => {
            this.loadStatus();
        }, CONFIG.REFRESH_INTERVAL);
    }

    stopAutoRefresh() {
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = null;
        }
    }
}

// Start app when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    window.app = new NIPOApp();
});
