# Standaard hok: testveld voor het Bittle Platform

Het "standaard hok" is het vaste testveld (kippenren met hok, eieren, deur en oplaadstation) waarop de robot navigeert met ArUco-markers. Dit document beschrijft de kaart, de plaats van de 16 markers (codes A t/m P) en hoe je het veld fysiek bouwt.

- Kaart: `platform-data/maps/standaard-hok.json` (open in de Bittle Platform kaarteditor).
- Generator en dekkingscontrole: `dev-tools/marker_coverage.py`.
- Printbare markers: `platform-data/markers/standaard-hok/` (`marker-00.png` t/m `marker-15.png` en `markers-a4.pdf`). Onder elke marker staat de code, de naam, het id, de plaats en de kijkrichting.

## Wat is aangenomen en wat is niet getest

- **Schaal (aanname).** De schets is in pixels. De robot in de schets is 81 px lang; we nemen aan dat de Bittle-romp 0,20 m lang is, dus 1 px = 2,47 mm. De echte lengte is `[ONBEKEND]`: meet de Bittle. Alle maten hieronder schalen mee.
- **Alle dekkingscijfers zijn geometrische schattingen** (2D-model, geen lens, geen licht, geen schaduw). Ze zijn **niet getest op de robot**.
- Cameramodel: beeld 240 px breed, horizontaal beeldveld 53 graden, camera 0,10 m hoog op de kop (aanname), markers bruikbaar tot 1,3 m, hoek tussen kijkrichting en markervlak kleiner dan 60 graden, minstens 15 px marker in beeld (detector-minimum is 12 px). Het hok geldt als massieve doos die zicht blokkeert; hekpalen negeren we.
- "2 markers zichtbaar" betekent: twee markers **tegelijk** in hetzelfde beeld (53 graden), na op de plaats te draaien (stappen van 15 graden).
- Markerhoogte 0,10 m (middelpunt) is gelijk aan de camerahoogte (aanname). Hoogte en soort van het dock zijn `[ONBEKEND]`; daarom hangt marker A op het hek achter het dock en niet op het dock zelf.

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

Conventie dock: `x, y` van het dock-onderdeel is waar het **middelpunt van de robot** staat als hij gedockt is, met de neus tegen de gele doos. `heading` 0 = oost: de robot loopt het dock **in**, kijkend naar het oosten. De aanloop staat in de kaart als tekstlabel "Aanloop" en in de notities.

## Bovenaanzicht

```
|--------------------------------------------------------|
|                           P                            |
|                                                       O|
|                                                        |
|K             ####################                      |
|             F#################### H                   N|
|              ################eeee                      |
|J             ################eeee                      |
|              ################eeee                      |
|             E################eeee G                    |
|              ##_____#############                     B|
|I              C       D                                |
|                   R                             DDDDDDD|
|                                        +        DDDDDDA|
|                                                 DDDDDDD|
|                    L     M                             |
|--------------------------------------------------------|
```

`#` hok, `e` eieren, `_` deur, `R` robot start (kijkt naar het noorden), `D` dock, `+` aanloop, letters = markers (1 teken = 5 cm breed, 10 cm hoog; de letter staat naast de muur waarop de marker hangt). Exacte plaatsen: zie de tabel.

## Markers (DICT_4X4_50)

Elke marker heeft een code (A t/m P) en een doel. De code staat in de kaart vooraan het label ("A · Dock"), onder de printbare marker en in dit document. Kijkrichting = waar het bedrukte vlak naartoe kijkt. Alle middelpunten op 10 cm hoogte. Alle markers zijn 10 cm, behalve C (8 cm: tussen de hoek en de deur is maar 10 cm muur).

| Code | Id | Doel | x (cm) | y (cm) | Op welk vlak | Kijkt naar | Formaat |
|---|---|---|---|---|---|---|---|
| A | 0 | **Dock**: zegt "ik sta voor het dock" en geeft de dockrichting | 278 | 24 | binnenkant oosthek, achter het dock | west | 10 cm |
| B | 1 | **Dock-hulp**: tweede marker naast A, zodat de aanloop er twee ziet (afstand en hoek) | 278 | 52 | binnenkant oosthek | west | 10 cm |
| C | 2 | **Hok hoek ZW** (kant zuidmuur), tegelijk **deur, westkant** | 78 | 53 | buitenkant zuidmuur hok, 5 cm van de hoek | zuid | 8 cm |
| D | 3 | **Deur, oostkant**: tegenhanger van C, 11 cm naast de deuropening | 120 | 53 | buitenkant zuidmuur hok | zuid | 10 cm |
| E | 4 | **Hok hoek ZW** (kant westmuur) | 73 | 61 | buitenkant westmuur hok, 8 cm van de hoek | west | 10 cm |
| F | 5 | **Hok hoek NW** | 73 | 109 | buitenkant westmuur hok, 8 cm van de hoek | west | 10 cm |
| G | 6 | **Hok hoek ZO** | 172 | 61 | buitenkant oostmuur hok, 8 cm van de hoek | oost | 10 cm |
| H | 7 | **Hok hoek NO** | 172 | 109 | buitenkant oostmuur hok, 8 cm van de hoek | oost | 10 cm |
| I | 8 | **Westhek, zuid**: oriëntatie in de westgang en blik langs de westzijde | 0 | 40 | binnenkant westhek | oost | 10 cm |
| J | 9 | **Westhek, midden** | 0 | 80 | binnenkant westhek | oost | 10 cm |
| K | 10 | **Westhek, noord** | 0 | 115 | binnenkant westhek | oost | 10 cm |
| L | 11 | **Zuidhek, west**: de zuidgang (route start naar aanloop) | 100 | 0 | binnenkant zuidhek | noord | 10 cm |
| M | 12 | **Zuidhek, oost**: idem | 130 | 0 | binnenkant zuidhek | noord | 10 cm |
| N | 13 | **Oosthek, zuid**: de oostgang tussen hok en dock | 278 | 100 | binnenkant oosthek | west | 10 cm |
| O | 14 | **Oosthek, noord** | 278 | 130 | binnenkant oosthek | west | 10 cm |
| P | 15 | **Noordhek, midden**: de smalle noordgang, hoek NO/NW | 140 | 153 | binnenkant noordhek | zuid | 10 cm |

Ontwerpregels:

- **Hoekmarkers** (C, E, F, G, H): elke hoek van het hok heeft een eigen marker op de muur die je ziet vanuit de gang waar de robot loopt. De ZW-hoek heeft er twee (C aan de zuidkant, E aan de westkant) omdat de robot die hoek vanuit de zuidgang (start, route) en vanuit de westgang ziet. De markers zitten 5 tot 8 cm van de hoek op één vlak (nooit om de hoek heen gevouwen). De hoeken NW, ZO en NO hebben één marker, op de oost- en westmuur: daar is de dekking het grootst; een tweede marker op de noord- of zuidmuur voegde bij de test niets toe wat de hekmarkers niet al doen. Wil je er toch een: zet hem 8 cm van de hoek op de muur.
- **Geen paren**: tussen twee markers op het hek of het hok zit minstens 30 cm; alleen A en B (dock) staan 28 cm uit elkaar, en C/E zitten op twee verschillende muren van dezelfde hoek.
- **Gelijkmatig verdeeld**: west 40 / 80 / 115, zuid 100 / 130, oost 24 (A) / 52 (B) / 100 / 130, noord 140. Zo ziet elk deel van het veld een andere combinatie markers.
- Marker A (id 0) blijft de dockmarker. Bij een gedockte robot (neus tegen het dock) staat de camera ca. 0,38 m van A af. Blijkt 10 cm te klein, print dan alleen A opnieuw met 15 cm en pas `size_m` aan.

## De deur: één marker per kant, op de muur

De wens: bij de deur een marker die naar het westen kijkt en een die naar het oosten kijkt, rug aan rug op een paaltje voor de deur, zodat de robot weet aan welke kant hij staat. We hebben dat doorgerekend (afmetingen hierboven; de planner in `nav.js` houdt 13 cm afstand tot hindernissen en 15 cm tot het hek).

**Optie A: paaltje voor de deur.** De zuidgang is 53 cm breed (y 0 tot 53). De deur is 26 cm breed (x 83 tot 109) en de robot is met marge 26 cm breed: er past dus precies één lijn door de deur, x = 96. Een paaltje op x = 96 tegen de muur (10 cm de gang in) staat precies in die lijn: de ingang is dicht, en de startpositie (x 96, y 34) komt 9 cm van het paaltje te liggen, dus binnen de 13 cm afstand. Langs het paaltje zou de robot nog door de zuidgang kunnen (vrije strook voor het robotmidden: y 15 tot 30, 15 cm), maar niet naar binnen. Dit werkt dus niet.

**Variant A2: smal paaltje (een "vin") naast de deur**, haaks op de zuidmuur op x = 80, 10 cm de gang in, markers op de westkant en de oostkant. De ingang blijft vrij (robotlijn x 96 ligt 15,5 cm van de vin) en de zuidgang blijft begaanbaar. Maar: (1) de vin staat vlak bij de hoek en dubbelt met de hoekmarker E; (2) de dekking daalt van 92,9 % naar 85,8 % (twee markers op het veld) omdat C, D en E vervallen; (3) het is een los onderdeel dat de robot kan omstoten en dat in de kaart als obstakel moet staan.

**Optie B (gekozen): twee markers op de zuidmuur, links en rechts van de deur, naar het zuiden gericht.** C staat links (x 78, op 5 cm van de hoek, 8 cm groot), D rechts (x 120, 11 cm van de deuropening). Waarom beter:

- De robot weet aan welke kant hij staat: staat hij links van de deur, dan is C dichtbij en groot in beeld en D schuin en klein; rechts is het omgekeerd. Bovendien geeft elke marker met zijn pose een positie, ook zonder dat je de andere ziet.
- Geen losse onderdelen, de gang en de ingang blijven vrij, geen obstakel in de kaart nodig.
- C is tegelijk de hoekmarker ZW (zuidkant); we sparen er dus een marker mee.
- Beperking: aan de westkant is maar 10 cm muur tussen hoek en deur; daarom is C 8 cm groot (witte rand tot 1 cm van de deurstijl). Zet C op +/- 1 cm nauwkeurig.
- Kijkend naar de deur zie je beide markers niet tegelijk (hoek ca. 90 graden uit elkaar); de robot moet dus 35 tot 45 graden draaien. Staat hij op x 96 vlak voor de deur, dan zijn C en D op 0,26 m (ca. 50 px). Dit is zo gemeten in het model, niet op de robot.

## Dekking (geschat, niet getest)

Gemeten met `python dev-tools/marker_coverage.py --coverage`: 836 vrije posities op een raster van 5 cm (minstens 12 cm van hek, hok en dock), elke positie 360 graden rond gedraaid in stappen van 15 graden. De patrouillelus loopt 30 cm om het hok (waar de noordgang te smal is, 13 cm van het hek: y = 140), 110 punten, tegen de klok in (oost langs de zuidkant). "Vooruit kijkend" = de robot kijkt in de looprichting en draait niet.

| Doel | Oud (11 markers) | Nieuw (16 markers) |
|---|---|---|
| Minstens 1 marker door te draaien, overal | 100 % | 100 % |
| Minstens 2 markers door te draaien, veld | 90,2 % | 92,9 % |
| Route start naar aanloop, minstens 2 door te draaien | 100 % | 96 % (1 punt van 23, x 130) |
| Route kijkend naar het oosten (niet draaien), minstens 1 / 2 | 52 % / 52 % | 52 % / 48 % |
| Patrouillelus, minstens 1 door te draaien | 100 % | 100 % |
| Patrouillelus, minstens 2 door te draaien | 77 % | 89 % |
| Patrouillelus vooruit kijkend, minstens 1 / 2 (tegen de klok) | 9 % / 9 % | 24 % / 9 % |
| Patrouillelus vooruit kijkend, minstens 1 / 2 (met de klok) | 25 % / 4 % | 26 % / 8 % |
| Aanloop, kijkend naar het dock | ziet 0 en 8 | ziet A en B |

Wat dit zegt:

- De doelen "2 markers op 90 % van het veld en op de hele route en lus" worden **niet helemaal gehaald**: de route zit op 96 % en de lus op 89 %. De gaten liggen op twee plekken: het midden van de zuidgang (x 137 tot 147, 23 cm uit de hokmuur) en het midden van de noordgang (x 118 tot 152), plus een punt in de westgang (x 43, y 38). Daar zie je door de smalle gang en het smalle beeldveld maar 1 marker tegelijk. Oplossen kan met L op x 110 in plaats van 100 (dan staan L en M maar 20 cm uit elkaar: route 100 %, lus 92 %); dat is bewust niet gedaan, omdat dat weer een paar is.
- **Vooruit kijkend** (zonder draaien) is voor alle sets slecht: de gangen zijn smal, de muren staan evenwijdig aan de looprichting en markers op de muren komen alleen schuin in beeld. De robot moet dus onderweg af en toe stoppen en rond kijken.
- Slechtste plekken (maar 1 marker): de uiterste hoeken van het veld (zuidwest, noordwest, noordoost) en delen van de noordgang.

**Hoe de set is gevonden.** Vast: dockmarkers A en B, de deurmarkers C en D en de hoekmarkers C, E, F, G, H. Daarna zochten we (random start plus wisselen, minstens 30 cm uit elkaar) de hekmarkers die de dekking het best maken (I tot P). Een marker meer of minder:

- Zonder E zakt de dekking (2 markers, veld) van 92,9 % naar 81,8 %: E (ZW westmuur) is dus nodig.
- Zonder een van de westhekmarkers I, J of K zakt de lus (2 markers) van 89 % naar 79, 58 en 70 %.
- Zonder B ziet de aanloop maar marker A: veld 83,0 %, route 65 % (alleen B maakt de route naar het dock tweevoudig).

De zoekmethode bewijst geen absoluut minimum.

## Bouwtips

- Print op **100 %** (geen "passend maken op pagina"). Het PDF-bestand `markers-a4.pdf` is met 300 dpi gemaakt, 2 markers per pagina; de tekst eronder hoort bij het uitknippen, niet bij de marker.
- Meet het zwarte vierkant na met een liniaal: het moet **10,0 cm** zijn (C: **8,0 cm**). Is het anders, vul die waarde in bij `size_m` in de kaart.
- Houd het witte randje rond de zwarte rand vrij (ca. 0,8 cm) en knip niet in het zwart.
- Plak de marker **vlak** op stevig materiaal (karton, plaat), zonder bobbels of rimpels, en niet over een hoek of een scharnier heen. De hoekmarkers (C, E, F, G, H) horen op één muur, niet om de hoek.
- Gebruik mat papier. Geen glanzende of reflecterende laag, geen folie met glans, geen sterke lamp die er recht op schijnt.
- Plaats het midden van het zwarte vierkant precies op de tabelpositie, op 10 cm hoogte en loodrecht op de ondergrond (dus niet gekanteld).
- Het hok en het hek moeten hoog genoeg zijn voor de markers (minstens 15 cm); de hoogte van het hok is `[ONBEKEND]` en moet je kiezen.
- Maak de deur 26 cm breed en zet ze midden voor de startpositie van de robot (x 96).
- Markeer de vloer met tape: de startpositie (x 96, y 34, richting noord), de dockpositie en de aanloop (x 204, y 24).
- Meet na het bouwen de echte afstanden na en noteer afwijkingen (meer dan 2 cm) in de kaart.

## Opnieuw genereren

Is de echte robot niet 20 cm lang of wijkt het veld af?

1. Open `dev-tools/marker_coverage.py` en pas `ROBOT_LENGTH_M` aan (en eventueel de schetscoordinaten, camera-aannames, `PATROL_M` of de lijst `MARKERS`).
2. Genereer de kaart opnieuw: `.venv\Scripts\python.exe dev-tools\marker_coverage.py --build-map`.
3. Controleer de dekking: `... marker_coverage.py --coverage` (optie `--drop <id>` laat een marker weg).
4. Maak de printbare markers met code en plaats: `... marker_coverage.py --print-markers` (naar `platform-data\markers\standaard-hok`).
5. Zoeken naar andere markers kan met `... marker_coverage.py --choose --min-k 8 --max-k 13 --restarts 25` (oude methode, zonder de hoek- en deurregels; duurt enkele minuten).

## Nog niet geverifieerd

- De echte lengte van de Bittle en de camerahoogte, het beeldveld en de beeldgrootte op de robot.
- Of marker A op het hek achter het dock goed genoeg te zien is vanuit de aanloop (model: ja, 10 cm bij 0,8 m is ca. 30 px).
- Of de detector bij 1,3 m en 60 graden kijkhoek echt stabiel meet; de dekking daalt snel als het in de praktijk 1,0 m en 45 graden is.
- Of C (8 cm, op 5 cm van de hoek en 1 cm van de deurstijl) in de praktijk te klein of te krap gemonteerd is.
- Hoogte en vorm van het dock en van het hok; het model behandelt het hok als massieve doos.
- Alle dekkingscijfers: alleen berekend, nog niet gemeten op de robot.
