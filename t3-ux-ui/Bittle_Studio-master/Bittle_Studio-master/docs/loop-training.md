# Lopen trainen in simulatie (Try 2-poten, team-nul)

Script: `dev-tools/gait_lab.py` (PyBullet, venv `.venv`). Vervangt `dev-tools/crab_gaits.py` (verouderd: draaide de voorste onderbenen om en gebruikte de oude coop-tekens).

## 1. Het simulatiemodel (gecorrigeerd)

- Gebouwd uit eenvoudige vormen, rechtstreeks in **robothoeken (team-nul, D009)**: hoek 0 = bovenpoot en onderbeen gestrekt omlaag, schouder + = voet naar achter, knie + = onderbeen naar voor; links en rechts dezelfde hoek. Geen omgedraaide poten, geen vertaling.
- Bovenpoot 95 mm, onderbeen 55 mm (zelfde maten als `gait.js`). Controle: de voetpositie uit PyBullet valt op 0,01 mm samen met `robotToFoot` uit `gait.js` (`gait_lab.py check`).
- Massa's en schouderposities uit `bittle-try2.urdf` (lichaam + batterij + kap + kop ≈ 204 g, poten 4 × 27 g, totaal ≈ 311 g); lichaam = doos 130 × 98 × 28 mm (mesh-grenzen).
- **Schattingen** (geen bron): zijdelingse afstand bovenpoot/onderbeen (8 / 21 mm buiten het schoudergewricht), voetbol 5 mm, de wrijvingswaarden.
- Servo: 0,29 Nm en 350 °/s uit `app/coop/config.py`. Dat is een **onbevestigd** winkelcijfer. De P2S-specs zijn [ONBEKEND].
- Afspelen zoals een skill: elk frame is een servodoel dat vastgehouden wordt tot het volgende frame (geen interpolatie), met een instelbare vertraging.
- **Realisme-opties (2026-12-02)**, standaard aan in `random_dr` (uit met `--legacy`; dan zijn de oude resultaten van Gang 7/7b exact te herhalen). Elke bereik is een **schatting** ([ONBEKEND] tot `gait_sysid.py` ze aan metingen heeft vastgemaakt):

  | Parameter | Wat | Bereik (schatting) |
  |---|---|---|
  | `deadband_deg` | servo-dode zone: een nieuw doel dichter dan dit bij het vastgehouden doel wordt genegeerd | 0 – 1,0° |
  | `backlash_deg` | speling in de tandwielen (speloperator op het doel) | 0 – 2,5° |
  | `servo_bw_hz` | servo als P-regelaar met beperkte bandbreedte (doel loopt via een eerste-orde-vertraging; 0 = oud, bijna ideaal) | 3 – 10 Hz |
  | `foot_roll`, `foot_spin` | rol- en draaiwrijving van de ronde voet | 0,0002 – 0,003 |
  | `foot_r` | voetstraal | 4 – 8 mm |
  | `vbat` | batterijspanning; koppel en snelheid schalen met `vbat / 7,4` (7,4 V nominaal is zelf een schatting) | 6,4 – 8,2 V |
  | `imu_noise_deg` | ruis van de IMU zoals de reflex die ziet | 0,3 – 1,5° |

  Optioneel (`--reflex`): de gyro-balans van de firmware als eenvoudige reflex: schouders draaien met een versterking × gemeten stamp (alle voeten naar voor bij neus-omlaag) en rol (links +, rechts −), bemonsterd op 50 Hz. Dit is een **aanname**: de echte regelwet en de echte frequentie zijn [ONBEKEND].
- **Eerlijk resultaat van deze eerste versie:** met deze geschatte bereiken valt Gang 3 nog steeds nergens (0 van 10 per testset), en de gangen worden gemiddeld *sneller*, niet trager: de servovertraging maakt de stapsprongen zachter, zodat er minder slip is (Gang 3 bij μ 0,3: 2,0 → 4,2 cm/s; Gang 7: 6,7; Gang 7b: 8,7). Een enkele parameter geeft geen val: alleen een veel te laag koppel (factor 0,1 op 0,29 Nm, ver onder het bereik 0,7–1,1 in `random_dr`) laat de sim omvallen. De sim is dus nog niet "gekalibreerd": de snelheden hierboven zijn **niet** vergelijkbaar met de robot. Zonder metingen is dit het einde van wat de sim zelf kan zeggen; `gait_sysid.py` is de volgende stap.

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

## 6. De sim aan de robot vastmaken (systeemidentificatie)

Doel: de sim-parameters (μ, servokoppel, servosnelheid, vertraging, speling, dode zone, bandbreedte) zo kiezen dat de sim de echte robot nabootst, vooral voor Gang 3 (die in de sim niet valt, op de robot wel). Daarna pas heeft opnieuw optimaliseren zin.

**Meten (door een mens; een AI stuurt nooit zelf naar de robot, `_config/veiligheid-robot.md`):**

1. Kopieer `dev-tools/gait_metingen.example.json` naar bv. `t3-ux-ui/lokaal/metingen-<datum>.json` (niet de voorbeeldkopie zelf invullen). Alle velden staan op `null`.
2. Vlakke, harde vloer; leg een meetlat of een tape-lijn van 1,00 m met een start- en eindstreep. Noteer de vloer. Zet een telefoon voor video op een statief (van boven of van achter, met een klok of beeldteller zichtbaar).
3. Per gang **3 proeven van 1 m**: Gang 3, Gang 7 en Gang 7b. Zelfde batterijniveau (volle batterij), zelfde startstand.
4. Per proef noteren (uit de video): `tijd_s` (eerste voetbeweging → neus over de eindstreep; snelheid = 100 / tijd cm/s), `drift_cm_per_m` (zijwaartse afwijking op de eindstreep, + = links), `viel` (true/false, ook halve valpartijen).
5. Optioneel: laat `gp` meelopen (~5 Hz) en plak de regels als `[t_s, roll_deg, pitch_deg]` in `imu_log`. Het script gebruikt alleen de RMS-kanteling.

**Fitten (pc):**

```
.venv\Scripts\python.exe dev-tools\gait_sysid.py check ..\..\lokaal\metingen-<datum>.json
.venv\Scripts\python.exe dev-tools\gait_sysid.py fit   ..\..\lokaal\metingen-<datum>.json 20 sysid_uit.json
```

`fit` weigert als er niets is ingevuld. De uitkomst (`sysid_uit.json`) bevat de beste parameters, per gang gemeten tegenover sim, en `spread_elite`: een grote spreiding betekent dat die parameter uit deze metingen niet te bepalen is (meet dan meer gangen of een andere vloer). Met `selftest` kan het team de pijplijn proberen op **synthetische** data (uit bekende parameters gemaakt; dat is geen robotdata). Een run kost enkele minuten tot een half uur; 4 werelden per kandidaat.

**Daarna:** zet de gevonden waarden als vaste instellingen in `gait_lab.py`, draai `optimise` met de bestaande beloning (voethoogte en drempel) en voeg het resultaat als Gang 8 toe in `app/web/platform/gait.js` (`GANG_SPECS`, zoals Gang 7). Dat gebeurt pas na echte metingen.

**Zelftest (synthetisch, 5 generaties):** de pijplijn draait en de fit komt dicht bij de (synthetische) snelheden, drift en vallen (verlies 0,10), maar de bekende parameters komen er niet uit terug (bv. μ 0,35 -> 0,46, speling 1,5 -> 2,6°, vertraging 40 -> 8 ms). Snelheid, drift en vallen alleen leggen deze parameters dus niet eenduidig vast: meet daarom ook de IMU-log en meer gangen, en lees spread_elite.

## 7. Krachtschouder-familie: Gang K1 t/m K5 (simulatie, 2026-12-06)

Toegevoegd aan `app/web/platform/gait.js` (`GANG_SPECS`) en `dev-tools/gait_lab.py` (`SPECS`). Alle vijf behouden exact de krabhouding en veilige vrijheidsgraden van Gang 3 (`kFront = -1`, `kRear = +1`, voorknie altijd ≥ −73,1° t.o.v. de −75° grens, geen klemmen), maar met grotere schouderzwaai (25–34°), hogere steunfractie en vlotter tempo. K4 en K5 zijn bovendien getraind op **stroef rubber ($\mu = 1{,}0$)** en **asymmetrische grip** (één poot verliest grip: $\mu = 0{,}10$ vs. $0{,}65$ op de andere drie).

| Gang | Schouderzwaai (V / A) | Pas / steun / fps | Glad ($\mu=0{,}30$) | Rubber ($\mu=1{,}0$) | Asym. grip (yaw) | RMS-kanteling | Drempel 10 mm |
|---|---|---|---|---|---|---|---|
| **Gang 3** *(ref)* | 24,5° / 25,6° | 58 mm / 55% / 16 | 5,0 cm/s | 5,9 cm/s | 32,5° | 5,4° | 1/8 |
| **Gang K5 (golf, 3+ voeten)** | **34,0° / 34,0°** | 84 mm / 75% / 20,5 | 12,2 cm/s | 11,4 cm/s | 9,3° | **1,3°** | 4/8 |
| **Gang K4 (lage-slip / rubber)** | **31,1° / 28,5°** | 78 mm / 70% / 25,0 | 15,3 cm/s | 12,3 cm/s | 7,4° | 2,0° | 5/8 |
| **Gang K3 (terrein)** | 25,7° / 25,1° | 60 mm / 68% / 26,0 | 12,1 cm/s | 10,3 cm/s | **5,9°** | 1,9° | **6/8** |
| **Gang K1 (stabiel, snel)** | 29,5° / 28,0° | 82 mm / 72% / 30,5 | 19,6 cm/s | 15,8 cm/s | 8,9° | 1,6° | 5/8 |
| **Gang K2 (turbo)** | 32,9° / 29,4° | 90 mm / 64% / 33,0 | **25,8 cm/s** | **21,7 cm/s** | 30,2° | 1,7° | 4/8 |

**Aanbevolen testvolgorde op de echte robot (door een mens, volgens `_config/veiligheid-robot.md`):**
1. **`Gang K5`** (rustigste 20,5 fps, altijd 3 voeten op de grond, grote 34° schouderzwaai) → eerst op standaard (`K` → `T`), dan op de vloer.
2. **`Gang K4`** (25 fps, lage slip, ideaal met nieuwe rubber voetjes).
3. **`Gang K3`** (26 fps, hoogste zwaai voor steentjes/drempel).
4. **`Gang K1`** (30,5 fps, snelle stabiele draf).
5. **`Gang K2`** (33 fps, maximale snelheid — stress-test voor echte servo's).

**Controle (Claude, 2026-12-07, zelfde `gait_lab.py`, `USE_REALISM=True`):** de cijfers zijn reproduceerbaar (bv. K1 18,7, K2 23,9, K5 11,9 cm/s bij μ 0,30) en alle frames slagen voor `frame_checks` (max. hoek 73,1°, geen klem). Maar:
- De sim-snelheden liggen **boven de kinematische bovengrens** pas/cyclus (K1 15,6, K2 18,6, K4 12,2, K5 10,8 cm/s; Gang 7 4,9). Sneller lopen dan de voeten kunnen duwen wijst op een sim-artefact (glijden of huppen). De absolute cijfers zijn dus te optimistisch; de volgorde tussen de gangen is wel bruikbaar.
- K1 (30,48 fps) en K2 (32,99 fps) liggen op of boven het maximum van het fps-veld in de Gang-maker (30). Hoe snel de firmware een K-skill afspeelt is [ONBEKEND]: speelt hij trager, dan loopt de gang trager.
- `gyro_reflex.h`: de roll-correctie draait beide schouders aan één kant dezelfde kant op. Met alleen schouders in het voor-achtervlak verandert dat de hoogte van die kant nauwelijks; voor roll zijn wellicht knie + schouder samen nodig. Of de reflex vóór of na de links/rechts-spiegeling van de firmware zit, bepaalt het teken: [ONBEKEND], eerst nagaan in de broncode.

**Gyro-reflex:** test alle vijf eerst met de standaard BiBoard-gyro aan (commando `g` in de Gang-maker) + `K`/`T`. Een kant-en-klaar C++ voorstel voor een eigen PD + adaptieve gyro-reflex om te flashen staat klaar in `t1-elektronica/prototype/gyro-reflex/` (`gyro_reflex.h` + `README.md`). Nog niet getest op de echte robot.

## 8. gang_AT_AT: de AT-AT-stap (simulatie, 2026-12-07)

**Idee.** Een gang naar het voorbeeld van de AT-AT-loper uit Star Wars. Dit is onze eigen lezing van hoe die in de films beweegt, geen technische bron: traag en bewust, één poot tegelijk in de lucht (eerst de achterpoot, dan de voorpoot aan dezelfde kant), het lichaam hoog en vlak, de voeten duidelijk opgetild en weer neergezet. Vertaald naar de gangfamilie:

| AT-AT-kenmerk | In de gang |
|---|---|
| één poot tegelijk | volgorde LA → LV → RA → RV (`GANG_GOLF`), steunfractie ≥ 0,75: altijd ≥ 3 voeten op de grond |
| traag | cyclus 1,1-2,4 s; snelheid boven 8 cm/s levert geen beloning op |
| vlak, rustig lichaam | extra straf op kanteling en op op-en-neer deinen (`bob_mm`, nieuwe meting in `episode`) |
| voeten hoog | zwaaihoogte tot 30 mm, beloning voor voethoogte en voor over een drempel stappen (bestond al) |
| vloeiend | max. 25° per gewricht tussen twee frames (= drempel van de Gang-maker) en voet nooit verder dan 145 mm van de schouder (max. 150) |

**Trainen:** `.venv\Scripts\python.exe dev-tools\gait_lab.py optimise-atat 16 <uit.json> <kFront> 7` (kFront `1` = voorknieën naar voor, `-1` = krabhouding). 16 generaties × 12 kandidaten × 6 werelden, ca. 1 uur. Code: `SPACE_ATAT`, `ATAT_START`, `reward_atat`, `atat_smooth_penalty`, `spec_from_atat` in `gait_lab.py`. Uitvoer van de runs: `t3-ux-ui/lokaal/gang_AT_AT_v2_*.json`.

**Eerste run (zonder vloeiendheidseis) afgekeurd:** de winnaar zette de voorvoet neer op 149,9 van 150 mm bereik (poot bijna gestrekt, singulier punt), waardoor de voorknie 58° in één frame sprong. Daarom de eis op sprong en bereik, en 32 frames per cyclus.

**Resultaat (run 2, testset 10 werelden per rij, `USE_REALISM=True`):**

| | **gang_AT_AT** (voorknieën naar voor) | gang_AT_AT (krab) | Gang K5 (ref., golf) |
|---|---|---|---|
| H / pas / zwaai | 129 / 61 / 30 mm | 138 / 58 / 16 mm | 135 / 84 / 12 mm |
| voetbaan voor / achter | +10 / −30 mm | +3 / −9 mm | +12 / −12 mm |
| steun, cyclus, fps | 82 %, 1,5 s, 21,3 (32 frames) | 82 %, 1,375 s, 23,3 (32 frames) | 75 %, 0,78 s, 20,5 |
| max. sprong per frame | 24,9° | 18,1° | 27,5° |
| snelheid μ 0,30 / 0,45 / 0,80 | 4,5 / 4,6 / 4,4 cm/s | 4,9 / 5,0 / 4,7 | 11,9 / 12,3 / 11,9 |
| rms-kanteling μ 0,30 | 1,9° | 1,6° | 1,5° |
| deinen (`bob_mm`) μ 0,45 | 1,1 mm | 1,1 mm | 2,6 mm |
| voethoogte (90e pct.) | 25 mm | 15 mm | 14 mm |
| over 10 mm drempel | 8/10 | 5/10 | 5/10 |
| over 20 mm drempel | **2/10** (eerste gang die dit haalt) | 0/10 | 0/10 |
| gevallen | 0 van 60 | 0 van 60 | 0 van 60 |

Beide slagen voor `frame_checks` (geen klem, steunvoeten op de grondlijn) en de Gang-maker geeft geen sprongwaarschuwing. De frames in de browser (`builtinGaitVariant`) zijn gelijk aan die van Python (controlesom over alle 32 frames).

**Eerlijk:**
- Kinematische bovengrens pas/cyclus: gang_AT_AT 4,1 cm/s, krab 4,2 cm/s. De sim-snelheden liggen daar iets boven (zelfde sim-artefact als bij de K-gangen, zie § 7): vergelijk de gangen onderling, niet in cm/s met de robot.
- De voorknie van gang_AT_AT gaat tot 102° (grens 120°): een andere houding dan Gang 3 (voorknie naar binnen). Of de voorpoten met de echte bovenpoten en kap zo vrij bewegen: [ONBEKEND], eerst op een standaard bekijken.
- Of de AT-AT-stap op de echte robot even stabiel is, is [ONBEKEND]: de sim is nog niet geijkt (§ 6).

**Testen op de robot (door een mens, volgens `_config/veiligheid-robot.md`):** Gang-maker → knop **gang_AT_AT** → eerst ▶ Op 3D-robot. Daarna robot op een standaard: Upload als skill (K) → Speel skill af (T); kijk of de voorknie nergens tegen stoot. Dan op de vloer, 3 × 1 m met meetlat en video, met **gang_AT_AT (krab)** en Gang 3 als vergelijking. Resultaat in `LOGBOEK.md`.

**Gang-maker-fout hersteld (zelfde dag):** bij een ingebouwde gang met een ander aantal frames dan 16 rekende de sprongwaarschuwing met het oude aantal frames (`addBuiltin` zette `settings.frames` pas na het tekenen). Nu eerst gezet.

## 9. Gang 3e: Gang 1e met hogere achterzwaai (simulatie, 2026-12-10)

**Vraag van het team.** Gang 1e (verlengde nek) loopt op de robot het best tot nu toe, maar de achterpoot maakt bijna permanent contact met de grond. Gevraagd: grotere passen en vooral de poten verticaal hoger optillen.

**In de sim bevestigd.** Nieuwe metingen per poot in `episode` (`contact_share`, `clearance_per_foot_mm`, volgorde LV, RV, RA, LA). Gang 1e (8 werelden, verlengde nek): achtervoeten 64-66 % van de tijd op de grond bij een steunfractie van 51 %, en maar 11-12 mm hoog in de zwaai (voorvoeten 23-28 mm).

**Training:** `.venv\Scripts\python.exe dev-tools\gang1e_train.py 20 <uit.json> --3e --seed=<n>`. Zoals 1e `--strikt` (steun ≥ 0,5, neus niet omhoog) plus:
- eigen zwaaihoogte achter `liftR` (18-40 mm), pas 55-90 mm;
- straf als een achtervoet langer op de grond staat dan steun + 5 % (40 per 100 %) of lager zwaait dan 22 mm (0,5 per mm);
- straf op sprongen boven 30° per gewricht tussen twee frames.

`--3e-voor` legt dezelfde sleepstraf ook vooraan (voorvoet ≥ 15 mm); `--start=<uit.json>` zoekt verder vanaf een vorige run. Uitvoer: `t3-ux-ui/lokaal/gang3e_*.json`.

**Resultaat (vaste testset, verlengde nek, 10 werelden per rij; contact en voethoogte = gemiddelde voor / achter):**

| | Gang 1e | **Gang 3e** (seed 11) | Gang 3e grote pas (seed 23) |
|---|---|---|---|
| pas / zwaai voor / zwaai achter | 51 / 15 / 15 mm | 55 / 16 / 21 mm | **71** / 12 / **33** mm |
| H, HF / steun / cyclus | 140, 135 / 51 % / 0,625 s | 140, 140 / 65 % / 0,75 s | 133, 133 / 63 % / 1,125 s |
| contact voor / achter (μ 0,45) | 0,54 / 0,59 | 0,59 / 0,54 | 0,72 / 0,51 |
| voethoogte voor / achter (μ 0,45) | 23 / 11 mm | 20 / 17 mm | 9 / 35 mm |
| snelheid μ 0,30 / 0,45 | 13,0 / 13,2 cm/s | 9,9 / 10,2 | 6,5 / 7,3 |
| rms-kanteling μ 0,30 | 4,2° | 3,0° | 2,9° |
| drempel 10 / 20 mm | 5 / 1 van 10 | 7 / 1 van 10 (1 val in elk) | 7 / 0 van 10 |
| max. sprong per frame | 19,6° | 21,9° | 29,1° (Gang-maker waarschuwt) |

**Eerlijk:**
- **Gang 3e** lost het slepen achteraan op (achtervoet staat korter op de grond dan de steunfractie en komt 16-23 mm omhoog), kantelt minder, maar is in de sim trager dan 1e en de pas is maar iets groter (55 mm). In de twee drempelwerelden viel hij één keer van de twintig (1e: nooit).
- **Gang 3e grote pas** doet wat gevraagd is aan de achterkant (pas 71 mm, achtervoet 32-38 mm hoog), maar dan slepen de **voorvoeten**: met de krab-voorknie (grens −75°) laat een pas van 70 mm vooraan maar ~12-16 mm zwaai toe. Een extra ronde met sleepstraf ook vooraan (`--3e-voor`, 14 generaties, vanaf beide runs) vond niets beters: de voorvoeten bleven slepen en de gangen werden trager en wiebeliger.
- Een grotere pas met hoge voorvoeten kan dus pas met een andere voorknie (zoals gang_AT_AT met de voorknieën naar voor) of langere poten. Dat is een keuze voor het team.
- Zoals voor 1e is de verlengde nek een **schatting** (`NECK_DX_GANG1E`, [ONBEKEND]) en de sim nog niet geijkt: vergelijk onderling.

**Testen op de robot (door een mens, volgens `_config/veiligheid-robot.md`):** eerst op een standaard (K → T), dan op de vloer 3 × 1 m naast Gang 1e. Kijk vooral of de achtervoeten nu loskomen en of bij **3e grote pas** de voorvoeten slepen. Resultaat in `LOGBOEK.md`.

## 10. Gang 4e: Gang 1e met grotere schouderzwaai (simulatie, 2026-12-10)

**Vraag van het team.** Gang 1e gebruikt de schouders weinig. Om over grotere obstakels en oneffen terrein te lopen moet er meer schouderbeweging in. Gemeten: bij 1e draait elke schouder maar 21,6° (voor) en 20,2° (achter) per cyclus; Gang K5 haalt 34°. De voorknie zit bij 1e al op −74,7° (grens −75°): meer zwaai vraagt een andere houding, niet alleen een grotere pas.

**Grens van de krabhouding.** Een rooster over H, HF, voetbanen, pas en zwaaihoogte (tempo en fase van 1e, frame_checks schoon, sprong ≤ 30°) geeft met de krab-voorknie hoogstens ~33,5° schouderzwaai voor; achter kan tot ~40°.

**Training:** `.venv\Scripts\python.exe dev-tools\gang1e_train.py 40 <uit.json> --strikt --4e --seed=<n> --par=8`. Zoals 1e `--strikt` plus:
- straf 1,5 per graad schouderzwaai onder 32° en bonus 0,3 per graad erboven (tot 40°), voor- en achterpoten apart (`shoulder_swing`, `swing_term`);
- pas 55-95 mm, eigen zwaaihoogte achter `liftR` (15-40 mm), cyclus 0,5-1,0 s;
- de sleep- en sprongstraf van 3e;
- 12 werelden per generatie: 4 vlak, 4 met steentjes (4-10 mm), 4 met een drempel van 10-25 mm (`terrain_worlds`);
- `--par=N` evalueert de kandidaten parallel (zelfde uitkomst, ca. 10 × sneller).

Run 1 (6 werelden, cyclus tot 2 s, start pas 78 mm) mislukte: de zoektocht ontweek de grote zwaai door heel traag te lopen (8 fps, 3 cm/s) en haalde zo nooit de drempel. Een rooster van 108 varianten toonde dat een hogere steunfractie (~0,6-0,7) de grote zwaai stabiel maakt; dat werd het startpunt van run 2. Uitvoer: `t3-ux-ui/lokaal/gang4e_*.json` (`gang4e_r2_seed23.json` = Gang 4e).

**Resultaat (vaste testset, verlengde nek, 10 werelden per rij; extra rij drempel 25 mm):**

| | Gang 1e | **Gang 4e** (run 2, seed 23) | run 2, seed 11 | run 1, seed 11 |
|---|---|---|---|---|
| schouderzwaai voor / achter | 21,6° / 20,2° | **30,7° / 36,4°** | 30,0° / 35,0° | 31,1° / 32,6° |
| pas / zwaai voor / zwaai achter | 51 / 15 / 15 mm | 79 / 11 / 28 mm | 71 / 12 / 28 mm | 70 / 20 / 25 mm |
| H, HF / steun / cyclus | 140, 135 / 51 % / 0,625 s | 133, 132 / 61 % / 0,625 s (25,6 fps) | 136, 134 / 68 % / 0,75 s | 141, 141 / 59 % / 0,875 s |
| snelheid μ 0,30 / 0,45 / ruw | 12,9 / 13,2 / 12,3 cm/s | **18,6 / 18,6 / 17,3** | 12,9 / 12,7 / 10,6 | 11,9 / 11,2 / 10,3 |
| rms-kanteling μ 0,30 | 4,2° | **1,9°** | 2,4° | 3,5° |
| drempel 10 / 20 / 25 mm | 5 / 1 / 1 van 10 | **10 / 6 / 0** | 5 / 0 / 0 | 8 / 6 / 0 |
| gevallen (van 70) | 0 | 1 (drempel 20 mm) | 3 | 5 |
| contact voor / achter (μ 0,45) | 0,54 / 0,59 | 0,69 / 0,50 | | |
| max. sprong per frame / voorknie min | 19,6° / −74,7° | 23,1° / −74,3° | 25,4° / −73,6° | 31,9° / −74,0° |

Gang 4e staat in `gait_lab.py` (`SPECS['gang4e']`) en in de Gang-maker (`gait.js`, `GANG_SPECS`); parameters gecontroleerd gelijk, frame_checks schoon, max. hoek 94,3°.

**Eerlijk:**
- De schouders bewegen ~50 % (voor) en ~80 % (achter) meer dan bij 1e, en in de sim loopt 4e sneller, rustiger en komt hij veel vaker over een drempel. Over 25 mm komt geen enkele gang.
- De **voorvoeten** komen maar 11 mm omhoog (1e: 15) en staan langer op de grond (69 % bij 61 % steun): de krab-voorknie laat bij een pas van 79 mm vooraan niet meer zwaai toe (zelfde knelpunt als 3e grote pas). De drempel wordt genomen met de grote schouderzwaai en de hoge achterzwaai, niet met hoge voorvoeten. Een hoge voorstap vraagt de voorknieën naar voor (zoals gang_AT_AT); dat is dan geen variant van 1e meer.
- De achtervoeten slepen niet (contact 0,50 bij steun 0,61, 26-30 mm hoog): het probleem van 1e op de robot is in de sim opgelost.
- Zoals voor 1e: verlengde nek = **schatting** (`NECK_DX_GANG1E`, [ONBEKEND]) en de sim is nog niet geijkt (§ 6): vergelijk onderling, niet in cm/s met de robot.

**Testen op de robot (door een mens, volgens `_config/veiligheid-robot.md`):** Gang-maker → **Gang 4e** → eerst ▶ Op 3D-robot. Dan op een standaard (K → T): kijk of de voorknie (tot −74,3°) en de grote schouderzwaai nergens tegen stoten. Daarna op de vloer 3 × 1 m naast Gang 1e, en over een latje van 10 en 20 mm. Let op slepende voorvoeten. Resultaat in `LOGBOEK.md`.
