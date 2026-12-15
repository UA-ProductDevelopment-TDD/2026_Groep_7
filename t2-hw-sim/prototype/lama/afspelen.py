"""Hoe de echte robot een gang ontvangt, nagebootst op de lama-sim.

Bron: shared/vorige-jaren/OpenCatEsp32-Quadruped-Robot-main.zip (firmware "251121"), src/motion.h transform() en
src/skill.h; platform: app/web/platform/gait.js en robot.js. De robot draait een nieuwere firmware (B10_260527),
dus dit is een MODEL dat op de echte robot nagekeken moet worden.

  live   = "Live op robot": elk beeld is een I-pakket. De robot schuift er met een cosinus naartoe in
           (grootste verschil in graden / snelheid) stappen van 8 ms en neemt daarna het nieuwste beeld.
           snelheid = 2 (opstartwaarde) of 1 (na het afspelen van een skill).
  skill  = "Upload als skill (K)" + T: elk beeld na elkaar, snelheid = byte/8, byte = ceil(grootste verschil * .02 * fps).
"""
import math
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import lama_sim as L

gl = L.gl
STAP = .008   # s per interpolatiestap: delay((DOF - offset) / 2) in transform()


def doelbaan(frames, fps, manier, snelheid=2, duur=8.):
    """Lijst met een doelstand per simstap (240 Hz), zoals de servo's ze van de firmware krijgen."""
    n, nu, punten, t, gelezen = len(frames), dict(frames[0]), [(0., dict(frames[0]))], 0., 0
    while t < duur:
        if manier == 'live':
            nieuwste = int(t * min(fps, 30.))     # wat er intussen verstuurd is; oudere pakketten gaan verloren
            if nieuwste <= gelezen:
                t = (gelezen + 1) / min(fps, 30.)
                nieuwste = gelezen + 1
            gelezen = nieuwste
        else:
            gelezen += 1
        doel = frames[gelezen % n]
        verschil = max(abs(doel[j] - nu[j]) for j in doel)
        if manier == 'skill':
            snelheid = max(1, min(125, math.ceil(verschil * .02 * min(30., fps)))) / 8
        stappen = int(round(verschil / snelheid))
        for s in range(stappen + 1):
            f = (1 + math.cos(math.pi * s / stappen)) / 2 if stappen else 0.
            t += STAP
            punten.append((t, {j: doel[j] + f * (nu[j] - doel[j]) for j in doel}))
        nu = dict(doel)
    tijden = np.array([a for a, _ in punten])
    return [punten[max(0, np.searchsorted(tijden, k / gl.HZ, 'right') - 1)][1] for k in range(int(duur * gl.HZ))]


def proef(sim, baan, werelden):
    ms = [gl.episode(sim, baan, float(gl.HZ), dr) for dr in werelden]
    gem = lambda k: np.mean([m[k] for m in ms], axis=0)
    return {'snelheid': float(gem('speed_cm_s')), 'achteruit': sum(m['speed_cm_s'] < 0 for m in ms), 'gevallen': sum(m['fell'] for m in ms),
            'op_de_grond': [round(float(v), 2) for v in gem('contact_share')], 'hoogte': [round(float(v), 1) for v in gem('clearance_per_foot_mm')],
            'kantel': float(gem('rms_tilt_deg')), 'draai': float(np.mean([abs(m['yaw_deg']) for m in ms])), 'n': len(ms)}


GEVALLEN = [('ideaal (training)', 'ideaal', 0), ('live, snelheid 2', 'live', 2), ('live, snelheid 1', 'live', 1), ('skill K + T', 'skill', 0)]


def een(geval):
    naam, manier, snelheid = geval
    spec = gl.SPECS[sys.argv[1] if len(sys.argv) > 1 else 'gang1e']
    frames = gl.gait_frames(spec)
    rng = np.random.default_rng(100)
    werelden = [L.wereld(rng) for _ in range(20)]
    if manier == 'ideaal':
        m = L.meet(L.LamaSim(), spec, werelden)
    else:
        m = proef(L.LamaSim(), doelbaan(frames, spec['fps'], manier, snelheid), werelden)
    return L.toon(naam, spec, m)


if __name__ == '__main__':
    fr = gl.gait_frames(gl.SPECS[sys.argv[1] if len(sys.argv) > 1 else 'gang1e'])
    d = [max(abs(fr[(i + 1) % len(fr)][j] - fr[i][j]) for j in fr[i]) for i in range(len(fr))]
    print('UIT grootste sprong per beeld: gemiddeld %.0f, max %.0f graden' % (np.mean(d), max(d)))
    with ProcessPoolExecutor(4) as pool:
        for r in pool.map(een, GEVALLEN):
            print('UIT ' + r)
