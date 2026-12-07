# Nieuwe bovenpoten (Try 2 en Try 3)

De langere bovenpoten van het hardwareteam (`t2-hw-sim`, branch `HW_POTEN_2`) zijn als robotmodel in het Platform opgenomen. Alles hieronder is gemeten uit de STL-bestanden; wat niet uit de bestanden te halen is, staat als **[ONBEKEND]**.

**Stand van zaken**: Try 2 is herzien op basis van de assembly-STL (`upper_leg_try2_assembly.stl`) en een foto van de echte robot. Try 3 is **niet nagekeken**: dat model staat nog zoals in de eerste versie (gatmiddens als assen, zonder opzetstuk) en moet nog met een eigen assembly-STL herzien worden.

## Bestanden

| Bestand | Wat |
|---|---|
| `robot-models/bittle/legs/upper_leg_try2.stl`, `upper_leg_try3.stl` | de bovenpoot (balk), kopie van `Try_2/3_Bovenste_poot_bittle dog.STL` |
| `robot-models/bittle/legs/upper_leg_try2_opzet.stl`, `upper_leg_try3_opzet.stl` | het opzetstuk (Try 2: wordt getekend; Try 3: niet in het model) |
| `robot-models/bittle/legs/upper_leg_try2_assembly.stl` | assembly van een Try 2-poot (balk + opzetstuk), kopie van `Try_2_Bovenste_poot_bittle dog_assembly.stl`; alleen referentie |
| `robot-models/bittle/legs/bittle-try2.urdf`, `bittle-try3.urdf` | Bittle X met de nieuwe bovenpoot op alle vier de poten |
| `app/bittle_platform/newlegs.py` | genereert de URDF's uit de stock-URDF en de gemeten constanten; `python bittle_platform/newlegs.py [try2]` (in `app/`) schrijft ze opnieuw |
| `app/bittle_platform/models.py`, `storage.py` | modellen `try2` en `try3` naast `stock` en `crab` |

Het hardwareteam-origineel blijft in `t2-hw-sim/`; deze kopieën zijn alleen voor de simulatie.

## Wat de assembly-STL bevat (Try 2)

Eenheid mm. De assembly bestaat uit precies **twee losse delen**: de balk (volume 5894,4 mm3, identiek aan `upper_leg_try2.stl`) en het opzetstuk (3807,7 mm3, identiek aan `upper_leg_try2_opzet.stl`). **Geen servo en geen onderbeen** erin: de kniesservo (Petoi P2S) en het onderbeen zijn dus niet uit een STL te meten. De delen liggen als sandwich tegen elkaar: het opzetstuk ligt 5,129 mm verder langs de servoas (naar buiten) en 0,085 mm verschoven langs de balk. Bij elkaar zijn ze 26,16 mm (balk) tot 29,29 mm (met opzetstuk) diep in de asrichting.

## Gemeten maten

Stock-bovenpoot: `robot-models/bittle/obj/shoulder*.obj` (schaal 0,1 in de URDF = meter), 68,4 mm lang, assen 50,0 mm uit elkaar, 9,2 mm van de uiteinden.

| | Stock | Try 2 |
|---|---|---|
| Lengte balk (y) | 68,4 mm | 110,08 mm |
| Breedte x diepte (x, z) | 16 x 13 mm | 15 x 26,16 mm (balk), 24,16 mm (opzetstuk) |
| Uiteinden | afgerond | halfrond, straal 7,5 mm, middelpunt 7,53 mm van de tip |
| M3-gaten (as langs z) | 50,0 mm | 60,30 mm uit elkaar (y = 24,66 en 84,96; diameter 3,41) |
| **Schouderas naar knieas in het model** | 50,0 mm | **95,08 mm** (tipmiddens y = 7,526 en 102,604) |
| Knie-joint in de URDF | 49,17 mm | 94,25 mm (stock-afwijking van +0,45 mm behouden) |
| Verschuiving knie langs de servoas (z) | 0 | 21,16 mm (de plaat is Z-vormig: het schouder-uiteinde ligt op z = 0 tot 5, het knie-uiteinde op z = 21,16 tot 26,16) |

Hoe gemeten: de STL's zijn gelezen met numpy (`newlegs.read_stl`). Beide uiteinden zijn halve cirkels met straal 7,5 mm (alle punten voorbij het middelpunt liggen binnen 0,02 mm op die cirkel, balk en opzetstuk). De M3-gaten zitten op 24,66 mm van de tip, niet in het midden van het uiteinde.

**Waarom 95 mm en niet 60 mm**: in de foto van de echte robot zit op de schouder een ronde tip (spiraalveer-sleuf eronder) en op het verre uiteinde de P2S-servo, die het onderbeen aandrijft. De M3-bouten op 60 mm uit elkaar zijn bevestigingsbouten (veer en klem, servo-oor), niet de aandrijfas. Een ronde tip van een hefboom hoort rond zijn draaipunt te liggen, dus is het middelpunt van elke tip als as genomen. Dit is een **aanname**, geen meting: **[ONBEKEND: de servoas van de P2S, bevestiging en afstand tot de balktip zitten in geen enkele STL. Meten op de echte poot of een P2S-STL erbij zoeken.]** Alleen de afstand tussen de tipmiddens (95,08 mm) en de M3-gaten (60,30 mm) is gemeten.

## Het opzetstuk

Het opzetstuk heeft dezelfde lengte en omtrek als de balk en is 2 mm dunner. In de assembly liggen balk en opzetstuk als twee evenwijdige, Z-vormige platen naast elkaar (sandwich), 5,13 mm uit elkaar langs de servoas. Het voegt dus geen lengte toe; het is een tweede plaat die de balk aan de buitenkant afdekt of versterkt. Welke kant naar buiten wijst en waarvoor het precies dient (kap, klem voor veer en servo): **[ONBEKEND - navragen bij het hardwareteam]**. In de URDF is het een tweede `visual` op dezelfde link (alleen weergave, geen eigen botsingsvorm).

## Aannames in het model

Deze keuzes zitten als constanten bovenaan `newlegs.py`:

- **As = tipmiddens** (zie hierboven). Schouderas op de stock-schouderas (y = 0,38 mm), de knie 95,08 mm verder, plus 21,16 mm langs de servoas. **[ONBEKEND]**
- **Welk uiteinde de schouder is**: het uiteinde bij y = 0 (z = 0 tot 5). **[ONBEKEND - na te meten op de echte poot]**
- **Richting van de z-verschuiving**: +z van de STL wijst naar buiten, net als de +z van de stock-schouderlink (`JOG_DIRECTION = 1`; -1 draait om). **[ONBEKEND]**. In de foto staat de servo aan de buitenkant van het knie-uiteinde, wat hiermee klopt.
- **Links en rechts**: de balk is spiegelsymmetrisch (x rond 7,5), dus dezelfde STL: linkerpoten een halve draai om z, rechterpoten onveranderd. Stock gebruikt aparte gespiegelde meshes; hier is dat niet nodig.
- **Nulstand**: net als stock wijst de bovenpoot bij hoek 0 naar beneden (in de foto liggen de poten gestrekt omdat de motoren uit staan); het onderbeen staat haaks erop.
- **Onderbeen**: ongewijzigde stock-mesh op de nieuwe knie. De stock-knielink bevat al een servoachtig blok; de echte P2S is **[ONBEKEND]** en niet apart getekend. Niet getest of het onderbeen bij elke kniehoek vrij blijft van de balk.
- **Massa en traagheid**: de stock-waarden (6 g) schaal ik met de lengteverhouding 110,08 / 68,4 (= 9,7 g); het massamiddelpunt komt uit het STL-volume van de balk (zonder opzetstuk en servo). Echte massa: **[ONBEKEND - na te wegen]**.
- Niet gemeten: of de STL's de uiteindelijke afdrukmaat zijn (krimp, speling).

## Kiezen

- **3D-robot, Gang-maker, Robottest, Bewegingen**: bovenaan het Platform staat de keuze "Poten / model" (Bittle (standaard), Krabpoten, Nieuwe bovenpoot Try 2, Nieuwe bovenpoot Try 3). De keuze wordt onthouden in `localStorage` (`platform-model`) en bepaalt welke URDF de 3D-twin laadt. Motorindeling, opgeslagen bewegingen en gangen worden per model bewaard; Try 2 en Try 3 beginnen met de standaard motorindeling.
- **Coop-simulatie (PyBullet)**: de URDF's staan in `robot-models/bittle/legs/` en verschijnen automatisch in de lijst met robotmodellen ("bittle-try2", "bittle-try3"). Niet doorgerekend of de standaard Petoi-skills of gaits met deze poten stabiel blijven; de loopgeneratie rekent met de leg-instellingen, niet met deze URDF. **[ONBEKEND]**
- `sim_bridge.py` gebruikt geen URDF (nep-robot voor camera en WebSocket); daar valt niets te kiezen.

## Controle

- `python -m unittest discover -s tests -p "test_platform*.py"` in `app/`: 50 tests OK, waaronder `test_new_leg_models` (URDF en STL's worden geserveerd, knie-afstand = stock + gemeten verschil, tipmiddens liggen 7,5 mm van de tips, assembly-STL aanwezig).
- Beide URDF's laden in PyBullet (14 joints, net als stock). Try 2 is bovendien met een zijaanzicht van één poot (balk, opzetstuk en stock-onderbeen) en een PyBullet-snapshot van de hele robot in nulstand gecontroleerd. In de 3D-twin in de browser nog niet opnieuw bekeken.
- Try 3: niet nagekeken (zie bovenaan).
