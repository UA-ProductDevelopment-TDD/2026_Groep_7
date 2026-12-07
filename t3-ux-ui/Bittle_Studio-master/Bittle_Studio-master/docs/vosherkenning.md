# Vosherkenning (Teachable Machine)

Het platform kan met de camera van de robot een knuffelvos herkennen en alarm slaan. Het model train je zelf in Google Teachable Machine; de herkenning draait in de browser op de laptop (TensorFlow.js). Het bestand `app/web/platform/fox.js` is het paneel "Vosherkenning".

## Pipeline

1. Camera (Grove Vision AI / sim) -> platformserver (`/api/camera/frame.jpg`).
2. Foto's nemen: `POST /api/training/capture?label=vos` bewaart het laatste beeld in `platform-data/training/<label>/<tijdstip>.jpg`. Label: kleine letters a-z, cijfers, `-` en `_`, maximaal 40 tekens. `GET /api/training/summary` geeft het aantal per label.
3. Trainen op teachablemachine.withgoogle.com (Image Project, Standard image model), export als TensorFlow.js, uitpakken in `platform-data/models/<naam>/`.
4. De server serveert die map alleen-lezen op `/models/<naam>/model.json`, `metadata.json` en `*.bin`. `GET /api/tm-models` somt de mappen op met `model.json` en `metadata.json`. (`/api/models` bestond al voor de robotmodellen.)
5. `fox.js` laadt het model, haalt elke 0,5 s een frame op, laat de bibliotheek het naar 224x224 schalen en normaliseren, en toont de kansen per klasse als balken.
6. Alarmregel: een klasse waarvan de naam past op de regex (standaard `vos|fox|vossen`) met kans >= drempel (0,8) voor N opeenvolgende beelden (3). Dan: rode banner, regel in het alarmlog, en als de robot verbonden is het piepcommando `b14 8` (3 keer), met 10 s wachttijd tussen twee alarmen. Zonder robot blijft het bij het scherm. De detectie pauzeert als het tabblad verborgen is.

## Hoe train je het model

1. Open in het paneel een label (`vos`, `kip`, `leeg`) en neem per klasse minstens 100 foto's: knop "Foto nemen" of "Burst 20 foto's" (1 per 0,5 s). Varieer hoek, afstand, achtergrond en licht; verplaats het dier of de robot tussen de bursts. Foto's van het lege hok zijn even belangrijk als die van de dieren.
2. teachablemachine.withgoogle.com -> Image Project -> Standard image model. Maak klassen `vos`, `kip`, `leeg` en upload de bijbehorende map uit `platform-data/training/`.
3. Train Model -> Export Model -> TensorFlow.js -> Download my model.
4. Pak de zip uit in `platform-data/models/vos/` (`model.json`, `metadata.json`, `weights.bin`). Klik in het paneel "Modellen verversen", kies het model, "Start detectie".

De fotomap wordt niet gecommit (`.gitignore`); het modelbestand (enkele MB) mag wel in git.

## Onderzoek: formaten en bibliotheken

- Een Teachable Machine-afbeeldingsmodel exporteer je als TensorFlow.js (`model.json` + gewichten `.bin` + `metadata.json` met de labels), als TensorFlow Lite of als Keras (`.h5`). Overzicht en uitleg: https://teachablemachine.withgoogle.com/ en https://github.com/googlecreativelab/teachablemachine-community
- Officiele manier in de browser: de bibliotheek `@teachablemachine/image` (`tmImage.load(modelURL, metadataURL)`, `model.predict(image)` geeft `[{className, probability}]`; die bibliotheek verzorgt het schalen en de normalisatie). Documentatie: https://github.com/googlecreativelab/teachablemachine-community/tree/master/libraries/image
- Versies: de bibliotheek vraagt als peer dependency exact `@tensorflow/tfjs` 1.3.1 (https://cdn.jsdelivr.net/npm/@teachablemachine/image@0.8.5/package.json). Wij laden dus gepind `@tensorflow/tfjs@1.3.1` en `@teachablemachine/image@0.8.5` van cdn.jsdelivr.net (zie `TFJS_URL` en `TM_URL` bovenaan `fox.js`). Het platform stuurt geen Content-Security-Policy mee (`platform_server.py` zet alleen `Cache-Control`), dus externe scripts mogen. Internet is nodig bij het eerste laden; wil je offline werken, download beide bestanden naar `app/web/platform/vendor/` en wijzig die twee constanten.
- De invoergrootte van een Teachable Machine-afbeeldingsmodel is 224x224 (MobileNet); dat staat niet expliciet op de readme-pagina, maar is de bekende standaard en wordt door `tmImage` zelf afgehandeld. Controleer het na de eerste echte export in `metadata.json`/`model.json`. [te verifieren]
- Gekozen: de bibliotheek in plaats van losse `loadLayersModel`, omdat die de voorbewerking al goed doet.

## Beperkingen

- Het model classificeert het hele beeld: er is geen kader en geen positie, alleen "vos" of "kip" of "leeg" met een kans.
- Een knuffelvos is geen echte vos; een model getraind op knuffels herkent geen echte dieren.
- Licht en achtergrond tellen zwaar: train in de omstandigheden waarin je gebruikt. Als de robot beweegt kan het beeld onscherp zijn.
- Valse alarmen: verhoog de drempel of het aantal opeenvolgende beelden, en voeg meer foto's toe van wat fout herkend werd (bv. een kip of een oranje voorwerp onder `leeg`).
- Er is nog geen echt model getest met deze code; alleen het laden van de bibliotheken, de opslag van foto's en de alarmregel zijn gecontroleerd.

## Een andere zoemer later

De alarmactie zit in `alarm()` in `fox.js`. Zonder code te wijzigen kun je in "Instellingen alarm" het piepcommando en het aantal piepjes aanpassen (een ander Petoi-commando, bv. een andere toon of duur: `b<toon> <duur>`). Voor een zoemer met andere hardware (bv. een hoogfrequente zoemer op een pin) vervang je in `alarm()` de regel `robot.command(settings.beep)` door de nieuwe actie: een ander commando via de robotlink, of een `fetch` naar een nieuw endpoint op de server. Pinnummers en commando's moeten uit de documentatie van die hardware komen: `[ONBEKEND]` tot dan.
