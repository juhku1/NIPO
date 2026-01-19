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

// Elering API URL template with start and end parameters
#define ELERING_API_URL "https://dashboard.elering.ee/api/nps/price/csv?fields=%s&start=%s&end=%s"

PriceAPI::PriceAPI(const char* country) {
    _country = String(country);
}

bool PriceAPI::fetchPrices(const char* startDateTime, const char* endDateTime) {
    WiFiClientSecure client;
    client.setInsecure();  // Skip SSL certificate validation for HTTPS
    
    HTTPClient http;
    // Build URL with start and end date parameters
    char url[512];
    snprintf(url, sizeof(url), ELERING_API_URL, _country.c_str(), startDateTime, endDateTime);
    Serial.printf("[PriceAPI] Fetching: %s\n", url);
    http.begin(client, url);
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
    
    // Parse CSV
    return parseEleringCSV(response);
}

bool PriceAPI::parseEleringCSV(const String& csv) {
    // CSV format from Elering (15min intervals):
    // Päivä;Tund;"fi"
    // 09.01.2026;00:00;14.52
    // 09.01.2026;00:15;15.20
    // ...
    // Strategy: Collect exact timestamps from CSV, remove only those, then parse and add
    
    Serial.println("[PriceAPI] ┌─ CSV Parsing Started");
    Serial.printf("[PriceAPI] │  CSV size: %d bytes\n", csv.length());
    unsigned long parseStart = millis();
    
    // FIRST PASS: Collect all timestamps that will be in this CSV
    std::set<time_t> timestampsToReplace;
    const char* ptr = csv.c_str();
    int previewLines = 0;
    
    while (*ptr && previewLines < 500) {  // Scan more lines to get all timestamps
        // Find timestamp field (first field after header)
        if (*ptr == '"' && *(ptr+1) >= '0' && *(ptr+1) <= '9') {
            char timestampStr[20] = {0};
            ptr++; // Skip opening quote
            int i = 0;
            while (*ptr && *ptr != '"' && i < 19) {
                timestampStr[i++] = *ptr++;
            }
            
            time_t timestamp = atol(timestampStr);
            if (timestamp > 1000000000) {  // Valid Unix timestamp
                timestampsToReplace.insert(timestamp);
            }
        }
        
        // Skip to next line
        while (*ptr && *ptr != '\n') ptr++;
        if (*ptr == '\n') ptr++;
        previewLines++;
    }
    
    Serial.printf("[PriceAPI] │  Found %d unique timestamps to update\n", timestampsToReplace.size());
    
    // Remove only those specific timestamps from cache
    std::map<String, std::vector<PriceEntry>> newRawCache;
    std::map<String, std::vector<PriceEntry>> newPriceCache;
    
    // Copy existing data, excluding timestamps that will be replaced
    for (const auto& dayEntry : _raw15Cache) {
        for (const auto& entry : dayEntry.second) {
            if (timestampsToReplace.find(entry.timestamp) == timestampsToReplace.end()) {
                // Keep this entry (not being replaced)
                newRawCache[dayEntry.first].push_back(entry);
            }
        }
    }
    
    for (const auto& dayEntry : _priceCache) {
        for (const auto& entry : dayEntry.second) {
            // For 30min aggregated prices, check if timestamp is being replaced
            // (allow 30min tolerance for aggregation matching)
            bool shouldKeep = true;
            for (time_t ts : timestampsToReplace) {
                if (abs((long)(entry.timestamp - ts)) < 1800) {  // Within 30 min
                    shouldKeep = false;
                    break;
                }
            }
            if (shouldKeep) {
                newPriceCache[dayEntry.first].push_back(entry);
            }
        }
    }
    
    _raw15Cache = newRawCache;
    _priceCache = newPriceCache;
    
    Serial.printf("[PriceAPI] │  Removed old entries, kept existing data outside update range\n");
    
    // SECOND PASS: Parse and store all data
    const char* data = csv.c_str();
    const char* lineStart = data;
    ptr = data;
    
    int lineCount = 0;
    int priceCount = 0;
    
    // Buffer for aggregating 2x15min -> 30min (device)
    bool hasPendingPrice = false;
    float pendingPrice = 0;
    time_t pendingTimestamp = 0;
    char pendingDateKey[11] = {0};
    
    // Parse line by line (single pass through data)
    while (*ptr) {
        // Find end of line
        while (*ptr && *ptr != '\n') ptr++;
        
        // Extract line
        int lineLen = ptr - lineStart;
        if (lineLen > 0 && lineLen < 256) {
            char line[256];
            memcpy(line, lineStart, lineLen);
            line[lineLen] = '\0';
            
            lineCount++;
            
            // Watchdog reset every 10 lines + progress logging
            if (lineCount % 10 == 0) {
                esp_task_wdt_reset();
                Serial.printf("[PriceAPI] │  Processed %d lines, %d prices...\n", lineCount, priceCount);
            }
            
            // Skip header (first line)
            if (lineCount > 1 && lineLen > 10) {
                // CSV format: "timestamp(UTC)";"datetime(EET)";"price"
                // Example: "1767996000";"10.01.2026 00:00";"77,53"
                // USE EET datetime (second column) instead of UTC timestamp
                char* semi1 = strchr(line, ';');
                if (semi1) {
                    *semi1 = '\0';  // Null-terminate timestamp field
                    char* semi2 = strchr(semi1 + 1, ';');
                    if (semi2) {
                        *semi2 = '\0';  // Null-terminate datetime field
                        
                        char* timestampStr = line;
                        char* datetimeStr = semi1 + 1;
                        char* priceStr = semi2 + 1;
                        
                        // Remove quotes from EET datetime: "18.01.2026 00:00" -> 18.01.2026 00:00
                        if (datetimeStr[0] == '"') datetimeStr++;
                        char* endQuote = strchr(datetimeStr, '"');
                        if (endQuote) *endQuote = '\0';
                        
                        // Parse EET datetime: "18.01.2026 00:00"
                        // Format: DD.MM.YYYY HH:MM
                        struct tm timeinfo = {0};
                        int day, month, year, hour, minute;
                        if (sscanf(datetimeStr, "%d.%d.%d %d:%d", &day, &month, &year, &hour, &minute) == 5) {
                            timeinfo.tm_mday = day;
                            timeinfo.tm_mon = month - 1;  // 0-11
                            timeinfo.tm_year = year - 1900;
                            timeinfo.tm_hour = hour;
                            timeinfo.tm_min = minute;
                            timeinfo.tm_sec = 0;
                            timeinfo.tm_isdst = -1;  // Auto-detect DST
                        } else {
                            // Parsing failed, skip this line
                            if (*ptr == '\n') ptr++;
                            lineStart = ptr;
                            lineCount++;
                            continue;
                        }
                        
                        // Convert to timestamp - mktime interprets as local time (EET/EEST)
                        time_t timestamp = mktime(&timeinfo);
                        if (timestamp == -1) {
                            // Invalid time, skip
                            if (*ptr == '\n') ptr++;
                            lineStart = ptr;
                            lineCount++;
                            continue;
                        }
                        
                        // Remove quotes from price: "77,53" -> 77,53
                        if (priceStr[0] == '"') priceStr++;
                        endQuote = strchr(priceStr, '"');
                        if (endQuote) *endQuote = '\0';
                        
                        // Replace comma with dot: "77,53" -> "77.53"
                        char* comma = strchr(priceStr, ',');
                        if (comma) *comma = '.';
                        
                        // Parse price (EUR/MWh)
                        float eurMwh = atof(priceStr);
                        float price = convertPrice(eurMwh);
                        
                        // Create date key (YYYY-MM-DD) from EET time
                        struct tm* timeinfo_ptr = localtime(&timestamp);
                        char dateKey[11];
                        strftime(dateKey, sizeof(dateKey), "%Y-%m-%d", timeinfo_ptr);
                        String dateKeyStr(dateKey);
                        
                        // Store raw 15min entry for cloud
                        PriceEntry rawEntry;
                        rawEntry.timestamp = timestamp;
                        rawEntry.price = price;
                        _raw15Cache[dateKeyStr].push_back(rawEntry);

                        // Aggregate 2x15min -> 30min for device
                        if (!hasPendingPrice) {
                            // First 15min of the pair
                            pendingPrice = price;
                            pendingTimestamp = timestamp;
                            strncpy(pendingDateKey, dateKey, sizeof(pendingDateKey) - 1);
                            hasPendingPrice = true;
                        } else {
                            // Second 15min - calculate average and save
                            float avgPrice = (pendingPrice + price) / 2.0;
                            
                            PriceEntry entry;
                            entry.timestamp = pendingTimestamp;
                            entry.price = avgPrice;
                            
                            _priceCache[String(pendingDateKey)].push_back(entry);
                            priceCount++;
                            
                            hasPendingPrice = false;
                        }
                    }
                }
            }
        }
        
        // Move to next line
        if (*ptr == '\n') ptr++;
        lineStart = ptr;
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
    Serial.printf("[PriceAPI] │  Parsed %d lines in %lu ms\n", lineCount, parseTime);
    Serial.printf("[PriceAPI] └─ Aggregated %d 30min prices from %d 15min prices\n", priceCount, lineCount - 1);
    
    // Validate results
    if (priceCount == 0) {
        Serial.println("[PriceAPI] ❌ ERROR: No prices parsed from CSV!");
        Serial.println("[PriceAPI]    Possible causes:");
        Serial.println("[PriceAPI]    • Invalid CSV format");
        Serial.println("[PriceAPI]    • Incorrect date range");
        Serial.println("[PriceAPI]    • API returned empty data");
        return false;
    }
    
    // DEBUG: Show what's in cache
    Serial.println("[PriceAPI] ✅ Cache contents:");
    for (const auto& dayEntry : _priceCache) {
        Serial.printf("[PriceAPI]   Date: %s, Prices: %d\n", dayEntry.first.c_str(), dayEntry.second.size());
        if (dayEntry.second.size() > 0) {
            Serial.printf("[PriceAPI]     First: %ld (%.2f c/kWh)\n", 
                dayEntry.second[0].timestamp, dayEntry.second[0].price);
            Serial.printf("[PriceAPI]     Last:  %ld (%.2f c/kWh)\n", 
                dayEntry.second.back().timestamp, dayEntry.second.back().price);
        } else {
            Serial.printf("[PriceAPI]   ⚠️  WARNING: Date %s has 0 prices!\n", dayEntry.first.c_str());
        }
    }
    
    esp_task_wdt_reset();
    return priceCount > 0;
}

time_t PriceAPI::parseTimestamp(const String& date, const String& time) {
    // Parse "DD.MM.YYYY" and "HH:MM"
    // Example: "09.01.2026" and "14:00"
    
    int day, month, year, hour, minute;
    
    // Parse date: DD.MM.YYYY
    sscanf(date.c_str(), "%d.%d.%d", &day, &month, &year);
    
    // Parse time: HH:MM
    sscanf(time.c_str(), "%d:%d", &hour, &minute);
    
    // DEBUG first entry
    static bool firstParse = true;
    if (firstParse) {
        Serial.printf("[PriceAPI] First timestamp parse: %s %s -> %02d.%02d.%04d %02d:%02d\n",
            date.c_str(), time.c_str(), day, month, year, hour, minute);
        firstParse = false;
    }
    
    // Create tm struct
    struct tm timeinfo = {0};  // Zero-initialize
    timeinfo.tm_year = year - 1900;
    timeinfo.tm_mon = month - 1;
    timeinfo.tm_mday = day;
    timeinfo.tm_hour = hour;
    timeinfo.tm_min = minute;
    timeinfo.tm_sec = 0;
    timeinfo.tm_isdst = 0;  // No DST for winter (EET), 1 for summer (EEST)
    
    time_t result = mktime(&timeinfo);
    
    if (result == -1) {
        Serial.printf("[PriceAPI] ERROR: mktime failed for %s %s\n", date.c_str(), time.c_str());
    }
    
    return result;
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
