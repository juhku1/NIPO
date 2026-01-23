/*
 * Optimizer.h - Heating period optimizer based on spot prices
 * 
 * Optimizes temperature reduction periods by:
 * 1. Aggregating prices to fixed slots (30 min)
 * 2. Finding most expensive slots
 * 3. Merging adjacent slots into continuous periods
 * 4. Limiting max periods per day
 */

#ifndef OPTIMIZER_H
#define OPTIMIZER_H

#include <Arduino.h>
#include <vector>
#include <map>
#include <time.h>
#include "PriceAPI.h"

// Slot structure (aggregated price data)
struct PriceSlot {
    time_t timestamp;  // Slot start time
    float price;       // Average price for slot (c/kWh)
};

// Optimized period result
struct Period {
    String day;           // YYYY-MM-DD
    time_t start;         // Period start
    time_t end;           // Period end
    float avg_price;      // Average price (c/kWh)
    float duration_hours; // Duration in hours
};

// Optimization profiles
enum OptimizationProfile {
    PROFILE_AVOID_EXPENSIVE = 1,  // Find expensive periods, reduce temp
    PROFILE_USE_CHEAP = 2         // Find cheap periods, increase temp
};

class Optimizer {
public:
    // Configuration
    static constexpr int DEFAULT_SLOT_MINUTES = 30;     // 30-min slots
    static constexpr float DEFAULT_TOTAL_HOURS = 6.0;   // 6 hours reduction per day
    static constexpr int DEFAULT_MAX_PERIODS = 4;       // Max 4 periods per day
    static constexpr float DEFAULT_MIN_DATA_HOURS = 12.0; // Min 12h data required
    static constexpr float DEFAULT_DAY3_HOURS = 1.0;    // Day 3+ reduced hours
    static constexpr float DEFAULT_MIN_PERIOD_HOURS = 0.5; // Min single period duration
    static constexpr float DEFAULT_MAX_PERIOD_HOURS = 8.0; // Max single period duration
    static constexpr float DEFAULT_MIN_GAP_HOURS = 0.0;    // Min gap between periods (0 = no limit)
    
    Optimizer(float totalHours = DEFAULT_TOTAL_HOURS,
              int maxPeriods = DEFAULT_MAX_PERIODS,
              int slotMinutes = DEFAULT_SLOT_MINUTES,
              float minPeriodHours = DEFAULT_MIN_PERIOD_HOURS,
              float maxPeriodHours = DEFAULT_MAX_PERIOD_HOURS,
              float minGapHours = DEFAULT_MIN_GAP_HOURS,
              OptimizationProfile profile = PROFILE_AVOID_EXPENSIVE);
    
    // Optimize single day
    std::vector<Period> optimizeDay(const std::vector<PriceEntry>& prices);
    
    // Optimize multiple days from PriceAPI cache
    std::vector<Period> optimizeMultipleDays(const std::map<String, std::vector<PriceEntry>>& pricesByDay);
    
    // Configuration setters
    void setTotalHours(float hours) { _totalHours = hours; }
    void setMaxPeriods(int max) { _maxPeriods = max; }
    void setSlotMinutes(int minutes) { _slotMinutes = minutes; }
    void setMinDataHours(float hours) { _minDataHours = hours; }
    void setDay3Hours(float hours) { _day3Hours = hours; }
    void setMinPeriodHours(float hours) { _minPeriodHours = hours; }
    void setMaxPeriodHours(float hours) { _maxPeriodHours = hours; }
    void setMinGapHours(float hours) { _minGapHours = hours; }
    void setProfile(OptimizationProfile profile) { _profile = profile; }
    
    // Getters
    OptimizationProfile getProfile() const { return _profile; }
    
private:
    float _totalHours;
    int _maxPeriods;
    int _slotMinutes;
    float _minDataHours;
    float _day3Hours;
    float _minPeriodHours;
    float _maxPeriodHours;
    float _minGapHours;
    OptimizationProfile _profile;
    
    // Helper functions
    std::vector<PriceSlot> aggregateToSlots(const std::vector<PriceEntry>& prices);
    std::vector<PriceSlot> findTargetSlots(const std::vector<PriceSlot>& slots, float totalHours);
    std::vector<PriceSlot> findMostExpensiveSlots(const std::vector<PriceSlot>& slots, float totalHours);
    std::vector<PriceSlot> findCheapestSlots(const std::vector<PriceSlot>& slots, float totalHours);
    std::vector<Period> mergeAdjacentSlots(const std::vector<PriceSlot>& expensiveSlots);
    std::vector<Period> applyPeriodConstraints(const std::vector<Period>& periods);
    std::vector<Period> splitLongPeriods(const std::vector<Period>& periods);
    std::vector<Period> mergeCloseGaps(const std::vector<Period>& periods);
    std::vector<Period> filterShortPeriods(const std::vector<Period>& periods);
    time_t roundToSlotBoundary(time_t timestamp);
};

#endif
