/*
 * DeviceAPI.h - Fujitsu IQCP heat pump API
 * 
 * Controls Fujitsu IQCP heat pump via HTTP API
 * SAFE: Only timer operations (p0-p55) are writable
 */

#ifndef DEVICE_API_H
#define DEVICE_API_H

#include <Arduino.h>
#include <HTTPClient.h>
#include <vector>
#include <map>

// Timer period structure
struct TimerPeriod {
    uint8_t weekday;  // 0 = Monday, 6 = Sunday
    uint8_t period;   // 0-3 (4 periods per day)
    uint8_t start;    // 0-144 (10-min slots), 255 = empty
    uint8_t end;      // 0-144 (10-min slots), 255 = empty
};

// Optimized period from optimizer (datetime format)
struct OptimizedPeriod {
    String day;           // YYYY-MM-DD
    time_t start;         // Start timestamp
    time_t end;           // End timestamp
    float duration_hours; // Duration in hours
    float avg_price;      // Average price (c/kWh)
    uint8_t start_slot;   // 0-144 (10 min slots), 255 = unset
    uint8_t end_slot;     // 0-144 (10 min slots), 255 = unset
};

// Device status from status.xml
struct DeviceStatus {
    String pwr;   // Power usage (e.g., "45%")
    String tep2;  // Water out temperature
    String tep4;  // Water in temperature
    String tep8;  // Outdoor temperature
    String st1;   // Status bit 1
    String st2;   // Status bit 2
    String st3;   // Status bit 3
    String st4;   // Status bit 4
    String st5;   // Status bit 5
};

// Extended temperature sensors from temperatures.xml
struct TemperatureReadings {
    String tep1;
    String tep5;
    String tep6;
    String tep7;
    String tep9;
};

class DeviceAPI {
public:
    DeviceAPI(const char* ip, const char* username, const char* password);
    
    // Timer operations (SAFE - writable)
    bool getTimer(std::map<String, uint8_t>& params);
    bool setTimer(const std::map<String, uint8_t>& params);
    bool setTimerFromPeriods(const std::vector<OptimizedPeriod>& periods);
    bool resetTimer();  // Set all p0-p55 = 255
    
    // Monitoring (READ-ONLY)
    bool getStatus(DeviceStatus& status);
    bool getTemperatures(TemperatureReadings& readings);
    float getWaterOutTemperature();   // tep2
    float getWaterInTemperature();    // tep4
    float getOutdoorTemperature();    // tep8
    bool syncTimeFromDevice();        // Sync ESP32 time from heat pump rtcc
    String getRtccRaw() const;        // Last raw rtcc string from device (e.g., "Su  01:06:17  11.01.2026")
    
    // Utilities
    static uint8_t timeToSlot(uint8_t hour, uint8_t minute);  // HH:MM -> 0-144
    static void slotToTime(uint8_t slot, uint8_t& hour, uint8_t& minute);  // 0-144 -> HH:MM
    
private:
    String _baseUrl;
    String _authHeader;  // Base64 Basic Auth
    int _timeout;
    float _postWait;  // Wait after POST (Fujitsu recommends 5s)
    String _lastRtcc;  // Cached raw rtcc string
    
    bool httpGet(const char* endpoint, String& response);
    bool httpPost(const char* endpoint, const std::map<String, uint8_t>& data, String& response);
    
    bool parseTimerHTML(const String& html, std::map<String, uint8_t>& params);
    bool parseStatusXML(const String& xml, DeviceStatus& status);
    bool parseTemperaturesXML(const String& xml, TemperatureReadings& readings);
    
    std::map<String, uint8_t> periodsToTimerParams(const std::vector<OptimizedPeriod>& periods);
};

#endif
