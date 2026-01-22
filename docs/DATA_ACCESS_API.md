# 📈 Datan hakeminen ja graafien piirtäminen (agentille)

### Yleiset periaatteet
- Kaikki API:t palauttavat JSON-taulukoita, joissa osa kentistä voi olla `null` (esim. lämpötila-anturi puuttuu, arvo ei mitattu).
- Aikaleimat ovat sekunteissa (Unix timestamp) tai ISO8601-muodossa (Cloudflare, hinnat ja optimoinnit).
- Graafien piirtämistä varten agentin tulee:
  1. Hakea data (esim. `/api/telemetry?limit=200` tai `/api/prices?date=2026-01-21`).
  2. Käydä läpi kaikki rivit ja poimia vain ne arvot, joissa haluttu kenttä ei ole `null`.
  3. Muuntaa aikaleimat haluttuun muotoon (esim. datetime-kirjastolla).
  4. Piirtää sarjat (esim. lämpötila, pwr, price) vain niille pisteille, joissa arvo on olemassa.

#### Esimerkki: lämpötilagraafi
```python
for entry in data['entries']:
    if entry['tep2'] is not None:
        plot(timestamp_to_datetime(entry['timestamp']), entry['tep2'])
```

#### Esimerkki: hintagraafi
```python
for price in data['prices']:
    if price['price'] is not None:
        plot(parse_iso8601(price['timestamp']), price['price'])
```

### Null-arvojen käsittely
- Jos arvo on `null`, sitä ei piirretä graafiin.
- Jos kaikki arvot ovat `null`, graafi jää tyhjäksi.
- Agentin tulee varautua puuttuviin arvoihin (esim. anturivika, datakatko).

---

# 💰 Hinnat (prices)

### Rakenne
- Cloudflare ja ESP32 palauttavat hinnat muodossa:
  - `timestamp`: ISO8601-aikaleima (esim. "2026-01-21T00:00:00.000Z")
  - `price`: hinta (float, snt/kWh)
  - `area`: "FI" (alue)

### Null-arvot
- `price` voi olla poikkeustapauksessa `null` (esim. puuttuva hinta, virhe datassa).
- Agentin tulee ohittaa nämä datapisteet graafeissa ja laskennassa.

### Esimerkki käyttö
```python
for price in data['prices']:
    if price['price'] is not None:
        # Käytä price['timestamp'] ja price['price']
```

---

# 🗓️ Optimoinnit (schedules)

### Rakenne
- Cloudflare ja ESP32 palauttavat optimoidut jaksot muodossa:
  - `date`: Päivä ("2026-01-21")
  - `start`/`end`: ISO8601-aikaleimat (Cloudflare) TAI `start_hour`/`end_hour` (ESP32)
  - `avg_price`: Keskimääräinen hinta (float, vain Cloudflare)
  - `reduction_amount`: Tehon vähennys (float/int, voi olla negatiivinen)

### Null-arvot ja erot
- Kaikki kentät voivat olla poikkeustapauksessa `null` (esim. puuttuva optimointi).
- Cloudflare palauttaa tarkemmat aikaleimat ja keskihinnan, ESP32 vain tunnit ja vähennyksen.

### Esimerkki käyttö
```python
for period in data['schedules']:
    if period['start'] is not None and period['end'] is not None:
        draw_period(period['start'], period['end'], period.get('avg_price'))
```

---

## Yhteenveto agentille
- Hae data endpointista, käy läpi kaikki rivit, ohita null-arvot.
- Piirrä graafit vain olemassa olevista arvoista.
- Hinnat ja optimoinnit ovat selitetty yllä: aikaleimat, kentät, null-arvot, esimerkkikäyttö.

# NIPO Data Access API (AI/agent usage)

Tämä dokumentti on tarkoitettu koneelliselle käytölle (esim. tekoälyagentti, automaatio, integraatio). Kaikki esimerkit ja ohjeet ovat yksiselitteisiä ja soveltuvat ohjelmalliseen tiedonhakuun.


## 📡 Datan lähteet

NIPO-järjestelmässä on kaksi pääasiallista API-lähdettä:

1. **Cloudflare D1** (ensisijainen, julkinen, ei autentikointia)
2. **ESP32** (paikallinen laite, vaatii HTTP Basic Auth)


## ☁️ Cloudflare D1 API (julkinen, suositeltu agentille)

### Base URL
```
https://telemetri-api.juhku1.workers.dev
```

### Endpointit (ei vaadi autentikointia)


#### 📊 Telemetria (lämpötilat, teho, tilat)
```http
GET /api/telemetry
GET /api/telemetry?limit=200
```


**Vastaus (aina JSON, kentät voivat olla null):**
```json
{
  "entries": [
    { "timestamp": 1768992643, "device_id": "esp32", "tep1": 36.3, ... }
  ],
  "meta": { "total": 1, "returned": 1 }
}
```

#### 💰 Sähköhinnat
```http
GET /api/prices
```

#### 🗓️ Optimoidut ajastukset
```http
GET /api/schedules
```

### Esimerkit komentoriviltä (Cloudflare D1)

#### PowerShell
```powershell
Invoke-WebRequest -Uri "https://telemetri-api.juhku1.workers.dev/api/telemetry" -UseBasicParsing | Select-Object -ExpandProperty Content
Invoke-WebRequest -Uri "https://telemetri-api.juhku1.workers.dev/api/prices" -UseBasicParsing | Select-Object -ExpandProperty Content
Invoke-WebRequest -Uri "https://telemetri-api.juhku1.workers.dev/api/schedules" -UseBasicParsing | Select-Object -ExpandProperty Content
```

#### curl
```bash
curl https://telemetri-api.juhku1.workers.dev/api/telemetry
curl https://telemetri-api.juhku1.workers.dev/api/prices
curl https://telemetri-api.juhku1.workers.dev/api/schedules
```

**Kenttien tyypit ja merkitykset:**
- `id` (integer) - Tietokannan ID (vain Cloudflare)
- `timestamp` (integer) - Unix timestamp (sekunteja 1970-01-01)
- `device_id` (string) - Laitteen tunniste, yleensä "esp32"
- `tep1` (float|null) - Lämmönvaihdin (°C)
- `tep2` (float|null) - Lähtevä vesi (°C)
- `tep3` (float|null) - Varalla (°C)
- `tep4` (float|null) - Tuleva vesi (°C)
- `tep5` (float|null) - Lisäanturi 1 (°C)
- `tep6` (float|null) - Lisäanturi 2 (°C)
- `tep7` (float|null) - Lisäanturi 3 (°C)
- `tep8` (float|null) - Ulkolämpö (°C)
- `tep9` (float|null) - Pyyntikäyrä (°C)
- `pwr` (float|null) - Tehokuorma (0-10)
- `mode` (string|null) - Toimintatila
- `reason` (string|null) - Tallennuksen syy (esim. "periodic", "change")
- `st1` (integer|null) - Käyntitila (0-5)
- `st2` (integer|null) - Tehotaso
- `st3` (integer|null) - Käyttövesi
- `st4` (integer|null) - Yötila
- `st5` (integer|null) - Säästötila

**TÄRKEÄÄ:**
- ✅ Vastaus sisältää AINA `entries`-taulukon ja `meta`-objektin
- ✅ `entries` voi olla tyhjä taulukko `[]` jos dataa ei ole
- ✅ Kaikki lämpötila- ja tilakentät voivat olla `null` (ei aina kaikkia arvoja saatavilla)
- ✅ ESP32 palauttaa yleensä vain yhden (viimeisimmän) entryn
- ✅ Cloudflare voi palauttaa historian (max 200 riviä)

#### 💰 Sähköhinnat
```http
GET /api/prices?date=2026-01-21
```
**HUOM:** `date`-parametri on pakollinen!

**Vastaus (aina sama rakenne):**
```json
{
  "prices": [
    {
      "timestamp": "2026-01-21T00:00:00.000Z",
      "price": 45.23,
      "area": "FI"
    },
    {
      "timestamp": "2026-01-21T00:15:00.000Z",
      "price": 43.10,
      "area": "FI"
#### 🗓️ Optimoidut ajastukset
```http
GET /api/schedules?date=2026-01-21
```
**HUOM:** `date`-parametri on pakollinen Cloudflare API:ssa, valinnainen ESP32:lla!

**Vastaus (rakenne vaihtelee lähteestä):**

**Cloudflare D1:**
```json
{
  "schedules": [
    {
      "id": 123,
      "date": "2026-01-21",
      "start_hour": 2,
      "end_hour": 5,
      "reduction_amount": -2,
      "avg_price": 35.5
    }
  ],
  "count": 4
}
```

**ESP32:**
```json
{
  "schedules": [
    {
#### 📊 Telemetria
```http
GET /telemetry?limit=10
```

**Vastaus:** Lähes sama muoto kuin Cloudflare D1, mutta:
- `id`-kenttää ei ole (vain Cloudflare tietokannassa)
#### 💰 Sähköhinnat
```http
GET /prices
GET /prices?date=2026-01-21
```

**Vastaus:** Täsmälleen sama muoto kuin Cloudflare D1
- ESP32:lla `date` on valinnainen (oletus: tänään)
#### 🗓️ Optimoidut ajastukset
```http
GET /schedules
GET /schedules?date=2026-01-21
```

**Vastaus:** Sama muoto kuin Cloudflare D1, mutta:
- Ei `id`-kenttää (vain Cloudflare)
- Ei `avg_price`-kenttää (vain Cloudflare)
- Ei `count`-kenttää ylätasollasten määrä (vain Cloudflare)

**TÄRKEÄÄ:**
- ✅ Vastaus sisältää AINA `schedules`-taulukon
- ✅ `schedules` voi olla tyhjä taulukko `[]` jos ei optimoituja jaksoja
- ✅ ESP32:lla `date` on valinnainen (oletus: tänään)
- ✅ Cloudflare vaatii `date`-parametrin
- ⚠️ Kentät vaihtelevat hieman lähteestä riippuen️ Jos `date` puuttuu, API palauttaa virheen (HTTP 400)

#### 🗓️ Optimoidut ajastukset
```http
GET /api/schedules
GET /api/schedules?date=2026-01-21
```

**Vastaus:**
```json
{
  "schedules": [
    {
      "date": "2026-01-21",
      "start_hour": 2,
      "end_hour": 5,
      "reduction_amount": -2
    }
  ]
}
```


## 🏠 ESP32 Paikallinen API (vaatii autentikoinnin, fallback agentille)


### Base URL
```
http://192.168.68.140
```
(Korvaa IP-osoite, jos laitteesi on eri osoitteessa)


### 🔐 Autentikointi
**ESP32 API vaatii HTTP Basic Authentication:**
- **Käyttäjänimi**: `admin`
- **Salasana**: esim. `nipo2026` (tai laitteen oma salasana)

Kaikki API-pyynnöt ESP32:lle vaativat Basic Auth -otsikon.


### Endpointit (testattu 1/2026)

- `GET /api/telemetry` — mittausdata
- `GET /api/prices` — sähkön hinnat
- `GET /api/schedules` — optimoidut ajastukset
- `GET /api/config` — laiteasetukset

**Kaikki palauttavat JSON-muotoisen vastauksen.**


### Esimerkit komentoriviltä (ESP32)

#### PowerShell (Windows)
```powershell
$cred = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("admin:nipo2026"))
Invoke-WebRequest -Uri "http://192.168.68.140/api/telemetry" -Headers @{Authorization="Basic $cred"} -UseBasicParsing | Select-Object -ExpandProperty Content
Invoke-WebRequest -Uri "http://192.168.68.140/api/prices" -Headers @{Authorization="Basic $cred"} -UseBasicParsing | Select-Object -ExpandProperty Content
Invoke-WebRequest -Uri "http://192.168.68.140/api/schedules" -Headers @{Authorization="Basic $cred"} -UseBasicParsing | Select-Object -ExpandProperty Content
Invoke-WebRequest -Uri "http://192.168.68.140/api/config" -Headers @{Authorization="Basic $cred"} -UseBasicParsing | Select-Object -ExpandProperty Content
```

#### curl (Linux/macOS/Windows)
```bash
curl -u admin:nipo2026 http://192.168.68.140/api/telemetry
curl -u admin:nipo2026 http://192.168.68.140/api/prices
curl -u admin:nipo2026 http://192.168.68.140/api/schedules
curl -u admin:nipo2026 http://192.168.68.140/api/config
```

**Jos salasana on eri, vaihda se oikeaksi.**

**Jos endpoint palauttaa 401, tarkista käyttäjätunnus ja salasana. Jos 404, tarkista endpoint ja laitteen ohjelmistoversio.**
## ⚠️ Virhetilanteet

### HTTP-koodit
- **200 OK** - Onnistunut pyyntö, data mukana
- **400 Bad Request** - Puuttuva pakollinen parametri (esim. `date`)
- **404 Not Found** - Endpoint ei löydy
- **500 Internal Server Error** - Palvelinvirhe (tietokanta, verkko tms.)

### Tyhjä data
Kun dataa ei ole saatavilla, API palauttaa **HTTP 200** ja:
```json
{
  "entries": [],
  "meta": { "total": 0, "returned": 0 }
}
```
tai
```json
{
  "prices": [],
  "count": 0
}
```

### Virheviesti
```json
{
  "error": "Missing date parameter"
}
```

## 🔄 Suositeltu hakustrategia (Fallback)

E-ink -laitteelle suositeltu lähestymistapa datan haussa:

### 1. Yritä ensin Cloudflare D1
```cpp
String fetchTelemetry() {
    HTTPClient http;
    String url = "https://telemetri-api.juhku1.workers.dev/api/telemetry?limit=1";
    
    http.begin(url);
    http.setTimeout(10000); // 10s timeout
    int httpCode = http.GET();
    
    if (httpCode == 200) {
        String payload = http.getString();
        http.end();
        return payload;
    }
    
    http.end();
    Serial.printf("Cloudflare failed: %d\n", httpCode);
    
    // Jos Cloudflare epäonnistui, yritä ESP32
    return fetchFromESP32("/telemetry?limit=1");
}

String fetchPrices(String date) {
    HTTPClient http;
    String url = "https://telemetri-api.juhku1.workers.dev/api/prices?date=" + date;
    
    http.begin(url);
    http.setTimeout(10000);
    int httpCode = http.GET();
    
    if (httpCode == 200) {
        String payload = http.getString();
        http.end();
        return payload;
    }
    
    http.end();
    
    // Fallback ESP32:lle
    return fetchFromESP32("/prices?date=" + date);
}
```

### 2. Fallback ESP32:lle (HTTP Basic Auth)
```cpp
String fetchFromESP32(String endpoint) {
    HTTPClient http;
    String url = "http://192.168.x.x" + endpoint; // Korvaa IP-osoite!
    
    http.begin(url);
    http.setTimeout(5000); // 5s timeout
    
    // TÄRKEÄÄ: Lisää HTTP Basic Authentication
    http.setAuthorization("admin", "1952"); // Korvaa salasana!
    
    int httpCode = http.GET();
    
    if (httpCode == 200) {
        String payload = http.getString();
        http.end();
        return payload;
    }
    
    http.end();
    Serial.printf("ESP32 failed: %d (check auth!)\n", httpCode);
    
    // Palautetaan tyhjä mutta validi JSON
    return "{\"entries\":[],\"meta\":{\"total\":0,\"returned\":0}}";
}
```

### 3. Datan parsinta (NULL-tarkistuksilla!)
```cpp
#include <ArduinoJson.h>

void parseAndDisplay() {
    String data = fetchTelemetry();
    
    JsonDocument doc; // ArduinoJson v7
    DeserializationError error = deserializeJson(doc, data);
    
    if (error) {
        Serial.printf("JSON parse error: %s\n", error.c_str());
        displayError("JSON virhe");
        return;
    }
    
    // Tarkista että entries-taulukko on olemassa
    if (!doc.containsKey("entries")) {
        Serial.println("No 'entries' field in JSON");
        displayError("Virheellinen data");
        return;
    }
    
    JsonArray entries = doc["entries"];
    if (entries.size() == 0) {
        Serial.println("No telemetry entries available");
        displayError("Ei dataa");
        return;
    }
    
    // Hae viimeisin merkintä
    JsonObject latest = entries[0];
    
    // TÄRKEÄÄ: Tarkista NULL-arvot ennen käyttöä!
    float tep2 = latest["tep2"].isNull() ? 0.0 : latest["tep2"].as<float>();
    float tep8 = latest["tep8"].isNull() ? 0.0 : latest["tep8"].as<float>();
    float pwr = latest["pwr"].isNull() ? 0.0 : latest["pwr"].as<float>();
    int st1 = latest["st1"].isNull() ? 0 : latest["st1"].as<int>();
    
    // Näytä vain jos arvot ovat valideja
    if (!latest["tep2"].isNull() && !latest["tep8"].isNull()) {
        updateDisplay(tep2, tep8, pwr, st1);
    } else {
        displayError("Puutteellinen data");
    }
}

// Hintojen parsinta
void parsePrices(String date) {
    String data = fetchPrices(date);
    
    JsonDocument doc;
    deserializeJson(doc, data);
    
    if (!doc.containsKey("prices")) return;
    
    JsonArray prices = doc["prices"];
    int count = doc["count"].as<int>();
    
    Serial.printf("Got %d prices for %s\n", count, date.c_str());
    
    if (count == 0) {
        displayError("Ei hintoja");
        return;
    }
    
    // Käsittele hinnat
    for (JsonObject price : prices) {
        String timestamp = price["timestamp"].as<String>();
        float priceEurMwh = price["price"].as<float>();
        float priceCentsKwh = priceEurMwh / 10.0; // Muunna snt/kWh
        
        // Tee jotain hinnoilla...
    }
}
``` http.begin(url);
    http.setTimeout(5000); // 5s timeout
    int httpCode = http.GET();
    
    if (httpCode == 200) {
        String payload = http.getString();
        http.end();
        return payload;
    }
    
    http.end();
    return "{}"; // Tyhjä JSON virhetilanteessa
}
```

### 3. Datan parsinta
```cpp
#include <ArduinoJson.h>

void parseAndDisplay() {
    String data = fetchData("/api/telemetry");
    
    StaticJsonDocument<2048> doc;
    DeserializationError error = deserializeJson(doc, data);
    
    if (error) {
        Serial.println("JSON parse error!");
        return;
    }
    
    // Hae viimeisin merkintä
    JsonArray entries = doc["entries"];
    if (entries.size() > 0) {
        JsonObject latest = entries[0];
        
        float tep2 = latest["tep2"]; // Lähtevä vesi
        float tep8 = latest["tep8"]; // Ulkolämpö
        int pwr = latest["pwr"];     // Tehokuorma
        
        // Päivitä E-ink näyttö
        updateDisplay(tep2, tep8, pwr);
    }
}
```

## 🖥️ E-ink näytön erityishuomiot

### Päivitystiheys
- E-ink kuluttaa virtaa vain päivityksen aikana
- Suositeltu päivitysväli: **5-15 minuuttia**
- Deep sleep -tila päivitysten välillä

### Partial vs Full Refresh
- **Partial refresh**: Nopea, telemetria-arvoille (5-10 päivitystä)
- **Full refresh**: Hidas mutta puhdistaa jälkikuvia (1x/tunti)

### Esimerkki päivityssykli
```cpp
void loop() {
    // Hae data
    parseAndDisplay();
    
    // Deep sleep 10 minuutiksi
    esp_sleep_enable_timer_wakeup(10 * 60 * 1000000ULL); // 10 min
    esp_deep_sleep_start();
}
```

## 📋 Suositeltu näytettävä data E-ink laitteella

### Pääsivu (aina näkyvissä)
1. **Ulkolämpö** (tep8) - iso fontti
2. **Lähtevä vesi** (tep2) - keskikokoinen
3. **Tehokuorma** (pwr) - visualisointi (palkit/LED:t)
4. **Nykyinen sähkön hinta** - värikoodattu (kallis/halpa)
5. **Seuraava halpa jakso** - aikataulu

### Lisäsivut (painikkeella vaihdettavissa)
- Hintojen 24h graafi
- Optimoidut ajastukset
- Viikon keskihinnat
- Järjestelmätiedot

## 🔧 Tarvittavat kirjastot ESP32-S3:lle

```ini
[env:esp32s3]
platform = espressif32
board = esp32-s3-devkitc-1
framework = arduino

lib_deps = 
    bblanchon/ArduinoJson@^6.21.0
    zinggjm/GxEPD2@^1.5.0
    adafruit/Adafruit GFX Library@^1.11.0
```

## 🔒 Turvallisuus

- **ESP32 paikallinen API vaatii HTTP Basic Authentication** (käyttäjä: `admin`, salasana: määrität itse)
- **Cloudflare D1 API on julkinen** (vain luku-oikeudet, ei autentikointia)
- Pidä ESP32:n salasana turvassa - se suojaa laitteen hallintaa
- Älä käytä samaa salasanaa muualla

- ESP32 paikallinen API ei vaadi autentikointia (oletus: sisäverkko)
- Cloudflare D1 API on julkinen (vain luku-oikeudet)
- Jos haluat suojata paikallista API:a, lisää HTTP Basic Auth

## 📞 Yhteenveto

**E-ink laitteelle paras strategia:**

1. Hae data Cloudflare D1:stä (nopea, luotettava)
**Testauskäskyt:**
```bash
# Cloudflare (ei autentikointia)
curl https://telemetri-api.juhku1.workers.dev/api/telemetry

# ESP32 (HTTP Basic Auth)
curl -u admin:1952 http://192.168.x.x/api/telemetry?limit=1

# PowerShell (Windows)
$cred = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("admin:1952"))
Invoke-WebRequest -Uri "http://192.168.x.x/api/telemetry?limit=1" -Headers @{Authorization="Basic $cred"} -UseBasicParsing | Select-Object -ExpandProperty Content
```loudflare
curl https://telemetri-api.juhku1.workers.dev/api/telemetry

# ESP32
curl http://192.168.68.128/telemetry?limit=1
```
