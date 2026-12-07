# Beloning, straffen en doel van de gang-training

> Opgesteld op 2026-12-07 door Claude (AI-agent) in opdracht van Jolan, uit de code van `dev-tools/gait_lab.py` (functies `reward`, `evaluate`, `optimise`, `random_dr`, `test_set`) en `docs/loop-training.md`. Alles hieronder is gecontroleerd tegen de code, behalve waar `[ONBEKEND]` staat.

## 1. Doel

Een **loopgang** (16 frames voor 8 gewrichten) vinden voor de Bittle X met Try 2-poten (team-nul) die in de simulatie:

1. zo **snel mogelijk vooruit** loopt,
2. **rechtdoor** blijft (weinig zijwaartse afwijking en draaiing),
3. **stabiel** blijft (weinig kanteling, niet vallen),
4. weinig **slipt**, weinig **energie** gebruikt en de **buik niet** op de grond zet,
5. de voeten **hoog genoeg optilt** en over een lage **drempel** kan stappen,
6. en dat **over veel gerandomiseerde werelden**, niet alleen in één ideale wereld.

De uitkomst is een gewone tabel met frames die via Gang-maker (K, daarna T) op de echte robot kan draaien. Er is geen neuraal netwerk.

Doel op de echte robot: de gangen onderling vergelijken en de simulatie ijken (`dev-tools/gait_sysid.py`). De simulatie voorspelt **geen** absolute cm/s (zie sectie 7).

## 2. Beloning per episode (`reward(m)` in `gait_lab.py`)

Een episode is 1 s stilstaan, dan 6 s lopen. Hoger is beter.

`beloning = snelheid + voethoogte + drempelbonus − drift − gier − kanteling − slip − energie − buikcontact − val`

| Term | Teken | Formule (gewicht uit de code) | Betekenis |
|---|---|---|---|
| Snelheid | + | `speed_cm_s` | Afstand langs x gedeeld door 6 s, in cm/s. Het hoofddoel. |
| Voethoogte | + | `0,15 × min(max(clearance_mm − 8, 0), 22)` | Per mm vrijstand van de zwaaivoet boven 8 mm, tot 30 mm. Vrijstand = 90e percentiel van de voethoogte van de zwaaivoet, gemiddeld over 4 voeten. |
| Drempelbonus | + | `+8` als het hele lichaam over de balk is zonder te vallen | Alleen in werelden met een drempel (2 van de 6 trainingswerelden, 8-25 mm). |
| Zijwaartse drift | − | `0,5 × abs(drift_cm) / 6` (≈ 0,083 per cm) | Afwijking zijwaarts na 6 s. |
| Gierhoek | − | `0,15 × abs(yaw_deg)` | Draaiing van de body om de verticale as. |
| Kanteling | − | `0,25 × rms_tilt_deg` | RMS van rol en stampen (wat een IMU meet). Waggelen is bijna vallen. |
| Voetslip | − | `2 × slip_m / 6 × 100 / 10` (≈ 3,3 per m) | Totale snelheid van voeten die de grond raken, over de episode. |
| Energie | − | `0,3 × energie_J` | Som van abs(koppel × hoeksnelheid) over de gewrichten. |
| Buikcontact | − | `20 × aandeel_met_buikcontact` | Aandeel van de metingen waar iets anders dan een voet de grond raakt. |
| Vallen | − | `60` en de episode stopt | Gevallen = rol of stamp boven 50°, of de body lager dan 3 cm. |

## 3. Harde straffen en eisen buiten de beloning (`evaluate`)

| Situatie | Gevolg |
|---|---|
| Voet buiten bereik of gewricht buiten `GANG_BOUNDS` (knie −75…120°, voorschouder −120…75°, achterschouder −75…120°) | Gang wordt niet gesimuleerd, score **−200**. De firmware klemt anders stil. |
| Elke melding van `frame_checks` (hoek boven ±125, steunvoet niet op de grondlijn, voet meer dan 30 mm voorbij de eigen schouder naar het midden, voor- en achtervoet of knie minder dan 25 mm uit elkaar) | **−50 per melding** |

## 4. Score van een gang

`score = gemiddelde(beloning) − 0,5 × standaardafwijking(beloning)` over de gerandomiseerde werelden, min de straffen uit sectie 3.

Dat is bewust voorzichtig: liever een gang die overal redelijk loopt dan een die soms schittert.

## 5. De werelden (domain randomization)

Per training-generatie 6 nieuwe werelden, voor alle kandidaten dezelfde: 4 gewoon en 2 met een drempelbalk (8-25 mm).

| Parameter | Bereik |
|---|---|
| Wrijving voet-grond μ | 0,25-0,6 |
| Massa | ×0,9-1,2 |
| Zwaartepunt | ±8 mm voor/achter, ±4 mm opzij |
| Servokoppel | ×0,7-1,1 |
| Servosnelheid | 250-400 °/s |
| Servovertraging | 0-60 ms |
| Kalibratiefout per gewricht | ±3° |
| Vloer scheef | ±1,5° |
| **Realisme-schattingen** (aan door `USE_REALISM`) | dode zone 0-1°, speling 0-2,5°, servobandbreedte 3-10 Hz, rol-/draaiwrijving voet, voetstraal 4-8 mm, accuspanning 6,4-8,2 V, IMU-ruis 0,3-1,5° |

Alle realisme-bereiken zijn **schattingen** (`[ONBEKEND]` tot `gait_sysid.py` ze aan metingen heeft gefit).

**Vaste testset** (los van de training, 10 werelden per rij): μ = 0,30 · μ = 0,45 · μ = 0,80 (oude sim) · ruwe vloer (12 steentjes) · drempel 10 mm · drempel 20 mm.

## 6. Zoekmethode

- **Parameteroptimalisatie**, geen RL: een eenvoudige separabele CMA-ES (`optimise`), 12 kandidaten per generatie.
- **Zoekruimte** (8 getallen): lichaamshoogte H 105-142 mm · voetbaan voor xcF −10…45 · voetbaan achter xcR −45…10 · pas 30-90 mm · zwaaihoogte 10-30 mm · steunfractie 0,5-0,75 · cyclustijd 0,6-1,4 s · faseverschuiving achter ±0,15.
- Vertrekpunt: Gang 3. Knierichting vast per run (`KFRONT`: −1 = krab, +1 = voorknie naar voor).
- Aan het einde wordt het beste van de laatste generaties herrangschikt op 16 verse werelden.
- Het resultaat is dus een tabel die je kunt nakijken, geen netwerk.

## 7. Wat dit document niet zegt, en bekende zwaktes

1. **Welke gangen zijn echt met deze beloning getraind?** Gang 7 en 7b zijn gevonden met `optimise` (28 generaties, seed 7); Gang 7 en 7b zijn gevonden **zonder** de termen voethoogte en drempel (die zijn pas op 2026-11-30 toegevoegd). K1-K5 zijn volgens `docs/loop-training.md` in simulatie geoptimaliseerd met realisme aan (K4 en K5 ook op μ 1,0 en met asymmetrische grip); het exacte script en de exacte beloning daarvoor staan **niet** in `gait_lab.py` en zijn voor mij `[ONBEKEND]`.
2. **Gangen die ik in deze sessie maakte zijn niet met deze beloning getraind.** Gang X1, X2a, X2b, K2_2, K2_3 en Gang 3 achterom zijn met een scan op geometrie gekozen (binnen de hoekgrenzen, `frame_checks` zonder meldingen) en daarna met de sim *geëvalueerd*. Het doel van die scans was een door Jolan gevraagde eigenschap: lager lichaam, grotere pas, hoger tillen (en bij K2_2/K2_3: een hogere rechtervoorvoet). Ze zijn dus niet "beloning-optimaal".
3. **Sim en echt wijken af.** In de sim valt Gang 3 nooit, terwijl de echte robot waggelt en valt. De sim-snelheden liggen boven de kinematische bovengrens (pas / cyclus) en zijn dus te optimistisch. Gang 3 loopt in de sim vooruit (+4,2 cm/s) maar volgens Joren op de robot achteruit: de looprichting wijkt dus af, dat moet nagegaan worden voor `gait_sysid.py` (teken van de snelheid).
4. **Termen die elkaar tegenwerken.** De beloning geeft punten voor voethoogte, maar de gemeten vrijstand in de sim verandert nauwelijks als de zwaaihoogte omhoog gaat (K2: 18,6 mm, K2_2: 18,5 mm). De voethoogteterm stuurt dus zwak.
5. **Een scheve lift** (rechtervoorvoet hoger dan de linker, K2_3) wordt gestraft via drift en gier, niet via een eigen term.
6. **Hoe snel de firmware een K-skill werkelijk afspeelt** is `[ONBEKEND]`; dat bepaalt of K1 (30,5 fps), K2 (33 fps) en K2_x zo snel lopen als de sim denkt.

## 8. Bronnen

- `dev-tools/gait_lab.py`: `reward`, `evaluate`, `optimise`, `random_dr`, `REALISM`, `test_set`, `frame_checks`.
- `docs/loop-training.md` sectie 2, 3, 6 en 7.
- `dev-tools/gait_sysid.py`: ijken van de sim aan metingen (`dev-tools/gait_metingen.example.json`).
