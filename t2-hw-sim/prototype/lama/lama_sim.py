"""De lama in de physics-sim: gait_lab van het team, met nek en kop als eigen massa's in plaats van de gewone kop.

Alle gewichten en de nekhoek hieronder zijn SCHATTINGEN [ONBEKEND tot gewogen en gemeten]. Daarom trekt elke
sim-wereld ze opnieuw uit het bereik (LAMA), zodat een gang niet van een getal afhangt.
"""
import math
import os
import sys
from pathlib import Path

import numpy as np
import pybullet as p

STUDIO = Path(__file__).resolve().parents[3] / 't3-ux-ui/Bittle_Studio-master/Bittle_Studio-master'
sys.path.insert(0, str(STUDIO / 'dev-tools'))
sys.dont_write_bytecode = True
import gait_lab as gl  # noqa: E402

NEK_LENGTE = .120                 # m, uit Nek_V3.stl
NEK_VOET = (.048, .012)           # m voor en boven het midden van de romp: neck-joint in bittle.urdf
# naam: (laag, hoog, nominaal). totaal = nek met kop: ongeveer 82 g (opgegeven door het team, niet exact). Hoeveel daarvan
# in de nek zit is geschat; de rest zit bovenaan.
LAMA = {'totaal_kg': (.070, .095, .082), 'nek_kg': (.035, .058, .047), 'hoek_deg': (-5., 5., 0.)}
STOCK_KOP_KG, STOCK_KOP_X = .025, .063
ROMP_MASSA = gl.BODY_MASS - STOCK_KOP_KG
ROMP_COM_X = (gl.BODY_MASS * gl.BODY_COM_X - STOCK_KOP_KG * STOCK_KOP_X) / ROMP_MASSA


def com_achter():
    """Extra verschuiving van het zwaartepunt van de romp naar achter (m), uit de omgevingsvariabele LAMA_COM_ACHTER_MM.
    Standaard 0: de sim zoals gemeten aan de standaard Bittle. Het team zag dat de robot naar achter valt zodra een
    achterpoot omhoog gaat; hiermee kan de sim dat nabootsen."""
    return float(os.environ.get('LAMA_COM_ACHTER_MM', 0)) / 1000.


def nominaal():
    return {k: v[2] for k, v in LAMA.items()}


def wereld(rng):
    """Een willekeurige wereld van gait_lab (met servospeling, traagheid enz.) met een willekeurige lama erop."""
    dr = gl.random_dr(rng, realism=True)
    dr.update({k: float(rng.uniform(a, b)) for k, (a, b, _) in LAMA.items()})
    bereik = os.environ.get('LAMA_COM_RANGE')          # bijvoorbeeld '30,90': zwaartepunt van de romp willekeurig zo ver naar achter (mm)
    if bereik:
        lo, hi = (float(x) for x in bereik.split(','))
        dr['com_achter_mm'] = float(rng.uniform(lo, hi))
    return dr


class LamaSim(gl.Sim):
    def build(self, dr):
        lama = {**nominaal(), **{k: dr[k] for k in LAMA if k in dr}}
        maak, romp = p.createMultiBody, (gl.BODY_MASS, gl.BODY_COM_X)
        extra = dr['com_achter_mm'] / 1000. if 'com_achter_mm' in dr else com_achter()
        gl.BODY_MASS, gl.BODY_COM_X = ROMP_MASSA, ROMP_COM_X - extra

        def met_nek(*a, **k):
            if 'linkMasses' not in k:
                return maak(*a, **k)
            h = math.radians(lama['hoek_deg'])
            draai = p.getQuaternionFromEuler([0, h, 0])
            com = k['baseInertialFramePosition']         # koppelingen staan t.o.v. het zwaartepunt van de romp
            for massa, half, ver, orn in ((lama['nek_kg'], [.0175, .02, NEK_LENGTE / 2], NEK_LENGTE / 2, draai),
                                          (lama['totaal_kg'] - lama['nek_kg'], [.03, .022, .022], NEK_LENGTE + .015, [0, 0, 0, 1])):
                vorm = p.createCollisionShape(p.GEOM_BOX, halfExtents=half, physicsClientId=k['physicsClientId'])
                plek = [NEK_VOET[0] + ver * math.sin(h) - com[0], -com[1], NEK_VOET[1] + ver * math.cos(h) - com[2]]
                k['linkMasses'] = k['linkMasses'] + [massa * dr['mass']]
                k['linkCollisionShapeIndices'] = k['linkCollisionShapeIndices'] + [vorm]
                k['linkVisualShapeIndices'] = k['linkVisualShapeIndices'] + [-1]
                k['linkPositions'] = k['linkPositions'] + [plek]
                k['linkOrientations'] = k['linkOrientations'] + [orn]
                k['linkInertialFramePositions'] = k['linkInertialFramePositions'] + [[0, 0, 0]]
                k['linkInertialFrameOrientations'] = k['linkInertialFrameOrientations'] + [[0, 0, 0, 1]]
                k['linkParentIndices'] = k['linkParentIndices'] + [0]
                k['linkJointTypes'] = k['linkJointTypes'] + [p.JOINT_FIXED]
                k['linkJointAxis'] = k['linkJointAxis'] + [[0, 0, 1]]
            return maak(*a, **k)

        p.createMultiBody = met_nek
        try:
            super().build(dr)
        finally:
            p.createMultiBody = maak
            gl.BODY_MASS, gl.BODY_COM_X = romp


def meet(sim, spec, werelden):
    """Gemiddelden over de werelden; voeten in de volgorde linksvoor, rechtsvoor, rechtsachter, linksachter."""
    frames = gl.gait_frames(spec)
    ms = [gl.episode(sim, frames, spec['fps'], dr) for dr in werelden]
    gem = lambda k: np.mean([m[k] for m in ms], axis=0)
    return {'snelheid': float(gem('speed_cm_s')), 'achteruit': sum(m['speed_cm_s'] < 0 for m in ms), 'gevallen': sum(m['fell'] for m in ms),
            'op_de_grond': [round(float(v), 2) for v in gem('contact_share')], 'hoogte': [round(float(v), 1) for v in gem('clearance_per_foot_mm')],
            'kantel': float(gem('rms_tilt_deg')), 'draai': float(np.mean([abs(m['yaw_deg']) for m in ms])), 'n': len(ms)}


def toon(naam, spec, m):
    return ('%-16s steun %.2f | %5.1f cm/s | achteruit %2d/%d | gevallen %2d | op de grond LV %.2f RV %.2f RA %.2f LA %.2f | '
            'voet omhoog mm %4.1f %4.1f %4.1f %4.1f | kantelt %.1f gr | draait %.0f gr' % (
                naam, spec['duty'], m['snelheid'], m['achteruit'], m['n'], m['gevallen'], *m['op_de_grond'], *m['hoogte'], m['kantel'], m['draai']))
