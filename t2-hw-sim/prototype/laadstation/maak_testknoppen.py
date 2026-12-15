"""Maakt testknoppen.json: een "Bittle Link pack" met knoppen voor de drie varianten uit dockgedrag.py.

  python maak_testknoppen.py                                   pootmaten zoals in gait_lab (95 en 55 mm)
  python maak_testknoppen.py --bovenpoot 95 --onderpoot 55     zelf gemeten: as tot as, en knie-as tot voetpunt

Dit script stuurt niets naar de robot. Jij opent het bestand in Bittle Link (Import pack) en drukt op de knoppen.
"""
import argparse
import json
from pathlib import Path

import dockgedrag as d

# OpenCat-servonummers, zoals Bittle Studio ze gebruikt (app/bittle_platform/storage.py, default_servo)
SERVO = {f'{poot}-{deel}-joint': nr + (4 if deel == 'knee' else 0)
         for poot, nr in (('left-front', 8), ('right-front', 9), ('right-back', 10), ('left-back', 11))
         for deel in ('shoulder', 'knee')}


def commando(hoeken):
    """'i' zet alle genoemde servo's tegelijk. De hoeken zijn robothoeken (team-nul), zoals de Gang-maker ze uploadt."""
    tekst = 'i ' + ' '.join(f'{nr} {hoeken[naam]}' for naam, nr in sorted(SERVO.items(), key=lambda x: x[1]))
    assert len(tekst) <= 64, f'commando te lang: {tekst}'      # grens van Bittle Link
    return tekst


def stap(hoeken, wacht):
    return {'kind': 'command', 'command': commando(hoeken), 'wait_ms': wacht}


def vloeiend(houdingen, delen=6, wacht=150):
    """Grote overgangen in kleine stapjes, zodat de voeten niet wegschuiven."""
    uit = [stap(houdingen[0], 1000)]
    for van, naar in zip(houdingen, houdingen[1:]):
        uit += [stap({k: round(van[k] + (naar[k] - van[k]) * i / delen) for k in van}, wacht) for i in range(1, delen + 1)]
    return uit


def knop(ident, naam, kleur, stappen):
    assert 1 <= len(stappen) <= 30 and len(naam) <= 40, (naam, len(stappen))
    return {'id': ident, 'name': naam, 'color': kleur, 'repeat': False, 'steps': stappen}


def knoppen():
    uit = [knop('stop', 'STOP (servo\'s uit)', 'red', [{'kind': 'command', 'command': 'd', 'wait_ms': 0}]),
           # een andere knop breekt de lopende reeks af; 'j' (hoeken opvragen) beweegt niets, dus de houding blijft
           knop('hou', 'HOU STIL (bij laden)', 'violet', [{'kind': 'command', 'command': 'j', 'wait_ms': 0}])]
    for letter, v in d.VARIANTEN.items():
        # met deze poort/stekker is de houdingshoogte precies de basis; de echte dockhoogte meet je (stap 1)
        cfg = d.Instellingen(115 - v.poort_verschil, 115, letter)
        basis = d.houdingshoogte(cfg)
        kleur = {'A': 'green', 'B': 'blue', 'C': 'amber'}[letter]
        klaar = [d.rechtop()] + v.klaarzetten(cfg)
        uit.append(knop(f'{letter}0', f'{letter}0 {v.naam}: klaarzetten', kleur, vloeiend(klaar, 1 if len(klaar) > 4 else 6)))
        for nr, (naam, punten) in enumerate(d.bewegingen(cfg), 1):
            stappen = [stap(v.houding(u, zij, basis + dh, cfg), 300) for u, zij, dh in punten]
            uit.append(knop(f'{letter}{nr}', f'{letter}{nr} {naam}', kleur, stappen))
        op = [v.houding(0, 0, basis, cfg)] + (d.staan_van_liggen(cfg) if letter == 'A' else [d.rechtop()])
        uit.append(knop(f'{letter}9', f'{letter}9 rechtstaan', kleur, vloeiend(op, 1 if letter == 'A' else 6)))
    return uit


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--bovenpoot', type=float, default=d.gait_lab.UPPER, help='mm, schouder-as tot knie-as')
    ap.add_argument('--onderpoot', type=float, default=d.gait_lab.LOWER, help='mm, knie-as tot voetpunt')
    args = ap.parse_args()
    d.gait_lab.UPPER, d.gait_lab.LOWER = args.bovenpoot, args.onderpoot

    pak = {'format': 'bittle-link-pack', 'version': 1, 'controls': knoppen(), 'skills': []}
    doel = Path(__file__).with_name('testknoppen.json')
    doel.write_text(json.dumps(pak, indent=1), encoding='utf-8')
    print(f'{doel.name}: {len(pak["controls"])} knoppen (poten {args.bovenpoot:.0f} / {args.onderpoot:.0f} mm)')


if __name__ == '__main__':
    main()
