# Lopen trainen in simulatie (Try 2-poten, team-nul)

Script: `dev-tools/gait_lab.py` (PyBullet, venv `.venv`). Vervangt `dev-tools/crab_gaits.py` (verouderd: draaide de voorste onderbenen om en gebruikte de oude coop-tekens).

## 1. Het simulatiemodel (gecorrigeerd)

- Gebouwd uit eenvoudige vormen, rechtstreeks in **robothoeken (team-nul, D009)**: hoek 0 = bovenpoot en onderbeen gestrekt omlaag, schouder + = voet naar achter, knie + = onderbeen naar voor; links en rechts dezelfde hoek. Geen omgedraaide poten, geen vertaling.
- Bovenpoot 95 mm, onderbeen 55 mm (zelfde maten als `gait.js`). Controle: de voetpositie uit PyBullet valt op 0,01 mm samen met `robotToFoot` uit `gait.js` (`gait_lab.py check`).
- Massa's en schouderposities uit `bittle-try2.urdf` (lichaam + batterij + kap + kop ≈ 204 g, poten 4 × 27 g, totaal ≈ 311 g); lichaam = doos 130 × 98 × 28 mm (mesh-grenzen).
- **Schattingen** (geen bron): zijdelingse afstand bovenpoot/onderbeen (8 / 21 mm buiten het schoudergewricht), voetbol 5 mm, de wrijvingswaarden.
- Servo: 0,29 Nm en 350 °/s uit `app/coop/config.py`. Dat is een **onbevestigd** winkelcijfer. De P2S-specs zijn [ONBEKEND].
- Afspelen zoals een skill: elk frame is een servodoel dat vastgehouden wordt tot het volgende frame (geen interpolatie), met een instelbare vertraging.

## 2. Trainingsaanpak

**Eerst parameteroptimalisatie, RL later.** Een gang is hier een handvol getallen (lichaamshoogte H, voetbaan xcF/xcR, pas, zwaaihoogte, steunfractie, cyclustijd, faseverschuiving voor/achter). Een zoekmethode als CMA-ES of random search vindt goede waarden in minuten. Het resultaat blijft een gewone tabel met 16 frames, die je kunt nakijken en die via K/T op de robot speelt. RL (bv. PPO) heeft een terugkoppeling nodig die de robot niet snel genoeg levert (zie sensoren) en levert een netwerk dat je niet als skill kunt uploaden.

**Beloning per episode** (6 s lopen na 1 s stilstaan):

| Term | Wat | Waarom |
|---|---|---|
| + vooruitgang | snelheid in cm/s langs x | het doel |
| − rechtdoor | zijdelingse drift, gierhoek | rechtdoor lopen |
| − kanteling | rms van rol en stampen (wat een IMU meet) | waggelen = bijna vallen |
| − voetslip | snelheid van een voet die de grond raakt | slip = verloren pas, slecht bij lage grip |
| − energie | Σ\|koppel × hoeksnelheid\| | sparen van servo's en batterij |
| − lichaamscontact | buik op de grond | |
| − vallen | grote straf, episode stopt (> 50° kanteling) | |
| gewrichtsgrenzen | **harde eis**: een gang buiten de grenzen of met een klem wordt niet eens gesimuleerd | firmware klemt stil |

De score van een gang = gemiddelde − ½ × spreiding over de gerandomiseerde werelden (voorzichtig: liever een gang die overal redelijk loopt dan een die soms schittert).

**Domain randomization** (elke generatie nieuwe werelden, voor alle kandidaten dezelfde):
- wrijving voet-grond μ 0,25-0,6 (**laag**: in het echt veel minder grip dan de oude sim met 0,8);
- servokoppel ×0,7-1,1, servosnelheid 250-400 °/s, servovertraging 0-60 ms;
- massa ×0,9-1,2, zwaartepunt ±8 mm voor/achter en ±4 mm opzij;
- kalibratiefout ±3° per gewricht, vloer ±1,5° scheef.

**Testset** (vast, los van de training): μ = 0,30, 0,45 en 0,80, en een ruwe vloer (12 steentjes van 4-10 mm), telkens 10 gerandomiseerde werelden.

**Nieuw (na Gang 7, nog niet mee getraind): voeten hoog optillen en over een drempel stappen.**
- + voethoogte: per voet het 90e percentiel van de hoogte van de zwaaivoet. Wat boven 8 mm ligt, telt mee tot 30 mm (gewicht 0,15 per mm). Wie hoog stapt, komt over meer obstakels, maar kantelt makkelijker; de kantelstraf houdt dat in evenwicht.
- + drempel: in 2 van de 6 trainingswerelden ligt een balk van 8-25 mm hoog dwars over de baan, 12 cm voor de robot. Een bonus (+8) als het hele lichaam erover is zonder te vallen.
- Testset uitgebreid met "drempel 10 mm" en "drempel 20 mm". Eerste meting (4 werelden, 6 s): Gang 7b komt 4 van 4 keer over 10 mm, Gang 7 1 van 4 keer, Gang 3 komt in 6 s niet tot aan de balk. Geen enkele gang komt over 20 mm. Voethoogte: Gang 3 ~17 mm, Gang 7 ~12 mm, Gang 7b ~17 mm.
- Volgende stap: opnieuw `optimise` draaien met deze beloning (de zoekruimte laat een zwaaihoogte tot 30 mm toe).

## 3. Resultaat: Gang 7 en 7b (simulatie, 2026-11-30)

Zoekmethode: een eenvoudige separabele CMA-ES (12 kandidaten × 6 gerandomiseerde werelden per generatie, 28 generaties, ca. 15 min), vertrekkend van Gang 3. Daarna een herrangschikking op 16 nieuwe werelden en de vaste testset. De voet mocht nu tot 30 mm voorbij de eigen schouder (vroeger −10 mm). Gang 7 gebruikt dat niet, Gang 7b wel (26 mm).

| | Gang 3 | **Gang 7** | Gang 7b |
|---|---|---|---|
| H / pas / zwaai | 140 / 58 / 17 mm | 132 / 30 / 12 mm | 122 / 40 / 22 mm |
| voetbaan voor / achter | +20 / −20 mm | +24 / −45 mm | −6 / −31 mm |
| steun, cyclus, fps | 55 %, 1 s, 16 | 70 %, 0,615 s, 26 | 75 %, 0,615 s, 26 |
| fase | diagonaal | achterpoot 6 % na de diagonale voorpoot | idem |
| voorknie | naar binnen (−) | naar binnen (−), min −73,9° | naar voor (+), max 101° |
| **snelheid μ 0,30** (gem. / slechtste) | 2,0 / 0,7 cm/s | **4,4 / 3,0** | 6,7 / 5,0 |
| snelheid μ 0,45 | 2,4 / 1,3 | 4,8 / 3,5 | 6,6 / 5,4 |
| snelheid μ 0,80 (oude sim) | 3,7 / 2,1 | 4,0 / 2,5 | 7,6 / 6,9 |
| ruwe vloer μ 0,45 | 2,6 / 1,0 | 4,1 / 1,8 | 6,5 / 5,5 |
| rms-kanteling μ 0,30 | 5,6° | 2,3° | 2,5° |
| voetslip (m per 6 s, 4 voeten) | 1,3 | 0,8 | 1,0 |
| gevallen (van 40) | 0 | 0 | 0 |

Elke frame numeriek gecontroleerd (`frame_checks`): binnen `GANG_BOUNDS` en ±125, geen klem, steunvoeten op 0,04 mm op de grondlijn, geen zwaaivoet onder de grond, voor- en achtervoet (en knieën) aan dezelfde kant ≥ 97 mm uit elkaar. De frames in de browser (`builtinGaitVariant`) zijn gelijk aan die van Python.

Gevoeligheid voor fps (Gang 7, μ 0,30): 16 fps → 2,2 cm/s, 20 → 3,0, 24 → 3,8, 26 → 4,4. Hoe snel de firmware de K-skill werkelijk afspeelt is [ONBEKEND]. Speel daarom op de echte robot op dezelfde manier af als Gang 3 en vergelijk de twee.

**Eerlijk:** in de sim valt ook Gang 3 nooit, terwijl de echte robot waggelt en valt. De sim is dus nog te stabiel: vermoedelijk is de echte servo trager of zwakker, zit het zwaartepunt anders of is de voet ronder/gladder. De cijfers vergelijken de gangen **onderling**, het zijn geen voorspellingen van cm/s op de echte robot. Ijken: meet op de robot snelheid en drift van Gang 3 en 7 (meetlat + video) en stel de sim bij (wrijving, servokoppel) tot Gang 3 in de sim ook waggelt.

### Testen op de robot (door een mens, volgens `_config/veiligheid-robot.md`)
1. Gang-maker → knop **Gang 7 (sim-geoptimaliseerd)** → eerst op de 3D-robot bekijken.
2. Robot op een standaard: Upload als skill (K) → Speel af (T). Kijk of geen poot tegen een grens stoot (voorknie gaat tot −73,9°).
3. Op de vloer (met de rubber voetjes), 3 × 1 m: tijd, zijdelingse afwijking en vallen noteren. Hetzelfde met Gang 3 als referentie. Daarna Gang 7b (andere houding: voor-onderbenen naar voor).
4. Resultaat in `LOGBOEK.md`. Wint 7 of 7b, dan is de volgende stap draaien (pas links ≠ rechts).

## 4. Sensoren in het echt

| Sensor | Bruikbaar? |
|---|---|
| IMU (`gp`) | ~5 Hz (printinterval firmware): te traag voor snelle feedback in een pas. Wel om te **meten**: kanteling loggen per proef, vallen detecteren, vergelijken met de sim. |
| Gyro-balans firmware | staat uit (`gb`) bij verbinden. Kan later aan als eenvoudige reflex, maar die telt op bij de I-streaming. |
| Servo-posities lezen | via "Lees echte poten", traag; voor kalibratie, niet voor sturing. |
| Afstand/camera | voor navigatie (draaien naar een doel), niet voor evenwicht. |
| Meetlat + video | de echte meting van snelheid en drift: dit vergelijk je met de sim-cijfers. |

Gevolg: de gang moet **open-loop** stabiel zijn. Daarom straft de training kanteling en slip zwaar en randomiseert ze ruim.

## 5. Uitbreidingen (in deze volgorde)

1. **Draaien**: zelfde gang, pas links ≠ rechts (bv. pas × (1 ± d)). Eén extra parameter, beloning = gierhoeksnelheid naar een doel. Twee skills: "links" en "rechts".
2. **Sneller**: optimaliseer opnieuw met een hogere doelsnelheid (beloning boven een drempel), kortere cyclus. Grens: servosnelheid en grip; de sim laat zien waar slip begint.
3. **Ruwe vloer / steentje**: zwaaihoogte omhoog en trainen op de ruwe testwereld (zit al in `gait_lab.py`: `random_dr(..., rough=True)`).
4. **Terug rechtkomen na omvallen**: aparte skill (vaste reeks standen: op de rug → poten zijwaarts → omrollen), te zoeken met dezelfde optimalisatie op "eindigt rechtop". Het omvallen herkennen kan met de IMU (5 Hz is daarvoor genoeg). Pas hiervoor is RL eventueel zinvol, en dan op een netwerk dat op een pc draait en via I-pakketten stuurt.
