/*
 * PriceAPI.h - Nordpool spot price fetching
 * 
 * Fetches electricity prices from Elering API (Estonia TSO)
 * Supports: Finland, Estonia, Latvia, Lithuania
 */

#ifndef PRICE_API_H
#define PRICE_API_H

#include <Arduino.h>
#include <HTTPClient.h>
#include <vector>
#include <map>

// Price entry structure
struct PriceEntry {
    time_t timestamp;
    float price;  // c/kWh (cents per kilowatt-hour)
};

// Day's prices
struct DayPrices {
    String date;  // YYYY-MM-DD
    std::vector<PriceEntry> prices;
};

class PriceAPI {
public:
    PriceAPI(const char* country = "fi");
    
    // Fetch prices for a date range
    bool fetchPrices(const char* startDate, const char* endDate);
    
    // Get prices for specific day
    std::vector<PriceEntry> getPricesForDay(const char* date);
    
    // Get price at specific timestamp
    float getPriceAt(time_t timestamp);
    
    // Get all fetched prices
    std::map<String, std::vector<PriceEntry>> getAllPrices();

    // Get all raw 15-minute prices (unaggregated)
    std::map<String, std::vector<PriceEntry>> getAllRawPrices();
    
    // Clear cache
    void clearCache();
    
    // Remove old prices (older than N days)
    void cleanOldPrices(int keepDays = 3);
    
    // History management (JSONL format)
    bool loadPricesFromHistory(const char* date);
    void appendPriceToHistory(const PriceEntry& entry, const char* date);
    void trimHistory(int keepNewestDays = 90);
    
private:
    String _country;
    std::map<String, std::vector<PriceEntry>> _priceCache;
    std::map<String, std::vector<PriceEntry>> _raw15Cache;
    
    // Parse CSV response from Elering API
    bool parseEleringCSV(const String& csv);
    
    // Convert timestamp strings to epoch
    time_t parseTimestamp(const String& date, const String& time);
    
    // Convert EUR/MWh to c/kWh
    float convertPrice(float eurMwh);
};

#endif // PRICE_API_H
