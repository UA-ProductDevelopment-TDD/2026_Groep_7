# Camera en ToF (de camera-XIAO)

## Hardware

| Onderdeel | Wat |
|---|---|
| Camera | Seeed **Grove Vision AI V2** (AI-chip Himax WiseEye2) met een Raspberry Pi-camera 1.3 (OV5647) op de lintkabel; draait een SenseCraft-model (nu gezichten) |
| Microcontroller | Seeed **XIAO ESP32S3**, gestapeld op de Vision AI V2; geeft beeld, AI-kaders en sensorwaarden door via USB-C of wifi |
| Afstand | **VL53L5CX** time-of-flight, 8×8 zones, ±15 metingen per seconde, kijkhoek ±45° per as (`nog-onbevestigd`, ST-gegevens) |

**Bedrading ToF → XIAO** (gecontroleerd door Ben, 2026-11-30): VIN en LPn → 3V3 (niet 5V), GND → GND, **SDA → D1** (GPIO2), **SCL → D2** (GPIO3), INT los. D1/D2 is een eigen I2C-bus; D4/D5 is de bus van de Vision AI V2 (adres 0x62). Uitleg en bronnen: `t1-elektronica/prototype/tof-camera/README.md` in de teamrepo.

## Firmware (`firmware/bittle-camera/`, versie 1.3)

- De XIAO geeft het SSCMA-protocol van de Vision AI V2 ongewijzigd door: JSON-regels met beeld (base64 JPEG) en AI-kaders.
- Daartussen, nooit midden in een regel, de ToF:
  - `{"type": 1, "name": "DEPTH", "code": 0, "data": {"sensor": "vl53l5cx", "rows": 8, "cols": 8, "mm": [64 waarden of null], "status": [64]}}`
  - `{"type": 1, "name": "DISTANCE", "code": 0, "data": {"cm": 64.5, "sensor": "vl53l5cx"}}` (mediaan van de 4 middelste zones)
- Bij het opstarten zoekt hij de sensor zelf (D1/D2, D4/D5, ook met SDA/SCL omgewisseld) en meldt de I2C-scan.
- Wifi: hotspot **Bittle-Camera** om een netwerk te kiezen (2,4 GHz; eduroam werkt niet), daarna `bittle-camera.local`, TCP-poort 3333, statuspagina op poort 80. BOOT 5 s ingedrukt = wifi vergeten.

**Bouwen en flashen** (Ben; alleen de XIAO, met zijn eigen USB-C; eerst een kopie van `build/`):

```bash
arduino-cli compile -b esp32:esp32:XIAO_ESP32S3:PSRAM=opi --output-dir firmware/bittle-camera/build firmware/bittle-camera
```

```bash
arduino-cli upload -p COM5 -b esp32:esp32:XIAO_ESP32S3:PSRAM=opi --input-dir firmware/bittle-camera/build firmware/bittle-camera
```

Nodig: `arduino-cli` (staat in `%LOCALAPPDATA%\Programs\arduino-cli`), boardpakket `esp32:esp32` 3.3.12, bibliotheken `SparkFun VL53L5CX Arduino Library` 1.0.3 en `WiFiManager` 2.0.17. De COM-poort van de XIAO zie je in Apparaatbeheer (USB-ID 303A).

## In de app

Bovenaan **Camera + ToF**: kies de COM-poort van de XIAO (of 📶 Wifi + adres) en **Verbind**. De server leest de stroom (`app/studio/camera.py`) en geeft ze door: `/api/camera/status`, `/api/camera/stream` (live beeld), `/api/camera/depth` (8×8-raster). Het beeld met het raster staat in de kaart **Camera + ToF**; de 3D-omgeving die ze samen maken, en de nek-scan: `docs/3d-omgeving.md`.
