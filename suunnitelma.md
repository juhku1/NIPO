# Ennakoivan optimoinnin suunnitelma

## Yhteenveto

Nykyinen optimointijärjestelmä löytää kalleimmat ajanjaksot ja asettaa lämmönalennukset niihin. Ongelma on, että lämmitysjaksot optimoidun jakson sisällä voivat osua juuri kalleimpiin hintapiikkeihin, koska lämmönpudotusvaihe (1-1.5h jakson alussa) kuluu jo ennen piikkiä.

**Ratkaisu:** Siirretään optimoidun jakson alkua niin, että lämmönpudotusvaihe osuu kalleimpaan hintapiikkiin. Näin lämpöpumppu ei käy kallimpana hetkenä.

---

## 1. Ongelma tarkemmin

### Nykyinen toiminta

```
Optimoitu jakso: 17:00-19:30 (2.5h, keskihinta 22 c/kWh)

Hinnat 30min sloteissa:
17:00 = 18 c/kWh
17:30 = 20 c/kWh  
18:00 = 28 c/kWh  ← KALLEIN PIIKKI!
18:30 = 24 c/kWh
19:00 = 20 c/kWh

Mitä tapahtuu:
17:00 → Jakso alkaa, setpoint laskee (timer käynnistyy)
17:00-18:00 → Lämmönpudotusvaihe (varaaja jäähtyy, pumppu ei käy) ✓
18:00 → Varaaja saavuttaa setpointin → PUMPPU KÄYNNISTYY
18:00-19:00 → Lämmitys 28 c/kWh ✗✗✗ KALLEIN HETKI!
19:00-19:30 → Lämmitys 20 c/kWh

Ongelma: Lämmitys osuu juuri kalleimpaan piikkiin (18:00)
```

### Optimoitu toiminta

```
Siirretty jakso: 17:30-20:00 (2.5h, SAMA kesto)

17:30 → Jakso alkaa, setpoint laskee
17:30-18:30 → Lämmönpudotusvaihe (1h)
  18:00 sisältyy tähän → 28 c/kWh VÄLTETTY! ✓✓✓
18:30 → Varaaja saavuttaa setpointin → pumppu käynnistyy
18:30-20:00 → Lämmitys 24→20→16 c/kWh (halvemmat hinnat)

Tulos: Kallein piikki (28 c/kWh) vältettiin kokonaan!
Säästö: ~1-2 kW × 0.5h × 8 c/kWh erotus = 0.08-0.16€ per jakso
```

---

## 2. Lämmönpudotusvaiheen mallinnus

### 2.1 Mitä on lämmönpudotusvaihe?

Aika jakson alusta siihen kun lämpöpumppu käynnistyy ensimmäisen kerran.

**Vaikuttavat tekijät:**
1. **Ulkolämpötila (tep8)**: Kylmempi → nopeampi jäähtyminen
2. **Varaajan lämpötila jakson alussa (tep3)**
3. **Setpointin alennus (p20 offset)**: Suurempi alennus → pidempi pudotusaika
4. **Talon kulutus**: Riippuu ajasta, asukasmäärästä, ulkolämpötilasta

### 2.2 Alustava malli

```
pudotusaika_h = base_time + outdoor_factor + storage_factor

Ulkolämpötilan vaikutus:
tep8 >= -5°C  → base 1.5h
tep8 = -10°C  → base 1.2h
tep8 = -15°C  → base 0.9h
tep8 = -20°C  → base 0.7h
tep8 = -25°C  → base 0.5h
tep8 < -30°C  → base 0.4h

Varaajan lämpötilan vaikutus:
tep3 > 50°C  → +0.2h
tep3 > 45°C  → +0.1h
tep3 > 40°C  → +0.0h
tep3 <= 40°C → -0.1h

Esimerkki:
tep8 = -15°C, tep3 = 48°C
→ pudotusaika = 0.9h + 0.1h = 1.0h
```

### 2.3 Datan kerääminen mallin parantamiseksi

**Jokaisen optimoidun jakson alkaessa:**
```json
{
  "period_start": "2026-01-23T17:00:00",
  "period_end": "2026-01-23T19:30:00",
  "outdoor_temp": -15.2,
  "storage_temp_start": 48.5,
  "setpoint_offset": -1.0,
  "first_heating_start": "2026-01-23T18:05:00",
  "cooldown_duration_h": 1.08,
  "price_slots": [
    {"time": "17:00", "price": 18.2},
    {"time": "17:30", "price": 20.1},
    {"time": "18:00", "price": 28.4},
    {"time": "18:30", "price": 24.3},
    {"time": "19:00", "price": 20.0}
  ]
}
```

**Analysointi:**
- Kerätään dataa 1-2 viikkoa
- Regressioanalyysi: pudotusaika vs. ulkolämpötila, varaajan temp
- Päivitetään malli automaattisesti

---

## 3. Jakson sisäinen optimointi

### 3.1 Algoritmi: Kallein piikin tunnistus

```
FUNKTIO optimoi_jakson_ajoitus(period, price_slots):
  
  1. Etsi kallein 30min slot jakson sisältä:
     peak_slot = MAX(price_slots)
     peak_time = peak_slot.timestamp
     peak_price = peak_slot.price
  
  2. Laske lämmönpudotusaika:
     cooldown_h = laske_pudotusaika(outdoor_temp, storage_temp)
  
  3. Laske optimaalinen jakson alku:
     optimal_start = peak_time - cooldown_h
  
  4. Tarkista rajoitteet:
     IF optimal_start < period.original_start - max_shift:
       optimal_start = period.original_start - max_shift
     
     IF optimal_start > period.original_start + max_shift:
       optimal_start = period.original_start + max_shift
     
     IF konflikti muiden jaksojen kanssa:
       optimal_start = etsi_lähin_vapaa_aika()
  
  5. Säilytä jakson kesto:
     period_duration = period.original_end - period.original_start
     optimal_end = optimal_start + period_duration
  
  6. Palauta:
     RETURN {
       start: optimal_start,
       end: optimal_end,
       peak_avoided: (peak_time sisältyy lämmönpudotusvaiheeseen),
       estimated_saving: laske_säästö()
     }
```

### 3.2 Esimerkki laskelmasta

```
Alkuperäinen jakso: 17:00-19:30 (2.5h)
Kallein slot: 18:00 (28.4 c/kWh)
Pudotusaika: 1.0h
Optimaalinen alku: 18:00 - 1.0h = 17:00

→ EI MUUTOSTA (jakso jo optimaalinen)

TAI jos pudotusaika 1.5h:
Optimaalinen alku: 18:00 - 1.5h = 16:30
Uusi jakso: 16:30-19:00 (2.5h)
Pudotusvaihe: 16:30-18:00 → piikki 18:00 vältetty ✓
```

---

## 4. Rajoitteet ja reunaehdot

### 4.1 Jaksojen siirtäminen

**Sallittu siirto:**
- Max ±2h alkuperäisestä ajasta
- Ei päällekkäisyyksiä muiden optimoitujen jaksojen kanssa
- Ei vuorokauden rajojen yli (00:00)

**Prioriteetit konfliktissa:**
- Suurin säästöpotentiaali voittaa
- Jos yhtä suuret → aikaisempi jakso voittaa

### 4.2 Jaksojen määrä ja kesto

- Kokonais-optimointiaika säilyy samana (esim. 6h/vrk)
- Jaksojen määrä pysyy samana (max 4 jaksoa/vrk)
- Yksittäisen jakson min kesto: 0.5h
- Yksittäisen jakson max kesto: 8.0h

### 4.3 Erikoistapaukset

**Useampi piikki jaksossa:**
- Ensi vaiheessa: Optimoi vain KALLEIN piikki
- Tulevaisuus: Yritä optimoida useampi piikki

**Lämmönpudotusaika > jakson kesto:**
- Hyväksy että optimointi ei onnistu täydellisesti
- Raportoi: "Jakso liian lyhyt täydelliseen optimointiin"

**Ei dataa pudotusajasta:**
- Käytä oletusmalli (1.0h keskimäärin)
- Kerää dataa aktiivisesti

---

## 5. Toteutus vaiheittain

### Vaihe 1: Datan keräys (1-2 viikkoa)

**Tavoite:** Ymmärrä lämmönpudotusvaiheen käyttäytyminen

**Toteutus:**
- Lisää main.cpp:hen logiikka joka tunnistaa jakson alun
- Kirjaa ylös: outdoor_temp, storage_temp, offset, timer_start
- Seuraa pwr-arvoa → ensimmäinen >0 hetki
- Tallenna data tiedostoon tai lähetä Cloudflare Workeriin

**Tiedot:**
```cpp
struct CooldownEvent {
    time_t period_start;
    float outdoor_temp;
    float storage_temp;
    float offset;
    time_t first_heating;
    float cooldown_duration_h;
};
```

### Vaihe 2: Mallinnus (viikko 2)

**Tavoite:** Luo regressiomalli pudotusajan ennustamiseksi

**Toteutus:**
- Analysoi kerätty data
- Luo funktio: `float estimate_cooldown_time(float outdoor, float storage)`
- Testaa mallin tarkkuus

### Vaihe 3: Jakson sisäinen analyysi (viikko 3)

**Tavoite:** Tunnista kallein piikki jakson sisällä

**Toteutus:**
- Muokkaa Optimizer.cpp: `analyzePeriodPeaks()`
- Lisää hintaslottien analyysi jakson sisällä
- Palauta kallein slot per jakso

### Vaihe 4: Siirtoalgoritmi (viikko 3-4)

**Tavoite:** Siirrä jaksoja optimaalisesti

**Toteutus:**
- Uusi funktio: `shiftPeriodForPeakAvoidance()`
- Tarkista rajoitteet
- Validoi ettei päällekkäisyyksiä

### Vaihe 5: Raportointi (viikko 4)

**Tavoite:** Näytä käyttäjälle optimoinnin tulos

**Toteutus:**
- Lisää Cloudflare Worker API: `/api/optimization-report`
- Näytä:
  - Alkuperäinen jakso vs. optimoitu jakso
  - Kallein piikki ja osuiko lämmitys siihen
  - Arvioitu säästö
  - Pudotusaika

### Vaihe 6: Testaus ja hienosäätö (viikko 5-6)

**Testaus:**
- Seuraa todellisia säästöjä
- Vertaa ennusteita toteutuneisiin
- Hienosäädä malli

---

## 6. Raportointi

### 6.1 Päivittäinen raportti

```
📊 Optimointiraportti - 23.1.2026

════════════════════════════════════════════
Jakso 1: 17:00-19:30 → SIIRRETTY 17:30-20:00
════════════════════════════════════════════
Kallein slot:      18:00 (28.4 c/kWh)
Lämmityksen alku:  18:35
✓ OK: Lämmitys vältti kalleimman slotin
Pudotusaika:       1.08h (ennuste 1.0h)
Ulkolämpötila:     -15.2°C
Varaaja (alku):    48.5°C
Arvioitu säästö:   0.14€

════════════════════════════════════════════
Jakso 2: 22:00-23:30 → EI SIIRRETTY
════════════════════════════════════════════
Kallein slot:      22:30 (24.1 c/kWh)
Lämmityksen alku:  23:52
⚠️ VAROITUS: Lämmitys osui kalleimpaan slottiin!
Pudotusaika:       1.87h (ennuste 1.5h)
Ulkolämpötila:     -18.5°C
Varaaja (alku):    42.1°C
Menetys:           ~0.06€

════════════════════════════════════════════
Yhteenveto
════════════════════════════════════════════
Optimoituja jaksoja: 4
Onnistuneet:         3 (75%)
Epäonnistuneet:      1 (25%)
Kokonaissäästö:      0.32€
Mallin tarkkuus:     ±0.2h (92%)
```

### 6.2 Viikkoraportti

```
📈 Viikkoraportti 20-26.1.2026

Keskimääräiset pudotusajat ulkolämpötilan mukaan:
  -5°C:  1.62h ± 0.18h
 -10°C:  1.28h ± 0.15h
 -15°C:  0.94h ± 0.12h
 -20°C:  0.71h ± 0.09h
 -25°C:  0.58h ± 0.08h

Optimoinnin onnistumisprosentti: 78%
Kokonaissäästö viikolla: 2.14€
Paras jakso: Ti 18:00, säästö 0.24€
Huonoin jakso: Pe 12:00, lämmitys osui piikkiin

Mallin parantaminen:
→ Pudotusajan ennuste parantunut 12% viikossa
→ Kerätty 47 uutta datapistettä
```

---

## 7. Tekniset yksityiskohdat

### 7.1 Muutettavat tiedostot

**Optimizer.h:**
```cpp
// Uudet rakenteet
struct PeakInfo {
    time_t timestamp;
    float price;
    int slot_index;
};

struct CooldownModel {
    float base_time_h;
    float outdoor_factor;
    float storage_factor;
};

// Uudet funktiot
PeakInfo findPeakInPeriod(const Period& period, const std::vector<PriceSlot>& slots);
float estimateCooldownTime(float outdoor_temp, float storage_temp, const CooldownModel& model);
Period shiftPeriodForPeak(const Period& original, const PeakInfo& peak, float cooldown_h);
bool validatePeriodShift(const Period& shifted, const std::vector<Period>& all_periods);
```

**Optimizer.cpp:**
```cpp
Period Optimizer::shiftPeriodForPeak(const Period& original, 
                                      const PeakInfo& peak, 
                                      float cooldown_h) {
    Period shifted = original;
    
    // Laske optimaalinen alku
    time_t optimal_start = peak.timestamp - (cooldown_h * 3600);
    
    // Rajoita siirtoa
    time_t max_shift = 2 * 3600; // 2h
    if (abs(optimal_start - original.start) > max_shift) {
        if (optimal_start < original.start) {
            optimal_start = original.start - max_shift;
        } else {
            optimal_start = original.start + max_shift;
        }
    }
    
    // Säilytä kesto
    time_t duration = original.end - original.start;
    shifted.start = optimal_start;
    shifted.end = optimal_start + duration;
    
    return shifted;
}
```

**main.cpp:**
```cpp
// Lisää datan keräys
struct OptimizationEvent {
    time_t period_start;
    float outdoor_temp;
    float storage_temp;
    time_t first_heating;
    // ... muut kentät
};

std::vector<OptimizationEvent> events;

// Loop:ssa
void loop() {
    static bool period_active = false;
    static time_t period_start_time = 0;
    
    // Tunnista jakson alku
    if (isTimerActive() && !period_active) {
        period_active = true;
        period_start_time = now();
        // Tallenna lähtötiedot
    }
    
    // Tunnista lämmityksen alku
    if (period_active && pwr > 0 && !heating_started) {
        heating_started = true;
        // Tallenna pudotusaika
        float cooldown_h = (now() - period_start_time) / 3600.0;
        // Tallenna event
    }
}
```

### 7.2 Konfiguroitavat parametrit

```cpp
// Optimizer.h
struct PeakAvoidanceConfig {
    bool enabled = true;
    float max_shift_hours = 2.0;
    float min_cooldown_hours = 0.3;
    float max_cooldown_hours = 3.0;
    bool collect_training_data = true;
    String training_data_endpoint = "/api/cooldown-events";
};
```

---

## 8. Mittarit ja tavoitteet

### 8.1 Onnistumisen kriteerit

1. **Pudotusajan ennustetarkkuus:** ±15 min (±0.25h)
2. **Piikin välttäminen:** >70% jaksoista
3. **Säästö:** 0.05-0.20€ per jakso
4. **Viikottainen säästö:** 1.5-3.0€
5. **Kuukausittainen säästö:** 6-12€

### 8.2 Seurattavat metriikat

- Pudotusajan keskiarvo per ulkolämpötila
- Pudotusajan varianssi
- Piikin välttämisprosentti
- Kokonaissäästö
- Mallin virhe (ennuste vs. toteuma)
- Optimoitujen jaksojen määrä
- Epäonnistuneiden siirtojen syyt

---

## 9. Riskit ja haasteet

### 9.1 Riskit

1. **Pudotusaika vaihtelee liikaa:** Malli ei ole tarpeeksi tarkka
   - Ratkaisu: Kerää enemmän dataa, lisää muuttujia malliin

2. **Jaksoja ei voi siirtää:** Liian tiukat rajoitteet
   - Ratkaisu: Salli suurempi siirto tai hyväksy epätäydellinen optimointi

3. **Optimointi aiheuttaa päällekkäisyyksiä:** Konflikteja muiden jaksojen kanssa
   - Ratkaisu: Prioriteettijärjestys, anna suurimman säästön voittaa

4. **Varaaja tyhjenee liikaa:** Lämmönpudotus kestää liian kauan
   - Ratkaisu: Turvaraja varaajan lämpötilalle (esim. min 35°C)

### 9.2 Haasteet

- Datan kerääminen vie aikaa (1-2 viikkoa)
- Mallinnuksen monimutkaisuus
- ESP32:n muistin ja prosessointitehon rajoitukset
- Cloudflare Workerin kanssa kommunikointi

---

## 10. Tulevaisuuden kehitys

### 10.1 Vaihe 2: Useamman piikin optimointi

- Optimoi 2-3 kalleinta piikkiä per jakso
- Jakson sisäisiä "mikrotaukoja"?

### 10.2 Vaihe 3: Koneoppiminen

- LSTM-malli pudotusajan ennustamiseen
- Ota huomioon viikonpäivä, kellonaika, asukasmäärä

### 10.3 Vaihe 4: Varaajan lämpötilan dynaaminen ohjaus

- Ei vain offsetti, vaan koko lämpökäyrän muokkaus
- Varaajan "eslataus" ennen halpaa jaksoa

---

## 11. Aikataulu

| Viikko | Tehtävä | Status |
|--------|---------|--------|
| 1 | Datan keräyksen toteutus | Suunniteltu |
| 2 | Datan analysointi ja mallinnus | Suunniteltu |
| 3 | Jakson sisäinen analyysi | Suunniteltu |
| 4 | Siirtoalgoritmi | Suunniteltu |
| 5 | Raportointi | Suunniteltu |
| 6 | Testaus ja hienosäätö | Suunniteltu |
| 7-8 | Tuotantokäyttö ja seuranta | Suunniteltu |

---

## 12. Yhteenveto

Ennakoiva optimointi parantaa nykyistä järjestelmää siirtämällä optimoituja jaksoja niin, että lämmönpudotusvaihe osuu kalleimpaan hintapiikkiin. Tämä estää lämpöpumppua käynnistymästä kalleimpana hetkenä ja säästää 0.05-0.20€ per jakso.

**Avain onnistumiseen:**
1. Tarkka pudotusajan mallinnus (data-driven)
2. Luotettava piikin tunnistus
3. Älykäs jaksojen siirto (rajoitteiden sisällä)
4. Jatkuva oppiminen ja mallin parantaminen

**Odotettu hyöty:**
- Viikottainen säästö: 1.5-3.0€
- Kuukausittainen säästö: 6-12€
- Vuosisäästö: 72-144€

**Aloitetaan vaiheesta 1:** Datan keräys.

---

## 13. Cooldown-analyysi API (Toteutettu)

### 13.1 Yleiskuvaus

Cooldown-analyysipäätepisteellä voidaan hakea historiallista dataa lämmönpudotusvaiheiden kestosta, ulkolämpötiloista ja varaajan käyttäytymisestä. Tämä data on välttämätöntä vaiheessa 2 tarvittavan ennustemallin rakentamiseksi.

### 13.2 API-osoite

**Production URL:**
```
https://nipo.juhku1.workers.dev/api/cooldown-analysis
```

### 13.3 Parametrit

**Query-parametrit (optionaaliset):**
- `date` (YYYY-MM-DD): Palauta tietyn päivän cooldown-tapahtumat
- `limit` (numero): Maksimimäärä tapahtumia (oletus: 50)

**Esimerkit:**
```bash
# Viimeisimmät 50 tapahtumaa
https://nipo.juhku1.workers.dev/api/cooldown-analysis

# Tietyn päivän tapahtumat
https://nipo.juhku1.workers.dev/api/cooldown-analysis?date=2026-01-20

# Viimeisimmät 100 tapahtumaa
https://nipo.juhku1.workers.dev/api/cooldown-analysis?limit=100

# Yhdistelmä
https://nipo.juhku1.workers.dev/api/cooldown-analysis?date=2026-01-20&limit=10
```

### 13.4 Vastauksen rakenne

**JSON-muoto:**
```json
{
  "data": [
    {
      "cooldown_start": "2026-01-23T17:00:00.000Z",
      "period_end": "2026-01-23T19:30:00.000Z",
      "period_avg_price": 22.5,
      "setpoint_before": 60.0,
      "setpoint_after": 59.0,
      "setpoint_drop": -1.0,
      "pwr_before": 0,
      "pwr_after": 0,
      "outdoor_temp_start": -15.2,
      "storage_temp_start": 48.5,
      "cooldown_end": "2026-01-23T18:05:00.000Z",
      "pwr_restart_initial": 35,
      "pwr_restart_5min": 68,
      "storage_temp_end": 44.2,
      "storage_temp_drop": -4.3,
      "outdoor_temp_end": -15.8,
      "cooldown_duration_min": 65
    }
  ],
  "count": 1
}
```

### 13.5 Palautetut kentät

#### Jakson tiedot
- `cooldown_start`: Optimoidun jakson alkuaika (ISO 8601)
- `period_end`: Optimoidun jakson loppuaika (ISO 8601)
- `period_avg_price`: Jakson keskihinta (c/kWh)

#### Ennen cooldownia (5 min ennen jakson alkua)
- `setpoint_before`: Setpoint ennen jaksoa (°C)
- `pwr_before`: Kompressorin teho ennen jaksoa (%)
- `outdoor_temp_start`: Ulkolämpötila cooldownin alussa (°C)
- `storage_temp_start`: Varaajan lämpötila cooldownin alussa (°C)

#### Cooldownin alku (2 min jakson alun jälkeen)
- `setpoint_after`: Setpoint jakson aikana (°C)
- `pwr_after`: Kompressorin teho (pitäisi olla 0%)
- `setpoint_drop`: Setpointin pudotus (°C, negatiivinen arvo)

#### Cooldownin loppu (ensimmäinen lämmitys)
- `cooldown_end`: Aika jolloin kompressori käynnistyi (ISO 8601)
- `pwr_restart_initial`: Teho heti käynnistyksen jälkeen (%)
- `storage_temp_end`: Varaajan lämpötila cooldownin lopussa (°C)
- `outdoor_temp_end`: Ulkolämpötila cooldownin lopussa (°C)

#### 5 min käynnistyksen jälkeen
- `pwr_restart_5min`: Kompressorin teho 5 min käynnistyksen jälkeen (%)

#### Lasketut metriikat
- `storage_temp_drop`: Varaajan lämpötilan muutos (°C, negatiivinen)
- `cooldown_duration_min`: Cooldownin kesto (minuutit)

### 13.6 Käyttöesimerkit

#### cURL
```bash
# Perus haku
curl "https://nipo.juhku1.workers.dev/api/cooldown-analysis"

# Tietty päivä
curl "https://nipo.juhku1.workers.dev/api/cooldown-analysis?date=2026-01-20"

# Rajoitettu määrä
curl "https://nipo.juhku1.workers.dev/api/cooldown-analysis?limit=100"
```

#### PowerShell
```powershell
# Perus haku
$response = Invoke-RestMethod -Uri "https://nipo.juhku1.workers.dev/api/cooldown-analysis"
$response.data | Format-Table

# Tietty päivä
$date = "2026-01-20"
$response = Invoke-RestMethod -Uri "https://nipo.juhku1.workers.dev/api/cooldown-analysis?date=$date"
$response.data | Format-Table cooldown_start, outdoor_temp_start, cooldown_duration_min

# Analysoi keskiarvo ulkolämpötilan mukaan
$data = $response.data | Group-Object { [Math]::Floor($_.outdoor_temp_start / 5) * 5 }
$data | ForEach-Object {
    [PSCustomObject]@{
        TempRange = "$($_.Name)°C to $($_.Name + 5)°C"
        AvgCooldown = ($_.Group | Measure-Object cooldown_duration_min -Average).Average
        Count = $_.Count
    }
} | Format-Table
```

#### Python
```python
import requests
import pandas as pd
from datetime import datetime, timedelta

# Hae data
url = "https://nipo.juhku1.workers.dev/api/cooldown-analysis"
params = {"limit": 200}
response = requests.get(url, params=params)
data = response.json()["data"]

# Luo DataFrame
df = pd.DataFrame(data)

# Analysoi ulkolämpötilan vaikutus
temp_bins = [-30, -25, -20, -15, -10, -5, 0]
df['temp_bin'] = pd.cut(df['outdoor_temp_start'], bins=temp_bins)

analysis = df.groupby('temp_bin').agg({
    'cooldown_duration_min': ['mean', 'std', 'count'],
    'storage_temp_drop': 'mean'
})

print(analysis)

# Luo regressiomalli
from sklearn.linear_model import LinearRegression

X = df[['outdoor_temp_start', 'storage_temp_start', 'setpoint_drop']]
y = df['cooldown_duration_min']

model = LinearRegression()
model.fit(X, y)

print(f"Coefficients: outdoor={model.coef_[0]:.3f}, storage={model.coef_[1]:.3f}, offset={model.coef_[2]:.3f}")
print(f"R² score: {model.score(X, y):.3f}")
```

### 13.7 Datan käyttö mallinnuksessa

**Vaihe 1: Kerää dataa**
```bash
# Hae viimeisen viikon data
curl "https://nipo.juhku1.workers.dev/api/cooldown-analysis?limit=500" > cooldown_data.json
```

**Vaihe 2: Analysoi korrelaatiot**
- Ulkolämpötila vs. cooldown-kesto
- Varaajan alkutemp vs. cooldown-kesto
- Setpoint-pudotus vs. cooldown-kesto
- Storage temp drop vs. outdoor temp

**Vaihe 3: Rakenna ennustemalli**
```python
def estimate_cooldown_minutes(outdoor_temp, storage_temp, setpoint_drop):
    """
    Ennustaa cooldown-ajan perustuen historialliseen dataan.
    
    Args:
        outdoor_temp: Ulkolämpötila (°C)
        storage_temp: Varaajan lämpötila (°C)
        setpoint_drop: Setpointin pudotus (°C, negatiivinen)
    
    Returns:
        Arvioitu cooldown-aika (minuutit)
    """
    # Placeholder - päivitetään oikea malli kun dataa on kerätty
    base_time = 60  # 60 min perusaika
    
    # Ulkolämpötilan vaikutus (kylmempi = nopeampi)
    outdoor_factor = (0 - outdoor_temp) * -2  # -15°C → +30 min
    
    # Varaajan lämpötilan vaikutus (lämpimämpi = hitaampi)
    storage_factor = (storage_temp - 45) * 2  # 50°C → +10 min
    
    # Setpoint-pudotuksen vaikutus (suurempi pudotus = pidempi)
    offset_factor = abs(setpoint_drop) * 20  # -1°C → +20 min
    
    return base_time + outdoor_factor + storage_factor + offset_factor
```

### 13.8 Virheenkäsittely

**Tyhjä vastaus:**
```json
{
  "data": [],
  "count": 0
}
```

**Virheellinen päivämäärä:**
- API palauttaa tyhjän datalistan
- Tarkista päivämäärän muoto: YYYY-MM-DD

**Puuttuvia kenttiä:**
- Kentät voivat olla `null` jos dataa ei ole saatavilla
- Tarkista `null`-arvot ennen käsittelyä

### 13.9 Toteutus

**Tiedosto:** `cloudflare-worker/worker.js`

**Implementaatio:**
- Yhdistää `schedules` ja `telemetry` -taulut
- Hakee 4 telemetria-snapshottia per optimoitu jakso:
  1. 5 min ennen jakson alkua
  2. 2 min jakson alun jälkeen
  3. Ensimmäinen lämmitys (pwr > 30)
  4. 5 min lämmityksen käynnistyksen jälkeen

**SQL-kyselyt:**
```sql
-- 1. Hae optimoidut jaksot
SELECT start, end, avg_price FROM schedules
WHERE date = ? OR date >= date('now', '-30 days')
ORDER BY start DESC LIMIT ?

-- 2. Hae arvot ennen cooldownia
SELECT tep9, pwr, tep8, tep3
FROM telemetry
WHERE timestamp BETWEEN (start - 300) AND (start - 60)
ORDER BY timestamp DESC LIMIT 1

-- 3. Hae arvot cooldownin alussa
SELECT tep9, pwr, tep8, tep3
FROM telemetry
WHERE timestamp BETWEEN (start + 60) AND (start + 300)
ORDER BY timestamp ASC LIMIT 1

-- 4. Hae cooldownin loppu
SELECT timestamp, pwr, tep8, tep3
FROM telemetry
WHERE timestamp > start AND pwr > 30
ORDER BY timestamp ASC LIMIT 1

-- 5. Hae teho 5 min käynnistyksen jälkeen
SELECT pwr FROM telemetry
WHERE timestamp BETWEEN (cooldown_end + 240) AND (cooldown_end + 360)
ORDER BY timestamp ASC LIMIT 1
```

### 13.10 Seuraavat askeleet

1. **Kerää dataa 1-2 viikkoa**
   - Kutsu API:a päivittäin tai viikoittain
   - Tallenna tulokset analysoitavaksi

2. **Analysoi tulokset**
   - Piirrä scatter plot: outdoor_temp vs cooldown_duration
   - Laske korrelaatiokertoimet
   - Tunnista poikkeavat arvot

3. **Rakenna ennustemalli**
   - Lineaarinen regressio alkuun
   - Testaa tarkkuus
   - Hienosäädä parametreja

4. **Integroi ESP32:een**
   - Lisää `estimate_cooldown_time()` funktio
   - Käytä mallista saatuja kertoimia
   - Testaa reaaliaikaisesti

---

## 14. Cooldown- ja Warmup-mallien hyödyntäminen optimoinnissa

### 14.1 Mitä mallit antavat meille?

Olemme keränneet dataa cooldown- ja warmup-jaksoista ja rakentaneet kaksi tärkeää matemaattista mallia:

**Cooldown-malli (Jäähtyminen):**
```
dT/dt = -k × (T_varaaja - T_ulko)

Missä:
- dT/dt = Lämpötilan laskun nopeus (°C/h)
- k = Lämpöhäviökerroin (tyypillisesti 0.015-0.025 per tunti)
- T_varaaja = Varaajan lämpötila (°C)
- T_ulko = Ulkolämpötila (°C)
```

**Warmup-malli (Lämmitys):**
```
dT/dt = P_lämmitys - k × (T_varaaja - T_ulko)

Missä:
- dT/dt = Lämmityksen nopeus (°C/h)
- P_lämmitys = Lämpöpumpun nettoteho varaajalle (°C/h)
- k = Sama lämpöhäviökerroin kuin cooldownissa
- (T_varaaja - T_ulko) = Lämpötilaero
```

**API-päätepiirteet:**
- `/warmup-raportti` - Näyttää lämmitysjaksot ja regression
- `/cooldown-raportti` - Näyttää jäähtymis jaksot ja regression

### 14.2 Konkreettiset säästöarviot

**Pienimmät parannukset (konservatiivinen):**
1. Lämmitysikkunan optimointi: **4-5€/vuosi**
2. Ennakoiva ylilämmitys: **30-40€/vuosi**
3. Yksittäisten piikkien väistö: **50-70€/vuosi**

**Yhteensä: 85-115€/vuosi**

**Realistiset parannukset (aktiivisella optimoinnilla):**
1. Lämmitysikkunan optimointi: **10-15€/vuosi**
2. Ennakoiva ylilämmitys: **60-80€/vuosi**
3. Piikkien väistö: **100-150€/vuosi**
4. Dynaaminen setpoint (lämmitä 47°C vs. 45°C halvalla): **20-30€/vuosi**

**Yhteensä: 190-275€/vuosi**

**Parhaat parannukset (täydellisellä ennustuksella):**
- Jos lisätään **sääennuste** (huomenna kylmä → lämmitä tänään enemmän)
- Jos lisätään **käyttötottumukset** (tiistaisin enemmän kulutusta)
- Jos lisätään **spot-hintaennusteet** (Nord Pool pattern recognition)

**Yhteensä: 300-400€/vuosi**

---

### 14.3 Koneoppiminen ja AI - Kannattaako?

**KYLLÄ, mutta vaiheittain!**

#### Vaihe 1: Yksinkertainen ML (SUOSITUS - Aloita tästä)

**Lineaarinen regressio tai Random Forest:**
- Yksinkertainen toteuttaa (Python + scikit-learn)
- Toimii pienelläkin datamäärällä (50-100 näytettä)
- Helppo ymmärtää ja debugata
- Ennusta cooldown/warmup aikoja tarkemmin

**Esimerkki:**
```python
from sklearn.ensemble import RandomForestRegressor

# Kerää dataa
X = [[outdoor_temp, storage_temp, setpoint_drop], ...]
y = [cooldown_minutes, ...]

# Treenaa malli
model = RandomForestRegressor(n_estimators=100)
model.fit(X, y)

# Ennusta
prediction = model.predict([[-20, 45, -1.5]])
```

#### Vaihe 2: Virheanalyysi (1-2kk kuluttua)

**Analysoi menneitä optimointipäätöksiä:**
- Milloin lämmitys osui piikkiin (virhe!)
- Milloin missattiin halpa ikkuna (virhe!)
- Opi patterneista: "Keskiviikkoisin klo 12 aina piikki"

**API:**
```
POST /api/log-optimization-error
GET /api/optimization-insights?days=7
```

#### Vaihe 3: LSTM/Transformer (6+ kk kuluttua)

**Syvä oppiminen:**
- Vaatii PALJON dataa (≥1 vuosi)
- Monimutkainen toteuttaa
- Ennustaa hintapiikkejä ja käyttötottumuksia
- **Vasta kun Vaihe 1 ja 2 toimivat hyvin!**

---

### 14.4 Tarvittavat toteutukset

**API (Cloudflare Worker):**
1. `GET /api/optimization-models` - Palauttaa k-kertoimet
2. `POST /api/simulate-optimization` - Simuloi optimointipäätöstä
3. `POST /api/log-optimization-error` - Logaa virheet
4. `GET /api/optimization-insights` - Analyysi virheistä

**ESP32 (Optimizer.cpp):**
1. `estimateCooldownTime()` - Laske jäähtymisaika
2. `estimateHeatingTime()` - Laske lämmitysaika
3. `calculateOptimalSetpoint()` - Dynaaminen setpoint 40-47°C
4. `shouldAvoidUpcomingSpike()` - Piikkien väistö

**Python-skripti:**
1. Kerää dataa D1:stä
2. Treenaa ML-malli viikoittain
3. Tallentaa kertoimet takaisin API:in

---

### 14.5 Toteutusjärjestys

**Vaihe 1 (Nyt - 2 viikkoa):**
- ✅ Cooldown-malli valmis (raportti käytössä)
- ✅ Warmup-malli valmis (raportti käytössä)
- ⏳ API: `/api/optimization-models`
- ⏳ ESP32: Käytä malleja päätöksenteossa

**Vaihe 2 (2-4 viikkoa):**
- ⏳ Lookahead-optimointi (katso 6h eteenpäin)
- ⏳ Dynaaminen setpoint (40-47°C)
- ⏳ Piikkien väistö -logiikka
- ⏳ Todellisten säästöjen mittaus

**Vaihe 3 (1-2 kuukautta):**
- ⏳ Virheloggaus ja analysointi
- ⏳ ML-malli (Python + scikit-learn)
- ⏳ Automaattinen mallin päivitys viikoittain

**Vaihe 4 (3-6 kuukautta):**
- ⏳ Käyttötottumusten oppiminen
- ⏳ Sääennusteiden hyödyntäminen
- ⏳ Spot-hintaennusteet
- ⏳ Harkitse LSTM:ää jos dataa riittävästi

---

### 14.6 Yhteenveto

**Mitä saavutetaan:**
- Ennakoiva ylilämmitys (väistä kalliit tunnit)
- Lämmitysikkunan optimointi (tiedä kesto etukäteen)
- Piikkien väistö (laske tarvittava setpoint)
- Dynaaminen setpoint (40-47°C hinnoista riippuen)

**Säästöt:**
- Konservatiivinen: **98€/vuosi**
- Realistinen: **220€/vuosi**
- Paras (+ AI): **366€/vuosi**

**Koneoppiminen:**
- Vaihe 1: Lineaarinen regressio (ALOITA TÄSTÄ)
- Vaihe 2: Virheanalyysi
- Vaihe 3: LSTM (vasta kun ≥1 vuosi dataa)

**Seuraava askel:**
Toteuta `/api/optimization-models` endpoint → ESP32 voi käyttää k-kertoimia päätöksenteossa.
