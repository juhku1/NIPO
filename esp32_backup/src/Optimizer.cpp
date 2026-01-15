/*
 * Optimizer.cpp - Heating period optimizer implementation
 */

#include "Optimizer.h"
#include <algorithm>

Optimizer::Optimizer(float totalHours, int maxPeriods, int slotMinutes)
    : _totalHours(totalHours)
    , _maxPeriods(maxPeriods)
    , _slotMinutes(slotMinutes)
    , _minDataHours(DEFAULT_MIN_DATA_HOURS)
    , _day3Hours(DEFAULT_DAY3_HOURS)
{
}

time_t Optimizer::roundToSlotBoundary(time_t timestamp) {
    // Round down to slot boundary (e.g., 14:37 -> 14:30 for 30-min slots)
    struct tm* timeinfo = localtime(&timestamp);
    
    int totalMinutes = timeinfo->tm_hour * 60 + timeinfo->tm_min;
    int slotMinutes = (totalMinutes / _slotMinutes) * _slotMinutes;
    
    timeinfo->tm_hour = slotMinutes / 60;
    timeinfo->tm_min = slotMinutes % 60;
    timeinfo->tm_sec = 0;
    
    return mktime(timeinfo);
}

std::vector<PriceSlot> Optimizer::aggregateToSlots(const std::vector<PriceEntry>& prices) {
    // Aggregate price entries to fixed-duration slots (average price)
    
    if (prices.empty()) {
        Serial.println("[Optimizer] ⚠️  aggregateToSlots: No prices provided");
        return {};
    }
    
    // Validate input data
    int invalidCount = 0;
    for (const auto& entry : prices) {
        if (entry.price < 0 || entry.price > 1000) {  // Sanity check: 0-1000 c/kWh
            invalidCount++;
        }
        if (entry.timestamp < 1000000000) {  // Invalid timestamp
            invalidCount++;
        }
    }
    
    if (invalidCount > 0) {
        Serial.printf("[Optimizer] ⚠️  Found %d invalid price entries (ignored)\n", invalidCount);
    }
    
    std::map<time_t, std::vector<float>> slotPrices;
    
    // Group prices by slot
    for (const auto& entry : prices) {
        // Skip invalid entries
        if (entry.price < 0 || entry.price > 1000 || entry.timestamp < 1000000000) {
            continue;
        }
        time_t slotTime = roundToSlotBoundary(entry.timestamp);
        slotPrices[slotTime].push_back(entry.price);
    }
    
    if (slotPrices.empty()) {
        Serial.println("[Optimizer] ❌ ERROR: All prices were invalid!");
        return {};
    }
    
    // Calculate average for each slot
    std::vector<PriceSlot> slots;
    for (const auto& pair : slotPrices) {
        float sum = 0;
        for (float price : pair.second) {
            sum += price;
        }
        float avg = sum / pair.second.size();
        
        PriceSlot slot;
        slot.timestamp = pair.first;
        slot.price = avg;
        slots.push_back(slot);
    }
    
    // Sort by time
    std::sort(slots.begin(), slots.end(), 
        [](const PriceSlot& a, const PriceSlot& b) {
            return a.timestamp < b.timestamp;
        });
    
    Serial.printf("[Optimizer] Aggregated %d price entries into %d slots\n", prices.size(), slots.size());
    
    return slots;
}

std::vector<PriceSlot> Optimizer::findMostExpensiveSlots(const std::vector<PriceSlot>& slots, float totalHours) {
    // Find N most expensive slots
    
    int numSlots = (int)(totalHours * 60 / _slotMinutes);
    
    if (numSlots <= 0) {
        return {};
    }
    
    if (numSlots >= slots.size()) {
        return slots;
    }
    
    // Copy slots and sort by price (most expensive first)
    std::vector<PriceSlot> sorted = slots;
    std::sort(sorted.begin(), sorted.end(),
        [](const PriceSlot& a, const PriceSlot& b) {
            return a.price > b.price;
        });
    
    // Take top N
    std::vector<PriceSlot> result(sorted.begin(), sorted.begin() + numSlots);
    
    return result;
}

std::vector<Period> Optimizer::mergeAdjacentSlots(const std::vector<PriceSlot>& expensiveSlots) {
    // Merge adjacent slots into continuous periods
    
    if (expensiveSlots.empty()) {
        return {};
    }
    
    // Sort by time
    std::vector<PriceSlot> sorted = expensiveSlots;
    std::sort(sorted.begin(), sorted.end(),
        [](const PriceSlot& a, const PriceSlot& b) {
            return a.timestamp < b.timestamp;
        });
    
    std::vector<Period> periods;
    
    // Start first period
    std::vector<PriceSlot> currentSlots;
    currentSlots.push_back(sorted[0]);
    
    time_t slotDelta = _slotMinutes * 60;
    
    for (size_t i = 1; i < sorted.size(); i++) {
        time_t prevTime = sorted[i-1].timestamp;
        time_t currTime = sorted[i].timestamp;
        
        // Check if adjacent (within slot duration)
        if (currTime - prevTime == slotDelta) {
            // Continue current period
            currentSlots.push_back(sorted[i]);
        } else {
            // Save current period and start new
            Period period;
            period.start = currentSlots.front().timestamp;
            period.end = currentSlots.back().timestamp + slotDelta;
            
            // Calculate average price
            float sum = 0;
            for (const auto& slot : currentSlots) {
                sum += slot.price;
            }
            period.avg_price = sum / currentSlots.size();
            period.duration_hours = currentSlots.size() * _slotMinutes / 60.0;
            
            // Add day string
            struct tm* timeinfo = localtime(&period.start);
            char dayStr[11];
            strftime(dayStr, sizeof(dayStr), "%Y-%m-%d", timeinfo);
            period.day = String(dayStr);
            
            periods.push_back(period);
            
            // Start new period
            currentSlots.clear();
            currentSlots.push_back(sorted[i]);
        }
    }
    
    // Save last period
    Period period;
    period.start = currentSlots.front().timestamp;
    period.end = currentSlots.back().timestamp + slotDelta;
    
    float sum = 0;
    for (const auto& slot : currentSlots) {
        sum += slot.price;
    }
    period.avg_price = sum / currentSlots.size();
    period.duration_hours = currentSlots.size() * _slotMinutes / 60.0;
    
    struct tm* timeinfo = localtime(&period.start);
    char dayStr[11];
    strftime(dayStr, sizeof(dayStr), "%Y-%m-%d", timeinfo);
    period.day = String(dayStr);
    
    periods.push_back(period);
    
    // Sort by price (most expensive first)
    std::sort(periods.begin(), periods.end(),
        [](const Period& a, const Period& b) {
            return a.avg_price > b.avg_price;
        });
    
    return periods;
}

std::vector<Period> Optimizer::optimizeDay(const std::vector<PriceEntry>& prices) {
    if (prices.empty()) {
        Serial.println("[Optimizer] ❌ ERROR: No prices for optimization");
        return {};
    }
    
    Serial.printf("[Optimizer] Optimizing day with %d price entries\n", prices.size());
    
    // 1. Aggregate to slots
    auto slots = aggregateToSlots(prices);
    
    if (slots.empty()) {
        Serial.println("[Optimizer] ❌ ERROR: No slots after aggregation");
        return {};
    }
    
    Serial.printf("[Optimizer] Step 1: Created %d slots\n", slots.size());
    
    // 2. Find most expensive slots
    auto expensiveSlots = findMostExpensiveSlots(slots, _totalHours);
    
    if (expensiveSlots.empty()) {
        Serial.println("[Optimizer] ⚠️  WARNING: No expensive slots found");
        Serial.printf("[Optimizer]    Possible cause: reduction_hours (%.1f) is 0 or negative\n", _totalHours);
        return {};
    }
    
    Serial.printf("[Optimizer] Step 2: Found %d expensive slots (%.1f hours)\n", 
                  expensiveSlots.size(), _totalHours);
    
    // 3. Merge adjacent slots into periods
    auto periods = mergeAdjacentSlots(expensiveSlots);
    
    if (periods.empty()) {
        Serial.println("[Optimizer] ⚠️  WARNING: No periods after merging");
        return {};
    }
    
    Serial.printf("[Optimizer] Step 3: Merged into %d period(s)\n", periods.size());
    
    // 4. Limit to max periods (take most expensive)
    if (periods.size() > _maxPeriods) {
        Serial.printf("[Optimizer] Limiting from %d to %d periods\n", periods.size(), _maxPeriods);
        periods.resize(_maxPeriods);
    }
    
    // 5. Sort by time (not price) for final result
    std::sort(periods.begin(), periods.end(),
        [](const Period& a, const Period& b) {
            return a.start < b.start;
        });
    
    Serial.printf("[Optimizer] ✅ Optimized %d periods for day\n", periods.size());
    
    return periods;
}

std::vector<Period> Optimizer::optimizeMultipleDays(const std::map<String, std::vector<PriceEntry>>& pricesByDay) {
    if (pricesByDay.empty()) {
        Serial.println("[Optimizer] ❌ CRITICAL: No price data provided to optimize!");
        Serial.println("[Optimizer]    This means price fetching completely failed.");
        return {};
    }
    
    Serial.printf("[Optimizer] Optimizing %d day(s) of price data\n", pricesByDay.size());
    
    std::vector<Period> allPeriods;
    
    // Sort days
    std::vector<String> sortedDays;
    for (const auto& pair : pricesByDay) {
        sortedDays.push_back(pair.first);
    }
    std::sort(sortedDays.begin(), sortedDays.end());
    
    int dayIdx = 0;
    int skippedDays = 0;
    for (const String& day : sortedDays) {
        const auto& prices = pricesByDay.at(day);
        
        // Check if day has any data
        if (prices.empty()) {
            Serial.printf("[Optimizer] ⚠️  Skipping %s: no price data\n", day.c_str());
            skippedDays++;
            dayIdx++;
            continue;
        }
        
        // Check if enough data
        float dataHours = prices.size() / (60.0 / _slotMinutes);
        
        if (dataHours < _minDataHours) {
            Serial.printf("[Optimizer] ⚠️  Skipping %s: only %.1fh data (min %.1fh required)\n",
                day.c_str(), dataHours, _minDataHours);
            skippedDays++;
            dayIdx++;
            continue;
        }
        
        Serial.printf("[Optimizer] Processing day %d: %s (%.1fh data)\n", 
                      dayIdx + 1, day.c_str(), dataHours);
        
        // Special case: 3rd day and beyond - reduce hours
        float dayTotalHours = _totalHours;
        if (dayIdx >= 2 && _day3Hours > 0) {
            dayTotalHours = _day3Hours;
            Serial.printf("[Optimizer]    Using reduced hours: %.1fh (3rd+ day)\n", _day3Hours);
        }
        
        // Save original total hours
        float originalHours = _totalHours;
        _totalHours = dayTotalHours;
        
        // Optimize day
        auto periods = optimizeDay(prices);
        
        // Restore original hours
        _totalHours = originalHours;
        
        if (periods.empty()) {
            Serial.printf("[Optimizer] ⚠️  WARNING: Day %s produced no periods\n", day.c_str());
        }
        
        // Add periods to result
        for (auto& period : periods) {
            period.day = day;  // Ensure day is set
            allPeriods.push_back(period);
        }
        
        dayIdx++;
    }
    
    if (allPeriods.empty()) {
        Serial.println("[Optimizer] ❌ CRITICAL: No periods generated!");
        Serial.printf("[Optimizer]    Processed %d days, skipped %d days\n", 
                      sortedDays.size(), skippedDays);
        Serial.println("[Optimizer]    Check configuration and price data.");
        return {};
    }
    
    Serial.printf("[Optimizer] ✅ SUCCESS: Generated %d periods across %d days\n",
        allPeriods.size(), sortedDays.size());
    
    return allPeriods;
}
