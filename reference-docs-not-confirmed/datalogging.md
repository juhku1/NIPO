# Dataloggaus ja Historia

## Yleiskuvaus

Vilp_daemon tallentaa nyt automaattisesti kaikki tärkeät tiedot SQLite-tietokantaan (`vilp_history.db`) historiallista analyysia ja optimoinnin onnistumisen arviointia varten.

## Tallennetut tiedot

### 1. Hintatiedot (`price_data`)
- Nordpool-hinnat (€/MWh -> c/kWh)
- Aika ja päivämäärä jokaiselle hinnalle
- Haun aikaleima

**Käyttötarkoitus:**
- Hintojen kehityksen seuranta
- Optimoinnin tehokkuuden arviointi
- Kustannussäästöjen laskenta

### 2. Alennusjaksot (`reduction_periods`)
- Optimoidut alennusjaksot
- Alkamis- ja päättymisajat
- Jakson kesto ja keskihinta
- Tieto siitä, lähettiinkö laitteelle

**Käyttötarkoitus:**
- Optimointistrategian arviointi
- Toteutuneiden jaksojen seuranta
- Hinnoittelun ja jaksojen korrelaatio

### 3. Lämpötilat (`temperature_log`)
- Ulkolämpötila (tep8)
- Sisälämpötila (tep4)
- Lämmitysvesi (tep2)
- Jäähdytysvesi (tep3)
- Lämmönvaihdin (tep1)
- Lämpökäyrän setpoint (tep9)
- Sensorit E, F, G (tep5, tep6, tep7)

**Käyttötarkoitus:**
- Lämpötilan kehityksen seuranta
- Lämpökäyrän toimivuuden arviointi
- Ulko- ja sisälämpötilan korrelaatio

### 4. Laitteen teho ja tila (`device_status_log`)
- Hetkellinen teho prosentteina (pwr)
- Status-bitit (st1-st5)
- Toimintatila (mode)
- Puhallin (fan)
- Virhekoodit ja hälytykset

**Käyttötarkoitus:**
- Tehonkulutuksen seuranta
- Koneen kuormituksen analysointi
- Optimoinnin vaikutus tehoon

### 5. Laiteparametrit (`device_params_log`)
- Kaikki laiteparametrit (p0-p22 ym.)
- Aikaleima jokaiselle muutokselle

**Käyttötarkoitus:**
- Parametrimuutosten historia
- Asetusten vaikutus suorituskykyyn

### 6. Optimointiajot (`optimization_runs`)
- Jokaisen optimointiajon metadata
- Onnistuminen/epäonnistuminen
- Käytetyt asetukset
- Virheviestit

**Käyttötarkoitus:**
- Optimoinnin luotettavuuden seuranta
- Virheiden tunnistaminen ja korjaaminen

## Automaattinen datankeruu

### Daemon (daemon_main.py)
- Tallentaa hinnat jokaisella haulla
- Tallentaa optimoidut jaksot
- Kirjaa optimointiajot ja niiden tulokset
- Merkitsee, lähettiinkö jaksot laitteelle

### Web GUI (web_gui.py)
- Tallentaa lämpötilat joka kerta kun `/api/device/status` kutsutaan
- Tallentaa laitteen tehon ja tilan
- Päivittyy automaattisesti selaimen kyselyiden mukaan

## API-päätepisteet

### Historiatiedot

```
GET /api/history/temperatures?hours=24
```
Palauttaa lämpötilahistorian viimeiseltä N tunnilta.

```
GET /api/history/power?hours=24
```
Palauttaa tehohistorian viimeiseltä N tunnilta.

```
GET /api/history/periods?days=7
```
Palauttaa alennusjaksojen historian viimeiseltä N päivältä.

```
GET /api/history/statistics?days=7
```
Palauttaa tilastotietoja viimeiseltä N päivältä:
- Lämpötilat (ka, min, max)
- Teho (ka, max)
- Hinnat (ka, min, max)
- Optimointiajot (määrä, onnistumisprosentti)

## Web-käyttöliittymä

Uusi **Historia**-sivu (`/history`) näyttää:

1. **Tilastot** (7 päivää)
   - Lämpötilojen keskiarvot ja ääriarvot
   - Tehon keskiarvo ja maksimi
   - Hintatiedot
   - Optimointien onnistumisprosentti

2. **Lämpötilahistoria** (Chart.js-kaavio)
   - Ulkolämpötila
   - Sisälämpötila
   - Lämmitysvesi
   - Lämpökäyrän setpoint
   - Valittavissa: 6h, 12h, 24h, 48h, 7pv

3. **Tehohistoria** (Chart.js-kaavio)
   - Laitteen teho prosentteina
   - Valittavissa: 6h, 12h, 24h, 48h, 7pv

4. **Alennusjaksojen historia** (taulukko)
   - Luontiaika
   - Päivä, alku, loppu
   - Kesto ja keskihinta
   - Lähettiinkö laitteelle
   - Valittavissa: 3pv, 7pv, 14pv, 30pv

## Tietokannan rakenne

### SQLite-tietokanta: `vilp_history.db`

**Taulukot:**
- `price_data` - Hintatiedot
- `reduction_periods` - Alennusjaksot
- `temperature_log` - Lämpötilat
- `device_status_log` - Teho ja tila
- `device_params_log` - Laiteparametrit
- `optimization_runs` - Optimointiajot

**Indeksit:**
- Ajallinen haku optimoitu
- Päivämääräperusteinen haku nopea

## Käyttöesimerkit

### Python-koodista

```python
from data_logger import get_logger

# Hae logger-instanssi
logger = get_logger()

# Tallenna hinnat
logger.log_prices(prices_by_day)

# Tallenna lämpötilat
logger.log_temperatures({
    'tep8': 5.5,  # Ulko
    'tep4': 21.0, # Sisä
    'tep2': 35.0, # Lämmitysvesi
    'tep9': 33.0  # Lämpökäyrä
})

# Tallenna teho
logger.log_device_status({
    'pwr': 45.5,
    'st1': '1',
    'st2': '0'
})

# Hae historia
temp_history = logger.get_temperature_history(hours=24)
power_history = logger.get_power_history(hours=24)
stats = logger.get_statistics(days=7)
```

### Selaimesta

1. Avaa `http://localhost:5000/history`
2. Tarkastele kaavioita ja tilastoja
3. Vaihda aikaväliä pudotusvalikoista
4. Data päivittyy automaattisesti 5 minuutin välein

## Ylläpito

### Tietokannan koko

Tietokanta kasvaa ajan myötä. Keskimääräinen kasvu:
- ~1 MB / viikko (normaali käyttö)
- ~50 MB / vuosi

### Vanhan datan poisto (tulevaisuudessa)

Voit lisätä skriptin, joka poistaa vanhaa dataa:

```python
import sqlite3
from datetime import datetime, timedelta

conn = sqlite3.connect('vilp_history.db')
cursor = conn.cursor()

# Poista yli 90 päivää vanha data
cutoff = (datetime.now() - timedelta(days=90)).isoformat()

cursor.execute("DELETE FROM temperature_log WHERE timestamp < ?", (cutoff,))
cursor.execute("DELETE FROM device_status_log WHERE timestamp < ?", (cutoff,))
cursor.execute("DELETE FROM price_data WHERE fetched_at < ?", (cutoff,))

conn.commit()
conn.close()
```

## Tulevat kehityskohteet

- [ ] Automaattinen vanhan datan arkistointi
- [ ] Energiankulutuksen laskenta tehosta
- [ ] COP-luvun (lämpökerroin) laskenta
- [ ] Kustannussäästöjen raportointi
- [ ] Vertailu ilman optimointia vs. optimoinnin kanssa
- [ ] Viikko- ja kuukausiraportit
- [ ] CSV/Excel-vienti analyysiä varten
- [ ] Hälytykset poikkeavista arvoista

## Tietoturva

- Tietokanta on paikallinen (ei pilvipalvelua)
- Ei henkilökohtaisia tietoja
- Vain tekniset mittausarvot
- Sijaitsee samassa hakemistossa kuin ohjelma
- Varmuuskopioi säännöllisesti: `cp vilp_history.db vilp_history.db.backup`
