# Firmware: OpenCatEsp32 met de Studio-aanpassingen

De Bittle X (BiBoard V1) draait **OpenCatEsp32** van Petoi. In `firmware/OpenCatEsp32/` staat die firmware (GitHub `PetoiCamp/OpenCatEsp32`, commit `6f7c226`, 2026-12-06) met onze aanpassingen. Ze staan allemaal achter `#define STUDIO_FIRMWARE` in `OpenCatEsp32.ino`; zonder die regel is het weer de gewone firmware. Het verschil met het origineel: `firmware/OpenCatEsp32/STUDIO_CHANGES.patch`.

Beslissing Arno, 2026-12-14: onze robot, onze nul, geen willekeurig gedrag, de gyro blijft uit als we dat zeggen.

## Wat er anders is

| | Gewone firmware | Studio-firmware |
|---|---|---|
| Willekeurig gedrag (`z`) | aan / uit omschakelen; kan bij het opstarten aangaan | altijd uit; `z` antwoordt altijd `z` |
| Gyro-balans (`gb` / `gB`) | `gb` geldt tot het volgende commando: na elke vaardigheid (ook `kbalance`), na rust of kalibratie zet de firmware hem terug aan | `gb` blijft uit tot `gB`, ook na een herstart (onthouden als `gyroOff`). Uit = ook geen reactie op optillen, laten vallen of omvallen |
| Aanzetten | rusthouding (`rest`), of kalibratiestand als hij op zijn rug ligt | meteen naar de nul: de houding `calib`, alle gewrichten 0 = onze nulpunten (de kalibratie, gezet in het tabblad Kalibreren) |
| Grenzen per gewricht (`angleLimit`) | bv. schouders −200..80, knieën −80..200 | geen; alleen de slag van de servo (0..270 servo-graden) |
| Mu Vision-camera (`CAMERA`) | aan | uit (wij gebruiken de XIAO-camera; scheelt twee bibliotheken) |
| Versie (op de seriële monitor) | `..._261206` | `..._261206_studio` |

Code: `OpenCatEsp32.ino` (loop), `src/OpenCat.h` (opstarten, `angleLimit`, `gyroUserOff`), `src/reaction.h` (`g`, `z`, `studioGyroOff`), `src/skill.h`, `src/motion.h` (`calibratedPWM`).

`[ONBEKEND]`: deze firmware is nog niet gecompileerd en niet getest op de robot (Claude kon de ESP32-bouwtools niet installeren). De eerste compile in de Arduino IDE is de eerste test.

## Uploaden met de Arduino IDE (Windows)

1. **Arduino IDE 2** installeren (arduino.cc).
2. **ESP32-pakket 2.0.12**: *File → Preferences → Additional boards manager URLs*: `https://espressif.github.io/arduino-esp32/package_esp32_index.json`. Dan *Tools → Board → Boards Manager*, zoek **esp32** (Espressif Systems) en kies versie **2.0.12**. Petoi: 2.0.13 of nieuwer kan het bord niet laten opstarten.
3. Petoi vraagt nog: voeg `#define CONFIG_DISABLE_HAL_LOCKS 1` toe op het einde van `sdkconfig.h` van dat pakket. Zoek in `C:\Users\<jij>\AppData\Local\Arduino15\packages\esp32\hardware\esp32\2.0.12\tools\sdk\esp32\` naar `sdkconfig.h` (met Flash Mode QIO: die in `qio_qspi\include`).
4. **Bibliotheken** (*Tools → Manage Libraries*): **ArduinoJson** en **WebSockets** (Markus Sattler). Andere zijn niet nodig (ze zitten in `src/`).
5. Open `firmware\OpenCatEsp32\OpenCatEsp32.ino`.
6. *Tools*:
   - Board: **ESP32 Dev Module**
   - Upload Speed 921600 · CPU Frequency 240 MHz · Flash Frequency 80 MHz · Flash Mode QIO · Flash Size 4MB · PSRAM Disabled
   - Partition Scheme: **Minimal SPIFFS (1.9MB APP with OTA/190KB SPIFFS)** (Petoi, BiBoard V1)
   - **Erase All Flash Before Sketch Upload: Disabled**. Belangrijk: anders is de kalibratie van de robot weg.
   - Port: de COM-poort van de robot (USB-kabel; robot aan).
7. Verbreek eerst de USB-verbinding in de Studio (anders is de poort bezet). Klik **Upload** (→). Het compileren duurt een paar minuten.
8. Controle: *Tools → Serial Monitor*, 115200 baud, robot herstarten. Je ziet `Software version: ..._studio` en `Gyro balance (Studio): off`, en de robot gaat naar zijn nul.
9. Daarna in de Studio, tabblad **Kalibreren**: **Lees nulpunten van de robot**, zet elk gewricht waar zijn nul moet zijn, **nul = hier**, **Bewaar nulpunten op de robot**. Bij het volgende aanzetten gaat de robot naar die stand.

Lukt het compileren niet: kopieer de foutmelding (onderaan in de Arduino IDE) en geef ze aan Claude.

## Terug naar de gewone firmware

Petoi Desktop App → **Firmware Uploader** → Bittle X, BiBoard V1, **Upgrade the Firmware** (dat houdt de kalibratie). Of in `OpenCatEsp32.ino` de regel `#define STUDIO_FIRMWARE` in commentaar zetten en opnieuw uploaden.
