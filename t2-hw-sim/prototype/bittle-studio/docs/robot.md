# De robot

Petoi **Bittle X** met **BiBoard V1** en de standaard firmware **OpenCatEsp32** (niet flashen vanuit deze app). De pagina praat er rechtstreeks mee vanuit de browser; de server doet niets met de robot.

## Verbinden

- **Bluetooth**: Web Bluetooth, Nordic UART Service, pakketten van hoogstens 20 bytes. Alleen in Chrome of Edge, op de computer zelf.
- **USB**: Web Serial, 115200 baud.
- **Test**: geen hardware; wat zou vertrekken, staat in het Logboek, en gyro/batterij geven verzonnen getallen.

Code: `app/web/lib/link.js` (ongewijzigd uit het teamplatform, `t3-ux-ui/.../app/web/bittle-link/link.js`). Bij het verbinden stuurt `link.js` `gb` (gyro-balans van de firmware uit).

## Hoeken: team-nul

Alle hoeken in deze app zijn **robothoeken** (beslissing D009, kalibratie 2026-11-30 in de teamrepo):

- 0 = bovenpoot en onderbeen gestrekt recht omlaag (onderbeen aan de buitenkant).
- Schouder **+** = voet naar achter. Knie **+** = onderbeen naar voor.
- Ze gaan zonder omrekening naar de servo's; de nulpunt-offsets staan op de robot zelf (opgeslagen met `s`).
- Servonummers: LV schouder 8, RV 9, RA 10, LA 11; knieën 12-15 in dezelfde volgorde (`app/web/robot.js`, `SERVO`).
- **Servo-graden** (tabblad Kalibreren): 0..270, de hele slag van de P1S-servo (500..2500 µs). Zo rekent de firmware (OpenCatEsp32, `OpenCat.h` / `espServo.h` / `motion.h`): **servo-graden = 135 + richting × (middleShift + kalibratie + robothoek)**. Per servo staan `middleShift` en richting vast in de firmware (Bittle: `MIDDLE_SHIFT` en `DIRECTION` bovenaan `kalibratie.js`); de **kalibratie** (één byte, −128..127) staat op de robot (`c`, `s`). Het **nulpunt** van een gewricht (robothoek 0) ligt dus op 135 + richting × (middleShift + kalibratie) servo-graden, en dat is niet 135.
- Wat in één I- of K-pakket past: robothoek −128..127. Kalibreren stuurt een grotere hoek als tekst (`i servo hoek`). De standaardfirmware houdt hoeken tegen met eigen grenzen (`angleLimit`, bv. schouders −200..80); de Studio-firmware niet (`docs/firmware.md`).
- Grenzen voor wandelpatronen (`gangen.js`, `GANG_BOUNDS`): per gewricht de **gemeten uitersten** uit Kalibreren (omgerekend naar robothoeken); zolang een gewricht niet gemeten is de standaard: voorschouders −120..75°, achterschouders −75..120°, knieën −75..120°.

De 3D-robot (`twin.js`, model `robot-models/bittle/legs/bittle-try2.urdf`) heeft een andere nul; `gangen.js` rekent om met `robotToTwin` (formule uit `translation.js` van het teamplatform).

## Welke commando's de app stuurt

| Commando | Wanneer |
|---|---|
| `K` (binair, gang met positieve periode) + `T` | **Speel af op robot**, Firmware-gang: de gang als eigen gang van de firmware, die hem zelf in een lus speelt (`docs/gangen.md`) |
| `kbalance`, dan `I` (binair, 8 servo's per stand) | **Speel af op robot**, Live vanuit Studio: elke stand op zijn moment, in een lus tot Stop; ook de nek bij een nek-scan (servo 0) |
| `kbalance` | **Stop** (knop, ■ in Besturen, Esc) |
| `kbalance` (eerste keer, of na rust `d` / opnieuw verbinden), dan `I` (alle 9 servo's) | **Nulpositie** (tabblad Studio, onder de 3D-robot: alle servo's naar 135), tabblad **Kalibreren**, en **Test deze stand** in de keyframe-editor |
| `f` + `j` | **Lees hoeken van de robot** (Kalibreren); de servo's zijn daarbij even slap |
| `i servo hoek` | Kalibreren, voor een hoek die niet in één byte past |
| `c` | **Lees nulpunten van de robot** (Kalibreren): naar de kalibratiestand, de robot meldt zijn kalibratie |
| `c servo kalibratie` per gewricht, dan `s` | **Bewaar nulpunten op de robot** (Kalibreren) |
| `gB` / `gb` / `gP` | **Gyro** in de bovenbalk (zie hieronder), ook **Basis → Gyro aan / uit** |
| `XAc` / `XAd` | **Basis → Spraak aan / uit** (spraakmodule: reageren en antwoorden aan / uit) |
| `XB` / `Xb` | **Basis → Aanraking aan / uit** (aanraken op de rug) |
| `z` (tot het antwoord `Z` = aan of `z` = uit klopt) | **Basis → Willekeurig gedrag aan / uit** |
| `gb` | bij het verbinden (door `link.js`) |

Een andere richting (▲ ▼ ◀ ▶ of W S A D) stuurt bij een firmware-gang een nieuwe `K` + `T`; bij Live verandert alleen wat er gestreamd wordt.

Nooit: `!` (alles terug naar nieuw), `gc`/`gci`, firmware flashen vanuit de app. Kalibratie (`c`, `s`) wel, alleen vanuit Kalibreren (beslissing Arno, 2026-12-14: het is onze robot en de nul moet de onze zijn).

## Nulpositie en het tabblad Kalibreren (`app/web/kalibratie.js`)

- **Nulpositie** (knop onder de 3D-robot in het tabblad Studio, en in Kalibreren): elk gewricht naar zijn nulpunt (robothoek 0). De Studio-firmware gaat bij het aanzetten naar dezelfde stand (`docs/firmware.md`).
- **Kalibreren** (tabblad, adres `#kalibratie`): elke servo (nek + 8 poot-servo's) in **echte servo-graden 0..270**, zonder grenzen van de app. Typ een hoek en druk Enter, of gebruik − / + (stap 1, 2, 5 of 10°). Onder elke hoek de robothoek (t.o.v. de nul) die de robot krijgt. Met **meteen sturen** gaat elke wijziging direct naar de robot; anders met **Stuur naar de robot**.
- **Nulpunten**: **Lees nulpunten van de robot** (`c`: de robot gaat naar zijn kalibratiestand en meldt zijn kalibratie; daaruit volgen de nulpunten). Zet een gewricht waar zijn nul moet zijn (poten gestrekt recht omlaag), klik **nul = hier**, en na de andere gewrichten **Bewaar nulpunten op de robot**: per gewricht `c servo kalibratie`, dan `s`. De robot onthoudt ze; de Studio ook (`data/instellingen.json`, `nulpunten`). **→ nul** zet één gewricht op zijn nulpunt. Een nulpunt moet een kalibratie van −128..127 geven, anders weigert de pagina het.
- **Tekening van alle poten**: links LV + LA, rechts RV + RA, met de robothoeken van de tabel. Sleep een **knie** om de schouder te draaien, een **voet** om de knie te draaien. Gestreepte lijnen = de vastgelegde uitersten.
- **Echte uitersten**: breng een gewricht tot waar het echt stopt en klik **⇤ min** of **max ⇥** (✕ wist ze). Bewaard in `data/instellingen.json` (`grenzen`, servo-graden); omgerekend naar robothoeken zijn het de grenzen in **Wandelpatroon maken** en bij het afspelen.
- **Lees hoeken van de robot** (`f` + `j`) vult de kolom "robot meldt" (servo-graden); **Neem gelezen hoeken over** zet ze in de tabel. De servo's zijn bij het lezen even slap.
- De eerste keer vraagt de pagina of de robot veilig staat; daarna (en na rust of opnieuw verbinden) eerst `kbalance` (`robot.js`, `ready`).
- Data van vóór 2026-12-14 15:45 (uitersten gemeten met "135 = nul") kloppen niet meer: opnieuw meten.

## Basisfuncties (`app/web/basis.js`)

In de bovenbalk, groep **Basis**: per functie **aan** en **uit**. De knop van wat het laatst gestuurd is, licht op.

| Functie | aan | uit | Opmerking |
|---|---|---|---|
| Gyro | `gB` (firmware-balans) | `gb` | dezelfde keuze als de gyro-lijst ernaast; staat die op Studio-correctie, dan staat er "Gyro (Studio)" |
| Spraak | `XAc` | `XAd` | spraakmodule van de Bittle X (Petoi-handleiding, voice command module) |
| Aanraking | `XB` | `Xb` | aanraken op de rug (Petoi-handleiding, Bittle X V2). `[ONBEKEND]` of deze Bittle X (BiBoard V1) het heeft: kijk in het Logboek wat de robot antwoordt |
| Willekeurig gedrag | `z` tot `Z` | `z` tot `z` | de firmware kent alleen omschakelen; `link.js` stuurt `z` tot het antwoord klopt. Zet het uit bij kalibreren en wandelpatronen testen |

De robot meldt niet of spraak en aanraking aan staan: na verbinden staat er "?" tot je één keer aan of uit kiest. Na een herstart van de robot kan hij weer zijn eigen standaard hebben.

## Gyro (`app/web/gyro.js`)

Keuzelijst in de bovenbalk; de keuze blijft bewaard en wordt bij het verbinden opnieuw toegepast.

| Stand | Wat er gebeurt |
|---|---|
| **Gyro uit** | `gb`: de firmware corrigeert niet. |
| **Gyro: firmware-balans** | `gB`, en die blijft aan, ook stilstaand en na Stop: op een schuin vlak of een hoger voorwerp past de BiBoard zelf de poten aan, ook tijdens een firmware-gang. `gP` laat de kanteling zien. |
| **Gyro: Studio-correctie (Live)** | `gb` en `gP`: de Studio leest de kanteling (ongeveer 5 keer per seconde volgens het team, `[ONBEKEND]` op deze robot: de bovenbalk toont het gemeten aantal) en past de gestreamde gang aan: kantelt de robot, dan worden de poten aan de hoge kant geleidelijk korter tot hij recht staat; helt hij meer dan 6° voor- of achterover, dan zet hij zijn voeten die kant op om een val op te vangen. Werkt alleen bij **Live vanuit Studio**. |

De bovenbalk toont "neus omlaag/omhoog" en "links/rechts omlaag". `[ONBEKEND]`: welk teken van pitch en roll op deze robot "neus omlaag" en "links omlaag" is. Kantel de robot met de hand: klopt de tekst niet, druk dan op ⇄ (voor/achter of links/rechts) om het om te draaien.

Grenzen die we tegenkwamen (berekend, 2026-12-10): E1 en E2 staan met bijna gestrekte poten (140 mm van hoogstens 150 mm) en de voorknieën zitten al tegen −75°. Langer maken kan dus niet, en de voorpoten korter maken ook niet; alleen de achterpoten kunnen corrigeren. Een correctie die niet past, wordt verkleind tot wat wel past. Voor een gang die zich beter laat corrigeren: lagere lichaamshoogte (bv. 125-130 mm), te maken in de keyframe-editor.

De sterkte van de Studio-correctie (`LEVEL_GAIN`, `CATCH_FROM`, ... bovenaan `gyro.js`) is gekozen, niet gemeten: `[ONBEKEND]`, af te stellen op de robot. **Eerst op een standaard testen.** `[ONBEKEND]` ook: hoe de firmware-balans werkt met de Try 2-poten en team-nul (gemaakt voor de standaardpoten). Een eigen gyro-reflex in de firmware (`t1-elektronica/prototype/gyro-reflex/` in de teamrepo) is een latere stap, na overleg met Jolan.
