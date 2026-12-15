"""Physics-test van het dockgedrag in PyBullet, met het robotmodel van dev-tools/gait_lab.py en onze dock-URDF.

  python sim_dock.py --kijk       een venster waarin je meekijkt (--variant A, B of C)
  python sim_dock.py --film       hetzelfde als filmpje (film_A.gif, ...)
  python sim_dock.py              de drie varianten vergelijken: vanaf welke startfout lukt het?
  python sim_dock.py --knoppen    speel testknoppen.json af (Bittle Link)
  python sim_dock.py --platform   speel de bewegingen uit het Bittle Platform af
  opties: --afstand 30 --zij 8 --koers 4   startfout voor --kijk en --film (mm, mm, graden)
          --poort 115  --stekker 83  --speling  --n 300

De robot begint rechtop, ongeveer voor het dock. Het lopen ernaartoe zit niet in de test (op de echte robot loopt de gang
toch anders). Wat deze test NIET echt nabootst: de magneet (klikt als poort en stekker -10..2 mm diep, 4 mm opzij en
3 mm hoog van elkaar zijn) en de laadpoort (een punt aan de voorkant van de romp). Massa, wrijving, servo's en de
verlengde nek zijn schattingen uit gait_lab.
"""
import argparse
import json
import math
import os
import random
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

try:
    import pybullet as p
except ImportError:
    sys.exit('PyBullet is niet geinstalleerd in deze Python. Zie README.md, "Physics-test".')

import dockgedrag as d
import maak_platform
import maak_testknoppen
import maak_urdf

G = d.gait_lab
MAP = Path(__file__).resolve().parent
DOCK_X = 0.6          # m, plaats van de dock in de wereld
POORT_X = 0.065       # m, poort aan de voorkant van de romp (halve romplengte in gait_lab). [ONBEKEND]: meten


class SimRobot:
    def __init__(self, cfg, start=(30.0, 0.0, 0.0), speling=False, kijk=False, film=False):
        """start: (mm voor de stekker, mm opzij, graden koersfout) van de poort als de robot rechtop staat."""
        self.cfg, self.kijk = cfg, kijk
        self.geklikt = self.gevallen = False
        self.stappen, self.tekst_id, self.beelden, self.tekst = 0, -1, [] if film else None, ''
        sim = self.sim = G.Sim.__new__(G.Sim)          # zelfde robot als gait_lab, maar eventueel met venster
        sim.c = p.connect(p.GUI if kijk else p.DIRECT)
        self.c = sim.c
        self.dr = G.default_dr()
        self.dr.update(mu=.6, neck_dx=G.NECK_DX_GANG1E)
        if speling:                                    # schattingen, niet gemeten
            self.dr.update(backlash_deg=1.5, deadband_deg=.5, servo_bw_hz=6.)
        sim.build(self.dr)
        self.doel = d.rechtop()
        sim.place(self.doel)
        self._laad_dock()
        self.poort_lokaal = None
        self._stap(G.HZ)                               # laten uitzakken
        pos, _ = self._romp()
        self.poort_lokaal = [POORT_X, 0, cfg.poort_hoogte / 1000 - pos[2]]
        # op de gevraagde startplek zetten: eerst draaien, dan verschuiven
        afstand, zij, koers = start
        self._zet_romp(pos, koers)
        poort = self.poort()
        doel = [self.stekker[0] - afstand / 1000, self.stekker[1] - zij / 1000]
        self._zet_romp([pos[0] + doel[0] - poort[0], pos[1] + doel[1] - poort[1], pos[2]], koers)
        self._stap(G.HZ // 2)

    def _laad_dock(self):
        stappen = min(range(9), key=lambda k: abs(d.SCHUIFSTANDEN[k] - self.cfg.stekker_hoogte))
        verschil = (self.cfg.stekker_hoogte - d.SCHUIFSTANDEN[stappen]) / 1000    # eigen hoogte: dock iets verzetten
        tekst, _ = maak_urdf.urdf('dock', stappen)
        tijdelijk = MAP / f'_sim_dock_{os.getpid()}.urdf'     # eigen naam: meerdere sims tegelijk kan
        tijdelijk.write_text(tekst, encoding='utf-8')
        try:
            p.loadURDF(str(tijdelijk), [DOCK_X, 0, verschil], p.getQuaternionFromEuler([0, 0, math.pi]),
                       useFixedBase=True, physicsClientId=self.c)
        finally:
            tijdelijk.unlink()
        self.stekker = [DOCK_X - maak_urdf.TONG_VOORKANT / 1000, 0, self.cfg.stekker_hoogte / 1000]
        self._bol([1, 0, 0, 1], self.stekker)
        self.groen = self._bol([0, .8, 0, 1], self.stekker)

    def _bol(self, kleur, plek):
        vorm = p.createVisualShape(p.GEOM_SPHERE, radius=.004, rgbaColor=kleur, physicsClientId=self.c)
        return p.createMultiBody(0, -1, vorm, plek, physicsClientId=self.c)

    # romp: PyBullet geeft het zwaartepunt terug, wij willen het midden van de romp
    def _romp(self):
        pos, q = p.getBasePositionAndOrientation(self.sim.robot, physicsClientId=self.c)
        offset = p.rotateVector(q, p.getDynamicsInfo(self.sim.robot, -1, physicsClientId=self.c)[3])
        return [a - b for a, b in zip(pos, offset)], q

    def _zet_romp(self, midden, yaw_graden):
        q = p.getQuaternionFromEuler([0, 0, math.radians(yaw_graden)])
        offset = p.rotateVector(q, p.getDynamicsInfo(self.sim.robot, -1, physicsClientId=self.c)[3])
        p.resetBasePositionAndOrientation(self.sim.robot, [a + b for a, b in zip(midden, offset)], q,
                                          physicsClientId=self.c)

    def poort(self):
        pos, q = self._romp()
        return [a + b for a, b in zip(pos, p.rotateVector(q, self.poort_lokaal))]

    def verschil(self):
        """(afstand, zij, hoogte) in mm van poort t.o.v. stekker, assen zoals de dock-URDF."""
        x, y, z = self.poort()
        return 1000 * (self.stekker[0] - x), -1000 * (y - self.stekker[1]), 1000 * (z - self.stekker[2])

    def _stap(self, aantal):
        for _ in range(aantal):
            self.sim.drive(self.doel, self.dr)
            p.stepSimulation(physicsClientId=self.c)
            self.stappen += 1
            if self.poort_lokaal is None or self.stappen % 4:
                continue
            a, z, h = self.verschil()
            if -10 <= a <= 2 and abs(z) <= 4 and abs(h) <= 3 and not self.geklikt:
                self.geklikt = True
                if self.beelden is not None:           # beeld van het moment van inklikken
                    p.resetBasePositionAndOrientation(self.groen, self.poort(), [0, 0, 0, 1], physicsClientId=self.c)
                    self._foto()
            roll, pitch, _ = p.getEulerFromQuaternion(self._romp()[1])
            self.gevallen |= max(abs(roll), abs(pitch)) > math.radians(35)
            foto = self.beelden is not None and self.stappen % 60 == 0
            if self.kijk or foto:
                p.resetBasePositionAndOrientation(self.groen, self.poort(), [0, 0, 0, 1], physicsClientId=self.c)
            if foto:
                self._foto()
            if self.kijk:
                time.sleep(4 / G.HZ)

    def _foto(self):
        """Zijaanzicht en bovenaanzicht naast elkaar."""
        from PIL import Image, ImageDraw
        proj = p.computeProjectionMatrixFOV(30, 1, .05, 3)
        kijkpunt = [DOCK_X - .08, 0, .05]
        delen = []
        for oog, boven in (([DOCK_X - .08, -.6, .14], [0, 0, 1]), ([DOCK_X - .08, -.001, .7], [0, 1, 0])):
            zicht = p.computeViewMatrix(oog, kijkpunt, boven)
            w, h, rgb = p.getCameraImage(420, 420, zicht, proj, renderer=p.ER_TINY_RENDERER, physicsClientId=self.c)[:3]
            delen.append(Image.frombuffer('RGBA', (w, h), bytes(bytearray(rgb)), 'raw', 'RGBA', 0, 1).convert('RGB'))
        beeld = Image.new('RGB', (840, 440), 'white')
        for i, deel in enumerate(delen):
            beeld.paste(deel, (i * 420, 20))
        a, z, h = self.verschil()
        ImageDraw.Draw(beeld).text((8, 5), f'{"LADEN  " if self.geklikt else ""}{self.tekst}   |   poort tot stekker: '
                                   f'{a:.0f} mm diep, {z:.0f} opzij, {h:.0f} hoog', fill='black')
        self.beelden.append(beeld)

    # ---- de functies die dockgedrag.py gebruikt (lopen zit niet in deze test)
    def zet_houding(self, hoeken):
        begin = dict(self.doel)
        delen = max(6, int(max(abs(hoeken[k] - begin[k]) for k in hoeken)))   # hoogstens ~1 graad per deel
        if self.geklikt:                               # de magneet houdt: niet meer bewegen
            return
        for i in range(1, delen + 1):
            self.doel = {k: begin[k] + (hoeken[k] - begin[k]) * i / delen for k in hoeken}
            self._stap(G.HZ // 80)
            if self.geklikt:
                return
        self._stap(G.HZ // 24)

    def laadt(self):
        return self.geklikt

    def zeg(self, tekst):
        self.tekst = tekst
        if self.kijk:
            print(' ', tekst)
            self.tekst_id = p.addUserDebugText(tekst, [DOCK_X - .25, 0, .22], [0, 0, 0], 1.3,
                                               replaceItemUniqueId=self.tekst_id, physicsClientId=self.c)

    def sluit(self):
        p.disconnect(self.c)


def proef(taak):
    """Een docking vanaf een willekeurige startplek. Geeft (start, gelukt, gekanteld, seconden)."""
    cfg, start, speling = taak
    r = SimRobot(cfg, start, speling)
    begin = r.stappen
    ok = d.positioneer(r, cfg, log=lambda *_: None)
    uit = (start, ok, r.gevallen, (r.stappen - begin) / G.HZ)
    r.sluit()
    return uit


def proef_knoppen(taak):
    """Speelt testknoppen.json af zoals Bittle Link het stuurt: commando, wachten, volgende. Geeft (variant, gelukt)."""
    letter, start, speling = taak
    pak = json.loads((MAP / 'testknoppen.json').read_text(encoding='utf-8'))
    v = d.VARIANTEN[letter]
    cfg = d.Instellingen(115.0 - v.poort_verschil, 115.0, letter)
    r = SimRobot(cfg, start, speling)
    gewricht = {nr: naam for naam, nr in maak_testknoppen.SERVO.items()}
    reeks = [k for k in pak['controls'] if k['id'][0] == letter and k['id'][1] != '9']
    for blok in reeks + reeks[1:]:                        # klaarzetten en dan twee rondes
        for stap in blok['steps']:
            delen = stap['command'].split()[1:]
            r.doel = {gewricht[int(nr)]: int(hoek) for nr, hoek in zip(delen[::2], delen[1::2])}
            r._stap(round(G.HZ * stap['wait_ms'] / 1000))
            if r.laadt():
                r.sluit()
                return letter, True
    r.sluit()
    return letter, False


def test_knoppen(n):
    toeval = random.Random(2)
    starts = [(toeval.uniform(0, 15), toeval.uniform(-8, 8), toeval.uniform(-5, 5)) for _ in range(n)]
    taken = [(letter, s, sp) for letter in d.VARIANTEN for s in starts for sp in (False, True)]
    with ProcessPoolExecutor(max(1, (os.cpu_count() or 2) - 2)) as pool:
        uit = list(pool.map(proef_knoppen, taken))
    for letter in d.VARIANTEN:
        rij = [u for u in uit if u[0] == letter]
        print(f'knoppen {letter}: {sum(u[1] for u in rij)}/{len(rij)} geladen (0..15 mm ervoor, <8 opzij, <5 gr)')


def proef_platform(taak):
    """Speelt de bewegingen uit maak_platform.py af zoals het platform: vloeiend, 30 keer per seconde een houding."""
    letter, start, speling = taak
    v = d.VARIANTEN[letter]
    cfg = d.Instellingen(115.0 - v.poort_verschil, 115.0, letter)
    r = SimRobot(cfg, start, speling)
    ok = False
    for naam, frames in list(maak_platform.reeksen(letter).items())[:2]:      # klaarzetten en zoeken
        for stand, sec in frames:
            stand = {g: maak_platform.naar_robot(g, maak_platform.naar_3d(g, a)) for g, a in stand.items()}
            begin, delen = dict(r.doel), round(sec * 30)
            for i in range(1, delen + 1):
                k = (1 - math.cos(math.pi * i / delen)) / 2
                r.doel = {g: round(begin[g] + (stand[g] - begin[g]) * k) for g in stand}
                r._stap(round(G.HZ / 30))
                if r.laadt():                                                 # aanname: hier druk je op Stop
                    ok = True
                    break
            if ok:
                break
        if ok:
            break
    r.sluit()
    return letter, ok, abs(start[1])


def test_platform(n, letters):
    for tekst, ver in (('0..15', (0, 15)), ('15..40', (15, 40))):
        toeval = random.Random(2)
        starts = [(toeval.uniform(*ver), toeval.uniform(-8, 8), toeval.uniform(-5, 5)) for _ in range(n)]
        taken = [(letter, s, sp) for letter in letters for s in starts for sp in (False, True)]
        with ProcessPoolExecutor(max(1, (os.cpu_count() or 2) - 2)) as pool:
            uit = list(pool.map(proef_platform, taken))
        for letter in letters:
            rij = [u for u in uit if u[0] == letter]
            zijdelen = [(f'{lo}..{hi} mm opzij', [u for u in rij if lo <= u[2] < hi]) for lo, hi in ((0, 4), (4, 8))]
            print(f'platform {letter}, {tekst} mm ervoor: ' + ', '.join(f'{t}: {sum(u[1] for u in r)}/{len(r)}' for t, r in zijdelen))


def bereik(cfg, speling, n):
    """N dockings vanaf willekeurige startplekken (voor elke variant dezelfde)."""
    toeval = random.Random(1)
    starts = [(toeval.uniform(0, 60), toeval.uniform(-20, 20), toeval.uniform(-10, 10)) for _ in range(n)]
    with ProcessPoolExecutor(max(1, (os.cpu_count() or 2) - 2)) as pool:
        return list(pool.map(proef, [(cfg, s, speling) for s in starts]))


def tel(rij):
    return f'{100 * sum(u[1] for u in rij) / max(len(rij), 1):3.0f} %'


def vergelijk(args):
    resultaten = {}
    groepen = (('alle starts (0..60 mm, <20 opzij, <10 gr)', lambda s: True),
               ('0..15 mm ervoor, <8 opzij, <5 graden', lambda s: s[0] < 15 and abs(s[1]) < 8 and abs(s[2]) < 5),
               ('15..40 mm ervoor, <8 opzij, <5 graden', lambda s: 15 <= s[0] < 40 and abs(s[1]) < 8 and abs(s[2]) < 5),
               ('40..60 mm ervoor', lambda s: s[0] >= 40),
               ('< 10 mm opzij', lambda s: abs(s[1]) < 10), ('10..20 mm opzij', lambda s: abs(s[1]) >= 10))
    for speling in (False, True):
        for letter, v in d.VARIANTEN.items():
            cfg = d.Instellingen(0, args.poort, letter)
            cfg.stekker_hoogte = round(args.poort - v.poort_verschil, 1)
            resultaten[f'{letter}{" speling" if speling else ""}'] = bereik(cfg, speling, args.n)
    (MAP / 'resultaten.json').write_text(json.dumps(resultaten), encoding='utf-8')
    print(f'{"":<46}' + ''.join(f'{k:>12}' for k in resultaten))
    for naam, past in groepen:
        print(f'{naam:<46}' + ''.join(f'{tel([u for u in r if past(u[0])]):>12}' for r in resultaten.values()))
    print(f'{"gekanteld (aantal)":<46}' + ''.join(f'{sum(u[2] for u in r):>12}' for r in resultaten.values()))
    for k, r in resultaten.items():
        tijden = sorted(u[3] for u in r if u[1])
        if tijden:
            print(f'  {k}: meestal {tijden[len(tijden) // 2]:.0f} s tot laden')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--kijk', action='store_true')
    ap.add_argument('--film', action='store_true')
    ap.add_argument('--speling', action='store_true')
    ap.add_argument('--knoppen', action='store_true', help='speel testknoppen.json af in de sim')
    ap.add_argument('--platform', action='store_true', help='speel de platform-bewegingen af in de sim')
    ap.add_argument('--variant', choices=list(d.VARIANTEN), default='A')
    ap.add_argument('--poort', type=float, default=115.0, help='poorthoogte staand in mm; 115 is verzonnen, meet hem')
    ap.add_argument('--stekker', type=float)
    ap.add_argument('--afstand', type=float, default=20.0)
    ap.add_argument('--zij', type=float, default=8.0)
    ap.add_argument('--koers', type=float, default=4.0)
    ap.add_argument('--n', type=int, default=150)
    args = ap.parse_args()

    if args.platform:
        return test_platform(min(args.n, 40), [args.variant])
    if args.knoppen:
        return test_knoppen(min(args.n, 40))
    if not (args.kijk or args.film):
        return vergelijk(args)
    cfg = d.Instellingen(0, args.poort, args.variant)
    cfg.stekker_hoogte = args.stekker or round(args.poort - d.VARIANTEN[args.variant].poort_verschil, 1)
    print(f'variant {args.variant}, poort staand {cfg.poort_hoogte} mm, stekker {cfg.stekker_hoogte} mm')
    r = SimRobot(cfg, (args.afstand, args.zij, args.koers), args.speling, kijk=args.kijk, film=args.film)
    if args.kijk:
        p.resetDebugVisualizerCamera(.5, 30, -18, [DOCK_X - .08, 0, .05], physicsClientId=r.c)
        input('Venster staat open. Druk hier op Enter om te starten ')
    ok = d.positioneer(r, cfg, log=r.zeg)
    a, z, h = r.verschil()
    print(f'{"LADEN" if ok else "mislukt"}, eindverschil {a:.0f} / {z:.0f} / {h:.0f} mm (diep / opzij / hoog)')
    if args.film:
        beelden = r.beelden + [r.beelden[-1]] * 10
        naam = f'film_{args.variant}.gif'
        beelden[0].save(MAP / naam, save_all=True, append_images=beelden[1:], duration=200, loop=0)
        print(f'{naam}: {len(beelden)} beelden')
    if args.kijk:
        input('Druk op Enter om te sluiten ')
    r.sluit()


if __name__ == '__main__':
    main()
