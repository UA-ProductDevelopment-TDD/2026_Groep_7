# Gang-maker

Tabblad **Gang-maker** in het Bittle Platform (`app/web/platform/gait.js`). Van een paar met de hand gezette standen maak je één vloeiende, herhalende gang, bv. een spinachtig patroon voor nieuwe, langere poten.

## Gebruiken

1. **Varianten**: maak een variant (Nieuw, Hernoemen, Dupliceren, Verwijderen). Een variant is één cyclus van standen.
2. **Stand opnemen**: zet de robot in een stand met de schuiven (tabblad Besturen) of lees de echte robot ("Lees echte poten", "Live meelezen": servo's slap, beweeg de poten met de hand). Klik **+ Neem huidige stand**. Voor de robot-knoppen eerst het vinkje "Robot staat vrij van de grond / op een standaard" aanzetten.
3. **Tabel**: pas de fase (0-100% van de cyclus) en de hoeken aan, verwijder of vervang een stand, **Sorteer op fase**. Het oog toont de stand op de 3D-robot.
4. **Tegenfase (draf)**: vink aan en neem alleen één diagonaal op; de andere diagonaal loopt 50% later met gespiegelde poot (links wordt rechts).
5. **Vloeiend maken**: stel het aantal frames in (8-40, standaard 16). De grafiek per gewricht toont je standen (grote stippen), de gladde curve en de frames. Een waarschuwing verschijnt bij een sprong boven de drempel (standaard 25°) tussen twee frames. Alle hoeken worden geklemd op de gewrichtslimieten.
6. **Combineren**: vink 2 of meer varianten aan, zet een gewicht, klik "Combineer": gewogen gemiddelde op dezelfde cyclus, nieuwe variant "gecombineerd".
7. **Afspelen**: eerst op de 3D-robot (lus, snelheid ×0,25-2). Daarna op de robot: **Live op robot (traag)** (I-pakketten, instelbare frames/s, standaard 4) of **Upload als skill (K)** gevolgd door **Speel skill af (T)**. De rode **STOP** (of Esc) stopt de lus en stuurt de bestaande stop van de link (`kbalance`).
8. **Opslaan**: naam + Opslaan (map `platform-data/gaits/`, API `/api/gaits`), of Export/Import als JSON.

## Pootindices (standaard motorplan, `bittle_platform/storage.py: default_servo`)

| Poot | schouder | knie | Diagonaal |
|---|---|---|---|
| linksvoor | servo 8 | servo 12 | A |
| rechtsvoor | servo 9 | servo 13 | B |
| rechtsachter | servo 10 | servo 14 | A |
| linksachter | servo 11 | servo 15 | B |

Nek = servo 0 (doet niet mee). Wijkt je motorplan (tabblad Motoren) af, dan geldt jouw plan voor Live en K; de diagonalen volgen de poot, niet het servonummer.

## Wat is getest

- Rekenwerk (curve door de punten, periodiek, tegenfase, klemmen, sprongen, combineren, K-pakketlengte en -kop) met een wegwerpscript in Node.
- `test_platform_gait.py`: validatie en `/api/gaits` (opslaan, lijst, laden, verwijderen, foute invoer).
- In de browser met verbinding "Test": tabblad, tabel, 8 grafieken, tegenfase, vinkje-blokkade, K-upload (329 bytes voor 16 frames), T, Live (I-pakketten), Stop (`kbalance`).

## Wat niet is getest / [ONBEKEND]

- Alles op de echte robot. K-formaat komt uit Bittle Studio, nog niet bevestigd op de echte robot; werkt het niet, gebruik Live op robot. Of de firmware de frametijd uit de "step"-waarde zo opvat dat frames/s klopt: [ONBEKEND].
- Of links en rechts met gelijke gewrichtshoeken dezelfde beweging geven (nodig voor Tegenfase): [ONBEKEND], controleer op de robot.
- Ongebruikte servo's krijgen 0 in de K-skill (zoals in Bittle Studio); of dat voor de nek goed is bij jouw opstelling: [ONBEKEND].
- De instelling "Gang: standaard (kwkF) / eigen skill (T)" in nav.js is niet gebouwd (groot bestand, kalibratie-afhankelijk, risicovol).
