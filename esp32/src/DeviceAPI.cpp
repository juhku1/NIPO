/*
 * DeviceAPI.cpp - Fujitsu IQCP heat pump API implementation
 */

#include "DeviceAPI.h"
#include <base64.h>
#include <sys/time.h>
#include <time.h>

DeviceAPI::DeviceAPI(const char* ip, const char* username, const char* password) {
    _baseUrl = String("http://") + ip;
    _timeout = 30000;  // 30 seconds (increased for unstable network)
    _postWait = 5.0;   // Fujitsu recommends 5s wait after POST
    _lastRtcc = "";
    
    // Create Basic Auth header: "Basic base64(username:password)"
    String credentials = String(username) + ":" + String(password);
    String encoded = base64::encode(credentials);
    _authHeader = "Basic " + encoded;
    
    Serial.printf("[DeviceAPI] Initialized for %s with timeout %dms\n", ip, _timeout);
    Serial.printf("[DeviceAPI] Using credentials: %s:***\n", username);
}

bool DeviceAPI::httpGet(const char* endpoint, String& response) {
    HTTPClient http;
    String url = _baseUrl + endpoint;
    
    Serial.printf("[DeviceAPI] GET %s\n", url.c_str());
    
    http.begin(url);
    http.setTimeout(_timeout);
    http.addHeader("Authorization", _authHeader);
    
    int httpCode = http.GET();
    
    if (httpCode != 200) {
        Serial.printf("[DeviceAPI] ❌ HTTP GET error: %d\n", httpCode);
        if (httpCode == 401) {
            Serial.println("[DeviceAPI]    Authentication failed - check username/password");
        } else if (httpCode == 404) {
            Serial.printf("[DeviceAPI]    Endpoint not found: %s\n", endpoint);
        } else if (httpCode < 0) {
            Serial.println("[DeviceAPI]    Connection failed - device unreachable");
        } else {
            Serial.printf("[DeviceAPI]    Server error: %d\n", httpCode);
        }
        http.end();
        return false;
    }
    
    response = http.getString();
    int contentLength = http.getSize();
    http.end();
    
    // Validate response
    if (response.length() == 0) {
        Serial.println("[DeviceAPI] ⚠️  WARNING: Empty response from device");
        return false;
    }
    
    Serial.printf("[DeviceAPI] ✅ Response: %d bytes\n", response.length());
    
    return true;
}

bool DeviceAPI::httpPost(const char* endpoint, const std::map<String, uint8_t>& data, String& response) {
    HTTPClient http;
    String url = _baseUrl + endpoint;
    
    // Validate input
    if (data.empty()) {
        Serial.println("[DeviceAPI] ❌ ERROR: Cannot POST empty data");
        return false;
    }
    
    // Build form data: "p0=36&p1=72&p2=255..."
    String formData = "";
    for (const auto& pair : data) {
        if (formData.length() > 0) formData += "&";
        formData += pair.first + "=" + String(pair.second);
    }
    
    Serial.printf("[DeviceAPI] POST %s (%d params)\n", url.c_str(), data.size());
    
    // DEBUG: Show first 10 parameters
    Serial.println("[DeviceAPI] First 10 params:");
    int count = 0;
    for (const auto& pair : data) {
        if (count++ < 10) {
            Serial.printf("[DeviceAPI]   %s = %d\n", pair.first.c_str(), pair.second);
        }
    }
    
    http.begin(url);
    http.setTimeout(_timeout);
    http.addHeader("Authorization", _authHeader);
    http.addHeader("Content-Type", "application/x-www-form-urlencoded");
    
    int httpCode = http.POST(formData);
    
    // Fujitsu returns 302 (redirect) on success, accept 200/302/304
    if (httpCode != 200 && httpCode != 302 && httpCode != 304) {
        Serial.printf("[DeviceAPI] ❌ HTTP POST error: %d\n", httpCode);
        if (httpCode == 401) {
            Serial.println("[DeviceAPI]    Authentication failed");
        } else if (httpCode < 0) {
            Serial.println("[DeviceAPI]    Connection failed or timeout");
        } else {
            Serial.printf("[DeviceAPI]    Server rejected request: %d\n", httpCode);
        }
        http.end();
        return false;
    }
    
    Serial.printf("[DeviceAPI] ✅ HTTP response: %d\n", httpCode);
    
    response = http.getString();
    http.end();
    
    // Fujitsu recommends 5s wait after POST for settings to persist
    Serial.printf("[DeviceAPI] Waiting %.1fs for changes to persist...\n", _postWait);
    delay(_postWait * 1000);
    
    return true;
}

bool DeviceAPI::parseTimerHTML(const String& html, std::map<String, uint8_t>& params) {
    // Parse HTML for: <input type="hidden" name="p0" value="36" />
    // timer.htm contains hidden input fields with timer values
    
    int pos = 0;
    while (true) {
        // Find next <input
        int inputStart = html.indexOf("<input", pos);
        if (inputStart == -1) break;
        
        // Find closing tag (either > or />)
        int inputEnd = html.indexOf('>', inputStart);
        if (inputEnd == -1) break;
        
        String tag = html.substring(inputStart, inputEnd + 1);
        
        // Extract name="pX" - must start with 'p' followed by digits
        int nameStart = tag.indexOf("name=\"p");
        if (nameStart == -1) {
            nameStart = tag.indexOf("name='p");
        }
        if (nameStart == -1) {
            pos = inputEnd + 1;
            continue;
        }
        
        // Find end of name attribute
        int nameValueStart = nameStart + 6;  // After 'name="' or "name='"
        int nameEnd = tag.indexOf('"', nameValueStart);
        if (nameEnd == -1) {
            nameEnd = tag.indexOf('\'', nameValueStart);
        }
        if (nameEnd == -1) {
            pos = inputEnd + 1;
            continue;
        }
        
        // Extract full parameter name (e.g., "p0", "p23", etc.)
        String fullParamName = tag.substring(nameValueStart, nameEnd);
        
        // Validate it's a timer parameter (p followed by digits)
        if (!fullParamName.startsWith("p") || fullParamName.length() < 2) {
            pos = inputEnd + 1;
            continue;
        }
        
        // Extract value="Y"
        int valueStart = tag.indexOf("value=\"");
        if (valueStart == -1) {
            valueStart = tag.indexOf("value='");
        }
        if (valueStart == -1) {
            pos = inputEnd + 1;
            continue;
        }
        
        int valueValueStart = valueStart + 7;  // After 'value="' or "value='"
        int valueEnd = tag.indexOf('"', valueValueStart);
        if (valueEnd == -1) {
            valueEnd = tag.indexOf('\'', valueValueStart);
        }
        if (valueEnd == -1) {
            pos = inputEnd + 1;
            continue;
        }
        
        String paramValue = tag.substring(valueValueStart, valueEnd);
        
        // Store parameter with full name (p0, p1, etc.)
        params[fullParamName] = paramValue.toInt();
        
        pos = inputEnd + 1;
    }
    
    return params.size() > 0;
}

bool DeviceAPI::parseStatusXML(const String& xml, DeviceStatus& status) {
    // Simple XML parsing for status.xml
    // <rtcc>...</rtcc><tep2>38.4°C</tep2>...
    
    auto extractTag = [](const String& xml, const char* tag) -> String {
        String openTag = String("<") + tag + ">";
        String closeTag = String("</") + tag + ">";
        
        int start = xml.indexOf(openTag);
        if (start == -1) return "";
        start += openTag.length();
        
        int end = xml.indexOf(closeTag, start);
        if (end == -1) return "";
        
        return xml.substring(start, end);
    };
    
    status.pwr = extractTag(xml, "pwr");
    status.tep2 = extractTag(xml, "tep2");
    status.tep4 = extractTag(xml, "tep4");
    status.tep8 = extractTag(xml, "tep8");
    status.st1 = extractTag(xml, "st1");
    status.st2 = extractTag(xml, "st2");
    status.st3 = extractTag(xml, "st3");
    status.st4 = extractTag(xml, "st4");
    status.st5 = extractTag(xml, "st5");
    
    return status.pwr.length() > 0;
}

bool DeviceAPI::parseTemperaturesXML(const String& xml, TemperatureReadings& readings) {
    auto extractTag = [](const String& xml, const char* tag) -> String {
        String openTag = String("<") + tag + ">";
        String closeTag = String("</") + tag + ">";
        int start = xml.indexOf(openTag);
        if (start == -1) return "";
        start += openTag.length();
        int end = xml.indexOf(closeTag, start);
        if (end == -1) return "";
        return xml.substring(start, end);
    };

    readings.tep1 = extractTag(xml, "tep1");
    readings.tep5 = extractTag(xml, "tep5");
    readings.tep6 = extractTag(xml, "tep6");
    readings.tep7 = extractTag(xml, "tep7");
    readings.tep9 = extractTag(xml, "tep9");

    return readings.tep1.length() || readings.tep5.length() || readings.tep6.length() ||
           readings.tep7.length() || readings.tep9.length();
}

// ═══════════════════════════════════════════════════════════════════════════
// TIMER OPERATIONS
// ═══════════════════════════════════════════════════════════════════════════

bool DeviceAPI::getTimer(std::map<String, uint8_t>& params) {
    Serial.println("[DeviceAPI] Fetching timer settings");
    
    String response;
    if (!httpGet("/timer.htm", response)) {
        Serial.println("[DeviceAPI] ❌ Failed to fetch timer page");
        return false;
    }
    
    if (response.length() < 100) {
        Serial.printf("[DeviceAPI] ❌ Response too short (%d bytes), likely invalid\n", response.length());
        return false;
    }
    
    if (!parseTimerHTML(response, params)) {
        Serial.println("[DeviceAPI] ❌ Failed to parse timer HTML");
        return false;
    }
    
    Serial.printf("[DeviceAPI] Fetched %d timer parameters\n", params.size());
    
    // Verify we got all 56 parameters (p0-p55)
    if (params.size() != 56) {
        Serial.printf("[DeviceAPI] ⚠️  WARNING: Expected 56 params, got %d\n", params.size());
        Serial.println("[DeviceAPI]    Timer configuration may be incomplete!");
        // Don't fail, but warn - some devices might have different param counts
    }
    
    Serial.println("[DeviceAPI] ✅ Timer settings retrieved successfully");
    
    return true;
}

bool DeviceAPI::setTimer(const std::map<String, uint8_t>& params) {
    // Validate: must have all 56 parameters (p0-p55)
    if (params.size() != 56) {
        Serial.printf("[DeviceAPI] ERROR: Timer must have 56 params, got %d\n", params.size());
        return false;
    }
    
    Serial.println("[DeviceAPI] Setting timer (56 parameters)");
    
    String response;
    if (!httpPost("/timer.htm", params, response)) {
        Serial.println("[DeviceAPI] Failed to set timer");
        return false;
    }
    
    Serial.println("[DeviceAPI] ✓ Timer updated successfully");
    return true;
}

bool DeviceAPI::setTimerFromPeriods(const std::vector<OptimizedPeriod>& periods) {
    // Validate input
    if (periods.empty()) {
        Serial.println("[DeviceAPI] ⚠️  WARNING: No periods provided, will reset timer to empty");
        return resetTimer();
    }
    
    // Check for reasonable number of periods
    if (periods.size() > 20) {
        Serial.printf("[DeviceAPI] ⚠️  WARNING: Large number of periods (%d), may not fit in timer\n", periods.size());
    }
    
    // First reset timer to clear old schedules
    Serial.println("[DeviceAPI] Clearing old timer before uploading new schedule...");
    if (!resetTimer()) {
        Serial.println("[DeviceAPI] ⚠️  Warning: Failed to reset timer, continuing anyway...");
    }
    
    Serial.printf("[DeviceAPI] Converting %d periods to timer params\n", periods.size());
    
    auto timerParams = periodsToTimerParams(periods);
    
    // Validate generated params
    if (timerParams.empty() || timerParams.size() != 56) {
        Serial.printf("[DeviceAPI] ❌ ERROR: Invalid timer params generated (size: %d)\n", timerParams.size());
        return false;
    }
    
    return setTimer(timerParams);
}

bool DeviceAPI::resetTimer() {
    Serial.println("[DeviceAPI] Resetting all timer slots to empty (255)");
    
    // Create params: all p0-p55 = 255
    std::map<String, uint8_t> params;
    for (int i = 0; i < 56; i++) {
        params[String("p") + String(i)] = 255;
    }
    
    return setTimer(params);
}

std::map<String, uint8_t> DeviceAPI::periodsToTimerParams(const std::vector<OptimizedPeriod>& periods) {
    // Timer layout:
    // Monday: p0-p7, Tuesday: p8-p15, Wednesday: p16-p23, Thursday: p24-p31,
    // Friday: p32-p39, Saturday: p40-p47, Sunday: p48-p55
    // Each day: 4 periods × 2 params (start, end)
    
    const int TIMER_START_BY_WEEKDAY[7] = {
        0,   // Monday
        8,   // Tuesday
        16,  // Wednesday
        24,  // Thursday
        32,  // Friday
        40,  // Saturday
        48   // Sunday
    };
    
    // Helper: use localtime() so weekday follows configured TZ (handles DST automatically)
    auto getLocalWeekday = [](time_t timestamp) -> int {
        struct tm local_tm;
        localtime_r(&timestamp, &local_tm);
        int weekday = local_tm.tm_wday; // 0 = Sunday
        return (weekday + 6) % 7;       // convert to Monday=0
    };
    
    // Group periods by weekday (using date calculation, no timezone conversion)
    std::map<int, std::vector<OptimizedPeriod>> periodsByWeekday;
    
    for (const auto& period : periods) {
        int weekday = getLocalWeekday(period.start);
        periodsByWeekday[weekday].push_back(period);
    }
    
    // Create timer parameters
    std::map<String, uint8_t> params;
    
    for (int weekday = 0; weekday < 7; weekday++) {
        auto& dayPeriods = periodsByWeekday[weekday];
        
        // Sort by start time
        std::sort(dayPeriods.begin(), dayPeriods.end(), 
            [](const OptimizedPeriod& a, const OptimizedPeriod& b) {
                return a.start < b.start;
            });
        
        int baseParam = TIMER_START_BY_WEEKDAY[weekday];
        
        // Fill 4 periods (max)
        for (int i = 0; i < 4; i++) {
            int startParamIdx = baseParam + i * 2;
            int endParamIdx = baseParam + i * 2 + 1;
            
            uint8_t startVal, endVal;
            
            if (i < dayPeriods.size()) {
                struct tm startLocal;
                struct tm endLocal;
                localtime_r(&dayPeriods[i].start, &startLocal);
                localtime_r(&dayPeriods[i].end, &endLocal);

                Serial.printf("[DeviceAPI] Weekday %d Period %d: Local %02d:%02d -> %02d:%02d\n",
                    weekday, i, startLocal.tm_hour, startLocal.tm_min, endLocal.tm_hour, endLocal.tm_min);

                startVal = timeToSlot(startLocal.tm_hour, startLocal.tm_min);
                endVal = timeToSlot(endLocal.tm_hour, endLocal.tm_min);
            } else {
                // Empty period
                startVal = 255;
                endVal = 255;
            }
            
            params[String("p") + String(startParamIdx)] = startVal;
            params[String("p") + String(endParamIdx)] = endVal;
        }
    }
    
    return params;
}

// ═══════════════════════════════════════════════════════════════════════════
// MONITORING
// ═══════════════════════════════════════════════════════════════════════════

bool DeviceAPI::getStatus(DeviceStatus& status) {
    Serial.println("[DeviceAPI] Fetching device status");
    
    String response;
    if (!httpGet("/status.xml", response)) {
        return false;
    }
    
    return parseStatusXML(response, status);
}

bool DeviceAPI::getTemperatures(TemperatureReadings& readings) {
    Serial.println("[DeviceAPI] Fetching extended temperature sensors");

    String response;
    if (!httpGet("/temperatures.xml", response)) {
        Serial.println("[DeviceAPI] Failed to fetch temperatures.xml");
        return false;
    }

    if (!parseTemperaturesXML(response, readings)) {
        Serial.println("[DeviceAPI] Failed to parse temperatures.xml response");
        return false;
    }

    return true;
}

float DeviceAPI::getWaterOutTemperature() {
    DeviceStatus status;
    if (!getStatus(status)) return -999.0;
    
    // Parse "38.4°C" -> 38.4
    String temp = status.tep2;
    temp.replace("°C", "");
    return temp.toFloat();
}

float DeviceAPI::getWaterInTemperature() {
    DeviceStatus status;
    if (!getStatus(status)) return -999.0;
    
    String temp = status.tep4;
    temp.replace("°C", "");
    return temp.toFloat();
}

float DeviceAPI::getOutdoorTemperature() {
    DeviceStatus status;
    if (!getStatus(status)) return -999.0;
    
    String temp = status.tep8;
    temp.replace("°C", "");
    return temp.toFloat();
}

bool DeviceAPI::syncTimeFromDevice() {
    // Fetch status.xml to get device time from <rtcc> tag
    // Format: "DD.MM.YYYY HH:MM"
    String response;
    if (!httpGet("/status.xml", response)) {
        Serial.println("[DeviceAPI] Failed to fetch status.xml for time sync");
        return false;
    }
    
    // Parse <rtcc> tag
    int rtccStart = response.indexOf("<rtcc>");
    int rtccEnd = response.indexOf("</rtcc>");
    if (rtccStart == -1 || rtccEnd == -1) {
        Serial.println("[DeviceAPI] No <rtcc> tag found in status.xml");
        return false;
    }
    
    String rtccValue = response.substring(rtccStart + 6, rtccEnd);
    rtccValue.trim();
    _lastRtcc = rtccValue;
    
    // Parse "Su  01:06:17  11.01.2026"
    // Format: DayOfWeek HH:MM:SS DD.MM.YYYY
    Serial.printf("[DeviceAPI] rtcc value: '%s'\n", rtccValue.c_str());
    
    // Find the date part (DD.MM.YYYY at the end)
    int dateStart = rtccValue.lastIndexOf(' ') + 1;
    if (dateStart == 0 || rtccValue.length() - dateStart < 10) {
        Serial.printf("[DeviceAPI] Invalid rtcc format: %s\n", rtccValue.c_str());
        return false;
    }
    
    String datePart = rtccValue.substring(dateStart); // "11.01.2026"
    
    // Find time part (HH:MM:SS in the middle)
    int timeStart = -1;
    int colonCount = 0;
    for (int i = 0; i < rtccValue.length(); i++) {
        if (rtccValue[i] == ':') {
            colonCount++;
            if (colonCount == 1 && timeStart == -1) {
                // Found first colon, go back to find start of time
                timeStart = i - 2;
                break;
            }
        }
    }
    
    if (timeStart < 0) {
        Serial.printf("[DeviceAPI] No time found in rtcc: %s\n", rtccValue.c_str());
        return false;
    }
    
    String timePart = rtccValue.substring(timeStart, timeStart + 8); // "01:06:17"
    
    int day = datePart.substring(0, 2).toInt();
    int month = datePart.substring(3, 5).toInt();
    int year = datePart.substring(6, 10).toInt();
    int hour = timePart.substring(0, 2).toInt();
    int minute = timePart.substring(3, 5).toInt();
    int second = timePart.substring(6, 8).toInt();
    
    // Convert to struct tm
    struct tm timeinfo = {0};
    timeinfo.tm_year = year - 1900;
    timeinfo.tm_mon = month - 1;
    timeinfo.tm_mday = day;
    timeinfo.tm_hour = hour;
    timeinfo.tm_min = minute;
    timeinfo.tm_sec = second;
    
    // Heat pump reports local (EET/EEST) time; mktime() converts using configured TZ
    timeinfo.tm_isdst = -1;
    time_t deviceTime = mktime(&timeinfo);
    struct timeval tv = { .tv_sec = deviceTime, .tv_usec = 0 };
    settimeofday(&tv, nullptr);
    
    Serial.printf("[DeviceAPI] Time synced from device: %s\n", rtccValue.c_str());
    return true;
}

String DeviceAPI::getRtccRaw() const {
    return _lastRtcc;
}

// ═══════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════

uint8_t DeviceAPI::timeToSlot(uint8_t hour, uint8_t minute) {
    // Convert HH:MM to 10-min slot (0-144)
    // 00:00 = 0, 00:10 = 1, ..., 23:50 = 143
    return hour * 6 + minute / 10;
}

void DeviceAPI::slotToTime(uint8_t slot, uint8_t& hour, uint8_t& minute) {
    // Convert 10-min slot to HH:MM
    if (slot >= 144) {
        hour = 0;
        minute = 0;
        return;
    }
    
    hour = slot / 6;
    minute = (slot % 6) * 10;
}
