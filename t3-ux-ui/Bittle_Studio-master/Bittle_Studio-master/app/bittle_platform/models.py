"""Robot models the 3D twin can show: the stock Bittle, the team's crab legs (front knees forward) and the hardware
team's longer upper legs Try 2 and Try 3 (bittle_platform/newlegs.py).

The crab model is the URDF the leg-design code writes (coop/legs.py); the page loads it like the stock file and works
out the leg positions itself (forward kinematics), so the twin needs no physics.
"""
from bittle_platform import newlegs
from coop import config
from coop import legs as leg_design
from engine import asset_url

DESCRIPTIONS = {
    'stock': ('Bittle (standaard)', 'Bittle X zoals geleverd: alle knieën naar achter.'),
    'crab': ('Krabpoten', 'Langere poten, voorknieën naar voor en achterknieën naar achter, 15° naar buiten.'),
    'try2': ('Nieuwe bovenpoot Try 2', 'Bovenpoot Try 2 van het hardwareteam: balk + opzetstuk (assembly-STL), schouder-knie 95,1 mm i.p.v. 50 mm (tipmiddens, aanname). '
             'Knieën naar achter. Kniesservo (P2S), montagerichting en massa [ONBEKEND], zie docs/nieuwe-poten.md.'),
    'try3': ('Nieuwe bovenpoot Try 3', 'Bovenpoot Try 3 van het hardwareteam: schouder-knie 59,8 mm i.p.v. 50 mm (gemeten uit de STL). '
             'Knieën naar achter. Montagerichting en massa [ONBEKEND], zie docs/nieuwe-poten.md.'),
}


def models():
    """[{id, name, description, urdf}] with the URL of each model's URDF (the crab file is written when missing)."""
    files = {'stock': leg_design.BITTLE / 'bittle.urdf', 'crab': leg_design.generate(config.LEG_PRESETS['crab']['legs']),
             'try2': newlegs.ensure('try2'), 'try3': newlegs.ensure('try3')}
    return [{'id': key, 'name': name, 'description': text, 'urdf': asset_url(files[key])}
            for key, (name, text) in DESCRIPTIONS.items()]
