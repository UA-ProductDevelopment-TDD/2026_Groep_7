# Nieuwe bovenpoten (Try 2 en Try 3)

De langere bovenpoten van het hardwareteam (`t2-hw-sim`, branch `HW_POTEN_2`) zijn als robotmodel in het Platform opgenomen. Alles hieronder is gemeten uit de STL-bestanden; wat niet uit de bestanden te halen is, staat als **[ONBEKEND]**.

## Bestanden

| Bestand | Wat |
|---|---|
| `robot-models/bittle/legs/upper_leg_try2.stl`, `upper_leg_try3.stl` | de bovenpoot (kopie van `Try_2/3_Bovenste_poot_bittle dog.STL`) |
| `robot-models/bittle/legs/upper_leg_try2_opzet.stl`, `upper_leg_try3_opzet.stl` | het opzetstuk (kopie, niet in het model gebruikt, zie onder) |
| `robot-models/bittle/legs/bittle-try2.urdf`, `bittle-try3.urdf` | Bittle X met de nieuwe bovenpoot op alle vier de poten |
| `app/bittle_platform/newlegs.py` | genereert de URDF's uit de stock-URDF en de gemeten constanten; `python bittle_platform/newlegs.py` (in `app/`) schrijft ze opnieuw |
| `app/bittle_platform/models.py`, `storage.py` | modellen `try2` en `try3` naast `stock` en `crab` |

Het hardwareteam-origineel blijft in `t2-hw-sim/`; deze kopieën zijn alleen voor de simulatie.

## Gemeten maten

Eenheid van de STL's: millimeter. Stock-bovenpoot: `robot-models/bittle/obj/shoulder*.obj` (schaal 0,1 in de URDF = meter).

| | Stock | Try 2 | Try 3 |
|---|---|---|---|
| Lengte van het onderdeel (y) | 68,4 mm | 110,08 mm | 110,08 mm |
| Breedte x diepte (x, z) | 16 x 13 mm | 15 x 26,16 mm | 15 x 26,16 mm |
| Schouderas naar knieas (hart-op-hart gaten) | 50,0 mm | 60,30 mm | 59,82 mm |
| Knie-joint in de URDF (stock: 49,17 mm links, 50,10 mm rechts) | 49,17 / 50,10 | 59,47 / 60,24 | 59,00 / 59,76 |
| Verschil met stock | | +10,3 mm | +9,8 mm |
| Verschuiving knie langs de servo-as (z) | 0 | 21,16 mm | 21,16 mm |
| Volume | [ONBEKEND] | 5894 mm3 | 5796 mm3 |

Hoe gemeten: elk uiteinde heeft een rond gat van 3,41 mm diameter met de as langs z, op x = 7,5 (midden van de breedte). Gatmiddens Try 2: y = 24,66 en 84,96. Try 3: y = 25,14 en 84,96. Het onderdeel is symmetrisch rond y = 55 (marge 24,7 mm per kant), wat de gaten als aslocaties aannemelijk maakt. De stock-poot heeft de assen ook op een rond gat (hart-op-hart 50,0 mm). De knie-joint in de URDF behoudt dezelfde kleine afwijking t.o.v. het gatmidden als de stock-URDF (+0,45 mm links, +0,32 mm rechts). De knie schuift dus 10,3 mm (Try 2) of 9,8 mm (Try 3) op in het beenvlak.

Het onderdeel is een schuine plaat: het schouder-uiteinde ligt op z = 0 tot 6,3 mm, het knie-uiteinde op z = 19,7 tot 26,2 mm. Beide assen blijven evenwijdig, maar het knie-uiteinde zit 21,16 mm verder langs de as. In het model verschuift de knie-joint daarom ook 21,16 mm in z. Gevolg: in de 3D-robot staan de voeten bij nulstand ruim 20 mm verder naar buiten dan bij stock.

## Het opzetstuk

Het opzetstuk heeft dezelfde lengte (110,08 mm), dezelfde gaatposities en dezelfde omtrek in het x-y-vlak als de bovenpoot, maar is 2 mm dunner in z (24,16 i.p.v. 26,16 mm). Het ligt ruimtelijk bijna volledig binnen het volume van de bovenpoot (op 0,5 mm-rooster: Try 2 29.794 van 30.398 voxels erbinnen, Try 3 28.245 van 28.445). Het is dus **geen verlengstuk** tussen poot en knie en voegt geen lengte toe. Het lijkt een inzetstuk of dunnere variant op dezelfde plek. Wat het in de praktijk is (kap, inzet, extra laag): **[ONBEKEND - navragen bij het hardwareteam]**. Het zit daarom niet in de URDF; de STL's staan er wel bij.

## Aannames in het model

Deze keuzes zitten als constanten bovenaan `newlegs.py`:

- **Welk uiteinde de schouder is**: het uiteinde bij y = 25 (z = 0 tot 6). **[ONBEKEND - na te meten op de echte poot]**
- **Richting van de z-verschuiving**: +z van de STL wijst naar buiten (`JOG_DIRECTION = 1`; zet op -1 om om te draaien). **[ONBEKEND]**
- **Links en rechts**: dezelfde STL, linkerpoten een halve draai om z gedraaid, rechterpoten ongespiegeld. Is de STL voor één kant getekend, dan klopt de andere kant mogelijk gespiegeld niet. **[ONBEKEND]**
- **Binnenvlak**: de poot begint op hetzelfde z-vlak als de stock-poot (links -1,5 mm, rechts +0,64 mm).
- **Massa en traagheid**: de stock-waarden (6 g) schaal ik met de lengteverhouding 110,08 / 68,4 (= 9,7 g); het massamiddelpunt komt uit het STL-volume. Echte massa: **[ONBEKEND - na te wegen]**.
- **Onderbeen, knielimieten, servo-offsets en de rest van de robot** zijn ongewijzigd stock. Niet getest of het onderbeen bij elke kniehoek vrij blijft van de nieuwe bovenpoot.
- Niet gemeten: of de STL's de uiteindelijke afdrukmaat zijn (krimp, speling).

## Kiezen

- **3D-robot, Gang-maker, Robottest, Bewegingen**: bovenaan het Platform staat de keuze "Poten / model" (Bittle (standaard), Krabpoten, Nieuwe bovenpoot Try 2, Nieuwe bovenpoot Try 3). De keuze wordt onthouden in `localStorage` (`platform-model`) en bepaalt welke URDF de 3D-twin laadt. Motorindeling, opgeslagen bewegingen en gangen worden per model bewaard; Try 2 en Try 3 beginnen met de standaard motorindeling.
- **Coop-simulatie (PyBullet)**: de URDF's staan in `robot-models/bittle/legs/` en verschijnen automatisch in de lijst met robotmodellen ("bittle-try2", "bittle-try3"). Niet doorgerekend of de standaard Petoi-skills of gaits met deze poten stabiel blijven; de loopgeneratie rekent met de leg-instellingen, niet met deze URDF. **[ONBEKEND]**
- `sim_bridge.py` gebruikt geen URDF (nep-robot voor camera en WebSocket); daar valt niets te kiezen.

## Controle

- `python -m unittest discover -s tests -p "test_platform*.py"` in `app/`: 50 tests OK, waaronder `test_new_leg_models` (URDF en STL's worden geserveerd, knie-afstand = stock + gemeten verschil, constanten kloppen met de STL's).
- Beide URDF's laden in PyBullet (14 joints, net als stock) en in de 3D-twin zonder fouten.
