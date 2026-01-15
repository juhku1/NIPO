#include <stdio.h>
#include <time.h>
#include <stdlib.h>

int main() {
    // Set EET timezone same as ESP32
    setenv("TZ", "EET-2", 1);
    tzset();
    
    time_t now = time(nullptr);
    printf("Current time_t: %ld\n", now);
    
    struct tm* timeinfo = localtime(&now);
    char buf[100];
    strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S %Z", timeinfo);
    printf("Local time: %s\n", buf);
    
    // Calculate timezone offset manually
    time_t utc_now = mktime(gmtime(&now));
    time_t local_now = mktime(timeinfo);
    int offset_seconds = (int)difftime(local_now, utc_now);
    int offset_hours = offset_seconds / 3600;
    int offset_minutes = abs(offset_seconds % 3600) / 60;
    
    printf("UTC now: %ld\n", utc_now);
    printf("Local now: %ld\n", local_now);
    printf("Offset seconds: %d\n", offset_seconds);
    printf("Offset hours: %d\n", offset_hours);
    printf("Offset minutes: %d\n", offset_minutes);
    
    // Build timezone string: +02:00 or +03:00
    char tzOffset[7];
    snprintf(tzOffset, sizeof(tzOffset), "%+03d%02d", offset_hours, offset_minutes);
    printf("tzOffset: %s\n", tzOffset);
    
    // URL encoded format
    char tzFormatted[10];
    snprintf(tzFormatted, sizeof(tzFormatted), "%%2B%02d:%02d", 
             abs(offset_hours), offset_minutes);
    printf("tzFormatted (URL): %s\n", tzFormatted);
    
    // Readable format
    char tzReadable[10];
    snprintf(tzReadable, sizeof(tzReadable), "%+03d:%02d", 
             offset_hours, offset_minutes);
    printf("tzReadable: %s\n", tzReadable);
    
    // Test strftime %z for comparison
    char tzStrftime[10];
    strftime(tzStrftime, sizeof(tzStrftime), "%z", timeinfo);
    printf("strftime %%z: %s\n", tzStrftime);
    
    return 0;
}
