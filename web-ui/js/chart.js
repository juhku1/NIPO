// Chart rendering for history view
class HistoryChart {
    constructor(canvasId) {
        this.canvas = document.getElementById(canvasId);
        this.ctx = this.canvas.getContext('2d');
        this.metrics = {
            tep1: { label: 'Lämmönvaihdin', color: '#ff6b6b', unit: '°C' },
            tep2: { label: 'Lähtevä vesi', color: '#4ecdc4', unit: '°C' },
            tep4: { label: 'Saapuva vesi', color: '#45b7d1', unit: '°C' },
            tep8: { label: 'Ulkolämpö', color: '#96ceb4', unit: '°C' },
            tep9: { label: 'Lämpökäyrä', color: '#ffeaa7', unit: '°C' },
            pwr: { label: 'Kuorma', color: '#fd79a8', unit: '%' }
        };
    }

    render(data, selectedMetrics) {
        const ctx = this.ctx;
        const padding = { left: 50, right: 50, top: 20, bottom: 40 };
        const width = this.canvas.width;
        const height = this.canvas.height;
        const plotWidth = width - padding.left - padding.right;
        const plotHeight = height - padding.top - padding.bottom;

        // Clear canvas
        ctx.clearRect(0, 0, width, height);

        if (!data || !data.length || !selectedMetrics.length) {
            ctx.fillStyle = '#7f8eac';
            ctx.textAlign = 'center';
            ctx.font = '16px sans-serif';
            ctx.fillText('Ei dataa näytettäväksi', width / 2, height / 2);
            return;
        }

        // Prepare datasets
        const datasets = this.prepareDatasets(data, selectedMetrics);
        if (!datasets.length) return;

        // Find global min/max
        const allValues = datasets.flatMap(ds => ds.points.map(p => p.value));
        const minValue = Math.min(...allValues);
        const maxValue = Math.max(...allValues);
        const valueRange = maxValue - minValue || 1;

        // Find time range
        const timestamps = data.map(d => d.timestamp || d.ts).filter(t => t);
        const minTime = Math.min(...timestamps);
        const maxTime = Math.max(...timestamps);
        const timeRange = maxTime - minTime || 1;

        // Draw grid
        this.drawGrid(ctx, padding, plotWidth, plotHeight, minValue, maxValue);

        // Draw datasets
        datasets.forEach(dataset => {
            this.drawLine(ctx, dataset, padding, plotWidth, plotHeight, 
                         minTime, timeRange, minValue, valueRange);
        });

        // Draw axes
        this.drawAxes(ctx, padding, plotWidth, plotHeight, minTime, maxTime, minValue, maxValue);

        // Update legend
        this.updateLegend(datasets);
    }

    prepareDatasets(data, metrics) {
        return metrics.map(metric => {
            const points = data.map(entry => ({
                ts: entry.timestamp || entry.ts,
                value: this.getValue(entry, metric)
            })).filter(p => p.ts && p.value !== null && p.value !== undefined);

            return {
                metric,
                label: this.metrics[metric]?.label || metric,
                color: this.metrics[metric]?.color || '#00d9ff',
                unit: this.metrics[metric]?.unit || '',
                points
            };
        }).filter(ds => ds.points.length > 0);
    }

    getValue(entry, key) {
        // Handle both flat and nested formats
        if (entry[key] !== undefined && entry[key] !== null) {
            return parseFloat(entry[key]);
        }
        if (entry.status && entry.status[key] !== undefined) {
            return parseFloat(entry.status[key]);
        }
        if (entry.temperatures && entry.temperatures[key] !== undefined) {
            return parseFloat(entry.temperatures[key]);
        }
        return null;
    }

    drawGrid(ctx, padding, width, height, minValue, maxValue) {
        ctx.strokeStyle = '#1e2749';
        ctx.lineWidth = 1;

        // Horizontal grid lines
        for (let i = 0; i <= 5; i++) {
            const y = padding.top + (height / 5) * i;
            ctx.beginPath();
            ctx.moveTo(padding.left, y);
            ctx.lineTo(padding.left + width, y);
            ctx.stroke();
        }

        // Vertical grid lines
        for (let i = 0; i <= 10; i++) {
            const x = padding.left + (width / 10) * i;
            ctx.beginPath();
            ctx.moveTo(x, padding.top);
            ctx.lineTo(x, padding.top + height);
            ctx.stroke();
        }
    }

    drawLine(ctx, dataset, padding, width, height, minTime, timeRange, minValue, valueRange) {
        if (!dataset.points.length) return;

        ctx.strokeStyle = dataset.color;
        ctx.lineWidth = 2;
        ctx.beginPath();

        dataset.points.forEach((point, i) => {
            const x = padding.left + ((point.ts - minTime) / timeRange) * width;
            const y = padding.top + height - ((point.value - minValue) / valueRange) * height;

            if (i === 0) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
        });

        ctx.stroke();
    }

    drawAxes(ctx, padding, width, height, minTime, maxTime, minValue, maxValue) {
        ctx.strokeStyle = '#e4e9f0';
        ctx.fillStyle = '#7f8eac';
        ctx.font = '12px sans-serif';

        // Y-axis labels
        ctx.textAlign = 'right';
        for (let i = 0; i <= 5; i++) {
            const value = minValue + (maxValue - minValue) * (i / 5);
            const y = padding.top + height - (height / 5) * i;
            ctx.fillText(value.toFixed(1), padding.left - 10, y + 4);
        }

        // X-axis labels (time)
        ctx.textAlign = 'center';
        for (let i = 0; i <= 5; i++) {
            const timestamp = minTime + (maxTime - minTime) * (i / 5);
            const date = new Date(timestamp * 1000);
            const timeStr = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
            const x = padding.left + (width / 5) * i;
            ctx.fillText(timeStr, x, padding.top + height + 20);
        }
    }

    updateLegend(datasets) {
        const legend = document.getElementById('chart-legend');
        if (!legend) return;

        legend.innerHTML = datasets.map(ds => {
            const lastValue = ds.points[ds.points.length - 1]?.value || 0;
            return `
                <div style="display: flex; align-items: center; gap: 8px;">
                    <div style="width: 20px; height: 3px; background: ${ds.color};"></div>
                    <span>${ds.label}: <strong>${lastValue.toFixed(1)}${ds.unit}</strong></span>
                </div>
            `;
        }).join('');
    }
}
