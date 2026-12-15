"""Zet de dock-bewegingen in het tabblad "Bewegingen" van het Bittle Platform.

  python maak_platform.py                                   pootmaten zoals in gait_lab (95 en 55 mm)
  python maak_platform.py --bovenpoot 95 --onderpoot 55     zelf gemeten

Schrijft "dock A1 klaarzetten", "dock A2 zoeken" enz. in platform-data/motions/ van Bittle Studio, met een .gitignore
zodat ze niet in de repo komen. Stuurt niets naar de robot: jij drukt in het platform op Afspelen.
"""
import argparse
import json
import math
import xml.etree.ElementTree as ET
from pathlib import Path

import dockgedrag as d

STUDIO = Path(__file__).resolve().parents[3] / 't3-ux-ui/Bittle_Studio-master/Bittle_Studio-master'
# de 3D-robot van het platform kapt hoeken af op de grenzen van zijn URDF; de echte robot krijgt de afgekapte waarde
GRENS = {j.get('name'): [math.degrees(float(j.find('limit').get(k))) for k in ('lower', 'upper')]
         for j in ET.parse(STUDIO / 'robot-models/bittle/bittle.urdf').getroot().findall('joint')
         if j.find('limit') is not None}
# start_platform_dock.py geeft de knieen van de 3D-robot meer ruimte: Gang 1e heeft een voorknie van -51 graden
GRENS.update({naam: [-218.0, 218.0] for naam in GRENS if 'knee' in naam})
SCHEEF_MM = 5.0       # vaste scheefstand tegen het wegtrekken naar links op de echte robot (+ = neus naar rechts)
KRUIP_RONDES = 5      # zo vaak zoeken in 'zoeken en kruipen', met telkens een kruipstuk ertussen
STAP_SEC = 0.3        # bewegen van de ene stand naar de volgende
PAUZE_SEC = 0.8       # stilstaan na een stap naar de stekker: tijd om op Stop te drukken


def naar_3d(gewricht, robot):
    """Robothoek (team-nul) -> hoek van de 3D-robot, zoals translation.js, met de grenzen van de 3D-robot."""
    kant = -1 if gewricht.startswith('left') else 1
    hoek = kant * (robot - 90) if 'knee' in gewricht else -kant * robot
    laag, hoog = GRENS[gewricht]
    return round(min(hoog, max(laag, hoek)), 2)


def naar_robot(gewricht, hoek):
    """Wat het platform bij die 3D-hoek naar de servo stuurt."""
    kant = -1 if gewricht.startswith('left') else 1
    return round(kant * hoek + 90 if 'knee' in gewricht else -kant * hoek)


def reeksen(letter, opzij=False, scheef=SCHEEF_MM):
    """{naam: [(robothoeken, seconden), ...]} van een variant."""
    v = d.VARIANTEN[letter]
    cfg = d.Instellingen(115 - v.poort_verschil, 115, letter, opzij=opzij, scheef=scheef)    # houdingshoogte is precies de basis
    basis = d.houdingshoogte(cfg)
    neer = v.klaarzetten(cfg)
    klaar = [(d.rechtop(), 1.5)] + [(h, .25) for h in neer[:-1]] + [(neer[-1], 1.0)]
    zoek = []
    for _, punten in d.bewegingen(cfg) * cfg.rondes:
        vorige = None
        for u, zij, dh in punten:
            stand = v.houding(u, zij, basis + dh, cfg)
            zoek.append((stand, STAP_SEC))
            if vorige is not None and u > vorige:
                zoek.append((stand, PAUZE_SEC))
            vorige = u
    terug = d.staan_van_liggen(cfg) if letter == 'A' else [d.rechtop()]
    op = [(v.houding(0, 0, basis, cfg), 1.0), (terug[0], 1.0)] + [(h, .25) for h in terug[1:]]
    return {f'dock {letter}1 klaarzetten': klaar, f'dock {letter}2 zoeken': zoek, f'dock {letter}3 rechtstaan': op}


def zoeken_en_kruipen(scheef=SCHEEF_MM, cycli=1, rondes=KRUIP_RONDES):
    """Variant A: een korte zoekronde (drie hoogtes, om de beurt laag en ver), een stukje vooruit kruipen, opnieuw."""
    v = d.VARIANTEN['A']
    cfg = d.Instellingen(115 - v.poort_verschil, 115, 'A', opzij=False, scheef=scheef)
    basis = d.houdingshoogte(cfg)
    blokken = d.bewegingen(cfg)          # midden, lager, hoger, nog lager, nog hoger

    def zoekronde(nrs):
        uit = []
        for nr in nrs:
            vorige = None
            for u, zij, dh in blokken[nr][1]:
                stand = v.houding(u, zij, basis + dh, cfg)
                uit.append((stand, STAP_SEC))
                if vorige is not None and u > vorige:
                    uit.append((stand, PAUZE_SEC))
                vorige = u
        return uit

    rust = d.plat(0, 0, d.SCHOUDER_PLAT, cfg)
    cyclus = d.kruipen(cfg)
    kruip = [(rust, .6), (cyclus[0], .3)] + [(h, .3) for h in cyclus] * cycli + [(rust, .4), (rust, 1.0)]
    uit = []
    for ronde in range(rondes):
        uit += (kruip if ronde else []) + zoekronde((0, 1, 2) if ronde % 2 == 0 else (0, 3, 4))
    return uit

def afgekapt(frames):
    """Aantal standen waarin de 3D-robot minstens een hoek meer dan 2 graden afkapt."""
    return sum(any(abs(naar_robot(g, naar_3d(g, a)) - a) > 2 for g, a in stand.items()) for stand, _ in frames)


def beweging(naam, frames):
    return {'format': 'bittle-motion', 'version': 1, 'name': naam, 'model': 'stock', 'loop': False,
            'notes': 'Laadstation-test (t2-hw-sim/prototype/laadstation). Niet op de echte robot getest.',
            'frames': [{'pose': {g: naar_3d(g, a) for g, a in stand.items()}, 'seconds': sec} for stand, sec in frames]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--bovenpoot', type=float, default=d.gait_lab.UPPER, help='mm, schouder-as tot knie-as')
    ap.add_argument('--onderpoot', type=float, default=d.gait_lab.LOWER, help='mm, knie-as tot voetpunt')
    ap.add_argument('--scheef', type=float, default=SCHEEF_MM, help='mm tegen wegtrekken; meer = verder naar rechts, 0 = uit')
    ap.add_argument('--kruip', type=int, default=1, help='kruipcycli (ongeveer 2 cm elk in de sim) tussen twee zoekrondes')
    ap.add_argument('--opzij', action='store_true', help='ook links-rechts zoeken (standaard alleen op en neer)')
    args = ap.parse_args()
    d.gait_lab.UPPER, d.gait_lab.LOWER = args.bovenpoot, args.onderpoot

    map_ = STUDIO / 'platform-data/motions'
    map_.mkdir(parents=True, exist_ok=True)
    if not (map_ / '.gitignore').exists():
        (map_ / '.gitignore').write_text('# lokale dock-test, niet voor de repo\n.gitignore\ndock *\n', encoding='utf-8')
    for letter in 'A':     # B en C: de 3D-robot kapt hun voorknieen af
        alles = reeksen(letter, args.opzij, args.scheef)
        alles[f'dock {letter}2 zoeken en kruipen'] = zoeken_en_kruipen(args.scheef, args.kruip)
        for naam, frames in alles.items():
            assert len(frames) <= 500, (naam, len(frames))
            (map_ / f'{naam}.json').write_text(json.dumps(beweging(naam, frames), indent=1), encoding='utf-8')
            print(f'{naam}: {len(frames)} standen, {sum(s for _, s in frames):.0f} s, {afgekapt(frames)} afgekapt')


if __name__ == '__main__':
    main()
