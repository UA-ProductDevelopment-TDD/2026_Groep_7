"""Draaigang op de plaats trainen (links; rechts = links en rechts omwisselen), met het afspelen van de robot (afspelen.py) mee.

Zoekmethode zoals train_lama.py (CEM). Beloning: draaisnelheid (graden/s) min wat hij ondertussen vooruit of opzij schuift, valt,
of voeten die niet loskomen. Elke variant loopt in 6 werelden met snelheid 1 en 6 met snelheid 2.
Gebruik:  train_draai.py [generaties] [seed] [start.json]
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
FRAMES = (8, 10, 12, 16)
SPACE = {'H': (115, 142), 'dHF': (-25, 10), 'xcF': (-10, 45), 'xcR': (-45, 10), 'stride': (30, 90), 'ratio': (-1.3, .3), 'lift': (10, 40),
         'liftR': (10, 40), 'duty': (.5, .8), 'cycle': (.6, 2.4), 'lag': (-.5, .5), 'frames': (0, 3.999)}
LO, HI = np.array([v[0] for v in SPACE.values()], float), np.array([v[1] for v in SPACE.values()], float)


def spec_van(x):
    v = dict(zip(SPACE, LO + np.clip(x, 0, 1) * (HI - LO)))
    n = FRAMES[int(v['frames'])]
    cyc = max(float(v['cycle']), n / 25.)
    lag, H, s = round(float(v['lag']), 2), round(float(v['H'])), round(float(v['stride']))
    return {'frames': n, 'order': {'LV': 0, 'RA': round(lag % 1, 2), 'RV': .5, 'LA': round((.5 + lag) % 1, 2)},
            'duty': round(float(v['duty']), 2), 'H': H, 'HF': H + round(float(v['dHF'])), 'xcF': round(float(v['xcF'])),
            'xcR': round(float(v['xcR'])), 'stride': s, 'strideL': round(float(v['ratio']) * s), 'strideR': s,
            'lift': round(float(v['lift'])), 'liftR': round(float(v['liftR'])), 'kFront': -1, 'kRear': 1,
            'fps': round(n / cyc, 1), 'cycleSeconds': round(n / round(n / cyc, 1), 3)}


def x_van(s):
    v = {**s, 'dHF': s.get('HF', s['H']) - s['H'], 'liftR': s.get('liftR', s['lift']), 'cycle': s['cycleSeconds'],
         'lag': (s['order']['RA'] + .5) % 1 - .5, 'frames': FRAMES.index(s['frames']) + .5, 'ratio': s.get('strideL', -s['stride']) / s['stride']}
    return np.clip((np.array([v[k] for k in SPACE], float) - LO) / (HI - LO), 0, 1)


def punten(m, duty):
    h = m['clearance_per_foot_mm']
    straf = sum(.2 * max(0., 15. - h[i]) for i in (0, 1)) + sum(.4 * max(0., 18. - h[i]) for i in (2, 3))
    straf += 8. * sum(max(0., c - (duty + .1)) for c in m['contact_share'])
    return (m['yaw_deg'] / 6.) - 1.5 * abs(m['speed_cm_s']) - .15 * abs(m['drift_cm']) - .3 * m['rms_tilt_deg'] - straf - (60. if m['fell'] else 0.)


_SIM = None


def score(taak):
    global _SIM
    spec, seed = taak
    try:
        frames = G.gait_frames(spec)
        if gl.frame_checks(spec, frames)['problems']:
            return -500.
    except ValueError:
        return -1000.
    _SIM = _SIM or L.LamaSim()
    rng, uit = np.random.default_rng(seed), []
    for v in (1, 2):
        baan = A.doelbaan(frames, spec['fps'], 'live', v)
        uit += [punten(gl.episode(_SIM, baan, float(gl.HZ), L.wereld(rng)), spec['duty']) for _ in range(6)]
    return float(np.mean(uit))


def main():
    gens = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    rng = np.random.default_rng(seed)
    uit = Path(__file__).with_name(f'draai_{seed}.json')
    start = json.loads(Path(sys.argv[3]).read_text(encoding='utf-8'))
    start.update(strideL=-start['stride'], strideR=start['stride'])
    mid, sig, lam = x_van(start), np.full(len(SPACE), .22), 42
    with ProcessPoolExecutor(14) as pool:
        for g in range(gens):
            zaad = int(rng.integers(1 << 30))
            xs = np.clip(mid + sig * rng.standard_normal((lam, len(SPACE))), 0, 1)
            xs[0] = mid
            scores = list(pool.map(score, [(spec_van(x), zaad) for x in xs]))
            orde = np.argsort(scores)[::-1][:10]
            w = np.log(10.5) - np.log(np.arange(1, 11))
            w /= w.sum()
            elite = xs[orde]
            sig = np.maximum(.03, .5 * sig + .5 * np.sqrt(w @ (elite - mid) ** 2))
            mid = w @ elite
            uit.write_text(json.dumps({'generatie': g + 1, 'midden': spec_van(mid), 'beste': spec_van(xs[orde[0]]), 'score': scores[orde[0]]}, indent=1), encoding='utf-8')
            print(f'gen {g + 1:2d}  beste {scores[orde[0]]:7.1f}  midden {scores[0]:7.1f}', flush=True)


if __name__ == '__main__':
    main()
