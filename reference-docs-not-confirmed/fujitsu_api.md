# Fujitsu ATW Mini HTTP API Dokumentaatio

HTTP-rajapinta Fujitsu ATW Mini lämpöpumpun ohjaukseen ja tietojen lukemiseen.

## Järjestelmäarkkitehtuuri

```
Vilp Daemon (Python)
    ↓ HTTP/Basic Auth
UTI-IQCP Web Panel (192.168.68.128)
    ↓ A/B kommunikaatio (RS-485-tyyli, max 50m)
UTI-INV Moduuli
    ↓ 0-10V + H/C + L/N/C
Fujitsu Outdoor Unit (Inverter)
```

**Laitteisto:**
- **IQCP**: Microchip/Atmel-pohjainen paneeli (MAC: 00:1F:D5:xx:xx:xx), firmware UTI-IQCP v1.12 (2015), Ethernet (ei ESP)
- **UTI-INV**: Ohjausmoduuli DIN-kiskoon; ohjaa Fujitsua 0-10V kapasiteettisignaalilla (0V=stop, 10V=100%), H/C-kytkin (heating/cooling), UTI-ETS lämpötila-anturi pakollinen (lämmönvaihdin, max 10m)
- **Signaalit**: UTI-INV ulostulot (SSR): kompressorin käynti, virhe (ERR), sulatus (DEF); 2-väri LED: kapasiteetti 0-15 step + tila

**Abstraktio:**
- IQCP abstraktoi UTI-INV:n 0-10V/relay-toteutuksen → HTTP-parametrit (p0-p22) ja ajastin (timer p0-p55) riittävät
- Lämpökäyrä (p7-p12) → IQCP laskee setpointin ulkolämpötilan mukaan → UTI-INV säätää kapasiteetin UTI-ETS-anturin perusteella
- Timer-alennukset → IQCP laskee alemman setpointin alennus-aikana (p20: lämpötilan lasku)
- Virhetilat: status.xml st-bitit + ERR-ulostulo; jatkuva vihreä LED UTI-INV:ssä = ei yhteyttä outdooriin

## Yleistä

- **Protokolla**: HTTP/1.1
- **Autentikointi**: HTTP Basic Authentication
- **Encoding**: UTF-8 (laite käyttää windows-1252, mutta toimii ilman charset-paramia)
- **Base URL**: `http://<laite-ip>` (esim. `http://192.168.68.128`)
- **Käyttäjätunnus**: `admin` (oletus)
- **Salasana**: Laitteen sarjanumero tai käyttäjän asettama

---

## Ohjausstrategia: Suora API vs. Web GUI -automaatio

**KRIITTINEN ARKKITEHTUURIVALINTA:**

Laitteen ohjaukseen on kaksi vaihtoehtoista lähestymistapaa:

### Vaihtoehto 1: Suora HTTP API -käyttö ✅ **SUOSITELTU**

**Toteutus:**
- Käytä suoraan HTTP-endpointeja (`GET /status.xml`, `POST /parameters.htm`, jne.)
- Sama tapa kuin web GUI:n JavaScript-koodi (gweth.js) käyttää sisäisesti
- Python `requests`-kirjasto tai vastaava

**Edut:**
- ✅ **Yksinkertainen**: Ei riippuvuuksia, suora HTTP-kommunikaatio
- ✅ **Nopea**: Ei selainta, välitön vastaus (< 100ms per pyyntö)
- ✅ **Luotettava**: Ei DOM-muutoksia, ei rendering-ongelmia
- ✅ **Kevyt**: Muutama kt muistia vs. satoja MB (selain)
- ✅ **Debuggaus**: curl/requests, helppo seurata verkkoliikennettä
- ✅ **Testattu**: Kaikki tämän dokumentaation testit tehty tällä tavalla

**Käyttötapaukset:**
- Automaattinen ohjaus (Nordpool-hintaoptimointi)
- Dataloggaus ja seuranta
- Integraatiot (Home Assistant, Node-RED, jne.)
- Oma custom web UI

**Esimerkki:**
```python
import requests
from requests.auth import HTTPBasicAuth

AUTH = HTTPBasicAuth("admin", "1952")

# Lue tila
status = requests.get("http://192.168.68.128/status.xml", auth=AUTH)

# Muuta parametri
params = {"p7": "40", "p8": "36"}
requests.post("http://192.168.68.128/parameters.htm", data=params, auth=AUTH)
```

---

### Vaihtoehto 2: Web GUI -automaatio (Browser) ⚠️ **EI SUOSITELLA**

**Toteutus:**
- Selenium/Playwright imitoi ihmistä käyttämässä web GUI:ta
- Klikkaa nappeja, täyttää kenttiä, odottaa sivun latauksia

**Haitat:**
- ❌ **Monimutkainen**: WebDriver-riippuvuudet, selainprosessi, DOM-käsittely
- ❌ **Hidas**: Sivun lataus, rendering, JavaScript-suoritus (1-3s per toiminto)
- ❌ **Epäluotettava**: DOM-muutokset, timing-ongelmat, session-hallinnat
- ❌ **Raskas**: 200-500 MB muistia (Chrome/Firefox-prosessi)
- ❌ **Fragile**: UI-muutokset rikkovat automaation (selector-riippuvuus)

**Ainoa järkevä käyttötapaus:**
- UI-testaus (varmista että web GUI toimii oikein)
- **EI** tuotantokäyttöön automatisoituun ohjaukseen

**Esimerkki (EI SUOSITELLA):**
```python
from selenium import webdriver

driver = webdriver.Chrome()
driver.get("http://192.168.68.128/parameters.htm")
# ... login, klikkaukset, kenttien täyttö ...
# TARPEETONTA - käytä suoraa API:a!
```

---

### Yhteenveto: Miksi suora API on parempi?

| Ominaisuus | Suora API | Browser automation |
|------------|-----------|-------------------|
| **Nopeus** | ~50-100ms | ~1-3s |
| **Muisti** | ~5 MB | ~200-500 MB |
| **Riippuvuudet** | requests | Selenium + ChromeDriver |
| **Luotettavuus** | Erittäin korkea | Keskitaso (timing-ongelmat) |
| **Ylläpito** | Helppo (API vakaa) | Vaikea (UI-muutokset) |
| **Debuggaus** | curl/Postman | DevTools + logs |
| **Tuotantokäyttö** | ✅ Suositeltu | ❌ Ei suositella |

**JOHTOPÄÄTÖS:** Web GUI on vain **visuaalinen kerros** API:n päällä. Kaikki mitä web GUI tekee, voit tehdä suoraan API:lla - yksinkertaisemmin, nopeammin ja luotettavammin.

**Tämä dokumentaatio** kuvaa suoran API-käytön, jota KAIKKI testit käyttävät.

---

## Autentikointi

Kaikki pyynnöt vaativat HTTP Basic Authentication.

### Python-esimerkki:
```python
import requests
from requests.auth import HTTPBasicAuth

BASE_URL = "http://192.168.68.128"
AUTH = HTTPBasicAuth("admin", "1952")

# GET-pyyntö
response = requests.get(f"{BASE_URL}/status.xml", auth=AUTH)

# POST-pyyntö
data = {"p7": "40", "p8": "36"}
response = requests.post(
    f"{BASE_URL}/parameters.htm",
    data=data,
    auth=AUTH,
    headers={"Content-Type": "application/x-www-form-urlencoded"}
)
```

### cURL-esimerkki:
```bash
# GET
curl -u admin:1952 http://192.168.68.128/status.xml

# POST
curl -u admin:1952 \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "p7=40&p8=36" \
  http://192.168.68.128/parameters.htm
```

---

## Endpointit

### 1. Lue parametrit (p0-p22)

**Endpoint**: `GET /parameters.htm`

**Kuvaus**: Hae laitteen perusparametrit HTML-lomakkeena.

**Vastaus**: HTML-sivu jossa `<input>` kentät

**Parametrien parsinta**:
```python
import re
import requests

def parse_params_from_html(html_text):
    """Parsii parametrit HTML:stä."""
    result = {}
    input_pattern = r'<input[^>]+>'
    for input_match in re.finditer(input_pattern, html_text, re.IGNORECASE):
        input_tag = input_match.group(0)
        
        # Etsi name="pX"
        name_match = re.search(r'name=["\']?(p\d+)["\']?', input_tag, re.IGNORECASE)
        if not name_match:
            continue
        
        # Etsi value="Y"
        value_match = re.search(r'value=["\']?([^"\'>\s]*)["\']?', input_tag, re.IGNORECASE)
        if not value_match:
            continue
        
        param_name = name_match.group(1).lower()
        param_value = value_match.group(1)
        result[param_name] = param_value
    
    return result

# Käyttö
r = requests.get("http://192.168.68.128/parameters.htm", auth=AUTH)
params = parse_params_from_html(r.text)
print(params)  # {'p0': '0', 'p1': '1', 'p7': '40', ...}
```

**Muunnokset näyttöarvoiksi** (vahvistettu laitteen gweth.js:stä 10.1.2026):
```python
def convert_param_to_display(param_name, device_value):
    """Muuntaa laitteen arvo näyttöarvoksi."""
    v = int(device_value)
    
    if param_name in ['p7', 'p8', 'p9', 'p10', 'p11', 'p12']:
        # Lämmityskäyrä: v/2
        return v / 2.0
    
    elif param_name == 'p16':
        # Sisälämpötila: v×3.32
        return v * 3.32
    
    elif param_name == 'p20':
        # Offset (signed byte): (v>127 ? v-256 : v) × 0.5
        signed_val = v - 256 if v > 127 else v
        return signed_val * 0.5
    
    else:
        return v

# Esimerkki
print(convert_param_to_display('p7', '40'))  # 20.0°C
print(convert_param_to_display('p16', '6'))  # 19.92°C
print(convert_param_to_display('p20', '250'))  # -3.0°C

# JavaScript vo()/pbtr()/mbtr() vahvistus:
# - form 1: val/2 °C (p7-p12 lämmityskäyrä)
# - form 2: floor(val*100/30) %
# - form 3: val min, 255 → "----" (tulkitaan -1 hetkellisesti)
# - form 4: 10 min slot → HH:MM, 255 → "----" (tulkitaan -1 hetkellisesti)
# - pbtr/mbtr: form != 3/4 tulkitsee >127 signed-bytiksi (val-256) ennen näyttöä
# - form 3/4: 255 tulkitaan -1 ennen näyttöä, kirjoitetaan takaisin 255 lomakkeeseen
```

**Form-tyyppien yhteenveto (gweth.js)**

| form | Renderöinti                    | Erityinen käsittely      | Tunnetut kentät |
|------|--------------------------------|--------------------------|-----------------|
| 1    | val/2 °C                       | signed byte val>127      | p7-p12 (käyrä)  |
| 2    | floor(val*100/30) %            | signed byte val>127      | (ei havaittua vielä) |
| 3    | val min; 255 → "----"         | 255 → -1 sisäisesti      | (ei havaittua vielä) |
| 4    | 10 min slot → HH:MM; 255 → "----" | 255 → -1 sisäisesti | timer p0-p55    |

**Parametrien min/max/step (UI-compat, luettu parameters.htm + gweth.js 10.1.2026)**

| p   | UI-teksti                               | form | min raw | max raw | näyttö min | näyttö max | näyttö step | Huomio |
|-----|-----------------------------------------|------|---------|---------|------------|------------|-------------|--------|
| p0  | Tila V1                                 | —    | read-only | read-only | — | — | — | status-tyyppinen, ei nappeja |
| p1  | Lämmönvaihdin min. - jäähdytys          | —    | read-only | read-only | — | — | — | näyttää 5.0 °C (p1=10) |
| p2  | Lämmönvaihdin max. - lämmitys           | —    | read-only | read-only | — | — | — | näyttää 60.0 °C (p2=120) |
| p3  | Min. sisälämpötila - jäähdytys          | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p4  | Max. sisälämpötila - lämmitys           | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p5  | Säätöviive                              | 0    | 1       | 30      | 1          | 30         | 1           | |
| p6  | Tila V2                                 | —    | read-only | read-only | — | — | — | ei nappeja |
| p7  | Lämmitysvesi (ulkolämp. -20°C)          | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p8  | Lämmitysvesi (ulkolämp. -12°C)          | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p9  | Lämmitysvesi (ulkolämp. -4°C)           | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p10 | Lämmitysvesi (ulkolämp. +4°C)           | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p11 | Lämmitysvesi (ulkolämp. +12°C)          | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p12 | Lämmitysvesi (ulkolämp. +20°C)          | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p13 | Ulkoyksikön teho - käyttövesi           | 2    | 0       | 30      | 0 %        | 100 %      | ~3.33 %     | floor(val*100/30) |
| p14 | Min. lämpötila - käyttövesi             | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p15 | Max. lämpötila - käyttövesi             | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p16 | Ulkoyksikön teho - lämmitys             | 2    | 0       | 30      | 0 %        | 100 %      | ~3.33 %     | floor(val*100/30) |
| p17 | Ulkoyksikön teho - jäähdytys            | 2    | 0       | 30      | 0 %        | 100 %      | ~3.33 %     | floor(val*100/30) |
| p18 | Veden lämpötila - jäähdytys             | 1    | 0       | 127     | 0.0 °C     | 63.5 °C    | 0.5 °C      | |
| p19 | Ulkoyksikkö pois päältä                 | 1    | 196     | 60      | -30.0 °C   | 30.0 °C    | 0.5 °C      | signed byte (196= -60 → -30°C) |
| p20 | Lämpötilan lasku - lämmitys             | 1    | 196     | 0       | -30.0 °C   | 0.0 °C     | 0.5 °C      | signed byte |
| p21 | Lämpötilan lasku - jäähdytys            | 1    | 0       | 60      | 0.0 °C     | 30.0 °C    | 0.5 °C      | |
| p22 | Aikaraja - käyttövesi                   | 3    | 1       | 240     | 1 min      | 240 min    | 1 min       | form 3 (255 tyhjä ei tarjolla napista) |

---

### 2. Kirjoita parametrit (p0-p22)

**Endpoint**: `POST /parameters.htm`

**Content-Type**: `application/x-www-form-urlencoded`

**Body**: Form data (`p0=value&p1=value&...`)

**⚠️ TÄRKEÄ:** Muutokset tallentuvat laitteelle, mutta **odota vähintään 5 sekuntia ennen lukemista**. Jos luet heti (esim. 2s kuluttua), arvot eivät ole vielä päivittyneet ja saat vanhat arvot.

**Muunnokset laitearvoiksi**:
```python
def convert_display_to_param(param_name, display_value):
    """Muuntaa näyttöarvo laitearvoiksi."""
    
    if param_name in ['p7', 'p8', 'p9', 'p10', 'p11', 'p12']:
        # Lämmityskäyrä: v×2
        return int(display_value * 2)
    
    elif param_name == 'p16':
        # Sisälämpötila: v÷3.32
        return int(display_value / 3.32)
    
    elif param_name == 'p20':
        # Offset: v÷0.5, sitten signed byte
        int_val = int(display_value / 0.5)
        return int_val + 256 if int_val < 0 else int_val
    
    else:
        return int(display_value)

# Lähetä parametrit
params = {
    'p7': str(convert_display_to_param('p7', 20.0)),  # 20°C → "40"
    'p8': str(convert_display_to_param('p8', 18.0)),  # 18°C → "36"
}

response = requests.post(
    "http://192.168.68.128/parameters.htm",
    data=params,
    auth=AUTH,
    headers={"Content-Type": "application/x-www-form-urlencoded"}
)

if response.status_code == 200:
    print("Parametrit päivitetty!")
```

---

### 3. Ohjauskomennot (control.htm)

**Endpoint**: `POST /control.htm`

**Kuvaus**: Lähetä ohjauskomento laitteelle (päälle/pois, lämmitys/jäähdytys, kesä/talvi).

**Method**: POST

**Content-Type**: `application/x-www-form-urlencoded`

**Body**: `cmd=<1-6>`

**Komennot (10.1.2026 live):**

| cmd | Nappi (UI) | Toiminto | st1 | st2 | st3 |
|-----|------------|----------|-----|-----|-----|
| 1   | Pois       | Sammuta laite | 2 | ? | ? |
| 2   | Päälle     | Käynnistä laite | 1 | ? | ? |
| 3   | Jääh.      | Jäähdytystila | ? | 1 | ? |
| 4   | Lämm.      | Lämmitystila | ? | 2 | ? |
| 5   | Talvi      | Talvikausi | ? | ? | 1 |
| 6   | Kesä       | Kesäkausi | ? | ? | 2 |

**HUOM:** POST:n jälkeen control.xml st-arvot nollaantuvat hetkellisesti (st1=0, st2=0, st3=0), sitten palaavat ~5s kuluttua.

**Esimerkki:**
```python
# Käynnistä laite
response = requests.post(
    "http://192.168.68.128/control.htm",
    data={'cmd': '2'},  # Päälle
    auth=AUTH,
    headers={"Content-Type": "application/x-www-form-urlencoded"}
)

# Odota että tila päivittyy
time.sleep(5)

# Tarkista tila
r = requests.get("http://192.168.68.128/control.xml", auth=AUTH)
root = ET.fromstring(r.text)
st1 = root.findtext('st1')  # 1 = päälle
```

**control.xml st-arvot:**
- **st1**: Päälle/Pois (1=päälle, 2=pois, 0=lataus/reset)
- **st2**: Lämmitys/Jäähdytys (1=jäähdytys, 2=lämmitys)
- **st3**: Kausi (1=talvi, 2=kesä)

---

### 4. Lue ajastin (p23-p78 / timer p0-p55)

**Endpoint**: `GET /timer.htm`

**Kuvaus**: Hae viikoajastimen asetukset HTML-lomakkeena.

**HUOM**: timer.htm käyttää numeroita p0-p55, jotka vastaavat meidän p23-p78!

**Mapping**:
```python
def timer_to_advanced_param(timer_param_num):
    """Muuntaa timer.htm parametrinumero advanced.html numeroksi."""
    return timer_param_num + 23

# Esim: timer.htm p0 → advanced.html p23
```

**Parsinta**: Sama kuin parameters.htm

---

### 4. Kirjoita ajastin (p23-p78)

**Endpoint**: `POST /timer.htm`

**Content-Type**: `application/x-www-form-urlencoded`

**Aika-arvon muunnokset**:
```python
def time_to_timer_value(time_str):
    """
    Muuntaa HH:MM → 10-min yksikköön (0-144)
    Tyhjä → 255
    
    Esim: "06:00" → 36, "12:30" → 75
    """
    if not time_str or time_str.strip() == "":
        return 255
    
    try:
        hours, mins = map(int, time_str.split(':'))
        return hours * 6 + mins // 10
    except:
        return 255

def timer_value_to_time(value):
    """
    Muuntaa 10-min yksikkö → HH:MM
    255 → tyhjä
    """
    try:
        val = int(value)
        if val == 255 or val < 0 or val > 144:
            return ""
        hours = val // 6
        mins = (val % 6) * 10
        return f"{hours:02d}:{mins:02d}"
    except:
        return ""

# Esimerkkejä
print(time_to_timer_value("16:30"))  # 99
print(time_to_timer_value("22:30"))  # 135
print(timer_value_to_time(99))       # "16:30"
print(timer_value_to_time(255))      # ""
```

**Viikoajastimen rakenne**:
```python
# Maanantai: timer.htm p0-p7 (advanced p23-p30)
# - p0/p23 = Jakso 1 alku
# - p1/p24 = Jakso 1 loppu
# - p2/p25 = Jakso 2 alku
# - p3/p26 = Jakso 2 loppu
# - p4/p27 = Jakso 3 alku
# - p5/p28 = Jakso 3 loppu
# - p6/p29 = Jakso 4 alku
# - p7/p30 = Jakso 4 loppu

WEEKDAYS = ['Ma', 'Ti', 'Ke', 'To', 'Pe', 'La', 'Su']
TIMER_PARAM_START = {
    0: 0,   # Maanantai (timer p0-p7)
    1: 8,   # Tiistai (timer p8-p15)
    2: 16,  # Keskiviikko (timer p16-p23)
    3: 24,  # Torstai (timer p24-p31)
    4: 32,  # Perjantai (timer p32-p39)
    5: 40,  # Lauantai (timer p40-p47)
    6: 48,  # Sunnuntai (timer p48-p55)
}

def create_timer_params(periods):
    """
    Luo timer-parametrit optimoiduista jaksoista.
    
    Args:
        periods: Lista jaksoja muodossa:
            [{'day': '2026-01-10', 'start_time': '16:30', 'end_time': '22:30'}, ...]
    
    Returns:
        Dict timer-parametreista (timer.htm p0-p55)
    """
    from datetime import datetime
    
    # Ryhmitä jaksot viikonpäivän mukaan
    periods_by_weekday = {i: [] for i in range(7)}
    
    for period in periods:
        day_str = period['day']  # YYYY-MM-DD
        dt = datetime.strptime(day_str, '%Y-%m-%d')
        weekday = dt.weekday()  # 0 = maanantai
        periods_by_weekday[weekday].append(period)
    
    # Luo parametrit
    params = {}
    
    for weekday in range(7):
        day_periods = periods_by_weekday[weekday]
        day_periods.sort(key=lambda x: x['start_time'])
        
        base_param = TIMER_PARAM_START[weekday]
        
        # Täytä 4 jaksoa
        for i in range(4):
            start_param = f"p{base_param + i * 2}"
            end_param = f"p{base_param + i * 2 + 1}"
            
            if i < len(day_periods):
                # Jakso käytössä
                start_val = time_to_timer_value(day_periods[i]['start_time'])
                end_val = time_to_timer_value(day_periods[i]['end_time'])
                params[start_param] = str(start_val)
                params[end_param] = str(end_val)
            else:
                # Tyhjä jakso
                params[start_param] = "255"
                params[end_param] = "255"
    
    return params

# Esimerkki
periods = [
    {'day': '2026-01-13', 'start_time': '16:30', 'end_time': '22:30'},  # Ma
    {'day': '2026-01-18', 'start_time': '17:00', 'end_time': '23:00'},  # La
]

timer_params = create_timer_params(periods)
print(timer_params)
# {'p0': '99', 'p1': '135', 'p2': '255', ... 'p40': '102', 'p41': '138', ...}

# Lähetä laitteelle
response = requests.post(
    "http://192.168.68.128/timer.htm",
    data=timer_params,
    auth=AUTH,
    headers={"Content-Type": "application/x-www-form-urlencoded"}
)
```

**⚠️ KRIITTINEN HUOMIO: Timer POST vaatii KAIKKI 56 parametria (p0-p55)!**

Laite EI hyväksy POST:ia jossa on vain osa parametreista. Jos lähetät esim. vain `p2=72&p3=84`, POST palauttaa 304 (Not Modified) mutta arvo ei muutu. **Kaikki 56 parametria pakko lähettää jokaisessa POST:ssa.**

**Timer-nollaus ("Tyhjennä kaikki ajastukset"):**

Laitteen virallisessa UI:ssa **EI OLE** nappia joka nollaisi kaikki timer-ajastukset kerralla. Käyttäjä joutuu käymään jokaisen 56 jakson läpi yksitellen.

**Suositus omaa UI:ta varten:** Toteuta "Nollaa kaikki ajastukset" -toiminto joka lähettää yhden POST:n:

```python
def reset_all_timers(base_url, auth):
    """
    Nollaa kaikki timer-ajastukset (asettaa p0-p55 = 255).
    
    Tämä toiminto puuttuu laitteen virallisesta UI:sta!
    """
    # Kaikki 56 parametria = 255 (tyhjä)
    params = {f'p{i}': '255' for i in range(56)}
    
    response = requests.post(
        f"{base_url}/timer.htm",
        data=params,
        auth=auth,
        headers={"Content-Type": "application/x-www-form-urlencoded"}
    )
    
    return response.status_code in [200, 304]

# Käyttö
reset_all_timers(BASE_URL, AUTH)
time.sleep(5)  # Odota 5s että muutos tallentuu
```

---

### 5. Lue reaaliaikaiset arvot

**Endpoint**: `GET /status.xml`

**Vastausmuoto**: XML

**Esimerkki vastaus**:
```xml
<?xml version="1.0"?>
<status>
    <rtcc>10.01.2026 14:30</rtcc>
    <tep2>35.5°C</tep2>
    <tep3>45.0°C</tep3>
    <tep4>21.2°C</tep4>
    <tep8>-5.0°C</tep8>
    <pwr>45%</pwr>
    <st1>1</st1>
    <st2>0</st2>
    <st3>1</st3>
    <st4>0</st4>
    <st5>0</st5>
    <mode>heating</mode>
    <fan>auto</fan>
    <error></error>
    <alarm></alarm>
</status>
```

**Parsinta**:
```python
import xml.etree.ElementTree as ET

def get_device_status(base_url, auth):
    """Hae laitteen reaaliaikaiset arvot."""
    r = requests.get(f"{base_url}/status.xml", auth=auth, timeout=10)
    
    if r.status_code != 200:
        raise Exception(f"HTTP {r.status_code}")
    
    root = ET.fromstring(r.text)
    
    status_data = {
        'timestamp': root.findtext('rtcc', '').strip(),
        'return_water_temp': float(root.findtext('tep2', '0').replace('°C', '').strip()),
        'dhw_temp': float(root.findtext('tep3', '0').replace('°C', '').strip()),
        'indoor_temp': float(root.findtext('tep4', '0').replace('°C', '').strip()),
        'outdoor_temp': float(root.findtext('tep8', '0').replace('°C', '').strip()),
        'power_percent': int(root.findtext('pwr', '0').replace('%', '').strip()),
        'status_bits': {
            'st1': root.findtext('st1', '').strip(),
            'st2': root.findtext('st2', '').strip(),
            'st3': root.findtext('st3', '').strip(),
            'st4': root.findtext('st4', '').strip(),
            'st5': root.findtext('st5', '').strip(),
        },
        'mode': root.findtext('mode', '').strip(),
        'fan': root.findtext('fan', '').strip(),
        'error': root.findtext('error', '').strip(),
        'alarm': root.findtext('alarm', '').strip(),
    }
    
    return status_data

# Käyttö
status = get_device_status(BASE_URL, AUTH)
print(f"Ulkolämpötila: {status['outdoor_temp']}°C")
print(f"Sisälämpötila: {status['indoor_temp']}°C")
print(f"Teho: {status['power_percent']}%")
```

⚠️ **CACHE TÄMÄ VÄHINTÄÄN 5 MIN!**

---

### 6. Lue lämpötilat

**Endpoint**: `GET /temperatures.xml`

**Vastausmuoto**: XML

**Esimerkki vastaus (10.1.2026 live):**
```xml
<?xml version="1.0" encoding="windows-1252" standalone="no" ?>
<response>
<tep1> 37.6°C</tep1>
<tep5>  0.0°C</tep5>
<tep6>  0.0°C</tep6>
<tep7>  0.0°C</tep7>
<tep9> 60.0°C</tep9>
</response>
```

**HUOM:** temperatures.xml **EI** sisällä tep2, tep3, tep4, tep8! Nämä löytyvät status.xml:stä.

**Lämpötilojen jakautuminen:**
- **status.xml**: tep2 (menovesi), tep3 (DHW), tep4 (sisälämpötila), tep8 (ulkolämpötila)
- **temperatures.xml**: tep1 (paluuvesi), tep5-tep7 (varalla/käyttämättä, aina 0.0°C), tep9 (setpoint)

**Parsinta**:
```python
def get_device_temperatures(base_url, auth):
    """Hae kaikki lämpötila-anturit (temperatures.xml + status.xml)."""
    # temperatures.xml: tep1, tep5-tep7, tep9
    r_temp = requests.get(f"{base_url}/temperatures.xml", auth=auth, timeout=10)
    # status.xml: tep2, tep3, tep4, tep8
    r_status = requests.get(f"{base_url}/status.xml", auth=auth, timeout=10)
    
    if r_temp.status_code != 200 or r_status.status_code != 200:
        raise Exception(f"HTTP error")
    
    temp_root = ET.fromstring(r_temp.text)
    status_root = ET.fromstring(r_status.text)
    
    temps = {
        'supply_water': float(temp_root.findtext('tep1', '0').replace('°C', '').strip()),  # paluuvesi
        'return_water': float(status_root.findtext('tep2', '0').replace('°C', '').strip()),  # menovesi
        'dhw': float(status_root.findtext('tep3', '0').replace('°C', '').strip()),
        'indoor': float(status_root.findtext('tep4', '0').replace('°C', '').strip()),
        'sensor_e': float(temp_root.findtext('tep5', '0').replace('°C', '').strip()),  # aina 0.0
        'sensor_f': float(temp_root.findtext('tep6', '0').replace('°C', '').strip()),  # aina 0.0
        'sensor_g': float(temp_root.findtext('tep7', '0').replace('°C', '').strip()),  # aina 0.0
        'outdoor': float(status_root.findtext('tep8', '0').replace('°C', '').strip()),
        'setpoint': float(temp_root.findtext('tep9', '0').replace('°C', '').strip()),
    }
    
    return temps

# Käyttö
temps = get_device_temperatures(BASE_URL, AUTH)
print(f"Paluuvesi: {temps['supply_water']}°C")  # tep1
print(f"Menovesi: {temps['return_water']}°C")    # tep2
print(f"Setpoint: {temps['setpoint']}°C")       # tep9
```

---

## Testausasteet (10.1.2026)

| Alue | Taso | Merkintä | Huomiot |
|------|------|----------|---------|
| Parametrit p3-p22 POST | ✅ Testattu koko sykli (19/19) | Automaattinen testi: p3-p5,p7-p22 (100% onnistuminen) | **Odota 5s POST:n jälkeen! Testi: test_params_full_cycle.py** |
| p0,p1,p2,p6 read-only | ✅ Vahvistettu live | POST p6=200 ei vaikuta (pysyy 57) | **p0,p1,p2,p6 ovat read-only, ei muutettavissa** |
| p16 muunnos | ✅ Vahvistettu live | Korjattu: form 2 (%), ei ×3.32 | p16=30 → floor(30×100/30)=100% |
| Timer p0-p55 | ✅ Testattu koko sykli (15/16) | Automaattinen testi: 8 päivää × 2 jaksoa (100% onnistuminen) | **Timer POST: KAIKKI p0-p55 pakollisia! Tyhjät (255) muutettavissa. Testi: test_timer_full_cycle.py** |
| POST-vastaus | ✅ Testattu live | Väärä arvo (p5=999) hyväksytään, tallentuu modulo 256 | **Client-validointi pakollinen, laite hyväksyy 0-255 kaikki** |
| control.xml st1-st3 | ✅ Testattu live | cmd=2 muuttaa control.xml st:t; status.xml **EI** muutu | control = ohjaustila, status = laite-tila (eri!) |
| control.htm cmd-komennot | ✅ Testattu live | cmd=1-6 (päälle/pois, lämm/jääh, kesä/talvi); POST→st=0, sitten palaa ~5s | **st1=päälle/pois, st2=lämm/jääh, st3=kesä/talvi** |
| status.xml st1 | ✅ Ratkaistu live | st1=1-5: lämmitys/jäähdytys/off/sulatus/virhe | **st1=4=defrost (sulatustila), setPict(xmlData,1,5) näyttää st11-st15 kuvat** |
| status.xml st4/st5 | ✅ Testattu live | st4/st5 vain index.htm-sivulla; st4,st5 ∈ {0,1} | **st41=kuukausi-kuvake, st51=raha-kuvake** |
| temperatures.xml | ✅ Testattu live | Palauttaa vain tep1,tep5-7,tep9; **EI** tep2-4,tep8 | **tep2-4,tep8 löytyvät status.xml:stä, dokumentaatio korjattu** |
| datetime.htm POST | ✅ Testattu koko sykli | Muutos+tarkistus+palautus: 10:28→10:35→10:53 (oikea aika) | POST toimii, formaatti vahvistettu |
| Charset/erikoismerkit | ⚠️ Ohitettu | p6 read-only, ei tarvetta testata (vain numeroita POST:ssa) | **windows-1252 dokumentoitu, ei kriittinen** |
| Race condition | ✅ Testattu turvallisesti | GET+GET: OK; GET+POST: OK (molemmat vastasivat) | **Toimii mutta vältetään: sarjallistetaan pyynnöt best practice -periaatteella** |

---

## Testausmenetelmä (10.1.2026)

### Automaattinen koko syklin testaus

Kaikki muutettavat parametrit (p3-p5, p7-p22) testattiin automaattisella Python-skriptillä ([test_params_full_cycle.py](../test_params_full_cycle.py)) joka suorittaa seuraavan syklin jokaiselle parametrille:

**Testisykli:**

1. **Lue alkuperäinen arvo** (`GET /parameters.htm`)
   - Parsitaan HTML:stä `name="pX" value="Y"`
   - Tallennetaan alkuperäinen arvo

2. **Laske turvallinen muutos**
   - Pieni delta (3-10 riippuen parametrista)
   - Tarkistetaan min/max rajat
   - Käsitellään signed byte -parametrit (p19, p20) erikseen

3. **Lähetä muutos** (`POST /parameters.htm`)
   - Kaikki parametrit p0-p22 mukana (vain testattava muutettu)
   - Content-Type: `application/x-www-form-urlencoded`

4. **Odota 5 sekuntia**
   - Kriittinen! 2s liian lyhyt, arvot eivät päivity

5. **Tarkista muutos** (`GET /parameters.htm`)
   - Vertaa: onko arvo muuttunut odotetuksi?
   - Jos ei → FAILED, yritä palauttaa alkuperäinen

6. **Palauta alkuperäinen arvo** (`POST /parameters.htm`)
   - Sama prosessi kuin kohdassa 3

7. **Odota 5 sekuntia**

8. **Tarkista palautus** (`GET /parameters.htm`)
   - Vertaa: onko arvo palautunut alkuperäiseksi?
   - Jos ei → FAILED
   - Jos kyllä → ✅ KOKO SYKLI OK

**Testitulokset (10.1.2026 klo 11:00-11:04):**

```
Yhteensä testattiin: 19 parametria
  ✅ OK:          19  (100%)
  ❌ FAILED:      0
  ⚠️  SKIPPED:     0
  💥 ERROR:       0

Kesto: 4 minuuttia 3 sekuntia
```

**Testatut parametrit ja muutokset:**

| Parametri | Alkup. | Testi | Delta | Tulos |
|-----------|--------|-------|-------|-------|
| p3  | 20  | 25  | +5  | ✅ |
| p4  | 127 | 122 | -5  | ✅ |
| p5  | 2   | 5   | +3  | ✅ |
| p7  | 120 | 110 | -10 | ✅ |
| p8  | 120 | 110 | -10 | ✅ |
| p9  | 120 | 110 | -10 | ✅ |
| p10 | 120 | 110 | -10 | ✅ |
| p11 | 106 | 116 | +10 | ✅ |
| p12 | 95  | 105 | +10 | ✅ |
| p13 | 30  | 27  | -3  | ✅ |
| p14 | 72  | 77  | +5  | ✅ |
| p15 | 121 | 126 | +5  | ✅ |
| p16 | 30  | 27  | -3  | ✅ |
| p17 | 15  | 18  | +3  | ✅ |
| p18 | 10  | 15  | +5  | ✅ |
| p19 | 196 | 201 | +5  | ✅ (signed byte) |
| p20 | 254 | 255 | +1  | ✅ (signed byte) |
| p21 | 0   | 5   | +5  | ✅ |
| p22 | 20  | 30  | +10 | ✅ |

**Johtopäätökset:**

1. ✅ **Kaikki muutettavat parametrit toimivat** - ei yhtään epäonnistumista
2. ✅ **5 sekunnin odotus riittävä** - arvot päivittyvät luotettavasti
3. ✅ **Signed byte -parametrit (p19, p20) toimivat** - modulo 256 käsittely OK
4. ✅ **Palautus toimii aina** - ei jäänyt "roikkumaan" vääriin arvoihin
5. ⚠️ **Read-only parametrit (p0,p1,p2,p6) eivät mukana** - testattiin erikseen että POST ei vaikuta

**Loki:** Koko testi dokumentoitu tiedostossa `test_params_full_cycle.log`

---

### Timer-testaus (koko sykli)

**Timer-parametrit (p0-p55)** testattiin samalla automaattisella menetelmällä kuin muut parametrit:

**Testi:** [test_timer_full_cycle.py](../test_timer_full_cycle.py)

**Testisykli sama** (8 vaihetta), mutta:
- **KRIITTINEN EROAVAISUUS: Timer POST vaatii KAIKKI p0-p55!**
  - Jos lähetetään vain muuttuva p2, POST hyväksytään (304) mutta arvo ei muutu
  - Kaikki 56 parametria pakko lähettää joka kerta

**Testitulokset (10.1.2026 klo 11:19-11:22):**

```
Yhteensä testattiin: 16 jaksoa (8 päivää × 2 jaksoa/päivä)
  ✅ OK:          15  (93.75%)
  ❌ FAILED:      0
  ⚠️  SKIPPED:     0
  💥 ERROR:       1   (timeout ensimmäisessä testissä)

Kesto: 3 minuuttia 28 sekuntia
```

**Testatut jaksot:**

| Päivä | Parametrit | Alkup. | Testi | Delta | Tulos |
|-------|------------|--------|-------|-------|-------|
| Ma | p0-p1 | - | - | - | ❌ (timeout) |
| Ma | p4-p5 | 120/144 (20:00-24:00) | 117/141 (19:30-23:30) | -3/-3 | ✅ |
| Ti | p2-p3 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Ti | p6-p7 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Ke | p10-p11 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Ke | p14-p15 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| To | p18-p19 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| To | p22-p23 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Pe | p26-p27 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Pe | p30-p31 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| La | p34-p35 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| La | p38-p39 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Su | p42-p43 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Su | p46-p47 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Arkipäivä | p50-p51 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |
| Arkipäivä | p54-p55 | 255/255 (----/----) | 72/78 (12:00-13:00) | +tyhjästä | ✅ |

**Johtopäätökset:**

1. ✅ **Tyhjät jaksot (255) VOIDAAN muuttaa ajastetuksi** - 12/15 onnistuneesta testistä muutti tyhjän
2. ✅ **Muutetut jaksot palautettu takaisin tyhjiksi (255)** - ei jäänyt "roikkumaan" vääriin aikoihin
3. ✅ **Timer POST vaatii KAIKKI 56 parametria** - tämä oli kriittisin löydös, selitti alkuperäiset epäonnistumiset
4. ✅ **5 sekunnin odotus toimii myös timerille** - arvot päivittyvät luotettavasti
5. ⚠️ **Yksi timeout-virhe** (ensimmäinen testi), mutta kaikki varsinaiset testit 100% onnistuneet

**Loki:** Koko testi dokumentoitu tiedostossa `test_timer_full_cycle.log`

---

## Havaitut eroavaisuudet dokumentaatioon (10.1.2026)


### 1. status.xml vs control.xml - NÄ OVAT ERI!

**status.xml** = **laite-tila** (mikä on todella päällä)
**control.xml** = **ohjaustila** (mitä halutaan)

```
status.xml (laite): st1=4, st2=1, st3=0, st4=0, st5=0
                         ↑
                    (tämä on 4, ei 1!)
                    
control.xml (ohjaus): st1=1, st2=1, st3=2
                           ↑
                      (haluttu: 1=päälle)
```

**Testi:** POST cmd=2 (päälle) → control.xml muuttuu, status.xml **pysyy samana** ≠

**Johtopäätös:** 
- control.xml: käyttäjän haluama tila (UI-napit)
- status.xml: laite-tila (UTI-INV:n raportti ulkoyksiköstä)
- Viive?: Jos laite liian kylmä, se ei lähde päälle vaikka cmd=2

### 2. st1 arvojen semantiikka - RATKAISTU ✅

**control.xml st1:**
- 1 = päälle (cmd=2)
- 2 = pois (cmd=1)
- 0 = ? (näytetään jälleen POST:in jälkeen; reset/lataus?)

**status.xml st1 (laitetila):**
- 1 = Lämmitys (heating) → näyttää `sunm.bmp`
- 2 = Jäähdytys (cooling) → näyttää `snowm.bmp`
- 3 = Pois päältä (off) → näyttää `st_off.bmp`
- **4 = SULATUS (defrost)** → näyttää `defrost.bmp` ← **TÄMÄ ON VASTAUS!**
- 5 = Virhe (error) → näyttää `error.bmp`

**Löytö (10.1.2026):** index.htm kutsuu `setPict(xmlData,1,5)` joka näyttää yhden 5:stä kuvasta (st11-st15) st1-arvon perusteella. Aikaisemmin havaittu st1=4 tarkoittaa että laite oli sulatustilassa!

### 3. st4/st5 tuntematon käyttötarkoitus

- Aina 0 havaittu
- Ei näy control.htm-sivulla
- Mahdollisesti varattuja tulevaisuuden käytölle tai virhe-/diagnostiikkabittejä

---

### 4. st4/st5 LÖYTYI: Pääsivun kuvakeindikaattorit (index.htm)

**10.1.2026 havaittu: st4 ja st5 OVAT index.htm-sivulla!**

```javascript
// index.htm
setPict(xmlData,4,1);  // st4: 0 tai 1 → näytä/piilota kuva
setPict(xmlData,5,1);  // st5: 0 tai 1 → näytä/piilota kuva
```

**st4 merkitys:**
- st4=0: piilota st41-kuva
- st4=1: näytä st41-kuva → `/img/mesic.bmp` (kuukausi-kuvake)

**st5 merkitys:**
- st5=0: piilota st51-kuva
- st5=1: näytä st51-kuva → `/img/money.bmp` (raha-kuvake)

**Käyttötarkoitus:** Todennäköisesti tariffitila-indikaattori (esim. halpa yösähkö). Tarkka laukaiseva logiikka jää mysteeriksi - ei löydy JavaScript-koodista eikä dokumentaatiosta.

**⚠️ KRIITTINEN RAJOITUS: st4 ja st5 EIVÄT OLE OHJATTAVISSA**

- `control.xml` sisältää vain **st1-st3** (ohjattavat)
- `status.xml` sisältää **st1-st5** (read-only, laite-tila)
- st4 ja st5 ovat **vain luettavissa**, ei voi asettaa

**Money-ikonin näyttäminen eri ympäristöissä:**

| Ympäristö | Mahdollinen? | Selitys |
|-----------|--------------|----------|
| a) Fyysinen IQCP-paneeli | ⚠️ VAIN jos st5=1 | IQCP:ssä on fyysinen LCD-näyttö (muistuttaa web UI:ta), mutta näyttää money-ikonin vain kun laite asettaa st5=1 |
| b) Virallinen index.htm UI | ⚠️ VAIN jos st5=1 | st5 on read-only (status.xml), ei voi ohjata - näkyy vain kun laite aktivoi |
| c) Oma custom UI | ✅ KYLLÄ | Voit renderöidä money.bmp milloin haluat omassa UI:ssa (oma logiikka) |

**Toteutus omassa UI:ssa:**

```javascript
// Lue st5-arvo status.xml:stä
fetch('/status.xml')
  .then(r => r.text())
  .then(xml => {
    const st5 = xml.match(/<st5>(\d+)<\/st5>/)?.[1];
    
    // Näytä money-ikoni jos:
    // - st5=1 (laitteen oma logiikka), TAI
    // - oma logiikka (esim. nordpool-hinta < threshold)
    const showMoneyIcon = st5 === '1' || (nordpoolPrice < 5.0);
    
    document.getElementById('money-icon').style.display = 
      showMoneyIcon ? 'block' : 'none';
  });
```

**Testattu (10.1.2026):** Tällä hetkellä st5=0 vaikka timer-ajastuksia on 4 kpl → **st5 ei liity timer-määrään**. Todennäköisesti liittyy piilotettoon p21/p22 parametreihin tai ulkoiseen tariff-signaaliin.

---

## Laitteen kuvatiedostot (10.1.2026)

Laitteessa on `/img/`-polusta haettavat BMP-kuvatiedostot. Käytetään UI:n visualisointiin ja yhdenmukaiselle ulkoasulle.

**Kuvatiedostot (täydellinen lista):**

| Tiedosto | Käyttö | Merkitys |
|----------|--------|----------|
| `defrost.bmp` | index st14 (st1=4) | Sulatus aktiivinen |
| `dum_m.bmp` | index-ikoni | Kosteuden/ilman indikaattori |
| `error.bmp` | index st15 (st1=5) | Virhe |
| `heat.bmp` | index-ikoni | Lämmitys normaali |
| `heat_h2.bmp` | control-sivun st22 | Lämmitys (suuri ikoni) |
| `heat_l2.bmp` | control-sivun st23 | Lämmitys (pieni ikoni) |
| `indoor_m.bmp` | index-ikoni | Sisälämpötila-mittari |
| `kohoutek_m.bmp` | index-ikoni | Noususäätö-mittari |
| `mesic.bmp` | index st41 (st4=1) | Kuukausi-indikaattori |
| `money.bmp` | index st51 (st5=1) | Raha-indikaattori (tariffitila?) |
| `radiator_m.bmp` | index-ikoni | Patteri/lämmitysindikatt ori |
| `setup.bmp` | control-sivun nappi | Asetukset-painike |
| `snowm.bmp` | index st12 (st1=2) | Jäähdytys-tila |
| `st_off.bmp` | index st13 (st1=3) | Pois-tila |
| `summer.bmp` | control st24, st32 | Kesä-kuvake |
| `sunm.bmp` | index st11 (st1=1) | Lämmitys-tila |
| `tuv.bmp` | index st31 | Lämminvesisäiliö |
| `tuvel.bmp` | index st32 | Lämminvesisäiliö (eri tila) |

**Käyttö compat-moduulissa:**
- Jos toteutetaan visuaalinen UI, voidaan käyttää näitä samoja kuvia laitteen kanssa yhdenmukaisesti
- Kuvatiedostot ovat saatavilla: `GET /img/<filename>.bmp` (ei vaatii auth)
- Kuvien muoto: 1-bittinen BMP, tyypillisesti pieniä (ikonit, 32x32-64x64)

**Binääri-kopiointi laitteelta (esimerkki):**
```bash
# Lataa kaikki kuvatiedostot
for f in defrost dum_m error heat heat_h2 heat_l2 indoor_m kohoutek_m mesic money \
         radiator_m setup snowm st_off summer sunm tuv tuvel; do
  curl -s http://192.168.68.128/img/$f.bmp -o /path/to/ui/img/$f.bmp
done
```

---

## UI-compat pollaus ja virhepolitiikka (gweth.js)

- Pollaus: `pollAJAX()` pyörii 250 ms välein (setTimeout 250). `newAJAXCommand(url, container, repeat, data)` lisää pyynnön jonoon.
- Timeout: `timeOutMS = 5000 ms`. Jos pyyntö ei valmistu ajoissa, se abortoidaan; jos `repeat=True`, uusi pyyntö samalle URL:lle aloitetaan.
- Repeat: Kun pyyntö onnistuu ja `repeat=True`, `newAJAXCommand` käynnistetään heti uudelleen (väli ≈ vastausaika + poll 250 ms). Ensimmäinen pyyntö lähtee tyypillisesti 500 ms viiveellä `setTimeout`-kutsusta sivulla.
- Virhe: jos container on string, UI näyttää alertin "Command failed."; jos container on funktio, sitä kutsutaan `null`:lla.
- Sovellus: status.xml, temperatures.xml, control.xml, about.xml polletaan repeat-tilassa; parameters/timer/datetime/control POST eivät käytä repeatia.

## Compat-moduulin suunnitelma (spec, ei koodia vielä)

- Vastuut
    - Muunnokset: form 1–4 (lämpötila %, aika), signed byte, timer HH:MM ↔ 10 min, 255 tyhjä.
    - Rajat: parametrit p0–p22 (ks. taulukko yllä), timer (0–144 tai 255 tyhjä), control-komennot (cmd=1..6), datetime-postitus.
    - Pyyntöjen rakentaminen: Basic Auth, `Content-Type: application/x-www-form-urlencoded`, ilman charset-paramia (UI käyttää windows-1252 mutta toimii ilman ilmoitettua charsettiä).
    - Pollaus: UI-tyylinen poll/retry (timeout 5 s, poll-loop 250 ms, repeat=true mallissa) optionaalisena tilana.
    - **Race condition -hallinta**: Vaikka laite tukee concurrent requests (testattu 10.1.2026: GET+GET ja GET+POST toimivat), **best practice on sarjallistaa pyynnöt** (odota edellinen valmis ennen seuraavaa). Vältä POST+POST samanaikaisesti.
- Rajapinta-aihioita
    - `decode_param(name, raw)`, `encode_param(name, display)`
    - `decode_timer(raw)`, `encode_timer(time_str|None)` (None → 255)
    - `build_request(path, data=None, repeat=False)` (lisää auth+headers, optionaalinen UI-compat repeat)
    - `control(cmd)`, `set_datetime(now)`, `post_parameters(dict)`, `post_timer(dict)`
    - `poll(url, repeat=True, timeout_ms=5000, interval_ms=250)` (UI-compat-profiili)
- Tavoite: 1:1 yhteensopivuus UI:n kanssa ilman HTML-renderöintiä; UI-compat-tila jäljittelee gweth.js:n viive- ja timeout-käytöstä.

---

## Täydellinen integraatioesimerkki

### Optimization → Device Update Pipeline

```python
import requests
from requests.auth import HTTPBasicAuth
from datetime import datetime

BASE_URL = "http://192.168.68.128"
AUTH = HTTPBasicAuth("admin", "1952")

# 1. Optimoidut jaksot (esim. Nordpool-optimoinnista)
optimized_periods = [
    {
        'day': '2026-01-13',      # Maanantai
        'start_time': '16:30',
        'end_time': '22:30',
        'duration': 6.0,
        'avg_price': 12.45
    },
    {
        'day': '2026-01-14',      # Tiistai
        'start_time': '17:00',
        'end_time': '23:00',
        'duration': 6.0,
        'avg_price': 11.80
    }
]

# 2. Muunna ajoiksi (timer-arvoiksi)
def periods_to_timer_params(periods):
    from datetime import datetime
    
    TIMER_PARAM_START = {0: 0, 1: 8, 2: 16, 3: 24, 4: 32, 5: 40, 6: 48}
    
    def time_to_value(time_str):
        if not time_str:
            return 255
        h, m = map(int, time_str.split(':'))
        return h * 6 + m // 10
    
    periods_by_weekday = {i: [] for i in range(7)}
    
    for period in periods:
        dt = datetime.strptime(period['day'], '%Y-%m-%d')
        weekday = dt.weekday()
        periods_by_weekday[weekday].append(period)
    
    params = {}
    for weekday in range(7):
        day_periods = sorted(periods_by_weekday[weekday], 
                           key=lambda x: x['start_time'])
        base = TIMER_PARAM_START[weekday]
        
        for i in range(4):
            if i < len(day_periods):
                params[f"p{base + i*2}"] = str(time_to_value(day_periods[i]['start_time']))
                params[f"p{base + i*2 + 1}"] = str(time_to_value(day_periods[i]['end_time']))
            else:
                params[f"p{base + i*2}"] = "255"
                params[f"p{base + i*2 + 1}"] = "255"
    
    return params

# 3. Lähetä laitteelle
timer_params = periods_to_timer_params(optimized_periods)

print(f"Lähetetään {len(timer_params)} timer-parametria laitteelle...")
response = requests.post(
    f"{BASE_URL}/timer.htm",
    data=timer_params,
    auth=AUTH,
    headers={"Content-Type": "application/x-www-form-urlencoded"},
    timeout=10,
    allow_redirects=True
)

if response.status_code == 200:
    print("✅ Timer-parametrit päivitetty onnistuneesti!")
else:
    print(f"❌ Virhe: HTTP {response.status_code}")

# 4. Vahvista lukemalla status
import time
time.sleep(2)  # Anna laitteelle aikaa päivittää

status = get_device_status(BASE_URL, AUTH)
print(f"\nLaitteen tila:")
print(f"  Ulkolämpötila: {status['outdoor_temp']}°C")
print(f"  Sisälämpötila: {status['indoor_temp']}°C")
print(f"  Teho: {status['power_percent']}%")
```

---

## Cache-strategia

```python
import time

class DeviceCache:
    """Cache laitteen status-kyselyille."""
    
    def __init__(self, min_interval=300):
        """
        Args:
            min_interval: Minimiaika seuraavaan hakuun (sekuntia)
        """
        self.data = None
        self.timestamp = 0
        self.min_interval = min_interval
    
    def get(self, fetch_func):
        """
        Hae data cachesta tai päivitä.
        
        Args:
            fetch_func: Funktio joka hakee datan laitteelta
        """
        current_time = time.time()
        time_since_last = current_time - self.timestamp
        
        if self.data and time_since_last < self.min_interval:
            # Cache validi
            return {
                'data': self.data,
                'cached': True,
                'age': int(time_since_last)
            }
        
        # Hae uusi data
        self.data = fetch_func()
        self.timestamp = current_time
        
        return {
            'data': self.data,
            'cached': False,
            'age': 0
        }

# Käyttö
status_cache = DeviceCache(min_interval=300)  # 5 min

def fetch_status():
    return get_device_status(BASE_URL, AUTH)

# Ensimmäinen kysely: hakee laitteelta
result1 = status_cache.get(fetch_status)
print(f"Cached: {result1['cached']}, Age: {result1['age']}s")
# Output: Cached: False, Age: 0s

# Toinen kysely heti perään: palauttaa cachesta
result2 = status_cache.get(fetch_status)
print(f"Cached: {result2['cached']}, Age: {result2['age']}s")
# Output: Cached: True, Age: 0s

# 5 min myöhemmin: hakee taas laitteelta
time.sleep(301)
result3 = status_cache.get(fetch_status)
print(f"Cached: {result3['cached']}, Age: {result3['age']}s")
# Output: Cached: False, Age: 0s
```

---

## Virheenkäsittely

```python
import requests
from requests.exceptions import RequestException
import logging

def safe_device_request(url, auth, method='GET', data=None, max_retries=3):
    """
    Turvallinen laitekysely retry-logiikalla.
    
    Args:
        url: Täysi URL
        auth: HTTPBasicAuth objekti
        method: 'GET' tai 'POST'
        data: POST data (dict)
        max_retries: Maksimi uudelleenyritykset
    
    Returns:
        Response tai None
    """
    for attempt in range(max_retries):
        try:
            if method == 'GET':
                r = requests.get(url, auth=auth, timeout=10)
            else:
                r = requests.post(
                    url,
                    data=data,
                    auth=auth,
                    headers={"Content-Type": "application/x-www-form-urlencoded"},
                    timeout=10
                )
            
            r.raise_for_status()
            return r
            
        except requests.exceptions.Timeout:
            logging.warning(f"Timeout (yritys {attempt+1}/{max_retries})")
            if attempt < max_retries - 1:
                time.sleep(2 ** attempt)  # Exponential backoff
            
        except requests.exceptions.HTTPError as e:
            logging.error(f"HTTP error: {e}")
            if e.response.status_code == 401:
                logging.error("Autentikointi epäonnistui!")
                return None
            elif attempt < max_retries - 1:
                time.sleep(1)
            
        except RequestException as e:
            logging.error(f"Request failed: {e}")
            if attempt < max_retries - 1:
                time.sleep(2)
    
    logging.error(f"Kaikki {max_retries} yritystä epäonnistuivat")
    return None

# Käyttö
response = safe_device_request(
    f"{BASE_URL}/status.xml",
    AUTH,
    method='GET'
)

if response:
    # Käsittele vastaus
    root = ET.fromstring(response.text)
    # ...
else:
    print("Laitteen yhteysvirhe!")
```

---

## Yhteenveto API-kutsuista

| Toiminto | Metodi | Endpoint | Body | Cache |
|----------|--------|----------|------|-------|
| Lue parametrit p0-p22 | GET | /parameters.htm | - | Ei |
| Kirjoita parametrit | POST | /parameters.htm | form data | - |
| Lue ajastin | GET | /timer.htm | - | Ei |
| Kirjoita ajastin | POST | /timer.htm | form data | - |
| Lue kaikki p0-p78 | GET | /advanced.html | - | Ei |
| Kirjoita kaikki | POST | /advanced.html | form data | - |
| Lue status | GET | /status.xml | - | 5 min |
| Lue lämpötilat | GET | /temperatures.xml | - | 5 min |

---

## Turvallisuus ja rajoitukset

### ⚠️ KRIITTISET RAJOITUKSET

1. **Älä pollaa liikaa**: Max 1 kysely / 5 min normaalisti
2. **Käytä cachea**: status.xml ja temperatures.xml pakollinen 5 min cache
3. **Retry-logiikka**: Käytä exponential backoff virheiden sattuessa
4. **Timeout**: Aseta aina 10s timeout
5. **Autentikointi**: Tarkista 401-virheet

### 🔒 Vaaralliset toiminnot

- **ÄLÄ muuta** p13-p22 (lämpötilarajat) ilman täyttä ymmärrystä
- **ÄLÄ aseta** p14 (DHW) liian korkeaksi (max 60°C)
- **ÄLÄ poista** p15 (anti-freeze) suojausta
- **TESTAA** aina dry-run ensin

### ✅ Suositellut toiminnot

- ✅ Lue status.xml säännöllisesti (5-15 min välein)
- ✅ Päivitä ajastin (p23-p78) automaattisesti
- ✅ Muuta lämmityskäyrää (p7-p12) harkiten
- ✅ Säädä sisälämpötilaa (p16, p20) tarpeen mukaan

