Palauta unet (Suspend) — ohjeet

Tämä tiedosto kertoo, miten palautat järjestelmän mahdollistamaan suspendin ja unien käsittelyn, jos olet aiemmin estänyt ne.

1) Poista maskaus (salli sleep/suspend/hibernate)

sudo systemctl unmask sleep.target suspend.target hibernate.target hybrid-sleep.target

2) Jos muutit `/etc/systemd/logind.conf` ja haluat palauttaa varmuuskopion

# jos tein varmuuskopion aiemmin
sudo cp /etc/systemd/logind.conf.bak /etc/systemd/logind.conf
sudo systemctl restart systemd-logind

Jos et ole varma, voit myös avata tiedoston ja poistaa rivit, jotka lisäsit (HandleLidSwitch / IdleAction) ja sen jälkeen:

sudo systemctl restart systemd-logind

3) Palauta työpöydän asetukset (Cinnamon/GNOME)

Cinnamon (komennot palauttavat oletusasetukset):

gsettings reset org.cinnamon.settings-daemon.plugins.power sleep-inactive-ac-type
gsettings reset org.cinnamon.settings-daemon.plugins.power sleep-inactive-battery-type
gsettings reset org.cinnamon.desktop.session idle-delay

GNOME:

gsettings reset org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type
gsettings reset org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout

4) Tarkista ja testaa

# Näytä maskatun tilan tila
systemctl status sleep.target suspend.target hibernate.target hybrid-sleep.target

# Kokeile järjestelmäsi siirtämistä suspend-tilaan (varovaisesti)
sudo systemctl suspend

# Tarkista viimeisimmät lokimerkinnät, jos jokin meni pieleen
journalctl -b --no-pager | grep -i suspend || true
journalctl -b --no-pager | grep -i sleep || true

5) Wake-on-LAN (valinnainen)

Jos haluat herättää koneen etänä, ota WOL käyttöön:

sudo apt install -y ethtool
sudo ethtool -s <interface> wol g
# korvaa <interface> esim. enp3s0 tai wlp3s0 (langallinen/wlan)

6) Palautusohje tiivistettynä

- `unmask` palauttaa mahdollisuuden siirtyä uniin
- `cp /etc/systemd/logind.conf.bak /etc/systemd/logind.conf` palauttaa logind-muutokset
- `gsettings reset ...` palauttaa GUI-asetukset
- testaa `sudo systemctl suspend` ja tarkista `journalctl`-lokit

Muistiinpanot
- Varmista, että otat varmuuskopion ennen muutosten tekemistä. Tämän repossa on varmuuskopio `/etc/systemd/logind.conf.bak` jos olin aiemmin tekemässä muutoksia.
- Jos kone on kannettava ja haluat pitää sen käynnissä vain verkkovirtaan kytkettynä, harkitse erillisiä AC/ Battery -asetuksia.

