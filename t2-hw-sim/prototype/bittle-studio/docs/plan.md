# Plan en stand

Herbouw van Bittle Studio tot één eenvoudige app (gevraagd door Ben, 2026-12-10). De vorige inhoud van deze map staat ongewijzigd in `Desktop\Bittle_Studio-oud-2026-12-10`.

| Fase | Wat | Stand |
|---|---|---|
| 1 | Schone mappenstructuur en docs; Verbinden (robot, camera + ToF); Gangen E1/E2 kiezen, in 3D bekijken en op de robot afspelen; Balans bij lopen; Stop | **klaar** (2026-12-10), getest met tests en in de browser met de Test-robot; niet op de echte robot |
| 2 | 3D-omgeving: live camerabeeld met het 8×8-raster, het beeld in de vorm die de ToF meet, en een nek-scan die rond de 3D-robot een omgeving bouwt (zoals de eerste versie van het platform) | **klaar** (2026-12-10), getest met tests en in de browser met een nagebootste camera-XIAO en de Test-robot; niet met de echte camera en robot. Uitleg: `docs/3d-omgeving.md` |
| 3A | Gang zonder pauze afspelen: als firmware-gang (`K` met positieve periode + `T`) of live vanuit de Studio (`kbalance`, dan `I`-pakketten); schuifjes voor tempo, frame rate, optillen voor/achter en pas; bewaren als nieuwe gang | gebouwd (2026-12-10), getest met tests en de Test-robot. Eerste versie (alleen live) deed op de echte robot niets; de aangepaste versie is nog niet op de robot getest |
| 3A+ | Besturen: vooruit, achteruit, bocht links/rechts, stop (knoppen en W A S D) | gebouwd (2026-12-10), getest met de Test-robot (firmware-gang en live); niet op de robot. Uitleg: `docs/gangen.md`, Besturen |
| 3B | Gyro: keuze uit firmware-balans (`gB`, blijft aan, ook stilstaand) of Studio-correctie bij Live (poten aan de hoge kant korter, voeten verzetten bij voorover/achterover vallen) | gebouwd (2026-12-10), getest met de nagebootste gyro van de Test-robot. Tekens van pitch/roll en de sterkte: `[ONBEKEND]`, op de robot afstellen (`docs/robot.md`, Gyro) |
| 3C | Gangen maken met keyframes per poot (start, midden, einde; vloeiend aangevuld), live in 3D, bewaren | gebouwd (2026-12-10), getest in de browser (maken, slepen, bewaren, wissen) en met tests. Uitleg: `docs/gangen.md`, Keyframes |
| 3C+ | Keyframe-editor als zijaanzicht van de robot: linker- of rechterkant, poten verslepen op het moment van de afspeelkop, tijdlijn per poot (grond/lucht), afspelen, ongedaan maken; de 3D-robot volgt de afspeelkop; eigen tabblad **Wandelpatroon maken** met gangkeuze, tempo en bewaren | gebouwd (2026-12-10), getest in de browser (slepen, kant wisselen, afspelen, ongedaan maken, bewaren) en met tests; dezelfde standen als voorheen voor E1/E2. Niet op de robot |
| 3C++ | Gang "elke poot om de beurt" (volgorde kiezen, standaard LV → RA → RV → LA); tijdlijn: beurten als blokken verschuiven, begin/einde intypen, vastklikken, strook die toont hoeveel voeten in de lucht zijn | gebouwd (2026-12-10), getest in de browser; niet op de robot. Of de robot met één poot omhoog in balans blijft: `[ONBEKEND]`, eerst op een standaard |
| 3D | Kniemotoren in het 3D-model aan de buitenkant van de Try 2-bovenpoten (kniestukken gespiegeld in `bittle-try2.urdf`) | gedaan (2026-12-10), gecontroleerd op beelden van de 3D-robot; alleen de weergave, de hoeken en de gangen veranderen niet |

## Open vragen

- In de teamrepo gezet als `t2-hw-sim/prototype/bittle-studio/` (beslissing Arno, 2026-12-14), via een eigen branch en een pull request.
- De ToF-padplanning (obstakels uit het 8×8-raster in A*) staat op de teambranch `ben/tof-pathfinding`; navigatie zit bewust niet in deze app.
- `[ONBEKEND]`: hoe E1/E2, de bochten en de gyro-balans werken op de echte robot met de Try 2-poten; hoe snel de firmware een firmware-gang afspeelt.
- E1/E2 staan met bijna gestrekte poten: de Studio-correctie kan alleen de achterpoten inkorten. Een keyframe-gang met een lagere lichaamshoogte (125-130 mm) laat meer correctie toe.
- `[ONBEKEND]`: hoogte, positie, kanteling en beeldhoek van de camera op de robot, en de draairichting van de nekservo (`docs/3d-omgeving.md`).
