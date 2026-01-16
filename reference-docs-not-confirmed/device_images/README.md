# Fujitsu IQCP Device Images

Ladattu laitteelta 10.1.2026: `http://192.168.68.128/img/*.bmp`

## st1 Status Icons (index.htm)

Näytetään `setPict(xmlData,1,5)` funktiolla st1-arvon perusteella:

| st1 | Kuva | Tiedosto | Koko | Merkitys |
|-----|------|----------|------|----------|
| 1 | ![sunm](sunm.bmp) | `sunm.bmp` | 32x32 | Lämmitys (heating) |
| 2 | ![snowm](snowm.bmp) | `snowm.bmp` | 32x32 | Jäähdytys (cooling) |
| 3 | ![st_off](st_off.bmp) | `st_off.bmp` | 32x32 | Pois päältä (off) |
| 4 | ![defrost](defrost.bmp) | `defrost.bmp` | 32x32 | Sulatus (defrost) |
| 5 | ![error](error.bmp) | `error.bmp` | 32x32 | Virhe (error) |

## st4/st5 Indicators (index.htm)

| st | Kuva | Tiedosto | Koko | Merkitys |
|----|------|----------|------|----------|
| st4=1 | ![mesic](mesic.bmp) | `mesic.bmp` | 32x32 | Kuukausi-indikaattori |
| st5=1 | ![money](money.bmp) | `money.bmp` | 32x32 | Raha-indikaattori (tariffitila?) |

## Index Page Meters

64x64 pikselin mittari-ikonit:

| Kuva | Tiedosto | Koko | Käyttö |
|------|----------|------|--------|
| ![dum_m](dum_m.bmp) | `dum_m.bmp` | 64x64 | Kosteus/ilma-indikaattori |
| ![indoor_m](indoor_m.bmp) | `indoor_m.bmp` | 64x64 | Sisälämpötila-mittari |
| ![kohoutek_m](kohoutek_m.bmp) | `kohoutek_m.bmp` | 64x64 | Noususäätö-mittari |
| ![radiator_m](radiator_m.bmp) | `radiator_m.bmp` | 64x64 | Patteri/lämmitys-indikaattori |

## Control Page Icons

| Kuva | Tiedosto | Koko | Käyttö |
|------|----------|------|--------|
| ![heat_h2](heat_h2.bmp) | `heat_h2.bmp` | 32x32 | Lämmitys (suuri ikoni) |
| ![heat_l2](heat_l2.bmp) | `heat_l2.bmp` | 32x32 | Lämmitys (pieni ikoni) |
| ![summer](summer.bmp) | `summer.bmp` | 32x32 | Kesä-kuvake |
| ![setup](setup.bmp) | `setup.bmp` | ? | Asetukset-painike |

## DHW (Domestic Hot Water) Icons

| Kuva | Tiedosto | Koko | Käyttö |
|------|----------|------|--------|
| ![tuv](tuv.bmp) | `tuv.bmp` | 32x32 | Lämminvesisäiliö (tila 1) |
| ![tuvel](tuvel.bmp) | `tuvel.bmp` | 32x32 | Lämminvesisäiliö (tila 2) |

## Other Icons

| Kuva | Tiedosto | Koko | Käyttö |
|------|----------|------|--------|
| ![heat](heat.bmp) | `heat.bmp` | 32x32 | Lämmitys normaali |

## Technical Details

- **Formaatti**: PC bitmap, Windows 3.x format, 8-bit color
- **Resoluutio**: 2834 x 2834 px/m
- **Koot**: 
  - 32x32: 2104 bytes
  - 64x64: 5176 bytes
- **Auth**: Vaatii HTTP Basic Auth (admin:password)
- **Encoding**: Windows-1252

## Usage in UI

```javascript
// index.htm pollaa status.xml ja kutsuu:
function setPict(xmlData, num, poc) {
    var val = getXMLValue(xmlData, 'st'+num);
    for (var i = 1; i <= poc; i++) {
        if(val == i)
            document.getElementById('st'+num+i).style.display = 'inline';
        else
            document.getElementById('st'+num+i).style.display = 'none';
    }
}

// Esim: setPict(xmlData, 1, 5) näyttää yhden st11-st15 kuvista st1-arvon perusteella
```
