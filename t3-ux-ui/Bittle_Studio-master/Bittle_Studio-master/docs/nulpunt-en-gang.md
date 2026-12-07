# Nulpunt en gang (Nulpunt-tab en import in de Gang-maker)

Gebouwd op branch `ux/platform-integratie`. Code: `app/web/platform/nulpunt.js`, `translation.js`, `gait.js`, `robot.js`.

> **ROOD, lees dit eerst.** De firmware doet bij het opstarten automatisch `rest` en beweegt dan naar een rust-houding. Heeft de robot een andere nulstand (bv. "plat gestrekt"), dan beweegt hij bij elke herstart naar een verkeerde houding: botsingsrisico voor poten en servo's, zolang de firmware niet is aangepast. Ook een kale `d` en `kbalance` bewegen eerst naar een firmwarehouding. Bron: OpenCatEsp32-broncode (publiek), niet door ons op de robot getest.

## Regels
- Alleen een **mens** doorloopt de wizard. Elk commando gaat pas na een klik en een bevestiging. Een AI stuurt nooit iets naar de robot.
- Kalibratiecommando's komen uit `shared/bronnen/petoi-docs/calibrate-joints-arduino-ide.md`: `c` (alle servo's naar 0), `c<index> <offset>` (bv. `c8 6`), `s` (opslaan). Indices: nek 0, schouders 8-11 (LV8 RV9 RA10 LA11), knieen 12-15.

## 1. Poten-keyframes importeren (Gang-maker)
1. Maak keyframes in `dev-tools/poten-keyframes.html` en klik Download (of Kopieer).
2. Gang-maker > **Importeer uit Poten-keyframes (JSON)** (bestand) of plak de tekst en klik **Importeer geplakte JSON**. Er komt een nieuwe variant bij, gemerkt "HTML-conventie".
3. De fase komt uit de duur: frame i wordt bereikt na de som van de duren t/m i, de fase is dat moment (gerekend vanaf het eerste frame) als percentage van de hele cyclus. De cyclusduur van de import wordt gebruikt voor de 3D-preview.
4. **Voorbeeld F: Golf overlappend** is ingebouwd (16 keyframes van 0,1 s). Bron: voorbeeld F van die tool (`EXLIST` id `ripple`, functie `genDyn`, parameters n 16, duur 0,1, zwaaifase 40%, faseverschil 25% in de volgorde LA, LV, RA, RV, `dyn {H 100, c 50, amp 20, lift 20}`), uitgevoerd met de standaardmaten van de tool (bovenpoot 95 mm, onderbeen 55 mm, grenzen +-200). De tool verkleint het voorbeeld zelf tot schouderzwaai +-9,4 graden, zwaaivoet 10 mm, lichaamshoogte 105 mm. Niet getest op een echte robot.
5. De vlag "teken omkeren" (`inverted`) van de tool draait alleen de tekening; bij import wordt de meetkundige hoek overgenomen (teken x opgeslagen hoek), de grenzen (`limits`) worden meegedraaid.

## 2. Hoekconventies
- **HTML-tool**: 0 = bovenpoot recht omlaag, onderbeen haaks naar voren; positief = voet naar voren, links en rechts gelijk.
- **3D-robot (URDF)**: dezelfde nulstand (nagerekend uit `bittle-headless.urdf`: bovenpoot omlaag; het zwaartepunt van het onderbeen ligt naar voren), maar de gewrichtsas van de linkerpoten wijst tegengesteld aan die van de rechterpoten: positief op links = negatief in de HTML-conventie. In de code: `TWIN_SIGN` in `translation.js`, gebruikt door `poseToTwin` / `poseFromTwin` in `gait.js`. De preview toont dus altijd de 3D-conventie.
- **Robothoek** = wat de robot krijgt (OpenCat-servohoek): `robothoek = teken x HTML-hoek + offset` (tabel "Vertaling naar robothoeken" in de Gang-maker). Standaard identiteit en **niet bevestigd** (⚠️). Varianten die je zelf met de schuiven opneemt (3D-conventie) gaan nog via het motorplan (tab Motoren); alleen HTML-varianten gebruiken de tabel.
- Het Studio-motorplan (`default_servo`: rechts -1) impliceert t.o.v. de HTML-hoek een teken van -1 voor alle gewrichten. Niet bevestigd op de robot.

## 3. Klem op grenzen
Alles wat naar de robot gaat (live I-pakketten en K-upload) gaat eerst door de vertaling en dan door de klem: firmware-hoekgrenzen van de Bittle (stil geklemd, compile-time; OpenCatEsp32 src): servo 8-9 tussen -200 en 80, servo 10-15 tussen -80 en 200, logische graden t.o.v. de Petoi-nulstand, en het bytebereik van een I-pakket (+-125). Met het vinkje "Klem ook op de limieten van de 3D-robot" geldt de strengste van de twee (standaard aan). De Gang-maker meldt per gewricht wat afgekapt wordt, ook voor de 3D-preview. Let op: voorbeeld F heeft kniehoeken rond -180 (HTML-conventie) en past niet binnen de limieten van het stock-model; de preview klemt dan. De werkelijke grenzen van de nieuwe poten zijn [ONBEKEND].

## 4. Nulpunt-wizard (tab Nulpunt)
0. **Voorwaarden**: robot vrij van de grond of plat op tafel, batterij, iemand houdt hem vast, noodstop = knop **Servo's uit zonder beweging** (`d 8` t/m `d 15` en `d 0`; kale `d` en `kbalance` bewegen eerst naar een firmwarehouding). Rode waarschuwing over `rest` bij het opstarten.
1. **Nul-definitie**: Petoi-standaard (volgens de Petoi-docs loodrecht: bovenpoot loodrecht op het lijf, onderbeen loodrecht op de bovenpoot; de richting van het onderbeen staat niet in de tekst) of plat gestrekt (voorpoten naar voren, achterpoten naar achteren). Met zijaanzicht-schets.
2. **Kalibratiestand (`c`)**: alle servo's draaien naar 0. Bij plat gestrekt zet je de poten (zonder middenschroef) zo op de servo-as dat ze plat liggen; mechanisch, een tand (14,4 graden) per keer, de servo-as zelf niet draaien.
3. **Offsets**: per gewricht 8-15 knoppen - en + (1 graad, hele getallen) die `c<index> <offset>` sturen. De getallen worden lokaal bijgehouden; stuurt de robot na `c` zijn kalibratietabel terug, dan wordt die gelezen (opmaak [ONBEKEND], dus tolerant gelezen). Waarschuwing bij |offset| > 9: poot een tand verzetten (Petoi-docs).
4. **Opslaan (`s`)**; zonder `s` zijn de offsets weg bij het verlaten van de kalibratiestand.
5. **Controle**: **Zet alle gewrichten op 0** via I-pakketten (geen firmwarehouding) en het vinkje "poten staan zoals gekozen". Of de firmware I-pakketten direct na de kalibratiestand accepteert is [ONBEKEND].
6. **Vertaling invullen**: de knop vult offsets voor de gekozen nul. Plat gestrekt in HTML-hoeken: schouder voor +90, schouder achter -90, knie -90 (bovenpoot horizontaal, onderbeen in het verlengde); met teken +1 geeft dat offset -90 (schouder voor), +90 (schouder achter) en +90 (knieen). Het teken blijft +1 met ⚠️. Per gewricht **Test +10 graden** (kort naar HTML +10 en terug naar 0; schouder: voet naar voren, knie: onderbeen omhoog), dan **Klopt** of **Draait verkeerd, teken omkeren** (bij plat gestrekt wordt de offset opnieuw berekend). Pas als alle 8 getest zijn kun je de vertaling bevestigen; dan verdwijnt de ⚠️ in de Gang-maker.
7. **Logregel kopiëren** zoals in Robottest.

## 5. Extra knoppen
- **Servo's uit zonder beweging** (Nulpunt, Gang-maker, Robottest): `d 8` ... `d 15`, `d 0`. De firmware kent `d <index>` (comment in OpenCat.h); de exacte syntax met of zonder spatie is [ONBEKEND], hier met spatie. De bestaande Stop blijft ongemoeid; in de wizard staat een waarschuwing als "plat gestrekt" gekozen is.
- **Gyro-balans omschakelen (g)** (Gang-maker): de firmware heeft een gyro-balans (standaard aan) die ook bij I-streaming een correctie optelt. `g` wisselt hem, na een herstart staat hij weer aan, `c` en `d` zetten hem uit. De toestand is niet uit te lezen [ONBEKEND]: test met de robot op tafel.

## Wat nog [ONBEKEND] is
- De echte servorichting (teken) per gewricht en of onze offsets kloppen: pas na de test per gewricht.
- De grenzen van de nieuwe poten, en of knie-nul in de 3D-robot (URDF) overeenkomt met de echte robot.
- Of firmwarehoudingen (`rest`, `balance`, `d`, `kbalance`) botsen met een nieuwe nulstand, en of de firmware dan aangepast moet worden.
- De syntax van `d <index>`, de opmaak van de kalibratietabel, en het gedrag van `g`.

## Opslaan
De vertaaltabel staat in `localStorage` (`bittle-platform.vertaling`) en in het export-bestand en de opgeslagen gang-set (`vertaling`; een bevestiging wordt nooit uit een bestand overgenomen). De wizard bewaart zijn stand in `bittle-platform.nulpunt`.
