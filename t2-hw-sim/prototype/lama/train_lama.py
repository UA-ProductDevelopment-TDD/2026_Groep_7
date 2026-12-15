"""Gang trainen voor de lama, met het afspelen van de echte robot (afspelen.py, "live") mee in de sim.

Zoekmethode (CEM): per generatie een reeks varianten proberen, de beste kwart bewaren, daar rond verder zoeken.
Elke variant loopt in 6 werelden met snelheid 1 en 6 met snelheid 2, met willekeurige lama-gewichten.
Straf als een voet niet loskomt, langer dan bedoeld op de grond blijft, of de robot achteruit gaat.
Gebruik:  <studio>/.venv/Scripts/python.exe train_lama.py [generaties] [seed] [achtervoet_mm] [start.json]
"""
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

import afspelen as A
import lama_sim as L

gl = L.gl
VOET_MM = 18.                                               # zo hoog moet elke voorvoet minstens komen in de sim
ACHTER_MM = float(sys.argv[3]) if len(sys.argv) > 3 else 24.   # en elke achtervoet (die slepen op de robot)
FRAMES = (8, 10, 12, 16)
SPACE = {'H': (115, 142), 'dHF': (-25, 10), 'xcF': (-10, 45), 'xcR': (-45, 10), 'stride': (25, 80), 'lift': (10, 40),
         'liftR': (10, 40), 'duty': (.5, .8), 'cycle': (.6, 2.4), 'lag': (-.5, .5), 'frames': (0, 3.999)}
LO, HI = np.array([v[0] for v in SPACE.values()], float), np.array([v[1] for v in SPACE.values()], float)


def spec_van(x):
    v = dict(zip(SPACE, LO + np.clip(x, 0, 1) * (HI - LO)))
    n = FRAMES[int(v['frames'])]
    cyc = max(float(v['cycle']), n / 25.)
    lag, H = round(float(v['lag']), 2), round(float(v['H']))
    return {'frames': n, 'order': {'LV': 0, 'RA': round(lag % 1, 2), 'RV': .5, 'LA': round((.5 + lag) % 1, 2)},
            'duty': round(float(v['duty']), 2), 'H': H, 'HF': H + round(float(v['dHF'])), 'xcF': round(float(v['xcF'])),
            'xcR': round(float(v['xcR'])), 'stride': round(float(v['stride'])), 'lift': round(float(v['lift'])),
            'liftR': round(float(v['liftR'])), 'kFront': -1, 'kRear': 1, 'fps': round(n / cyc, 1), 'cycleSeconds': round(n / round(n / cyc, 1), 3)}


def x_van(s):
    v = {**s, 'dHF': s.get('HF', s['H']) - s['H'], 'liftR': s.get('liftR', s['lift']), 'cycle': s['cycleSeconds'],
         'lag': (s['order']['RA'] + .5) % 1 - .5, 'frames': FRAMES.index(s['frames']) + .5}
    return np.clip((np.array([v[k] for k in SPACE], float) - LO) / (HI - LO), 0, 1)


def straf(m, duty):
    h = m['clearance_per_foot_mm']                            # volgorde: LV, RV, RA, LA
    p = sum(.25 * max(0., VOET_MM - h[i]) for i in (0, 1)) + sum(.6 * max(0., ACHTER_MM - h[i]) for i in (2, 3))
    p += .5 * max(0., m['rms_tilt_deg'] - 6.)                 # niet te veel kantelen (de robot viel bij het opheffen naar achter)
    p += 10. * sum(max(0., c - (duty + .08)) for c in m['contact_share'])
    return p + (15. if m['speed_cm_s'] < .5 else 0.)


_SIM = None


def score(taak):
    global _SIM
    spec, seed = taak
    try:
        if gl.frame_checks(spec, gl.gait_frames(spec))['problems']:
            return -500.
    except ValueError:
        return -1000.
    _SIM = _SIM or L.LamaSim()
    frames, rng, punten = gl.gait_frames(spec), np.random.default_rng(seed), []
    for snelheid in (1, 2):
        baan = A.doelbaan(frames, spec['fps'], 'live', snelheid)
        for _ in range(6):
            m = gl.episode(_SIM, baan, float(gl.HZ), L.wereld(rng))
            punten.append(gl.reward(m) - straf(m, spec['duty']))
    return float(np.mean(punten))


def main():
    gens = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    rng = np.random.default_rng(seed)
    uit = Path(__file__).with_name(f'gang_lama_achter{int(ACHTER_MM)}_{seed}.json')
    if len(sys.argv) > 4:                                      # start: een eerdere gang (bijvoorbeeld Lama 1)
        start = json.loads(Path(sys.argv[4]).read_text(encoding='utf-8'))
    else:
        start = dict(gl.SPECS['gang1e'])
        start.update(cycleSeconds=1.6, fps=10., frames=16)     # start: Gang 1e, maar zo traag dat de robot kan volgen
    mid, sig, lam = x_van(start), np.full(len(SPACE), .22), 42
    beste = (-1e9, None)
    with ProcessPoolExecutor(14) as pool:
        for g in range(gens):
            wereldzaad = int(rng.integers(1 << 30))
            xs = np.clip(mid + sig * rng.standard_normal((lam, len(SPACE))), 0, 1)
            xs[0] = mid
            scores = list(pool.map(score, [(spec_van(x), wereldzaad) for x in xs]))
            orde = np.argsort(scores)[::-1][:10]
            w = np.log(10.5) - np.log(np.arange(1, 11))
            w /= w.sum()
            elite = xs[orde]
            nieuw = w @ elite
            sig = np.maximum(.03, .5 * sig + .5 * np.sqrt(w @ (elite - mid) ** 2))
            mid = nieuw
            beste = (scores[orde[0]], spec_van(xs[orde[0]]))
            uit.write_text(json.dumps({'generatie': g + 1, 'midden': spec_van(mid), 'beste': beste[1], 'score': beste[0]}, indent=1), encoding='utf-8')
            print(f'gen {g + 1:2d}  beste {scores[orde[0]]:7.1f}  midden {scores[0]:7.1f}', flush=True)


if __name__ == '__main__':
    main()
