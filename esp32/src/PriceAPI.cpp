/*
 * PriceAPI.cpp - Nordpool spot price fetching implementation
 */

#include "PriceAPI.h"
#include <time.h>
#include <set>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <WiFiClientSecure.h>
#include "esp_task_wdt.h"

// Conversion factor: EUR/MWh to c/kWh
// 1 EUR/MWh = 0.1 c/kWh
#define EUR_MWH_TO_CENT_KWH 0.1

// Elering JSON API - returns UTC timestamps directly
#define ELERING_API_URL "https://dashboard.elering.ee/api/nps/price"

PriceAPI::PriceAPI(const char* country) {
    _country = String(country);
}

bool PriceAPI::fetchPrices(const char* startDateTime, const char* endDateTime) {
    WiFiClientSecure client;
    client.setInsecure();  // Skip SSL certificate validation for HTTPS
    
    HTTPClient http;

    // Build day-specific query so we always receive the full 24h window
    String area = _country;
    area.toUpperCase();
    String url = String(ELERING_API_URL) + "?start=" + startDateTime + "&end=" + endDateTime + "&pricearea=" + area;
    Serial.printf("[PriceAPI] Fetching from JSON API (UTC timestamps)\n");
    Serial.printf("[PriceAPI] URL: %s\n", url.c_str());
    http.begin(client, url.c_str());
    http.setTimeout(30000);  // 30 seconds timeout
    int httpCode = http.GET();
    if (httpCode != 200) {
        Serial.printf("[PriceAPI] ❌ HTTP error: %d\n", httpCode);
        if (httpCode > 0) {
            Serial.printf("[PriceAPI]    Server returned error code %d\n", httpCode);
        } else {
            Serial.printf("[PriceAPI]    Connection failed (timeout/network error)\n");
        }
        http.end();
        return false;
    }
    String response = http.getString();
    http.end();
    Serial.printf("[PriceAPI] Response size: %d bytes\n", response.length());
    
    // Validate response size
    if (response.length() < 50) {
        Serial.printf("[PriceAPI] ❌ Response too short (%d bytes), likely invalid\n", response.length());
        return false;
    }
    if (response.length() > 500000) {
        Serial.printf("[PriceAPI] ⚠️  Response very large (%d bytes), truncating\n", response.length());
        response = response.substring(0, 500000);
    }
    
    // Parse JSON
    return parseEleringJSON(response);
}

bool PriceAPI::parseEleringJSON(const String& json) {
    // JSON format: {"success":true,"data":{"fi":[{"timestamp":1769644800,"price":105.80}, ...]}}
    // Timestamps are UTC, prices in EUR/MWh
    
    Serial.println("[PriceAPI] ┌─ JSON Parsing Started");
    Serial.printf("[PriceAPI] │  JSON size: %d bytes\n", json.length());
    unsigned long parseStart = millis();
    
    JsonDocument doc;
    DeserializationError error = deserializeJson(doc, json);
    
    if (error) {
        Serial.printf("[PriceAPI] ❌ JSON parse error: %s\n", error.c_str());
        return false;
    }
    
    if (!doc["success"].as<bool>()) {
        Serial.println("[PriceAPI] ❌ API returned success=false");
        return false;
    }
    
    JsonArray prices = doc["data"][_country].as<JsonArray>();
    if (prices.isNull()) {
        Serial.printf("[PriceAPI] ❌ No data for country: %s\n", _country.c_str());
        return false;
    }
    
    int priceCount = 0;
    bool hasPendingPrice = false;
    float pendingPrice = 0;
    time_t pendingTimestamp = 0;
    char pendingDateKey[11] = {0};

    std::set<String> touchedDates;
    
    for (JsonObject item : prices) {
        time_t timestamp = item["timestamp"].as<long>();  // UTC timestamp
        float eurMwh = item["price"].as<float>();
        float price = convertPrice(eurMwh);
        
        // Create date key using localtime so day boundaries follow configured TZ
        struct tm timeinfo;
        localtime_r(&timestamp, &timeinfo);
        char dateKey[11];
        strftime(dateKey, sizeof(dateKey), "%Y-%m-%d", &timeinfo);
        String dateKeyStr(dateKey);
        
        // Clear previous cache entries the first time we encounter this date during this fetch
        if (touchedDates.find(dateKeyStr) == touchedDates.end()) {
            _raw15Cache[dateKeyStr].clear();
            _priceCache[dateKeyStr].clear();
            touchedDates.insert(dateKeyStr);
        }

        // Store raw 15min entry
        PriceEntry rawEntry;
        rawEntry.timestamp = timestamp;
        rawEntry.price = price;
        _raw15Cache[dateKeyStr].push_back(rawEntry);
        
        // Aggregate 2x15min -> 30min for device
        if (!hasPendingPrice) {
            pendingPrice = price;
            pendingTimestamp = timestamp;
            strncpy(pendingDateKey, dateKey, sizeof(pendingDateKey) - 1);
            hasPendingPrice = true;
        } else {
            float avgPrice = (pendingPrice + price) / 2.0;
            PriceEntry entry;
            entry.timestamp = pendingTimestamp;
            entry.price = avgPrice;
            _priceCache[String(pendingDateKey)].push_back(entry);
            priceCount++;
            hasPendingPrice = false;
        }
        
        if (priceCount % 10 == 0) {
            esp_task_wdt_reset();
        }
    }
    
    // Handle odd number of prices
    if (hasPendingPrice) {
        PriceEntry entry;
        entry.timestamp = pendingTimestamp;
        entry.price = pendingPrice;
        _priceCache[String(pendingDateKey)].push_back(entry);
        priceCount++;
    }
    
    unsigned long parseTime = millis() - parseStart;
    Serial.printf("[PriceAPI] │  Parsed in %lu ms\n", parseTime);
    Serial.printf("[PriceAPI] └─ Aggregated %d 30min prices from %d 15min prices (UTC)\n", priceCount, prices.size());
    
    if (priceCount == 0) {
        Serial.println("[PriceAPI] ❌ ERROR: No prices parsed from JSON!");
        return false;
    }
    
    return true;
}

float PriceAPI::convertPrice(float eurMwh) {
    return eurMwh * EUR_MWH_TO_CENT_KWH;
}

std::vector<PriceEntry> PriceAPI::getPricesForDay(const char* date) {
    String dateKey(date);
    
    if (_priceCache.find(dateKey) != _priceCache.end()) {
        return _priceCache[dateKey];
    }
    
    return std::vector<PriceEntry>();
}

float PriceAPI::getPriceAt(time_t timestamp) {
    // Find the price entry that matches this timestamp (hour)
    struct tm* timeinfo = localtime(&timestamp);
    char dateKey[11];
    strftime(dateKey, sizeof(dateKey), "%Y-%m-%d", timeinfo);
    
    auto dayPrices = getPricesForDay(dateKey);
    
    if (dayPrices.empty()) {
        Serial.printf("[PriceAPI] ⚠️  No prices for date %s\n", dateKey);
        return -1.0;  // Not found
    }
    
    // Try exact match first
    for (const auto& entry : dayPrices) {
        if (entry.timestamp == timestamp) {
            return entry.price;
        }
    }
    
    // Fallback: find closest timestamp (within 30 min)
    time_t closestDiff = 9999999;
    float closestPrice = -1.0;
    for (const auto& entry : dayPrices) {
        time_t diff = abs(entry.timestamp - timestamp);
        if (diff < closestDiff && diff < 1800) {  // Within 30 minutes
            closestDiff = diff;
            closestPrice = entry.price;
        }
    }
    
    if (closestPrice > 0) {
        Serial.printf("[PriceAPI] Using closest price (diff: %ld sec)\n", closestDiff);
        return closestPrice;
    }
    
    return -1.0;  // Not found
}

std::map<String, std::vector<PriceEntry>> PriceAPI::getAllPrices() {
    return _priceCache;
}

std::map<String, std::vector<PriceEntry>> PriceAPI::getAllRawPrices() {
    return _raw15Cache;
}

void PriceAPI::clearCache() {
    _priceCache.clear();
    _raw15Cache.clear();
}

void PriceAPI::cleanOldPrices(int keepDays) {
    time_t now = time(nullptr);
    time_t cutoffTime = now - (keepDays * 86400);  // keepDays days ago
    
    // Remove dates older than cutoff
    for (auto it = _priceCache.begin(); it != _priceCache.end(); ) {
        if (!it->second.empty()) {
            // Check if all prices in this day are old
            time_t latestInDay = it->second.back().timestamp;
            if (latestInDay < cutoffTime) {
                Serial.printf("[PriceAPI] Removing old date from cache: %s\n", it->first.c_str());
                it = _priceCache.erase(it);
                continue;
            }
        }
        ++it;
    }
    
    // Same for raw cache
    for (auto it = _raw15Cache.begin(); it != _raw15Cache.end(); ) {
        if (!it->second.empty()) {
            time_t latestInDay = it->second.back().timestamp;
            if (latestInDay < cutoffTime) {
                it = _raw15Cache.erase(it);
                continue;
            }
        }
        ++it;
    }
}

// ============================================================================
// HISTORY MANAGEMENT (JSONL FORMAT)
// ============================================================================

#define HISTORY_FILE "/history.jsonl"
#define MAX_HISTORY_SIZE (2 * 1024 * 1024)  // 2MB max file size

bool PriceAPI::loadPricesFromHistory(const char* date) {
    if (!LittleFS.exists(HISTORY_FILE)) {
        Serial.println("[PriceAPI] No history file exists yet");
        return false;
    }
    
    File file = LittleFS.open(HISTORY_FILE, "r");
    if (!file) {
        Serial.println("[PriceAPI] Failed to open history file");
        return false;
    }
    
    Serial.printf("[PriceAPI] Loading prices for %s from history...\n", date);
    
    std::vector<PriceEntry> dayPrices;
    String targetDate = String(date);
    int linesRead = 0;
    int pricesFound = 0;
    
    while (file.available()) {
        String line = file.readStringUntil('\n');
        line.trim();
        linesRead++;
        
        if (line.length() == 0) continue;
        
        // Parse JSON line
        JsonDocument doc;
        DeserializationError error = deserializeJson(doc, line);
        
        if (error) {
            Serial.printf("[PriceAPI] JSON parse error on line %d: %s\n", linesRead, error.c_str());
            continue;
        }
        
        // Check if this line is for our target date
        String lineDate = doc["date"].as<String>();
        if (lineDate != targetDate) continue;
        
        // Extract price entry
        PriceEntry entry;
        entry.timestamp = doc["ts"].as<time_t>();
        entry.price = doc["price"].as<float>();
        
        dayPrices.push_back(entry);
        pricesFound++;
    }
    
    file.close();
    
    if (pricesFound > 0) {
        _priceCache[targetDate] = dayPrices;
        Serial.printf("[PriceAPI] ✓ Loaded %d prices for %s from history\n", pricesFound, date);
        return true;
    }
    
    Serial.printf("[PriceAPI] No prices found for %s in history\n", date);
    return false;
}

void PriceAPI::appendPriceToHistory(const PriceEntry& entry, const char* date) {
    File file = LittleFS.open(HISTORY_FILE, "a");
    if (!file) {
        Serial.println("[PriceAPI] Failed to open history for writing");
        return;
    }
    
    // Build JSON line
    JsonDocument doc;
    doc["date"] = date;
    doc["ts"] = entry.timestamp;
    doc["price"] = entry.price;
    
    String line;
    serializeJson(doc, line);
    file.println(line);
    file.flush();  // Ensure data is written to disk
    file.close();
}

void PriceAPI::trimHistory(int keepNewestDays) {
    if (!LittleFS.exists(HISTORY_FILE)) return;
    
    size_t fileSize = LittleFS.open(HISTORY_FILE, "r").size();
    
    if (fileSize < MAX_HISTORY_SIZE) {
        Serial.printf("[PriceAPI] History size OK: %d KB\n", fileSize / 1024);
        return;  // File size is acceptable
    }
    
    Serial.printf("[PriceAPI] History too large (%d KB), trimming...\n", fileSize / 1024);
    
    // Calculate cutoff timestamp
    time_t cutoff = time(nullptr) - (keepNewestDays * 86400);
    
    // Read all lines and keep only recent ones
    File oldFile = LittleFS.open(HISTORY_FILE, "r");
    File newFile = LittleFS.open("/history_new.jsonl", "w");
    
    if (!oldFile || !newFile) {
        Serial.println("[PriceAPI] Failed to open files for trimming");
        return;
    }
    
    int kept = 0, removed = 0;
    
    while (oldFile.available()) {
        String line = oldFile.readStringUntil('\n');
        line.trim();
        
        if (line.length() == 0) continue;
        
        JsonDocument doc;
        if (deserializeJson(doc, line) == DeserializationError::Ok) {
            time_t ts = doc["ts"].as<time_t>();
            
            if (ts >= cutoff) {
                newFile.println(line);
                kept++;
            } else {
                removed++;
            }
        }
    }
    
    oldFile.close();
    newFile.close();
    
    // Replace old file with new
    LittleFS.remove(HISTORY_FILE);
    LittleFS.rename("/history_new.jsonl", HISTORY_FILE);
    
    Serial.printf("[PriceAPI] ✓ Trimmed history: kept %d, removed %d lines\n", kept, removed);
}
