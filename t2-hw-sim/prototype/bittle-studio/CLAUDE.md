# CLAUDE.md: Bittle Studio

> Lees dit eerst (mens of AI-agent). Kort; details staan in `docs/`. Voor wie de app alleen wil gebruiken: `README.md`.

## Wat dit is

Bittle Studio is **één webpagina** om de Petoi Bittle X van ons team (groep 7, Technology-driven Design, UAntwerpen) te bedienen en te zien wat hij waarneemt:

In de teamrepo staat deze map als `t2-hw-sim/prototype/bittle-studio/`; wie er gebruikt (start, tests, wat onbekend is): `README.md`.

Drie tabbladen: **Studio** (alles hieronder, met de knop **Nulpositie** onder de 3D-robot), **Wandelpatroon maken** (de keyframe-editor naast de 3D-robot) en **Kalibreren** (elke servo naar een ingetypte hoek, `docs/robot.md`).

1. **Verbinden**: de robot (Bluetooth/USB) en de camera-XIAO (camera + ToF 8×8, via USB of wifi).
2. **Gangen**: wandelpatronen kiezen, bekijken op de 3D-robot en afspelen op de robot; later ook maken en aanpassen.
3. **3D-omgeving**: camera en ToF samen bouwen een 3D-beeld van de ruimte rond de robot : live, en met een nek-scan rondom (`docs/3d-omgeving.md`).

Bewust **niet** in deze app (staat in de teamrepo `UA-ProductDevelopment-TDD/2026_Groep_7`, map `t3-ux-ui/Bittle_Studio-master/`, en in de oude map `Desktop\Bittle_Studio-oud-2026-12-10`): kaarteditor, navigatie, markers, vosherkenning, simulator (pybullet), Nulpunt, Servo-montage, Robottest.

## Mappen

| Map / bestand | Wat | Meer uitleg |
|---|---|---|
| `Setup.cmd`, `Start Bittle Studio.cmd` | eenmalig installeren; starten (http://127.0.0.1:8800) | `README.md` |
| `app/server.py` | de server (FastAPI): pagina, 3D-model, gangen-API, camera-API, instellingen, scans | dit bestand, sectie API |
| `app/studio/` | Python: `camera.py` (camera-XIAO lezen), `gangen.py` (gangbestanden controleren en bewaren), `instellingen.py` (camera op het hoofd, ligging van het ToF-raster), `scans.py` (nek-scans bewaren) | `docs/camera-en-tof.md`, `docs/gangen.md`, `docs/3d-omgeving.md` |
| `app/web/` | de pagina: `index.html`, `studio.css`, `main.js` (koppelt alles), `robot.js`, `gangen.js` (gangen maken, besturen, afspelen), `keyframes.js` (keyframe-editor: zijaanzicht + tijdlijn, tabblad Wandelpatroon maken), `kalibratie.js` (tabblad Kalibreren en Nulpositie), `basis.js` (bovenbalk Basis: gyro, spraak, aanraking, willekeurig gedrag aan / uit), `gyro.js` (gyro: firmware-balans of Studio-correctie), `twin.js` (3D-robot), `camerapanel.js` (beeld + raster), `depth.js` (raster omzetten), `omgeving.js` (3D-omgeving), `scan.js` (nek-scan), `ui.js` | per bestand een kop in commentaar |
| `app/web/lib/` | `link.js` + `sensors.js`: het Bittle-protocol (BLE/USB/test), ongewijzigd uit het teamplatform | `docs/robot.md` |
| `app/web/vendor/three/` | three.js 0.175.0 (alleen de gebruikte bestanden), MIT-licentie | |
| `app/tests/` | tests van de server en de gangbestanden | sectie Testen |
| `data/gangen/` | één JSON per gang (nu Gang E1 en E2) | `docs/gangen.md` |
| `data/instellingen.json`, `data/scans/` | instellingen van camera en ToF; bewaarde nek-scans (foto's + rasters; niet in git) | `docs/3d-omgeving.md` |
| `firmware/bittle-camera/` | firmware van de camera-XIAO (bron + build van versie 1.3) | `docs/camera-en-tof.md` |
| `robot-models/bittle/` | 3D-model: Bittle X met de Try 2-poten (URDF + meshes), licentie in `LICENSE`/`SOURCE.md` | |
| `docs/` | uitleg per onderdeel en het plan | `docs/plan.md` |
| `.venv/` | Python-omgeving (niet in git), gemaakt door `Setup.cmd` | |

## Regels

1. **De robot krijgt alleen iets op een klik van een mens.** Geen code die vanzelf beweegt. Stop (knop of Esc) stuurt altijd `kbalance`.
2. **Nooit de BiBoard flashen of kalibreren vanuit deze app** (geen `!`, `c`, `gc`, `gci`, `s`). De firmware van de BiBoard is van het team (Jolan, `_config/veiligheid-robot.md` in de teamrepo).
3. **De camera-XIAO flashen** doet Ben, of een agent alleen met zijn uitdrukkelijke OK. Eerst een kopie van `firmware/bittle-camera/build/`.
4. **Hoeken zijn robothoeken in team-nul** (beslissing D009 in de teamrepo): 0 = bovenpoot en onderbeen gestrekt recht omlaag; schouder + = voet naar achter; knie + = onderbeen naar voor. Ze gaan zo naar de servo's; de 3D-robot rekent ze om (`gangen.js`, `robotToTwin`).
5. **Verzin geen gegevens** (pinnen, maten, snelheden): schrijf `[ONBEKEND]` en vraag het.
6. **Taal:** de pagina en de docs in het Nederlands; code en commentaar in het Engels.
7. **Houd het klein en duidelijk.** Elke nieuwe functie krijgt een plek in de tabel hierboven en een stukje in `docs/`. Geen tweede versie van iets naast de eerste: vervang of verwijder.

## API (server)

| Methode en pad | Wat |
|---|---|
| `GET /` | de pagina |
| `GET /api/info` | naam, of deze computer mag wijzigen, URL van het 3D-model |
| `GET /api/gangen`, `GET/PUT/DELETE /api/gangen/{id}` | gangen lijsten, lezen, bewaren, wissen (id: kleine letters, cijfers, streepjes) |
| `GET /api/camera/ports`, `POST /api/camera/connect {port, resolution}`, `POST /api/camera/disconnect` | camera-XIAO verbinden; poort is een COM-poort of `wifi://adres` |
| `GET /api/camera/status`, `/frame.jpg`, `/stream`, `/depth` | toestand, beeld, live beeld (MJPEG), het nieuwste 8×8-raster |
| `GET/PUT /api/instellingen` | camera op het hoofd en ligging van het ToF-raster |
| `GET/POST /api/scans`, `GET/DELETE /api/scans/{id}`, `POST /api/scans/{id}/step {neck}`, `GET /api/scans/{id}/files/{foto}` | nek-scans: lijst, nieuw, lezen, wissen, één stand toevoegen (foto + raster), foto |

Alleen deze computer (localhost) mag iets wijzigen; met `--lan` kunnen anderen meekijken.

## Testen

```bash
cd app
..\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

De pagina zelf: start de app, open http://127.0.0.1:8800, klik **Test** (robot zonder hardware); alles wat naar de robot zou gaan, staat dan in het Logboek onderaan.

## Stand en volgende stap

Zie `docs/plan.md`.
