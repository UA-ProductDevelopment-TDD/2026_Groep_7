# Simulatiebrug: het Bittle Platform testen zonder robot

`app/sim_bridge.py` laat het Bittle Platform praten met de PyBullet Coop-simulator alsof het een echte Bittle met camerabordje is. Het Platform weet niet dat het een simulatie is, behalve dat je als robotverbinding 'Simulatie' kiest. De brug draait als apart proces (eigen simulatie, `coop_server` is niet nodig).

## Starten

1. Dubbelklik `launchers/windows/Start Bittle Sim.cmd` (of: `.venv\Scripts\python.exe app\sim_bridge.py --scenario markers-poc`).
2. Start het Platform (`Start Bittle Platform.cmd`, poort 8790).
3. Camera: kies poort `wifi://127.0.0.1:3333` en verbind.
4. Robot: knop **Simulatie** (verbindt met `ws://127.0.0.1:8791/ws`).
5. Kaart: laad kaart `markers-poc` (`platform-data/maps/markers-poc.json`). Kaart-oorsprong (0,0) = sim (-4,-4); de markers hebben dezelfde ids en posities (+4 m) als in de simulatie.

Opties: `--scenario` (naam in `coop-scenarios/` of pad), `--width/--height` (standaard 320x240), `--hfov` (standaard 53 graden, gelijk aan de Platform-standaard), `--fps` (standaard 6), `--markers <json>`, `--camera-port`, `--robot-port`. Zonder `--markers` wordt `<scenario>.markers.json` gezocht in `coop-scenarios/markers/`.

Handig: `http://127.0.0.1:8791/status` (stand van de robot), `/snapshot.jpg` (het huidige camerabeeld), `POST /reset` (robot terug naar start, nodig als hij van het terrein liep).

## Wat de brug nabootst

- **Camera** (TCP 3333, Seeed SSCMA AT): `AT+BREAK`, `NAME?`, `VER?`, `INFO?`, `SENSOR`, `SAMPLE`/`INVOKE` -> JPEG-`SAMPLE`-events en `DISTANCE`-regels (ToF `tof-front`, m -> cm, `null` zonder echo, 10 per seconde).
- **Robot** (WebSocket): tekstcommando's (`k...`, `d`, `m`/`i`), binaire `I`-poses (gestreamde vaardigheden), `j` (16 servohoeken), `gp` en `gP` (`MCU: ax ay az yaw pitch roll`), `P` (`Voltage: x V`), `z`, `gb`/`gB` (bevestigd).
- **Markers**: dunne bordjes met ArUco DICT_4X4_50 en een witte rand. Bestandsformaat: `[{id, x, y, yaw, size_m, height_m, label}]`, x en y in meter, **yaw in graden** = de richting waarin het gezicht kijkt (tegen de klok in vanaf +x), `size_m` = zijde van het zwarte vierkant, `height_m` = hoogte van het midden boven de grond. Zelfde schema als de Platform-kaart.

## Simulatie-afspraken (niet gemeten op een echte robot)

- IMU: ax ay az in g (az ongeveer 1,0 in rust); yaw is relatief ten opzichte van de koers bij verbinden/reset, **links draaien = positief**. Het echte teken van yaw, pitch en roll in de firmware is [ONBEKEND]. Pitch en roll komen uit de simulator (pitch positief = neus omlaag).
- Spanning: lineair 6,4 V (leeg) tot 8,4 V (vol) uit de simulatorbatterij; de echte ontlaadcurve is [ONBEKEND].

## Beperkingen

- Het beeld komt van Bullets TinyRenderer: eenvoudige belichting, geen schaduw, geen lensvervorming of bewegingsonscherpte. Alleen de markers hebben een textuur. Kleine markers (de dockmarker van 5 cm) zijn vanaf ongeveer 1 m niet meer te lezen.
- Geen servovertraging of firmware-balansregeling: poses zijn ideale doelposities binnen de servosnelheid van het scenario; gaits spelen open-loop. Valt de robot, dan geeft de simulatie dat niet altijd zoals de echte.
- De IMU heeft geen drift of ruis (ruis staat in het scenario op 0); `gp` geeft de ideale stand.
- `K`-uploads (opgeslagen vaardigheid in het geheugen) worden niet gesimuleerd; gebruik de standaard gestreamde weergave. `gc` (kalibratie) en firmware-functies die niet in de simulator bestaan, doen niets.
- De camerapositie (kop, +5 cm, 1 cm omhoog) en het gezichtsveld volgen het scenario, niet het echte Seeed-bordje. Stel in het Platform het gezichtsveld gelijk aan `--hfov`.
- De brug luistert alleen op 127.0.0.1 en accepteert WebSocket-verbindingen vanaf `http://127.0.0.1:8790` en `http://localhost:8790`.
