# Fujitsu ATW Mini HTTP Interface Documentation

Pulled directly from device 192.168.68.128 on 2026-01-10.

## Device Overview
- **Model**: ATW MINI (Fujitsu air-to-water heatpump)
- **Firmware**: UTI-IQCP v1.12 (Nov 28 2015 20:21:45)
- **Manufacturer**: Impromat Klima spol. s r.o.
- **Web UI Language**: Finnish (changeable)
- **Authentication**: HTTP Basic Auth (admin:1952)

## System Architecture
```
IQCP Web Panel ↔ UTI-INV Module ↔ Fujitsu Outdoor Unit
   (HTTP)         (A/B RS-485)      (0-10V + H/C)
```

### Hardware
- **IQCP panel**: Microchip/Atmel MCU, custom HTTP stack, Ethernet (DHCP/static), 4-wire A/B/Vinp/GND link to UTI-INV (≤50 m shielded cable)
- **UTI-INV module**: DIN rail, drives Fujitsu inverter (0-10V capacity, H/C switch), requires UTI-ETS temperature sensor, SSR outputs (ON/ERR/DEF), bi-color LED for capacity & status
- **Outdoor unit**: Receives capacity & state from UTI-INV

### Operation
- IQCP derives setpoint from heating curve (p7-p12) based on outdoor temp
- UTI-INV adjusts 0-10V output using UTI-ETS sensor feedback
- Timer reductions lower setpoint via parameter p20 (e.g., -1.0°C)
- Faults signaled via status bits and ERR output
- Compressor protection: max 1 min without heat sink

## Navigation Hierarchy
```
/ (index.htm)
├── settings.htm
│   ├── about.htm (about.xml)
│   ├── temperatures.htm (temperatures.xml)
│   ├── timer.htm (hidden inputs)
│   ├── parameters.htm (hidden inputs)
│   ├── control.htm (control.xml)
│   ├── password.htm
│   ├── network.htm
│   ├── language.htm
│   └── datetime.htm
└── status.xml
```

## index.htm
- Displays realtime temperatures & status
- Polls `/status.xml` every 500 ms via `newAJAXCommand('status.xml', updateSettings, true)`
- Shows `rtcc`, `tep2`, `tep3`, `tep4`, `tep8`, `pwr`, status icons

## status.xml
Example:
```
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
Fields include `rtcc`, `tep2`, `tep3`, `tep4`, `tep8`, `pwr`, `st1`-`st5`.
Note: values contain leading spaces and units ("°C").

### Status icon map (per index.htm)
| DOM id | Source bit | Meaning (UI) | Notes |
| --- | --- | --- | --- |
| st11 | st1 | Sun icon | Normal heating / compressor ready |
| st12 | st1 | Snowflake | Frost protection active |
| st13 | st1 | OFF button | Unit disabled |
| st14 | st1 | Defrost | Active defrost cycle |
| st15 | st1 | Error triangle | Any fault condition |
| st21 | st2 | Heat (low) | Low capacity request |
| st22 | st2 | Heat L2 | Medium capacity |
| st23 | st2 | Heat H2 | High capacity |
| st24 | st2 | Summer | Cooling / summer mode |
| st31 | st3 | TUV icon | DHW production active |
| st32 | st3 | TUV+EL | DHW assist / electric heater |
| st41 | st4 | Moon | Night / quiet mode |
| st51 | st5 | Money | Savings/eco tariff mode |

`gweth.js` toggles each icon's `display` style based on `<stX>` values arriving via `status.xml`. For our UI, we can expose the same information as explicit text labels (ON/OFF, Heat/Cool, Defrost, Fault, etc.).

## settings.htm Buttons
1. info → about.htm
2. lämpötilat → temperatures.htm
3. lämp. alennuksen → timer.htm
4. parametrit → parameters.htm
5. ohjaus → control.htm
6. salasana → password.htm
7. verkko → network.htm
8. kieli → language.htm
9. päivämäärä ja aika → datetime.htm

## about.htm
- Polls about.xml every 500 ms
- Shows firmware, outdoor unit, power source, SD card, etc.

## temperatures.htm / temperatures.xml
Shows `tep1`, `tep5`, `tep6`, `tep7`, `tep9`.
Example response:
```
<response>
<tep1> 37.4°C</tep1>
<tep5>  0.0°C</tep5>
<tep6>  0.0°C</tep6>
<tep7>  0.0°C</tep7>
<tep9> 60.0°C</tep9>
</response>
```

### Temperature label map
| Field | UI label | Description |
| --- | --- | --- |
| tep1 | Lämmönvaihdin | Heat-exchanger sensor near buffer tank |
| tep5 | ETS-E (etse.bmp) | Auxiliary temperature sensor E (user-defined) |
| tep6 | ETS-F (etsf.bmp) | Auxiliary temperature sensor F |
| tep7 | ETS-G (etsg.bmp) | Auxiliary temperature sensor G |
| tep9 | Lämpökäyrä | Calculated curve/setpoint temperature |

Primary dashboard (`index.htm`) already exposes `tep2` (supply), `tep3` (heating loop), `tep4` (DHW return), `tep8` (outdoor). Listing all labels in the doc helps map raw XML fields to UI wording inside our ESP32 interface.

## parameters.htm
- Hidden inputs p0-p22
- JavaScript (gweth.js) manipulates inputs before submit
- POST back to parameters.htm saves values
- Forms map to °C/percent/min per parameter type

Sample values:
```
p0=162, p1=10, p2=120, ..., p22=20
```
Heating curve parameters: p7-p12, offset p20 (254 = -1.0°C), etc.

## timer.htm
- Hidden inputs p0-p55 (7 days × 4 periods × 2)
- 10-minute slots (0-144), 255 = empty
- Example: p40=99 (Sat start 16:30), p41=135 (Sat end 22:30)
- Mapping:
  - p0-p7 Mon, p8-p15 Tue, ..., p48-p55 Sun

## control.htm / control.xml
- Buttons post `cmd` 1..6
- control.xml returns `st1` (on/off), `st2` (heat/cool), `st3` (winter/summer)

## XML Endpoints Summary
1. `/status.xml`: realtime (`rtcc`, temps, power, st1-5)
2. `/temperatures.xml`: extra sensors (`tep1`, `tep5-7`, `tep9`)
3. `/control.xml`: mode states (`st1-3`)
4. `/about.xml`: device info (`pwr`, `acu`, `sdc`, `unittp`)

## POST Interfaces
- `/parameters.htm`: URL-encoded p0-p22
- `/timer.htm`: URL-encoded p0-p55
- `/control.htm`: `cmd=`

## Encoding & Polling Notes
- Responses encoded `windows-1252`; convert for UTF-8 displays (especially `°C`).
- Built-in UI polls every 500 ms—too aggressive for long-term use. Recommend 5-15 min intervals when mirroring data.

## cURL Examples
```
curl -u admin:1952 http://192.168.68.128/status.xml
curl -u admin:1952 http://192.168.68.128/temperatures.xml
curl -u admin:1952 http://192.168.68.128/parameters.htm | grep 'name="p'
```

## Mapping vs. Custom Implementation
- Official timer uses p0-p55. Our advanced view mapping: device p0 ↔ app p23, etc. Keep native numbering when writing back to IQCP.

## Key Warnings
- Values include units & spaces; strip before numeric use.
- Hidden forms require gweth.js logic for conversions.
- Polling too frequently can overload device.
- Use correct code page for special characters (`°`).
