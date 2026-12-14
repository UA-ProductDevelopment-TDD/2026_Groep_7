# Gang 1e — rewards, penalties en afstelling

De preset in Bittle Platform vermeldt 30 generaties met `gang1e_train.py --strikt`. Onderstaande waarden komen uit dat script en `gait_lab.py`. Dit beschrijft de code die de kandidaten rangschikt. De oorspronkelijke trainingsuitvoer is hier niet geverifieerd. De export naar Bittle Studio gebruikt dezelfde standen en timing en is niet opnieuw getraind.

## Score per simulatie

Hoger is beter. De tabel geeft punten per episode met standaard 1 s instellen en 6 s wandelen. Voorwaarts en zijwaarts worden gemeten langs de vaste wereldassen van de trainingssimulatie.

| Term | Punten | Wat de code meet |
|---|---:|---|
| Vooruitgang | +1 per cm/s | Netto voorwaartse afstand gedeeld door de geplande testduur van 6 s. Achteruit bewegen levert een negatieve score op. |
| Voetlift | +0,15 per mm boven 8 mm, begrensd op 30 mm | Per voet het 90e percentiel van de tiphoogte wanneer die voet geen contact heeft, gemiddeld over voeten met meetwaarden. Gemeten boven het vlakke grondniveau. Maximaal +3,30 punten. |
| Obstakel passeren | +8 | Alleen in een wereld met een dwarslat, als de robot niet valt en de romp aan het eind voorbij x = 0,222 m staat. |
| Zijwaartse afwijking | −0,5 × absolute afwijking in cm ÷ 6 | Netto afwijking aan het einde. Een zijwaartse uitschieter kan wegvallen als de robot terugkeert. |
| Verdraaiing | −0,15 per graad absolute yaw-verandering | Verschil tussen eind- en starthoek rond de verticale as. |
| Kanteling | −0,25 per graad RMS | Wortel uit het gemiddelde van roll² + pitch². De maximale gemeten hoek staat in de statistieken en krijgt geen eigen strafterm. |
| Slippen | −2 × slip in m ÷ 6 × 100 ÷ 10 | Geïntegreerde horizontale linksnelheid, opgeteld over voeten met contact met de vloer. |
| Mechanische arbeid | −0,3 per joule | Integraal van de absolute waarde van koppel × hoeksnelheid voor de acht pootgewrichten. |
| Contact buiten de voeten | −20 × contactmaat | Aantal contactpunten op andere links gedeeld door het aantal meetmomenten. Meerdere punten per meetmoment kunnen meetellen. |
| Val | −60 per episode | De episode stopt zodra absolute roll of pitch boven 50° komt, of de romppositie onder 30 mm zakt. |

## Score per kandidaat

**Eindscore = gemiddelde episodescore − 0,5 × standaardafwijking van episodescores − 50 × aantal frameproblemen.**

- Onbereikbare voetdoelen of gewrichtshoeken buiten de generatorlimieten krijgen een vaste score van **−200**, zonder physics-episode. In robothoeken zijn de grenzen −120° tot +75° voor voorschouders en −75° tot +120° voor achterschouders en knieën.
- De framecontrole kan meerdere problemen per kandidaat tellen. Ze controleert na afronding de gewrichtshoeken en het pakketbereik ±125°, maximaal 0,6 mm steunvoetfout ten opzichte van de eigen grondlijn, geen zwaaivoet meer dan 0,5 mm onder die lijn, maximaal 30 mm naar binnen voorbij de eigen schouder en minstens 25 mm voor-achterafstand tussen voeten én tussen knieën aan dezelfde zijde.
- Bij `--strikt` ligt het aandeel steun per poot tussen 50% en 75% en ligt de doelhoogte van de voorschouders 0–30 mm onder die van de achterschouders. Dat zijn grenzen aan de zoekruimte. Het werkelijke grondcontact volgt uit de physics.
- De extra straf van 2 punten per graad voor een voorknie die bij landing meer dan 20° gebogen is, hoort bij **Gang E2**. Die staat voor Gang 1e uit.

## Selectie en omstandigheden

- Per generatie worden 12 kandidaten vergeleken op dezelfde zes nieuw gelote werelden. Vier zijn vlak en twee hebben een dwarslat van 8–25 mm. De zes hoogst scorende kandidaten sturen de volgende generatie.
- De eindselectie vergelijkt de winnaars van de laatste acht generaties, het eindgemiddelde van de zoekverdeling en de beste eerder gescoorde kandidaat. Die vergelijking gebruikt 16 vaste, vlakke werelden. Daar kan de obstakelbonus dus geen rol spelen.
- De simulator gebruikt een geschatte voorwaartse romp-COM-verschuiving van 23,8 mm voor de verlengde nek. De werelden variëren onder meer wrijving, massa, COM, servokoppel en -snelheid, vertraging, nulstandfouten, beginhelling en servogedrag. Voor de servosnelheid wordt 250–400 °/s geloot vóór schaling met de gemodelleerde accuspanning. Dit zijn modelaannames.
- De ingebouwde winnaar gebruikt 16 frames op 25,6 fps (0,625 s), 51% steun, 51 mm nominale paslengte en 15 mm nominale voetlift. De voorgeschreven lift in het voettraject en de gemeten vrije hoogte tijdens physics zijn verschillende grootheden.

## Gericht aanpassen voor de volgende training

Onderstaande wijzigingen zijn voorstellen. De oorspronkelijke score blijft hierboven volledig reproduceerbaar vanuit de code.

| Als je dit ziet | Aanpassing in de training | Meetwaarde om te vergelijken |
|---|---|---|
| De robot wankelt kort maar scoort toch goed | Voeg een acceptatiegrens toe op piekkanteling en eis nul vallen over de validatiewerelden. Gebruik bijvoorbeeld jullie eerdere grens van 10° indien die nog geldt. Leg vast of dit de grootste absolute roll/pitch of de totale hoek met verticaal is. | Maximale kanteling per episode, aantal vallen en slechtste geval. |
| De robot loopt scheef | Meet zowel eindafwijking als de grootste zijwaartse uitschieter. Evalueer op precies tien cycli als je jullie eerdere grens van 1 mm wilt gebruiken. Neem yaw apart mee. | Eindafwijking, piekafwijking en eind-yaw. |
| Een of twee voeten blijven laag | Breid zo nodig het zoekbereik voor `lift` uit en voeg een grens toe per voet. Gebruik bijvoorbeeld minstens 20 mm gemeten lift boven de plaatselijke ondergrond tijdens de zwaaifase, per voet en per cyclus. Meet ook de marge tot de bovenkant van het obstakel op het moment van oversteken. | Laagste per-voetwaarde, aantal obstakelcontacten en volledige passages. |
| De robot haalt de lat tijdens training maar struikelt in een nieuwe test | Voeg vaste validatiewerelden met lage obstakels en oneffenheden toe. Tel een passage pas wanneer de achtervoeten voorbij de lat zijn en de robot daarna stabiel doorloopt. | Passages per hoogte en ondergrond, inclusief mislukte runs. |
| De simulator vraagt bewegingen die een servo niet volgt | Meet de belaste servosnelheid en respons op de fysieke robot. Beperk de gevraagde snelheid per gewricht, inclusief de overgang van laatste naar eerste frame, en volg het verschil tussen doelhoek en werkelijke hoek. | Piek °/s, hoekfout en succes bij verschillende accuspanningen. |
| Een snellere kandidaat verliest de spinstand | Leg de houdingsvoorwaarden vast in de geometrie of framecontrole. Meet bijvoorbeeld de voorwaartse stand van de bovenbenen in de startpose en binnen de gewenste steunfase. Rangschik op snelheid binnen de kandidaten die aan de voorwaarden voldoen. | Schouderstand, knieën omlaag, afstand en snelheid. |

**Praktische volgorde.** Test de huidige preset op een vaste set vlakke en obstakelwerelden. Leg eerst de voorwaarden voor vallen, houding en obstakelpassage vast. Varieer vervolgens één instelling of gewicht per vergelijking en bewaar de scoretermen per episode, zodat je kunt zien welke afweging een snellere kandidaat maakt.

## Bronlocaties in de projectmap

- [gang1e_train.py](../dev-tools/gang1e_train.py) — zoekruimte, selectie, validatie en E2-variant.
- [gait_lab.py](../dev-tools/gait_lab.py) — `gait_frames`, `frame_checks`, `random_dr`, `episode`, `reward` en `evaluate`.
- [gait.js](../app/web/platform/gait.js) — ingebouwde Gang 1e onder `gang1e`.
