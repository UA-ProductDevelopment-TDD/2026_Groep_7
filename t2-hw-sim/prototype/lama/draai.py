"""Hoe goed draait een gang als de ene kant een andere pas zet? Rooster over de verhouding, in sim-werelden met rechte nek.
  python draai.py <gang.json> [werkers]
"""
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

import afspelen as A
import lama_gang as G
import lama_sim as L

gl = L.gl
VERHOUDING = (1., .5, 0., -.5, -1.)


def proef(taak):
    spec, kant, v, aantal = taak
    frames = G.gait_frames(spec)
    baan = A.doelbaan(frames, spec['fps'], 'live', v)
    rng = np.random.default_rng(321)
    ms = [gl.episode(L.LamaSim(), baan, float(gl.HZ), L.wereld(rng)) for _ in range(aantal)]
    return {'yaw': float(np.mean([m['yaw_deg'] for m in ms])) / 6., 'vooruit': float(np.mean([m['speed_cm_s'] for m in ms])),
            'gevallen': sum(m['fell'] for m in ms), 'n': len(ms),
            'hoogte': [round(float(np.mean([m['clearance_per_foot_mm'][k] for m in ms])), 1) for k in range(4)]}


if __name__ == '__main__':
    spec = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    taken = [(G.draaispec(spec, kant, r), kant, v, 12) for kant in 'LR' for r in VERHOUDING for v in (2, 1)]
    with ProcessPoolExecutor(int(sys.argv[2]) if len(sys.argv) > 2 else 4) as pool:
        for (s, kant, v, _), m in zip(taken, pool.map(proef, taken)):
            print('UIT draai %s pas links %4d rechts %4d mm snelh%d: draait %6.1f gr/s | vooruit %5.1f cm/s | gevallen %d/%d | voeten omhoog %s' % (
                'links ' if kant == 'L' else 'rechts', s['strideL'], s['strideR'], v, m['yaw'] * (1 if kant == 'L' else 1), m['vooruit'], m['gevallen'], m['n'], m['hoogte']))
