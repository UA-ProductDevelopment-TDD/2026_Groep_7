# Simulatiebrug: het Bittle Platform testen zonder robot

`app/sim_bridge.py` laat het Bittle Platform praten met de PyBullet-simulator alsof het een echte Bittle met camerabordje is. Het Platform weet niet dat het een simulatie is, behalve dat je als robotverbinding 'Simulatie' kiest. De brug draait als apart proces (eigen simulatie, `coop_server` is niet nodig). `app/sim_world.py` bouwt de 3D-wereld uit een Platform-kaart.

## Starten

1. Dubbelklik `launchers/windows/Start Bittle Sim.cmd`. Die start standaard `--map standaard-hok` als `platform-data/maps/standaard-hok.json` bestaat, anders `--scenario markers-poc`. Handmatig: `.venv\Scripts\python.exe app\sim_bridge.py --map markers-poc`.
2. Start het Platform (`Start Bittle Platform.cmd`, poort 8790).
3. Camera: kies poort `wifi://127.0.0.1:3333` en verbind.
4. Robot: knop **Simulatie** (verbindt met `ws://127.0.0.1:8791/ws`).
5. Kaart: laad in het Platform dezelfde kaart als de brug gebruikt (`--map <naam>`). De simulatie gebruikt het **kaartcoordinatenstelsel zelf**: een robot op sim (4,3; 2,5) staat op kaart (4,3; 2,5). Er is geen verschuiving meer (de oude +4 m van `--scenario markers-poc` geldt alleen daar).
6. Live kijken: open `http://127.0.0.1:8791/` ("Simulatie — live"): bovenaanzicht en volgcamera, ongeveer 3 beelden per seconde, met de positie als tekst.

## Opties

`--map <naam of pad>` (kaart uit `platform-data/maps/`), `--scenario` (naam in `coop-scenarios/` of pad; zonder `--map` de hele wereld, met `--map` alleen het sjabloon voor robot en sensoren, standaard `markers-poc`), `--width/--height` (standaard 320x240), `--hfov` (standaard 53 graden, gelijk aan de Platform-standaard), `--fps` (standaard 6), `--markers <json>`, `--camera-port`, `--robot-port`, `--origin`. Zonder `--map` en zonder `--markers` wordt `<scenario>.markers.json` gezocht in `coop-scenarios/markers/`.

Handig: `/status` (stand van de robot), `/snapshot.jpg` (het kopcamerabeeld), `/view/top.jpg` en `/view/chase.jpg` (de live beelden), `POST /reset` (robot terug naar de startpositie van de kaart).

## De wereld uit een kaart (`--map`)

Elk onderdeel van de kaart wordt een Bullet-lichaam, in meters in het kaartstelsel (x rechts, y omhoog/noord, koers in graden tegen de klok in vanaf +x):

| Kaart | In de simulatie |
|---|---|
| `size` | De grond is vlak en reikt tot 1 m voorbij de kaart (de grond is gecentreerd op de oorsprong, dus de simulatie begrenst een kaart tot ongeveer 19 x 19 m). Het kaartgebied heeft een lichtere vloer en een donkere rand. |
| `fence`, `wall` | Dunne muur (1 cm dik, 30 cm hoog), hek in houtkleur, muur grijs. Open of gesloten volgens `closed`. |
| `house`, `coop` | Massieve doos (40 cm hoog), `x,y` = **midden**, `w` langs de lokale x-as, `h` langs de lokale y-as, `angle` graden. Het **huisje** heeft een blauwe deurplek op de lokale +x-wand (aanname: kaarten bevatten geen deur; de robot hoeft er niet in). |
| `obstacle` | Grijze doos van 20 cm hoog (middelpunt, `w`, `h`, `angle`). |
| `zone` | Plat gekleurd vlak op de vloer (3 mm, alleen voor de camera, geen botsing). |
| `dock` | Gele plaat (22 x 16 cm, 4 mm) met een stopblok van 6 cm hoog (3 cm dik) op 12 cm van het dockpunt, in de richting `heading`. Geen 10 cm: een hoger blok verbergt markers achter het dock. |
| `markers` | Getextureerde ArUco-bordjes zoals eerder. Staat een marker op de lijn van een hek, dan wordt alleen het bordje maximaal ongeveer 1 cm naar de wandkant geschoven, waarnaar het kijkt, anders zit het in de muur. De gemelde positie blijft de kaartpositie. |
| `robot` | Startpositie en koers van de robot (ontbreekt die, dan het midden van de kaart, koers 0). |
| `label` | Niet getekend. |

`/status` bevat `map` (de kaartnaam) en `map_pose` (`x`, `y`, `heading`, in het kaartstelsel; zonder `--map` is beide `null`).

## Wat de brug nabootst

- **Camera** (TCP 3333, Seeed SSCMA AT): `AT+BREAK`, `NAME?`, `VER?`, `INFO?`, `SENSOR`, `SAMPLE`/`INVOKE` -> JPEG-`SAMPLE`-events en `DISTANCE`-regels (ToF `tof-front`, m -> cm, `null` zonder echo, 10 per seconde).
- **Robot** (WebSocket): tekstcommando's (`k...`, `d`, `m`/`i`), binaire `I`-poses (gestreamde vaardigheden), `j` (16 servohoeken), `gp` en `gP` (`MCU: ax ay az yaw pitch roll`), `P` (`Voltage: x V`), `z`, `gb`/`gB` (bevestigd).
- **Markers**: dunne bordjes met ArUco DICT_4X4_50 en een witte rand. Formaat: `[{id, x, y, yaw, size_m, height_m, label}]`, `yaw` in graden = de richting waarin het gezicht kijkt, `size_m` = zijde van het zwarte vierkant, `height_m` = hoogte van het midden boven de grond. Een marker is op ongeveer 0,5 m leesbaar en niet meer dichterbij dan ongeveer 0,4 m (dan valt hij uit beeld); de dockmarker van 5 cm is vanaf ongeveer 1 m niet meer te lezen.
- **Live kijkvenster**: een achtergrondthread rendert alleen als iemand kijkt (stopt na 6 s zonder verzoek), hooguit 3 rondes per seconde en wacht minstens 1,5 keer zo lang als een ronde duurde. Zo houdt de camerastream zijn deel van de simulatie. Een ronde kost ongeveer 0,3 s.

## Simulatiewaarden (alleen simulatie, NIET gemeten op een echte robot)

Gemeten met `python app\sim_world.py --calibrate` op een vlakke lege kaart (resultaat in `app/sim_calibration.json`, ook in `/status` onder `calibration`). Snelheden over de periode 2 s tot 6 s na het commando; vertraging = simulatietijd tot de robot 1 cm verplaatst is (draaien: 3 graden gedraaid).

| Commando | Waarde in de simulatie | Vertraging |
|---|---|---|
| `kwkF` (vooruit lopen) | 0,052 m/s | 0,22 s |
| `kbk` (achteruit) | 0,083 m/s | 0,39 s |
| `kvtL` (links draaien) | 10,4 graden/s | 1,19 s |
| `kvtR` (rechts draaien) | 10,2 graden/s (negatief = rechtsom) | 1,39 s |

Gebruik deze getallen om stappen en draaiingen te plannen in de simulatie; voor de echte robot moeten ze apart gemeten worden ([ONBEKEND]).

## Simulatie-afspraken

- IMU: ax ay az in g (az ongeveer 1,0 in rust); yaw is relatief ten opzichte van de koers bij verbinden/reset, **links draaien = positief**. Het echte teken van yaw, pitch en roll in de firmware is [ONBEKEND]. Pitch en roll komen uit de simulator (pitch positief = neus omlaag).
- Spanning: lineair 6,4 V (leeg) tot 8,4 V (vol) uit de simulatorbatterij; de echte ontlaadcurve is [ONBEKEND].

## Beperkingen

- Het beeld komt van Bullets TinyRenderer: eenvoudige belichting, geen schaduw, geen lensvervorming of bewegingsonscherpte. Alleen de markers hebben een textuur.
- Geen servovertraging of firmware-balansregeling: poses zijn ideale doelposities binnen de servosnelheid van het scenario; gaits spelen open-loop. Valt de robot, dan geeft de simulatie dat niet altijd zoals de echte.
- De IMU heeft geen drift of ruis; `gp` geeft de ideale stand.
- Met `--map` is de wereld vlak (geen hobbels, geen modder, geen kippen of vossen); kaarten bevatten die niet. De dockmagneet en het automatisch opladen bestaan alleen als het oude coop-scenario.
- De robot mag niet door muren of de doos van het huisje; naar binnen gaan kan niet (geen deuropening). Loopt de robot de grond af (meer dan 1 m buiten de kaart), dan pauzeert de simulatie: `POST /reset`.
- Een kaart groter dan ongeveer 19 x 19 m wordt geweigerd.
- `K`-uploads (opgeslagen vaardigheid in het geheugen) worden niet gesimuleerd; gebruik de standaard gestreamde weergave. `gc` (kalibratie) en firmware-functies die niet in de simulator bestaan, doen niets.
- De camerapositie (kop, +5 cm, 1 cm omhoog) en het gezichtsveld volgen het scenario, niet het echte Seeed-bordje. Stel in het Platform het gezichtsveld gelijk aan `--hfov`.
- De brug luistert alleen op 127.0.0.1 en accepteert WebSocket-verbindingen vanaf `http://127.0.0.1:8790` en `http://localhost:8790`.
