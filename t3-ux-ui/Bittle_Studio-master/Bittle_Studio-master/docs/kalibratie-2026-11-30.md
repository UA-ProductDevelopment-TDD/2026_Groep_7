# Kalibratie Bittle X met Try 2-poten, 2026-11-30

Nulstand: **team-nul**. Bovenpoot en onderbeen gestrekt recht omlaag, met het onderbeen aan de buitenkant van de bovenpoot. Zie `team-nul.svg`.

Mechanisch: de poten zijn gemonteerd terwijl de servo's in de kalibratiestand (`c`) op 0 stonden. Daarna zijn ze fijngeregeld met offsets, en die zijn opgeslagen met `s`.

| Servo | Gewricht | Offset (graden) |
|---|---|---|
| 8 | LV schouder | -6 |
| 9 | RV schouder | -5 |
| 10 | RA schouder | 4 |
| 11 | LA schouder | 2 |
| 12 | LV knie | 3 |
| 13 | RV knie | -3 |
| 14 | RA knie | -2 |
| 15 | LA knie | 6 |

Terugzetten als de robot de offsets kwijt is:
1. Stuur `c`.
2. Stuur per servo `c<index> <offset>`, bv. `c8 -6`.
3. Stuur `s`.

In de tab Nulpunt doe je dat met de −/+-knoppen en "Opslaan".

Draairichting gemeten op de robot:
- **Schouder:** + = voet naar achter.
- **Knie:** + = onderbeen naar voor. Dat is anders dan de eerste schets.

De vertaling vanuit de keyframe-tool en variant F:
- **Schouders:** teken -1, offset 0.
- **Knieën:** teken +1, offset +90.
