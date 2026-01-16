# Device API - Turvallisuusanalyysi

Arvio mitä parametreja/toimintoja device_api.py:n tulee altistaa ja mitä ei.

## Käyttötapaus: Nordpool-hintaoptimointi

**Tavoite:** Vähennä lämmitystehoa kalliina aikoina (6h/vrk, max 4 jaksoa)

**Toteutus:** Timer-ajastus joka alentaa lämpötilaa (p20: lämpötilan lasku)

---

## 1. TIMER (p0-p55) - TURVALLINEN ✅

### Altista device_api:ssa:

```python
device.get_timer() -> dict           # ✅ Lue timer-ajastus
device.set_timer(periods) -> bool    # ✅ Aseta timer-ajastus
device.reset_timer() -> bool         # ✅ Tyhjennä kaikki ajastukset
```

**Riskit:** ❌ **EI RISKEJÄ**
- Timer vain ajastaa alennusjakson alkamisen/päättymisen
- Ei muuta lämpökäyrää tai kriittisiä parametreja
- Käyttäjä voi aina muuttaa laitteen fyysisellä paneelilla
- Laite jatkaa normaalia toimintaa timer-jaksojen ulkopuolella

**Hyöty:** ✅ **YDINOMINAISUUS**
- Tämä on AINOA tarvittava toiminto Nordpool-optimointiin
- Kaikki muu on read-only dataa

**Validointi:**
- Tarkista että jakso on 10min-tasalla (0-144)
- Tarkista että alku < loppu
- Tarkista että max 4 jaksoa/päivä
- ⚠️ Varoita jos jaksot menevät päällekkäin

---

## 2. STATUS (read-only) - TURVALLINEN ✅

### Altista device_api:ssa:

```python
device.get_status() -> dict
# {
#   'pwr': '45%',           # Teho
#   'tep2': '38.4°C',       # Menovesi
#   'tep3': '38.4°C',       # Paluuvesi
#   'tep4': '0.0°C',        # Sisälämpötila (ei käytössä)
#   'tep8': '-9.8°C',       # Ulkolämpötila
#   'st1': '1',             # 1=lämmitys, 2=jäähdytys, 3=pois, 4=sulatus, 5=virhe
#   'st2': '1',             # Lämmitys/jäähdytys
#   'st3': '0',             # Kesä/talvi
#   'st4': '0',             # Kuukausi-indikaattori
#   'st5': '0'              # Money-indikaattori
# }
```

**Riskit:** ❌ **EI RISKEJÄ** (read-only)

**Hyöty:** ✅ **Tärkeä monitorointiin**
- Ulkolämpötila (tep8) → optimoinnin syöteparametri
- Teho (pwr) → kulutuksen seuranta
- st1 → tilan seuranta (virhe=5)

---

## 3. TEMPERATURES (read-only) - TURVALLINEN ✅

### Altista device_api:ssa:

```python
device.get_temperatures() -> dict
# {
#   'tep1': '21.0°C',       # Sisälämpötila (anturi)
#   'tep5': '15.0°C',       # ?
#   'tep6': '12.0°C',       # ?
#   'tep7': '10.0°C',       # ?
#   'tep9': '8.0°C'         # ?
# }
```

**Riskit:** ❌ **EI RISKEJÄ** (read-only)

**Hyöty:** ⚠️ **Vähäinen**
- tep1 (sisälämpötila) voisi olla hyödyllinen
- Muut (tep5-7,9) käyttötarkoitus epäselvä

**Suositus:** Altista mutta ei pakollinen

---

## 4. PARAMETRIT (p0-p22) - VAARALLINEN ⚠️

### ÄLÄN ALTISTA (read-only, vain monitorointi):

| Parametri | Miksi EI altista | Riski |
|-----------|-----------------|-------|
| **p0, p1, p2, p6** | Read-only | - |
| **p3, p4** | Min/max sisälämpötila | 🔥 **VAARALLINEN**: Voi rikkoa lämmityksen |
| **p5** | Säätöviive | ⚠️ Voi aiheuttaa epävakautta |
| **p7-p12** | **LÄMPÖKÄYRÄ** | 🔥 **KRIITTINEN**: Väärin asetettu käyrä voi jäädyttää talon |
| **p13** | Käyttöveden teho | ⚠️ Ei tarvetta, käyttövesi erillinen |
| **p14, p15** | Käyttöveden lämpötilat | ⚠️ Ei tarvetta |
| **p16, p17** | Ulkoyksikön teho | 🔥 **VAARALLINEN**: Voi ylikuormittaa kompressorin |
| **p18** | Jäähdytyksen vesilämpötila | ⚠️ Ei tarvetta (ei jäähdytystä talvella) |
| **p19** | Ulkoyksikkö pois päältä | ⚠️ Säätö-optimointi, ei tarvetta |
| **p20** | **Lämpötilan lasku - lämmitys** | ⚠️ **TÄRKEÄ mutta VAARALLINEN** (katso alla) |
| **p21** | Lämpötilan lasku - jäähdytys | ⚠️ Ei tarvetta |
| **p22** | Aikaraja - käyttövesi | ⚠️ Ei tarvetta |

### POIKKEUS: p20 (Lämpötilan lasku - lämmitys) - RAJOITETTU KÄYTTÖ ⚠️

**Nykyinen arvo:** p20 = 254 (signed = -1.0°C lasku timer-jaksolla)

**Mitä se tekee:**
- Timer-jakson aikana IQCP laskee setpointin -1.0°C
- Esim. lämpökäyrä antaa 40°C → timer-jakson aikana 39°C

**device_api:n käsittely:**

```python
# ÄLÄN altista suoraan muutettavaksi!
# Vain READ-only tai hyvin rajoitettu:

device.get_temperature_reduction() -> float
# Palauttaa: -1.0°C (nykyinen)

# VALINNAINEN (vain jos todella tarvitaan):
device.set_temperature_reduction(celsius: float) -> bool
# RAJOITUKSET:
#   - Min: -5.0°C (älä laske liikaa)
#   - Max: 0.0°C (ei nostoa)
#   - Step: 0.5°C
#   - Varoita: "Tämä muuttaa kaikkien timer-jaksojen alennusta!"
```

**Riski:**
- 🔥 Jos asetetaan liian suureksi (esim. -10°C), talo jäätyy
- ⚠️ Vaikuttaa KAIKKIIN timer-jaksoihin (ei voi asettaa per jakso)

**Suositus:** 
- **ÄLÄN altista** ensimmäisessä versiossa
- Jos altistetaan, vaadi käyttäjän vahvistus + rajoita -5.0°C..0.0°C

---

## 5. CONTROL (cmd=1-6) - VAARALLINEN 🔥

### ÄLÄN ALTISTA (liian vaarallinen):

```python
# cmd=1: Päälle
# cmd=2: Pois päältä  → 🔥 Katkaisee lämmityksen, talo jäätyy!
# cmd=3: Lämmitys
# cmd=4: Jäähdytys     → 🔥 Väärä tila talvella → jäätymisriski
# cmd=5: Kesä
# cmd=6: Talvi         → 🔥 Väärä tila → jäätymisriski
```

**Riskit:**
- 🔥 **ERITTÄIN VAARALLINEN**: Väärä komento voi sammuttaa lämmityksen
- 🔥 cmd=2 (pois) tai cmd=4 (jäähdytys) talvella → **talo jäätyy**

**Hyöty:** ❌ **EI TARVETTA**
- Nordpool-optimointi ei vaadi päälle/pois-ohjausta
- Timer-ajastus riittää

**Suositus:** 
- **ÄLÄN ALTISTA KOSKAAN** automaattiseen ohjaukseen
- Vain manuaalinen käyttöliittymä (web UI) jos todella tarvitaan

---

## 6. DATETIME - TURVALLINEN (mutta tarpeeton) ⚠️

```python
device.get_datetime() -> datetime
device.set_datetime(dt: datetime) -> bool
```

**Riskit:** ❌ **EI RISKEJÄ**

**Hyöty:** ⚠️ **TARPEETON**
- Linux/RPi/ESP32:lla on oma NTP-synkronointi
- IQCP:n kelloa ei tarvitse synkronoida (timer toimii oikein vaikka kello väärä)

**Suositus:** Älä altista (tarpeeton monimutkaisuus)

---

## YHTEENVETO: Mitä device_api.py altistaa?

### ✅ CORE API (minimaalinen, turvallinen):

```python
class FujitsuDevice:
    # ─────────────────────────────────────────
    # TIMER (YDINOMINAISUUS)
    # ─────────────────────────────────────────
    def get_timer(self) -> dict[str, int]
        """Hae timer-ajastus (p0-p55)"""
    
    def set_timer(self, timer_params: dict[str, int]) -> bool
        """Aseta timer-ajastus (p0-p55)
        VAATII: Kaikki 56 parametria!
        VALIDOI: 0-144 tai 255, alku < loppu
        """
    
    def reset_timer(self) -> bool
        """Tyhjennä kaikki timer-ajastukset (p0-p55 = 255)"""
    
    # ─────────────────────────────────────────
    # STATUS (READ-ONLY, monitorointi)
    # ─────────────────────────────────────────
    def get_status(self) -> dict
        """Laitteen tila (pwr, tep2-4,8, st1-5)"""
    
    def get_temperatures(self) -> dict
        """Lämpötilat (tep1,5-7,9)"""
    
    def get_parameters(self) -> dict
        """Parametrit READ-ONLY (p0-p22)
        Vain monitorointiin, EI muutoksiin!
        """
    
    # ─────────────────────────────────────────
    # UTILITY (apufunktiot)
    # ─────────────────────────────────────────
    @staticmethod
    def time_to_slot(time_str: str) -> int
        """HH:MM → 0-144 tai 255"""
    
    @staticmethod
    def slot_to_time(slot: int) -> str
        """0-144 → HH:MM, 255 → ''"""
    
    @staticmethod
    def validate_timer_params(params: dict) -> bool
        """Validoi timer-parametrit ennen lähetystä"""
```

### ❌ EI ALTISTETA (liian vaarallista):

- `set_parameters()` - p7-p12 lämpökäyrä, p16-17 teho
- `set_control()` - cmd=1-6 (pois/päälle, lämmitys/jäähdytys)
- `set_datetime()` - tarpeeton
- `set_temperature_reduction()` - p20 vaarallinen, vaikka hyödyllinen

### ⚠️ VALINNAINEN (vain jos todella tarvitaan):

```python
# VAIN jos käyttäjä haluaa säätää manuaalisesti:
def get_temperature_reduction(self) -> float
    """Lue p20: lämpötilan lasku timer-jaksoilla"""

# HYVIN RAJOITETTU:
def set_temperature_reduction(self, celsius: float) -> bool
    """Aseta p20: -5.0..0.0°C, step 0.5°C
    VAROITUS: Vaikuttaa KAIKKIIN timer-jaksoihin!
    """
```

---

## Perustelut:

1. **Timer riittää** - Nordpool-optimointi tarvitsee VAIN timer-ajastuksen
2. **Read-only data** - Status/temperatures/parameters vain monitorointiin
3. **Ei kriittisiä parametreja** - p7-p12 (lämpökäyrä), p16-17 (teho) liian vaarallisia
4. **Ei control-komentoja** - cmd=2 (pois) voi jäädyttää talon
5. **Yksinkertaisuus** - Vähemmän koodia = vähemmän bugeja = turvallisempi

---

## Testaussuunnitelma:

Ennen tuotantokäyttöä testaa:

1. ✅ **Timer-asetus toimii** (test_timer_full_cycle.py vahvistaa)
2. ✅ **Validointi estää virheelliset arvot** (alku > loppu, arvo > 144)
3. ✅ **5s odotus ennen lukua** (muutokset tallentuneet)
4. ✅ **56 parametria pakollisia** (laite hylkää puutteelliset POST:it)
5. ⚠️ **Käyttäjä voi aina ohittaa** (fyysinen paneeli toimii)
6. ⚠️ **Laite jatkaa normaalia toimintaa** timer-jaksojen ulkopuolella

---

## Turvallisuusfilosofia:

> **"Do no harm" - Älä riko mitään**
> 
> - Minimaalinen API (vain timer)
> - Kaikki muutos validoidaan
> - Käyttäjä voi aina palauttaa (fyysinen paneeli)
> - Ei kriittisiä parametreja (lämpökäyrä, teho)
> - Ei control-komentoja (pois/päälle)

**Lopputulos:** device_api.py joka on:
- ✅ Turvallinen (ei voi rikkoa laitetta)
- ✅ Riittävä (timer-optimointi toimii)
- ✅ Yksinkertainen (helppo ylläpitää)
- ✅ Testattava (selvät rajat)
