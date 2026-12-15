# Laadstation met verstelbare schuif

Pilaar op een ronde basis, met een schuif die de magnetische laadstekker op hoogte houdt. De robot gaat ongeveer voor
het dock staan en klikt zijn laadpoort (vooraan) met een eigen beweging in de stekker. Gemaakt met Claude Code.
**Niets hiervan is al op de echte robot of met een print getest.**

## Testen in het Bittle Platform

Nodig: robot met de lange poten (bovenpoot 95 mm, onderbeen 55 mm: meet na), dock, stekker aangesloten, iemand erbij
(`_config/veiligheid-robot.md`: niet onbeheerd laden).

`python maak_platform.py` zet variant A in het tabblad **Bewegingen** (alleen naar voor en op en neer, niet opzij).
Start het platform met `start_platform_dock.py` (met de Python in `.venv` van Bittle Studio): dat geeft de 3D-robot meer
kniebereik, anders wordt de Gang 1e-stand (voorknie -51 graden) afgekapt op -35.

1. Klik **Bluetooth**, laat "Robot volgt de 3D-robot" aan. Houd de robot vast: hij neemt de houding van de 3D-robot over.
2. Open **dock A1 klaarzetten** en klik **Afspelen**: van de Gang 1e-stand naar liggen.
3. Meet de hoogte van het midden van de laadpoort en zet de stekker daarop.
4. Zet hem (liggend) met de laadpoort **0 à 3 cm voor de stekker**, recht.
5. **dock A2 zoeken** (75 s). Laadlampje aan: meteen **Stop** bij Bewegingen (niet de spatiebalk).
6. **dock A3 rechtstaan**: terug naar de Gang 1e-stand.

Trekt hij scheef: `python maak_platform.py --scheef 7` (meer naar rechts) of `--scheef 0` (uit). Standaard 5 mm
verschil tussen de knieën. Daarna in de browser Ctrl+F5.

### Robot beweegt uit zichzelf

`start_platform_dock.py` stuurt `gb` (gyro uit) bij het verbinden en na **Motoren uit**. Spraakmodule en
aanraaksensor op de rug zet je eenmalig uit via het Logboek; dat onthoudt de robot (volgens de firmwarecode van
Petoi, niet op onze robot getest):

| Commando | Wat het doet | Terugzetten |
|---|---|---|
| `X?` | toont welke modules aan staan | |
| `Xa` | spraakmodule uit | `XA` |
| `Xb` | aanraaksensor uit | `XB` |

Na nieuwe firmware of `!` staan beide weer aan. Niet `XAd` sturen (zet de module weer aan) en niet een losse `X`
(zet alles uit). Willekeurig gedrag: `z` sturen tot het antwoord een kleine `z` is.

### Zoeken en kruipen

**dock A2 zoeken en kruipen** (129 s) kan in plaats van stap 5: een korte zoekronde (drie hoogtes), terug naar achter,
een stukje vooruit kruipen, en opnieuw (5 zoekrondes, 4 keer kruipen). Laadlampje aan: **Stop**. Meer per keer
kruipen: `python maak_platform.py --kruip 2`. De gewone "dock A2 zoeken" blijft bestaan. **Niet op de robot getest.**

In de sim (rechtstaand neergezet, zonder de correctie naar rechts), raak op 20 pogingen:

| Afstand voor de stekker | gewoon zoeken | zoeken en kruipen |
|---|---|---|
| zonder speling, -2..1 / 1..4 / 4..7 cm | 13 / 3 / 0 | 20 / 20 / 20 |
| met speling, -2..1 / 1..4 / 4..7 cm | 0 / 0 / 0 | 20 / 13 / 9 |

### Na de eerste test op de robot

Gemeld: hij kantelde bij het gaan liggen ver achterover, trok iets naar links, en bij het rechtstaan viel hij om. Het
zoeken (A2) ging goed als hij dichtbij stond. Oorzaak van het kantelen: de voorknie ging van gebogen naar achter tot
gebogen naar voor, en het voorbeen was halverwege gestrekt. Nu zakken voor en achter samen (`waterpas` in
`dockgedrag.py`). In de sim: kantelen bij het liggen van 17 naar 6 graden. **De nieuwe versie is niet op de robot getest.**

In de sim, liggend neergezet 0..3 cm voor de stekker: 60/60. Rechtstaand vlak ervoor gezet: met servospeling lukt
het niet, omdat hij bij het gaan liggen 4 à 8 cm achteruit schuift. Voor zelfstandig docken is daar nog een beweging
voor nodig om weer naar voor te komen.

## Knoppen voor Bittle Link (niet via Bluetooth)

`testknoppen.json` werkt **niet via Bluetooth**: Bittle Link weigert daar tekstcommando's van meer dan 19 tekens.
Met de USB-kabel zou het moeten kunnen (niet getest). Het bevat A, B en C met opzij zoeken.

| Variant | Wat hij doet | Stekker t.o.v. poorthoogte rechtop |
|---|---|---|
| **A liggen** | onderpoten plat (eerst achter, dan voor), lichaam schuift 6 cm naar voor; opzij, lager, hoger | ~32 mm lager |
| **B staan** | voeten blijven staan, lichaam leunt 5 cm naar voor; opzij, lager, hoger | ~5 mm lager |
| **C kwispelen** | als B, maar rustig naar voor terwijl de neus links-rechts gaat | ~5 mm lager |

## Uit de physics-sim

Start 0 à 1,5 cm ervoor, minder dan 8 mm opzij en 5 graden scheef, **je knoppen afgespeeld** (80 pogingen per variant):

| Hoe snel de firmware naar een nieuwe stand beweegt | A | B | C |
|---|---|---|---|
| in een ruk | 78 | 18 | 26 |
| geleidelijk (0,15 s) | 80 | 76 | 79 |
| geleidelijk (0,28 s) | 80 | 80 | 80 |

Hoe snel de echte firmware dat doet: `[ONBEKEND]`.

Ruimere startfouten (300 pogingen, rustig bewogen, zonder / met servospeling):

| Start | A | B | C |
|---|---|---|---|
| 0..15 mm ervoor, recht | 100 / 100 % | 44 / 100 % | 100 / 100 % |
| 15..40 mm ervoor, recht | 100 / 100 % | 4 / 76 % | 52 / 24 % |
| 40..60 mm ervoor | 87 / 18 % | 0 / 0 % | 3 / 0 % |
| 10..20 mm opzij (alle afstanden) | 87 / 58 % | 0 / 19 % | 37 / 3 % |

**A is het meest vergevingsgezind.** B kruipt in de sim soms achteruit.

## Wat de sim niet weet

- De magneet: "gelukt" = de poort raakt kort binnen 4 mm opzij, 3 mm hoog en -10..2 mm diep.
- Grip van de vloer, speling en snelheid van de servo's, massa, de nek: schattingen uit `gait_lab.py`.
- Plaats van de laadpoort (aanname: voorkant romp, 65 mm voor het midden). Poorthoogte: 115 mm is verzonnen.
- Of de dock blijft staan als de robot duwt (basis 70 mm: vastkleven of verzwaren).
- Of de batterij laadt terwijl de servo's de houding vasthouden.
- Het lopen naar het dock zit er niet in; dat gedraagt zich in het echt anders (Gang 1e, camera: later).

## Bestanden

| Bestand | Wat |
|---|---|
| `maak_platform.py`, `start_platform_dock.py` | bewegingen voor het tabblad Bewegingen, en het platform ermee starten |
| `testknoppen.json`, `maak_testknoppen.py` | knoppen voor Bittle Link |
| `dockgedrag.py`, `test_dockgedrag.py` | de drie varianten (logica, stuurt niets naar de robot) en de controle ervan |
| `sim_dock.py` | physics-test: `--kijk`, `--film`, `--knoppen`, `--platform`, of zonder opties de vergelijking |
| `film_A.gif`, `film_B.gif`, `film_C.gif` | voorbeeld uit de sim, zij- en bovenaanzicht (B mislukt in dit voorbeeld) |
| `meshes/`, `maak_urdf.py`, `laadstation_*.urdf`, `aanzicht.png` | de dock als model |

```powershell
python test_dockgedrag.py
python maak_testknoppen.py
python sim_dock.py --kijk --variant A
```

`sim_dock.py` heeft PyBullet nodig (bv. de Python in `.venv` van Bittle Studio); `--film` ook Pillow.
