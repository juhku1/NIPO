import pandas as pd

# Lue CSV-tiedostot
telemetry = pd.read_csv('data-exports/telemetry_3d_20260122_213143.csv')
prices = pd.read_csv('data-exports/prices_3d_20260122_213143.csv')

# Muunna aikaleimat datetime-muotoon
telemetry['time'] = pd.to_datetime(telemetry['time'])
prices['time'] = pd.to_datetime(prices['time'])


# Poista aikavyöhyke, jos sellainen on
telemetry['time'] = telemetry['time'].dt.tz_localize(None)
prices['time'] = prices['time'].dt.tz_localize(None)

# Yhdistä aikaleiman mukaan (lähin hinta taaksepäin)
merged = pd.merge_asof(
    telemetry.sort_values('time'),
    prices.sort_values('time'),
    on='time',
    direction='backward'
)

# Tallenna yhdistetty data
merged.to_csv('data-exports/processed/telemetry_with_prices.csv', index=False)
print("Yhdistetty data tallennettu tiedostoon data-exports/processed/telemetry_with_prices.csv")
