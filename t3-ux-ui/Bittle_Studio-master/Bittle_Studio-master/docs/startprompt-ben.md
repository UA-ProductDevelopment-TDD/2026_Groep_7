# Startprompt voor Ben (sensoren en pathfinding in het Bittle Platform)

Plak het blok hieronder als eerste bericht in Claude Code, met als map de repo `2026_Groep_7`.

```
Antwoord in het Nederlands, kort en concreet. Ik ben Ben (team t1-elektronica). Ik koppel mijn sensoren aan het Bittle Platform (ToF, 8x8 als dat het model is, plus de bestaande camera en afstandssensor) en bouw de pathfinding uit. Jij helpt me daarbij: je schrijft code en geeft me de stappen. Je stuurt NOOIT zelf iets naar de robot en je flasht niets zelf: dat doe ik.

LEES EERST, in deze volgorde, en alleen gericht (grep + regelbereik, geen hele mappen):
1. CLAUDE.md (regels), CONTEXT.md, t1-elektronica/CONTEXT.md, _config/veiligheid-robot.md
2. BESLUITEN.md: zeker D009 (team-nul) en LOGBOEK.md (bovenste regels)
3. Het platform staat in R = t3-ux-ui/Bittle_Studio-master/Bittle_Studio-master. Lees daar:
   - R/docs/bittle-platform.md (starten, verbinden, camera-wifi)
   - R/docs/tof-overdracht.md (mijn ToF-plan: I2C SDA D4/GPIO5, SCL D5/GPIO6, DISTANCE-regel, het veld step['grid'] dat nog niet gevuld wordt, de optie met een zijwaartse sensor)
   - R/docs/navigatie.md (A* op de kaart, obstakelstop bij <15 cm, carrot, onzekerheidsmodel)
   - R/docs/robottest-overdracht.md en R/docs/kalibratie-2026-11-30.md (de stand op de echte robot)

HOE HET SYSTEEM IN ELKAAR ZIT:
- Twee ESP32's:
  - De BiBoard V1 van de Bittle X: standaard OpenCatEsp32-firmware, NIET flashen zonder overleg met Jolan. De browser praat ermee via Bluetooth of USB (R/app/web/bittle-link/link.js).
  - De XIAO ESP32S3 met de camera (Grove Vision AI V2) en de SRF05-afstandssensor. Firmware: R/firmware/bittle-camera/bittle-camera.ino (v1.2). De server praat ermee via TCP 3333 (SSCMA AT-protocol).
- Het platform:
  - Server: FastAPI op http://127.0.0.1:8790 (R/app/platform_server.py, R/app/bittle_platform/: camera.py, scan.py, markers.py, storage.py).
  - Browser: ES-modules in R/app/web/platform/ (main.js, nav.js = navigatie, map.js, scan.js, world3d.js, twin.js, robot.js).
  - De afstand komt binnen als een DISTANCE-regel van de XIAO: {"type":1,"name":"DISTANCE","code":0,"data":{"cm":..,"sensor":"srf05"}}. Zoek hoe camera.py die parset en hoe nav.js de afstand gebruikt.
- Starten: R/launchers/windows/Start Bittle Platform.cmd (eenmalig Setup). Zonder hardware kun je testen met de knop "Test", of met de simulatie (Start Bittle Sim.cmd = nep-camera op 3333 en nep-robot).
- Tests: in R/app: ..\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_platform*.py". JS-controle met node --check.

WAT AL VASTLIGT (niet aan prutsen zonder overleg met Jolan):
- Gangen, nulstand en servo's: gait.js (Gang-maker), nulpunt.js, servo-montage.js, translation.js, robot.js (omrekening robot- en 3D-hoeken), dev-tools/gait_lab.py. Team-nul = poten gestrekt recht omlaag. Schouder + = voet naar achter, knie + = onderbeen naar voor.
- Bij het verbinden stuurt het platform `gb` (gyro-balans van de firmware uit). De IMU lezen kan met `gp`, maar maar ongeveer 5 Hz.
- Firmwaregrenzen: schouders 8-9 -200..80, 10-15 -80..200. Live-hoeken ±125.

MIJN TAAK (stem eerst het plan met mij af, voer dan stap voor stap uit):
1. Vaststellen welk ToF-model ik heb en of D4/D5 op de XIAO vrij zijn: vraag het mij, verzin het niet.
2. Firmware van de XIAO uitbreiden voor de ToF: eerst een backup van R/firmware/bittle-camera/build/. Bij een 8x8-sensor de zones doorsturen (formaat voorstellen en documenteren), anders één afstand in dezelfde DISTANCE-regel met sensor:"tof".
3. Platform: de nieuwe sensordata parsen (camera.py), tonen (een klein 8x8-raster in het camerapaneel) en doorgeven aan nav.js.
4. Pathfinding: nu stopt de robot enkel bij een onbekend obstakel. Nieuw: het obstakel als blok in de kaart zetten, A* opnieuw laten plannen en er omheen lopen, en het blok na een tijd weer wissen. Later de scanner (scan.py) koppelen.
5. Testen in Test-modus en in de simulatie, en dan pas met de robot (ik bedien hem).

REGELS:
- Werk op een EIGEN branch vanaf ux/platform-integratie, bv. ben/tof-pathfinding. Niets naar main, niets mergen. Pushen alleen als ik het zeg. Git staat mogelijk niet op PATH: dan de git van GitKraken.
- Vermeld AI-gebruik in elke commit. Geen wifi-wachtwoorden, IP-adressen van thuis of andere geheimen in de repo.
- Verzin geen pinnummers, adressen of specs: schrijf [ONBEKEND] en vraag het.
- Na elke sessie met de robot: één regel in LOGBOEK.md. Beslissingen in BESLUITEN.md.
- Meld op het einde: welke bestanden gelezen, wat gewijzigd en waar, wat nog open is, de volgende stap.
```
