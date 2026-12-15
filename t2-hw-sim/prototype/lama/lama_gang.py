"""Gang met een eigen paslengte links en rechts, om te draaien. Zelfde formules als gait_lab.gait_frames en gait.js
(builtinGaitVariant); nieuw zijn alleen de optionele sleutels strideL en strideR in de spec (mm; negatief = die kant duwt de andere kant op).
Draai links = linkerkant kleinere of omgekeerde pas. Hetzelfde idee werkt voor draaien op de plaats (strideL = -strideR).
"""
import math

import lama_sim as L

gl = L.gl


def gait_frames(spec):
    n = spec['frames']
    smooth = lambda u: (1 - math.cos(math.pi * u)) / 2

    def foot(front, ph, leg):
        stride = spec.get('strideL' if leg[0] == 'L' else 'strideR', spec['stride'])
        half = stride / 2
        xc = spec['xcF'] if front else spec['xcR']
        hh = spec['HF'] if front and spec.get('HF') is not None else spec['H']
        if ph < spec['duty']:
            return xc + half - stride * ph / spec['duty'], -hh
        u = (ph - spec['duty']) / (1 - spec['duty'])
        lift = spec['lift'] if front else spec.get('liftR', spec['lift'])
        return xc - half + stride * smooth(u), -hh + lift * math.sin(math.pi * u)

    out = []
    for i in range(n):
        ang = {}
        for leg, (name, front, _) in gl.LEGS.items():
            ph = ((i / n - spec['order'][leg]) % 1 + 1) % 1
            r = gl.foot_to_robot(*foot(front == 1, ph, leg), spec['kFront'] if front == 1 else spec['kRear'])
            if r is None:
                raise ValueError(f'buiten bereik: frame {i + 1} {leg}')
            for j, v in ((f'{name}-shoulder-joint', r[0]), (f'{name}-knee-joint', r[1])):
                lo, hi = gl.bounds(j)
                if not lo <= v <= hi:
                    raise ValueError(f'{j} {v:.1f} buiten {lo}..{hi} (frame {i + 1})')
                ang[j] = gl.jsround(v)
        out.append(ang)
    return out


def draaispec(spec, kant, verhouding):
    """Links draaien (kant 'L'): de linkerkant zet verhouding x de pas van de rechterkant; rechts draaien andersom."""
    s = spec['stride']
    return {**spec, 'strideL': round(verhouding * s) if kant == 'L' else s, 'strideR': round(verhouding * s) if kant == 'R' else s}
