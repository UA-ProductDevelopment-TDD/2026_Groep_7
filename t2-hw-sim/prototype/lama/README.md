# Lama: model en wandelgang

Gemaakt met een AI-agent (Claude Code), 2026-12-14. Nog **niet** op de echte robot getest.

## Starten

In deze map:

    ../../../t3-ux-ui/Bittle_Studio-master/Bittle_Studio-master/.venv/Scripts/python.exe -B start_platform_lama.py

1. Ctrl+F5 in de browser, dan verbinden.
2. Poten / model: **Lama (nek V3)**.
3. Gang-maker: **Lama 1** of **Lama 2 (hoge stap)**. De beelden per seconde staan vanzelf goed.
4. Vink "Robot staat vrij van de grond / op een standaard" aan. Eerst echt op een standaard testen, daarna op de vloer met iemand die hem kan opvangen.
5. **Live op robot**. Niet "Upload als skill": zo'n skill luistert volgens de oudere broncode niet naar Bluetooth, dus Stop werkt dan niet.

## Waarom Gang 1e in het echt sleepte (vermoeden)

Elk live beeld is een I-pakket. In de firmwarebroncode (`shared/vorige-jaren/OpenCatEsp32-Quadruped-Robot-main.zip`,
`motion.h`) schuift de robot daar in stappen van 8 ms per graad naartoe en verwerkt hij intussen niets anders. Gang 1e is
getraind alsof de servo's elk beeld meteen volgen. `afspelen.py` bootst dit na. De robot draait een nieuwere firmware
(B10_260527), dus dit is niet bevestigd.

## Uitkomst in de sim (30 werelden die niet in de training zaten)

| Gang | beelden/s | cm/s | voeten omhoog (mm) | achteruit of gevallen |
|---|---|---|---|---|
| Gang 1e (zoals gebruikt) | 10 | 4,0 - 4,4 | 14 - 23 | 0 |
| Lama 1 | 14,5 | 6,5 - 9,9 | 19 - 22 | 0 |
| Lama 2 | 11,9 | 2,6 - 6,9 | 28 - 38 | 0 |

Op de echte robot komt Gang 1e niet los en schuift hij achteruit. De sim is dus **te optimistisch**; deze cijfers dienen
alleen om gangen onderling te vergelijken.

## Schattingen (nog te meten)

- Nek met kop: 82 g (opgegeven, niet exact). Verdeling: 47 g nek, 35 g bovenaan.
- De nek staat recht omhoog (opgegeven door het team). Lama 1 en Lama 2 zijn nog getraind met de foute gok van 10 tot 45 graden vooruit. Kop als blok van 60 x 44 x 44 mm. Draairichting van de nek onbekend.
- De nekservo en de `Nek_Fixator` zitten niet in de vorm van het model.

## Bestanden

| Bestand | Wat |
|---|---|
| `maak_lama_urdf.py`, `lama.urdf` | model voor het platform (`meshes/` komt uit `t2-hw-sim/Nek/`) |
| `lama_sim.py` | physics-sim van het team met nek en kop erop |
| `afspelen.py` | hoe de robot live beelden en skills afspeelt |
| `train_lama.py` | training: `train_lama.py [generaties] [seed] [voethoogte_mm]` |
| `gang_lama1.json`, `gang_lama2.json` | de twee gekozen gangen; `gang_lama_*mm_*.json` zijn de ruwe uitkomsten |
| `start_platform_lama.py` | platform met model en gangen erbij; gebruikt ook `../laadstation/start_platform_dock.py` |
