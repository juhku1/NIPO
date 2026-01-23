# Cooldown-analyysi dokumentaatio

## Yleiskuvaus

Cooldown-analyysi tutkii lämpöpumpun jäähtymisvaiheiden käyttäytymistä optimointijaksojen aikana. Analyysi auttaa ymmärtämään kuinka nopeasti varaaja jäähtyy eri olosuhteissa, mikä on kriittistä tietoa optimaalisen lämmitysohjauksen suunnittelussa.

**URL:** https://nipo.juhku1.workers.dev/cooldown-raportti

---

## Mikä on Cooldown?

**Cooldown** = Ajanjakso kun lämpöpumppu on pois päältä ja varaaja jäähtyy.

### Cooldown-vaiheen tunnistus:

1. **Alkaa**: Kun optimointijakso (schedule) alkaa → setpoint laskee
2. **Kompressori sammuu**: pwr laskee alle 20%
3. **Jäähtyminen**: Varaajan lämpötila (tep2) laskee
4. **Loppuu**: Kun pwr nousee takaisin yli 20% (kompressori käynnistyy)

**Cooldown-aika** = Aika jakson alusta kompressorin ensimmäiseen käynnistymiseen

### Rajaukset:

- **Vähintään 20 minuuttia**: Hyvin lyhyet cooldown-jaksot (<20 min) suodatetaan pois
- **Telemetria saatavilla**: Schedule-jakso tarvitsee telemetria-dataa (pwr, tep2, tep8)

---

## Tilastolliset Metriikat

### 1. Keskimääräinen cooldown (min)
- Kaikkien cooldown-jaksojen keskiarvo
- **Tulkinta**: Tyypillinen odotusaika ennen kompressorin käynnistymistä
- **Esim.**: 65 min = keskimäärin ~1h jäähtyminen

### 2. Ulkolämpötila (ka)
- Keskimääräinen ulkolämpötila (tep8) cooldown-jaksojen aikana
- **Vaikutus**: Kylmempi ilma → nopeampi jäähtyminen

### 3. Varaajan lämpötila (ka)
- Keskimääräinen menoveden lämpötila (tep2) jakson alussa
- **Vaikutus**: Korkeampi lämpötila → hitaampi jäähtyminen

### 4. Jäähtymisvauhti (°C/h)
- **Laskenta**: `(tep2_alku - tep2_loppu) / cooldown_duration_h`
- **Tulkinta**: Montako astetta varaaja jäähtyy tunnissa
- **Esim.**: 3.5°C/h = varaaja jäähtyy 3.5 astetta tunnissa
- **Kylmällä säällä** → suurempi arvo (nopeampi jäähtyminen)
- **Lämpimällä säällä** → pienempi arvo (hitaampi jäähtyminen)

---

## Korrelaatioanalyysi

### Pearson-korrelaatio (r)

**Mittaa**: Lineaarinen yhteys kahden muuttujan välillä

**Arvot**: -1.0 ... 0 ... +1.0

**Tulkinta**:
- **r = +1.0**: Täydellinen positiivinen korrelaatio (x nousee → y nousee)
- **r = -1.0**: Täydellinen negatiivinen korrelaatio (x nousee → y laskee)
- **r = 0**: Ei lineaarista yhteyttä

**Vahvuus**:
- **|r| > 0.7**: Vahva yhteys
- **|r| = 0.5 - 0.7**: Kohtalainen yhteys
- **|r| < 0.5**: Heikko yhteys

### Outdoor ↔ Cooldown
- **Odotettu**: Negatiivinen korrelaatio (kylmempi → lyhyempi cooldown)
- **Hyvä malli**: |r| > 0.7
- **Esim.**: r = -0.85 = vahva negatiivinen yhteys (mitä kylmempää, sitä nopeampi jäähtyminen)

### Storage ↔ Cooldown
- **Odotettu**: Positiivinen korrelaatio (kuumempi varaaja → pidempi cooldown)
- **Kohtuullinen**: |r| > 0.5
- **Huom.**: Usein heikompi kuin outdoor-korrelaatio

---

## Ennustemalli (Lineaarinen regressio)

### Malli:
```
cooldown (min) = a × outdoor_temp + c
```

**Kertoimet**:
- **a**: Kerroin ulkolämpötilalle (tyypillisesti negatiivinen)
- **c**: Vakiotermi (perustaso)

**Esimerkki**:
```
cooldown = -2.5 × outdoor_temp + 60
```
- Ulkolämpötila -10°C → cooldown = -2.5 × (-10) + 60 = 85 min
- Ulkolämpötila 0°C → cooldown = -2.5 × 0 + 60 = 60 min
- Ulkolämpötila +5°C → cooldown = -2.5 × 5 + 60 = 47.5 min

---

## Mallin Tarkkuus

### R² Score (Selitysaste)

**Mittaa**: Kuinka hyvin malli selittää datan vaihtelua

**Arvot**: 0.0 - 1.0 (0% - 100%)

**Tulkinta**:
- **R² = 1.0** (100%): Täydellinen ennuste! Kaikki vaihtelu selittyy mallilla
- **R² = 0.8** (80%): Hyvä malli, 80% vaihtelusta selittyy, 20% muista tekijöistä
- **R² = 0.5** (50%): Kohtalainen, paljon satunnaisuutta
- **R² = 0.0** (0%): Malli on hyödytön

**Rajaarvot**:
- **R² > 0.7**: ✅ Hyvä malli (luotettavat ennusteet)
- **R² = 0.5 - 0.7**: ⚠️ Kohtalainen (käyttökelpoinen mutta epätarkka)
- **R² < 0.5**: ❌ Heikko malli (ei luotettava)

**Esimerkki**: R² = 0.75 tarkoittaa että ulkolämpötila selittää 75% cooldown-ajan vaihtelusta. Loput 25% johtuu muista tekijöistä (varaajan koko, eristys, tuuliolosuhteet, aurinkosäteily jne.)

### RMSE (Root Mean Square Error)

**Mittaa**: Keskimääräinen virhe ennusteessa

**Yksikkö**: Minuutit

**Tulkinta**:
- RMSE kertoo tyypillisen eron todellisen ja ennustetun arvon välillä
- Pienempi on parempi!

**Rajaarvot**:
- **RMSE < 15 min**: ✅ Hyvä tarkkuus
- **RMSE = 15-25 min**: ⚠️ Kohtalainen tarkkuus
- **RMSE > 25 min**: ❌ Heikko tarkkuus

**Esimerkki**: 
- RMSE = 10 min
- Malli ennustaa cooldownin olevan 60 min
- Todellinen arvo on tyypillisesti välillä **50-70 min**
- 68% todennäköisyydellä virhe on alle ±10 min
- 95% todennäköisyydellä virhe on alle ±20 min

---

## Visualisoinnit

### 1. Scatter Plot: Ulkolämpötila vs Cooldown
- **X-akseli**: Ulkolämpötila (°C)
- **Y-akseli**: Cooldown-kesto (min)
- **Regressioviiva**: Mallin ennuste
- **Näyttää**: Yksittäiset datapisteet ja trendin

### 2. Bar Chart: Cooldown lämpötilan mukaan (5°C binit)
- Ryhmittää lämpötilat 5°C jaksoihin (-15°C, -10°C, -5°C, ...)
- Näyttää keskimääräisen cooldown-ajan per lämpötila-alue
- **Hyöty**: Helppo nähdä trendi

### 3. Bar Chart: Jäähtymisvauhti (°C/h)
- **Y-akseli**: Varaajan jäähtymisvauhti (°C/h)
- **X-akseli**: Ulkolämpötila
- **Näyttää**: Miten nopeasti varaaja jäähtyy eri lämpötiloissa

### 4. Time Series: Päivittäinen keskiarvo
- **X-akseli**: Päivämäärä
- **Y-akseli**: Cooldown-kesto (min)
- **Näyttää**: Ajallinen kehitys (esim. talven edetessä)

### 5. Histogram: Jakauma
- **X-akseli**: Cooldown-kesto (10 min binit)
- **Y-akseli**: Lukumäärä
- **Näyttää**: Yleisimmät cooldown-ajat

---

## Ongelma-analyysi

Raportti näyttää automaattisesti varoituksia jos:

### ⚠️ Vähän dataa
- **Ehto**: < 10 datapistettä
- **Vaikutus**: Tilastot epäluotettavia
- **Suositus**: Kerää vähintään 20 pistettä

### ⚠️ Heikko korrelaatio
- **Ehto**: |r| < 0.5
- **Vaikutus**: Malli ei ennusta hyvin
- **Syy**: Muut tekijät vaikuttavat enemmän kuin lämpötila

### ⚠️ Matala R²
- **Ehto**: R² < 0.5
- **Vaikutus**: Malli selittää alle 50% vaihtelusta
- **Suositus**: Harkitse monimutkaisempaa mallia (polynomial, LSTM)

### ⚠️ Suuri RMSE
- **Ehto**: RMSE > 20 min
- **Vaikutus**: Ennusteet epätarkkoja
- **Esim.**: ±20 min virhe on liian suuri käytännön optimointiin

### ⚠️ Puuttuva storage-data
- **Ehto**: tep2 = null
- **Vaikutus**: Jäähtymisvauhti-analyysi ei toimi
- **Syy**: Telemetria ei lähetä tep2-arvoja

---

## Käyttötarkoitus

### 1. Optimoinnin suunnittelu
- **Tavoite**: Ennusta milloin lämmitys pitää aloittaa
- **Malli**: `heating_start = peak_time - estimated_cooldown`
- **Hyöty**: Vältetään lämmitys kallisimpina tunteina

### 2. Piikin välttäminen
- Lasketaan cooldown-aika ulkolämpötilasta
- Siirretään jakson alkua niin että lämmitys alkaa juuri ennen piikkiä
- Säästö: 0.05-0.20€ per jakso

### 3. Mallin parantaminen
- Kerätään dataa 1-2 viikkoa
- Analysoidaan korrelaatiot
- Hienosäädetään ennustemallia
- Siirrytään monimutkaisempaan malliin (LSTM) jos tarvetta

---

## Tekninen Toteutus

### Data-lähde
- **Taulu**: `schedules` (optimointijaksot)
- **Taulu**: `telemetry` (mittaukset)
- **Liitos**: schedule.start → telemetry.timestamp

### SQL-kyselyt
```sql
-- Hae schedules
SELECT id, date, start, end, duration_hours, avg_price
FROM schedules
ORDER BY start DESC

-- Hae telemetria per schedule
SELECT timestamp, pwr, tep8, tep2
FROM telemetry
WHERE timestamp >= schedule_start 
  AND timestamp <= schedule_end
  AND pwr IS NOT NULL
ORDER BY timestamp ASC
```

### Cooldown-tunnistus (JavaScript)
```javascript
// 1. Etsi ensimmäinen pwr < 20% (sammuu)
const pwrDown = telemetry.find(t => t.pwr < 20);

// 2. Etsi sen jälkeen pwr > 20% (käynnistyy)
const pwrUp = telemetry.find(t => 
  t.timestamp > pwrDown.timestamp && t.pwr > 20
);

// 3. Laske kesto
cooldown_duration_h = (pwrUp.timestamp - schedule.start) / 3600;

// 4. Rajaus: vähintään 20 min
if (cooldown_duration_h * 60 < 20) continue;
```

### Jäähtymisvauhti
```javascript
storage_temp_drop = tep2_start - tep2_end;
cooldown_rate_c_per_h = storage_temp_drop / cooldown_duration_h;
```

### Regressio
```javascript
// Lineaarinen malli: y = ax + c
function linearRegression(cooldowns, outdoors) {
  // Pearson-korrelaatio
  // Pienimmän neliösumman menetelmä (OLS)
  // R² ja RMSE
}
```

---

## API-endpoint

### GET /api/cooldown-analysis
**Palauttaa**: JSON-data cooldown-tapahtumista

**Parametrit**:
- `limit`: Max määrä tapahtumia (default: 100)

**Vastaus**:
```json
{
  "data": [
    {
      "schedule_id": 731,
      "period_start": "2026-01-24T08:30:00.000Z",
      "period_end": "2026-01-24T17:30:00.000Z",
      "pwr_down_time": "2026-01-24T08:32:15.000Z",
      "first_heating": "2026-01-24T09:45:30.000Z",
      "cooldown_duration_h": 1.25,
      "outdoor_temp": -5.2,
      "storage_temp_start": 38.5,
      "storage_temp_end": 34.2,
      "storage_temp_drop": 4.3,
      "cooldown_rate_c_per_h": 3.44,
      "avg_price": 8.5,
      "duration_hours": 9
    }
  ],
  "count": 15
}
```

### GET /cooldown-raportti
**Palauttaa**: HTML-raportti visualisoinneilla

**Parametrit**:
- `limit`: Max määrä tapahtumia (default: 200)

---

## Tuloksen tulkinta

### Esimerkki: Hyvä malli
```
R² = 0.82 (82%)
RMSE = 12 min
Korrelaatio (outdoor): -0.89
Formula: cooldown = -3.2 × outdoor_temp + 72
```

**Tulkinta**:
- ✅ Vahva negatiivinen korrelaatio (-0.89)
- ✅ Malli selittää 82% vaihtelusta
- ✅ Ennuste tarkkuudeltaan ±12 min
- ✅ Luotettava käytännön optimointiin!

**Ennuste**:
- -15°C: cooldown = 120 min (±12 min)
- -5°C: cooldown = 88 min (±12 min)
- +5°C: cooldown = 56 min (±12 min)

### Esimerkki: Heikko malli
```
R² = 0.35 (35%)
RMSE = 28 min
Korrelaatio (outdoor): -0.42
```

**Tulkinta**:
- ❌ Heikko korrelaatio (-0.42)
- ❌ Malli selittää vain 35% vaihtelusta
- ❌ Ennuste epätarkka (±28 min)
- ❌ Ei luotettava optimointiin

**Toimenpiteet**:
1. Kerää enemmän dataa (>50 pistettä)
2. Tarkista telemetria-laatu (puuttuuko tep2?)
3. Harkitse monimutkaisempaa mallia
4. Tutki muita tekijöitä (tuuli, aurinko, varaajan koko)

---

## Rajoitukset

### 1. Lineaarinen malli
- Olettaa yksinkertaisen lineaarisen yhteyden
- Todellisuudessa suhde voi olla epälineaarinen
- **Ratkaisu**: Polynomial tai LSTM-malli

### 2. Vain ulkolämpötila
- Ei ota huomioon:
  - Tuuliolosuhteita
  - Aurinkosäteilyä
  - Varaajan kokoa
  - Eristyksen laatua
- **Ratkaisu**: Monimuuttujaregressio

### 3. Datalaatu
- Vaatii tep2-mittaukset (varaajan lämpötila)
- Jos tep2 = null, jäähtymisvauhti ei toimi
- Telemetrian tarkkuus vaikuttaa

### 4. Vähintään 20 min
- Hyvin lyhyet cooldown-jaksot suodatetaan pois
- Voi jättää pois joitakin valideja tapahtumia
- **Syy**: Alle 20 min jaksot ovat usein virheellisiä

---

## Kehityssuunnitelma

### Vaihe 1: Datan keräys (VALMIS ✅)
- Cooldown-tunnistus schedules-taulusta
- Telemetrian linkitys
- 20 min vähimmäiskesto
- Jäähtymisvauhti-laskenta

### Vaihe 2: Ennustemalli (VALMIS ✅)
- Lineaarinen regressio
- R² ja RMSE-metriikat
- Visualisoinnit
- Raportti-UI

### Vaihe 3: Optimointiin integrointi (TODO)
- ESP32: Hae cooldown-ennuste API:sta
- Laske: `heating_start = peak_time - estimated_cooldown`
- Siirrä schedule-jaksot optimaalisesti
- Testaus ja validointi

### Vaihe 4: Monimutkaisempi malli (TODO)
- Polynomial regressio
- Random Forest
- LSTM neuroverkko
- Monimuuttujamalli (outdoor + storage + wind)

---

## Yhteenveto

**Cooldown-analyysi** on työkalu joka:
1. ✅ Tunnistaa jäähtymisjakson optimointiperiodeista
2. ✅ Analysoi ulkolämpötilan vaikutuksen
3. ✅ Laskee jäähtymisvauhdin (°C/h)
4. ✅ Rakentaa ennustemallin (lineaarinen regressio)
5. ✅ Arvioi mallin tarkkuuden (R², RMSE)
6. ✅ Visualisoi tulokset graafeina
7. ✅ Antaa toimenpide-ehdotuksia

**Tavoite**: Ennusta tarkasti milloin lämmitys pitää aloittaa, jotta vältetään kalliit hintapiikit.

**Edellytys luotettavalle mallille**:
- Vähintään 20 datapistettä
- R² > 0.7
- RMSE < 15 min
- Vahva korrelaatio (|r| > 0.7)

---

**Dokumentaatio päivitetty**: 23.1.2026
**Versio**: 1.0
**Tekijä**: GitHub Copilot
