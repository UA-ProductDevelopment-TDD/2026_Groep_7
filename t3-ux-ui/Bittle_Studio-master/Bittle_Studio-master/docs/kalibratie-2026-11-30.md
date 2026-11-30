# Kalibratie Bittle X met Try 2-poten, 2026-11-30

Nulstand: **team-nul**. Bovenpoot en onderbeen gestrekt recht omlaag, met het onderbeen aan de buitenkant van de bovenpoot. Zie `team-nul.svg`.

Mechanisch: de poten zijn gemonteerd terwijl de servo's in de kalibratiestand (`c`) op 0 stonden. Daarna zijn ze fijngeregeld met offsets, en die zijn opgeslagen met `s`.

LET OP: de echte waarden op de robot (uit de kalibratietabel na c) zijn 8: −2, 9: −4, 10: 0, 11: 0, 12: 0, 13: 0 of 1, 14: 0, 15: 6; de tabel hieronder was de (niet-gesynchroniseerde) teller van het platform.

| Servo | Gewricht | Offset (graden) |
|---|---|---|
| 8 | LV schouder | -2 |
| 9 | RV schouder | -4 |
| 10 | RA schouder | 0 |
| 11 | LA schouder | 0 |
| 12 | LV knie | 0 |
| 13 | RV knie | 0 of 1 |
| 14 | RA knie | 0 |
| 15 | LA knie | 6 |

Terugzetten als de robot de offsets kwijt is:
1. Stuur `c`.
2. Stuur per servo `c<index> <offset>`, bv. `c8 -2`.
3. Stuur `s`.

In de tab Nulpunt doe je dat met de −/+-knoppen en "Opslaan".

Draairichting gemeten op de robot:
- **Schouder:** + = voet naar achter.
- **Knie:** + = onderbeen naar voor (tegengesteld aan de 3D vóór de team-nul-fix). Dat is anders dan de eerste schets.
- De 3D-robot (Try 2) had bij 0 het onderbeen haaks naar voren en draaide de knie de andere kant op dan de robot. Sinds de instelling "Nulstand: team-nul" (standaard aan, tab Besturen) tonen en sturen de schuiven robothoeken: bij 0 staat de 3D gestrekt, schouder + = voet naar achter en knie + = onderbeen naar voor, gelijk aan de robot (de teken- en nulpunt-kolommen van Motoren tellen dan niet voor de poten).

De vertaling vanuit de keyframe-tool en variant F:
- **Schouders:** teken -1, offset 0.
- **Knieën:** teken +1, offset +90.
- Gang 2 (team-nul) in de Gang-maker is variant F in robothoeken met deze formule (schouder = −html, knie = html + 90), geklemd op de firmwaregrenzen; er gebeurt daarna geen vertaling meer.
