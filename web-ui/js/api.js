// API Client
class API {
    constructor(baseURL) {
        this.baseURL = baseURL;
    }

    async request(endpoint, options = {}) {
        const url = `${this.baseURL}${endpoint}`;
        try {
            const response = await fetch(url, {
                ...options,
                headers: {
                    'Content-Type': 'application/json',
                    ...options.headers
                }
            });
            
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }
            
            return await response.json();
        } catch (error) {
            console.error(`API Error [${endpoint}]:`, error);
            throw error;
        }
    }

    // Get telemetry history
    async getTelemetry(limit = 200) {
        return await this.request(`/telemetry?limit=${limit}`);
    }

    // Get current prices (to be implemented in Worker)
    async getPrices() {
        return await this.request('/prices');
    }

    // Get optimization schedule (to be implemented in Worker)
    async getSchedule() {
        return await this.request('/schedule');
    }

    // Get device status (to be implemented in Worker)
    async getStatus() {
        return await this.request('/status');
    }
}

// Initialize API client
const api = new API(CONFIG.WORKER_URL);
