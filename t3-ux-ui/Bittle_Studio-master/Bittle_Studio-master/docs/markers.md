# Robot lokaliseren met ArUco-markers

De camera ziet geprinte markers op bekende plekken (hok, oplaadstation). Uit hoe zo'n marker in beeld staat, berekent het platform waar de robot staat op de kaart (x, y in meter, richting in graden).

## 1. Markers printen

```
python dev-tools/make_markers.py --ids 0 1 2 3 --size-cm 10
```

- Resultaat in `platform-data/markers/`: een PNG per id en `markers-a4.pdf` (300 dpi).
- Print de PDF op **100%** ("werkelijke grootte", niet "aanpassen aan pagina"). Meet daarna met een liniaal de zijde van het **zwarte vierkant** en gebruik dat getal als `size_m`.
- Woordenboek: ArUco `DICT_4X4_50`, dus ids 0 tot 49. Gebruik elk id maar op een plek.
- Plak de print op een vlak, stijf plaatje (geen golvend papier): een kromme marker geeft een foute plaats.

## 2. Waar plakken

- Op **dezelfde hoogte als de camera**, gemeten tot het **midden** van de marker. Die hoogte komt in `height_m` van de marker; de camerahoogte staat in de instellingen (`camera.height`, standaard 0,10 m).
- Zorg dat het gezicht van de marker naar de plek kijkt waar de robot komt, niet te schuin (liefst minder dan 60 graden afwijking).
- Minstens twee markers tegelijk in beeld geeft een veel betere richting dan een. Zet ze dus bijvoorbeeld op twee muren van het hok en bij het oplaadstation.

## 3. Op de kaart invullen

In het kaartbestand (`platform-data/maps/<naam>.json`) staat een lijst `markers`. Een kaart zonder deze lijst werkt gewoon nog:

```json
"markers": [
  {"id": 0, "x": 2.0, "y": 0.0, "yaw": 180, "size_m": 0.10, "height_m": 0.10, "label": "hok achterwand"}
]
```

- `x`, `y`: plaats van het midden van de marker in meter (x naar rechts, y omhoog/noord, zoals de kaart).
- `yaw`: richting waarin het bedrukte vlak kijkt, in graden tegen de klok in vanaf +x. Een marker op een muur op x = 2 die naar het westen (naar de robot) kijkt, heeft `yaw` 180.
- `size_m`: zijde van het zwarte vierkant. `height_m`: hoogte van het midden boven de vloer. `label`: vrije tekst.

## 4. Gebruiken

- `GET /api/markers/detect?map=<kaartnaam>&neck=0` leest het nieuwste camerabeeld.
- `POST /api/markers/detect-image?map=<kaartnaam>` met de JPEG als body doet hetzelfde op een bestand (testen, simulatie).

## Wat is bij benadering

- De cameramatrix is een **benaderd gaatjesmodel** uit de beeldbreedte en het horizontale gezichtsveld (`camera.hfov`, standaard 53 graden). Echte kalibratie van de Grove Vision AI V2: [ONBEKEND]. Een fout in `hfov` geeft een fout in afstand.
- Geen lensvervorming gecorrigeerd. Camerahoogte, kantelhoek en voorwaartse afstand komen uit de instellingen; als die niet kloppen, klopt ook de plaats niet.
- Nekhoek wordt alleen meegenomen als de aanroep `neck` meegeeft; anders wordt 0 aangenomen.
- Op 240x240 pixels is een marker van 10 cm op ongeveer 1 tot 1,5 m nog maar 15 tot 25 pixels groot. Hoe ver ze echt betrouwbaar gevonden worden is **niet gemeten op de hardware** [ONBEKEND]; de tests werken alleen met gesimuleerde beelden. Een grotere marker (15 tot 20 cm) vergroot het bereik.
- Een enkele marker die recht van voren in beeld staat, geeft een onzekere richting (enkele graden); twee markers samen lossen dat op.
