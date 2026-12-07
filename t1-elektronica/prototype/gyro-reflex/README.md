# BiBoard V1 Gyro-Reflex — voorstel & integratiegids (voor Ben / t1-elektronica)

> **Status:** prototype-header (`gyro_reflex.h`), **nog niet gecompileerd of geflasht op hardware**.  
> **Veiligheid:** volg altijd `_config/veiligheid-robot.md` (alleen **Bittle X + BiBoard V1**, Arduino IDE met **ESP32-boardpakket 2.0.12**, en laat open keuze 17 in `BESLUITEN.md` bevestigen bij de begeleiders vóór iemand flasht).

## Stap 0 — Eerst testen ZONDER flashen

De standaard `OpenCatEsp32`-firmware op de BiBoard V1 heeft al een interne gyro-balans.
1. Verbind de robot met Bittle Studio (Gang-maker).
2. Zet de gyro-balans aan met de knop **Gyro-balans omschakelen** (commando `g`; na een herstart staat hij ook standaard aan).
3. Kies een Krachtschouder-gang (`Gang K1`, `K3`, `K4` of `K5`), klik **Upload als skill (`K`)** → **Speel af (`T`)**. De gang draait dan lokaal op de BiBoard (zonder Bluetooth-vertraging) mét de standaard gyro-balans.

Alleen als die standaard balans bij de snellere Krachtschouder-gangen (`K1` / `K2`) te zwak of te traag reageert, heeft het zin om `gyro_reflex.h` in `OpenCatEsp32` te flashen.

## Wat `gyro_reflex.h` doet

- **PD-balans op de schouders (50–100 Hz lokaal op de ESP32):** stuurt bij voor-achter kanteling (*pitch*) en zijwaartse kanteling (*roll*) direct de 4 schouderhoeken bij, met dode zone (`1,5°`) en gefilterde afgeleide (`kd`) tegen trillen.
- **Adaptieve vertraging (`speed_scale`):** boven `15°` kanteling vertraagt de controller optioneel het afspeeltempo (`0,55×..1,0×`) zodat de robot zichzelf kan opvangen in plaats van omver te racen.
- **Val-detectie (`fell`):** boven `50°` kanteling geeft hij een noodstop-signaal terug (stop skill / schakel naar `kbalance`).
- **Harde hoekbeveiliging:** elke uitvoerhoek wordt geklemd binnen `GANG_BOUNDS` (voorschouders `−120..75°`, achterschouders `−75..120°`, knieën `−75..120°`, absoluut `±125°`).

## Hoe aan te haken in `OpenCatEsp32` (door Ben)

De volledige C++-broncode van `OpenCatEsp32` staat niet in deze repo (alleen de README en bestandenlijst in `shared/bronnen/repos/opencatesp32.md`). Exacte interne variabelenamen zijn daarom `[ONBEKEND]` tot je ze in je eigen Arduino-clone bekijkt:

1. **Kopieer** `gyro_reflex.h` naar de `src/`-map van je `OpenCatEsp32`-sketch.
2. **Controleer de joint-mapping** bovenaan `gyro_reflex.h` (`JOINT_IS_SHOULDER`, `JOINT_IS_FRONT`, `JOINT_IS_LEFT`) tegen `src/OpenCat.h` en `shared/bronnen/petoi-docs/joint-pins-biboard-v1-bittle-x.md` (joint 8–11 = schouders, 12–15 = knieën).
3. **Verifieer het teken van `roll_deg` en `pitch_deg`** uit de IMU (`src/imu.h`, `[ONBEKEND]` exacte variabelenaam, meestal `ypr[2]` / `ypr[1]`):
   - Robot met de hand op een standaard houden, neus omlaag kantelen → schouders moeten de voeten **naar voren** sturen. Zo niet: klap het teken van `pitch_deg` om.
   - Linkerkant omhoog kantelen → linker schouders `+`, rechter schouders `−`. Zo niet: klap het teken van `roll_deg` om.
4. **Haak `reflex.update(roll, pitch, dt, target)` aan** in de servo-uitvoerlus van `src/motion.h` (`[ONBEKEND]` exacte functienaam) wanneer een loop-skill (`T` / `K`) actief is, en zet de standaard OpenCat-gyro uit (`gb`) tijdens het testen zodat ze niet dubbel optellen.
5. **Flashen & testen (mens, volgens `_config/veiligheid-robot.md`):**
   - Sluit de seriële monitor vóór het uploaden.
   - Leg de robot **volledig plat** tijdens de upload/IMU-kalibratie.
   - Zet hem in neutrale startpositie en test **eerst met de poten vrij van de grond** met `kp_pitch = 0.20, kp_roll = 0.15` (laag beginnen!).
   - Als de standaard `OpenCatEsp32` ooit terug moet: gebruik de **Petoi Desktop App → Firmware Uploader**.
