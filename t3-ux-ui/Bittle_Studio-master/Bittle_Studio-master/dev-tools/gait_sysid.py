"""Systeemidentificatie voor gait_lab: zoek de simulatie-parameters die de metingen aan de echte robot het best nabootsen.

De sim is te stabiel (Gang 3 valt nooit, de echte robot waggelt en valt). Dit script leest een JSON met metingen
(zie dev-tools/gait_metingen.example.json en docs/loop-training.md par. 6) en past met dezelfde soort separabele CMA-ES
de parameters mu, koppel, snelheid, vertraging, speling, dode zone en servo-bandbreedte aan, zodat sim en robot per gang
dezelfde snelheid, drift, valfractie (en eventueel kanteling uit de IMU-log) geven.

Gebruik (vanuit de Bittle Studio-root):
  .venv\\Scripts\\python.exe dev-tools\\gait_sysid.py check  metingen.json            # wat is ingevuld, wat ontbreekt
  .venv\\Scripts\\python.exe dev-tools\\gait_sysid.py fit    metingen.json [gens] [uit.json] [lam] [werelden]
  .venv\\Scripts\\python.exe dev-tools\\gait_sysid.py selftest [gens]                  # synthetische metingen, test de pijplijn

Zonder ingevulde metingen weigert `fit`: er is dan niets om aan te passen. De zoekgrenzen hieronder zijn SCHATTINGEN
([ONBEKEND] tot gemeten); de uitkomst is alleen zo goed als de metingen en kan meerdere gelijkwaardige oplossingen hebben
(zie 'spread' in de uitvoer: een grote spreiding = die parameter is niet te bepalen uit deze metingen).
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gait_lab as gl   # noqa: E402

# parameter -> (low, high). ESTIMATES. torque is a factor on SERVO['torque'] (0.29 Nm, unconfirmed); wider than random_dr on purpose:
# in gait_lab the sim only starts to fall at a torque factor of about 0.1 (own ablation 2026-12-02), well below the 0.7..1.1 used for training.
PARAMS = {'mu': (.15, 1.0), 'torque': (.05, 1.2), 'speed': (100., 500.), 'delay_ms': (0., 150.),
          'backlash_deg': (0., 4.), 'deadband_deg': (0., 2.), 'servo_bw_hz': (2., 20.)}
SIGMA = {'speed': lambda v: max(.5, .15 * v), 'drift': 5., 'fell': .25, 'tilt': 2.}   # tolerance (cm/s, cm/m, fraction, deg) per error term
WALK_S = 6.


# ---------------------------------------------------------------- reading the measurements
def _num(x):
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None


def summarise(doc):
    """{gang: {'speed','drift','fell','tilt','n'}} from the measurement JSON; a missing quantity is None (skipped in the fit)."""
    out = {}
    for key, g in doc.get('gangen', {}).items():
        sp, dr, fl, tl = [], [], [], []
        for t in g.get('proeven', []):
            fell = t.get('viel')
            if isinstance(fell, bool):
                fl.append(1. if fell else 0.)
            v = _num(t.get('snelheid_cm_s'))
            if v is None and _num(t.get('tijd_s')):
                v = 100 * (_num(t.get('afstand_m')) or 1.) / _num(t['tijd_s'])
            if v is not None and fell is not True:
                sp.append(v)
            d = _num(t.get('drift_cm_per_m'))
            if d is not None:
                dr.append(abs(d))
            log = t.get('imu_log')
            if log and len(log) >= 5:
                a = np.array([[float(r[1]), float(r[2])] for r in log])    # rows: [t_s, roll_deg, pitch_deg]
                a = a - a.mean(0)                                          # remove the static IMU offset
                tl.append(float(np.sqrt((a ** 2).sum(1).mean())))
        n = sum(1 for _ in (sp, dr, fl, tl) if _)
        if n:
            out[key] = {'speed': float(np.mean(sp)) if sp else None, 'drift': float(np.mean(dr)) if dr else None,
                        'fell': float(np.mean(fl)) if fl else None, 'tilt': float(np.mean(tl)) if tl else None,
                        'n_trials': len(g.get('proeven', []))}
    return out


# ---------------------------------------------------------------- simulation of one gait with candidate parameters
def make_worlds(n, vbat=None):
    """Common random worlds (mass, COM, tilt, joint offsets, foot friction ... are nuisance parameters), fixed for the whole fit."""
    ws = []
    for i in range(n):
        d = gl.random_dr(np.random.default_rng(5000 + i), (.4, .4), realism=True)
        if vbat:
            d['vbat'] = vbat
        ws.append(d)
    return ws


def apply(world, prm):
    d = dict(world)
    d.update({k: float(v) for k, v in prm.items()})
    return d


def sim_stats(sim, gang, prm, worlds):
    frames = gl.gait_frames(gl.SPECS[gang])
    fps = gl.SPECS[gang]['fps']
    ms = [gl.episode(sim, frames, fps, apply(w, prm), walk_s=WALK_S) for w in worlds]
    ok = [m for m in ms if not m['fell']]
    sp = [m['speed_cm_s'] for m in ok]
    dpm = [abs(m['drift_cm']) / max(.05, m['speed_cm_s'] * WALK_S / 100) for m in ok]
    return {'speed': float(np.mean(sp)) if sp else 0., 'drift': float(np.mean(dpm)) if dpm else 0.,
            'fell': float(np.mean([m['fell'] for m in ms])), 'tilt': float(np.mean([m['rms_tilt_deg'] for m in ms]))}


def loss(sim, meas, x, worlds):
    prm = {k: lo + float(np.clip(x[i], 0, 1)) * (hi - lo) for i, (k, (lo, hi)) in enumerate(PARAMS.items())}
    tot, n = 0., 0
    for gang, m in meas.items():
        s = sim_stats(sim, gang, prm, worlds)
        if m['speed'] is not None:
            tot += ((s['speed'] - m['speed']) / SIGMA['speed'](m['speed'])) ** 2
            n += 1
        if m['drift'] is not None:
            tot += ((s['drift'] - m['drift']) / SIGMA['drift']) ** 2
            n += 1
        if m['fell'] is not None:
            tot += ((s['fell'] - m['fell']) / SIGMA['fell']) ** 2
            n += 1
        if m['tilt'] is not None:
            tot += ((s['tilt'] - m['tilt']) / SIGMA['tilt']) ** 2
            n += 1
    return tot / max(1, n)


# ---------------------------------------------------------------- separable CMA-ES (same scheme as gait_lab.optimise), minimising
def cma_min(f, dim, gens=20, lam=12, seed=3, sig=.3):
    rng = np.random.default_rng(seed)
    mu = lam // 2
    w = np.log(mu + .5) - np.log(np.arange(1, mu + 1))
    w /= w.sum()
    m, diag = np.full(dim, .5), np.ones(dim)
    best, prev, last_elite = (1e18, None), None, None
    for g in range(gens):
        z = rng.standard_normal((lam, dim))
        xs = np.clip(m + sig * np.sqrt(diag) * z, 0, 1)
        sc = sorted(((f(x), tuple(x)) for x in xs), key=lambda r: r[0])
        elite = np.array([r[1] for r in sc[:mu]])
        step = (elite - m) / max(sig, 1e-6)
        diag = np.clip((.8 * diag + .2 * (w[:, None] * step ** 2).sum(0)) / np.mean(.8 * diag + .2 * (w[:, None] * step ** 2).sum(0)), .2, 5)
        em = float(np.mean([r[0] for r in sc[:mu]]))
        sig = float(np.clip(sig * (1.1 if prev is None or em < prev else .85), .03, .4))
        prev, m, last_elite = em, (w[:, None] * elite).sum(0), elite
        if sc[0][0] < best[0]:
            best = (sc[0][0], np.array(sc[0][1]))
        print(f'gen {g:2d} best {sc[0][0]:7.3f} elite {em:7.3f} sigma {sig:.3f}', flush=True)
    return best, last_elite


def denorm(x):
    return {k: round(lo + float(x[i]) * (hi - lo), 3) for i, (k, (lo, hi)) in enumerate(PARAMS.items())}


def fit(meas, gens=20, lam=12, n_worlds=4, out=None, vbat=None, seed=3):
    sim = gl.Sim()
    worlds = make_worlds(n_worlds, vbat)
    (b, x), elite = cma_min(lambda x: loss(sim, meas, x, worlds), len(PARAMS), gens, lam, seed)
    prm = denorm(x)
    check = {g: {'gemeten': meas[g], 'sim': {k: round(v, 2) for k, v in sim_stats(sim, g, prm, worlds).items()}} for g in meas}
    spread = {k: round(float(np.std(elite[:, i]) * (hi - lo)), 3) for i, (k, (lo, hi)) in enumerate(PARAMS.items())}
    doc = {'params': prm, 'loss': round(float(b), 4), 'per_gang': check, 'spread_elite': spread,
           'opmerking': 'Schattingen uit een fit op weinig metingen. Grote spreiding = parameter niet bepaald. Torque is een factor op 0.29 Nm (onbevestigd).',
           'instellingen': {'gens': gens, 'lam': lam, 'werelden': n_worlds, 'walk_s': WALK_S, 'sigma': {k: (v if not callable(v) else '0.15*v, min 0.5') for k, v in SIGMA.items()}}}
    if out:
        Path(out).write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding='utf-8')
    print(json.dumps(doc, indent=1, ensure_ascii=False))
    return doc


# ---------------------------------------------------------------- CLI
def main():
    a = sys.argv[1:]
    if not a or a[0] not in ('check', 'fit', 'selftest'):
        print(__doc__)
        return
    if a[0] == 'selftest':
        # SYNTHETIC data: made from known parameters, only to test the pipeline (not robot data!)
        truth = {'mu': .35, 'torque': .3, 'speed': 250., 'delay_ms': 40., 'backlash_deg': 1.5, 'deadband_deg': .5, 'servo_bw_hz': 6.}
        sim = gl.Sim()
        ws = make_worlds(6)
        meas = {g: dict(sim_stats(sim, g, truth, ws), n_trials=3) for g in ('gang3', 'gang7', 'gang7b')}
        print('SYNTHETISCH, echt = ', truth, '\n', json.dumps(meas, indent=1))
        fit(meas, gens=int(a[1]) if len(a) > 1 else 6, lam=8, n_worlds=3)
        return
    doc = json.loads(Path(a[1]).read_text(encoding='utf-8'))
    meas = summarise(doc)
    if not meas:
        print('GEEN ingevulde metingen in', a[1], '- niets om aan te passen. Vul per gang minstens snelheid of viel in (zie de uitleg in het bestand).')
        sys.exit(2)
    unknown = [g for g in meas if g not in gl.SPECS]
    if unknown:
        print('Onbekende gang(en):', unknown, 'bekend:', list(gl.SPECS))
        sys.exit(2)
    print('Metingen per gang:', json.dumps(meas, indent=1))
    if a[0] == 'check':
        return
    vb = _num(doc.get('meta', {}).get('batterij_V'))
    fit(meas, gens=int(a[2]) if len(a) > 2 else 20, out=a[3] if len(a) > 3 else 'gait_sysid_out.json',
        lam=int(a[4]) if len(a) > 4 else 12, n_worlds=int(a[5]) if len(a) > 5 else 4, vbat=vb)


if __name__ == '__main__':
    main()
