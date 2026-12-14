# Bittle Studio

> Team `t2-hw-sim`, spoor simulatie. Status: `bezig`. Stand van 2026-12-14.
> Eerst lezen voor wie eraan werkt (mens of AI-agent): `CLAUDE.md` in deze map.

## Wat het is

Een webpagina die op je eigen computer draait, om onze Bittle X te bedienen en wandelpatronen te maken. Een 3D-robot toont eerst wat de echte robot zal doen. Zo volgt de Studio de afspraak van `t2-hw-sim`: eerst in simulatie, dan pas op de robot.

Drie tabbladen:

| Tabblad | Wat je er doet | Uitleg |
|---|---|---|
| **Studio** | robot verbinden (Bluetooth of USB) en de camera-XIAO (camera + ToF 8×8); gangen kiezen, bekijken op de 3D-robot, afspelen en besturen; gyro; 3D-omgeving en nek-scan; **Nulpositie** | `docs/robot.md`, `docs/gangen.md`, `docs/3d-omgeving.md`, `docs/camera-en-tof.md` |
| **Wandelpatroon maken** | gangen maken met keyframes: de robot van opzij, poten verslepen, tijdlijn per poot, **Elke poot om de beurt** | `docs/gangen.md`, Keyframes |
| **Kalibreren** | elke servo naar een ingetypte hoek; nulpunten lezen, zetten en op de robot bewaren | `docs/robot.md` |

De 3D-robot is een weergave, geen fysica-simulatie: hij toont houdingen en bewegingen, geen evenwicht of krachten.

## Gebruiken (Windows)

1. Installeer **Python 3.11 of 3.12** (python.org; vink "Add python.exe to PATH" aan).
2. Dubbelklik eenmalig **`Setup.cmd`** in deze map. Dat maakt `.venv/` hier aan (staat niet in git) en installeert de pakketten uit `app/requirements.txt`.
3. Dubbelklik **`Start Bittle Studio.cmd`**. De pagina opent op http://127.0.0.1:8800. Laat het zwarte venster open; sluit het om te stoppen.
4. Gebruik **Chrome of Edge**: Bluetooth en USB vanuit een webpagina werken alleen daar.
5. Zonder robot: klik **Test** in de bovenbalk. Alles wat naar de robot zou gaan, staat dan in het Logboek onderaan.

Voor je met de echte robot werkt: `_config/veiligheid-robot.md` in de root van de repo, en schrijf de sessie in `LOGBOEK.md`.

## Wat er in deze map zit

| Map | Wat |
|---|---|
| `app/` | de server (Python, FastAPI) en de pagina (`app/web/`); tests in `app/tests/` |
| `data/gangen/` | de gangen, één JSON per gang: E1 en E2 van de Gang-maker, en onze keyframe-gangen |
| `data/instellingen.json` | waar de camera op het hoofd zit en hoe het ToF-raster ligt |
| `robot-models/bittle/` | het 3D-model: Bittle X met de Try 2-poten (URDF + meshes), kniemotoren aan de buitenkant |
| `firmware/OpenCatEsp32/` | de firmware van de BiBoard: OpenCatEsp32 van Petoi (commit `6f7c226`) met onze aanpassingen achter `#define STUDIO_FIRMWARE`; verschil met het origineel in `STUDIO_CHANGES.patch`. Uitleg en uploaden: `docs/firmware.md` |
| `firmware/bittle-camera/` | de firmware van de camera-XIAO |
| `docs/` | uitleg per onderdeel, en `docs/plan.md` met wat klaar is en wat nog open staat |

## Hoe het getest is

| Test | Resultaat | Datum |
|---|---|---|
| `app/tests/` (10 tests: server, gangbestanden, instellingen, scans). Starten: `cd app` en `..\.venv\Scripts\python.exe -m unittest discover -s tests -v` | alle 10 geslaagd | 2026-12-14 |
| De pagina in Chromium met de Test-robot: drie tabbladen, vier gangen, 3D-model geladen | geen fouten in de console | 2026-12-14 |
| Keyframe-editor en **Elke poot om de beurt** in de browser (slepen, kant wisselen, afspelen, ongedaan maken, bewaren) | werkt; dezelfde standen als voorheen voor E1 en E2 | 2026-12-10 |
| Per onderdeel | zie de kolom "Stand" in `docs/plan.md` | |

Niets hiervan is op de echte robot getest, tenzij `docs/plan.md` of `LOGBOEK.md` het anders zegt.

## Nog onbekend

- `[ONBEKEND]` Hoe E1, E2, de keyframe-gangen, de bochten en de gyro-balans werken op de echte robot met de Try 2-poten. Of hij met één poot omhoog in evenwicht blijft (**Elke poot om de beurt**): eerst op een standaard testen.
- `[ONBEKEND]` De Studio-firmware is nog niet gecompileerd en niet op de robot getest (`docs/firmware.md`).
- `[ONBEKEND]` Hoogte, positie, kanteling en beeldhoek van de camera op de robot, en de draairichting van de nekservo (`docs/3d-omgeving.md`).
- De massa's in het 3D-model zijn niet door ons nagekeken (`../../CONTEXT.md`), en de Studio gebruikt ze niet: de 3D-robot toont houdingen, hij voorspelt geen evenwicht.
- Meer open vragen: `docs/plan.md`, "Open vragen".

## Licenties

- `robot-models/bittle/`: GPL-3.0 (afgeleid van het Bittle-URDF; bron in `SOURCE.md`). Wat het team met afgeleide bestanden doet, is open keuze 12 in `BESLUITEN.md`.
- `firmware/OpenCatEsp32/`: MIT (Petoi), met de licenties van de meegeleverde bibliotheken in hun eigen map.
- `app/web/vendor/three/`: three.js, MIT.
- `LICENSE` in deze map: GPL-3.0, overgenomen uit de vorige Bittle Studio.
