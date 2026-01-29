/*
 * Impromat Nordpool Price Optimizer for ESP32
 * 
 * Fetches Nordpool electricity prices, optimizes heating periods,
 * and controls Fujitsu IQCP heat pump via timer settings.
 * 
 * Hardware: ESP32-S3-N16R8 (16MB Flash, 8MB PSRAM)
 * Author: Juha-Matti Sotalo
 * License: GNU AGPL v3.0
 */

#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <ESPAsyncWebServer.h>
#include <LittleFS.h>
#include <Adafruit_NeoPixel.h>
#include <vector>
#include <set>
#include <cctype>
#include <cmath>
#include "esp_task_wdt.h"
#include "PriceAPI.h"
#include "DeviceAPI.h"
#include "Optimizer.h"

// RGB LED Configuration (ESP32-S3-DevKitC-1)
#define LED_PIN 48
#define LED_COUNT 1
Adafruit_NeoPixel strip(LED_COUNT, LED_PIN, NEO_GRB + NEO_KHZ800);

// Configuration
#define WIFI_SSID_MAX_LEN 32
#define WIFI_PASS_MAX_LEN 64
#define DEVICE_IP_MAX_LEN 16

// Global objects
Preferences preferences;
AsyncWebServer server(80);
WiFiClient wifiClient;
PriceAPI priceAPI("fi");  // Finland prices
DeviceAPI* deviceAPI = nullptr;  // Created after config loaded
Optimizer* optimizer = nullptr;   // Created after config loaded

// Optimized periods (shared between optimize and update)
std::vector<Period> optimizedPeriods;

// Configuration structure
struct Config {
    char wifi_ssid[WIFI_SSID_MAX_LEN];
    char wifi_password[WIFI_PASS_MAX_LEN];
    char device_ip[DEVICE_IP_MAX_LEN];
    char device_username[32];
    char device_password[32];
    float reduction_hours;
    int max_periods;
    float max_period_hours;
    float min_gap_hours;
    int schedule_hour;
    int schedule_minute;
    int led_brightness; // 0-100
    bool telemetry_logging_enabled;
    int telemetry_logging_mode;   // 0 = general, 1 = detailed
    float telemetry_temp_deadband;
    float telemetry_power_deadband;
    int telemetry_max_interval_minutes;
    int telemetry_snapshot_minutes;
    int telemetry_retention_days;
    char cloudflare_telemetry_url[128];
    bool cloudflare_enabled;
};

Config config;

enum TelemetryLogMode {
    TELEMETRY_LOG_GENERAL = 0,
    TELEMETRY_LOG_DETAILED = 1
};

struct TelemetryLoggerState {
    DeviceStatus lastStatusSample;
    TemperatureReadings lastTempSample;
    bool hasStatusSample = false;
    bool hasTempSample = false;
    time_t lastStatusLoggedAt = 0;
    time_t lastTempLoggedAt = 0;
    time_t lastSnapshotAt = 0;
};

TelemetryLoggerState telemetryLoggerState;

// Background job request flags
volatile bool requestJobRun = false;
volatile bool requestDeviceReinit = false;

// Device telemetry cache
const unsigned long DEVICE_STATUS_POLL_INTERVAL_MS = 10000;   // 10 s for status bits / power
const unsigned long DEVICE_TEMP_POLL_INTERVAL_MS = 30000;     // 30 s for extended temperatures

struct DeviceStateCache {
    bool deviceConfigured = false;
    bool statusHasData = false;
    bool tempsHasData = false;
    time_t statusFetchedAt = 0;
    time_t tempsFetchedAt = 0;
    time_t statusErrorAt = 0;
    time_t tempsErrorAt = 0;
    String statusError;
    String tempsError;
    DeviceStatus status;
    TemperatureReadings temperatures;
};

DeviceStateCache deviceState;

// Activity log helper
void logActivity(const char* message);
void trimActivityLog();
void applyLedBrightness();
String sanitizeDeviceValue(const String& value);
String describeOperatingState(const String& rawValue);
String describeCapacityState(const String& rawValue);
String describeDhwState(const String& rawValue);
String describeNightState(const String& rawValue);
String describeEcoState(const String& rawValue);

// Function prototypes
void loadConfig();
void saveConfig();
bool connectWiFi();
void startAccessPoint();
void setupWebServer();
void handleRoot(AsyncWebServerRequest *request);
void handleOptimizationConfig(AsyncWebServerRequest *request);
void handleActivityLog(AsyncWebServerRequest *request);
String generatePriceChart(const DeviceStatus* latestStatus,
                          const TemperatureReadings* latestTemps,
                          bool deviceConfigured,
                          bool statusFailed,
                          bool tempsFailed);
void fetchPrices();
void optimizePeriods();
void updateDeviceTimer();
void runScheduledJob();
void initializeDeviceState();
void pollDeviceState(unsigned long nowMs);
void performInitialDevicePoll();
void resetTelemetryLoggerState();
bool telemetryLoggingEnabled();
void handleStatusLogging(const DeviceStatus& status);
void handleTemperatureLogging(const TemperatureReadings& readings);
void maybeWriteTelemetrySnapshot();
void appendTelemetryLog(const char* reason, bool includeStatus, bool includeTemps, time_t timestamp);
bool parseDeviceFloat(const String& raw, float& valueOut);
void pushPricesToCloudflare(const std::map<String, std::vector<PriceEntry>>& allPrices);
void pushSchedulesToCloudflare(const std::vector<Period>& periods);

void initializeDeviceState() {
    deviceState.deviceConfigured = (deviceAPI != nullptr);
    deviceState.statusHasData = false;
    deviceState.tempsHasData = false;
    deviceState.statusFetchedAt = 0;
    deviceState.tempsFetchedAt = 0;
    deviceState.statusErrorAt = 0;
    deviceState.tempsErrorAt = 0;
    deviceState.statusError = "";
    deviceState.tempsError = "";
}

void cacheStatusSuccess(const DeviceStatus& status) {
    deviceState.status = status;
    deviceState.statusHasData = true;
    deviceState.statusFetchedAt = time(nullptr);
    deviceState.statusError = "";
    deviceState.statusErrorAt = 0;
    handleStatusLogging(status);
}

void cacheStatusFailure(const String& message) {
    deviceState.statusError = message;
    deviceState.statusErrorAt = time(nullptr);
}

void cacheTemperatureSuccess(const TemperatureReadings& readings) {
    deviceState.temperatures = readings;
    deviceState.tempsHasData = true;
    deviceState.tempsFetchedAt = time(nullptr);
    deviceState.tempsError = "";
    deviceState.tempsErrorAt = 0;
    handleTemperatureLogging(readings);
}

void cacheTemperatureFailure(const String& message) {
    deviceState.tempsError = message;
    deviceState.tempsErrorAt = time(nullptr);
}

void performInitialDevicePoll() {
    if (deviceAPI == nullptr) {
        deviceState.deviceConfigured = false;
        return;
    }

    if (WiFi.status() != WL_CONNECTED) {
        return;
    }

    deviceState.deviceConfigured = true;

    DeviceStatus status;
    if (deviceAPI->getStatus(status)) {
        cacheStatusSuccess(status);
    } else {
        cacheStatusFailure("Laitteen tilaa ei saatu haettua");
    }

    TemperatureReadings temps;
    if (deviceAPI->getTemperatures(temps)) {
        cacheTemperatureSuccess(temps);
    } else {
        cacheTemperatureFailure("Lisälämpötiloja ei saatu haettua");
    }
}

void pollDeviceState(unsigned long nowMs) {
    if (deviceAPI == nullptr) {
        deviceState.deviceConfigured = false;
        return;
    }

    if (WiFi.status() != WL_CONNECTED) {
        return;
    }

    deviceState.deviceConfigured = true;

    static unsigned long lastStatusPollMs = 0;
    static unsigned long lastTempPollMs = 0;
    static int consecutiveFailures = 0;
    static unsigned long failureBackoffMs = 0;

    // Backoff strategy: if device is unreachable, slow down polling
    // to prevent blocking the main loop with timeout waits
    unsigned long backoffInterval = 0;
    if (consecutiveFailures > 0) {
        // Progressive backoff: 1 min, 2 min, 5 min, 10 min
        if (consecutiveFailures >= 4) {
            backoffInterval = 600000;  // 10 minutes
        } else if (consecutiveFailures >= 3) {
            backoffInterval = 300000;  // 5 minutes
        } else if (consecutiveFailures >= 2) {
            backoffInterval = 120000;  // 2 minutes
        } else {
            backoffInterval = 60000;   // 1 minute
        }
    }

    if (lastStatusPollMs == 0 || nowMs - lastStatusPollMs >= DEVICE_STATUS_POLL_INTERVAL_MS + backoffInterval) {
        lastStatusPollMs = nowMs;
        DeviceStatus status;
        if (deviceAPI->getStatus(status)) {
            cacheStatusSuccess(status);
            consecutiveFailures = 0;  // Reset on success
        } else {
            cacheStatusFailure("Laitteen tilaa ei saatu haettua");
            consecutiveFailures++;
        }
    }

    if (lastTempPollMs == 0 || nowMs - lastTempPollMs >= DEVICE_TEMP_POLL_INTERVAL_MS + backoffInterval) {
        lastTempPollMs = nowMs;
        TemperatureReadings temps;
        if (deviceAPI->getTemperatures(temps)) {
            cacheTemperatureSuccess(temps);
            consecutiveFailures = 0;  // Reset on success
        } else {
            cacheTemperatureFailure("Lisälämpötiloja ei saatu haettua");
            consecutiveFailures++;
        }
    }

    maybeWriteTelemetrySnapshot();
}

void setup() {
    Serial.begin(115200);
    delay(1000);
    
    // Configure watchdog timeout to 60 seconds (default is 30s)
    // Needed for CSV parsing which can take 30-50 seconds
    esp_task_wdt_init(60, true);
    esp_task_wdt_add(NULL);
    
    Serial.println("\n\n===========================================");
    Serial.println("Impromat Nordpool Price Optimizer - Starting");
    Serial.println("===========================================");
    
    // Print chip info
    Serial.printf("Chip: %s\n", ESP.getChipModel());
    Serial.printf("Cores: %d\n", ESP.getChipCores());
    Serial.printf("Flash: %d MB\n", ESP.getFlashChipSize() / (1024 * 1024));
    Serial.printf("PSRAM: %d MB\n", ESP.getPsramSize() / (1024 * 1024));
    Serial.printf("Free Heap: %d KB\n", ESP.getFreeHeap() / 1024);
    
    // Initialize RGB LED
    Serial.println("Initializing RGB LED...");
    strip.begin();
    strip.setPixelColor(0, strip.Color(0, 255, 0)); // Green
    
    // Load configuration
    loadConfig();
    applyLedBrightness();
    strip.show();
    Serial.println("✓ RGB LED initialized (Green)");
    
    // Initialize LittleFS for history storage
    Serial.println("Initializing LittleFS...");
    if (!LittleFS.begin(true)) {  // true = format if mount fails
        Serial.println("✗ LittleFS mount failed");
    } else {
        Serial.printf("✓ LittleFS mounted (%d KB total, %d KB used)\n", 
                     LittleFS.totalBytes() / 1024, 
                     LittleFS.usedBytes() / 1024);
        
        // Trim activity log on startup if needed
        Serial.println("Checking activity log...");
        trimActivityLog();
    }
    
    // Initialize Optimizer
    Serial.println("Initializing Optimizer...");
    optimizer = new Optimizer(
        config.reduction_hours,
        config.max_periods,
        30,  // 30-min slots
        0.5, // min period hours (default)
        config.max_period_hours,
        config.min_gap_hours
    );
    Serial.println("✓ Optimizer initialized");
    
    // Initialize DeviceAPI if device IP is configured
    if (strlen(config.device_ip) > 0) {
        Serial.printf("Initializing DeviceAPI for %s...\n", config.device_ip);
        deviceAPI = new DeviceAPI(
            config.device_ip,
            config.device_username,
            config.device_password
        );
        Serial.println("✓ DeviceAPI initialized");
    } else {
        Serial.println("No device IP configured, DeviceAPI disabled");
    }

    initializeDeviceState();
    resetTelemetryLoggerState();
    
    // Start Access Point (always on)
    Serial.println("\nStarting Access Point...");
    startAccessPoint();
    
    // Try to connect to WiFi if configured
    if (strlen(config.wifi_ssid) > 0) {
        Serial.println("\nConnecting to WiFi...");
        if (connectWiFi()) {
            Serial.println("✓ WiFi connected");
            Serial.printf("  IP: %s\n", WiFi.localIP().toString().c_str());
            
            // Sync time from heat pump if configured
            if (deviceAPI != nullptr) {
                Serial.println("\nSynchronizing time from heat pump...");
                if (deviceAPI->syncTimeFromDevice()) {
                    time_t now = time(nullptr);
                    Serial.println("✓ Time synchronized from heat pump");
                    Serial.printf("  Current time: %s", ctime(&now));
                } else {
                    Serial.println("✗ Time synchronization from heat pump failed");
                    Serial.println("  Falling back to NTP time sync...");
                    
                    // Configure NTP with EET timezone (UTC+2, UTC+3 during DST)
                    configTzTime("EET-2EEST,M3.5.0/3,M10.5.0/4", "pool.ntp.org", "time.nist.gov");
                    Serial.print("  Waiting for NTP sync");
                    
                    int retries = 0;
                    while (time(nullptr) < 1000000000 && retries < 20) {
                        delay(500);
                        Serial.print(".");
                        retries++;
                    }
                    Serial.println();
                    
                    time_t now = time(nullptr);
                    if (now > 1000000000) {
                        Serial.println("✓ Time synchronized from NTP");
                        Serial.printf("  Current time: %s", ctime(&now));
                    } else {
                        Serial.println("✗ NTP synchronization also failed");
                        Serial.println("  Price fetching may fail!");
                    }
                }
                performInitialDevicePoll();
            } else {
                Serial.println("\nNo heat pump configured, using NTP for time sync...");
                
                // Configure NTP with EET timezone (UTC+2, UTC+3 during DST)
                configTzTime("EET-2EEST,M3.5.0/3,M10.5.0/4", "pool.ntp.org", "time.nist.gov");
                Serial.print("  Waiting for NTP sync");
                
                int retries = 0;
                while (time(nullptr) < 1000000000 && retries < 20) {
                    delay(500);
                    Serial.print(".");
                    retries++;
                }
                Serial.println();
                
                time_t now = time(nullptr);
                if (now > 1000000000) {
                    Serial.println("✓ Time synchronized from NTP");
                    Serial.printf("  Current time: %s", ctime(&now));
                } else {
                    Serial.println("✗ Time synchronization failed");
                    Serial.println("  Price fetching may fail!");
                }
            }
        } else {
            Serial.println("✗ WiFi connection failed");
            Serial.println("  AP mode still available");
        }
    } else {
        Serial.println("No WiFi configured, using AP mode only");
    }
    
    // Setup web server
    setupWebServer();
    server.begin();
    Serial.println("✓ Web server started");
    
    // Check if we have prices and optimization on startup
    if (strlen(config.wifi_ssid) > 0 && WiFi.status() == WL_CONNECTED) {
        time_t now = time(nullptr);
        bool needsJob = false;
        
        if (now > 1000000000) {
            // Get today and tomorrow strings
            char today[11], tomorrow[11];
            struct tm* timeinfo = localtime(&now);
            strftime(today, sizeof(today), "%Y-%m-%d", timeinfo);
            time_t tomorrow_t = now + 86400;
            struct tm* tomorrow_info = localtime(&tomorrow_t);
            strftime(tomorrow, sizeof(tomorrow), "%Y-%m-%d", tomorrow_info);
            
            // Check if we have both today's and tomorrow's prices
            auto todayPrices = priceAPI.getPricesForDay(today);
            auto tomorrowPrices = priceAPI.getPricesForDay(tomorrow);
            
            Serial.printf("\n📊 Checking startup data availability...\n");
            Serial.printf("  Today's prices: %d entries\n", todayPrices.size());
            Serial.printf("  Tomorrow's prices: %d entries\n", tomorrowPrices.size());
            Serial.printf("  Optimized periods: %d\n", optimizedPeriods.size());
            
            // Need job if missing prices or optimization
            if (todayPrices.size() < 40 || tomorrowPrices.size() < 40 || optimizedPeriods.empty()) {
                needsJob = true;
                Serial.println("⚠️  Missing data detected, will fetch and optimize");
            } else {
                Serial.println("✓ Data already available, skipping initial job");
            }
        }
        
        if (needsJob) {
            Serial.println("\n🔄 Running scheduled job on startup...");
            logActivity("Boot job: fetching prices and optimizing");
            runScheduledJob();
            
            // Verify job succeeded by checking if we got tomorrow's prices
            char tomorrow[11];
            time_t tomorrow_t = now + 86400;
            struct tm* tomorrow_info = localtime(&tomorrow_t);
            strftime(tomorrow, sizeof(tomorrow), "%Y-%m-%d", tomorrow_info);
            auto tomorrowPrices = priceAPI.getPricesForDay(tomorrow);
            
            if (!tomorrowPrices.empty() && tomorrowPrices.size() >= 40) {
                Serial.printf("✅ Boot job successful! Tomorrow's prices available (%d entries)\n", tomorrowPrices.size());
            } else {
                Serial.printf("⚠️  Boot job completed but tomorrow's prices incomplete (%d entries)\n", tomorrowPrices.size());
                Serial.println("   Scheduled job will retry hourly starting at 15:00");
            }
        }
        
        // Send initial telemetry to Cloudflare for debugging
        Serial.println("\n☁️ Sending boot telemetry to Cloudflare...");
        appendTelemetryLog("boot", true, true, 0);
        Serial.println("✓ Boot telemetry sent");
    }
    
    Serial.println("===========================================");
    Serial.println("Ready!");
    Serial.println("===========================================\n");
}

void loop() {
    // Main loop - watchdog, WiFi reconnect, scheduled jobs, LED status
    esp_task_wdt_reset();  // Keep loopTask alive
    
    static unsigned long lastCheck = 0;
    static unsigned long lastWiFiCheck = 0;
    static unsigned long lastLedUpdate = 0;
    static bool dailyJobRun = false;
    static int jobRetries = 0;
    
    unsigned long now = millis();

    // Handle background job requests (from API calls)
    if (requestDeviceReinit) {
        requestDeviceReinit = false;
        Serial.println("\n🔄 Reinitializing device connection...");
        initializeDeviceState();
    }
    
    if (requestJobRun) {
        requestJobRun = false;
        Serial.println("\n🚀 Manual job run requested via API");
        runScheduledJob();
    }

    // Update device telemetry cache
    pollDeviceState(now);
    
    // Update LED status every 5 seconds based on current period
    if (now - lastLedUpdate >= 5000) {
        lastLedUpdate = now;
        
        time_t currentTime = time(nullptr);
        if (currentTime > 1000000000) {
            bool isOptimized = false;
            float currentPrice = 0.0;
            
            // Check if current time is within any optimized period
            for (const auto& period : optimizedPeriods) {
                if (currentTime >= period.start && currentTime < period.end) {
                    isOptimized = true;
                    break;
                }
            }
            
            // Get current price from cache and determine which day we're in
            auto allPrices = priceAPI.getAllPrices();
            String currentDay = "";
            
            for (const auto& dayEntry : allPrices) {
                for (const auto& entry : dayEntry.second) {
                    if (currentTime >= entry.timestamp && currentTime < entry.timestamp + 1800) {
                        currentPrice = entry.price;
                        currentDay = dayEntry.first; // Store the day key
                        break;
                    }
                }
                if (!currentDay.isEmpty()) break;
            }
            
            // Calculate average price of non-optimized periods FOR THE CURRENT DAY ONLY
            // This ensures yellow/green classification is relative to each day's own average
            float avgNonOptimizedPrice = 0.0;
            int nonOptimizedCount = 0;
            
            if (!currentDay.isEmpty() && allPrices.find(currentDay) != allPrices.end()) {
                for (const auto& entry : allPrices[currentDay]) {
                    bool isThisOptimized = false;
                    for (const auto& period : optimizedPeriods) {
                        if (entry.timestamp >= period.start && entry.timestamp < period.end) {
                            isThisOptimized = true;
                            break;
                        }
                    }
                    if (!isThisOptimized) {
                        avgNonOptimizedPrice += entry.price;
                        nonOptimizedCount++;
                    }
                }
                
                if (nonOptimizedCount > 0) {
                    avgNonOptimizedPrice /= nonOptimizedCount;
                }
            }
            
            // Update LED based on three-color logic:
            // Red = optimized period (reduction active)
            // Green = normal period, cheap (below average)
            // Yellow = normal period, expensive (above average)
            if (isOptimized) {
                strip.setPixelColor(0, strip.Color(255, 0, 0)); // Red
            } else if (currentPrice < avgNonOptimizedPrice) {
                strip.setPixelColor(0, strip.Color(0, 255, 0)); // Green
            } else {
                strip.setPixelColor(0, strip.Color(255, 180, 0)); // Yellow
            }
            strip.show();
        }
    }
    
    // Check WiFi connection every 30 seconds
    if (now - lastWiFiCheck >= 30000) {
        lastWiFiCheck = now;
        
        if (strlen(config.wifi_ssid) > 0 && WiFi.status() != WL_CONNECTED) {
            Serial.println("\n⚠️  WiFi disconnected, reconnecting...");
            WiFi.disconnect();
            WiFi.begin(config.wifi_ssid, config.wifi_password);
            
            int attempts = 0;
            while (WiFi.status() != WL_CONNECTED && attempts < 20) {
                delay(500);
                Serial.print(".");
                attempts++;
            }
            
            if (WiFi.status() == WL_CONNECTED) {
                Serial.println();
                Serial.printf("✓ WiFi reconnected: %s\n", WiFi.localIP().toString().c_str());
                logActivity("WiFi reconnected successfully");
            } else {
                Serial.println();
                Serial.println("✗ WiFi reconnection failed, will retry in 30s");
                logActivity("WiFi reconnection failed");
            }
        }
    }
    
    // Check scheduled jobs every minute
    if (now - lastCheck >= 60000) {
        lastCheck = now;
        
        time_t t = time(nullptr);
        if (t < 1000000000) {
            // Invalid time, skip scheduling
            delay(100);
            return;
        }
        
        struct tm* timeinfo = localtime(&t);
        
        // Daily job starting at 15:00 - fetch prices, optimize, and push to cloud
        // Retry every hour until successful or midnight
        if (timeinfo->tm_hour >= 15 && timeinfo->tm_hour < 24) {
            // Run at 15:00 or retry every hour if previous attempts failed
            if ((timeinfo->tm_hour == 15 && timeinfo->tm_min == config.schedule_minute && !dailyJobRun) ||
                (!dailyJobRun && timeinfo->tm_min == 0)) {
                
                Serial.printf("\n⏰ Running daily job (attempt %d at %02d:%02d)...\n", 
                             jobRetries + 1, timeinfo->tm_hour, timeinfo->tm_min);
                logActivity("Daily job started");
                
                // Run the full job: fetch prices, optimize, update device
                runScheduledJob();
                
                // Check if we got tomorrow's prices (indicator of success)
                char tomorrow[11];
                time_t tomorrow_t = t + 86400;
                struct tm* tomorrow_info = localtime(&tomorrow_t);
                strftime(tomorrow, sizeof(tomorrow), "%Y-%m-%d", tomorrow_info);
                auto tomorrowPrices = priceAPI.getPricesForDay(tomorrow);
                
                if (!tomorrowPrices.empty() && tomorrowPrices.size() >= 40) {
                    Serial.printf("✅ Job successful! Tomorrow's prices available (%d entries)\n", tomorrowPrices.size());
                    dailyJobRun = true;
                    jobRetries = 0;
                } else {
                    Serial.printf("⚠️  Tomorrow's prices not yet available, will retry in 1 hour\n");
                    jobRetries++;
                }
            }
        } else {
            // Reset at midnight for next day
            dailyJobRun = false;
            jobRetries = 0;
        }
    }
    
    delay(100);
}

// ============================================================================
// Activity Log
// ============================================================================

#define ACTIVITY_LOG_FILE "/activity.log"
#define MAX_LOG_LINES 500

void logActivity(const char* message) {
    File file = LittleFS.open(ACTIVITY_LOG_FILE, "a");
    if (!file) {
        Serial.println("[LOG] Failed to open activity log");
        return;
    }
    
    time_t now = time(nullptr);
    if (now > 1000000000) {
        char timestamp[20];
        struct tm* timeinfo = localtime(&now);
        strftime(timestamp, sizeof(timestamp), "%Y-%m-%d %H:%M:%S", timeinfo);
        file.printf("[%s] %s\n", timestamp, message);
    } else {
        file.printf("[NO TIME] %s\n", message);
    }
    
    file.close();
    
    // Trim if too large
    static unsigned long lastTrim = 0;
    if (millis() - lastTrim > 3600000) {  // Trim once per hour max
        trimActivityLog();
        lastTrim = millis();
    }
}

void trimActivityLog() {
    if (!LittleFS.exists(ACTIVITY_LOG_FILE)) return;
    
    File file = LittleFS.open(ACTIVITY_LOG_FILE, "r");
    if (!file) {
        Serial.println("[LOG] ❌ Failed to open activity log for trimming");
        return;
    }
    
    // Count lines
    int lineCount = 0;
    while (file.available()) {
        file.readStringUntil('\n');
        lineCount++;
    }
    file.close();
    
    if (lineCount <= MAX_LOG_LINES) {
        Serial.printf("[LOG] Activity log size OK (%d lines)\n", lineCount);
        return;
    }
    
    Serial.printf("[LOG] Trimming activity log: %d -> %d lines\n", lineCount, MAX_LOG_LINES);
    
    // Keep only last MAX_LOG_LINES
    file = LittleFS.open(ACTIVITY_LOG_FILE, "r");
    if (!file) {
        Serial.println("[LOG] ❌ Failed to reopen log for reading");
        return;
    }
    
    File tempFile = LittleFS.open("/activity_temp.log", "w");
    if (!tempFile) {
        Serial.println("[LOG] ❌ Failed to create temp file");
        file.close();
        return;
    }
    
    int skipLines = lineCount - MAX_LOG_LINES;
    int currentLine = 0;
    
    while (file.available()) {
        String line = file.readStringUntil('\n');
        currentLine++;
        
        if (currentLine > skipLines) {
            tempFile.println(line);
        }
    }
    
    file.close();
    tempFile.close();
    
    if (!LittleFS.remove(ACTIVITY_LOG_FILE)) {
        Serial.println("[LOG] ⚠️  Warning: Failed to remove old log");
    }
    if (!LittleFS.rename("/activity_temp.log", ACTIVITY_LOG_FILE)) {
        Serial.println("[LOG] ❌ Failed to rename temp log");
        return;
    }
    
    Serial.println("[LOG] ✅ Activity log trimmed successfully");
}

// ============================================================================
// Telemetry Logging
// ============================================================================

void resetTelemetryLoggerState() {
    telemetryLoggerState = TelemetryLoggerState();
}

bool telemetryLoggingEnabled() {
    return config.telemetry_logging_enabled && deviceAPI != nullptr;
}

bool parseDeviceFloat(const String& raw, float& valueOut) {
    String cleaned = raw;
    cleaned.trim();
    cleaned.replace(",", ".");
    if (!cleaned.length()) return false;
    bool hasDigit = false;
    for (size_t i = 0; i < cleaned.length(); i++) {
        char c = cleaned.charAt(i);
        if ((c >= '0' && c <= '9') || c == '-' || c == '+') {
            hasDigit = true;
            break;
        }
    }
    if (!hasDigit) return false;
    valueOut = cleaned.toFloat();
    return !isnan(valueOut);
}

static bool exceedsDelta(const String& current, const String& previous, float threshold) {
    float currentValue = 0.0f;
    float previousValue = 0.0f;
    float safeThreshold = threshold < 0 ? 0 : threshold;
    if (parseDeviceFloat(current, currentValue) && parseDeviceFloat(previous, previousValue)) {
        return fabs(currentValue - previousValue) >= safeThreshold;
    }
    return current != previous;
}

static bool statusCodesChanged(const DeviceStatus& current, const DeviceStatus& previous) {
    return current.st1 != previous.st1 ||
           current.st2 != previous.st2 ||
           current.st3 != previous.st3 ||
           current.st4 != previous.st4 ||
           current.st5 != previous.st5;
}

static bool temperatureBlockChanged(const TemperatureReadings& current,
                                    const TemperatureReadings& previous,
                                    float threshold) {
    return exceedsDelta(current.tep1, previous.tep1, threshold) ||
           exceedsDelta(current.tep5, previous.tep5, threshold) ||
           exceedsDelta(current.tep6, previous.tep6, threshold) ||
           exceedsDelta(current.tep7, previous.tep7, threshold) ||
           exceedsDelta(current.tep9, previous.tep9, threshold);
}

void appendTelemetryLog(const char* reason, bool includeStatus, bool includeTemps, time_t timestamp) {
    if (!telemetryLoggingEnabled()) return;
    if (timestamp < 1000000000) return;
    
    // Use JsonDocument for heap allocation
    JsonDocument doc;
    doc["ts"] = timestamp;
    doc["mode"] = (config.telemetry_logging_mode == TELEMETRY_LOG_DETAILED) ? "detailed" : "general";
    doc["reason"] = reason;

    if (includeStatus && deviceState.statusHasData) {
        JsonObject status = doc["status"].to<JsonObject>();
        float tempVal;
        if (parseDeviceFloat(deviceState.status.pwr, tempVal)) {
            status["pwr"] = tempVal;
        } else {
            status["pwr"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.status.tep2, tempVal)) {
            status["tep2"] = tempVal;
        } else {
            status["tep2"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.status.tep4, tempVal)) {
            status["tep4"] = tempVal;
        } else {
            status["tep4"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.status.tep8, tempVal)) {
            status["tep8"] = tempVal;
        } else {
            status["tep8"] = nullptr;
        }
        status["st1"] = deviceState.status.st1;
        status["st2"] = deviceState.status.st2;
        status["st3"] = deviceState.status.st3;
        status["st4"] = deviceState.status.st4;
        status["st5"] = deviceState.status.st5;
    }

    if (includeTemps && deviceState.tempsHasData) {
        JsonObject temps = doc["temperatures"].to<JsonObject>();
        float tempVal;
        if (parseDeviceFloat(deviceState.temperatures.tep1, tempVal)) {
            temps["tep1"] = tempVal;
        } else {
            temps["tep1"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.temperatures.tep5, tempVal)) {
            temps["tep5"] = tempVal;
        } else {
            temps["tep5"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.temperatures.tep6, tempVal)) {
            temps["tep6"] = tempVal;
        } else {
            temps["tep6"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.temperatures.tep7, tempVal)) {
            temps["tep7"] = tempVal;
        } else {
            temps["tep7"] = nullptr;
        }
        if (parseDeviceFloat(deviceState.temperatures.tep9, tempVal)) {
            temps["tep9"] = tempVal;
        } else {
            temps["tep9"] = nullptr;
        }
    }

    // Send to Cloudflare (no local file storage)
    if (config.cloudflare_enabled && strlen(config.cloudflare_telemetry_url) > 0) {
        if (WiFi.status() == WL_CONNECTED) {
            // Scope-based allocation to free memory immediately after use
            {
                WiFiClientSecure *client = new WiFiClientSecure();
                if (!client) {
                    Serial.println("[Cloudflare] Failed to allocate SSL client");
                    return;
                }
                client->setInsecure();
                
                HTTPClient http;
                http.begin(*client, String(config.cloudflare_telemetry_url) + "/write");
                http.addHeader("Content-Type", "application/json");
                http.setTimeout(5000);
                
                String payload;
                payload.reserve(512); // Pre-allocate reasonable size
                serializeJson(doc, payload);
                
                int httpCode = http.POST(payload);
                if (httpCode > 0) {
                    Serial.printf("[CF] %d\n", httpCode);
                }
                
                http.end();
                delete client; // Free SSL client immediately
            }
        }
    }
}

void handleStatusLogging(const DeviceStatus& status) {
    if (!telemetryLoggingEnabled()) return;
    time_t now = time(nullptr);
    if (now < 1000000000) return;

    bool detailed = (config.telemetry_logging_mode == TELEMETRY_LOG_DETAILED);
    bool shouldLog = detailed;
    const char* reason = detailed ? "status-detailed" : "status-change";

    if (!detailed) {
        if (!telemetryLoggerState.hasStatusSample) {
            shouldLog = true;
            reason = "status-initial";
        } else if (statusCodesChanged(status, telemetryLoggerState.lastStatusSample)) {
            shouldLog = true;
            reason = "status-change";
        } else if (exceedsDelta(status.pwr, telemetryLoggerState.lastStatusSample.pwr, config.telemetry_power_deadband)) {
            shouldLog = true;
            reason = "status-power";
        } else if (exceedsDelta(status.tep2, telemetryLoggerState.lastStatusSample.tep2, config.telemetry_temp_deadband) ||
                   exceedsDelta(status.tep4, telemetryLoggerState.lastStatusSample.tep4, config.telemetry_temp_deadband) ||
                   exceedsDelta(status.tep8, telemetryLoggerState.lastStatusSample.tep8, config.telemetry_temp_deadband)) {
            shouldLog = true;
            reason = "status-temp";
        } else if (config.telemetry_max_interval_minutes > 0) {
            int maxIntervalMinutes = config.telemetry_max_interval_minutes;
            if (telemetryLoggerState.lastStatusLoggedAt == 0 ||
                (now - telemetryLoggerState.lastStatusLoggedAt) >= (maxIntervalMinutes * 60)) {
                shouldLog = true;
                reason = "status-interval";
            }
        }
    }

    if (!shouldLog) return;

    appendTelemetryLog(reason, true, false, now);
    telemetryLoggerState.lastStatusSample = status;
    telemetryLoggerState.hasStatusSample = true;
    telemetryLoggerState.lastStatusLoggedAt = now;
}

void handleTemperatureLogging(const TemperatureReadings& readings) {
    if (!telemetryLoggingEnabled()) return;
    time_t now = time(nullptr);
    if (now < 1000000000) return;

    bool detailed = (config.telemetry_logging_mode == TELEMETRY_LOG_DETAILED);
    bool shouldLog = detailed;
    const char* reason = detailed ? "temperature-detailed" : "temperature-change";

    if (!detailed) {
        if (!telemetryLoggerState.hasTempSample) {
            shouldLog = true;
            reason = "temperature-initial";
        } else if (temperatureBlockChanged(readings, telemetryLoggerState.lastTempSample, config.telemetry_temp_deadband)) {
            shouldLog = true;
            reason = "temperature-change";
        } else if (config.telemetry_max_interval_minutes > 0) {
            int maxIntervalMinutes = config.telemetry_max_interval_minutes;
            if (telemetryLoggerState.lastTempLoggedAt == 0 ||
                (now - telemetryLoggerState.lastTempLoggedAt) >= (maxIntervalMinutes * 60)) {
                shouldLog = true;
                reason = "temperature-interval";
            }
        }
    }

    if (!shouldLog) return;

    appendTelemetryLog(reason, false, true, now);
    telemetryLoggerState.lastTempSample = readings;
    telemetryLoggerState.hasTempSample = true;
    telemetryLoggerState.lastTempLoggedAt = now;
}

void maybeWriteTelemetrySnapshot() {
    if (!telemetryLoggingEnabled()) return;
    if (!deviceState.statusHasData && !deviceState.tempsHasData) return;
    if (config.telemetry_snapshot_minutes <= 0) return;
    time_t now = time(nullptr);
    if (now < 1000000000) return;

    int intervalMinutes = config.telemetry_snapshot_minutes;
    if (intervalMinutes < 1) intervalMinutes = 1;
    if (telemetryLoggerState.lastSnapshotAt == 0 ||
        (now - telemetryLoggerState.lastSnapshotAt) >= (intervalMinutes * 60)) {
        appendTelemetryLog("snapshot", deviceState.statusHasData, deviceState.tempsHasData, now);
        telemetryLoggerState.lastSnapshotAt = now;
    }
}

// ============================================================================
// Configuration Management
// ============================================================================

void loadConfig() {
    preferences.begin("vilp", false);
    
    // Load with defaults
    strcpy(config.wifi_ssid, preferences.getString("wifi_ssid", "").c_str());
    strcpy(config.wifi_password, preferences.getString("wifi_pass", "").c_str());
    strcpy(config.device_ip, preferences.getString("device_ip", "").c_str());
    strcpy(config.device_username, preferences.getString("device_user", "admin").c_str());
    strcpy(config.device_password, preferences.getString("device_pass", "").c_str());
    // Force correct Cloudflare URL with /api prefix
    strcpy(config.cloudflare_telemetry_url, "https://telemetri-api.juhku1.workers.dev/api");
    config.cloudflare_enabled = true;
    
    config.reduction_hours = preferences.getFloat("reduction_h", 6.0);
    config.max_periods = preferences.getInt("max_periods", 4);
    config.max_period_hours = preferences.getFloat("max_period_h", 6.0);
    config.min_gap_hours = preferences.getFloat("min_gap_h", 0.0);
    config.schedule_hour = preferences.getInt("sched_hour", 15);
    config.schedule_minute = preferences.getInt("sched_min", 0);
    config.led_brightness = preferences.getInt("led_bright", 50);
    
    // Hardcoded telemetry settings - always send to Cloudflare D1
    config.telemetry_logging_enabled = true;
    config.telemetry_logging_mode = TELEMETRY_LOG_GENERAL;
    config.telemetry_temp_deadband = 0.5f;  // Send when temp changes ≥0.5°C
    config.telemetry_power_deadband = 5.0f;  // Send when power changes ≥5%
    config.telemetry_max_interval_minutes = 1;  // Send at least every 1 minute
    config.telemetry_snapshot_minutes = 15;  // Full snapshot every 15 minutes
    config.telemetry_retention_days = 7;  // Not used (D1 handles retention)
    
    preferences.end();
    
    Serial.println("\n✓ Configuration loaded");
    if (strlen(config.wifi_ssid) > 0) {
        Serial.printf("  WiFi SSID: %s\n", config.wifi_ssid);
    }
    Serial.printf("  Reduction hours: %.1f\n", config.reduction_hours);
    Serial.printf("  Max periods: %d\n", config.max_periods);
    Serial.printf("  Max period hours: %.1f\n", config.max_period_hours);
    Serial.printf("  Min gap hours: %.1f\n", config.min_gap_hours);
    Serial.printf("  Schedule: %02d:%02d\n", config.schedule_hour, config.schedule_minute);
    Serial.printf("  Logging: %s (%s, ΔT=%.2f, ΔP=%.2f, max=%d min, snapshot=%d min, keep=%d d)\n",
                  config.telemetry_logging_enabled ? "enabled" : "disabled",
                  config.telemetry_logging_mode == TELEMETRY_LOG_DETAILED ? "detailed" : "general",
                  config.telemetry_temp_deadband,
                  config.telemetry_power_deadband,
                  config.telemetry_max_interval_minutes,
                  config.telemetry_snapshot_minutes,
                  config.telemetry_retention_days);
}

void saveConfig() {
    preferences.begin("vilp", false);
    
    preferences.putString("wifi_ssid", config.wifi_ssid);
    preferences.putString("wifi_pass", config.wifi_password);
    preferences.putString("device_ip", config.device_ip);
    preferences.putString("device_user", config.device_username);
    preferences.putString("device_pass", config.device_password);
    preferences.putString("cf_url", config.cloudflare_telemetry_url);
    preferences.putBool("cf_enabled", config.cloudflare_enabled);
    preferences.putFloat("reduction_h", config.reduction_hours);
    preferences.putInt("max_periods", config.max_periods);
    preferences.putFloat("max_period_h", config.max_period_hours);
    preferences.putFloat("min_gap_h", config.min_gap_hours);
    preferences.putInt("sched_hour", config.schedule_hour);
    preferences.putInt("sched_min", config.schedule_minute);
    preferences.putInt("led_bright", config.led_brightness);
    // Telemetry settings are hardcoded, no need to save
    
    preferences.end();
    
    Serial.println("✓ Configuration saved");
}

// Apply LED brightness (0-100 -> 0-255) without losing current color
void applyLedBrightness() {
    int clamped = constrain(config.led_brightness, 0, 100);
    uint8_t scaled = map(clamped, 0, 100, 0, 255);
    uint32_t currentColor = strip.getPixelColor(0);
    strip.setBrightness(scaled);
    strip.setPixelColor(0, currentColor);
    strip.show();
}

// ============================================================================
// WiFi Management
// ============================================================================

bool connectWiFi() {
    WiFi.mode(WIFI_AP_STA);
    WiFi.begin(config.wifi_ssid, config.wifi_password);
    
    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 20) {
        delay(500);
        Serial.print(".");
        attempts++;
    }
    Serial.println();
    
    return WiFi.status() == WL_CONNECTED;
}

void startAccessPoint() {
    WiFi.mode(WIFI_AP_STA);
    WiFi.softAP("ESP32-Vilp", "configure123");
    
    Serial.println("✓ Access Point started");
    Serial.printf("  SSID: ESP32-Vilp\n");
    Serial.printf("  Password: configure123\n");
    Serial.printf("  IP: %s\n", WiFi.softAPIP().toString().c_str());
}

// ============================================================================
// Web Server
// ============================================================================

void setupWebServer() {
    // Favicon handler (prevent 500 errors)
    server.on("/favicon.ico", HTTP_GET, [](AsyncWebServerRequest *request){
        request->send(204); // No Content
    });
    
    // Settings page (ESP32-specific, redirect from old routes)
    server.on("/network", HTTP_GET, handleOptimizationConfig);  // Redirect to combined settings
    server.on("/optimization", HTTP_GET, handleOptimizationConfig);
    server.on("/log", HTTP_GET, handleActivityLog);
    
    // API: Get current configuration
    server.on("/api/config", HTTP_GET, [](AsyncWebServerRequest *request) {
        JsonDocument doc;
        
        // Network settings (without sensitive data)
        doc["wifi_ssid"] = config.wifi_ssid;
        doc["wifi_connected"] = (WiFi.status() == WL_CONNECTED);
        doc["device_ip"] = config.device_ip;
        doc["device_username"] = config.device_username;
        
        // Optimization settings
        doc["reduction_hours"] = config.reduction_hours;
        doc["max_periods"] = config.max_periods;
        doc["max_period_hours"] = config.max_period_hours;
        doc["min_gap_hours"] = config.min_gap_hours;
        doc["schedule_hour"] = config.schedule_hour;
        doc["schedule_minute"] = config.schedule_minute;
        
        // System info
        doc["led_brightness"] = config.led_brightness;
        doc["cloudflare_enabled"] = config.cloudflare_enabled;
        doc["cloudflare_url"] = config.cloudflare_telemetry_url;
        
        // Device status
        doc["heap_free"] = ESP.getFreeHeap();
        doc["uptime_seconds"] = millis() / 1000;
        
        String response;
        serializeJson(doc, response);
        request->send(200, "application/json", response);
    });
    
    // API: Save network configuration (settings only - no job trigger)
    server.on("/api/settings/network", HTTP_POST, [](AsyncWebServerRequest *request){}, NULL,
        [](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
            
        JsonDocument doc;
        DeserializationError error = deserializeJson(doc, data);
        
        if (error) {
            request->send(400, "application/json", "{\"error\":\"Invalid JSON\"}");
            return;
        }
        
        // Update network config
        if (doc["wifi_ssid"].is<const char*>()) {
            strcpy(config.wifi_ssid, doc["wifi_ssid"]);
        }
        if (doc["wifi_password"].is<const char*>()) {
            strcpy(config.wifi_password, doc["wifi_password"]);
        }
        if (doc["device_ip"].is<const char*>()) {
            strcpy(config.device_ip, doc["device_ip"]);
        }
        if (doc["device_username"].is<const char*>()) {
            strcpy(config.device_username, doc["device_username"]);
        }
        if (doc["device_password"].is<const char*>()) {
            strcpy(config.device_password, doc["device_password"]);
        }
        
        saveConfig();

        // Only save - do NOT trigger job or reinit
        request->send(200, "application/json", "{\"success\":true}");
    });
    
    // API: Save optimization configuration
    // API: Save optimization configuration (settings only)
    server.on("/api/settings/optimization", HTTP_POST, [](AsyncWebServerRequest *request){}, NULL,
        [](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
            
        JsonDocument doc;
        DeserializationError error = deserializeJson(doc, data);
        
        if (error) {
            request->send(400, "application/json", "{\"error\":\"Invalid JSON\"}");
            return;
        }
        
        // Update optimization config
        if (doc["reduction_hours"].is<float>()) {
            config.reduction_hours = doc["reduction_hours"];
        }
        if (doc["max_periods"].is<int>()) {
            config.max_periods = doc["max_periods"];
        }
        if (doc["max_period_hours"].is<float>()) {
            config.max_period_hours = doc["max_period_hours"];
        }
        if (doc["min_gap_hours"].is<float>()) {
            config.min_gap_hours = doc["min_gap_hours"];
        }
        
        saveConfig();
        
        // Just save - do NOT trigger job
        Serial.println("✓ Optimization settings saved");
        
        request->send(200, "application/json", "{\"success\":true}");
    });

    // API: Save LED settings (brightness 0-100)
    server.on("/api/settings/led", HTTP_POST, [](AsyncWebServerRequest *request){}, NULL,
        [](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
        JsonDocument doc;
        DeserializationError error = deserializeJson(doc, data);
        if (error) {
            request->send(400, "application/json", "{\"error\":\"Invalid JSON\"}");
            return;
        }
        if (doc["brightness"].is<int>()) {
            config.led_brightness = doc["brightness"];
            applyLedBrightness();
            saveConfig();
            request->send(200, "application/json", "{\"success\":true}");
        } else {
            request->send(400, "application/json", "{\"error\":\"Missing brightness\"}");
        }
    });

    // API: Cloudflare settings
    server.on("/api/settings/cloudflare", HTTP_POST, [](AsyncWebServerRequest *request){}, NULL,
        [](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
        JsonDocument doc;
        DeserializationError error = deserializeJson(doc, data);
        if (error) {
            request->send(400, "application/json", "{\"error\":\"Invalid JSON\"}");
            return;
        }

        if (doc["enabled"].is<bool>()) {
            config.cloudflare_enabled = doc["enabled"].as<bool>();
        }
        if (doc["url"].is<const char*>()) {
            String url = doc["url"].as<String>();
            url.trim();
            if (url.length() > 0 && url.length() < 128) {
                strcpy(config.cloudflare_telemetry_url, url.c_str());
            }
        }

        saveConfig();
        request->send(200, "application/json", "{\"success\":true}");
    });
    
    // API: Get current timer settings from heat pump
    server.on("/api/device/timer", HTTP_GET, [](AsyncWebServerRequest *request) {
        Serial.println("\n⏰ [API] Get timer settings requested");
        
        if (deviceAPI == nullptr) {
            request->send(400, "application/json", "{\"error\":\"Device not configured\"}");
            return;
        }
        
        std::map<String, uint8_t> timerParams;
        if (!deviceAPI->getTimer(timerParams)) {
            request->send(500, "application/json", "{\"error\":\"Failed to fetch timer from device\"}");
            return;
        }
        
        // Convert timer params to JSON with human-readable format
        JsonDocument doc;
        JsonArray periods = doc["periods"].to<JsonArray>();
        
        const char* weekdays[] = {"Ma", "Ti", "Ke", "To", "Pe", "La", "Su"};
        
        // Parse p0-p55 into readable periods (7 days × 4 periods × 2 params)
        for (int day = 0; day < 7; day++) {
            for (int period = 0; period < 4; period++) {
                int startIdx = (day * 8) + (period * 2);
                int endIdx = startIdx + 1;
                
                String startKey = "p" + String(startIdx);
                String endKey = "p" + String(endIdx);
                
                uint8_t startSlot = timerParams[startKey];
                uint8_t endSlot = timerParams[endKey];
                
                // Skip empty periods (255 = not set)
                if (startSlot == 255 || endSlot == 255) {
                    continue;
                }
                
                // Convert slots to time
                uint8_t startHour, startMin, endHour, endMin;
                DeviceAPI::slotToTime(startSlot, startHour, startMin);
                DeviceAPI::slotToTime(endSlot, endHour, endMin);
                
                JsonObject periodObj = periods.add<JsonObject>();
                periodObj["weekday"] = weekdays[day];
                periodObj["weekday_num"] = day;
                periodObj["period_num"] = period;
                periodObj["start"] = String(startHour) + ":" + (startMin < 10 ? "0" : "") + String(startMin);
                periodObj["end"] = String(endHour) + ":" + (endMin < 10 ? "0" : "") + String(endMin);
                periodObj["start_slot"] = startSlot;
                periodObj["end_slot"] = endSlot;
            }
        }
        
        doc["total_periods"] = periods.size();
        
        String response;
        serializeJson(doc, response);
        request->send(200, "application/json", response);
        
        Serial.printf("✅ Returned %d active timer periods\n", periods.size());
    });
    
    // JOB STEP APIs - for granular control
    
    // Step 2: Fetch prices only (no optimization, no device update)
    server.on("/api/job/fetch-prices", HTTP_POST, [](AsyncWebServerRequest *request) {
        Serial.println("\n📊 [JOB-STEP] Fetch prices requested via API");
        
        // Build date strings - use hardcoded EET timezone like main fetchPrices() does
        time_t now;
        time(&now);
        
        struct tm timeinfo;
        localtime_r(&now, &timeinfo);
        
        // Hardcode EET timezone (+02:00) - ESP32 timezone handling is unreliable
        // URL-encode the + sign as %2B for Elering API
        const char* tzFormatted = "%2B02:00";
        
        // TODAY
        char todayStart[35], todayEnd[35];
        strftime(todayStart, sizeof(todayStart), "%Y-%m-%dT00:00:00", &timeinfo);
        strftime(todayEnd, sizeof(todayEnd), "%Y-%m-%dT23:59:59", &timeinfo);
        strcat(todayStart, tzFormatted);
        strcat(todayEnd, tzFormatted);
        
        // TOMORROW
        time_t tomorrow = now + 86400;
        struct tm tomorrowInfo;
        localtime_r(&tomorrow, &tomorrowInfo);
        char tomorrowStart[35], tomorrowEnd[35];
        strftime(tomorrowStart, sizeof(tomorrowStart), "%Y-%m-%dT00:00:00", &tomorrowInfo);
        strftime(tomorrowEnd, sizeof(tomorrowEnd), "%Y-%m-%dT23:59:59", &tomorrowInfo);
        strcat(tomorrowStart, tzFormatted);
        strcat(tomorrowEnd, tzFormatted);
        
        // DAY AFTER
        time_t dayAfter = now + (2 * 86400);
        struct tm dayAfterInfo;
        localtime_r(&dayAfter, &dayAfterInfo);
        char dayAfterStart[35], dayAfterEnd[35];
        strftime(dayAfterStart, sizeof(dayAfterStart), "%Y-%m-%dT00:00:00", &dayAfterInfo);
        strftime(dayAfterEnd, sizeof(dayAfterEnd), "%Y-%m-%dT23:59:59", &dayAfterInfo);
        strcat(dayAfterStart, tzFormatted);
        strcat(dayAfterEnd, tzFormatted);
        
        // Fetch prices
        bool success = priceAPI.fetchPrices(todayStart, todayEnd);
        success = priceAPI.fetchPrices(tomorrowStart, tomorrowEnd) && success;
        success = priceAPI.fetchPrices(dayAfterStart, dayAfterEnd) && success;
        
        if (success) {
            auto prices = priceAPI.getAllPrices();
            int dayCount = prices.size();
            int totalPrices = 0;
            for (const auto& d : prices) {
                totalPrices += d.second.size();
            }
            
            Serial.printf("✅ Fetched %d days, %d total prices\n", dayCount, totalPrices);
            
            char msg[128];
            snprintf(msg, sizeof(msg), "{\"success\":true,\"days\":%d,\"total_prices\":%d}", dayCount, totalPrices);
            request->send(200, "application/json", msg);
        } else {
            Serial.println("❌ Price fetch failed");
            request->send(500, "application/json", "{\"success\":false,\"message\":\"Price fetch failed\"}");
        }
    });
    
    // Step 3: Optimize and update device timer only (no cloud upload)
    server.on("/api/job/optimize", HTTP_POST, [](AsyncWebServerRequest *request) {
        Serial.println("\n🔧 [JOB-STEP] Optimize requested via API");
        
        // Run optimization function
        optimizePeriods();
        
        // Update device timer
        updateDeviceTimer();
        
        // Return result
        if (!optimizedPeriods.empty()) {
            Serial.printf("✅ Optimized %d periods and updated device\n", static_cast<int>(optimizedPeriods.size()));
            
            char msg[128];
            snprintf(msg, sizeof(msg), "{\"success\":true,\"periods\":%d}", static_cast<int>(optimizedPeriods.size()));
            request->send(200, "application/json", msg);
        } else {
            Serial.println("❌ Optimization failed");
            request->send(500, "application/json", "{\"success\":false,\"message\":\"Optimization failed\"}");
        }
    });
    
    // Step 4: Upload to cloud only (prices + schedules)
    server.on("/api/job/upload", HTTP_POST, [](AsyncWebServerRequest *request) {
        Serial.println("\n☁️ [JOB-STEP] Cloud upload requested via API");
        
        // Get raw prices and push to Cloudflare
        auto rawPrices = priceAPI.getAllRawPrices();
        pushPricesToCloudflare(rawPrices);
        
        // Push schedules to Cloudflare
        pushSchedulesToCloudflare(optimizedPeriods);
        
        Serial.println("✅ Data pushed to cloud");
        
        request->send(200, "application/json", "{\"success\":true,\"message\":\"Data pushed to cloud\"}");
    });
    
    // API: Run job now (backward compatibility - full job)
    server.on("/api/run", HTTP_POST, [](AsyncWebServerRequest *request) {
        requestJobRun = true;
        request->send(200, "application/json", "{\"success\":true,\"message\":\"Job will start shortly\"}");
    });
    
    // API: Debug raw 15min prices (cache sizes)
    server.on("/api/debug/raw-prices", HTTP_GET, [](AsyncWebServerRequest *request) {
        auto rawPrices = priceAPI.getAllRawPrices();
        auto devicePrices = priceAPI.getAllPrices();

        JsonDocument doc;
        JsonArray days = doc["days"].to<JsonArray>();

        int totalRaw = 0;
        for (const auto& d : rawPrices) {
            JsonObject obj = days.add<JsonObject>();
            obj["date"] = d.first;
            obj["count"] = static_cast<int>(d.second.size());
            totalRaw += d.second.size();
        }

        doc["raw_days"] = static_cast<int>(rawPrices.size());
        doc["raw_total"] = totalRaw;
        doc["device_days"] = static_cast<int>(devicePrices.size());

        String json;
        serializeJson(doc, json);
        request->send(200, "application/json", json);
    });

    // API: Manual push of raw 15min prices to Cloudflare
    server.on("/api/test/push-raw", HTTP_POST, [](AsyncWebServerRequest *request) {
        auto rawPrices = priceAPI.getAllRawPrices();

        int days = rawPrices.size();
        int total = 0;
        for (const auto& d : rawPrices) total += d.second.size();

        pushPricesToCloudflare(rawPrices);

        JsonDocument doc;
        doc["success"] = true;
        doc["days"] = days;
        doc["total"] = total;
        String json;
        serializeJson(doc, json);
        request->send(200, "application/json", json);
    });

    // API: Force price refetch (clears cache and fetches fresh from Elering)
    server.on("/api/refetch-prices", HTTP_POST, [](AsyncWebServerRequest *request) {
        priceAPI.clearCache();  // Clear cache to force refetch
        request->send(200, "application/json", "{\"success\":true,\"message\":\"Fetching fresh prices...\"}");
        runScheduledJob();  // This will now fetch from Elering and push to Cloudflare
    });
    
    

        // API: Get telemetry from ESP32 local cache (not Cloudflare)
        server.on("/api/telemetry", HTTP_GET, [](AsyncWebServerRequest *request) {
            int limit = 200;
            if (request->hasParam("limit")) {
                limit = request->getParam("limit")->value().toInt();
            }
            if (limit < 10) limit = 10;
            if (limit > 10000) limit = 10000;

            // Return cached device state (single latest entry for now)
            JsonDocument doc;
            JsonArray entries = doc["entries"].to<JsonArray>();
            
            if (deviceState.deviceConfigured && deviceState.statusHasData && deviceState.tempsHasData) {
                JsonObject entry = entries.add<JsonObject>();
                entry["timestamp"] = time(nullptr);
                entry["device_id"] = "esp32";
                
                // Helper to parse numeric value from string like " 26.1°C" or "45%"
                auto parseNumber = [](const String& str) -> float {
                    String clean = str;
                    clean.trim();
                    clean.replace("°C", "");
                    clean.replace("%", "");
                    return clean.toFloat();
                };
                
                // Temperatures from TemperatureReadings (parse from strings)
                entry["tep1"] = parseNumber(deviceState.temperatures.tep1);
                entry["tep5"] = parseNumber(deviceState.temperatures.tep5);
                entry["tep6"] = parseNumber(deviceState.temperatures.tep6);
                entry["tep7"] = parseNumber(deviceState.temperatures.tep7);
                entry["tep9"] = parseNumber(deviceState.temperatures.tep9);
                
                // Temperatures from DeviceStatus (parse from strings)
                entry["tep2"] = parseNumber(deviceState.status.tep2);
                entry["tep4"] = parseNumber(deviceState.status.tep4);
                entry["tep8"] = parseNumber(deviceState.status.tep8);
                
                // Status (parse power as number, st values as integers)
                entry["pwr"] = parseNumber(deviceState.status.pwr);
                entry["st1"] = deviceState.status.st1.toInt();
                entry["st2"] = deviceState.status.st2.toInt();
                entry["st3"] = deviceState.status.st3.toInt();
                entry["st4"] = deviceState.status.st4.toInt();
                entry["st5"] = deviceState.status.st5.toInt();
            }
            
            doc["meta"]["total"] = entries.size();
            doc["meta"]["returned"] = entries.size();
            
            String payload;
            serializeJson(doc, payload);
            request->send(200, "application/json", payload);
        });

        // API: Get prices from ESP32 local cache (15min raw data)
        server.on("/api/prices", HTTP_GET, [](AsyncWebServerRequest *request) {
            String date = "";
            if (request->hasParam("date")) {
                date = request->getParam("date")->value();
            }
            
            if (date.length() == 0) {
                request->send(400, "application/json", "{\"error\":\"Missing date parameter\"}");
                return;
            }
            
            // Get raw 15min prices from cache
            auto allRawPrices = priceAPI.getAllRawPrices();
            
            JsonDocument doc;
            JsonArray prices = doc["prices"].to<JsonArray>();
            
            if (allRawPrices.find(date) != allRawPrices.end()) {
                for (const auto& entry : allRawPrices[date]) {
                    JsonObject priceObj = prices.add<JsonObject>();
                    
                    // Format timestamp as ISO string in EET with timezone offset
                    struct tm timeBuf;
                    localtime_r(&entry.timestamp, &timeBuf);
                    char isoTimestamp[30];
                    strftime(isoTimestamp, sizeof(isoTimestamp), "%Y-%m-%dT%H:%M:%S+02:00", &timeBuf);
                    
                    priceObj["timestamp"] = isoTimestamp;
                    priceObj["price"] = entry.price;
                    priceObj["area"] = "FI";
                }
            }
            
            doc["count"] = prices.size();
            
            String payload;
            serializeJson(doc, payload);
            request->send(200, "application/json", payload);
        });

        // API: Get schedules from ESP32 optimized periods
        server.on("/api/schedules", HTTP_GET, [](AsyncWebServerRequest *request) {
            String date = "";
            if (request->hasParam("date")) {
                date = request->getParam("date")->value();
            }
            
            JsonDocument doc;
            JsonArray schedules = doc["schedules"].to<JsonArray>();
            
            // Convert optimizedPeriods to schedule format
            for (const auto& period : optimizedPeriods) {
                struct tm startTm, endTm;
                gmtime_r(&period.start, &startTm);
                gmtime_r(&period.end, &endTm);
                
                char startDate[11], endDate[11];
                strftime(startDate, sizeof(startDate), "%Y-%m-%d", &startTm);
                strftime(endDate, sizeof(endDate), "%Y-%m-%d", &endTm);
                
                // Only include periods matching requested date
                if (date.length() == 0 || String(startDate) == date || String(endDate) == date) {
                    JsonObject sched = schedules.add<JsonObject>();
                    
                    char startISO[30], endISO[30];
                    strftime(startISO, sizeof(startISO), "%Y-%m-%dT%H:%M:%S.000Z", &startTm);
                    strftime(endISO, sizeof(endISO), "%Y-%m-%dT%H:%M:%S.000Z", &endTm);
                    
                    sched["start"] = startISO;
                    sched["end"] = endISO;
                    sched["date"] = startDate;
                    sched["heater_state"] = 1; // Optimized period = heater ON
                    
                    // Calculate duration in hours
                    float duration_hours = (period.end - period.start) / 3600.0;
                    sched["duration_hours"] = duration_hours;
                    sched["avg_price"] = period.avg_price;
                }
            }
            
            doc["count"] = schedules.size();
            
            String payload;
            serializeJson(doc, payload);
            request->send(200, "application/json", payload);
        });

    server.on("/api/device-telemetry", HTTP_GET, [](AsyncWebServerRequest *request) {
        JsonDocument doc;
        bool configured = deviceState.deviceConfigured;
        doc["deviceConfigured"] = configured;
        if (!configured) {
            String payload;
            serializeJson(doc, payload);
            request->send(200, "application/json", payload);
            return;
        }

        auto addField = [&](JsonObject parent, const char* key, const String& value) {
            JsonObject entry = parent[key].to<JsonObject>();
            entry["raw"] = value;
            entry["display"] = sanitizeDeviceValue(value.length() ? value : String("--"));
        };

        JsonObject statusObj = doc["status"].to<JsonObject>();
        statusObj["available"] = deviceState.statusHasData;
        if (deviceState.statusHasData) {
            JsonObject fields = statusObj["fields"].to<JsonObject>();
            addField(fields, "pwr", deviceState.status.pwr);
            addField(fields, "tep2", deviceState.status.tep2);
            addField(fields, "tep4", deviceState.status.tep4);
            addField(fields, "tep8", deviceState.status.tep8);
            String bitValue = (deviceState.status.st1.length() || deviceState.status.st2.length())
                                ? (deviceState.status.st1 + " / " + deviceState.status.st2)
                                : String("--");
            addField(fields, "statusBits", bitValue);

            JsonObject codes = statusObj["codes"].to<JsonObject>();
            codes["st1"] = deviceState.status.st1;
            codes["st2"] = deviceState.status.st2;
            codes["st3"] = deviceState.status.st3;
            codes["st4"] = deviceState.status.st4;
            codes["st5"] = deviceState.status.st5;

            JsonObject descriptions = statusObj["descriptions"].to<JsonObject>();
            descriptions["st1"] = sanitizeDeviceValue(describeOperatingState(deviceState.status.st1));
            descriptions["st2"] = sanitizeDeviceValue(describeCapacityState(deviceState.status.st2));
            descriptions["st3"] = sanitizeDeviceValue(describeDhwState(deviceState.status.st3));
            descriptions["st4"] = sanitizeDeviceValue(describeNightState(deviceState.status.st4));
            descriptions["st5"] = sanitizeDeviceValue(describeEcoState(deviceState.status.st5));
            statusObj["fetchedAt"] = deviceState.statusFetchedAt;
        } else if (deviceState.statusError.length()) {
            statusObj["error"] = deviceState.statusError;
            statusObj["errorAt"] = deviceState.statusErrorAt;
        }

        JsonObject tempsObj = doc["temperatures"].to<JsonObject>();
        tempsObj["available"] = deviceState.tempsHasData;
        if (deviceState.tempsHasData) {
            JsonObject fields = tempsObj["fields"].to<JsonObject>();
            addField(fields, "tep1", deviceState.temperatures.tep1);
            addField(fields, "tep5", deviceState.temperatures.tep5);
            addField(fields, "tep6", deviceState.temperatures.tep6);
            addField(fields, "tep7", deviceState.temperatures.tep7);
            addField(fields, "tep9", deviceState.temperatures.tep9);
            tempsObj["fetchedAt"] = deviceState.tempsFetchedAt;
        } else if (deviceState.tempsError.length()) {
            tempsObj["error"] = deviceState.tempsError;
            tempsObj["errorAt"] = deviceState.tempsErrorAt;
        }

        time_t freshest = deviceState.statusFetchedAt;
        if (deviceState.tempsFetchedAt > freshest) {
            freshest = deviceState.tempsFetchedAt;
        }
        doc["fetchedAt"] = freshest;

        String payload;
        serializeJson(doc, payload);
        request->send(200, "application/json", payload);
    });
    
    // Serve static files from LittleFS (MUST BE LAST - catches all remaining routes)
    server.serveStatic("/css/", LittleFS, "/css/");
    server.serveStatic("/js/", LittleFS, "/js/");
    server.serveStatic("/", LittleFS, "/").setDefaultFile("index.html");
}

struct StatusOption {
    int code;
    const char* description;
};

String sanitizeDeviceValue(const String& value) {
    if (!value.length()) {
        return String("--");
    }
    String sanitized = value;
    sanitized.replace("&", "&amp;");
    sanitized.replace("<", "&lt;");
    sanitized.replace(">", "&gt;");
    sanitized.replace("°", "&deg;");
    sanitized.replace(String((char)0xB0), "&deg;");
    return sanitized;
}

String buildStatusCard(const char* title,
                       const char* fieldKey,
                       const String& rawValue,
                       const StatusOption* options,
                       size_t optionCount,
                       const String& currentDescription) {
    String trimmed = rawValue;
    trimmed.trim();
    bool hasValue = trimmed.length() > 0;
    int activeValue = hasValue ? trimmed.toInt() : 0;
    bool matched = false;
    String card = "<div class=\"device-status-card\" data-status-field=\"" + String(fieldKey) + "\">";
    card += "<div class=\"label\">" + String(title) + "</div>";
    card += "<div class=\"current-value\">" + currentDescription + "</div>";
    card += "<div class=\"status-options\">";
    for (size_t i = 0; i < optionCount; i++) {
        bool isActive = hasValue && (activeValue == options[i].code);
        if (isActive) matched = true;
        String optionClass = "status-option";
        if (isActive) optionClass += " active";
        card += "<div class=\"" + optionClass + "\" data-status-code=\"" + String(options[i].code) + "\">";
        card += "<span class=\"code\">" + String(options[i].code) + "</span>";
        card += "<span class=\"desc\">" + sanitizeDeviceValue(String(options[i].description)) + "</span>";
        card += "</div>";
    }
    String sanitizedRaw = sanitizeDeviceValue(trimmed);
    card += "<div class=\"status-option unavailable\" data-status-extra=\"unavailable\"";
    if (hasValue) card += " style=\"display:none\"";
    card += "><span class=\"desc\">Ei arvoa</span></div>";
    card += "<div class=\"status-option unknown\" data-status-extra=\"unknown\"";
    if (!hasValue || matched) card += " style=\"display:none\"";
    card += "><span class=\"code\">" + sanitizedRaw + "</span><span class=\"desc\">Tuntematon arvo</span></div>";
    card += "</div></div>";
    return card;
}

String describeOperatingState(const String& rawValue) {
    String trimmed = rawValue;
    trimmed.trim();
    if (!trimmed.length()) return String("--");
    int mode = trimmed.toInt();
    switch (mode) {
        case 1: return String("Lämmitys käynnissä");
        case 2: return String("Jäähdytys käynnissä");
        case 3: return String("Laite pois päältä");
        case 4: return String("Sulatustila käynnissä");
        case 5: return String("Virhetila – tarkista laite");
        default: {
            String sanitized = sanitizeDeviceValue(trimmed);
            return String("Tuntematon arvo (") + sanitized + ")";
        }
    }
}

String describeCapacityState(const String& rawValue) {
    String trimmed = rawValue;
    trimmed.trim();
    if (!trimmed.length()) return String("--");
    int level = trimmed.toInt();
    switch (level) {
        case 0: return String("Ei kapasiteettipyyntöä");
        case 1: return String("Tehotaso: matala lämmitys");
        case 2: return String("Tehotaso: keskitason lämmitys");
        case 3: return String("Tehotaso: korkea lämmitys");
        case 4: return String("Kesä-/viilennystila");
        default: {
            String sanitized = sanitizeDeviceValue(trimmed);
            return String("Tuntematon arvo (") + sanitized + ")";
        }
    }
}

String describeDhwState(const String& rawValue) {
    String trimmed = rawValue;
    trimmed.trim();
    if (!trimmed.length()) return String("--");
    int state = trimmed.toInt();
    switch (state) {
        case 0: return String("Ei käyttövesipyyntöä");
        case 1: return String("Käyttövesi lämmitys käynnissä");
        case 2: return String("Käyttövesi + sähkövastus");
        default: {
            String sanitized = sanitizeDeviceValue(trimmed);
            return String("Tuntematon arvo (") + sanitized + ")";
        }
    }
}

String describeNightState(const String& rawValue) {
    String trimmed = rawValue;
    trimmed.trim();
    if (!trimmed.length()) return String("--");
    if (trimmed == "1") {
        return String("Yö-/hiljainen tila aktiivinen");
    }
    if (trimmed == "0") {
        return String("Yö-/hiljainen tila pois");
    }
    String sanitized = sanitizeDeviceValue(trimmed);
    return String("Tuntematon arvo (") + sanitized + ")";
}

String describeEcoState(const String& rawValue) {
    String trimmed = rawValue;
    trimmed.trim();
    if (!trimmed.length()) return String("--");
    if (trimmed == "1") {
        return String("Säästö-/tariffitila aktiivinen");
    }
    if (trimmed == "0") {
        return String("Normaalitila");
    }
    String sanitized = sanitizeDeviceValue(trimmed);
    return String("Tuntematon arvo (") + sanitized + ")";
}

const StatusOption OPERATING_STATES[] = {
    {1, "Lämmitys käynnissä"},
    {2, "Jäähdytys käynnissä"},
    {3, "Laite pois päältä"},
    {4, "Sulatustila käynnissä"},
    {5, "Virhetila – tarkista laite"}
};

const StatusOption CAPACITY_STATES[] = {
    {0, "Ei kapasiteettipyyntöä"},
    {1, "Tehotaso: matala lämmitys"},
    {2, "Tehotaso: keskitason lämmitys"},
    {3, "Tehotaso: korkea lämmitys"},
    {4, "Kesä-/viilennystila"}
};

const StatusOption DHW_STATES[] = {
    {0, "Ei käyttövesipyyntöä"},
    {1, "Käyttövesi lämmitys käynnissä"},
    {2, "Käyttövesi + sähkövastus"}
};

const StatusOption NIGHT_STATES[] = {
    {0, "Yö-/hiljainen tila pois"},
    {1, "Yö-/hiljainen tila aktiivinen"}
};

const StatusOption ECO_STATES[] = {
    {0, "Normaalitila"},
    {1, "Säästö-/tariffitila aktiivinen"}
};

String generatePriceChart(const DeviceStatus* latestStatus,
                          const TemperatureReadings* latestTemps,
                          bool deviceConfigured,
                          bool statusFailed,
                          bool tempsFailed) {
    String chart = "<div class=\"price-chart\">";
    
    // VAT 25.5%
    const float VAT = 1.255;
    
    // Get all available prices from cache (use RAW 15min data for accurate chart)
    auto allCachedPrices = priceAPI.getAllRawPrices();
    
    // Combine all prices in chronological order (for min/max calculation)
    std::vector<PriceEntry> allPrices;
    for (const auto& dayEntry : allCachedPrices) {
        allPrices.insert(allPrices.end(), dayEntry.second.begin(), dayEntry.second.end());
    }
    
    if (allPrices.empty()) {
        chart += "<p>Ei hintadataa saatavilla. Aja 'Run Now' ensin.</p>";
        chart += "</div>";
        return chart;
    }

    // Build set of optimized 30min slots
    std::set<time_t> optimizedSlots;
    for (const auto& period : optimizedPeriods) {
        time_t slotTime = period.start;
        while (slotTime < period.end) {
            optimizedSlots.insert(slotTime);
            slotTime += 1800; // +30min
        }
    }

    // Calculate average price of non-optimized periods PER DAY
    // Map to store each day's average non-optimized price
    std::map<String, float> dailyAvgPrices;
    auto pricesByDay = priceAPI.getAllPrices();
    
    for (const auto& dayEntry : pricesByDay) {
        float daySum = 0.0;
        int dayCount = 0;
        
        // Calculate average for this specific day's non-optimized periods
        for (const auto& entry : dayEntry.second) {
            if (optimizedSlots.find(entry.timestamp) == optimizedSlots.end()) {
                daySum += entry.price;
                dayCount++;
            }
        }
        
        if (dayCount > 0) {
            dailyAvgPrices[dayEntry.first] = daySum / dayCount;
        }
    }

    // Find min/max prices for scaling
    float minPrice = allPrices[0].price;
    float maxPrice = allPrices[0].price;
    for (const auto& entry : allPrices) {
        if (entry.price < minPrice) minPrice = entry.price;
        if (entry.price > maxPrice) maxPrice = entry.price;
    }
    
    // Calculate smart scale with even intervals
    float minScale, maxScale, interval;
    
    // Determine appropriate interval based on price range
    float range = maxPrice - minPrice;
    if (range <= 5) {
        interval = 1.0;
    } else if (range <= 10) {
        interval = 2.0;
    } else if (range <= 25) {
        interval = 5.0;
    } else if (range <= 50) {
        interval = 10.0;
    } else {
        interval = 20.0;
    }
    
    // Round min/max to nearest interval
    minScale = floor(minPrice / interval) * interval;
    maxScale = ceil(maxPrice / interval) * interval;
    
    // Ensure we have at least 4 intervals
    while ((maxScale - minScale) / interval < 4) {
        maxScale += interval;
    }
    
    float scaleRange = maxScale - minScale;
    
    // Current time for highlighting active period
    time_t now = time(nullptr);
    
    // Generate tabs for each day
    chart += "<div class=\"tabs\">";
    int dayIndex = 0;
    for (const auto& dayEntry : pricesByDay) {
        // Format day name for tab button
        if (!dayEntry.second.empty()) {
            struct tm* tm = localtime(&dayEntry.second[0].timestamp);
            char dayLabel[20];
            strftime(dayLabel, sizeof(dayLabel), "%a %d.%m", tm);
            
            String activeClass = (dayIndex == 0) ? " active" : "";
            chart += "<button class=\"tab-button" + activeClass + "\" onclick=\"switchTab(" + String(dayIndex) + ")\">" + String(dayLabel) + "</button>";
            dayIndex++;
        }
    }
    // Add Device Info tab
    int deviceTabIndex = dayIndex;
    chart += "<button class=\"tab-button\" onclick=\"switchTab(" + String(deviceTabIndex) + ")\">🌡️ Laite</button>";
    chart += "</div>";
    
    // Generate content for each day's tab
    dayIndex = 0;
    for (const auto& dayEntry : pricesByDay) {
        String dayKey = dayEntry.first;
        float dayAvgPrice = dailyAvgPrices[dayKey];
        
        String activeClass = (dayIndex == 0) ? " active" : "";
        chart += "<div class=\"tab-content" + activeClass + "\" id=\"day-" + String(dayIndex) + "\">";
        chart += "<div class=\"price-info\">Hinnat sisältävät ALV 25.5%</div>";
        chart += "<div class=\"bars\">";
        
        int rowIndex = 0;
        for (const auto& entry : dayEntry.second) {
            struct tm* tm = localtime(&entry.timestamp);
            
            // Check if full hour or half hour
            bool isFullHour = (tm->tm_min == 0);
            
            char timeStr[20];
            if (isFullHour) {
                strftime(timeStr, sizeof(timeStr), "%H:%M", tm);
            } else {
                timeStr[0] = '\0'; // Empty for half hours
            }
            
            bool isOptimized = optimizedSlots.find(entry.timestamp) != optimizedSlots.end();
            bool isActive = (now >= entry.timestamp && now < entry.timestamp + 1800);
            
            // Calculate bar width percentage
            float barWidth = ((entry.price - minScale) / scaleRange) * 100.0;
            if (barWidth < 0) barWidth = 0;
            if (barWidth > 100) barWidth = 100;
            
            // Color selection: red=optimized, green=cheap normal, yellow=expensive normal
            // Compare to THIS DAY's average (not overall average)
            String colorClass;
            if (isOptimized) {
                colorClass = "optimized"; // Red
            } else if (entry.price < dayAvgPrice) {
                colorClass = "cheap"; // Green - below this day's average
            } else {
                colorClass = "expensive"; // Yellow - above this day's average
            }
            if (isActive) colorClass += " active";
        
            String rowClass = isActive ? "bar-row active-row" : "bar-row";
            if (isFullHour) rowClass += " hour";
            else rowClass += " half-hour";
            if (tm->tm_hour % 2 == 0) rowClass += " even";
            else rowClass += " odd";
            
            chart += "<div class=\"" + rowClass + "\">";
            chart += "<span class=\"time\">" + String(timeStr) + "</span>";
            chart += "<div class=\"bar-container\">";
            chart += "<div class=\"bar " + colorClass + "\" data-price=\"" + String(entry.price * VAT, 2) + " c/kWh (sis. ALV)\" style=\"width: " + String(barWidth, 1) + "%\"></div>";
            chart += "</div>";
            chart += "<span class=\"price\">" + String(entry.price * VAT, 2) + "</span>";
            chart += "</div>";
            rowIndex++;
        }
        
        chart += "</div>"; // Close bars
        chart += "</div>"; // Close tab-content
        dayIndex++;
    }

    // Device telemetry tab
    chart += "<div class=\"tab-content\" id=\"day-" + String(deviceTabIndex) + "\">";
    chart += "<div class=\"device-panel\">";
    chart += "<h2>Laite</h2>";
    if (!deviceConfigured) {
        chart += "<p class=\"device-empty\">Laitetta ei ole määritetty. Lisää IP-osoite kohdassa Settings → Device.</p>";
    } else {
        bool sectionRendered = false;
        if (latestStatus != nullptr) {
            String powerVal = sanitizeDeviceValue(latestStatus->pwr);
            String outVal = sanitizeDeviceValue(latestStatus->tep2);
            String inVal = sanitizeDeviceValue(latestStatus->tep4);
            String outdoorVal = sanitizeDeviceValue(latestStatus->tep8);
            String statusBits;
            if (latestStatus->st1.length() || latestStatus->st2.length()) {
                statusBits = sanitizeDeviceValue(latestStatus->st1 + " / " + latestStatus->st2);
            } else {
                statusBits = String("--");
            }
            chart += "<div class=\"device-summary\" id=\"device-summary\">Viimeisin status haettu suoraan lämpöpumpulta.</div>";
            chart += "<div class=\"device-grid\">";
            chart += "<div class=\"device-card\"><div class=\"label\">Tehokuorma</div><div class=\"value\" data-device-field=\"pwr\">" + powerVal + "</div></div>";
            chart += "<div class=\"device-card\"><div class=\"label\">Lähtevä vesi</div><div class=\"value\" data-device-field=\"tep2\">" + outVal + "</div><div class=\"subvalue\">tep2</div></div>";
            chart += "<div class=\"device-card\"><div class=\"label\">Saapuva vesi</div><div class=\"value\" data-device-field=\"tep4\">" + inVal + "</div><div class=\"subvalue\">tep4</div></div>";
            chart += "<div class=\"device-card\"><div class=\"label\">Ulkotila</div><div class=\"value\" data-device-field=\"tep8\">" + outdoorVal + "</div><div class=\"subvalue\">tep8</div></div>";
            chart += "<div class=\"device-card\"><div class=\"label\">Status-bitit</div><div class=\"value\" data-device-field=\"statusBits\">" + statusBits + "</div></div>";
            chart += "</div>";
            String operatingDesc = sanitizeDeviceValue(describeOperatingState(latestStatus->st1));
            String capacityDesc = sanitizeDeviceValue(describeCapacityState(latestStatus->st2));
            String dhwDesc = sanitizeDeviceValue(describeDhwState(latestStatus->st3));
            String nightDesc = sanitizeDeviceValue(describeNightState(latestStatus->st4));
            String ecoDesc = sanitizeDeviceValue(describeEcoState(latestStatus->st5));
            chart += "<div class=\"device-subheading\">Tilat ja selitteet</div>";
            chart += "<div class=\"device-status-grid\">";
            chart += buildStatusCard("Käyntitila (st1)", "st1", latestStatus->st1, OPERATING_STATES, sizeof(OPERATING_STATES)/sizeof(StatusOption), operatingDesc);
            chart += buildStatusCard("Tehotaso (st2)", "st2", latestStatus->st2, CAPACITY_STATES, sizeof(CAPACITY_STATES)/sizeof(StatusOption), capacityDesc);
            chart += buildStatusCard("Käyttövesi (st3)", "st3", latestStatus->st3, DHW_STATES, sizeof(DHW_STATES)/sizeof(StatusOption), dhwDesc);
            chart += buildStatusCard("Yötila (st4)", "st4", latestStatus->st4, NIGHT_STATES, sizeof(NIGHT_STATES)/sizeof(StatusOption), nightDesc);
            chart += buildStatusCard("Säästötila (st5)", "st5", latestStatus->st5, ECO_STATES, sizeof(ECO_STATES)/sizeof(StatusOption), ecoDesc);
            chart += "</div>";
            sectionRendered = true;
        } else if (statusFailed) {
            chart += "<p class=\"device-empty\">Laitteen tilaa ei saatu haettua. Tarkista yhteys ja yritä uudelleen.</p>";
            sectionRendered = true;
        }

        if (latestTemps != nullptr) {
            const char* sensorLabels[5] = {
                "Lämmönvaihdin",
                "ETS-E anturi",
                "ETS-F anturi",
                "ETS-G anturi",
                "Lämpökäyrä"
            };
            const char* sensorCodes[5] = { "tep1", "tep5", "tep6", "tep7", "tep9" };
            String sensorValues[5] = {
                sanitizeDeviceValue(latestTemps->tep1),
                sanitizeDeviceValue(latestTemps->tep5),
                sanitizeDeviceValue(latestTemps->tep6),
                sanitizeDeviceValue(latestTemps->tep7),
                sanitizeDeviceValue(latestTemps->tep9)
            };
            chart += "<div class=\"device-subheading\">Lisälämpötilat</div>";
            chart += "<div class=\"device-grid\">";
            for (int i = 0; i < 5; i++) {
                String label = String(sensorLabels[i]);
                String code = String(sensorCodes[i]);
                chart += "<div class=\"device-card\"><div class=\"label\">" + label + "</div><div class=\"value\" data-temp-field=\"" + code + "\">" + sensorValues[i] + "</div><div class=\"subvalue\">" + code + "</div></div>";
            }
            chart += "</div>";
            sectionRendered = true;
        } else if (tempsFailed) {
            chart += "<p class=\"device-empty\">Lisälämpötiloja ei saatu haettua. Tarkista yhteys ja yritä uudelleen.</p>";
            sectionRendered = true;
        }

        if (!sectionRendered) {
            chart += "<p class=\"device-empty\">Laitetietoja ei ole saatavilla.</p>";
        }
    }
    chart += "</div></div>";
    
    chart += "<div id=\"device-tab-meta\" data-device-index=\"" + String(deviceTabIndex) + "\" style=\"display:none\"></div>";
    chart += "</div>";
    return chart;
}

void handleRoot(AsyncWebServerRequest *request) {
    // Check price data status
    time_t now = time(nullptr);
    struct tm* timeinfo = localtime(&now);
    char today[11], tomorrow[11];
    strftime(today, sizeof(today), "%Y-%m-%d", timeinfo);
    
    time_t tomorrow_t = now + 86400;
    struct tm* tomorrow_info = localtime(&tomorrow_t);
    strftime(tomorrow, sizeof(tomorrow), "%Y-%m-%d", tomorrow_info);
    
    // Format current time for display (HH:MM)
    char currentTime[100];
    strftime(currentTime, sizeof(currentTime), "%H:%M", timeinfo);
    
    auto todayPrices = priceAPI.getPricesForDay(today);
    auto tomorrowPrices = priceAPI.getPricesForDay(tomorrow);

    // Use cached device state for telemetry tab
    DeviceStatus latestStatus;
    TemperatureReadings latestTemps;
    bool deviceConfigured = deviceState.deviceConfigured;
    bool statusAvailable = false;
    bool statusFailed = false;
    bool tempsAvailable = false;
    bool tempsFailed = false;

    if (deviceConfigured && deviceState.statusHasData) {
        latestStatus = deviceState.status;
        statusAvailable = true;
    } else if (deviceConfigured && deviceState.statusError.length()) {
        statusFailed = true;
    }

    if (deviceConfigured && deviceState.tempsHasData) {
        latestTemps = deviceState.temperatures;
        tempsAvailable = true;
    } else if (deviceConfigured && deviceState.tempsError.length()) {
        tempsFailed = true;
    }
    
    // Generate price chart HTML
    String priceChartHtml = generatePriceChart(statusAvailable ? &latestStatus : nullptr,
                                               tempsAvailable ? &latestTemps : nullptr,
                                               deviceConfigured,
                                               statusFailed,
                                               tempsFailed);
    
    String html = R"html(
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Impromat Nordpool Price Optimizer</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #1a1a2e; padding: 8px 15px 15px 15px; }
        .container { max-width: 1000px; margin: 0 auto; background: #16213e; padding: 15px 20px 20px 20px; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.3); }
        .header-box { display: flex; align-items: center; gap: 8px; margin-bottom: 0px; position: relative; }
        .logo-icon { width: 64px; height: 64px; flex-shrink: 0; }
        .settings-icon { position: absolute; right: 0; top: 50%; transform: translateY(-50%); font-size: 28px; cursor: pointer; opacity: 0.7; transition: all 0.3s; text-decoration: none; }
        .settings-icon:hover { opacity: 1; transform: translateY(-50%) scale(1.2); }
        h1 { background: linear-gradient(135deg, #00d9ff 0%, #667eea 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; margin: 0; font-size: 56px; font-weight: 700; letter-spacing: 3px; line-height: 1; }
        .subtitle { color: #8a9fc8; margin-bottom: 10px; font-size: 10px; letter-spacing: 0.5px; margin-left: 72px; line-height: 1.2; margin-top: -6px; }
        .status-line { display: flex; align-items: center; justify-content: flex-end; gap: 12px; margin-top: 0px; margin-bottom: 8px; color: #00d9ff; font-size: 13px; }
        
        /* Price chart styles */
        .price-chart { margin-top: 0px; }
        .tabs { display: flex; gap: 4px; margin-bottom: 8px; }
        .tab-button { background: #1a2a40; color: #8a9fc8; padding: 8px 16px; border: none; border-radius: 6px 6px 0 0; cursor: pointer; font-size: 12px; font-weight: 600; transition: all 0.2s; }
        .tab-button:hover { background: #2a3a50; color: #b5c5e0; }
        .tab-button.active { background: linear-gradient(135deg, #00b4d8 0%, #0096c7 100%); color: #ffffff; }
        .tab-content { display: none; }
        .tab-content.active { display: block; }
        .price-info { text-align: center; font-size: 11px; color: #8a9fc8; margin-bottom: 6px; padding: 4px; background: #0f1a2e; border-radius: 4px; }
        .bars { max-height: 900px; overflow-y: auto; border: 1px solid #2a3a5a; border-radius: 6px; padding: 8px; background: #0a1220; display: grid; grid-template-columns: 60px 1fr 55px; gap: 0 2px; }
        .bar-row { display: contents; font-size: 11px; color: #c5d0e8; }
        .bar-row.active-row .time,
        .bar-row.active-row .bar-container,
        .bar-row.active-row .price { background: #1e3a50; }
        .bar-row .time { grid-column: 1; font-weight: 500; display: flex; align-items: center; padding: 0 4px; overflow: visible; line-height: 13px; }
        .bar-row.even .time { background: #2a3848; }
        .bar-row.odd .time { background: #0a1220; }
        .bar-row.hour .time { grid-row: span 2; font-size: 14px; font-weight: 600; }
        .bar-row .bar-container { grid-column: 2; position: relative; height: 13px; background: #1a2a40; border-radius: 2px; margin: 1px 0; }
        .bar-row .bar { height: 100%; border-radius: 2px; transition: all 0.2s; position: relative; }
        .bar-row .bar.cheap { background: #22c55e; }
        .bar-row .bar.expensive { background: #f59e0b; }
        .bar-row .bar.optimized { background: #f43f5e; }
        .bar-row .bar.active { border-left: 3px solid #00d9ff; }
        .bar-row .bar.cheap.active { background: #4ade80; }
        .bar-row .bar.expensive.active { background: #fbbf24; }
        .bar-row .bar.optimized.active { background: #fb7185; }
        .bar-row .bar:hover { opacity: 0.85; cursor: pointer; }
        .bar-row .bar:hover::after { content: attr(data-price); position: absolute; bottom: 100%; left: 50%; transform: translateX(-50%); background: rgba(0,0,0,0.9); color: #fff; padding: 4px 8px; border-radius: 4px; font-size: 11px; white-space: nowrap; margin-bottom: 4px; z-index: 1000; }
        .bar-row .price { grid-column: 3; text-align: right; font-family: monospace; color: #d5e0f5; font-size: 11px; display: flex; align-items: center; justify-content: flex-end; padding: 0 4px; }
        .legend { margin-top: 12px; display: flex; gap: 18px; font-size: 12px; color: #a5b5d0; }
        .legend-box { display: inline-block; width: 20px; height: 12px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }
        .legend-box.normal { background: #10b981; }
        .legend-box.optimized { background: #ef4444; }
        .legend-box.active { background: #34d399; border-left: 4px solid #00d9ff; }
        .device-panel { background: #0a1220; border: 1px solid #2a3a5a; border-radius: 8px; padding: 20px; color: #c5d0e8; }
        .device-panel h2 { font-size: 18px; margin-bottom: 12px; color: #f8fafc; }
        .device-summary { margin-bottom: 16px; font-size: 13px; color: #90a2c4; }
        .device-subheading { margin-top: 22px; padding-top: 10px; border-top: 1px solid #1f2a38; font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #7f8eac; }
        .device-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
        .device-card { background: #121c30; border: 1px solid #23324a; border-radius: 8px; padding: 14px; }
        .device-card .label { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #7f8eac; margin-bottom: 6px; }
        .device-card .value { font-size: 20px; font-weight: 600; color: #e2e8f0; }
        .device-card .subvalue { font-size: 12px; color: #9fb2d4; margin-top: 4px; }
        .device-status-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 12px; }
        .device-status-card { background: #0f1830; border: 1px solid #22304a; border-radius: 8px; padding: 12px; }
        .device-status-card .label { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #7f8eac; margin-bottom: 4px; }
        .device-status-card .current-value { font-size: 13px; color: #d9e3fb; margin-bottom: 6px; }
        .status-options { display: flex; flex-direction: column; gap: 6px; }
        .status-option { border: 1px solid #1f2940; border-radius: 6px; padding: 6px 8px; display: flex; align-items: center; gap: 8px; font-size: 12px; color: #9fb2d4; }
        .status-option .code { font-family: 'Courier New', monospace; font-size: 12px; background: #1a2438; padding: 2px 6px; border-radius: 4px; color: #7dd3fc; }
        .status-option.active { border-color: #00b4d8; background: rgba(0, 180, 216, 0.1); color: #e2f3ff; }
        .status-option.active .code { background: #00b4d8; color: #0b1524; }
        .status-option.unavailable, .status-option.unknown { border-style: dashed; color: #7f8eac; }
        .device-empty { color: #9fb2d4; text-align: center; padding: 30px 0; font-size: 14px; }
        .history-panel { background: #0a1220; border: 1px solid #2a3a5a; border-radius: 8px; padding: 20px; color: #c5d0e8; min-height: 360px; display: flex; flex-direction: column; gap: 16px; }
        .history-status { font-size: 13px; color: #8a9fc8; }
        .history-status.error { color: #f87171; }
        .history-view-toggle { display: inline-flex; gap: 8px; background: #050b16; padding: 6px; border-radius: 999px; align-self: flex-start; }
        .history-view-button { border: none; border-radius: 999px; padding: 6px 16px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; color: #7f8eac; background: transparent; cursor: pointer; transition: all 0.2s; }
        .history-view-button.active { background: linear-gradient(135deg, #00b4d8 0%, #0096c7 100%); color: #0a1220; font-weight: 600; }
        .history-view { display: none; }
        .history-view.active { display: block; }
        .history-table { border: 1px solid #1c2840; border-radius: 10px; overflow: hidden; background: #050b16; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.02); }
        .history-table-row { display: grid; grid-template-columns: 140px 140px 150px 110px 1fr 24px; gap: 0; padding: 10px 14px; font-size: 12px; color: #c5d0e8; border-bottom: 1px solid #101a2f; align-items: center; cursor: pointer; }
        .history-table-row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .history-table-row.header { background: #111d34; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #7f8eac; cursor: default; }
        .history-table-row:last-of-type { border-bottom: none; }
        .history-table-entry { border-bottom: 1px solid rgba(255,255,255,0.03); }
        .history-table-entry:last-of-type { border-bottom: none; }
        .history-table-row:hover { background: rgba(0, 217, 255, 0.05); }
        .history-row-arrow { justify-self: end; font-size: 10px; color: #4b5c7c; transition: transform 0.2s; }
        .history-table-entry.expanded .history-row-arrow { transform: rotate(-180deg); }
        .history-table-body { max-height: 520px; overflow-y: auto; }
        .history-detail { display: none; padding: 12px 20px 18px 20px; background: #080f1e; border-top: 1px solid #111d34; }
        .history-table-entry.expanded .history-detail { display: block; }
        .history-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
        .history-field { background: rgba(4,10,22,0.9); border: 1px solid #16233b; border-radius: 8px; padding: 8px 10px; }
        .history-field span { display: block; }
        .history-field .label { font-size: 10px; text-transform: uppercase; color: #7f8eac; letter-spacing: 0.5px; }
        .history-field .value { font-size: 14px; color: #e2e8f0; font-weight: 600; margin-top: 2px; }
        .history-detail-empty { font-size: 12px; color: #7f8eac; text-align: center; padding: 10px 0; }
        .history-chart-controls { margin-top: 12px; }
        .chart-metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 10px; }
        .chart-metrics label.metric-hidden { display: none; }
        .chart-filter { padding-top: 10px; border-top: 1px solid #1c2840; }
        .chart-filter label { display: flex; align-items: center; gap: 6px; color: #9fb2d4; cursor: pointer; font-size: 12px; font-weight: 600; }
        .chart-filter input[type="checkbox"] { accent-color: #f59e0b; cursor: pointer; }
        .chart-metrics label { display: flex; align-items: center; gap: 6px; color: #c5d0e8; cursor: pointer; font-size: 12px; }
        .chart-metrics input[type="checkbox"] { accent-color: #00b4d8; cursor: pointer; }
        #history-chart-canvas { width: 100%; height: 500px; border: 1px solid #1c2840; border-radius: 8px; background: #050b16; cursor: crosshair; }
        .history-chart-empty { font-size: 12px; color: #7f8eac; text-align: center; margin-top: 10px; display: none; }
        .history-chart-summary { font-size: 12px; color: #9fb2d4; margin-top: 6px; }
        .history-chart-legend { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 8px; font-size: 11px; }
        .legend-item { display: flex; align-items: center; gap: 6px; color: #9fb2d4; }
        .legend-color { width: 20px; height: 3px; border-radius: 2px; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header-box">
            <svg class="logo-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M13 2L3 14h8l-1 8 10-12h-8l1-8z" fill="url(#grad)" stroke="#00d9ff" stroke-width="1.5" stroke-linejoin="round"/>
                <defs>
                    <linearGradient id="grad" x1="3" y1="2" x2="13" y2="22" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" style="stop-color:#00d9ff;stop-opacity:1" />
                        <stop offset="100%" style="stop-color:#667eea;stop-opacity:1" />
                    </linearGradient>
                </defs>
            </svg>
            <h1>NIPO</h1>
            <a class="settings-icon" href="/optimization">⚙️</a>
        </div>
        <div class="subtitle">Nordpool Impromat<br>Price Optimizer</div>
)html";
    
    // Append device time line (prefer pump's raw rtcc if available)
    String deviceTimeDisplay;
    if (deviceAPI != nullptr) {
        String rtcc = deviceAPI->getRtccRaw();
        if (rtcc.length() > 0) {
            deviceTimeDisplay = rtcc;
        }
    }
    if (deviceTimeDisplay.length() == 0) {
        deviceTimeDisplay = String(currentTime);
    }

    // Parse HH:MM from rtcc format "Su  01:06:17  11.01.2026" or fallback HH:MM
    String timeDisplay = "";
    
    // If it contains spaces, parse rtcc format
    if (deviceTimeDisplay.indexOf(' ') != -1) {
        // Find time part between first and last space groups
        // Format: "Su  01:06:17  11.01.2026"
        int firstSpace = deviceTimeDisplay.indexOf(' ');
        if (firstSpace != -1) {
            // Skip multiple spaces
            while (firstSpace < deviceTimeDisplay.length() && deviceTimeDisplay.charAt(firstSpace) == ' ') {
                firstSpace++;
            }
            // Now at start of HH:MM:SS, extract HH:MM (first 5 chars)
            if (firstSpace + 5 <= deviceTimeDisplay.length()) {
                timeDisplay = deviceTimeDisplay.substring(firstSpace, firstSpace + 5);
            }
        }
    } else {
        // Already just time, use as-is
        timeDisplay = deviceTimeDisplay;
    }
    
    // Validate HH:MM format
    if (timeDisplay.length() < 5 || timeDisplay.charAt(2) != ':') {
        timeDisplay = String(currentTime);
    }
    
    html += "<div class='status-line'>";
    html += "<span>" + timeDisplay + "</span>";
    html += "</div>";

    html += priceChartHtml;
    
    html += R"html(
    </div>
    <script>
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
        // Reload chart automatically when optimization settings change in another tab
        window.addEventListener('storage', (event) => {
            if (event.key === 'nipo-refresh-chart' && event.newValue) {
                location.reload();
            }
        });

        function switchTab(tabIndex) {
            // Hide all tab contents
            const contents = document.querySelectorAll('.tab-content');
            contents.forEach(content => content.classList.remove('active'));
            
            // Deactivate all tab buttons
            const buttons = document.querySelectorAll('.tab-button');
            buttons.forEach(button => button.classList.remove('active'));
            
            // Show selected tab content
            document.getElementById('day-' + tabIndex).classList.add('active');
            
            // Activate selected tab button
            buttons[tabIndex].classList.add('active');

            handleDeviceTabVisibility(tabIndex);
            handleHistoryTabVisibility(tabIndex);
        }
        
        async function runNow() {
            if (confirm('Aja optimointi nyt?')) {
                const response = await fetch('/api/run', { method: 'POST' });
                const data = await response.json();
                alert(data.message || 'Job started');
                setTimeout(() => location.reload(), 2000);
            }
        }

        function handleDeviceTabVisibility(tabIndex) {
            if (DEVICE_TAB_INDEX === -1) return;
            if (tabIndex === DEVICE_TAB_INDEX) {
                startDevicePolling();
            } else {
                stopDevicePolling();
            }
        }

        function handleHistoryTabVisibility(tabIndex) {
            if (HISTORY_TAB_INDEX === -1) return;
            if (tabIndex === HISTORY_TAB_INDEX && !historyLoaded && !historyLoading) {
                reloadTelemetryHistory();
            }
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
                const response = await fetch('/api/device-telemetry');
                if (!response.ok) throw new Error('HTTP ' + response.status);
                const data = await response.json();
                applyDeviceTelemetry(data);
            } catch (error) {
                updateDeviceSummary('Laitteen päivitys epäonnistui');
            }
        }

        function updateDeviceSummary(text) {
            const summary = document.getElementById('device-summary');
            if (summary && text) {
                summary.textContent = text;
            }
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
            if (current) {
                current.textContent = description || '--';
            }
            const trimmed = (rawValue || '').toString().trim();
            let matched = false;
            card.querySelectorAll('.status-option[data-status-code]').forEach(option => {
                const code = option.dataset.statusCode || '';
                const isActive = trimmed && code === trimmed;
                option.classList.toggle('active', !!isActive);
                if (isActive) matched = true;
            });
            const unavailable = card.querySelector('.status-option.unavailable');
            if (unavailable) {
                unavailable.style.display = trimmed ? 'none' : 'flex';
            }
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
                // Try Cloudflare first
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
                
                // Fallback to local ESP32
                const localUrl = '/api/telemetry?limit=' + HISTORY_FETCH_LIMIT;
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
            // Direct field access (Cloudflare format)
            if (entry[key] !== undefined && entry[key] !== null) return entry[key];
            // Nested format (local ESP32 format)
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
            
            // Find time range
            let minTs = Infinity, maxTs = -Infinity;
            datasets.forEach(ds => {
                ds.points.forEach(p => {
                    if (p.ts < minTs) minTs = p.ts;
                    if (p.ts > maxTs) maxTs = p.ts;
                });
            });
            const tsRange = maxTs - minTs || 1;
            
            // Separate temp and % metrics
            const tempDatasets = datasets.filter(ds => ds.unit === '°C');
            const pctDatasets = datasets.filter(ds => ds.unit === '%');
            
            // Calculate ranges
            let tempMin = Infinity, tempMax = -Infinity;
            tempDatasets.forEach(ds => {
                ds.points.forEach(p => {
                    if (p.value < tempMin) tempMin = p.value;
                    if (p.value > tempMax) tempMax = p.value;
                });
            });
            const tempRange = tempMax - tempMin || 1;
            
            let pctMin = 0, pctMax = 100;
            if (pctDatasets.length > 0) {
                pctMin = 0;
                pctMax = 100;
            }
            const pctRange = pctMax - pctMin || 1;
            
            // Draw axes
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
            
            // Grid lines
            ctx.strokeStyle = 'rgba(255,255,255,0.05)';
            const gridLines = 5;
            for (let i = 0; i <= gridLines; i++) {
                const y = padding.top + (plotHeight / gridLines) * i;
                ctx.beginPath();
                ctx.moveTo(padding.left, y);
                ctx.lineTo(width - padding.right, y);
                ctx.stroke();
            }
            
            // Y-axis labels (left - temps)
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
            
            // Y-axis labels (right - %)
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
            
            // Draw temp datasets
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
            
            // Draw % datasets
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
            
            // Time labels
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
            } catch (e) {
                // Ignore localStorage errors
            }
        }
        
        function loadChartSettings() {
            try {
                const saved = localStorage.getItem('nipo-chart-settings');
                if (!saved) return;
                const settings = JSON.parse(saved);
                
                // Apply metric selections
                if (settings.metrics && Array.isArray(settings.metrics)) {
                    document.querySelectorAll('.metric-check').forEach(cb => {
                        cb.checked = settings.metrics.includes(cb.value);
                    });
                }
                
                // Apply hide zeros setting
                const hideZeros = document.getElementById('hide-zero-metrics');
                if (hideZeros && typeof settings.hideZeros === 'boolean') {
                    hideZeros.checked = settings.hideZeros;
                }
            } catch (e) {
                // Ignore localStorage errors
            }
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
    </script>
</body>
</html>
)html";
    
    request->send(200, "text/html", html);
}

void handleActivityLog(AsyncWebServerRequest *request) {
    String logContent = "";
    
    // Read activity log (limit to last 10 days ~ 1000 lines)
    if (LittleFS.exists(ACTIVITY_LOG_FILE)) {
        File file = LittleFS.open(ACTIVITY_LOG_FILE, "r");
        if (file) {
            // Read file backwards (newest first) - simplified: just read all and display
            while (file.available()) {
                logContent += file.readStringUntil('\n') + "\n";
            }
            file.close();
        }
    } else {
        logContent = "Ei lokimerkintöjä.\n";
    }
    
    String html = R"html(
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Activity Log - Impromat Nordpool</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: Arial, sans-serif; background: #f0f0f0; padding: 20px; }
        .container { max-width: 1000px; margin: 0 auto; background: white; padding: 20px; border-radius: 8px; }
        h1 { color: #333; margin-bottom: 20px; }
        pre { background: #1e1e1e; color: #d4d4d4; padding: 15px; border-radius: 4px; overflow-x: auto; max-height: 600px; overflow-y: auto; font-size: 12px; line-height: 1.4; }
        button { background: #6c757d; color: white; padding: 12px 24px; border: none; border-radius: 4px; cursor: pointer; margin-top: 15px; }
        button:hover { background: #5a6268; }
    </style>
</head>
<body>
    <div class="container">
        <h1>📋 Activity Log (Viimeiset 500 riviä)</h1>
        <pre>)html" + logContent + R"html(</pre>
        <button onclick="location.href='/'">Takaisin</button>
    </div>
</body>
</html>
)html";
    request->send(200, "text/html", html);
}

void handleOptimizationConfig(AsyncWebServerRequest *request) {
    // Read activity log for Log section
    String logContent = "";
    if (LittleFS.exists(ACTIVITY_LOG_FILE)) {
        File file = LittleFS.open(ACTIVITY_LOG_FILE, "r");
        if (file) {
            while (file.available()) {
                logContent += file.readStringUntil('\n') + "\n";
            }
            file.close();
        }
    } else {
        logContent = "Ei lokimerkintöjä.\n";
    }
    
    String html = R"html(
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Settings - NIPO</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #1a1a2e; padding: 15px; }
        .container { max-width: 1200px; margin: 0 auto; background: #16213e; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.3); display: flex; min-height: 600px; }
        
        /* Sidebar navigation */
        .sidebar { width: 220px; background: #0f1729; border-radius: 12px 0 0 12px; padding: 20px 0; }
        .sidebar h1 { color: #00d9ff; padding: 0 20px; margin-bottom: 25px; font-size: 20px; }
        .menu-item { padding: 12px 20px; color: #8a9fc8; cursor: pointer; transition: all 0.2s; border-left: 3px solid transparent; display: flex; align-items: center; gap: 10px; }
        .menu-item:hover { background: #1a2640; color: #b5c5e0; }
        .menu-item.active { background: #1e3a50; border-left-color: #00d9ff; color: #ffffff; font-weight: 600; }
        .menu-icon { font-size: 18px; width: 24px; text-align: center; }
        
        /* Content area */
        .content { flex: 1; padding: 30px; }
        .section { display: none; }
        .section.active { display: block; }
        .section h2 { color: #d5e0f5; margin-bottom: 20px; font-size: 22px; }
        .section h3 { color: #b5c5e0; margin-top: 25px; margin-bottom: 15px; font-size: 16px; }
        
        /* Form styles */
        label { display: block; margin-top: 15px; margin-bottom: 5px; font-weight: 600; color: #a5b5d0; font-size: 13px; }
        input { width: 100%; padding: 10px; border: 1px solid #2a3a5a; background: #0a1220; color: #d5e0f5; border-radius: 6px; font-size: 14px; }
        input:focus { outline: none; border-color: #00b4d8; }
        select { width: 100%; padding: 10px; border: 1px solid #2a3a5a; background: #0a1220; color: #d5e0f5; border-radius: 6px; font-size: 14px; }
        select:focus { outline: none; border-color: #00b4d8; }
        .toggle-row { display: flex; align-items: center; gap: 10px; margin-top: 15px; color: #a5b5d0; }
        .toggle-row input[type="checkbox"] { width: auto; accent-color: #00b4d8; }
        .toggle-row .toggle-label { margin: 0; font-weight: 600; }
        button { background: linear-gradient(135deg, #00b4d8 0%, #0096c7 100%); color: white; padding: 12px 24px; border: none; border-radius: 6px; cursor: pointer; font-weight: 600; margin-top: 15px; margin-right: 10px; transition: all 0.3s; }
        button:hover { transform: translateY(-2px); box-shadow: 0 4px 12px rgba(0, 180, 216, 0.5); }
        button.secondary { background: linear-gradient(135deg, #4a5568 0%, #2d3748 100%); }
        button.secondary:hover { box-shadow: 0 4px 12px rgba(74, 85, 104, 0.5); }
        button.run-now { background: linear-gradient(135deg, #10b981 0%, #059669 100%); width: 100%; padding: 16px; font-size: 16px; }
        button.run-now:hover { box-shadow: 0 4px 12px rgba(16, 185, 129, 0.5); }
        
        /* Log display */
        .log-container { background: #0a1220; border: 1px solid #2a3a5a; border-radius: 6px; padding: 15px; max-height: 500px; overflow-y: auto; font-family: 'Courier New', monospace; font-size: 12px; line-height: 1.6; color: #a5b5d0; }
        
        /* Back button */
        .back-btn { position: absolute; top: 20px; right: 20px; background: rgba(74, 85, 104, 0.5); padding: 8px 16px; border-radius: 6px; color: #8a9fc8; text-decoration: none; font-size: 13px; transition: all 0.2s; }
        .back-btn:hover { background: rgba(74, 85, 104, 0.8); color: #d5e0f5; }
    </style>
</head>
<body>
    <div class="container">
        <div class="sidebar">
            <h1>⚙️ Settings</h1>
            <div class="menu-item active" onclick="showSection('network', this)">
                <span class="menu-icon">📡</span>
                <span>Network</span>
            </div>
            <div class="menu-item" onclick="showSection('device', this)">
                <span class="menu-icon">🔌</span>
                <span>Device</span>
            </div>
            <div class="menu-item" onclick="showSection('optimization', this)">
                <span class="menu-icon">⚡</span>
                <span>Optimization</span>
            </div>
            <div class="menu-item" onclick="showSection('led', this)">
                <span class="menu-icon">💡</span>
                <span>LED</span>
            </div>
            <div class="menu-item" onclick="showSection('cloudflare', this)">
                <span class="menu-icon">☁️</span>
                <span>Cloudflare</span>
            </div>
            <div class="menu-item" onclick="showSection('log', this)">
                <span class="menu-icon">📋</span>
                <span>Activity Log</span>
            </div>
            <div class="menu-item" onclick="showSection('run', this)">
                <span class="menu-icon">▶️</span>
                <span>Run Now</span>
            </div>
        </div>
        
        <div class="content">
            <a class="back-btn" href="/">← Home</a>
            
            <!-- Network Settings Section -->
            <div id="network" class="section active">
                <h2>📡 Network Settings</h2>
                <form id="networkForm">
                    <label>WiFi SSID</label>
                    <input type="text" name="wifi_ssid" value=")html" + String(config.wifi_ssid) + R"html(" required>
                    <label>WiFi Password</label>
                    <input type="password" name="wifi_password" value=")html" + String(config.wifi_password) + R"html(">
                    <button type="submit">Save Network Settings</button>
                </form>
            </div>
            
            <!-- Device Settings Section -->
            <div id="device" class="section">
                <h2>🔌 Device Settings</h2>
                <form id="deviceForm">
                    <label>Device IP Address</label>
                    <input type="text" name="device_ip" value=")html" + String(config.device_ip) + R"html(" required>
                    <label>Device Username</label>
                    <input type="text" name="device_username" value=")html" + String(config.device_username) + R"html(" required>
                    <label>Device Password</label>
                    <input type="password" name="device_password" value=")html" + String(config.device_password) + R"html(">
                    <button type="submit">Save Device Settings</button>
                </form>
            </div>
            
            <!-- Optimization Settings Section -->
            <div id="optimization" class="section">
                <h2>⚡ Optimization Parameters</h2>
                <p style="color: #8a9fc8; font-size: 12px; margin-bottom: 16px;">
                    Muokkaa optimointiparametreja ja tallenna. Asetukset tulevat käyttöön seuraavalla ajastetulla ajolla (klo 15:00) tai kun painat "Run Now" -nappia.
                </p>
                <form id="optimizationForm">
                    <label>Reduction Hours</label>
                    <input type="number" step="0.5" name="reduction_hours" value=")html" + String(config.reduction_hours, 1) + R"html(" required>
                    <label>Max Periods</label>
                    <input type="number" name="max_periods" value=")html" + String(config.max_periods) + R"html(" required>
                    <label>Max Period Hours (single period)</label>
                    <input type="number" step="0.5" name="max_period_hours" value=")html" + String(config.max_period_hours, 1) + R"html(" required>
                    <label>Min Gap Hours (between periods)</label>
                    <input type="number" step="0.5" name="min_gap_hours" value=")html" + String(config.min_gap_hours, 1) + R"html(" required>
                    <button type="submit">💾 Save Settings</button>
                </form>
            </div>

            <!-- LED Settings Section -->
            <div id="led" class="section">
                <h2>💡 LED Settings</h2>
                <form id="ledForm">
                    <label>Brightness (0-100)</label>
                    <input type="number" min="0" max="100" name="brightness" value=")html" + String(config.led_brightness) + R"html(" required>
                    <button type="submit">Save LED Settings</button>
                </form>
            </div>

            <!-- Cloudflare Settings Section -->
            <div id="cloudflare" class="section">
                <h2>☁️ Cloudflare Workers</h2>
                <form id="cloudflareForm">
                    <div class="toggle-row">
                        <input type="checkbox" id="cloudflare_enabled" name="cloudflare_enabled" )html" + String(config.cloudflare_enabled ? " checked" : "") + R"html(>
                        <label class="toggle-label" for="cloudflare_enabled">Enable cloud backup</label>
                    </div>
                    <label>Worker URL</label>
                    <input type="text" id="cloudflare_url" name="cloudflare_url" placeholder="https://your-worker.workers.dev" value=")html" + String(config.cloudflare_telemetry_url) + R"html(">
                    <button type="submit">Save Cloudflare Settings</button>
                </form>
                <p style="color: #7f8eac; font-size: 12px; margin-top: 12px;">Data lähetetään sekä lokaaliin tiedostoon että Cloudflare D1 -tietokantaan. Frontend voi hakea historian pilvestä.</p>
            </div>
            
            <!-- Activity Log Section -->
            <div id="log" class="section">
                <h2>📋 Activity Log</h2>
                <div class="log-container">)html" + logContent + R"html(</div>
                <button class="secondary" onclick="location.reload()">Refresh Log</button>
            </div>
            
            <!-- Run Now Section -->
            <div id="run" class="section">
                <h2>▶️ Run Optimization</h2>
                <p style="color: #b5c5e0; margin-bottom: 12px;">
                    Suorita optimointiprosessi välittömästi:
                </p>
                <ul style="color: #8a9fc8; font-size: 12px; margin-bottom: 20px; line-height: 1.6;">
                    <li>Hakee uusimmat Nordpool-hinnat (tänään, huomenna, ylihuomenna)</li>
                    <li>Laskee optimoidut ajanjaksot nykyisillä asetuksilla</li>
                    <li>Päivittää lämpöpumpun ajastukset</li>
                    <li>Lähettää datan Cloudflare D1 -tietokantaan</li>
                </ul>
                <button class="run-now" onclick="runOptimization()">🚀 Run Optimization Now</button>
            </div>
        </div>
    </div>
    
    <script>
        function showSection(sectionId, el) {
            // Hide all sections
            document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
            document.querySelectorAll('.menu-item').forEach(m => m.classList.remove('active'));
            
            // Show selected section
            document.getElementById(sectionId).classList.add('active');
            if (el && el.classList.contains('menu-item')) {
                el.classList.add('active');
            }
        }
        
        // Network form handler
        document.getElementById('networkForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const formData = new FormData(e.target);
            const data = Object.fromEntries(formData);
            
            const response = await fetch('/api/network', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            
            if (response.ok) {
                alert('Network settings saved!');
            } else {
                alert('Error saving network settings');
            }
        });
        
        // Device form handler
        document.getElementById('deviceForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const formData = new FormData(e.target);
            const data = Object.fromEntries(formData);
            
            const response = await fetch('/api/network', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            
            if (response.ok) {
                alert('Device settings saved!');
            } else {
                alert('Error saving device settings');
            }
        });
        
        // Optimization form handler
        document.getElementById('optimizationForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const formData = new FormData(e.target);
            const data = Object.fromEntries(formData);
            data.reduction_hours = parseFloat(data.reduction_hours);
            data.max_periods = parseInt(data.max_periods);
            data.max_period_hours = parseFloat(data.max_period_hours);
            data.min_gap_hours = parseFloat(data.min_gap_hours);
            
            const response = await fetch('/api/optimization', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            
            if (response.ok) {
                alert('✅ Asetukset tallennettu!\n\nUudet parametrit käytössä kun painat "Run Now" tai seuraavalla ajastetulla ajolla (klo 15:00).');
                setTimeout(() => {
                    window.location.href = '/';
                }, 1500);
            } else {
                alert('Error saving optimization settings');
            }
        });

        // LED form handler
        document.getElementById('ledForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const formData = new FormData(e.target);
            const data = Object.fromEntries(formData);
            data.brightness = parseInt(data.brightness);
            const response = await fetch('/api/led', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            if (response.ok) {
                alert('LED settings saved!');
            } else {
                alert('Error saving LED settings');
            }
        });

        // Cloudflare form handler
        document.getElementById('cloudflareForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const payload = {
                enabled: document.getElementById('cloudflare_enabled').checked,
                url: document.getElementById('cloudflare_url').value.trim()
            };
            const response = await fetch('/api/cloudflare', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (response.ok) {
                alert('Cloudflare settings saved!');
            } else {
                alert('Error saving Cloudflare settings');
            }
        });
        
        // Run optimization
        async function runOptimization() {
            if (confirm('Run optimization now?')) {
                const response = await fetch('/api/run', { method: 'POST' });
                const data = await response.json();
                alert(data.message || 'Optimization started');
                setTimeout(() => location.href = '/', 2000);
            }
        }
    </script>
</body>
</html>
)html";
    request->send(200, "text/html", html);
}

// ============================================================================
// Main Job - Fetch, Optimize, Update
// ============================================================================

void runScheduledJob() {
    Serial.println("\n╔══════════════════════════════════════════════════════════════╗");
    Serial.println("║           VILP DAEMON - SCHEDULED JOB STARTED               ║");
    Serial.println("╚══════════════════════════════════════════════════════════════╝");
    
    // Get current time
    time_t now = time(nullptr);
    
    // Safety check: valid time
    if (now < 1000000000) {
        Serial.println("❌ ABORTED: Invalid system time (NTP not synchronized)");
        Serial.println("   Job will retry at next scheduled time");
        return;
    }
    
    struct tm* timeinfo = localtime(&now);
    char timeStr[32];
    strftime(timeStr, sizeof(timeStr), "%Y-%m-%d %H:%M:%S", timeinfo);
    Serial.printf("⏰ Job started at: %s\n\n", timeStr);
    
    // Safety check: WiFi connected
    if (WiFi.status() != WL_CONNECTED) {
        Serial.println("⚠️  WARNING: WiFi not connected");
        Serial.println("   Attempting to use cached data only");
    }
    
    // Step 1: Fetch prices (with error handling)
    Serial.println("┌──────────────────────────────────────────────────────────────┐");
    Serial.println("│ STEP 1/3: FETCHING NORDPOOL ELECTRICITY PRICES              │");
    Serial.println("└──────────────────────────────────────────────────────────────┘");
    Serial.printf("[DEBUG] Free heap before fetch: %d KB\n", ESP.getFreeHeap() / 1024);
    
    bool fetchSuccess = false;
    for (int attempt = 1; attempt <= 2; attempt++) {
        if (attempt > 1) {
            Serial.printf("   └─ Retry attempt %d/2...\n", attempt);
            delay(5000);  // Wait 5s before retry
        }
        
        Serial.printf("[DEBUG] Starting fetchPrices() - attempt %d\n", attempt);
        fetchPrices();
        Serial.printf("[DEBUG] fetchPrices() completed - attempt %d\n", attempt);
        
        // Check if we got enough data
        char today[11];
        strftime(today, sizeof(today), "%Y-%m-%d", timeinfo);
        auto todayPrices = priceAPI.getPricesForDay(today);
        
        if (!todayPrices.empty()) {
            fetchSuccess = true;
            break;
        }
    }
    
    if (!fetchSuccess) {
        Serial.println("❌ ABORTED: No price data available after retries");
        Serial.println("   Cannot optimize without price information");
        Serial.println("   Job will retry at next scheduled time");
        return;
    }
    
    // Step 2: Optimize
    Serial.println("\n┌──────────────────────────────────────────────────────────────┐");
    Serial.println("│ STEP 2/3: OPTIMIZING HEATING PERIODS                        │");
    Serial.println("└──────────────────────────────────────────────────────────────┘");
    Serial.printf("[DEBUG] Free heap before optimize: %d KB\n", ESP.getFreeHeap() / 1024);
    esp_task_wdt_reset();  // Reset watchdog before optimization
    Serial.printf("[DEBUG] Starting optimizePeriods()...\n");
    optimizePeriods();
    Serial.printf("[DEBUG] optimizePeriods() completed\n");
    
    // Step 3: Update device
    Serial.println("\n┌──────────────────────────────────────────────────────────────┐");
    Serial.println("│ STEP 3/3: UPDATING HEAT PUMP TIMER                          │");
    Serial.println("└──────────────────────────────────────────────────────────────┘");
    Serial.printf("[DEBUG] Free heap before device update: %d KB\n", ESP.getFreeHeap() / 1024);
    esp_task_wdt_reset();  // Reset watchdog before device update
    Serial.printf("[DEBUG] Starting updateDeviceTimer()...\n");
    updateDeviceTimer();
    Serial.printf("[DEBUG] updateDeviceTimer() completed\n");
    
    Serial.println("\n╔══════════════════════════════════════════════════════════════╗");
    Serial.println("║              JOB COMPLETED SUCCESSFULLY                      ║");
    Serial.println("╚══════════════════════════════════════════════════════════════╝\n");
}

void fetchPrices() {
    Serial.println("📊 PriceAPI Module:");
    Serial.println("   └─ Preparing to fetch prices from Nordpool API...");
    
    // Fetch fresh data from API always
    Serial.println("   └─ Fetching all available prices from API...");
    
    // Get current time from device
    time_t now = time(nullptr);
    struct tm* timeinfo = localtime(&now);
    
    // Format timezone from localtime (EET = +02:00, EEST = +03:00)
    // NOTE: ESP32 strftime(%z) may not work correctly, so we calculate manually
    // Winter (EET) = UTC+2, Summer (EEST) = UTC+3
    int offset_hours = 2;  // EET = UTC+2 (adjust to 3 for EEST in summer)
    int offset_minutes = 0;
    
    Serial.printf("[DEBUG] Current device time: %02d.%02d.%04d %02d:%02d:%02d\n",
                  timeinfo->tm_mday, timeinfo->tm_mon + 1, timeinfo->tm_year + 1900,
                  timeinfo->tm_hour, timeinfo->tm_min, timeinfo->tm_sec);
    Serial.printf("[DEBUG] Using timezone: +%02d:%02d (EET)\n", offset_hours, offset_minutes);
    
    // Build Elering-compatible timezone string: +02:00 URL-encoded as %2B02:00
    char tzFormatted[10];
    snprintf(tzFormatted, sizeof(tzFormatted), "%%2B%02d:%02d", 
             offset_hours, offset_minutes);
    
    // Fetch TODAY (00:00 - 23:59) and TOMORROW (00:00 - 23:59)
    // This matches shelly-porssisahko-en behavior
    
    // TODAY: Start = 00:00:00, End = 23:59:59
    struct tm today = *timeinfo;
    today.tm_hour = 0;
    today.tm_min = 0;
    today.tm_sec = 0;
    
    char todayStart[50], todayEnd[50];
    strftime(todayStart, sizeof(todayStart), "%Y-%m-%dT00:00:00", &today);
    strftime(todayEnd, sizeof(todayEnd), "%Y-%m-%dT23:59:59", &today);
    strcat(todayStart, tzFormatted);
    strcat(todayEnd, tzFormatted);
    
    // TOMORROW: Start = 00:00:00, End = 23:59:59
    time_t tomorrow_t = mktime(&today) + 86400;  // +1 day
    struct tm* tomorrow = localtime(&tomorrow_t);
    
    char tomorrowStart[50], tomorrowEnd[50];
    strftime(tomorrowStart, sizeof(tomorrowStart), "%Y-%m-%dT00:00:00", tomorrow);
    strftime(tomorrowEnd, sizeof(tomorrowEnd), "%Y-%m-%dT23:59:59", tomorrow);
    strcat(tomorrowStart, tzFormatted);
    strcat(tomorrowEnd, tzFormatted);
    
    // DAY AFTER TOMORROW: Start = 00:00:00, End = 23:59:59
    time_t dayAfterTomorrow_t = mktime(&today) + (2 * 86400);  // +2 days
    struct tm* dayAfterTomorrow = localtime(&dayAfterTomorrow_t);
    
    char dayAfterStart[50], dayAfterEnd[50];
    strftime(dayAfterStart, sizeof(dayAfterStart), "%Y-%m-%dT00:00:00", dayAfterTomorrow);
    strftime(dayAfterEnd, sizeof(dayAfterEnd), "%Y-%m-%dT23:59:59", dayAfterTomorrow);
    strcat(dayAfterStart, tzFormatted);
    strcat(dayAfterEnd, tzFormatted);
    
    Serial.printf("   └─ Fetching TODAY: %s to %s\n", todayStart, todayEnd);
    Serial.printf("[DEBUG] About to call priceAPI.fetchPrices for TODAY\n");
    
    esp_task_wdt_reset();  // Reset watchdog before HTTP request
    bool successToday = priceAPI.fetchPrices(todayStart, todayEnd);
    Serial.printf("[DEBUG] priceAPI.fetchPrices for TODAY returned: %s\n", successToday ? "true" : "false");
    
    if (successToday) {
        Serial.println("   ✅ Today's prices fetched successfully!");
    } else {
        Serial.println("   ❌ Failed to fetch today's prices");
    }
    
    // Fetch TOMORROW prices (only after 15:00 when they're available)
    Serial.printf("   └─ Fetching TOMORROW: %s to %s\n", tomorrowStart, tomorrowEnd);
    Serial.printf("[DEBUG] About to call priceAPI.fetchPrices for TOMORROW\n");
    
    esp_task_wdt_reset();  // Reset watchdog before next HTTP request
    
    bool successTomorrow = priceAPI.fetchPrices(tomorrowStart, tomorrowEnd);
    Serial.printf("[DEBUG] priceAPI.fetchPrices for TOMORROW returned: %s\n", successTomorrow ? "true" : "false");
    
    if (successTomorrow) {
        Serial.println("   ✅ Tomorrow's prices fetched successfully!");
    } else {
        Serial.println("   ⚠️ Tomorrow's prices not yet available (published after 15:00)");
    }
    
    // Fetch DAY AFTER TOMORROW prices
    Serial.printf("   └─ Fetching DAY AFTER TOMORROW: %s to %s\n", dayAfterStart, dayAfterEnd);
    Serial.printf("[DEBUG] About to call priceAPI.fetchPrices for DAY AFTER\n");
    
    bool successDayAfter = priceAPI.fetchPrices(dayAfterStart, dayAfterEnd);
    Serial.printf("[DEBUG] priceAPI.fetchPrices for DAY AFTER returned: %s\n", successDayAfter ? "true" : "false");
    
    if (successDayAfter) {
        Serial.println("   ✅ Day after tomorrow's prices fetched successfully!");
    } else {
        Serial.println("   ⚠️ Day after tomorrow's prices not yet available");
    }
    
    // Show summary
    if (successToday || successTomorrow || successDayAfter) {
        Serial.printf("[DEBUG] At least one fetch succeeded, getting cached prices...\n");
        auto devicePrices = priceAPI.getAllPrices();      // 30min for device
        auto rawPrices = priceAPI.getAllRawPrices();      // 15min for cloud
        Serial.printf("   ✅ SUCCESS! Downloaded prices for %d day(s)\n", devicePrices.size());
        Serial.printf("[DEBUG] Raw prices cache has %d day(s)\n", rawPrices.size());
        
        // Push raw 15min data to Cloudflare immediately after fetch
        Serial.printf("[DEBUG] About to push prices to Cloudflare...\n");
        pushPricesToCloudflare(rawPrices);
        Serial.printf("[DEBUG] Push to Cloudflare completed\n");
        
        // Show summary for each day (device view)
        for (const auto& dayEntry : devicePrices) {
            const auto& prices = dayEntry.second;
            if (!prices.empty()) {
                float minPrice = prices[0].price;
                float maxPrice = prices[0].price;
                float totalPrice = 0;
                
                for (const auto& hp : prices) {
                    if (hp.price < minPrice) minPrice = hp.price;
                    if (hp.price > maxPrice) maxPrice = hp.price;
                    totalPrice += hp.price;
                }
                float avgPrice = totalPrice / prices.size();
                
                Serial.printf("   └─ %s:\n", dayEntry.first.c_str());
                Serial.printf("      • Hours available: %d\n", prices.size());
                Serial.printf("      • Min price: %.2f c/kWh\n", minPrice);
                Serial.printf("      • Max price: %.2f c/kWh\n", maxPrice);
                Serial.printf("      • Average: %.2f c/kWh\n", avgPrice);
            }
        }
        
        int totalIntervals = 0;
        for (const auto& dayEntry : devicePrices) {
            totalIntervals += dayEntry.second.size();
        }
        Serial.printf("   └─ Total 30min intervals in cache: %d\n", totalIntervals);
        
    } else {
        Serial.println("   ❌ FAILED to fetch prices!");
        Serial.println("   └─ Possible causes:");
        Serial.println("      • No WiFi connection");
        Serial.println("      • Nordpool API unavailable");
        Serial.println("      • Invalid date range");
        Serial.println("      • HTTP request timeout");
        
        // Check if we have any cached prices (from previous runs)
        auto cachedPrices = priceAPI.getAllPrices();
        if (!cachedPrices.empty()) {
            Serial.printf("   ℹ️  INFO: Using %d day(s) of cached prices from previous fetch\\n", cachedPrices.size());
            logActivity("WARNING: Using cached prices (fetch failed)");
        } else {
            Serial.println("   ❌ No cached prices available - optimization will fail");
            logActivity("ERROR: No prices available (fetch failed, no cache)");
        }
    }
}

void pushPricesToCloudflare(const std::map<String, std::vector<PriceEntry>>& allPrices) {
    Serial.printf("[DEBUG] pushPricesToCloudflare() called with %d day(s)\n", allPrices.size());
    
    if (!config.cloudflare_enabled) {
        Serial.println("[DEBUG] Cloudflare disabled in config, skipping push");
        return;
    }
    if (strlen(config.cloudflare_telemetry_url) == 0) {
        Serial.println("[DEBUG] No Cloudflare URL configured, skipping push");
        return;
    }
    if (allPrices.empty()) {
        Serial.println("[DEBUG] No prices to push, skipping");
        return;
    }

    Serial.printf("[DEBUG] Cloudflare enabled, URL: %s\n", config.cloudflare_telemetry_url);
    
    HTTPClient http;
    WiFiClientSecure client;
    client.setInsecure();  // skip CA validation; Cloudflare requires HTTPS

    String url = String(config.cloudflare_telemetry_url);
    // Replace /write or /api with /prices
    if (url.indexOf("/write") >= 0) {
        url.replace("/write", "/prices");
    } else if (url.endsWith("/api")) {
        url += "/prices";
    }
    Serial.printf("[DEBUG] Target URL: %s\n", url.c_str());

    // Send prices day by day to avoid timeouts with large payloads
    int totalSent = 0;
    int successfulDays = 0;
    
    for (const auto& dayEntry : allPrices) {
        const String& day = dayEntry.first;
        const auto& prices = dayEntry.second;
        
        if (prices.empty()) continue;
        
        // Scope each day's transmission
        {
            JsonDocument doc;
            JsonArray pricesArray = doc["prices"].to<JsonArray>();
            
            for (const auto& entry : prices) {
                struct tm timeBuf;
                localtime_r(&entry.timestamp, &timeBuf);
                char isoTimestamp[30];
                strftime(isoTimestamp, sizeof(isoTimestamp), "%Y-%m-%dT%H:%M:%S+02:00", &timeBuf);

                JsonObject priceObj = pricesArray.add<JsonObject>();
                priceObj["timestamp"] = isoTimestamp;
                priceObj["price"] = entry.price;
                priceObj["area"] = "FI";
            }
            
            String payload;
            payload.reserve(2048);
            serializeJson(doc, payload);

            WiFiClientSecure *client = new WiFiClientSecure();
            if (!client) continue;
            client->setInsecure();

            HTTPClient http;
            http.begin(*client, url);
            http.addHeader("Content-Type", "application/json");
            http.setTimeout(15000);

            int httpCode = http.POST(payload);
            
            if (httpCode == 200) {
                totalSent += prices.size();
                successfulDays++;
            }
            
            http.end();
            delete client;
        }
        
        delay(100);
    }
}

void pushSchedulesToCloudflare(const std::vector<Period>& periods) {
    if (!config.cloudflare_enabled) return;
    if (strlen(config.cloudflare_telemetry_url) == 0) return;
    if (periods.empty()) return;

    // Scope-based allocation
    {
        WiFiClientSecure *client = new WiFiClientSecure();
        if (!client) return;
        client->setInsecure();

        String url = String(config.cloudflare_telemetry_url);
        if (url.indexOf("/write") >= 0) {
            url.replace("/write", "/schedules");
        } else if (url.endsWith("/api")) {
            url += "/schedules";
        }

        JsonDocument doc;
        JsonArray schedulesArray = doc["schedules"].to<JsonArray>();

    for (const auto& period : periods) {
        struct tm startTimeBuf, endTimeBuf;
        localtime_r(&period.start, &startTimeBuf);
        localtime_r(&period.end, &endTimeBuf);
        
        char startISO[30], endISO[30];
        strftime(startISO, sizeof(startISO), "%Y-%m-%dT%H:%M:%S+02:00", &startTimeBuf);
        strftime(endISO, sizeof(endISO), "%Y-%m-%dT%H:%M:%S+02:00", &endTimeBuf);

        JsonObject scheduleObj = schedulesArray.add<JsonObject>();
        scheduleObj["start"] = startISO;
        scheduleObj["end"] = endISO;
        scheduleObj["date"] = period.day;
        scheduleObj["duration_hours"] = period.duration_hours;
        scheduleObj["avg_price"] = period.avg_price;
    }

        String payload;
        payload.reserve(1024);
        serializeJson(doc, payload);

        HTTPClient http;
        http.begin(*client, url);
        http.addHeader("Content-Type", "application/json");
        http.setTimeout(10000);

        int httpCode = http.POST(payload);
        if (httpCode > 0) {
            Serial.printf("[CF/schedules] %d\n", httpCode);
        }
        
        http.end();
        delete client;
    }
}

void optimizePeriods() {
    Serial.println("🔧 Optimizer Module:");
    
    if (!optimizer) {
        Serial.println("   ❌ CRITICAL ERROR: Optimizer not initialized!");
        Serial.println("   └─ This should never happen. Check setup() function.");
        logActivity("ERROR: Optimizer not initialized");
        return;
    }
    
    Serial.printf("   └─ Optimizer configured:\n");
    Serial.printf("      • Target reduction: %.1f hours/day\n", config.reduction_hours);
    Serial.printf("      • Max periods per day: %d\n", config.max_periods);
    Serial.printf("      • Slot duration: 30 minutes\n");
    
    // Get all cached prices from PriceAPI
    auto allPrices = priceAPI.getAllPrices();
    
    if (allPrices.empty()) {
        Serial.println("   ❌ No price data available in cache!");
        Serial.println("   └─ Price fetching must have failed. Cannot optimize.");
        logActivity("ERROR: No price data for optimization");
        return;
    }
    
    // Validate we have meaningful data
    int totalPrices = 0;
    for (const auto& dayPrices : allPrices) {
        totalPrices += dayPrices.second.size();
    }
    
    if (totalPrices < 10) {
        Serial.printf("   ❌ Insufficient price data: only %d prices total\n", totalPrices);
        Serial.println("   └─ Need at least 10 price points to optimize");
        logActivity("ERROR: Insufficient price data");
        return;
    }
    
    Serial.printf("   └─ Input data: %d day(s), %d total prices\n", allPrices.size(), totalPrices);
    Serial.println("   └─ Running optimization algorithm...");
    
    // Optimize
    auto periods = optimizer->optimizeMultipleDays(allPrices);
    
    if (periods.empty()) {
        Serial.println("   ❌ Optimization produced no periods!");
        Serial.println("   └─ Possible causes:");
        Serial.println("      • Reduction hours set to 0");
        Serial.println("      • Price data incomplete");
        Serial.println("      • Algorithm error");
        logActivity("ERROR: Optimization produced no periods");
        return;
    }
    
    Serial.printf("   ✅ SUCCESS! Generated %d reduction period(s)\n\n", periods.size());
    logActivity(String("Optimization successful: " + String(periods.size()) + " periods").c_str());
    
    // Store periods globally
    optimizedPeriods = periods;
    
    // Push schedules to Cloudflare immediately after optimization
    pushSchedulesToCloudflare(periods);
    
    // Show detailed results
    Serial.println("   📋 Optimized Schedule:");
    Serial.println("   ┌──────────┬─────────────┬──────────┬──────────────┐");
    Serial.println("   │   Date   │    Time     │ Duration │  Avg Price   │");
    Serial.println("   ├──────────┼─────────────┼──────────┼──────────────┤");
    
    float totalHours = 0;
    float totalSavings = 0;
    
    for (const auto& period : periods) {
        struct tm startTime, endTime;
        localtime_r(&period.start, &startTime);
        localtime_r(&period.end, &endTime);
        
        Serial.printf("   │ %s │ %02d:%02d-%02d:%02d │  %.1fh    │  %.2f c/kWh │\n",
            period.day.c_str(),
            startTime.tm_hour, startTime.tm_min,
            endTime.tm_hour, endTime.tm_min,
            period.duration_hours,
            period.avg_price);
        
        totalHours += period.duration_hours;
        totalSavings += period.avg_price * period.duration_hours;
    }
    
    Serial.println("   └──────────┴─────────────┴──────────┴──────────────┘");
    Serial.printf("   └─ Total reduction time: %.1f hours\n", totalHours);
    Serial.printf("   └─ Estimated cost: %.2f c (during low-price periods)\n", totalSavings);
    Serial.println("   └─ Periods ready for device upload");
}

void updateDeviceTimer() {
    Serial.println("🌡️  DeviceAPI Module:");
    
    if (!deviceAPI) {
        Serial.println("   ⚠️  DeviceAPI not configured");
        Serial.println("   └─ Device IP not set in configuration");
        Serial.println("   └─ Skipping device update (optimization data saved)");
        logActivity("WARNING: DeviceAPI not configured, skipping update");
        return;
    }
    
    Serial.printf("   └─ Target device: %s\n", config.device_ip);
    Serial.println("   └─ Connecting to heat pump...");
    
    // Check device status first
    DeviceStatus status;
    if (!deviceAPI->getStatus(status)) {
        Serial.println("   ❌ FAILED to connect to device!");
        Serial.println("   └─ Possible causes:");
        Serial.println("      • Device offline or unreachable");
        Serial.printf("      • Wrong IP address (%s)\n", config.device_ip);
        Serial.println("      • Network connectivity issues");
        Serial.println("      • Authentication failed");
        logActivity("ERROR: Failed to connect to heat pump");
        return;
    }
    
    Serial.println("   ✅ Device connection successful!");
    Serial.println("   └─ Current device status:");
    Serial.printf("      • Power level: %s\n", status.pwr.c_str());
    Serial.printf("      • Water outlet: %s\n", status.tep2.c_str());
    Serial.printf("      • Outdoor temp: %s\n", status.tep8.c_str());
    Serial.printf("      • Indoor temp: %s\n", status.tep4.c_str());
    
    // Check if we have optimized periods
    if (optimizedPeriods.empty()) {
        Serial.println("   ⚠️  No optimized periods available");
        Serial.println("   └─ Optimization step must have failed");
        Serial.println("   └─ Cannot update device timer without data");
        logActivity("WARNING: No optimized periods to upload");
        return;
    }
    
    Serial.printf("   └─ Preparing to upload %d period(s) to device...\n", optimizedPeriods.size());
    
    // Convert Period to OptimizedPeriod format (DeviceAPI expects)
    std::vector<OptimizedPeriod> devicePeriods;
    for (const auto& p : optimizedPeriods) {
        OptimizedPeriod dp;
        dp.day = p.day;
        dp.start = p.start;
        dp.end = p.end;
        dp.duration_hours = p.duration_hours;
        dp.avg_price = p.avg_price;
        devicePeriods.push_back(dp);
    }
    
    Serial.println("   └─ Sending timer configuration via HTTP...");
    
    // Update device timer
    if (deviceAPI->setTimerFromPeriods(devicePeriods)) {
        Serial.println("   ✅ DEVICE TIMER UPDATED SUCCESSFULLY!");
        Serial.println("   └─ Heat pump will now operate during optimized periods:");
        
        for (size_t i = 0; i < optimizedPeriods.size() && i < 5; i++) {
            struct tm startTime, endTime;
            localtime_r(&optimizedPeriods[i].start, &startTime);
            localtime_r(&optimizedPeriods[i].end, &endTime);
            
            Serial.printf("      • %s: %02d:%02d-%02d:%02d (%.2f c/kWh)\n",
                optimizedPeriods[i].day.c_str(),
                startTime.tm_hour, startTime.tm_min,
                endTime.tm_hour, endTime.tm_min,
                optimizedPeriods[i].avg_price);
        }
        
        if (optimizedPeriods.size() > 5) {
            Serial.printf("      ... and %d more period(s)\n", optimizedPeriods.size() - 5);
        }
        
        Serial.println("   └─ Device is now synchronized with optimization");
        logActivity(String("SUCCESS: Device timer updated with " + String(optimizedPeriods.size()) + " periods").c_str());
        
    } else {
        Serial.println("   ❌ FAILED to update device timer!");
        Serial.println("   └─ Possible causes:");
        Serial.println("      • HTTP POST request failed");
        Serial.println("      • Device rejected timer configuration");
        Serial.println("      • Network timeout during upload");
        Serial.println("      • Device firmware incompatibility");
        Serial.println("   └─ Optimization data is saved, will retry next cycle");
        logActivity("ERROR: Failed to update device timer");
    }
}
