# Fujitsu ATW Mini - Todellinen Web-käyttöliittymän rakenne

Dokumentaatio laitteen (192.168.68.128) todellisesta HTTP-rajapinnasta, haettu suoraan laitteelta 10.1.2026.

## Laitteen tiedot

- **Malli**: ATW MINI (Fujitsu ilma-vesilämpöpumppu)
- **Firmware**: UTI-IQCP v1.12 (Nov 28 2015 20:21:45)
- **Valmistaja**: Impromat Klima spol. s r.o.
- **Web-UI kieli**: Suomi (muutettavissa)
- **Autentikointi**: HTTP Basic Auth (admin:1952)

## Järjestelmäarkkitehtuuri

**Fyysinen ketju:**
```
IQCP Web Panel ↔ UTI-INV Module ↔ Fujitsu Outdoor Unit
   (HTTP)         (A/B RS-485)      (0-10V + H/C)
```

**Laitteisto:**
- **IQCP-paneeli**: Microchip/Atmel-mikrokontrolleri (MAC: 00:1F:D5:00:18:CD), custom HTTP-stack, ei ESP; IP20, DIN-kisko tai paneeliasennus; Ethernet (DHCP/static); 4-johdin A/B/Vinp/GND yhteys UTI-INV:hen (max 50m suojatulla kaapelilla)
- **UTI-INV-moduuli**: DIN-kisko; ohjaa Fujitsun invertteri-ulkoyksikköä: 0-10V kapasiteetti (0V=stop, 10V=100%), H/C-kytkin (open=cooling, closed=heating), L/N/C liitäntä outdoor-yksikköön; UTI-ETS lämpötila-anturi pakollinen (lämmönvaihdin, max 10m); ulostulot (SSR): ON (kompressori), ERR (virhe), DEF (sulatus); 2-väri LED: 0-15 step kapasiteetti + vihreä/punainen tila
- **Fujitsu outdoor**: Inverter-ulkoyksikkö (AOYG, WOYx, R410/R32); vastaanottaa kapasiteettivaatimuksen ja tilan UTI-INV:ltä

**Toimintaperiaate:**
- IQCP laskee setpointin lämpökäyrästä (p7-p12) ulkolämpötilan perusteella
- UTI-INV säätää 0-10V-signaalin (kapasiteetti) UTI-ETS-anturin (lämmönvaihdin) ja setpointin erotuksen mukaan
- Timer-alennukset: IQCP laskee alemman setpointin ajastusjaksolla (p20: lämpötilan lasku -1.0°C)
- Virheet: status.xml st-bitit; ERR-ulostulo; UTI-INV jatkuva vihreä LED = ei yhteyttä outdooriin
- Suojaus: kompressori max 1 min ilman lämmönpoistoa (ei sisäpuhallinta/kiertopumppua)

---

## Sivuhierarkia

```
/ (index.htm) - Pääsivu
│
├── settings.htm - Asetukset-valikko
│   │
│   ├── about.htm - Laitteen tiedot
│   │   └── about.xml (data)
│   │
│   ├── temperatures.htm - Lämpötilat
│   │   └── temperatures.xml (data)
│   │
│   ├── timer.htm - Lämpötilan alennuksen ajastin
│   │   └── (ei omaa XML:ää, käyttää hidden inputteja)
│   │
│   ├── parameters.htm - Parametrit
│   │   └── (hidden inputit, ei XML:ää)
│   │
│   ├── control.htm - Ohjaus
│   │   └── control.xml (data)
│   │
│   ├── password.htm - Salasanan vaihto
│   │
│   ├── network.htm - Verkkoasetukset
│   │
│   ├── language.htm - Kielivalinta
│   │
│   └── datetime.htm - Päivämäärä ja aika
│
└── status.xml - Reaaliaikaiset arvot (pollataan jatkuvasti)
```

---

## Pääsivu (/)

**URL**: `http://192.168.68.128/` tai `/index.htm`

**Tyyppi**: HTML

**Sisältö**:
- Näyttää reaaliaikaiset lämpötilat ja statuksen
- Pollataan `/status.xml` 500ms välein JavaScript AJAX:lla
- Navigointi settings.htm:ään

**JavaScript AJAX**:
```javascript
setTimeout("newAJAXCommand('status.xml', updateSettings, true)",500);
```

**Näytettävät arvot**:
- `rtcc` - Aika ja päivämäärä (oik. yläkulma)
- `tep8` - Ulkolämpötila
- `tep2` - Sisälämpötila  
- `tep3` - Lämmitys (menovesi)
- `tep4` - Käyttövesi
- `pwr` - Teho %
- Statusikonit (`st11`-`st51`)

**Esimerkkisisältö**:
```html
<div id="title" class="cnt">
    <div class="left">ATW MINI</div>
    <div class="right" id="rtcc">?</div>
</div>
```

---

## /status.xml

**Tyyppi**: XML (application/xml)

**Päivitystiheys**: Pollataan 500ms välein pääsivulta

**Sisältö** (todellinen vastaus 10.1.2026 09:01):
```xml
<?xml version="1.0" encoding="windows-1252" standalone="no" ?>
<response>
<rtcc>La  09:01:24  10.01.2026 </rtcc>
<tep2> 37.3°C</tep2>
<tep3> 37.3°C</tep3>
<tep4>  0.0°C</tep4>
<tep8>-10.4°C</tep8>
<pwr>100 %</pwr>
<st1>1</st1>
<st2>1</st2>
<st3>0</st3>
<st4>0</st4>
<st5>0</st5>
</response>
```

**Kentät**:
- `rtcc`: Reaaliaikainen kello + päivämäärä (string)
- `tep2`: Sisälämpötila/paluuvesi (string, sis. °C)
- `tep3`: Lämmitys/menovesi (string, sis. °C)
- `tep4`: Käyttövesi (string, sis. °C)
- `tep8`: Ulkolämpötila (string, sis. °C)
- `pwr`: Teho (string, sis. %)
- `st1`-`st5`: Statusbitit (0 tai 1)

**Huomiot**:
- ⚠️ Ei ole `tep1` (lämmönvaihdin) - se löytyy vain temperatures.xml:stä
- ⚠️ Arvot sisältävät yksiköt ja välilyönnit → vaatii parsintaa
- ⚠️ 500ms polling on LIIAN TIHEÄ pidempään käyttöön!

---

## /settings.htm - Asetukset-valikko

**URL**: `http://192.168.68.128/settings.htm`

**Sisältö**:
Navigointipainikkeet alasivuille:

1. **INFO** → `/about.htm`
2. **LÄMPÖTILAT** → `/temperatures.htm`
3. **LÄMP. ALENNUKSEN** → `/timer.htm`
4. **PARAMETRIT** → `/parameters.htm`
5. **OHJAUS** → `/control.htm`
6. **SALASANA** → `/password.htm`
7. **VERKKO** → `/network.htm`
8. **KIELI** → `/language.htm`
9. **PÄIVÄMÄÄRÄ JA AIKA** → `/datetime.htm`

**Navigaatio**:
```html
<button class="btc" title="INFO" onClick="location.href='about.htm'">
<button class="btc" title="LÄMPÖTILAT" onClick="location.href='temperatures.htm'">
<button class="btc" title="LÄMP. ALENNUKSEN" onClick="location.href='timer.htm'">
<button class="btc" title="PARAMETRIT" onClick="location.href='parameters.htm'">
<button class="btc" title="OHJAUS" onClick="location.href='control.htm'">
```

---

## /about.htm - Laitteen tiedot

**URL**: `http://192.168.68.128/about.htm`

**Pollataan**: `/about.xml`

**Näyttää**:
- Versio: UTI-IQCP v1.12
- Ulkoyksikkö: (luetaan about.xml:stä)
- Ver. päiväys: Nov 28 2015 20:21:45
- Virta: ext/ac (ulkoinen/akku)
- Akkuteho
- SD kortti

**JavaScript**:
```javascript
setTimeout("newAJAXCommand('about.xml', updateStatus, true)",500);
```

---

## /temperatures.htm - Lämpötilat

**URL**: `http://192.168.68.128/temperatures.htm`

**Pollataan**: `/temperatures.xml`

**Näyttää**:
- `tep1` - Lämmönvaihdin
- `tep5` - Sensori E (ETS-E)
- `tep6` - Sensori F (ETS-F)
- `tep7` - Sensori G (ETS-G)
- `tep9` - Lämpökäyrä setpoint

**JavaScript**:
```javascript
setTimeout("newAJAXCommand('temperatures.xml', updateStatus, true)",500);
```

---

## /temperatures.xml

**Tyyppi**: XML

**Todellinen vastaus** (10.1.2026 09:01):
```xml
<?xml version="1.0" encoding="windows-1252" standalone="no" ?>
<response>
<tep1> 37.4°C</tep1>
<tep5>  0.0°C</tep5>
<tep6>  0.0°C</tep6>
<tep7>  0.0°C</tep7>
<tep9> 60.0°C</tep9>
</response>
```

**Kentät**:
- `tep1`: Lämmönvaihdin (string + °C)
- `tep5`: ETS-E sensori (string + °C)
- `tep6`: ETS-F sensori (string + °C)  
- `tep7`: ETS-G sensori (string + °C)
- `tep9`: Lämpökäyrän setpoint (string + °C)

**Huomio**: Tässä laitteessa tep5-tep7 = 0.0°C (ei käytössä)

---

## /parameters.htm - Parametrit

**URL**: `http://192.168.68.128/parameters.htm`

**Metodi GET**: Hae parametrit

**Metodi POST**: Tallenna parametrit

**Parametrit**: p0 - p22 (23 kpl)

**Todelliset arvot laitteelta** (10.1.2026):
```html
<form method="post" action="parameters.htm" name="config">
<input type="hidden" name="p0" id="p0" value="162" />
<input type="hidden" name="p1" id="p1" value="10" />
<input type="hidden" name="p2" id="p2" value="120" />
<input type="hidden" name="p3" id="p3" value="20" />
<input type="hidden" name="p4" id="p4" value="127" />
<input type="hidden" name="p5" id="p5" value="2" />
<input type="hidden" name="p6" id="p6" value="57" />
<input type="hidden" name="p7" id="p7" value="120" />   <!-- Lämmityskäyrä +10°C -->
<input type="hidden" name="p8" id="p8" value="120" />   <!-- Lämmityskäyrä 0°C -->
<input type="hidden" name="p9" id="p9" value="120" />   <!-- Lämmityskäyrä -10°C -->
<input type="hidden" name="p10" id="p10" value="120" /> <!-- Lämmityskäyrä -20°C -->
<input type="hidden" name="p11" id="p11" value="106" /> <!-- Lämmityskäyrä -30°C -->
<input type="hidden" name="p12" id="p12" value="95" />  <!-- Lämmityskäyrä -40°C -->
<input type="hidden" name="p13" id="p13" value="30" />
<input type="hidden" name="p14" id="p14" value="72" />
<input type="hidden" name="p15" id="p15" value="121" />
<input type="hidden" name="p16" id="p16" value="30" />
<input type="hidden" name="p17" id="p17" value="15" />
<input type="hidden" name="p18" id="p18" value="10" />
<input type="hidden" name="p19" id="p19" value="196" />
<input type="hidden" name="p20" id="p20" value="254" /> <!-- Offset (254 = -1.0°C) -->
<input type="hidden" name="p21" id="p21" value="0" />
<input type="hidden" name="p22" id="p22" value="20" />

<div><input class="bts" type="submit" class="sm" value="Tallenna" /></div>
</form>
```

**Lomakkeen toiminta**:
- Hidden input -kentät (ei näkyviä inputteja web-UI:ssa)
- JavaScript muokkaa arvoja ennen lähetystä
- POST → `parameters.htm` tallentaa
- JavaScript vo()/pbtr()/mbtr() (gweth.js) vahvistaa: form 1 = val/2 °C; form 2 = floor(val*100/30)% ; form 3 = val min, 255 → "----" (-1 sisäisesti); form 4 = 10 min slot, 255 → "----"; pbtr/mbtr tulkitsee >127 signed-bytiksi kun form != 3/4 ja jättää 255:llä tyhjän ajan
- Form-yhteenveto (gweth.js):
  - form 1: val/2 °C (lämmityskäyrä p7-p12)
  - form 2: floor(val*100/30)%
  - form 3: val min; 255 → "----" (-1 sisäisesti)
  - form 4: 10 min slot → HH:MM; 255 → "----" (-1 sisäisesti)
  - pbtr/mbtr: form != 3/4 tulkitsee >127 signed-bytiksi; form 3/4 pitää 255 tyhjänä
 - UI-napit antavat min/max per parametri (napin kutsun lim-arvo):
   - p3: min 0, max 127 (form1)
   - p4: min 0, max 127 (form1)
   - p5: min 1, max 30 (form0)
   - p7-p12: min 0, max 127 (form1)
   - p13: min 0, max 30 (form2)
   - p14: min 0, max 127 (form1)
   - p15: min 0, max 127 (form1)
   - p16: min 0, max 30 (form2)
   - p17: min 0, max 30 (form2)
   - p18: min 0, max 127 (form1)
   - p19: min 196, max 60 (form1, signed byte)
   - p20: min 196, max 0 (form1, signed byte)
   - p21: min 0, max 60 (form1)
   - p22: min 1, max 240 (form3, minuutit)

---

## /timer.htm - Ajastin

**URL**: `http://192.168.68.128/timer.htm`

**Kuvaus**: Lämpötilan alennuksen viikoajastin

**Parametrit**: p0 - p55 (56 kpl)

**Rakenne**:
- 7 päivää (Ma-Su)
- 4 jaksoa per päivä
- 2 parametria per jakso (alku, loppu)

**Todelliset arvot laitteelta** (10.1.2026):
```html
<form method="post" action="timer.htm" name="config">
<input type="hidden" name="p0" id="p0" value="255" />   <!-- Ma jakso 1 alku -->
<input type="hidden" name="p1" id="p1" value="255" />   <!-- Ma jakso 1 loppu -->
<input type="hidden" name="p2" id="p2" value="255" />
<input type="hidden" name="p3" id="p3" value="255" />
<input type="hidden" name="p4" id="p4" value="255" />
<input type="hidden" name="p5" id="p5" value="255" />
<input type="hidden" name="p6" id="p6" value="255" />
<input type="hidden" name="p7" id="p7" value="255" />
<!-- ... p8-p39 kaikki 255 (tyhjät) ... -->
<input type="hidden" name="p40" id="p40" value="99" />  <!-- La jakso 1 alku = 16:30 -->
<input type="hidden" name="p41" id="p41" value="135" /> <!-- La jakso 1 loppu = 22:30 -->
<input type="hidden" name="p42" id="p42" value="255" />
<input type="hidden" name="p43" id="p43" value="255" />
<input type="hidden" name="p44" id="p44" value="255" />
<input type="hidden" name="p45" id="p45" value="255" />
<input type="hidden" name="p46" id="p46" value="255" />
<input type="hidden" name="p47" id="p47" value="255" />
<input type="hidden" name="p48" id="p48" value="0" />   <!-- Su jakso 1 alku = 00:00 -->
<input type="hidden" name="p49" id="p49" value="6" />   <!-- Su jakso 1 loppu = 01:00 -->
<input type="hidden" name="p50" id="p50" value="255" />
<input type="hidden" name="p51" id="p51" value="255" />
<input type="hidden" name="p52" id="p52" value="255" />
<input type="hidden" name="p53" id="p53" value="255" />
<input type="hidden" name="p54" id="p54" value="255" />
<input type="hidden" name="p55" id="p55" value="255" />

<div><input class="bts" type="submit" class="sm" value="Tallenna" /></div>
</form>
```

**Aika-arvon koodaus**:
- 0-144: 10-minuutin yksiköt
- 255: Tyhjä/ei käytössä
- Esim: 99 = 16:30 (99 ÷ 6 = 16h, 99 % 6 = 3 → 30min)
- Esim: 135 = 22:30 (135 ÷ 6 = 22h, 135 % 6 = 3 → 30min)
- UI-napit: mbt(...,-1,4) asettaa 255 (tyhjä); pbt(...,144,4) yläraja (24:00). Form 4 -logiikka gweth.js: 255 → "----", muuten HH:MM 10 min step.

**Viikonpäivämapping**:
```
p0-p7    = Maanantai (4 jaksoa × 2 param)
p8-p15   = Tiistai
p16-p23  = Keskiviikko
p24-p31  = Torstai
p32-p39  = Perjantai
p40-p47  = Lauantai
p48-p55  = Sunnuntai
```

---

## /control.htm - Ohjaus

**URL**: `http://192.168.68.128/control.htm`

**Pollataan**: `/control.xml`

**Ohjauskomennot** (POST):
```
cmd=1  → Pois (off)
cmd=2  → Päälle (on)
cmd=3  → Jäähdytys
cmd=4  → Lämmitys
cmd=5  → Talvi
cmd=6  → Kesä
```

**JavaScript POST**:
```javascript
onClick="aPost('control.htm','cmd=2')"  // Päälle
onClick="aPost('control.htm','cmd=1')"  // Pois
onClick="aPost('control.htm','cmd=4')"  // Lämmitys
onClick="aPost('control.htm','cmd=3')"  // Jäähdytys
onClick="aPost('control.htm','cmd=6')"  // Kesä
onClick="aPost('control.htm','cmd=5')"  // Talvi
```

**HTML-rakenne**:
```html
<button class="btr" id="bt12" onClick="aPost('control.htm','cmd=2')">Päälle</button>
<button class="btr" id="bt11" onClick="aPost('control.htm','cmd=1')">Pois</button>
```

---

## /control.xml

**Tyyppi**: XML

**Todellinen vastaus** (10.1.2026):
```xml
<?xml version="1.0" encoding="windows-1252" standalone="no" ?>
<response>
<st1>1</st1>
<st2>1</st2>
<st3>2</st3>
</response>
```

**Kentät**:
- `st1`: Päälle/Pois (1=päälle, 2=pois)
- `st2`: Lämmitys/Jäähdytys (1=lämmitys, 2=jäähdytys)
- `st3`: Kesä/Talvi (1=talvi, 2=kesä)

---

## Kaikki XML-endpointit

### 1. /status.xml
**Sisältö**: Reaaliaikaiset mittaukset
```xml
<rtcc>, <tep2>, <tep3>, <tep4>, <tep8>, <pwr>, <st1>-<st5>
```

### 2. /temperatures.xml
**Sisältö**: Lämpötila-anturit
```xml
<tep1>, <tep5>, <tep6>, <tep7>, <tep9>
```

### 3. /control.xml
**Sisältö**: Ohjauksen tila
```xml
<st1>, <st2>, <st3>
```

### 4. /about.xml
**Sisältö**: Laitteen tiedot
```xml
<pwr>, <acu>, <sdc>, <unittp>
```

---

## POST-rajapinnat

### 1. POST /parameters.htm
**Content-Type**: `application/x-www-form-urlencoded`

**Body**:
```
p0=162&p1=10&p2=120&...&p22=20
```

**Vastaus**: HTTP 200 (redirect takaisin parameters.htm)

### 2. POST /timer.htm
**Content-Type**: `application/x-www-form-urlencoded`

**Body**:
```
p0=255&p1=255&...&p40=99&p41=135&...&p55=255
```

**Vastaus**: HTTP 200 (redirect takaisin timer.htm)

### 3. POST /control.htm
**Content-Type**: `application/x-www-form-urlencoded`

**Body**:
```
cmd=2  (tai cmd=1,3,4,5,6)
```

**Vastaus**: HTTP 200

---

## Muut sivut (ei testattu)

- `/password.htm` - Salasanan vaihto
- `/network.htm` - Verkkoasetukset (IP, DHCP, jne.)
- `/language.htm` - Kielivalinta
- `/datetime.htm` - Päivämäärä ja aika

---

## Staattiset resurssit

- `/gweth.css` - CSS-tyylitiedosto
- `/gweth.js` - JavaScript-funktiot (AJAX, jne.)
- `/img/*.bmp` - Kuvat (ikonit, painikkeet)

---

## Kriittiset huomiot

### ⚠️ Encoding
- Kaikki vastaukset: `encoding="windows-1252"`
- Ääkköset näkyvät väärin jos ei huomioida
- Esim: `°C` voi näkyä väärin UTF-8:ssa

### ⚠️ Polling-frekvenssi
- Laitteen web-UI pollaa 500ms välein
- **TÄMÄ ON LIIAN TIHEÄ JATKUVAAN KÄYTTÖÖN!**
- Suositus: **5-15 min** välein tausta-ajoon

### ⚠️ Response-formaatti
- XML-kentät sisältävät välilyönnit ja yksiköt
- Esim: `<tep2> 37.3°C</tep2>` (huomaa välilyönti alussa!)
- Parsinta: `strip()` ja `replace('°C', '')`

### ⚠️ Hidden inputs
- parameters.htm ja timer.htm käyttävät hidden inputteja
- Ei visuaalista UI:ta web-sivulla näille
- JavaScript päivittää arvot dynaamisesti

---

## Todellinen käyttöesimerkki (cURL)

### Lue status
```bash
curl -u admin:1952 http://192.168.68.128/status.xml
```

### Lue lämpötilat
```bash
curl -u admin:1952 http://192.168.68.128/temperatures.xml
```

### Lue parametrit
```bash
curl -u admin:1952 http://192.168.68.128/parameters.htm | grep 'name="p'
```

### Aseta ajastin (lauantai 16:30-22:30)
```bash
curl -u admin:1952 \
  -X POST \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "p0=255&p1=255&...&p40=99&p41=135&...&p55=255" \
  http://192.168.68.128/timer.htm
```

### Käynnistä lämmitys
```bash
curl -u admin:1952 \
  -X POST \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "cmd=4" \
  http://192.168.68.128/control.htm
```

---

## Yhteenveto: Virallinen vs. Meidän toteutus

### Laitteen rakenne:
- **parameters.htm**: p0-p22 (23 parametria)
- **timer.htm**: p0-p55 (56 parametria, 7 päivää × 4 jaksoa × 2)
- **Ei "advanced.html"** -sivua alkuperäisessä!

### Meidän toteutus:
- **advanced.html**: p0-p78 (yhdistää parametrit + timer)
- **p23-p78** = Timer-parametrit (meidän numerointi)
- **p0-p22** = Samat kuin laitteen parameters.htm

### Mapping:
```
Laite timer.htm p0  → Meidän p23
Laite timer.htm p1  → Meidän p24
...
Laite timer.htm p55 → Meidän p78
```

**TÄRKEÄÄ**: Kun kirjoitetaan laitteelle timer.htm:ään, käytä laitteen numerointia (p0-p55), EI meidän (p23-p78)!

