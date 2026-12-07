# Navigatie in het Bittle Platform

Code: `app/web/platform/nav.js` (plan en rijden), `pose.js` (gedeelde positie), `markers.js` (markers kijken), `map.js` (tekenen).

## Hoe het werkt

1. **Positie (`pose.js`).** Het platform houdt één schatting bij van waar de robot staat (meter, graden tegen de klok in vanaf +x, kaartframe). De bron is `marker` (een marker-fix), `odometry` (rekenen tijdens het lopen) of `manual` (de gebruiker zet de robot met het Robot-gereedschap of "Gebruik als robotpositie"). De kaart tekent de schatting als gevulde robot met een spoor. Alleen bij Simulatie komt daar de echte simpositie bij (gestippeld, label "sim") als "Toon echte sim-positie" aanstaat; `nav.js` leest die elke 0,5 s uit `http://127.0.0.1:8791/status` (`map_pose`). Ontbreekt `map_pose`, dan is er geen vergelijking.
2. **Odometrie.** Tijdens lopen of draaien telt `nav.js` de positie op uit loopsnelheid en draaisnelheid, en neemt de kijkrichting uit de gyro (`gp`, yaw-verschil) zodra die antwoordt. Elke update gaat als bron `odometry` naar `setPose`. Het tabblad Navigatie toont bron en leeftijd.
3. **Zoek mijn positie** (knop bij de camera en in Navigatie): de nek gaat naar -60, -30, 0, 30, 60 graden (`m 0 <hoek>`); per hoek wacht het op twee nieuwe camerabeelden en vraagt `/api/markers/detect` met die nekhoek. Is er geen fix met kwaliteit >= 0,5 of >= 2 markers, dan draait het lijf 30 graden (`kvtL`, dan `kbalance`) en herhaalt het, tot 360 graden. De beste fix wordt de positie; de nek gaat terug naar 0. **Kijk 1x** is de oude eenmalige knop. Stop met de Stop-knop of Esc.
4. **Naar laadstation.**
   - *Plannen:* rooster van 2 cm uit de kaart (huisje, hok, obstakel, muren en hekken, en een blokje van 0,2 m om de dock), alles 0,13 m opgeblazen. A* van de huidige positie naar het aanrijpunt (dockpositie 0,35 m tegen de dockrichting in, of het veld `approach` van het dock), vereenvoudigd tot waypoints. Het pad staat cyaan gestippeld op de kaart.
   - *Rijden:* per waypoint eerst draaien (`kvtL`/`kvtR`, tolerantie 10 graden), dan `kwkF` in stukken van hoogstens 0,25 m, dan `kbalance`. Na elk stuk een marker-fix (1x kijken, anders met de nek; de nek gaat daarbij ook naar +-90). Is er meer dan 1,0 m gelopen zonder fix, dan volgt "Zoek mijn positie". Lukt dat niet: afbreken met een melding.
   - *Dokken:* bij het aanrijpunt draaien naar de dockrichting; dan korte stukken lopen met de dockmarker (label bevat "Dock", anders de marker nabij de dock) in het midden van het beeld (bijdraaien als hij meer dan 8% naast het midden staat). Klaar bij <= 3 cm van de dockpositie, of als de marker groter is dan verwacht op dockafstand. Dan `kbalance` en `d` en de melding "Gedockt" met de fout (en de fout ten opzichte van de echte simpositie als die bekend is).
   - *Afbreken:* Stop of Esc (stuurt `kbalance`), na 3 minuten dokken, na 10 minuten in totaal, of als de positie kwijt is.

Alleen deze commando's worden verstuurd: `kwkF`, `kbk`, `kvtL`, `kvtR`, `kbalance`, `d`, `m 0 <hoek>` en `gp`. Nooit `gc`, `gci`, `!` of kalibratie.

## Wat de simulatie ons leerde (standaard-hok)

- De bridge geeft in `/status` `map_pose` (echte positie) en `calibration` (`kwkF_m_s`, `kwkF_latency_s`, `kvtL_deg_s`, `kvtL_latency_s`). `nav.js` gebruikt die als standaard, ook de opstartvertraging (kwkF 0,2 s, kvtL 1,2 s): de robot beweegt pas na die vertraging.
- Een draai loopt na `kbalance` nog even door: na elke beweging leest `nav.js` de gyro tot de kijkrichting stilstaat.
- Een marker-fix met een enkele marker geeft een goede positie maar een slechte kijkrichting (tot 30 graden fout). Die kijkrichting wordt dus niet overgenomen; de gyro houdt de kijkrichting. Alleen een fix met 2 of meer markers corrigeert hem.
- Een fix van twee ver weg hangende markers (kwaliteit < 0,5) was tot 0,7 m fout. "Zoek mijn positie" stopt daarom pas bij kwaliteit >= 0,5 of >= 3 markers. Ligt de gevonden positie in een obstakel, dan wordt opnieuw gezocht.
- Een fix die verder springt dan de odometrie kan verklaren wordt genegeerd, tenzij een tweede fix het ermee eens is.
- Dokken: de navigatie stuurt naar een punt op de dockas (zijwaartse fout wordt rechtgetrokken), draait voor elke stap eerst de kijkrichting bij (> 5 graden), loopt stappen van hoogstens 10 cm en doet bij aankomst nog een controle-fix op de dockmarker. Het dockmarker is de marker op de dockas vóór de dock (id 0 in standaard-hok), niet een marker met "dock" in het label ernaast.
- Valt de robot om (pitch of roll > 60 graden volgens de gyro), dan stopt de navigatie met een melding.

## Sneller zoeken (nieuw)

"Zoek mijn positie" werkt nu zo (het stuk bij punt 3 hierboven is vervangen):

1. **Voorspelde blik.** Is er een positieschatting (marker, odometrie of handmatig), dan rekent `rankDirections()` uit de kaart uit welke markers zichtbaar moeten zijn (afstand 0,2-1,1 m, marker niet van achteren, niets ertussen) en kijkt de nek (of eerst het lijf, bij meer dan 60 graden) naar de richting met de meeste nabije markers. Hoogstens 2 richtingen; lukt dat niet, dan blind zoeken.
2. **Blind: 3 nekstanden** (-45, 0, 45 in plaats van 5), daarna **draaien met detectie**: het lijf draait ononderbroken naar links en `/api/markers/detect` wordt steeds opnieuw gevraagd (elk nieuw beeld, ~5 per seconde). De draai stopt bij de eerste goede fix. De fix is van een beeld dat al wat ouder is: de gyro-draai sinds het beeld (`turnAt`, 0,22 s terug) wordt erbij opgeteld. Na het stoppen volgt een controlebeeld (nek 0, anders nek +-30): dat moet binnen 15 cm en 25 graden met de draaifix overeenkomen. Klopt het niet, dan draait de robot door.
3. **Goede fix** = minstens 2 markers en kwaliteit >= 0,5 (of 3 markers en >= 0,3). Een blinde fix van 1 marker was in de sim 80 cm fout en telt dus niet meer mee.
4. **Korte stukken:** tijdens het rijden wordt de markercontrole overgeslagen bij een stuk korter dan 0,4 m als er sinds de laatste fix minder dan 0,4 m gelopen is (en de gyro werkt). Hoeken van de patrouille en het aanrijpunt krijgen altijd een fix.

Meting (sim, startpositie 0,96 / 0,34 / 90 graden, oude markerindeling; waarden zijn seconden tot de fix en fout t.o.v. `map_pose`):

| | tijd | fout |
|---|---|---|
| Oud (5 nekstanden, 30 graden stappen), 3 runs | 33,5 / 24,4 / 16,6 s (gem. 24,8) | 28,6 / 24,2 / 7,0 cm (gem. 19,9) |
| Nieuw, blind, 3 runs | 27,2 / 34,1 / 17,9 s (gem. 26,4) | 2,0 / 3,3 / 1,3 cm (gem. 2,2) |
| Nieuw, met ruwe schatting (12 cm en 15 graden ernaast), 3 runs | 21,2 / 37,4 / 28,3 s (gem. 29) | 1,7 / 1,8 / 5,3 cm (gem. 2,9) |

De winst zit vooral in de **nauwkeurigheid** (strenger criterium en controlebeeld), niet in de tijd: op dit startpunt staat de robot met zijn neus tegen het huisje en ziet hij pas na een draai van 60-90 graden twee markers, en de voorspelling vindt in de oude indeling geen nabije markers. Het controlebeeld kost 2-3 s. De meting is met de oude indeling van `standaard-hok` gedaan (de sim was nog niet herladen met de nieuwe markers). Een extra verbetering is niet gelukt: een fix zonder controlebeeld accepteren was sneller (11 s) maar had 34 graden kijkrichtingsfout.

## Patrouille

Tabblad Navigatie, blok Patrouille. De route wordt uit de kaart gemaakt (`patrolLoop()`): een rechthoek om het item `house` op `afstand` meter van de muren (standaard 0,30 m, instelbaar), begrensd binnen het hek min de robotstraal (0,13 m), met 4 hoeken en 4 tussenpunten, tegen de klok in. De route staat **groen** op de kaart (hoeken als vierkantjes, pijltjes voor de richting); het laadstationpad blijft cyaan. "Toon route" laat hem zien zonder te rijden.

- Instellingen: afstand tot het huisje (m), aantal rondes (0 = tot Stop), "Na de ronde naar laadstation".
- "Start patrouille" rijdt naar het dichtstbijzijnde punt en daarna rond. Elk punt wordt met dezelfde volger aangereden (A* naar het punt, stukken van hoogstens 0,25 m); op de hoeken wordt altijd een markerfix gedaan, op de tussenpunten alleen als de afstand sinds de laatste fix groter is dan 0,4 m. Is er 0,8 m gelopen zonder fix, dan volgt "Zoek mijn positie". Na elke ronde komt er een regel met de tijd, het aantal fixes en (sim) de fout t.o.v. de echte positie. Stop of Esc stopt meteen. De patrouille stopt na 8 minuten per ronde (+6 min) of 60 minuten bij "tot Stop".
- **Ga naar punt:** klik de knop, klik daarna een punt op de kaart (Esc annuleert); de volger plant en rijdt erheen en meldt de afwijking.

## Afstandssensor

`GET /api/camera/status` geeft `distance {cm, sensor, age_s}` (sim: `sim-tof`, ~10 Hz; echte robot nu SRF05, later ToF; zelfde veld). `nav.js` leest dat elke 250 ms. Ouder dan 0,5 s of `cm` leeg = "niet beschikbaar": alles werkt dan zonder sensor. Het blok Afstandssensor toont de waarde en waarvoor ze gebruikt wordt; het vinkje "Afstandssensor gebruiken" zet het gebruik uit.

- **Obstakelstop:** loopt de robot vooruit en geeft een verse meting minder dan 15 cm terwijl de kaart (stralen door het rooster, `expectedRange()`: muren, hekken, huisje, obstakels en de stopblok van het dock) niet minstens zo dichtbij iets verwacht, dan stopt hij, wacht 2 s en meet opnieuw. Is het weg: verder. Staat het er nog: eerst een markerfix (misschien klopt de positie niet); is de positie verkeerd gebleken, dan wordt opnieuw gepland, anders komt het obstakel (18 cm vierkant) op de kaart voor de planner. Lukt een route niet meer: melding "Obstakel".
- **Dokken:** de verwachte afstand tot de stopblok volgt uit de kaart (`DOCK_FRONT` 0,12 m voor het dockpunt, sensor 0,1 m voor het lijf uit `/api/settings` `distance.forward`). Wijkt de meting meer dan 3 cm af (en is ze minder dan 25 cm, anders kan het het hek achter het dock zijn), dan wordt de positie langs de dockas daarop gezet. Gedockt als de meting <= de verwachte dockafstand is of twee stappen lang niet meer afneemt.
- Aannames `[ONBEKEND]`: de stopblok van het echte dock (0,12 m) en de plaats van de sensor. In de sim staat de ToF 5,7 cm voor het lijfmidden terwijl de instelling 10 cm zegt: 4 cm verschil bij het dokken.

## Instellingen

Tabblad Navigatie, bewaard in de browser (`localStorage`, het platform kent er geen serverinstelling voor):

| Instelling | Standaard |
|---|---|
| Loopsnelheid (`walk_speed_mps`) | de simulatiekalibratie uit `/status` (`calibration`), anders 0,05 m/s |
| Draaisnelheid (`turn_rate_dps`) | de simulatiekalibratie, anders 30 graden/s |

Leeg laten = automatisch. De camerainstellingen (hoogte, `hfov`, `forward`) komen uit `/api/settings`.

## Aannames en onbekend voor de echte robot

- **Loopsnelheid en draaisnelheid** van de echte Bittle met `kwkF` en `kvtL`: `[ONBEKEND]`, te meten. 0,05 m/s en 30 graden/s zijn plaatsvervangers. In de simulatie draaide het lijf veel trager dan 30 graden/s; de gyro vangt dat op, zonder gyro niet.
- **Teken van de gyro-yaw:** de simulatie telt links draaien (`kvtL`) als +yaw. Voor de echte firmware is dat `[ONBEKEND]`; klopt het niet, dan loopt de kijkrichting de verkeerde kant op.
- **Doktafel:** de grootte van de dock (0,2 m) is een aanname; het aanrijpunt 0,35 m ervoor ook.
- **Markergrootte:** de dockmarker uit `markers-poc` is 5 cm: pas zichtbaar op ongeveer 0,5 m, en een fix daarvan heeft een slechte kijkrichting. Zo'n zwakke fix (kwaliteit < 0,3) gebruikt de navigatie alleen voor de positie; de kijkrichting blijft van de gyro.
- Een draai van het lijf is geen draai om de eigen as: de robot schuift daarbij enkele centimeters.
- De navigatie rijdt buiten de simulatie nog nooit getest op de echte robot.

## Lokalisatie en kop (sim-bevindingen, november 2026)

- Heading = gyro-yaw + offset. De offset komt alleen uit goede multi-markerfixes (mediaan van de laatste 3); een enkele marker verandert de heading niet. Ook stilstaand volgt de heading de gyro (de sim-draai loopt na een stop nog seconden door).
- Na elke nekbeweging naar 0 wacht nav.js 700 ms: een beeld terwijl de nek nog opzij kijkt, gelezen als nek 0, geeft een heading die ~38 graden fout is.
- De sim-camera wordt bij het opstarten op de platform-standaard gezet (hoogte 0.10, 0.10 naar voren, tilt 0). Een hoogtefout van 1.6 cm gaf 3.8 px fout op 1.4 m en liet de verkeerde van de twee IPPE-poses winnen.
- Meten: start een eigen bridge (andere poorten) en draai dev-tools/localisation_check.py (teleport + vergelijking met de ware positie).

## Patrouille tegen zijwaartse drift (sim-meting en aanpak, november 2026)

Gemeten in de sim (teleport, 6 s `kwkF`, map_pose ervoor en erna; scripts in `t3-ux-ui/lokaal/`): recht lopen geeft 1 tot 4 cm zijwaarts per gelopen meter en 0,25 m per burst van 5 s (geen afwijking in 6 bursts achter elkaar). Direct na een draai (kvtL/kvtR) wiebelt de kop in de eerstvolgende burst nog 3 tot 7 graden (de gyro ziet dat). Echte robots: **[ONBEKEND]**, meten.

Wat nav.js nu doet (robotonafhankelijk):

- **Onzekerheid:** zijwaartse onzekerheid = 1 cm + gelopen afstand sinds de laatste fix x `Drift (cm per m)` (instelling, standaard 8 cm/m voor de sim: 1 tot 4 cm gemeten lichaamsdrift plus een kopschatting die ~5 graden mis kan zitten; echte robot [ONBEKEND]). Boven 6 cm volgt een markerfix; vlak voor een stuk door een smalle gang al boven 4 cm. "Kwijt" (blind zoeken) pas bij ~15 cm onzekerheid.
- **Korte bursts en richten:** bursts van hoogstens 0,25 m; na elke burst wordt vanuit de HUIDIGE positie opnieuw gericht (pure pursuit op een punt 0,30 m vooruit op het geplande stuk; bijsturen vanaf 6 graden). Een afgedwongen fix (hoek) wordt pas na de laatste burst van het stuk gedaan.
- **Voorspelde blik:** de goedkope fix kijkt eerst stilstaand met de nek naar markers die de kaart dichtbij verwacht (hoogstens 1,2 m, onder 50 graden gezien), en niet nog eens naar dezelfde hoeken. Een goede enkele marker mag de odometrie overrulen binnen 2,5 x de onzekerheid (minstens 10 cm), alleen positie.
- **Gangen centreren:** `patrolLoop()` legt de lus in het midden van elke gang tussen huisje en hek die smaller is dan 2 x (afstand + robotstraal) of dan 1,2 m (zodat de markers van beide muren binnen bereik blijven). Punten in zo'n gang krijgen `narrow`.

Open (laatste sim-test, 2 rondes met dock): geen ronde afgemaakt. Het zuidoosten en oosten van standaard-hok zijn markerarm (hek-markers 0,8 m ver of te schuin); daar zijn fixes zeldzaam en wordt de robot soms 25 tot 40 cm van de route verloren. Ideeen: markers op de oostkant van het huisje en dichter bij de oostelijke route, of een afstandssensor-correctie langs de muur. Een ronde duurt nu ~4 min per twee waypoints (draaien duurt lang): de limiet van 8 min per ronde is te krap.
