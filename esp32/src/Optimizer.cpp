/*
 * Optimizer.cpp - Heating period optimizer implementation
 */

#include "Optimizer.h"
#include <algorithm>

Optimizer::Optimizer(float totalHours, int maxPeriods, int slotMinutes,
                     float minPeriodHours, float maxPeriodHours, float minGapHours,
                     OptimizationProfile profile)
    : _totalHours(totalHours)
    , _maxPeriods(maxPeriods)
    , _slotMinutes(slotMinutes)
    , _minDataHours(DEFAULT_MIN_DATA_HOURS)
    , _day3Hours(DEFAULT_DAY3_HOURS)
    , _minPeriodHours(minPeriodHours)
    , _maxPeriodHours(maxPeriodHours)
    , _minGapHours(minGapHours)
    , _profile(profile)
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

std::vector<PriceSlot> Optimizer::findTargetSlots(const std::vector<PriceSlot>& slots, float totalHours) {
    // Find target slots based on profile
    if (_profile == PROFILE_AVOID_EXPENSIVE) {
        return findMostExpensiveSlots(slots, totalHours);
    } else {
        return findCheapestSlots(slots, totalHours);
    }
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

std::vector<PriceSlot> Optimizer::findCheapestSlots(const std::vector<PriceSlot>& slots, float totalHours) {
    // Find N cheapest slots
    
    int numSlots = (int)(totalHours * 60 / _slotMinutes);
    
    if (numSlots <= 0) {
        return {};
    }
    
    if (numSlots >= slots.size()) {
        return slots;
    }
    
    // Copy slots and sort by price (cheapest first)
    std::vector<PriceSlot> sorted = slots;
    std::sort(sorted.begin(), sorted.end(),
        [](const PriceSlot& a, const PriceSlot& b) {
            return a.price < b.price;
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
    
    // 2. Find target slots (expensive or cheap based on profile)
    auto targetSlots = findTargetSlots(slots, _totalHours);
    
    if (targetSlots.empty()) {
        Serial.println("[Optimizer] ⚠️  WARNING: No target slots found");
        Serial.printf("[Optimizer]    Possible cause: reduction_hours (%.1f) is 0 or negative\n", _totalHours);
        return {};
    }
    
    const char* profileName = (_profile == PROFILE_AVOID_EXPENSIVE) ? "expensive" : "cheap";
    Serial.printf("[Optimizer] Step 2: Found %d %s slots (%.1f hours) [Profile: %d]\n", 
                  targetSlots.size(), profileName, _totalHours, (int)_profile);
    
    // 3. Merge adjacent slots into periods
    auto periods = mergeAdjacentSlots(targetSlots);
    
    if (periods.empty()) {
        Serial.println("[Optimizer] ⚠️  WARNING: No periods after merging");
        return {};
    }
    
    Serial.printf("[Optimizer] Step 3: Merged into %d period(s)\n", periods.size());
    
    // 4. Apply period constraints (split/merge/filter)
    periods = applyPeriodConstraints(periods);
    
    if (periods.empty()) {
        Serial.println("[Optimizer] ⚠️  WARNING: No periods after applying constraints");
        return {};
    }
    
    Serial.printf("[Optimizer] Step 4: After constraints: %d period(s)\n", periods.size());
    
    // 5. Limit to max periods (take most expensive)
    if (periods.size() > _maxPeriods) {
        Serial.printf("[Optimizer] Limiting from %d to %d periods\n", periods.size(), _maxPeriods);
        periods.resize(_maxPeriods);
    }
    
    // 6. Sort by time (not price) for final result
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
        
        // Optimize day with configured reduction hours
        auto periods = optimizeDay(prices);
        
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

// Apply period constraints: split long periods, merge close gaps, filter short periods
std::vector<Period> Optimizer::applyPeriodConstraints(const std::vector<Period>& periods) {
    if (periods.empty()) return {};
    
    // Step 1: Split periods that exceed max_period_hours
    auto splitPeriods = splitLongPeriods(periods);
    Serial.printf("[Optimizer]   Constraints: Split long periods -> %d period(s)\n", splitPeriods.size());
    
    // Step 2: Merge periods with gaps smaller than min_gap_hours
    auto mergedPeriods = mergeCloseGaps(splitPeriods);
    Serial.printf("[Optimizer]   Constraints: Merged close gaps -> %d period(s)\n", mergedPeriods.size());
    
    // Step 3: Filter out periods shorter than min_period_hours
    auto filteredPeriods = filterShortPeriods(mergedPeriods);
    Serial.printf("[Optimizer]   Constraints: Filtered short periods -> %d period(s)\n", filteredPeriods.size());
    
    return filteredPeriods;
}

// Split periods longer than max_period_hours into smaller chunks
std::vector<Period> Optimizer::splitLongPeriods(const std::vector<Period>& periods) {
    std::vector<Period> result;
    
    for (const auto& period : periods) {
        if (_maxPeriodHours <= 0 || period.duration_hours <= _maxPeriodHours) {
            // No split needed
            result.push_back(period);
        } else {
            // Split into chunks of max_period_hours
            int numChunks = (int)ceil(period.duration_hours / _maxPeriodHours);
            time_t chunkDuration = (period.end - period.start) / numChunks;
            
            for (int i = 0; i < numChunks; i++) {
                Period chunk = period;
                chunk.start = period.start + (i * chunkDuration);
                chunk.end = (i == numChunks - 1) ? period.end : period.start + ((i + 1) * chunkDuration);
                chunk.duration_hours = (chunk.end - chunk.start) / 3600.0;
                result.push_back(chunk);
            }
            
            Serial.printf("[Optimizer]     Split %.1fh period into %d chunks\n", 
                          period.duration_hours, numChunks);
        }
    }
    
    return result;
}

// Merge periods if gap between them is smaller than min_gap_hours
std::vector<Period> Optimizer::mergeCloseGaps(const std::vector<Period>& periods) {
    if (periods.size() <= 1 || _minGapHours <= 0) {
        return periods;
    }
    
    // Sort by start time
    std::vector<Period> sorted = periods;
    std::sort(sorted.begin(), sorted.end(),
        [](const Period& a, const Period& b) {
            return a.start < b.start;
        });
    
    std::vector<Period> result;
    Period current = sorted[0];
    
    for (size_t i = 1; i < sorted.size(); i++) {
        time_t gap = sorted[i].start - current.end;
        float gapHours = gap / 3600.0;
        
        if (gapHours < _minGapHours) {
            // Merge: extend current period to include gap and next period
            current.end = sorted[i].end;
            current.duration_hours = (current.end - current.start) / 3600.0;
            // Average price weighted by original durations
            float totalDuration = current.duration_hours + sorted[i].duration_hours;
            current.avg_price = (current.avg_price * current.duration_hours + 
                                sorted[i].avg_price * sorted[i].duration_hours) / totalDuration;
            
            Serial.printf("[Optimizer]     Merged periods (gap %.1fh < %.1fh min)\n", 
                          gapHours, _minGapHours);
        } else {
            // Gap is sufficient, save current and start new
            result.push_back(current);
            current = sorted[i];
        }
    }
    
    // Add last period
    result.push_back(current);
    
    return result;
}

// Filter out periods shorter than min_period_hours
std::vector<Period> Optimizer::filterShortPeriods(const std::vector<Period>& periods) {
    if (_minPeriodHours <= 0) {
        return periods;
    }
    
    std::vector<Period> result;
    int filtered = 0;
    
    for (const auto& period : periods) {
        if (period.duration_hours >= _minPeriodHours) {
            result.push_back(period);
        } else {
            filtered++;
            Serial.printf("[Optimizer]     Filtered out %.1fh period (< %.1fh min)\n", 
                          period.duration_hours, _minPeriodHours);
        }
    }
    
    if (filtered > 0) {
        Serial.printf("[Optimizer]   Total filtered: %d period(s)\n", filtered);
    }
    
    return result;
}
