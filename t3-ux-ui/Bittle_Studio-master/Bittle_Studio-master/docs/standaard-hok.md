# Standaard hok: testveld voor het Bittle Platform

Het "standaard hok" is het vaste testveld (kippenren met hok, eieren, deur en oplaadstation) waarop de robot navigeert met ArUco-markers. Dit document beschrijft de kaart, de plaats van de 11 markers en hoe je het veld fysiek bouwt.

- Kaart: `platform-data/maps/standaard-hok.json` (open in de Bittle Platform kaarteditor).
- Generator en dekkingscontrole: `dev-tools/marker_coverage.py`.
- Printbare markers: `platform-data/markers/standaard-hok/` (`marker-00.png` t/m `marker-10.png` en `markers-a4.pdf`).

## Wat is aangenomen en wat is niet getest

- **Schaal (aanname).** De schets is in pixels. De robot in de schets is 81 px lang; we nemen aan dat de Bittle-romp 0,20 m lang is, dus 1 px = 2,47 mm. De echte lengte is `[ONBEKEND]`: meet de Bittle. Alle maten hieronder schalen mee.
- **Alle dekkingscijfers zijn geometrische schattingen** (2D-model, geen lens, geen licht, geen schaduw). Ze zijn **niet getest op de robot**.
- Cameramodel: beeld 240 px breed, horizontaal beeldveld 53 graden, camera 0,10 m hoog op de kop (aanname), markers bruikbaar tot 1,3 m, hoek tussen kijkrichting en markervlak kleiner dan 60 graden, minstens 15 px marker in beeld (detector-minimum is 12 px). Het hok geldt als massieve doos die zicht blokkeert; hekpalen negeren we.
- Markerhoogte 0,10 m (middelpunt) is gelijk aan de camerahoogte (aanname). Hoogte en soort van het dock zijn `[ONBEKEND]`; daarom hangt marker 0 op het hek achter het dock en niet op het dock zelf.
- Minimale afstand tussen twee markers 0,20 m (aanname: daaronder raken de witte randen en is de basislijn voor de richting te klein).

## Maten

Alle maten in cm vanaf de zuidwest-binnenhoek van het hek: **x** langs het zuidhek (naar rechts/oost), **y** langs het westhek (naar boven/noord). Dit is ook de oorsprong (0,0) van de kaart, in meter.

| Onderdeel | Maat | Plaats (cm) |
|---|---|---|
| Veld (binnen het hek) | 278 x 153 | x 0 tot 278, y 0 tot 153 |
| Kippenhok (doos) | 99 x 64 | x 73 tot 172, y 53 tot 117 |
| Eierzone (in het hok) | 18 x 41 | x 150 tot 168, y 64 tot 105 |
| Deur (zuidmuur van het hok) | 26 breed | x 83 tot 109, op y 53 |
| Dock (gele doos, tegen het oosthek) | ca. 29 x 27 | x 249 tot 278, y 11 tot 38 |
| Robot gedockt (middelpunt) | | x 239, y 24, kijkt naar het oosten (0 graden) |
| Aanloop (35 cm voor de dockpositie) | | x 204, y 24, kijkt naar het oosten |
| Robot start (middelpunt) | 20 lang, 13 breed | x 96, y 34, kijkt naar het noorden (90 graden), recht voor de deur |

Conventie dock: `x, y` van het dock-onderdeel is waar het **middelpunt van de robot** staat als hij gedockt is, met de neus tegen de gele doos. `heading` 0 = oost: de robot loopt het dock **in**, kijkend naar het oosten. De aanloop staat in de kaart als tekstlabel "Aanloop" en in de notities (de kaart kent geen extra velden bij het dock).

## Bovenaanzicht

```
|---------------------------------------------------------|
|                            5                            |
|                                                         |
|               ####################                    10|
|               ###############eeeee                      |
|              4###############eeeee                    9 |
| 2             ###############eeeee                      |
|              3###############eeeee                      |
| 1             ###############eeeee                      |
|               ##______############                    8 |
|                   ^                                     |
|                   R                              DDDDDDD|
|                                         +        DDDDDDD|
|                            6   7                 DDDDDDD|
|---------------------------------------------------------|
```

`#` hok, `e` eieren, `_` deur, `R` robot start (pijl = kijkrichting), `D` dock, `+` aanloop, cijfers = markers (positie bij benadering, 1 teken = 5 cm breed, 10 cm hoog). Marker 0 hangt op het oosthek achter het dock (y 24). De pijlen en exacte plaatsen staan in de tabel hieronder.

## Markers (DICT_4X4_50, 10 cm)

Kijkrichting = waar het bedrukte vlak naartoe kijkt (0 = oost, 90 = noord, 180 = west, -90 = zuid). Alle markers: zwart vierkant 10 cm, middelpunt op 10 cm hoogte, met wit randje eromheen.

| Id | Label (in de kaart) | x (cm) | y (cm) | Op welk vlak | Kijkt naar |
|---|---|---|---|---|---|
| 0 | Hek oost, achter dock | 278 | 24 | binnenkant oosthek | west (180) |
| 1 | Hek west, zuidelijk | 0 | 60 | binnenkant westhek | oost (0) |
| 2 | Hek west, noordelijk | 0 | 80 | binnenkant westhek | oost (0) |
| 3 | Hok west, zuidelijk | 73 | 73 | buitenkant westwand hok | west (180) |
| 4 | Hok west, noordelijk | 73 | 93 | buitenkant westwand hok | west (180) |
| 5 | Hek noord, midden | 140 | 153 | binnenkant noordhek | zuid (-90) |
| 6 | Hek zuid, links | 140 | 0 | binnenkant zuidhek | noord (90) |
| 7 | Hek zuid, rechts | 160 | 0 | binnenkant zuidhek | noord (90) |
| 8 | Hek oost, boven dock | 278 | 50 | binnenkant oosthek | west (180) |
| 9 | Hek oost, midden | 278 | 90 | binnenkant oosthek | west (180) |
| 10 | Hek oost, noordelijk | 278 | 110 | binnenkant oosthek | west (180) |

Marker 0 is de dockmarker. Bij een gedockte robot (neus tegen het dock) staat de camera ca. 0,38 m van marker 0 af; marker 0 is dan 10 cm. Een 15 cm marker voor de dock is niet nodig volgens het model (zie onder); blijkt het in de praktijk te klein, print dan alleen marker 0 opnieuw met `--size-cm 15` en pas `size_m` in de kaart aan.

## Dekking (geschat, niet getest)

Gemeten met `python dev-tools/marker_coverage.py --coverage`: 836 vrije posities op een raster van 5 cm (minstens 12 cm van hek, hok en dock), elke positie 360 graden rond gedraaid in stappen van 15 graden.

| Doel | Resultaat |
|---|---|
| Minstens 1 marker zichtbaar door te draaien, overal | 100 % |
| Minstens 2 markers zichtbaar door te draaien | 90,2 % van de vrije ruimte |
| Route start naar aanloop: minstens 2 markers door te draaien | 100 % |
| Route zonder te draaien, kijkend naar het oosten | 52 % van de punten ziet minstens 1 en 2 markers: onderweg moet de robot dus af en toe stoppen en rond kijken |
| Aanloop, kijkend naar het dock | ziet marker 0 en marker 8 |
| Slechtste plekken (maar 1 marker) | hoeken en randen: zuidwesthoek, de zuidrand links van marker 6, en de randen langs het noord- en oosthek |

Zwakke plek: de zuidwesthoek, een stuk zuidrand en de noordoosthoek zien maar 1 marker. Oorzaak: het beeldveld is smal (53 graden) en markers tellen alleen binnen 1,3 m, dus twee markers tegelijk in beeld vraagt veel markers.

**Zoektocht naar het minimum.** Met dock-marker 0 vast en de eis (1 marker overal, 2 markers op minstens 90 % en op de hele route) bleek de kleinste gevonden set 11 markers: 10 extra naast marker 0. Met 9 extra markers (10 in totaal) haalt de beste set die we vonden 81,7 % (2 markers) en niet het doel. De zoekmethode (willekeurige start plus wisselen) bewijst geen absoluut minimum.

**Een marker minder (11 naar 10, telkens een andere weggelaten):**

| Weggelaten | 1 marker overal | 2 markers (doel 90 %) | Route 2 markers |
|---|---|---|---|
| 0 (dock) | 100 % | 87,9 % | 100 %; aanloop ziet geen dockmarker meer |
| 1 | 99,8 % | 73,9 % | 91 % |
| 2 | 99,2 % | 73,9 % | 91 % |
| 3 | 99,4 % | 81,0 % | 100 % |
| 4 | 100 % | 81,0 % | 100 % |
| 5 | 98,1 % | 90,2 % | 100 % |
| 6 | 99,4 % | 87,2 % | 78 % |
| 7 | 100 % | 87,2 % | 78 % |
| 8 | 99,6 % | 85,3 % | 96 % |
| 9 | 99,9 % | 77,8 % | 100 % |
| 10 | 99,0 % | 80,7 % | 100 % |

Elke weggelaten marker laat minstens een doel zakken. Marker 5 (noordhek) is het enige geval waar 2 markers op 90,2 % blijft, maar dan ziet 1,9 % van de ruimte geen enkele marker.

## Bouwtips

- Print op **100 %** (geen "passend maken op pagina"). Het PDF-bestand `markers-a4.pdf` is met 300 dpi gemaakt.
- Meet het zwarte vierkant na met een liniaal: het moet **10,0 cm** zijn. Is het anders, vul die waarde in bij `size_m` in de kaart.
- Houd het witte randje rond de zwarte rand vrij (ca. 0,8 cm) en knip niet in het zwart.
- Plak de marker **vlak** op stevig materiaal (karton, plaat), zonder bobbels of rimpels, en niet over een hoek of een scharnier heen.
- Gebruik mat papier. Geen glanzende of reflecterende laag, geen folie met glans, geen sterke lamp die er recht op schijnt.
- Plaats het midden van het zwarte vierkant precies op de tabelpositie, op 10 cm hoogte en loodrecht op de ondergrond (dus niet gekanteld).
- Het hok en het hek moeten hoog genoeg zijn voor de markers (minstens 15 cm); de hoogte van het hok is `[ONBEKEND]` en moet je kiezen.
- Maak de deur 26 cm breed en zet ze midden voor de startpositie van de robot (x 96).
- Markeer de vloer met tape: de startpositie (x 96, y 34, richting noord), de dockpositie en de aanloop (x 204, y 24).
- Meet na het bouwen de echte afstanden na en noteer afwijkingen (meer dan 2 cm) in de kaart.

## Opnieuw genereren

Is de echte robot niet 20 cm lang of wijkt het veld af?

1. Open `dev-tools/marker_coverage.py` en pas `ROBOT_LENGTH_M` aan (en eventueel de schetscoordinaten, camera-aannames of `MARKER_SIZE_M`).
2. Genereer de kaart opnieuw: `.venv\Scripts\python.exe dev-tools\marker_coverage.py --build-map`.
3. Controleer de dekking: `... marker_coverage.py --coverage` (optie `--drop <id>` laat een marker weg).
4. Zoek een nieuwe set markers: `... marker_coverage.py --choose --min-k 8 --max-k 13 --restarts 25` (duurt enkele minuten) en zet het resultaat in `CHOSEN` bovenin het script.
5. Maak de markers opnieuw: `... dev-tools\make_markers.py --ids 0 1 2 3 4 5 6 7 8 9 10 --size-cm 10 --out platform-data\markers\standaard-hok`.

## Nog niet geverifieerd

- De echte lengte van de Bittle en de camerahoogte, het beeldveld en de beeldgrootte op de robot.
- Of marker 0 op het hek achter het dock goed genoeg te zien is vanuit de aanloop (model: ja, 10 cm bij 0,8 m is ca. 30 px).
- Of de detector bij 1,3 m en 60 graden kijkhoek echt stabiel meet; de dekking daalt snel als het in de praktijk 1,0 m en 45 graden is.
- Hoogte en vorm van het dock en van het hok; het model behandelt het hok als massieve doos.
- Alle dekkingscijfers: alleen berekend, nog niet gemeten op de robot.

