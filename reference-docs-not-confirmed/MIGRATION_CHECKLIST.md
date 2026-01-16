# Migration Checklist - Siirtyminen uusiin API-moduuleihin

Tämä dokumentti sisältää tarkan suunnitelman vanhojen toteutusten korvaamiseksi.

## Tilanne (2026-01-10)

✅ **Valmis:**
- device_api moduuli (780+ riviä)
- price_api moduuli (420+ riviä)
- Dokumentaatio (README, SAFETY, API_MODULES)

⚠️ **Käytössä vanhat toteutukset:**
- fetch_nordpool.py (3 tiedostoa käyttää)
- Suorat HTTP-kutsut testidstossa

---

## Vaihe 1: Päivitä fetch_nordpool.py käyttäjät

### 1.1 web_gui.py

**Tiedosto:** `web_gui.py`

**Nykyinen (rivi 21):**
```python
from fetch_nordpool import fetch_prices_for_days
```

**Muutos:**
```python
from price_api import PriceProvider

# Luo provider (global tai __init__)
price_provider = PriceProvider(country='fi')
```

**Korvaa kaikki:**
```python
# VANHA:
prices = fetch_prices_for_days(days=2)

# UUSI:
prices_dict = price_provider.get_prices_for_days(days=2)
# Muunna formaatti jos tarvitaan:
prices = {}
for day, day_prices in prices_dict.items():
    prices[day] = [(day, dt.strftime('%H:%M'), price) 
                   for dt, price in day_prices]
```

**Status:** ❌ Ei tehty

---

### 1.2 daemon_main.py

**Tiedosto:** `daemon_main.py`

**Nykyinen (rivi 21):**
```python
from fetch_nordpool import fetch_prices_for_days
```

**Muutos:**
```python
from price_api import PriceProvider
from device_api import FujitsuDevice

# Luo providerit
price_provider = PriceProvider(country='fi')
device = FujitsuDevice('http://192.168.68.128', 'admin', '1952')
```

**Lisäksi:**
- Korvaa suorat device HTTP-kutsut `device_api` kutsuilla
- Käytä `device.set_timer()` timer-asetusten lähettämiseen

**Status:** ❌ Ei tehty

---

### 1.3 optimize_periods.py

**Tiedosto:** `optimize_periods.py`

**Nykyinen (rivi 217, main):**
```python
from fetch_nordpool import fetch_prices_for_days
```

**Muutos:**
Päivitä vain esimerkki (main-lohko), ei pääfunktiota.

**Status:** ❌ Ei tehty

---

## Vaihe 2: Päivitä testit

### 2.1 test_timer_full_cycle.py

**Tiedosto:** `test_timer_full_cycle.py`

**Nykyinen:**
```python
import requests
from requests.auth import HTTPBasicAuth

AUTH = HTTPBasicAuth("admin", "1952")
```

**Muutos:**
```python
from device_api import FujitsuDevice

device = FujitsuDevice('http://192.168.68.128', 'admin', '1952')

# Korvaa:
# requests.get(...) → device.get_timer()
# requests.get(..., params={...}) → device.set_timer({...})
```

**Status:** ❌ Ei tehty

---

### 2.2 test_params_full_cycle.py

**Tiedosto:** `test_params_full_cycle.py`

**Nykyinen:**
```python
import requests
from requests.auth import HTTPBasicAuth
```

**Muutos:**
```python
from device_api import FujitsuDevice

device = FujitsuDevice('http://192.168.68.128', 'admin', '1952')

# Korvaa:
# requests.get(parameters.htm) → device.get_parameters()
```

**HUOM:** Tämä testi testaa parametrien muokkausta - **VAARALLINEN**  
→ Harkitse testin poistamista tai merkitse selvästi vaaralliseksi

**Status:** ❌ Ei tehty

---

## Vaihe 3: Poista vanhat tiedostot

### 3.1 fetch_nordpool.py

**Ehdot poistamiselle:**
- ✅ Kaikki käyttäjät siirretty (web_gui, daemon_main, optimize_periods)
- ✅ Testattu että uusi toimii

**Komento:**
```bash
git rm fetch_nordpool.py
git commit -m "Remove old fetch_nordpool.py - replaced by price_api module"
```

**Status:** ❌ Ei tehty

---

### 3.2 price_cache.json

**Tiedosto:** Vanha välimuisti `price_cache.json`

**Uusi sijainti:** `price_cache/*.json` (hakemisto)

**Toimenpide:**
```bash
# Poista vanha cache
rm price_cache.json

# Uusi cache luodaan automaattisesti
```

**Status:** ❌ Ei tehty

---

## Vaihe 4: Testaus

### 4.1 Yksikkötestit

**Luo testit:**
- [ ] `tests/test_device_api.py`
- [ ] `tests/test_price_api.py`

**Testattavat:**
- Timer-validointi (start < end, 0-144)
- Hintojen validointi (rajat, aukot)
- Cache-toiminnallisuus
- Virheenkäsittely

---

### 4.2 Integraatiotestit

**Testaa:**
- [ ] price_api hakee hinnat
- [ ] device_api lukee timer
- [ ] device_api asettaa timer
- [ ] Web GUI toimii
- [ ] Daemon toimii

---

## Vaihe 5: Dokumentaatio

### 5.1 README päivitys

**Tiedosto:** `README.md` (projektin päätaso)

**Lisää:**
- Linkki `docs/API_MODULES.md`
- Maininta uusista moduuleista
- Migraatio-ohje

**Status:** ❌ Ei tehty

---

### 5.2 Vanhat esimerkit

**Päivitä:**
- [ ] `docs/fujitsu_api.md` - Lisää viittaukset `device_api`:iin
- [ ] README esimerkit

---

## Aikataulu (ehdotus)

### Sprint 1 (1-2h)
1. ✅ Luo API-dokumentaatio ← **TEHTY**
2. ⏳ Päivitä web_gui.py
3. ⏳ Testaa web GUI

### Sprint 2 (1-2h)
4. ⏳ Päivitä daemon_main.py
5. ⏳ Testaa daemon
6. ⏳ Päivitä testit

### Sprint 3 (1h)
7. ⏳ Poista vanhat tiedostot
8. ⏳ Päivitä README
9. ⏳ Commit & push

---

## Riskit ja varautuminen

### Riski 1: Formaattimuutos rikkoo optimoinnin

**Ongelma:** `fetch_nordpool` palauttaa `(day, time, price)`, uusi `(datetime, price)`

**Ratkaisu:**
```python
# Apufunktio formaattimuunnokseen
def convert_prices_to_old_format(prices_dict):
    result = {}
    for day, day_prices in prices_dict.items():
        result[day] = [
            (day, dt.strftime('%H:%M'), price)
            for dt, price in day_prices
        ]
    return result
```

---

### Riski 2: Timer-asetus epäonnistuu

**Ongelma:** device_api validointi tiukempi kuin vanha toteutus

**Ratkaisu:**
- Testaa timer-asetus huolellisesti
- Pidä vanha toteutus varalla kunnes varma

---

### Riski 3: Cache-tiedostot eivät yhteensopivia

**Ongelma:** Vanha `price_cache.json` vs. uusi `price_cache/*.json`

**Ratkaisu:**
- Poista vanha cache
- Uusi luodaan automaattisesti
- Ei datahävikkiä (haetaan uudelleen)

---

## Tarkistuslista ennen committia

Varmista että:
- [ ] Kaikki testit menevät läpi
- [ ] Web GUI toimii (hinnat näkyvät)
- [ ] Timer-asetus toimii
- [ ] Optimointi toimii
- [ ] Daemon ei kaadu
- [ ] Dokumentaatio ajan tasalla
- [ ] Vanhat tiedostot poistettu
- [ ] Git-historia selkeä

---

## Yhteenveto

**Korvattavat tiedostot:**
1. `fetch_nordpool.py` → `price_api`
2. Suorat HTTP-kutsut → `device_api`

**Käyttäjät (3 tiedostoa):**
- web_gui.py
- daemon_main.py
- optimize_periods.py (vain esimerkki)

**Testit (2 tiedostoa):**
- test_timer_full_cycle.py
- test_params_full_cycle.py

**Arvioitu aika:** 4-6 tuntia  
**Riski:** Matala (moduulit testattu erikseen)
