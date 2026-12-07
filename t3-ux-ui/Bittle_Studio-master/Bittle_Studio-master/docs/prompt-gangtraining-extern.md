# Prompt: gangen trainen met een ander AI-model

Kopieer alles onder de lijn naar het andere model (ChatGPT, Gemini, Codex, ...). Heeft dat model toegang tot de repo, geef dan ook `dev-tools/gait_lab.py` mee; anders volstaat deze tekst. Breng het antwoord (het JSON-blok) terug naar Claude in de Bittle Platform-sessie: die controleert de varianten opnieuw in de eigen sim en zet de goede als knop in de Gang-maker.

---

Je bent een robotica-ingenieur. Optimaliseer looppatronen (gangen) voor een kleine viervoetige robot (Petoi Bittle X, ~311 g) in een fysische simulatie (PyBullet of MuJoCo, Python). Je levert **een aantal gangvarianten als parameters** in een vast JSON-formaat, met eerlijke sim-cijfers. Verzin geen technische gegevens: wat je niet weet, markeer je als `[ONBEKEND]` of als schatting.

## Robot (gebruik precies deze maten en conventies)

- Lichaam: doos 130 × 98 × 28 mm (lengte × breedte × hoogte), massa 204 g, zwaartepunt 6 mm voor het midden (er zit een kop van 25 g vooraan).
- Vier poten, elk met 2 servo's: schouder en knie, allebei rond een zijdelingse as (alleen bewegingen in het verticale vlak voor-achter). Schoudergewrichten op ±52 mm voor/achter en ±45 mm opzij van het lichaamsmidden, 4 mm onder het midden.
- Bovenpoot 95 mm (9,7 g), onderbeen 55 mm (17 g), voet = bolletje met straal ~5 mm (schatting). Het onderbeen zit ~21 mm buiten het schoudergewricht, de bovenpoot ~8 mm (schatting).
- **Hoekconventie (robothoeken, graden):** 0 = bovenpoot en onderbeen gestrekt recht omlaag. Schouder s positief = voet naar **achter**. Knie k positief = onderbeen naar **voor** t.o.v. de bovenpoot. Links en rechts krijgen dezelfde hoek. Met x vooruit, y omhoog en hoeken tegen de klok in vanaf +x: richting bovenpoot = −90 − s, richting onderbeen = −90 − s + k.
  Voet t.o.v. de schouder: `x = 95·cos(−90−s) + 55·cos(−90−s+k)`, `y = 95·sin(−90−s) + 55·sin(−90−s+k)`.
- **Harde grenzen** (overschrijden = onbruikbaar, de firmware klemt stil): knieën −75..120; voorschouders −120..75; achterschouders −75..120. Elke hoek moet bovendien binnen ±125 blijven.
- Servo's (onbevestigd): max. ~0,29 Nm, ~350 °/s, positieregeling. De robot speelt een gang af als een reeks frames; elk frame is een servodoel dat vastgehouden wordt tot het volgende frame (geen interpolatie).

## Gangfamilie (zo maakt het platform de frames: implementeer dit exact)

Een gang = deze parameters:
`frames` (aantal, 12-20), `order` (fase per poot LV, RV, RA, LA in 0..1; LV = linksvoor, RA = rechtsachter, ...), `duty` (steunfractie), `H` (schouderhoogte boven de grond, mm), `xcF`, `xcR` (midden van de voetbaan t.o.v. de voor-/achterschouder, mm, + = vooruit), `stride` (pas, mm), `lift` (zwaaihoogte, mm), `kFront`, `kRear` (knikrichting: −1 of +1), `cycleSeconds`, `fps` (= frames / cycleSeconds).

Voet in frame i, poot met fase φ = ((i/frames − order[poot]) mod 1):
- steun (φ < duty): `x = xc + stride/2 − stride·φ/duty`, `y = −H`;
- zwaai: `u = (φ − duty)/(1 − duty)`, `x = xc − stride/2 + stride·(1 − cos(πu))/2`, `y = −H + lift·sin(πu)`.

Inverse kinematica (sign = kFront of kRear):
`cosK = (x²+y² − 95² − 55²)/(2·95·55)`, `k = sign·acos(cosK)`, `upper = atan2(y,x) − atan2(55·sin k, 95 + 55·cos k)`, `s = wrap(−90 − upper)` naar −180..180. Rond af op 0,1°.

Referentie (werkt op de echte robot, "redelijk goed, goede flow", maar waggelt en valt makkelijk door weinig grip):
```json
{"name": "Gang 3", "frames": 16, "order": {"LV": 0, "RA": 0, "RV": 0.5, "LA": 0.5}, "duty": 0.55, "H": 140, "xcF": 20, "xcR": -20, "stride": 58, "lift": 17, "kFront": -1, "kRear": 1, "cycleSeconds": 1, "fps": 16}
```
Beste tot nu toe in onze sim (nog niet getest op de robot):
```json
{"name": "Gang 7", "frames": 16, "order": {"LV": 0, "RA": 0.06, "RV": 0.5, "LA": 0.56}, "duty": 0.7, "H": 132, "xcF": 24, "xcR": -45, "stride": 30, "lift": 12, "kFront": -1, "kRear": 1, "cycleSeconds": 0.615, "fps": 26}
{"name": "Gang 7b", "frames": 16, "order": {"LV": 0, "RA": 0.06, "RV": 0.5, "LA": 0.56}, "duty": 0.75, "H": 122, "xcF": -6, "xcR": -31, "stride": 40, "lift": 22, "kFront": 1, "kRear": 1, "cycleSeconds": 0.615, "fps": 26}
```
Onze sim-cijfers (μ 0,30, gemiddeld over 10 gerandomiseerde werelden): Gang 3 2,0 cm/s, Gang 7 4,4 cm/s, Gang 7b 6,7 cm/s, geen valpartijen. Onze sim is nog te stabiel: daar valt Gang 3 niet, op de echte robot wel.

## Controles per frame (verplicht, rapporteer ze)

1. Alle hoeken binnen de grenzen hierboven; geen enkele klem.
2. Steunvoeten op de grondlijn (|y + H| < 0,6 mm); geen zwaaivoet onder de grond.
3. Voet hoogstens 30 mm voorbij de eigen schouder naar het midden van het lichaam.
4. Voor- en achtervoet (en knieën) aan dezelfde kant minstens 25 mm uit elkaar.

## Training

- Methode: CMA-ES of random search over de parameters (bereik: H 105-142, xcF −10..45, xcR −45..10, stride 30-90, lift 10-30, duty 0,5-0,8, cycleSeconds 0,5-1,4, fase-verschuiving achterpoot −0,15..0,15, kFront/kRear ±1). RL is niet nodig.
- Beloning per proef van 6 s: + voorwaartse snelheid (cm/s); − zijdelingse drift en draaien; − kanteling (rms van rol en stampen); − voetslip; − energie; − buik op de grond; grote straf bij vallen (> 50° kanteling); + voethoogte van de zwaaivoet (8-30 mm telt mee); + bonus als de robot over een drempel van 8-25 mm hoog geraakt.
- Score = gemiddelde − ½ × spreiding over de werelden (voorzichtig kiezen).
- **Domain randomization (belangrijk, de echte robot heeft weinig grip):** wrijving voet-vloer μ 0,25-0,6; servokoppel ×0,7-1,1; servosnelheid 250-400 °/s; servovertraging 0-60 ms; massa ×0,9-1,2; zwaartepunt ±8 mm voor/achter, ±4 mm opzij; kalibratiefout ±3° per gewricht; vloer ±1,5° scheef. Probeer ook servo-speling (2-4°) en een gladde ronde voet, om de sim minder stabiel te maken.
- Testset, los van de training: μ 0,30 / 0,45 / 0,80, ruwe vloer (steentjes 4-10 mm), drempel 10 mm en 20 mm.

## Wat je levert

Maak **4 tot 6 varianten** met elk een ander doel, bijvoorbeeld:
1. zo stabiel mogelijk (laagste kanteling, nooit vallen) bij μ 0,3;
2. zo snel mogelijk zonder vallen;
3. hoog stappen: komt over een drempel van 20 mm;
4. traag en zeker: 3 voeten altijd op de grond (golfvolgorde);
5. vrije keuze: iets wat jij veelbelovend vindt.

Geef als antwoord **één JSON-blok** (geen andere vorm), zo:
```json
{
  "bron": "<welk model, welke simulator, versie>",
  "methode": "<korte uitleg: optimizer, generaties, werelden per kandidaat>",
  "sim_afwijkingen": "<wat je anders deed dan hierboven, en waarom>",
  "varianten": [
    {
      "spec": {"name": "Gang X1 (doel)", "frames": 16, "order": {"LV": 0, "RA": 0.0, "RV": 0.5, "LA": 0.5}, "duty": 0.6, "H": 130, "xcF": 20, "xcR": -30, "stride": 40, "lift": 15, "kFront": -1, "kRear": 1, "cycleSeconds": 0.8, "fps": 20},
      "doel": "<waarvoor deze variant>",
      "sim": {"mu0.30": {"snelheid_cm_s": 0, "slechtste_cm_s": 0, "rms_kanteling_deg": 0, "vallen_van_n": "0/10"},
              "mu0.45": {}, "mu0.80": {}, "ruw": {}, "drempel10": {"over_van_n": "0/10"}, "drempel20": {"over_van_n": "0/10"}},
      "controles": {"max_hoek": 0, "grondfout_mm": 0, "voorbij_schouder_mm": 0, "min_afstand_mm": 0, "problemen": []}
    }
  ]
}
```
Wees eerlijk: zet erbij wat je niet kon simuleren of wat onzeker is. Ga er niet van uit dat de sim-snelheid op de echte robot gehaald wordt.
