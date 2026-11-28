# Navigatie in het Bittle Platform

Code: `app/web/platform/nav.js` (plan en rijden), `pose.js` (gedeelde positie), `markers.js` (markers kijken), `map.js` (tekenen).

## Hoe het werkt

1. **Positie (`pose.js`).** Het platform houdt één schatting bij van waar de robot staat (meter, graden tegen de klok in vanaf +x, kaartframe). De bron is `marker` (een marker-fix), `odometry` (rekenen tijdens het lopen) of `manual` (de gebruiker zet de robot met het Robot-gereedschap of "Gebruik als robotpositie"). De kaart tekent de schatting als gevulde robot met een spoor. Alleen bij Simulatie komt daar de echte simpositie bij (gestippeld, label "sim") als "Toon echte sim-positie" aanstaat; `nav.js` leest die elke 0,5 s uit `http://127.0.0.1:8791/status` (`map_pose`). Ontbreekt `map_pose`, dan is er geen vergelijking.
2. **Odometrie.** Tijdens lopen of draaien telt `nav.js` de positie op uit loopsnelheid en draaisnelheid, en neemt de kijkrichting uit de gyro (`gp`, yaw-verschil) zodra die antwoordt. Elke update gaat als bron `odometry` naar `setPose`. Het tabblad Navigatie toont bron en leeftijd.
3. **Zoek mijn positie** (knop bij de camera en in Navigatie): de nek gaat naar -60, -30, 0, 30, 60 graden (`m 0 <hoek>`); per hoek wacht het op twee nieuwe camerabeelden en vraagt `/api/markers/detect` met die nekhoek. Is er geen fix met kwaliteit >= 0,5 of >= 2 markers, dan draait het lijf 30 graden (`kvtL`, dan `kbalance`) en herhaalt het, tot 360 graden. De beste fix wordt de positie; de nek gaat terug naar 0. **Kijk 1x** is de oude eenmalige knop. Stop met de Stop-knop of Esc.
4. **Naar laadstation.**
   - *Plannen:* rooster van 2 cm uit de kaart (huisje, hok, obstakel, muren en hekken, en een blokje van 0,2 m om de dock), alles 0,13 m opgeblazen. A* van de huidige positie naar het aanrijpunt (dockpositie 0,35 m tegen de dockrichting in, of het veld `approach` van het dock), vereenvoudigd tot waypoints. Het pad staat cyaan gestippeld op de kaart.
   - *Rijden:* per waypoint eerst draaien (`kvtL`/`kvtR`, tolerantie 10 graden), dan `kwkF` in stukken van hoogstens 0,6 m, dan `kbalance`. Na elk stuk een marker-fix (1x kijken, anders met de nek; de nek gaat daarbij ook naar +-90). Is er meer dan 1,0 m gelopen zonder fix, dan volgt "Zoek mijn positie". Lukt dat niet: afbreken met een melding.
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
