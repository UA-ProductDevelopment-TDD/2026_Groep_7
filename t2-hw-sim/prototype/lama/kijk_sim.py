"""De lama zien wandelen in de sim, met het live afspelen van de robot erbij (afspelen.py).

  python kijk_sim.py                 -> wandelen.gif: Gang 1e, Lama 1 en Lama 2 van opzij, op halve snelheid
  python kijk_sim.py lama2           -> 3D-venster (muis: Ctrl + slepen = draaien, scrollen = zoomen)
  python kijk_sim.py gang1e|lama1|lama2
"""
import json
import math
import re
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import pybullet as p
from PIL import Image, ImageDraw

import afspelen as A
import lama_sim as L

gl = L.gl
HIER = Path(__file__).resolve().parent
NAMEN = {'gang1e': 'Gang 1e (10 beelden/s)', 'lama1': 'Lama 1', 'lama2': 'Lama 2 (hoge stap)'}
VOETEN = ('LV', 'RV', 'RA', 'LA')
KLEUR = {'LV': (222, 110, 20), 'RV': (245, 175, 90), 'RA': (90, 160, 235), 'LA': (25, 90, 180)}


def gang(sleutel):
    if sleutel == 'gang1e':
        return gl.SPECS['gang1e'], 10.
    spec = json.loads((HIER / f'gang_lama{sleutel[-1]}.json').read_text(encoding='utf-8'))
    return spec, spec['fps']


def wereld():
    """Een gemiddelde wereld: speling, traagheid enz. halverwege het bereik van de sim."""
    dr = gl.default_dr()
    dr.update({k: (lo + hi) / 2 for k, (lo, hi, _) in gl.REALISM.items()})
    dr.update(mu=.45, delay_ms=0., neck_dx=0., **L.nominaal())
    return dr


def start(sleutel, sim, duur):
    spec, fps = gang(sleutel)
    frames = gl.gait_frames(spec)
    baan = A.doelbaan(frames, fps, 'live', 2, duur=duur)
    dr = wereld()
    sim.build(dr)
    sim.place(frames[0])
    for _ in range(gl.HZ // 2):          # eerst even tot rust komen
        sim.drive(frames[0], dr)
        p.stepSimulation(physicsClientId=sim.c)
    return baan, dr


class Beeld:
    """Het 3D-model (lama.urdf, met de echte onderdelen) als pop: stand en houding komen elke keer uit de physics-sim."""

    def __init__(self, manier):
        self.c = p.connect(manier)
        tekst = (HIER / 'lama.urdf').read_text(encoding='utf-8')
        benen = L.STUDIO / 'robot-models/bittle/legs'

        def vol_pad(m):
            naam = m.group(1)
            pad = HIER / 'meshes' / naam[5:] if naam.startswith('lama/') else (benen / naam).resolve()
            return f'filename="{pad.as_posix()}"'
        model = Path(tempfile.gettempdir()) / 'lama_kijk.urdf'
        model.write_text(re.sub(r'filename="([^"]+)"', vol_pad, tekst), encoding='utf-8')
        self.pop = p.loadURDF(str(model), useFixedBase=False, physicsClientId=self.c)
        info = [p.getJointInfo(self.pop, i, physicsClientId=self.c) for i in range(p.getNumJoints(self.pop, physicsClientId=self.c))]
        self.jid = {j[1].decode(): j[0] for j in info}
        verf = {-1: (110, 110, 118)}
        for naam, i in self.jid.items():
            if naam.startswith(('left-', 'right-')):
                kant, voor = naam.split('-')[:2]
                verf[i] = KLEUR[('L' if kant == 'left' else 'R') + ('V' if voor == 'front' else 'A')]
            else:
                verf[i] = (230, 185, 70) if naam == 'neck-joint' else (110, 110, 118)
        for i, (r, g, b) in verf.items():
            p.changeVisualShape(self.pop, i, rgbaColor=[r / 255, g / 255, b / 255, 1], textureUniqueId=-1, physicsClientId=self.c)
        self.z = L.gl.SHOULDER_Z - p.getLinkState(self.pop, self.jid['left-front-shoulder-joint'], physicsClientId=self.c)[4][2]
        vloer = p.createVisualShape(p.GEOM_BOX, halfExtents=[3, 1, .001], rgbaColor=[.82, .82, .8, 1], physicsClientId=self.c)
        zak = -.008                                 # de voet van het 3D-onderdeel is ~8 mm langer dan die in de sim
        p.createMultiBody(0, -1, vloer, [0, 0, zak - .0012], physicsClientId=self.c)
        streep = p.createVisualShape(p.GEOM_BOX, halfExtents=[.003, .25, .0008], rgbaColor=[.35, .35, .4, 1], physicsClientId=self.c)
        for k in range(-20, 41):                    # een streep om de 5 cm
            p.createMultiBody(0, -1, streep, [k * .05, 0, zak], physicsClientId=self.c)

    def zet(self, sim):
        pos, orn = p.getBasePositionAndOrientation(sim.robot, physicsClientId=sim.c)
        midden = p.multiplyTransforms(pos, orn, [-L.ROMP_COM_X, 0, 0], [0, 0, 0, 1])[0]
        plek, stand = p.multiplyTransforms(midden, orn, [0, 0, self.z], p.getQuaternionFromEuler([0, 0, -math.pi / 2]))
        p.resetBasePositionAndOrientation(self.pop, plek, stand, physicsClientId=self.c)
        for naam, i in sim.jid.items():
            r = math.degrees(p.getJointState(sim.robot, i, physicsClientId=sim.c)[0])
            teken = -1 if naam.startswith('left') else 1
            t = teken * (r - 90) if 'knee' in naam else -teken * r        # zoals translation.js (team-nul)
            p.resetJointState(self.pop, self.jid[naam], math.radians(t), physicsClientId=self.c)
        return midden

    def afwijking_mm(self, sim):
        """Controle: liggen de kniegewrichten van het model op die van de sim (van opzij gezien)?"""
        fout = []
        for naam, i in sim.jid.items():
            if 'knee' in naam:
                a = p.getLinkState(sim.robot, i, physicsClientId=sim.c)[4]
                b = p.getLinkState(self.pop, self.jid[naam], physicsClientId=self.c)[4]
                fout.append(math.hypot(a[0] - b[0], a[2] - b[2]))
        return 1000 * max(fout)


def venster(sleutel):
    sim, beeld = L.LamaSim(), Beeld(p.GUI)
    p.configureDebugVisualizer(p.COV_ENABLE_GUI, 0, physicsClientId=beeld.c)
    p.resetDebugVisualizerCamera(.55, 0, -8, [0, 0, .1], physicsClientId=beeld.c)
    print(f'{NAMEN[sleutel]}: sluit het venster om te stoppen.')
    try:
        while p.isConnected(beeld.c):
            baan, dr = start(sleutel, sim, 8.)
            for i, doel in enumerate(baan):
                t = time.time()
                sim.drive(doel, dr)
                p.stepSimulation(physicsClientId=sim.c)
                if i % 4 == 0:
                    midden = beeld.zet(sim)
                    cam = p.getDebugVisualizerCamera(physicsClientId=beeld.c)
                    p.resetDebugVisualizerCamera(cam[10], cam[8], cam[9], [midden[0], midden[1], .1], physicsClientId=beeld.c)
                time.sleep(max(0., 2. / gl.HZ - (time.time() - t)))      # halve snelheid
    except p.error:
        pass


def foto(sim, beeld, sleutel, breed=500, hoog=440):
    midden = beeld.zet(sim)
    kijk = p.computeViewMatrixFromYawPitchRoll([midden[0], 0, .112], 1.55, 0, -7, 0, 2)
    lens = p.computeProjectionMatrixFOV(13, breed / hoog, .1, 5)
    px = p.getCameraImage(breed, hoog, kijk, lens, renderer=p.ER_TINY_RENDERER, lightDirection=[.4, -1, 1.5], shadow=1, physicsClientId=beeld.c)[2]
    img = Image.fromarray(np.reshape(np.array(px, dtype=np.uint8), (hoog, breed, 4))[:, :, :3])
    d = ImageDraw.Draw(img)
    contact = {cp[3] for cp in p.getContactPoints(sim.robot, physicsClientId=sim.c)}
    d.rectangle([0, 0, 190, 20], fill='white')
    d.text((8, 4), NAMEN[sleutel], fill='black')
    for i, naam in enumerate(VOETEN):
        op = sim.feet[i] not in contact
        x = 8 + i * 123
        d.rectangle([x, hoog - 30, x + 115, hoog - 6], fill=(40, 170, 60) if op else (200, 30, 30))
        d.text((x + 8, hoog - 23), f"{naam}: {'LUCHT' if op else 'grond'}", fill='white')
    return img


def gif(duur=4.):
    reeksen = []
    for sleutel in NAMEN:
        sim, beeld = L.LamaSim(), Beeld(p.DIRECT)
        baan, dr = start(sleutel, sim, duur)
        beelden, fout = [], 0.
        for i, doel in enumerate(baan):
            sim.drive(doel, dr)
            p.stepSimulation(physicsClientId=sim.c)
            if i % 8 == 0:
                beelden.append(foto(sim, beeld, sleutel))
                fout = max(fout, beeld.afwijking_mm(sim))
        print(f'model tegenover sim {sleutel}: knieen hoogstens {fout:.1f} mm verschil', flush=True)
        reeksen.append(beelden)
        p.disconnect(sim.c)
        p.disconnect(beeld.c)
    samen = []
    for delen in zip(*reeksen):
        img = Image.new('RGB', (sum(d.width for d in delen) + 8, delen[0].height), (90, 90, 90))
        for k, deel in enumerate(delen):
            img.paste(deel, (k * (deel.width + 4), 0))
        samen.append(img)
    samen[0].save(HIER / 'wandelen.gif', save_all=True, append_images=samen[1:], duration=66, loop=0, optimize=True)
    samen[len(samen) // 2].save(HIER / 'wandelen.png')
    print(f'wandelen.gif: {len(samen)} beelden, halve snelheid')

if __name__ == '__main__':
    sys.dont_write_bytecode = True
    venster(sys.argv[1]) if len(sys.argv) > 1 else gif()
