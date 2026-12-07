"""Gang 1e trainen: diagonaal-paar-gang die het naar voren geschoven zwaartepunt (verlengde nek) gebruikt.

Idee (Jolan, 2026-12-07): rechtervoor + linksachter tegelijk omhoog, de robot kantelt naar voren op de neerkomende voorpoot, dan het andere
diagonale paar. In de sim: zelfde beloning als gait_lab.py (reward/evaluate), werelden met het zwaartepunt naar voren (NECK_DX_GANG1E, een
SCHATTING [ONBEKEND]: 15 % van de schouderbasis) en extra vrijheidsgraad HF (eigen voorschouderhoogte = neus omlaag).
Gebruik (vanuit de Bittle Studio-root):  .venv\\Scripts\\python.exe dev-tools\\gang1e_train.py [gens] [uit.json]
"""
import json
import sys

import numpy as np

sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent))
import gait_lab as gl

SPACE = {'H': (110, 142), 'dHF': (-30, 6), 'xcF': (-10, 45), 'xcR': (-45, 10), 'stride': (30, 90), 'lift': (10, 30), 'duty': (.4, .75),
         'cycle': (.6, 2.0), 'lag': (-.15, .15)}


E2 = False   # --e2: de voorvoet landt gestrekt en blijft tijdens de steun vooruit van de schouder (xcF = pas/2 + marge)


def touchdown_knee(spec):
    # knie-hoek (graden, absoluut) van een voorpoot op het moment van neerzetten (begin steun, x = xcF + pas/2, hoogte -HF)
    hf = spec.get('HF', spec['H'])
    r = gl.foot_to_robot(spec['xcF'] + spec['stride'] / 2, -hf, spec['kFront'])
    return 999. if r is None else abs(r[1])


def spec_from(x, frames=16):
    v = {k: float(np.clip(x[i], *SPACE[k])) for i, k in enumerate(SPACE)}
    if E2:
        v['xcF'] = v['stride'] / 2 + v['xcF']   # in E2-modus is xcF in de zoekruimte de marge (mm) voorbij het midden
    cyc = round(v['cycle'] * frames / 2) / (frames / 2)
    lag = round(v['lag'], 2)
    H = round(v['H'])
    return {'name': 'Gang 1e', 'frames': frames, 'order': {'LV': 0, 'RA': round(lag % 1, 2), 'RV': .5, 'LA': round((.5 + lag) % 1, 2)},
            'duty': round(v['duty'], 2), 'H': H, 'HF': H + round(v['dHF']), 'xcF': round(v['xcF']), 'xcR': round(v['xcR']),
            'stride': round(v['stride']), 'lift': round(v['lift']), 'kFront': -1, 'kRear': 1, 'cycleSeconds': round(cyc, 3), 'fps': round(frames / cyc, 2)}


def main():
    gens = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    out = sys.argv[2] if len(sys.argv) > 2 else 'gang1e_out.json'
    if '--strikt' in sys.argv:   # Jolans idee letterlijk: altijd minstens een voet aan de grond (duty >= 0,5) en de neus omlaag (HF <= H)
        SPACE['duty'], SPACE['dHF'] = (.5, .75), (-30, 0)
    global E2
    if '--e2' in sys.argv:   # Gang E2: gestrekt landen (zie touchdown_knee) + voet blijft voor de schouder; straf 2 per graad knie boven 20 graden bij het neerzetten
        E2 = True
        SPACE['duty'], SPACE['dHF'], SPACE['xcF'], SPACE['H'] = (.5, .75), (-30, 0), (0, 30), (125, 145)
    gl.NECK_DX = gl.NECK_DX_GANG1E
    sim = gl.Sim()
    rng = np.random.default_rng(11)
    lo, hi = np.array([v[0] for v in SPACE.values()]), np.array([v[1] for v in SPACE.values()])
    g3 = gl.GANG3
    x0 = np.array([140, -5, 5 if E2 else g3['xcF'], -26, 51, 15, .52, .65, 0.])
    m = (x0 - lo) / (hi - lo)
    sig, diag, lam = .2, np.ones(len(m)), 12
    mu = lam // 2
    w = np.log(mu + .5) - np.log(np.arange(1, mu + 1))
    w /= w.sum()
    hist, best = [], (-1e9, None, None)
    for g in range(gens):
        drs = [gl.random_dr(rng) for _ in range(4)] + [gl.random_dr(rng, step=(8, 25)) for _ in range(2)]
        xs = np.clip(m + sig * np.sqrt(diag) * rng.standard_normal((lam, len(m))), 0, 1)
        scored = []
        for x in xs:
            spec = spec_from(lo + x * (hi - lo))
            s, agg = gl.evaluate(sim, spec, drs)
            if E2:
                s -= 2. * max(0., touchdown_knee(spec) - 20.)
            scored.append((s, x, spec, agg))
        scored.sort(key=lambda r: -r[0])
        elite = np.array([r[1] for r in scored[:mu]])
        step = (elite - m) / max(sig, 1e-6)
        diag = np.clip((.8 * diag + .2 * (w[:, None] * step ** 2).sum(0)) / np.mean(.8 * diag + .2 * (w[:, None] * step ** 2).sum(0)), .2, 5)
        succ = np.mean([r[0] for r in scored[:mu]]) > (hist[-1]['elite_mean'] if hist else -1e9)
        sig = float(np.clip(sig * (1.1 if succ else .85), .03, .4))
        m = (w[:, None] * elite).sum(0)
        if scored[0][0] > best[0]:
            best = (scored[0][0], scored[0][2], scored[0][3])
        hist.append({'gen': g, 'best': round(scored[0][0], 2), 'elite_mean': float(np.mean([r[0] for r in scored[:mu]])), 'spec': scored[0][2]})
        print(f"gen {g:2d} best {scored[0][0]:7.2f} v={scored[0][3].get('speed_cm_s')} tilt={scored[0][3].get('rms_tilt_deg')} falls={scored[0][3].get('falls')} "
              f"{json.dumps({k: scored[0][2][k] for k in ('H', 'HF', 'xcF', 'xcR', 'stride', 'lift', 'duty', 'cycleSeconds')})}", flush=True)
    rng2 = np.random.default_rng(4321)
    val = [gl.random_dr(rng2) for _ in range(16)]
    cands = [h['spec'] for h in hist[-8:]] + [spec_from(lo + m * (hi - lo)), best[1]]
    ranked = sorted(((gl.evaluate(sim, c, val)[0] - (2. * max(0., touchdown_knee(c) - 20.) if E2 else 0.), c) for c in cands), key=lambda r: -r[0])
    json.dump({'neck_dx_m': gl.NECK_DX, 'best': ranked[0][1], 'score': ranked[0][0], 'ranked': [(s, c) for s, c in ranked[:3]]}, open(out, 'w'), indent=1)
    print('BESTE', json.dumps(ranked[0][1]), 'score', round(ranked[0][0], 2), flush=True)


if __name__ == '__main__':
    main()

