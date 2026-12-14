# 3D-omgeving: camera en ToF samen

De camera ziet kleur maar geen afstand; de ToF (VL53L5CX) meet afstand in 8×8 vakjes maar ziet geen kleur. Samen maken ze een 3D-beeld van de ruimte rond de robot.

## Op de pagina

| Waar | Wat |
|---|---|
| Kaart **Camera + ToF** | Het live camerabeeld met het 8×8-raster erover (kleur: dichtbij warm, ver koel; getal: afstand in cm). Knoppen om het raster juist op het beeld te leggen. |
| Kaart **3D-robot en omgeving**, vinkje **Live** | Wat camera en ToF nu zien, als vlak in 3D voor de robot, in de vorm die de ToF meet. |
| Knop **Nek-scan** | De robot blijft staan en draait alleen zijn hoofd van −90° (rechts) tot +90° (links) in stappen van 15°. Bij elke stand bewaart de server een foto en een raster. Daarna staat rond de 3D-robot een omgeving. |
| Keuzelijst, **Wis**, **Overzicht** | Een bewaarde scan tonen, wissen, of uitzoomen. |

Zonder verbonden robot draait het hoofd alleen in 3D: alle foto's kijken dan dezelfde kant op (goed om te oefenen, geen echte scan). De nek krijgt servo 0 als `I`-commando, alleen na de klik op Nek-scan (regel 1 in `CLAUDE.md`). Stop en Esc breken de scan af.

## Het raster juist leggen

Hoe het raster op het beeld ligt, hangt af van hoe de sensor gemonteerd is. Houd je hand links voor de sensor: moet in het raster ook links een dichtbij-vak (warm) verschijnen, op de hand in het beeld. Zo niet: **Spiegelen**, **Ondersteboven** of **90° draaien**. De schuifjes schuiven het raster over het beeld (de sensor zit niet precies in de lens). Dit wordt bewaard in `data/instellingen.json` en geldt voor alles (paneel, Live, nieuwe scans).

## Hoe het 3D-beeld gemaakt wordt (`app/web/omgeving.js`)

1. Elke foto wordt een raster van 25×25 punten. Elk punt ligt op zijn eigen kijkstraal (gewone camera, beeldhoek uit de instellingen).
2. Hoe ver op die straal: binnen het vierkant van de ToF de diepte uit zijn 8×8-raster (vloeiend tussen de middens van de vakjes), erbuiten die van het dichtstbijzijnde randvakje. Vakjes zonder meting krijgen het gemiddelde van hun buren.
3. Komt een straal eerst de vloer tegen, dan ligt het punt op de vloer. Zo valt de onderkant van een foto plat en staat de rest recht.
4. Bij een scan toont elke foto alleen haar eigen strook (tot halverwege de buurfoto's), zodat de stroken aansluiten.
5. De nek draait om een as die 30° voorover helt (model van Petoi), dus bij 90° nek kijkt de camera ongeveer 74° opzij en wat omhoog (`neckView`).

Een scan bewaart alleen ruwe gegevens (nekhoek, foto, raster in mm, de instellingen van dat moment). Een betere tekenwijze werkt dus ook op oude scans.

## Instellingen (`data/instellingen.json`, `GET/PUT /api/instellingen`)

| Sleutel | Wat | Standaard | Grenzen |
|---|---|---|---|
| `camera.height` | hoogte van de lens boven de vloer (m) | 0.10 `[ONBEKEND]` | 0.01–1 |
| `camera.forward` | hoe ver voor het midden van het lijf (m) | 0.10 `[ONBEKEND]` | −0.3–0.5 |
| `camera.tilt` | hoeveel graden de camera omlaag kijkt | 0 `[ONBEKEND]` | −60–60 |
| `camera.hfov` | horizontale beeldhoek van de camera (°) | 53 `[ONBEKEND]` | 20–160 |
| `tof.fov` | beeldhoek van de ToF (°; VL53L5CX volgens ST: 45° × 45°, 63° diagonaal) | 45 | 20–90 |
| `tof.mirror`, `tof.flip`, `tof.rotate` | raster spiegelen, ondersteboven, kwartslag | uit | |
| `tof.shiftX`, `tof.shiftY` | raster verschuiven (deel van het beeld, + = rechts/omlaag) | 0 | −0.3–0.3 |

De `camera`-waarden zijn nog niet gemeten op de robot: meet ze en zet ze in het bestand (de pagina heeft er nog geen knoppen voor).

## Scans (`data/scans/<id>/`)

`scan.json`:

```json
{ "format": "bittle-scan", "version": 1, "id": "3f2a…", "name": "Scan 10-12 14:42", "created": 1796910000.0,
  "settings": { "camera": {…}, "tof": {…} },
  "steps": [ { "index": 0, "neck": -90, "photo": "foto-01.jpg", "depth": { "sensor": "vl53l5cx", "rows": 8, "cols": 8, "mm": [64 getallen], "status": [64 getallen] }, "time": … } ] }
```

API: `GET/POST /api/scans`, `GET/DELETE /api/scans/{id}`, `POST /api/scans/{id}/step {neck}` (neemt het tweede nieuwe camerabeeld en het eerste nieuwe raster na de vraag, zodat het hoofd stilstaat), `GET /api/scans/{id}/files/foto-NN.jpg`. Hoogstens 40 standen per scan.

## Open

- `[ONBEKEND]`: of servo 0 op de echte robot met + naar links draait zoals in het 3D-model (`app/web/robot.js`). Draait hij andersom, dan liggen de stroken in spiegelbeeld: dan het teken omdraaien.
- De robot draait zijn lijf niet; een omgeving uit meerdere plaatsen samenvoegen zit niet in deze app.
