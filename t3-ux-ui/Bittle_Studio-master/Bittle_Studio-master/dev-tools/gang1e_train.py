"""Gang 1e trainen: diagonaal-paar-gang die het naar voren geschoven zwaartepunt (verlengde nek) gebruikt.

Idee (Jolan, 2026-12-07): rechtervoor + linksachter tegelijk omhoog, de robot kantelt naar voren op de neerkomende voorpoot, dan het andere
diagonale paar. In de sim: zelfde beloning als gait_lab.py (reward/evaluate), werelden met het zwaartepunt naar voren (NECK_DX_GANG1E, een
SCHATTING [ONBEKEND]: 15 % van de schouderbasis) en extra vrijheidsgraad HF (eigen voorschouderhoogte = neus omlaag).
Gebruik (vanuit de Bittle Studio-root):  .venv\\Scripts\\python.exe dev-tools\\gang1e_train.py [gens] [uit.json]
Varianten: --strikt (1e), --e2, --3e / --3e-voor, --4e (meer schouderbeweging voor obstakels en oneffen terrein), --seed=<n>.
"""
import json
import sys

import numpy as np

sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent))
import gait_lab as gl

SPACE = {'H': (110, 142), 'dHF': (-30, 6), 'xcF': (-10, 45), 'xcR': (-45, 10), 'stride': (30, 90), 'lift': (10, 30), 'duty': (.4, .75),
         'cycle': (.6, 2.0), 'lag': (-.15, .15)}


E2 = False   # --e2: de voorvoet landt gestrekt en blijft tijdens de steun vooruit van de schouder (xcF = pas/2 + marge)

# --3e (Gang 3e, 2026-12-10): 1e met grotere pas en vooral hogere zwaai. Op de robot sleept bij 1e de achterpoot: in de sim (8 werelden,
# verlengde nek) raken de achtervoeten 65 % van de tijd de grond i.p.v. 51 % (steunfractie) en komen ze maar 11-12 mm omhoog (voor 23-28).
# Daarom: eigen zwaaihoogte achter (liftR), pas minstens 55 mm, en straf op slepende achtervoeten en op sprongen tussen frames.
E3 = False
W_REAR_CONTACT, W_REAR_CLEAR, REAR_CLEAR_MM = 40., .5, 22.   # straf per 1 (=100 %) contact boven steun+5 %, per mm achter-voethoogte onder 22 mm
MAX_JUMP, W_JUMP = 30., 2.                                    # graden per gewricht tussen twee frames; straf per graad erboven


FRONT_TOO = False      # --3e-voor: dezelfde sleepstraf ook vooraan (run 1 van 3e met pas 71 mm loste het achteraan op, maar liet de voorvoeten slepen)
FRONT_CLEAR_MM = 15.   # met de krab-voorknie (grens -75) is vooraan niet veel meer zwaai mogelijk bij een grote pas


# --4e (Gang 4e, 2026-12-10): 1e met veel meer schouderbeweging, voor grotere obstakels en oneffen terrein. Bij 1e draaien de schouders
# maar 21,6 deg (voor) en 20,2 deg (achter) per cyclus (Gang K5: 34); de voorknie zit dan al op -74,7 van de -75 grens. Daarom:
# straf per graad schouderzwaai onder SWING_MIN (voor- en achterpoten apart), een kleine bonus erboven (tot SWING_CAP), eigen zwaaihoogte
# achter (liftR), de sleep- en sprongstraf van 3e, en trainen in werelden met steentjes en drempels in plaats van vooral een vlakke vloer.
E4 = False
SWING_MIN, SWING_CAP, W_SWING, W_SWING_BONUS = 32., 40., 1.5, .3   # graden (max - min van de schouderhoek over een cyclus)


def shoulder_swing(spec):
    """(voor, achter): grootste schouderzwaai in graden (max - min over de frames) van de voor- en de achterpoten."""
    fr = gl.gait_frames(spec)
    sw = {True: 0., False: 0.}
    for name, front, _ in gl.LEGS.values():
        s = [f[f'{name}-shoulder-joint'] for f in fr]
        sw[front == 1] = max(sw[front == 1], max(s) - min(s))
    return round(sw[True], 1), round(sw[False], 1)


def swing_term(spec):
    """Positief = goed: bonus voor schouderzwaai boven SWING_MIN (tot SWING_CAP), straf eronder; voor en achter apart."""
    t = 0.
    for sw in shoulder_swing(spec):
        t += W_SWING_BONUS * min(max(0., sw - SWING_MIN), SWING_CAP - SWING_MIN) - W_SWING * max(0., SWING_MIN - sw)
    return t


def terrain_worlds(rng):
    """4e: per generatie 2 vlakke werelden, 2 met steentjes (4-10 mm) en 2 met een drempel van 10-25 mm."""
    return ([gl.random_dr(rng) for _ in range(2)] + [gl.random_dr(rng, rough=True) for _ in range(2)]
            + [gl.random_dr(rng, step=(10, 25)) for _ in range(2)])


def rear_penalty(m, duty):
    rc = (m['contact_share'][2] + m['contact_share'][3]) / 2          # RA, LA
    rcl = (m['clearance_per_foot_mm'][2] + m['clearance_per_foot_mm'][3]) / 2
    pen = W_REAR_CONTACT * max(0., rc - (duty + .05)) + W_REAR_CLEAR * max(0., REAR_CLEAR_MM - rcl)
    if FRONT_TOO:
        fc = (m['contact_share'][0] + m['contact_share'][1]) / 2      # LV, RV
        fcl = (m['clearance_per_foot_mm'][0] + m['clearance_per_foot_mm'][1]) / 2
        pen += W_REAR_CONTACT * max(0., fc - (duty + .05)) + W_REAR_CLEAR * max(0., FRONT_CLEAR_MM - fcl)
    return pen


def max_jump(spec):
    fr = gl.gait_frames(spec)
    n = len(fr)
    return max(abs(fr[(i + 1) % n][j] - fr[i][j]) for i in range(n) for j in fr[i])


def score(sim, spec, drs):
    """gait_lab evaluate; in 3e- en 4e-modus met de achterpoot-straf per wereld en de sprongstraf, in 4e-modus ook de schouderzwaai."""
    if not (E3 or E4):
        return gl.evaluate(sim, spec, drs)
    s, agg = gl.evaluate(sim, spec, drs, rew=lambda m: gl.reward(m) - rear_penalty(m, spec['duty']))
    if 'error' not in agg:
        agg['max_jump_deg'] = round(max_jump(spec), 1)
        s -= W_JUMP * max(0., agg['max_jump_deg'] - MAX_JUMP)
        if E4:
            agg['shoulder_swing_deg'] = list(shoulder_swing(spec))
            s += swing_term(spec)
    return s, agg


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
    spec = {'name': 'Gang 4e' if E4 else 'Gang 3e' if E3 else 'Gang 1e', 'frames': frames, 'order': {'LV': 0, 'RA': round(lag % 1, 2), 'RV': .5, 'LA': round((.5 + lag) % 1, 2)},
            'duty': round(v['duty'], 2), 'H': H, 'HF': H + round(v['dHF']), 'xcF': round(v['xcF']), 'xcR': round(v['xcR']),
            'stride': round(v['stride']), 'lift': round(v['lift']), 'kFront': -1, 'kRear': 1, 'cycleSeconds': round(cyc, 3), 'fps': round(frames / cyc, 2)}
    if 'liftR' in v:
        spec['liftR'] = round(v['liftR'])
    return spec


_SIM = None


def _init_worker(flags):
    """--par=N: elk proces krijgt dezelfde modus (E2/E3/E4, zoekruimte, verlengde nek) en een eigen PyBullet-sim."""
    global E2, E3, E4, FRONT_TOO, _SIM
    E2, E3, E4, FRONT_TOO = flags['E2'], flags['E3'], flags['E4'], flags['FRONT_TOO']
    SPACE.clear()
    SPACE.update(flags['SPACE'])
    gl.NECK_DX = gl.NECK_DX_GANG1E
    _SIM = gl.Sim()


def _score_job(job):
    return score(_SIM, *job)


def score_many(pool, sim, jobs):
    """[(spec, worlds), ...] -> [(score, agg), ...]; parallel als er een pool is (zelfde uitkomst als na elkaar)."""
    return list(pool.map(_score_job, jobs)) if pool else [score(sim, *j) for j in jobs]


def main():
    gens = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    out = sys.argv[2] if len(sys.argv) > 2 else 'gang1e_out.json'
    if '--strikt' in sys.argv:   # Jolans idee letterlijk: altijd minstens een voet aan de grond (duty >= 0,5) en de neus omlaag (HF <= H)
        SPACE['duty'], SPACE['dHF'] = (.5, .75), (-30, 0)
    global E2, E3, E4, FRONT_TOO
    FRONT_TOO = '--3e-voor' in sys.argv
    if '--4e' in sys.argv:   # Gang 4e: strikt (zoals 1e), grote pas toegelaten, eigen zwaai achter; schouderzwaai en terrein in de score
        E4 = True
        SPACE['duty'], SPACE['dHF'], SPACE['stride'], SPACE['lift'] = (.5, .75), (-30, 0), (55, 95), (10, 30)
        SPACE['liftR'] = (15, 40)
        SPACE['cycle'] = (.5, 1.)   # run 1 (cyclus tot 2 s) ontweek de grote zwaai door traag te lopen en haalde zo nooit de drempel
    if '--3e' in sys.argv or FRONT_TOO:   # Gang 3e: strikt (zoals 1e), pas >= 55 mm, hogere zwaai voor, eigen (hogere) zwaai achter
        E3 = True
        SPACE['duty'], SPACE['dHF'], SPACE['stride'], SPACE['lift'] = (.5, .75), (-30, 0), (55, 90), (12, 30)
        SPACE['liftR'] = (18, 40)
    if '--e2' in sys.argv:   # Gang E2: gestrekt landen (zie touchdown_knee) + voet blijft voor de schouder; straf 2 per graad knie boven 20 graden bij het neerzetten
        E2 = True
        SPACE['duty'], SPACE['dHF'], SPACE['xcF'], SPACE['H'] = (.5, .75), (-30, 0), (0, 30), (125, 145)
    gl.NECK_DX = gl.NECK_DX_GANG1E
    sim = gl.Sim()
    seed = next((int(a.split('=')[1]) for a in sys.argv if a.startswith('--seed=')), 11)
    rng = np.random.default_rng(seed)
    lo, hi = np.array([v[0] for v in SPACE.values()]), np.array([v[1] for v in SPACE.values()])
    g3 = gl.GANG3
    if E3:   # start: Gang 1e (xcF 21, xcR -26, steun .51, cyclus .625, fase) met pas 70, zwaai voor 16 en achter 26 mm, H 136 = HF
        # (geldig startpunt gezocht: met de krab-voorknie (grens -75) laat een pas van 70 mm voor maar ~16 mm zwaai toe; achter is er ruimte)
        x0 = np.array([136, 0, 21, -26, 70, 16, .52, .625, -.09, 26])
    elif E4:   # start: tempo en fase van Gang 1e, houding voor ~30 deg schouderzwaai voor en ~35 achter, steun 68 %
        # (beste uit een rooster van 108 varianten op 12 terreinwerelden: 13,3 cm/s, kanteling 3,6 deg, 3 van 4 drempels; 1e: 0 van 4)
        x0 = np.array([140, 0, 9, -10, 72, 14, .68, .625, -.09, 26])
    else:
        x0 = np.array([140, -5, 5 if E2 else g3['xcF'], -26, 51, 15, .52, .65, 0.])
    start = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--start=')), None)
    if start and (E3 or E4):   # --start=<uit.json van een vorige 3e/4e-run>: verder zoeken vanaf diens beste gang
        b = json.load(open(start, encoding='utf-8'))['best']
        x0 = np.array([b['H'], b['HF'] - b['H'], b['xcF'], b['xcR'], b['stride'], b['lift'], b['duty'], b['cycleSeconds'],
                       (b['order']['RA'] + .5) % 1 - .5, b['liftR']])
    par = next((int(a.split('=')[1]) for a in sys.argv if a.startswith('--par=')), 0)
    pool = None
    if par > 1:
        from concurrent.futures import ProcessPoolExecutor
        pool = ProcessPoolExecutor(par, initializer=_init_worker,
                                   initargs=({'E2': E2, 'E3': E3, 'E4': E4, 'FRONT_TOO': FRONT_TOO, 'SPACE': dict(SPACE)},))
    m = (x0 - lo) / (hi - lo)
    sig, diag, lam = (.12 if E4 else .2), np.ones(len(m)), 12
    mu = lam // 2
    w = np.log(mu + .5) - np.log(np.arange(1, mu + 1))
    w /= w.sum()
    hist, best = [], (-1e9, None, None)
    for g in range(gens):
        # 4e: 12 werelden per generatie (run 1 met 6 was te ruizig: een gang die toevallig niet viel, won)
        drs = terrain_worlds(rng) + terrain_worlds(rng) if E4 else [gl.random_dr(rng) for _ in range(4)] + [gl.random_dr(rng, step=(8, 25)) for _ in range(2)]
        xs = np.clip(m + sig * np.sqrt(diag) * rng.standard_normal((lam, len(m))), 0, 1)
        specs = [spec_from(lo + x * (hi - lo)) for x in xs]
        scored = []
        for x, spec, (s, agg) in zip(xs, specs, score_many(pool, sim, [(sp, drs) for sp in specs])):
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
              f"contact={scored[0][3].get('contact_share')} clear={scored[0][3].get('clearance_per_foot_mm')} jump={scored[0][3].get('max_jump_deg')} "
              f"swing={scored[0][3].get('shoulder_swing_deg')} step={scored[0][3].get('crossed_step')} "
              f"{json.dumps({k: scored[0][2].get(k) for k in ('H', 'HF', 'xcF', 'xcR', 'stride', 'lift', 'liftR', 'duty', 'cycleSeconds')})}", flush=True)
    rng2 = np.random.default_rng(4321)
    val = sum((terrain_worlds(rng2) for _ in range(3)), []) if E4 else [gl.random_dr(rng2) for _ in range(16)]
    cands = [h['spec'] for h in hist[-8:]] + [spec_from(lo + m * (hi - lo)), best[1]]
    vs = score_many(pool, sim, [(c, val) for c in cands])
    ranked = sorted(((v[0] - (2. * max(0., touchdown_knee(c) - 20.) if E2 else 0.), c) for v, c in zip(vs, cands)), key=lambda r: -r[0])
    doc = {'neck_dx_m': gl.NECK_DX, 'best': ranked[0][1], 'score': ranked[0][0], 'ranked': [(s, c) for s, c in ranked[:3]]}
    if E3 or E4:   # vaste testset (verlengde nek), Gang 3e/4e naast Gang 1e
        ts = gl.test_set()
        for key, spec in (('test_best', ranked[0][1]), ('test_gang1e', gl.SPECS['gang1e'])):
            doc[key] = {k: v[1] for k, v in zip(ts, score_many(pool, sim, [(spec, d) for d in ts.values()]))}
        doc['checks'] = gl.frame_checks(ranked[0][1], gl.gait_frames(ranked[0][1]))
    json.dump(doc, open(out, 'w'), indent=1)
    print('BESTE', json.dumps(ranked[0][1]), 'score', round(ranked[0][0], 2), flush=True)


if __name__ == '__main__':
    main()

