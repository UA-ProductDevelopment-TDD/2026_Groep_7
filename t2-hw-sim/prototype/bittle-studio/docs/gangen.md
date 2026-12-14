# Gangen (wandelpatronen)

## Hoe een gang gemaakt wordt

Een gang is geen lijst hoeken, maar wat de hoeken maakt. Er zijn twee soorten: een **recept** (zoals E1 en E2) en **keyframes** (zelf gemaakt, zie verder). Allebei geven ze per stand een voetpositie per poot; een kleine inverse kinematica maakt daar hoeken van, en onderweg komt erbij hoe er nu gestuurd wordt (richting, bocht, gyro-correctie).

Een recept is de instellingen van een voetbaan-generator. Die generator komt uit de Gang-maker van het team (`t3-ux-ui/.../app/web/platform/gait.js` op `main`, functie `builtinGaitVariant`, 2026-12-07) en staat in `app/web/gangen.js` (`recipePath`):

- Elke voet volgt per cyclus een **steun**-stuk (recht naar achter over de grond, een fractie `duty` van de cyclus) en een **zwaai**-stuk (een boog door de lucht terug naar voor, `lift` hoog).
- Een kleine inverse kinematica (bovenpoot 95 mm, onderbeen 55 mm) maakt van elke voetpositie de schouder- en kniehoek, in robothoeken (team-nul, `docs/robot.md`).
- `order` zegt wanneer elke poot aan de beurt is (fase 0..1 van de cyclus); zo krijg je een draf, een golf of diagonale paren.
- Elke hoek moet binnen de grenzen blijven; anders weigert de generator de gang met een melding. Eén afwijking op de generator van het team: tot 1° over een grens wordt op de grens gezet (E1 raakt de kniegrens −75° precies; bij een ander aantal standen kwam hij er 0,1–0,2° over en werd hij geweigerd).

## Afspelen en instellen

**Speel af op robot** kan op twee manieren (keuzelijst naast de knop, `app/web/robot.js`):

| Manier | Wat er gebeurt | Goed om te weten |
|---|---|---|
| **Firmware-gang (K)** (standaard) | De standen gaan één keer naar de robot als de eigen gang-skill van de firmware: `K` met positieve periode (4 kopbytes: aantal standen, 0, 0, 1; dan per stand 8 hoeken voor servo 8–15), daarna `T`. De BiBoard speelt hem zelf in een lus. | Volgens de broncode van OpenCatEsp32 (`skill.h`, gelezen 2026-12-10) loopt zo'n gang door zonder pauze. Hoe snel de firmware een stand afspeelt, kiest hij zelf: `[ONBEKEND]`, meten. Meer standen per cyclus = trager. Na een schuifje opnieuw **Speel af**. |
| **Live vanuit Studio (I)** | Eerst `kbalance` (zet de servo's aan; een `I`-pakket doet dat niet na rust), na 1 s stuurt de Studio elke stand als `I`-pakket op zijn moment, in een lus tot Stop. Schuifjes werken meteen. | Is de verbinding te traag, dan slaat de Studio standen over en meldt dat. Via Bluetooth kan de firmware pakketten die te snel komen samenplakken (`bleUart.h`); het team gebruikt hiervoor ongeveer 4 frames/s. Eerst laag testen. |

Waarom niet meer de vorige `K`: die had een negatieve periode, zodat de firmware hem als "gedrag" speelde; de robot pauzeerde dan na elke cyclus (gezien op de robot, 2026-12-10). De eerste versie van live afspelen (2026-12-10) deed op de robot niets; vermoedelijke oorzaken: servo's uit na rust, en pakketten aan 25 per seconde via Bluetooth.

De schuifjes werken meteen op de 3D-robot (en live ook op de robot):

| Schuifje | Wat het verandert |
|---|---|
| Tempo | duur van een cyclus (`cycleSeconds`), 0,3–3 s |
| Frame rate | standen per seconde (`fps`), 5–40. Tempo × frame rate = aantal standen per cyclus (`frames`, 8–120). |
| Optillen voor / achter | zwaaihoogte van de voorpoten (`lift`) en de achterpoten (`liftR`) |
| Pas | lengte van de pas (`stride`) |

Kan een instelling niet (een hoek buiten de grenzen), dan staat er een melding en loopt de robot verder met de laatste instelling die wel kon. **Bewaar als nieuwe gang** maakt er een nieuw bestand van in `data/gangen/` (E1 en E2 blijven zoals ze zijn); **Terug naar origineel** zet de schuifjes terug.

Grenzen die we tegenkwamen (berekend, 2026-12-10): de voorknieën van E1/E2 plooien naar achter (`kFront` −1) en mogen niet voorbij −75°. Daardoor kan een voorvoet maar ongeveer 15 mm (E1) of 23 mm (E2) omhoog en is de pas hoogstens ongeveer 58 mm (E1) of 46 mm (E2). De achterpoten plooien naar voor en kunnen tot 50 mm omhoog.

Eigen gangen (niet E1/E2) hebben ook **Bewaar** (overschrijven) en **Wis gang**.

## Besturen

Onder de keuze voor afspelen staat een stuurkruis: ▲ vooruit, ▼ achteruit, ◀ links, ▶ rechts, ■ stop (ook de toetsen W, S, A, D en Esc). Wat elke richting doet met de gang:

| Richting | Wat er verandert |
|---|---|
| Vooruit | de gang zoals hij is |
| Achteruit | dezelfde beweging achterstevoren (de voeten schuiven op de grond naar voor) |
| Links / rechts | de pas van de poten aan de binnenkant van de bocht wordt korter. Het schuifje **Bocht** zegt hoeveel: bij 0,5 staan de binnenpoten ter plaatse, bij 1 stappen ze achteruit (draaien ter plaatse). |

- Zonder robot: alleen de 3D-robot laat het zien.
- **Firmware-gang**: elke andere richting stuurt de gang opnieuw (`K` + `T`). De eerste keer vraagt de pagina of de robot klaarstaat.
- **Live**: de nieuwe standen gaan meteen mee in de stroom.

`[ONBEKEND]`: hoe goed de robot zo echt draait (gladde vloer, Try 2-poten). Een bocht met korte binnenpoten is het eenvoudigste dat werkt met elke gang. Draait hij te weinig, zet dan **Bocht** hoger.

## Keyframes: een gang met de hand maken

Een keyframe-gang heeft geen recept, maar per poot een paar **voetposities op een moment van de cyclus** (bv. begin van de steun, einde van de steun, top van de zwaai). De pagina verbindt ze vloeiend (een gesloten Catmull-Rom-kromme, `keyframePath` in `gangen.js`):

- tussen twee keyframes **op de grond** (hoogte 0) schuift de voet recht over de grond;
- een voet gaat nooit onder de grond.

De editor heeft een eigen tabblad, **Wandelpatroon maken** (naast **Studio**, bovenaan de pagina; adres `#keyframes`). Links de editor, rechts de 3D-robot, die de afspeelkop volgt. Bovenaan de editor: welke gang, tempo en frame rate, **Terug naar origineel**, **Bewaar** en **Bewaar als nieuwe gang**. Kies je daar een recept (E1, E2), dan wordt het eerst omgezet naar keyframes. **← Terug naar Studio** of het tabblad Studio brengt je terug.

Zo begin je:
1. Open het tabblad **Wandelpatroon maken**, of kies in Studio een gang en klik **Maak keyframe-gang hiervan**: elke poot krijgt 3 keyframes uit het recept. De zwaai is daarna wat ronder; dat geeft in een stand tot ongeveer 7° verschil met het recept, op de grond is hij gelijk.
2. Of kies een eigen keyframe-gang en klik **Bewerk keyframes**.

In de editor (`app/web/keyframes.js`) zie je de robot **van opzij**, in de houding van het moment waar de afspeelkop staat. De poten zijn getekend zoals de robot ze krijgt: bovenpoot, knie, onderbeen (dezelfde inverse kinematica als voor de robot, `legAt` in `gangen.js`). De afstand tussen voor- en achterschouder in de tekening (104 mm) komt uit het 3D-model (`bittle-try2.urdf`).

| Wat | Hoe |
|---|---|
| Zijaanzicht wisselen | **Linkerkant (LV + LA)** of **Rechterkant (RV + RA)**. De poten aan die kant staan vooraan en kun je verslepen; de andere kant staat vaag erachter (uit te zetten). Van links kijkt de kop naar links, van rechts naar rechts. |
| Elke poot om de beurt | het vak **Elke poot om de beurt**: kies de volgorde (standaard LV → RA → RV → LA), pas, optillen voor/achter, tijd per beurt en rust ertussen (standaard 10 %: speling, zodat een beurt wat langer kan zonder in de volgende te lopen), en klik **Maak: elke poot om de beurt**. Elke poot krijgt een eigen kwart van de cyclus om te stappen (optillen achteraan, top in het midden, neerzetten vooraan); de andere voeten blijven op de grond en schuiven langzaam naar achter. Het tempo wordt 4 × de tijd per beurt. Zet **Poot voor poot bewaken** aan. Vervangt de keyframes van alle poten (Ctrl+Z zet ze terug). |
| Uittesten op de robot | het vak **Uittesten op de robot** onder de afspeelknoppen. **▶ Test deze stand** (of toets **T**) stuurt de stand van de afspeelkop als één I-pakket naar de robot. De eerste keer vraagt de pagina of de robot klaarstaat; na rust (`d`) of opnieuw verbinden eerst `kbalance` (servo's aan). Een stand met een poot buiten bereik of een hoek buiten de grenzen gaat niet. **robot volgt mee**: de robot neemt elke stand aan terwijl je sleept of de afspeelkop verschuift (hoogstens ~7 per seconde). In het tabblad Wandelpatroon maken laten W A S D de robot niet lopen. |
| Opname | met **● neem op** aan komt elke geteste stand in de opname (hoogstens 12; zonder robot wordt hij alleen opgenomen en in 3D getoond). Klik een stand om hem opnieuw te sturen, ✕ om hem te wissen. **▶ Speel opname af**: de standen na elkaar, **tijd per stand** uit elkaar, op de robot en in 3D (Stop = rode knop of Esc). **Maak gang van opname**: elke stand wordt een moment voor elke poot (gelijk verdeeld over de cyclus, tempo = aantal × tijd per stand; de pagina maakt er een vloeiende baan van) en wordt bewaard als nieuwe gang (naam kiezen; Annuleren = alleen in de editor, Ctrl+Z zet de keyframes terug). De opname zelf wordt niet bewaard. |
| Poot voor poot bewaken | vinkje onder de tijdlijn. Aan: een wijziging waardoor twee voeten tegelijk in de lucht zijn (langer dan nu) gaat niet door, met een melding. Een optil- of neerzetpunt dat je omhoog sleept, schuift dan over de grond; een voet optillen kan alleen in zijn eigen beurt; een blok of ruitje schuift tot tegen de beurt van een andere poot; kopiëren als draf of alle tegelijk wordt geweigerd. Staat bij het openen aan als de gang nu nooit twee voeten tegelijk in de lucht heeft. Uit voor draf en andere gangen met meer voeten tegelijk in de lucht. |
| Een poot in de tijd verschuiven | in de tijdlijn is elke **beurt** (voet in de lucht, van optillen tot neerzetten) een blok: sleep het blok om de hele poot te verschuiven. Onder de liniaal een strook: groen = één voet in de lucht, rood = meer dan één, grijs = alle voeten op de grond. |
| Beurt precies instellen | onder de tijdlijn **Beurt van … van % tot %**: begin en einde van de beurt; de keyframes in de lucht schuiven mee. |
| Vastklikken | tijden klikken vast op 0,5 % en op de keyframes van de andere poten (zo sluit de ene beurt aan op de volgende); houd **Shift** ingedrukt om vrij te slepen. |
| Moment kiezen | sleep in de tijdlijn (0–100 % van de cyclus), of ‹ › per stand (ook pijltjestoetsen), ⏮ ⏭ naar de vorige/volgende keyframe. **▶ Speel** speelt de cyclus af in de editor en op de 3D-robot (Esc = pauze). |
| Keyframe maken | **sleep een voet**: die poot krijgt een keyframe op het moment van de afspeelkop (of de keyframe die daar al staat, verschuift). Ook: **+ Keyframe hier**, of dubbelklik in de rij van een poot in de tijdlijn. Hoogstens 12 per poot. |
| Keyframe verplaatsen | sleep een genummerd punt op de baan (plaats), of een ruitje in de tijdlijn (moment). Een punt gaat voor op een voet ernaast: zo komt er geen tweede keyframe vlak naast. Onder 2 mm klikt een voet op de grond. Een voet buiten bereik wordt niet aanvaard. |
| Precies instellen / wissen | de velden onder de tijdlijn (moment, x, hoogte); **Wis keyframe** of Delete; minstens 2 per poot |
| Ongedaan maken | **↶ Ongedaan** / **↷ Opnieuw** (Ctrl+Z / Ctrl+Y) |
| Andere poten | **Kopieer deze poot naar de andere poten**: dezelfde baan, verschoven in de tijd als draf (LV+RA, dan RV+LA), golf (LV, RA, RV, LA) of alle tegelijk |
| Houding | lichaamshoogte (voor apart), midden van de voetbaan voor en achter, knikrichting van de knieën voor en achter |

Wat je ziet:
- onder het zijaanzicht de schouder- en kniehoek (team-nul) van de poten in beeld;
- **rood** = een hoek buiten zijn grenzen (op de baan: waar; de poot zelf: nu); een gestreepte rode lijn = voet buiten bereik;
- een gevulde voet = er staat een keyframe op dit moment, een lege = de voet volgt de baan;
- in de tijdlijn één rij per poot: **dik = voet op de grond**, dun = in de lucht. Zo zie je het patroon van de vier poten samen.

De stipjes op de baan zijn de standen die de robot krijgt (tempo × frame rate). Alles verandert meteen op de 3D-robot; kan een stand niet (hoek buiten de grenzen), dan staat er een melding. Bewaar met **Bewaar als nieuwe gang** of **Bewaar**. Tempo, frame rate, besturen en gyro werken zoals bij een recept.

## Bestandsformaat (`data/gangen/<id>.json`)

```json
{
  "format": "bittle-gang", "version": 1,
  "name": "Gang E1 (verlengde nek, kantelgang)",
  "author": "wie hem maakte",
  "note": "korte uitleg",
  "spec": {
    "frames": 16, "order": { "LV": 0, "RA": 0.91, "RV": 0.5, "LA": 0.41 }, "duty": 0.51,
    "H": 140, "HF": 135, "xcF": 21, "xcR": -26, "stride": 51, "lift": 15,
    "kFront": -1, "kRear": 1, "cycleSeconds": 0.625, "fps": 25.6, "reverse": false
  }
}
```

| Instelling | Betekenis | Grenzen |
|---|---|---|
| `frames` | aantal standen per cyclus | 8–120 |
| `order` | fase per poot (LV linksvoor, RV rechtsvoor, RA rechtsachter, LA linksachter) | 0 ≤ fase < 1 |
| `duty` | deel van de cyclus dat een voet op de grond staat | 0,3–0,9 |
| `H` | schouderhoogte boven de grond (mm); `HF` (optioneel) voor de voorpoten | 80–160 |
| `xcF`, `xcR` | midden van de voetbaan t.o.v. de voor- en achterschouder (mm, + = vooruit); `xcRV` (optioneel) alleen rechtsvoor | −80–80 |
| `stride` | pas (mm) | 0–140 |
| `lift` | zwaaihoogte (mm); `liftR` (optioneel) achter, `liftRV` (optioneel) alleen rechtsvoor | 0–50 |
| `kFront`, `kRear` | knikrichting van de knie voor en achter (−1 of 1) | |
| `cycleSeconds`, `fps` | duur van een cyclus (s) en standen per seconde (`frames` = `fps` × `cycleSeconds`) | 0,2–4 s; 2–40 |
| `reverse` | dezelfde beweging achterstevoren (andere looprichting) | |

Een **keyframe-gang** heeft in `spec` geen `order`, `duty`, `stride`, `lift`, maar `"type": "keyframes"` en `legs`:

```json
"spec": {
  "type": "keyframes", "frames": 16, "H": 140, "HF": 135, "xcF": 21, "xcR": -26,
  "kFront": -1, "kRear": 1, "cycleSeconds": 0.625, "fps": 25.6,
  "legs": {
    "LV": [ { "t": 0, "x": 25, "z": 0 }, { "t": 0.51, "x": -25, "z": 0 }, { "t": 0.755, "x": 0, "z": 15 } ],
    "RV": [ ... ], "RA": [ ... ], "LA": [ ... ]
  }
}
```

| Instelling | Betekenis | Grenzen |
|---|---|---|
| `legs.<poot>` | 2–12 keyframes per poot, gesorteerd op `t`, elk moment maar één keer | |
| `t` | moment in de cyclus | 0 ≤ t < 1 |
| `x` | voet t.o.v. het midden van de voetbaan (mm, + = vooruit) | −80–80 |
| `z` | hoogte boven de grond (mm) | 0–60 |

De server controleert elk bestand (`app/studio/gangen.py`); een kapot bestand wordt overgeslagen.

## Gang E1 en E2

Overgenomen uit de Gang-maker van het team (`main`, 2026-12-07, Jolan), volgens het team de best werkende gangen:

- **Gang E1** = "Gang 1e (verlengde nek, kantelgang)": diagonale paren, voorschouders 5 mm lager, 51 % steun.
- **Gang E2** = "Gang E2 (verlengde nek, gestrekt landen)": E1 met bijna gestrekt landende voorpoten.

Beide zijn gemaakt in simulatie voor de robot **met verlengde nek** (zwaartepunt naar voren). Snelheden en balans op de echte robot: `[ONBEKEND]`, te meten.

## Een gang toevoegen

Met de schuifjes of de keyframe-editor en **Bewaar als nieuwe gang**. Of met de hand: kopieer een bestand in `data/gangen/`, geef het een nieuwe naam (kleine letters, cijfers, streepjes), pas `name` en `spec` aan en herlaad de pagina.
