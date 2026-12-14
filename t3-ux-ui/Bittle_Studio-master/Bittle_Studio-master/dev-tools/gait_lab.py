"""Gait lab: simulate and optimise built-in gaits (Gang-maker, conv 'robot', team-nul) for Bittle X with the Try 2 legs.

Replaces dev-tools/crab_gaits.py (which flipped the front lower legs and used the old coop sign convention).
The model is built here from primitives, directly in TEAM-NUL robot angles (besluit D009):
  robot angle 0 = upper leg and lower leg straight down; shoulder + = foot backward; knee + = lower leg forward.
  Left and right get the same robot angle (the firmware mirrors). Upper leg 95 mm, lower leg 55 mm (as gait.js).

Usage (from the Bittle Studio root):
  .venv\\Scripts\\python.exe dev-tools\\gait_lab.py check            # FK of the sim vs robotToFoot + frame checks of Gang 3..6
  .venv\\Scripts\\python.exe dev-tools\\gait_lab.py eval gang3        # robust evaluation on the fixed test set
  .venv\\Scripts\\python.exe dev-tools\\gait_lab.py optimise [gens] [out.json]   # separable CMA-ES-like search from Gang 3
  .venv\\Scripts\\python.exe dev-tools\\gait_lab.py eval-json out.json
  Flags (anywhere): --legacy = old almost-ideal servo model; --reflex = random assumed gyro reflex. Realism is ON by default
  (dead zone, backlash, servo bandwidth, foot rolling/spinning friction, battery voltage, IMU noise: all estimates, see REALISM).
  Parameter fitting to robot measurements: dev-tools/gait_sysid.py

Sources of the numbers (everything else is a named estimate, see EST below):
  masses + shoulder positions + body box: robot-models/bittle/legs/bittle-try2.urdf and its obj meshes;
  servo 0.29 Nm / 350 deg/s: app/coop/config.py (UNCONFIRMED retailer figure); limits: gait.js GANG_BOUNDS, translation.js.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pybullet as p

# ---------------------------------------------------------------- geometry (mm / m)
UPPER, LOWER = 95., 55.
SHOULDER_X, SHOULDER_Y, SHOULDER_Z = .052, .045, -.004    # URDF joint origins (fore-aft +-0.052, lateral +-0.045) rel. to body-box centre
BODY_HALF = (.065, .049, .014)                             # base_frame mesh bounds (130 x 98 x 28 mm)
BODY_MASS, BODY_COM_X = .204, .006                         # frame+battery+cover+head+board from the URDF; head (25 g) sits ~47 mm forward
UPPER_MASS, LOWER_MASS = .0097, .017                       # URDF shoulder/knee links
EST = {'upper_leg_lateral_m': .008, 'lower_leg_lateral_m': .021, 'foot_radius_m': .005,   # estimates (knee origin 21-25 mm out in URDF)
       'note': 'lateral leg offsets and foot radius are estimates; friction values are guesses bracketing "much less grip than sim"'}
SERVO = {'torque': .29, 'speed': 350.}
HZ = 240
VBAT_NOM = 7.4    # V. ESTIMATE (2S Li-ion pack; the repo has no sourced figure -> [ONBEKEND]); torque and speed scale as vbat / VBAT_NOM
# Realism parameters added 2026-12-02 (Gang 3 never fell in the sim, the real robot waggles and falls). EVERY range below is an
# ESTIMATE, not a measurement: [ONBEKEND] until gait_sysid.py has fitted them to robot measurements. Name -> (low, high, neutral value).
REALISM = {
    'deadband_deg': (0., 1.0, 0.),       # servo dead zone: the servo ignores a new target closer than this to its held target
    'backlash_deg': (0., 2.5, 0.),       # gear play (output may sit +-half of this off the command; play operator on the target)
    'servo_bw_hz': (3., 10., 0.),        # servo as P-controller: target follows through a first-order lag, f = bw; 0 = ideal (legacy)
    'foot_roll': (.0002, .003, 0.),      # rolling friction of the round foot (PyBullet torque coefficient)
    'foot_spin': (.0002, .003, 0.),      # spinning friction of the foot
    'foot_r': (.004, .008, .005),        # foot radius (m); legacy value = EST['foot_radius_m']
    'vbat': (6.4, 8.2, VBAT_NOM),        # battery voltage (V): servo torque and speed scale with vbat / VBAT_NOM
    'imu_noise_deg': (.3, 1.5, 0.),      # std of the IMU noise seen by the (assumed) reflex
}
REFLEX_HZ = 50     # ASSUMPTION: rate of the firmware's internal gyro loop (the `gp` printout is only ~5 Hz); real value [ONBEKEND]
USE_REFLEX = False  # CLI flag --reflex: worlds get a random assumed gyro reflex (real control law [ONBEKEND])
NECK_DX = 0.        # m. Extended neck (Gang 1e, 2026-12-07): forward shift of the body's centre of mass, added to every random world. 0 = normal robot.
# ESTIMATE [ONBEKEND]: the user's figure is "total centre of mass 15 % further forward" (taken as 15 % of the shoulder base 2*0.052 m = 15.6 mm).
# The body carries 0.204 kg of 0.311 kg in total, so the body COM must move 15.6 / (0.204 / 0.311) = 23.8 mm. Real neck mass and length not measured.
NECK_DX_GANG1E = .15 * 2 * .052 * .311 / .204
USE_REALISM = True  # False (CLI flag --legacy) = the old almost-ideal servo model, reproduces the results of Gang 7/7b

LEGS = {'LV': ('left-front', 1, 1), 'RV': ('right-front', 1, -1), 'RA': ('right-back', -1, -1), 'LA': ('left-back', -1, 1)}  # (name, front?, side)
JOINTS = ['left-front-shoulder-joint', 'left-front-knee-joint', 'right-front-shoulder-joint', 'right-front-knee-joint',
          'left-back-shoulder-joint', 'left-back-knee-joint', 'right-back-shoulder-joint', 'right-back-knee-joint']


def bounds(joint):  # gait.js GANG_BOUNDS (inside firmware -200..80 / -80..200 and the int8 I-packet +-125)
    return (-75, 120) if 'knee' in joint else (-120, 75) if 'front' in joint else (-75, 120)


def jsround(x, d=1):
    return float(f'{x:.{d}f}')


# ---------------------------------------------------------------- gait generator: exact port of gait.js builtinGaitVariant
def foot_to_robot(x, y, sign):
    cos_k = (x * x + y * y - UPPER ** 2 - LOWER ** 2) / (2 * UPPER * LOWER)
    if cos_k > 1 or cos_k < -1:
        return None
    k = sign * math.degrees(math.acos(cos_k))
    upper = math.degrees(math.atan2(y, x)) - math.degrees(math.atan2(LOWER * math.sin(math.radians(k)), UPPER + LOWER * math.cos(math.radians(k))))
    return ((-90 - upper + 180) % 360 + 360) % 360 - 180, k


def robot_to_foot(s, k):
    a, b = math.radians(-90 - s), math.radians(-90 - s + k)
    return UPPER * math.cos(a) + LOWER * math.cos(b), UPPER * math.sin(a) + LOWER * math.sin(b), UPPER * math.cos(a), UPPER * math.sin(a)


def gait_frames(spec):
    """List of frames {joint: robot angle (0.1 deg)}; raises ValueError like gait.js when a foot is out of reach or out of bounds."""
    n, half = spec['frames'], spec['stride'] / 2
    smooth = lambda u: (1 - math.cos(math.pi * u)) / 2

    def foot(front, ph, leg=None):
        xc = spec['xcF'] if front else spec['xcR']
        if leg == 'RV' and spec.get('xcRV') is not None:   # xcRV (optional): own foot-path centre for the right front leg
            xc = spec['xcRV']
        hh = spec['HF'] if front and spec.get('HF') is not None else spec['H']   # HF (optional): own shoulder height of the front legs (nose-down tilt if < H)
        if ph < spec['duty']:
            return xc + half - spec['stride'] * ph / spec['duty'], -hh
        u = (ph - spec['duty']) / (1 - spec['duty'])
        # liftR (optional): own swing height for the rear legs; liftRV (optional): own swing height for the right front leg only
        lift = spec['liftRV'] if leg == 'RV' and spec.get('liftRV') is not None else spec['lift'] if front else spec.get('liftR', spec['lift'])
        return xc - half + spec['stride'] * smooth(u), -hh + lift * math.sin(math.pi * u)
    out = []
    for i in range(n):
        ang = {}
        for leg, (name, front, _) in LEGS.items():
            ph = ((i / n - spec['order'][leg]) % 1 + 1) % 1
            r = foot_to_robot(*foot(front == 1, ph, leg), spec['kFront'] if front == 1 else spec['kRear'])
            if r is None:
                raise ValueError(f'out of reach frame {i + 1} {leg}')
            for j, v in ((f'{name}-shoulder-joint', r[0]), (f'{name}-knee-joint', r[1])):
                lo, hi = bounds(j)
                if not lo <= v <= hi:
                    raise ValueError(f'{j} {v:.1f} outside {lo}..{hi} frame {i + 1}')
                ang[j] = jsround(v)
        out.append(ang)
    if spec.get('reverse'):   # same motion in reversed time (frame 1 stays frame 1), = gait.js 'reverse'
        out = [out[(n - i) % n] for i in range(n)]
    return out


def frame_checks(spec, frames, past_shoulder_mm=30., gap_mm=25.):
    """Per-frame numeric checks on the ROUNDED angles: bounds, |angle| <= 125 (I-packet), stance feet on the ground line,
    how far a foot goes past its own shoulder toward the middle, same-side front/rear foot and knee gap."""
    rep = {'frames': len(frames), 'max_abs_angle': 0., 'ground_err_mm': 0., 'past_shoulder_mm': -1e9, 'min_gap_mm': 1e9, 'problems': []}
    span = 2000 * SHOULDER_X
    for i, f in enumerate(frames):
        pts = {}
        for leg, (name, front, _) in LEGS.items():
            s, k = f[f'{name}-shoulder-joint'], f[f'{name}-knee-joint']
            for j, v in ((f'{name}-shoulder-joint', s), (f'{name}-knee-joint', k)):
                lo, hi = bounds(j)
                rep['max_abs_angle'] = max(rep['max_abs_angle'], abs(v))
                if not lo <= v <= hi or abs(v) > 125:
                    rep['problems'].append(f'frame {i + 1} {j} {v}')
            x, y, kx, ky = robot_to_foot(s, k)
            ph = ((i / len(frames) - spec['order'][leg]) % 1 + 1) % 1
            hh = spec['HF'] if front == 1 and spec.get('HF') is not None else spec['H']
            if ph < spec['duty']:
                rep['ground_err_mm'] = max(rep['ground_err_mm'], abs(y + hh))
            elif y < -hh - .5:
                rep['problems'].append(f'frame {i + 1} {leg} swing foot below ground ({y + hh:.1f} mm)')
            past = -x if front == 1 else x      # positive = foot past its own shoulder toward the middle
            rep['past_shoulder_mm'] = max(rep['past_shoulder_mm'], past)
            pts[leg] = (x + (span / 2 if front == 1 else -span / 2), kx + (span / 2 if front == 1 else -span / 2))
        for a, b in (('LV', 'LA'), ('RV', 'RA')):
            rep['min_gap_mm'] = min(rep['min_gap_mm'], pts[a][0] - pts[b][0], pts[a][1] - pts[b][1])
    if rep['ground_err_mm'] > .6:
        rep['problems'].append(f'stance foot off ground line by {rep["ground_err_mm"]:.2f} mm')
    if rep['past_shoulder_mm'] > past_shoulder_mm:
        rep['problems'].append(f'foot {rep["past_shoulder_mm"]:.0f} mm past its shoulder (> {past_shoulder_mm})')
    if rep['min_gap_mm'] < gap_mm:
        rep['problems'].append(f'front/rear foot or knee gap {rep["min_gap_mm"]:.0f} mm (< {gap_mm})')
    for key in ('max_abs_angle', 'ground_err_mm', 'past_shoulder_mm', 'min_gap_mm'):
        rep[key] = round(rep[key], 2)
    return rep


# ---------------------------------------------------------------- physics model
class Sim:
    def __init__(self):
        self.c = p.connect(p.DIRECT)

    def build(self, dr):
        c = self.c
        p.resetSimulation(physicsClientId=c)
        p.setGravity(0, 0, -9.81, physicsClientId=c)
        p.setTimeStep(1 / HZ, physicsClientId=c)
        p.setPhysicsEngineParameter(numSolverIterations=60, physicsClientId=c)
        plane = p.createCollisionShape(p.GEOM_PLANE, physicsClientId=c)
        tilt = p.getQuaternionFromEuler([math.radians(dr['tilt_x']), math.radians(dr['tilt_y']), 0])
        self.plane = p.createMultiBody(0, plane, baseOrientation=tilt, physicsClientId=c)
        p.changeDynamics(self.plane, -1, lateralFriction=1., physicsClientId=c)
        if dr.get('step_mm'):   # obstacle: a bar across the path, 20 mm deep, starting 12 cm ahead of the body centre
            h = dr['step_mm'] / 1000
            sh = p.createCollisionShape(p.GEOM_BOX, halfExtents=[.01, .2, h / 2], physicsClientId=c)
            b = p.createMultiBody(0, sh, basePosition=[.13, 0, h / 2], physicsClientId=c)
            p.changeDynamics(b, -1, lateralFriction=1., physicsClientId=c)
        for (x, y, h) in dr.get('pebbles', []):
            sh = p.createCollisionShape(p.GEOM_SPHERE, radius=h, physicsClientId=c)
            b = p.createMultiBody(0, sh, basePosition=[x, y, 0], physicsClientId=c)
            p.changeDynamics(b, -1, lateralFriction=1., physicsClientId=c)
        body = p.createCollisionShape(p.GEOM_BOX, halfExtents=BODY_HALF, physicsClientId=c)
        cap_u = p.createCollisionShape(p.GEOM_CAPSULE, radius=.006, height=UPPER / 1000 - .012, collisionFramePosition=[0, 0, -UPPER / 2000], physicsClientId=c)
        r = dr.get('foot_r', EST['foot_radius_m'])
        low = p.createCollisionShape(p.GEOM_CAPSULE, radius=r, height=LOWER / 1000 - 2 * r, collisionFramePosition=[0, 0, -LOWER / 2000], physicsClientId=c)
        m = dr['mass']
        masses, shapes, pos, orn, ipos, iorn, parents, types, axes = [], [], [], [], [], [], [], [], []
        self.order = []
        for leg, (name, front, side) in LEGS.items():
            masses += [UPPER_MASS * m, LOWER_MASS * m]
            shapes += [cap_u, low]
            pos += [[front * SHOULDER_X, side * (SHOULDER_Y + EST['upper_leg_lateral_m']), SHOULDER_Z],
                    [0, side * (EST['lower_leg_lateral_m'] - EST['upper_leg_lateral_m']), -UPPER / 1000]]
            orn += [[0, 0, 0, 1]] * 2
            ipos += [[0, 0, -UPPER / 2000], [0, 0, -LOWER / 2000]]
            iorn += [[0, 0, 0, 1]] * 2
            parents += [0, len(masses) - 1]
            types += [p.JOINT_REVOLUTE] * 2
            axes += [[0, 1, 0], [0, -1, 0]]            # shoulder + = foot backward, knee + = lower leg forward (team-nul)
            self.order += [f'{name}-shoulder-joint', f'{name}-knee-joint']
        self.robot = p.createMultiBody(BODY_MASS * m, body, -1, [0, 0, .3], [0, 0, 0, 1],
                                       baseInertialFramePosition=[BODY_COM_X + dr['com_x'] + dr.get('neck_dx', 0.), dr['com_y'], 0],
                                       linkMasses=masses, linkCollisionShapeIndices=shapes, linkVisualShapeIndices=[-1] * 8,
                                       linkPositions=pos, linkOrientations=orn, linkInertialFramePositions=ipos,
                                       linkInertialFrameOrientations=iorn, linkParentIndices=parents, linkJointTypes=types,
                                       linkJointAxis=axes, physicsClientId=c)
        self.jid = {n: i for i, n in enumerate(self.order)}
        self.feet = [self.jid[n] for n in self.order if 'knee' in n]
        for i in range(-1, 8):
            p.changeDynamics(self.robot, i, lateralFriction=dr['mu'] if i in self.feet else .5, restitution=0,
                             jointDamping=.0, rollingFriction=dr.get('foot_roll', 0.) if i in self.feet else 0.,
                             spinningFriction=dr.get('foot_spin', 0.) if i in self.feet else 0., physicsClientId=c)
        for i in range(8):
            p.setJointMotorControl2(self.robot, i, p.VELOCITY_CONTROL, force=0, physicsClientId=c)
        # per-joint servo state (see drive): backlash play position, held target (dead zone), filtered target
        self.bl, self.held, self.filt = {}, {}, {}
        self.imu, self.step_i = (0., 0.), 0
        self.noise = np.random.default_rng(int(dr.get('noise_seed', 0)))

    def place(self, angles):
        c = self.c
        for n, a in angles.items():
            p.resetJointState(self.robot, self.jid[n], math.radians(a), physicsClientId=c)
        p.resetBasePositionAndOrientation(self.robot, [0, 0, .3], [0, 0, 0, 1], physicsClientId=c)
        aabb = min(p.getAABB(self.robot, i, physicsClientId=c)[0][2] for i in range(-1, 8))
        p.resetBasePositionAndOrientation(self.robot, [0, 0, .3 - aabb + .002], [0, 0, 0, 1], physicsClientId=c)

    def reflex(self, dr):
        """ASSUMPTION (the real firmware gyro-balance law is [ONBEKEND]): shoulder offsets (deg) from the sensed pitch/roll.
        Pitch (nose down = +): all shoulders turn the feet forward (negative) by gain * pitch (foot placed under the falling body).
        Roll (left side up = +): left shoulders + / right shoulders - by gain * roll. Sensor = base orientation + noise, sampled at REFLEX_HZ."""
        gp, gr = dr.get('reflex_pitch', 0.), dr.get('reflex_roll', 0.)
        if not (gp or gr):
            return {}
        if self.step_i % max(1, HZ // REFLEX_HZ) == 0:
            q = p.getBasePositionAndOrientation(self.robot, physicsClientId=self.c)[1]
            roll, pitch, _ = (math.degrees(v) for v in p.getEulerFromQuaternion(q))
            nz = dr.get('imu_noise_deg', 0.)
            self.imu = (roll + self.noise.normal(0, nz), pitch + self.noise.normal(0, nz))
        roll, pitch = self.imu
        return {n: -gp * pitch + (gr * roll if n.startswith('left') else -gr * roll)
                for n in self.order if 'shoulder' in n}

    def drive(self, angles, dr):
        """Servo model. Legacy (all realism params neutral): PyBullet position control, high gain, force/velocity limits.
        Realistic: command -> backlash (play operator) -> dead zone (held target) -> first-order lag (P-controller bandwidth),
        torque and speed limits scaled by battery voltage. All parameters are estimates, see REALISM."""
        self.step_i += 1
        sc = dr.get('vbat', VBAT_NOM) / VBAT_NOM
        bl_h, db, bw = dr.get('backlash_deg', 0.) / 2, dr.get('deadband_deg', 0.), dr.get('servo_bw_hz', 0.)
        alpha = 1 - math.exp(-2 * math.pi * bw / HZ) if bw > 0 else 1.
        refl = self.reflex(dr)
        for n, a in angles.items():
            t = a + dr['offset'][n] + refl.get(n, 0.)
            if n not in self.bl:
                self.bl[n] = self.held[n] = self.filt[n] = t
            if t > self.bl[n] + bl_h:
                self.bl[n] = t - bl_h
            elif t < self.bl[n] - bl_h:
                self.bl[n] = t + bl_h
            if abs(self.bl[n] - self.held[n]) > db:
                self.held[n] = self.bl[n]
            self.filt[n] += alpha * (self.held[n] - self.filt[n])
            p.setJointMotorControl2(self.robot, self.jid[n], p.POSITION_CONTROL, targetPosition=math.radians(self.filt[n]),
                                    force=SERVO['torque'] * dr['torque'] * sc, maxVelocity=math.radians(dr['speed'] * sc),
                                    positionGain=.4, velocityGain=1., physicsClientId=self.c)


def default_dr():
    return {'mu': .8, 'mass': 1., 'com_x': 0., 'com_y': 0., 'torque': 1., 'speed': SERVO['speed'], 'delay_ms': 0.,
            'offset': {j: 0. for j in JOINTS}, 'tilt_x': 0., 'tilt_y': 0., 'pebbles': [],
            **{k: v[2] for k, v in REALISM.items()}, 'reflex_pitch': 0., 'reflex_roll': 0., 'noise_seed': 0}


def random_dr(rng, mu=(.25, .6), rough=False, step=None, realism=None, reflex=False):
    """realism None = module default USE_REALISM. With realism False no extra random numbers are drawn, so the old worlds
    (and the Gang 7/7b results) are reproduced exactly. reflex True: random gains (ASSUMED reflex, deg shoulder per deg tilt)."""
    d = default_dr()
    d['neck_dx'] = NECK_DX
    real = USE_REALISM if realism is None else realism
    d.update(mu=float(rng.uniform(*mu)), mass=float(rng.uniform(.9, 1.2)), com_x=float(rng.uniform(-.008, .008)),
             com_y=float(rng.uniform(-.004, .004)), torque=float(rng.uniform(.7, 1.1)), speed=float(rng.uniform(250, 400)),
             delay_ms=float(rng.uniform(0, 60)), offset={j: float(rng.uniform(-3, 3)) for j in JOINTS},
             tilt_x=float(rng.uniform(-1.5, 1.5)), tilt_y=float(rng.uniform(-1.5, 1.5)))
    reflex = reflex or USE_REFLEX
    if real:
        for k, (lo, hi, _) in REALISM.items():
            d[k] = float(rng.uniform(lo, hi))
        d['noise_seed'] = int(rng.integers(1 << 30))
        if reflex:
            d.update(reflex_pitch=float(rng.uniform(0, .5)), reflex_roll=float(rng.uniform(0, .3)))
    if step:   # (low, high) mm: an obstacle bar across the path
        d['step_mm'] = float(rng.uniform(*step))
    if rough:
        d['pebbles'] = [(float(rng.uniform(.03, .6)), float(rng.uniform(-.08, .08)), float(rng.uniform(.004, .01))) for _ in range(12)]
    return d


def episode(sim, frames, fps, dr, walk_s=6., settle_s=1., record=False):
    """Zero-order hold of the frames at fps (like skill playback: each frame is a servo target), servo delay, metrics."""
    sim.build(dr)
    sim.place(frames[0])
    c, rob, n = sim.c, sim.robot, len(frames)
    delay = int(round(dr['delay_ms'] / 1000 * HZ))
    queue = []
    steps = int((settle_s + walk_s) * HZ)
    energy, slip, nonfoot, fell, tilt2, maxtilt = 0., 0., 0, False, 0., 0.
    start = None
    trace, heights, zs = [], {}, []
    touch = {f: 0 for f in sim.feet}   # per foot: samples with ground contact (added 2026-12-10 for Gang 3e: rear feet dragging)
    for st in range(steps):
        t = st / HZ
        idx = 0 if t < settle_s else int((t - settle_s) * fps) % n
        queue.append(idx)
        sim.drive(frames[queue[max(0, len(queue) - 1 - delay)]], dr)
        p.stepSimulation(physicsClientId=c)
        if st % 4:
            continue
        pos, q = p.getBasePositionAndOrientation(rob, physicsClientId=c)
        roll, pitch, yaw = p.getEulerFromQuaternion(q)
        if t >= settle_s and start is None:
            start = (pos, yaw)
        if record and st % 8 == 0:
            trace.append((round(t, 3), [round(v, 4) for v in pos], [round(math.degrees(v), 2) for v in (roll, pitch, yaw)]))
        if t < settle_s:
            continue
        if abs(roll) > math.radians(50) or abs(pitch) > math.radians(50) or pos[2] < .03:
            fell = True
            break
        tilt2 += roll * roll + pitch * pitch
        zs.append(pos[2])
        maxtilt = max(maxtilt, abs(roll), abs(pitch))
        js = p.getJointStates(rob, range(8), physicsClientId=c)
        energy += sum(abs(j[1] * j[3]) for j in js) * 4 / HZ
        cps = p.getContactPoints(rob, physicsClientId=c)
        for cp in cps:
            if cp[3] not in sim.feet:
                nonfoot += 1
        for f in sim.feet:
            if any(cp[3] == f for cp in cps):
                touch[f] += 1
            if any(cp[3] == f and cp[2] == sim.plane for cp in cps):
                ls = p.getLinkState(rob, f, computeLinkVelocity=1, physicsClientId=c)
                slip += math.hypot(ls[6][0], ls[6][1]) * 4 / HZ
            elif not any(cp[3] == f for cp in cps):   # swing foot: height of the foot tip above the (flat) ground
                ls = p.getLinkState(rob, f, physicsClientId=c)
                tip = p.multiplyTransforms(ls[4], ls[5], [0, 0, -LOWER / 1000], [0, 0, 0, 1])[0]
                heights.setdefault(f, []).append(tip[2])
    pos, q = p.getBasePositionAndOrientation(rob, physicsClientId=c)
    yaw = p.getEulerFromQuaternion(q)[2]
    t_walk = max(1e-3, (st + 1) / HZ - settle_s)
    p0, y0 = start if start else (pos, yaw)
    dx, dy = pos[0] - p0[0], pos[1] - p0[1]
    samples = max(1, (st - settle_s * HZ) / 4)
    res = {'speed_cm_s': 100 * dx / walk_s, 'drift_cm': 100 * dy, 'yaw_deg': math.degrees(yaw - y0), 'fell': fell,
           'rms_tilt_deg': math.degrees(math.sqrt(tilt2 / samples)), 'max_tilt_deg': math.degrees(maxtilt),
           'energy_J': energy, 'slip_m': slip, 'body_contact_share': nonfoot / samples, 'walked_s': t_walk,
           # foot clearance: per foot the 90th percentile of the swing-foot tip height (mm), averaged over the four feet
           'clearance_mm': float(np.mean([1000 * np.percentile(v, 90) for v in heights.values()])) if heights else 0.,
           # body bob: std of the body height while walking (mm); added 2026-12-07 for gang_AT_AT (a level, steady body)
           'bob_mm': float(1000 * np.std(zs)) if len(zs) > 1 else 0.,
           # per foot (LV, RV, RA, LA): share of the walk with contact, and swing clearance (90th pct, mm; 0 = never in the air)
           'contact_share': [round(touch[f] / samples, 3) for f in sim.feet],
           'clearance_per_foot_mm': [round(1000 * float(np.percentile(heights[f], 90)), 1) if heights.get(f) else 0. for f in sim.feet],
           'crossed_step': bool(dr.get('step_mm')) and not fell and pos[0] > .13 + .01 + SHOULDER_X + .03}
    if record:
        res['trace'] = trace
    return res


W_LIFT = .15      # cm/s-equivalent per mm of foot clearance above LIFT_FREE_MM (capped at LIFT_CAP_MM): stepping high is good
LIFT_FREE_MM, LIFT_CAP_MM, W_STEP = 8., 30., 8.   # W_STEP: bonus for getting the whole body over the obstacle bar (step worlds)


def reward(m):
    """Higher is better. Forward speed (cm/s) minus penalties; falls dominate. Foot clearance and crossing an obstacle are
    rewarded (added 2026-11-30, after Gang 7 was found: Gang 7/7b were optimised WITHOUT these two terms)."""
    lift = W_LIFT * min(max(m.get('clearance_mm', 0.) - LIFT_FREE_MM, 0.), LIFT_CAP_MM - LIFT_FREE_MM)
    return (m['speed_cm_s'] + lift + (W_STEP if m.get('crossed_step') else 0.) - .5 * abs(m['drift_cm']) / 6 - .15 * abs(m['yaw_deg']) - .25 * m['rms_tilt_deg']
            - 2. * m['slip_m'] / 6 * 100 / 10 - .3 * m['energy_J'] - 20 * m['body_contact_share'] - (60 if m['fell'] else 0))


# ---------------------------------------------------------------- gang_AT_AT (2026-12-07)
# Style target, our own reading of how the AT-AT walker moves in the Star Wars films (a design inspiration, no technical source):
# a slow, deliberate four-beat walk, one leg in the air at a time (hind leg, then the front leg of the same side), the body
# high and level, the feet lifted clearly and set down again. Translated to the gait family:
#   order = lateral sequence LA -> LV -> RA -> RV (= GANG_GOLF), duty >= 0.75 (always 3 feet down), high H, high lift, long cycle.
ATAT_ORDER = {'LA': 0, 'LV': .25, 'RA': .5, 'RV': .75}
ATAT_FRAMES = 32     # slow + smooth: 32 frames; cycle >= 1.1 s keeps fps <= 29 (the Gang-maker fps field goes to 30)
SPACE_ATAT = {'H': (128, 142), 'xcF': (-10, 30), 'xcR': (-30, 10), 'stride': (30, 70), 'lift': (12, 30), 'duty': (.75, .85),
              'cycle': (1.1, 2.4)}
# Smoothness (added after the first run, 2026-12-07): that winner planted the front foot at 149.9 of 150 mm reach, a near
# singular pose where the knee jumped 58 deg between two frames. Now penalised: max joint jump between frames above
# ATAT_MAX_JUMP (= the Gang-maker warning threshold) and foot reach above ATAT_MAX_REACH_MM.
ATAT_MAX_JUMP, ATAT_MAX_REACH_MM, W_ATAT_JUMP, W_ATAT_REACH = 25., 145., 2., 5.
# feasible start points (no clamp, frame_checks clean, jump <= 25, reach <= 145). With the 'krab' front knee (kFront -1) a high
# lift pushes the front knee past its -75 deg limit; with front knees forward (kFront +1) lift up to 30 mm is possible.
ATAT_START = {-1: {'H': 140, 'xcF': 0, 'xcR': 0, 'stride': 56, 'lift': 16, 'duty': .8, 'cycle': 1.6},
              1: {'H': 132, 'xcF': 0, 'xcR': -10, 'stride': 56, 'lift': 26, 'duty': .8, 'cycle': 1.6}}


def atat_smooth_penalty(spec, frames):
    """Penalty for big joint jumps between consecutive frames (cyclic) and for a foot near full leg extension."""
    n = len(frames)
    jump = max(abs(frames[(i + 1) % n][j] - frames[i][j]) for i in range(n) for j in frames[i])
    h = spec['stride'] / 2
    reach = max(math.hypot(xc + d, spec['H']) for xc in (spec['xcF'], spec['xcR']) for d in (-h, h))
    return W_ATAT_JUMP * max(0., jump - ATAT_MAX_JUMP) + W_ATAT_REACH * max(0., reach - ATAT_MAX_REACH_MM), round(jump, 1), round(reach, 1)
ATAT_V_CAP = 8.       # cm/s: an AT-AT is slow on purpose; speed above this earns nothing, so style is not traded for speed
W_ATAT_TILT, W_ATAT_BOB = .5, .4   # extra penalty per degree rms tilt and per mm body bob (on top of reward())


def reward_atat(m):
    """reward() with the speed term capped at ATAT_V_CAP and extra penalties for tilt and body bob (a level, steady body)."""
    over = max(0., m['speed_cm_s'] - ATAT_V_CAP)
    return reward(m) - over - W_ATAT_TILT * m['rms_tilt_deg'] - W_ATAT_BOB * m.get('bob_mm', 0.)


# ---------------------------------------------------------------- specs
GANG3 = {'name': 'Gang 3 (krachtschouder)', 'frames': 16, 'order': {'LV': 0, 'RA': 0, 'RV': .5, 'LA': .5}, 'duty': .55, 'H': 140,
         'xcF': 20, 'xcR': -20, 'stride': 58, 'lift': 17, 'kFront': -1, 'kRear': 1, 'cycleSeconds': 1, 'fps': 16}
SPECS = {
    'gang3': GANG3,
    'gang3r': {**GANG3, 'name': 'Gang 3 achterom (krachtschouder omgekeerd)', 'reverse': True},   # = gait.js
    'gang4': {**GANG3, 'name': 'Gang 4', 'kFront': 1},
    'gang5': {**GANG3, 'name': 'Gang 5', 'frames': 12, 'duty': .6, 'H': 139, 'xcF': 25, 'cycleSeconds': .6, 'fps': 20},
    'gang6': {**GANG3, 'name': 'Gang 6', 'order': {'LA': 0, 'LV': .25, 'RA': .5, 'RV': .75}, 'duty': .75, 'cycleSeconds': 1.6, 'fps': 10},
    # result of 'optimise 28' (seed 7), fps rounded 25.6 -> 26; identical to the Gang 7 entry in gait.js GANG_SPECS
    'gang7': {**GANG3, 'name': 'Gang 7 (sim-geoptimaliseerd)', 'order': {'LV': 0, 'RA': .06, 'RV': .5, 'LA': .56}, 'duty': .7, 'H': 132,
              'xcF': 24, 'xcR': -45, 'stride': 30, 'lift': 12, 'cycleSeconds': .615, 'fps': 26},
    # result of 'optimise 28 out.json 1' (front knees forward), fps 25.6 -> 26; = Gang 7b in gait.js
    'gang7b': {**GANG3, 'name': 'Gang 7b (sim, voorknieen naar voor)', 'order': {'LV': 0, 'RA': .06, 'RV': .5, 'LA': .56}, 'duty': .75,
               'H': 122, 'xcF': -6, 'xcR': -31, 'stride': 40, 'lift': 22, 'kFront': 1, 'cycleSeconds': .615, 'fps': 26},
    # Gang K1..K3: Krachtschouder-familie (kFront=-1, kRear=+1, grote schouderzwaai 25-33 deg binnen -75 deg kniegrens, 2026-12-06); = gait.js
    'gangK1': {**GANG3, 'name': 'Gang K1 (krachtschouder stabiel)', 'order': {'LV': 0, 'RA': .08, 'RV': .5, 'LA': .58}, 'duty': .72,
               'H': 134, 'xcF': 19, 'xcR': -25, 'stride': 82, 'lift': 13, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .525, 'fps': 30.48},
    'gangK2': {**GANG3, 'name': 'Gang K2 (krachtschouder snel)', 'order': {'LV': 0, 'RA': .98, 'RV': .5, 'LA': .48}, 'duty': .64,
               'H': 134, 'xcF': 15, 'xcR': -23, 'stride': 90, 'lift': 11, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .485, 'fps': 32.99},
    # Gang K2_2 (2026-12-07): K2 met hogere voorzwaai; = gait.js
    'gangK2_2': {**GANG3, 'name': 'Gang K2_2 (K2, voorvoeten hoger)', 'order': {'LV': 0, 'RA': .98, 'RV': .5, 'LA': .48}, 'duty': .64,
                 'H': 136, 'xcF': 16, 'xcR': -23, 'stride': 82, 'lift': 14, 'liftR': 11, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .485, 'fps': 32.99},
    # Gang K2_3 (2026-12-07): K2_2 met extra hoge rechtervoorpoot (liftRV 20); = gait.js
    'gangK2_3': {**GANG3, 'name': 'Gang K2_3 (K2, rechtervoorpoot extra hoog)', 'order': {'LV': 0, 'RA': .98, 'RV': .5, 'LA': .48}, 'duty': .64,
                 'H': 140, 'xcF': 24, 'xcR': -23, 'stride': 58, 'lift': 14, 'liftR': 11, 'liftRV': 20, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .485, 'fps': 32.99},
    # Gang 1e (2026-12-07): verlengde nek; evalueer met NECK_DX = NECK_DX_GANG1E (zie dev-tools/gang1e_train.py); = gait.js
    'gang1e': {**GANG3, 'name': 'Gang 1e (verlengde nek, kantelgang)', 'order': {'LV': 0, 'RA': .91, 'RV': .5, 'LA': .41}, 'duty': .51,
               'H': 140, 'HF': 135, 'xcF': 21, 'xcR': -26, 'stride': 51, 'lift': 15, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .625, 'fps': 25.6},
    # Gang E2 (2026-12-07): 1e met gestrekt landende voorpoten (--e2 in dev-tools/gang1e_train.py); evalueer met NECK_DX = NECK_DX_GANG1E; = gait.js
    'gangE2': {**GANG3, 'name': 'Gang E2 (verlengde nek, gestrekt landen)', 'order': {'LV': 0, 'RA': .99, 'RV': .5, 'LA': .49}, 'duty': .59,
               'H': 144, 'HF': 141, 'xcF': 28, 'xcR': -15, 'stride': 40, 'lift': 19, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .625, 'fps': 25.6},
    # Gang 3e (2026-12-10): 1e met hogere achterzwaai (gang1e_train.py --3e --seed=11; grote pas: --seed=23); evalueer met NECK_DX = NECK_DX_GANG1E; = gait.js
    'gang3e': {**GANG3, 'name': 'Gang 3e (verlengde nek, achterpoten hoger)', 'order': {'LV': 0, 'RA': .96, 'RV': .5, 'LA': .46}, 'duty': .65,
               'H': 140, 'HF': 140, 'xcF': 11, 'xcR': -3, 'stride': 55, 'lift': 16, 'liftR': 21, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .75, 'fps': 21.33},
    'gang3e_groot': {**GANG3, 'name': 'Gang 3e grote pas (verlengde nek)', 'order': {'LV': 0, 'RA': .09, 'RV': .5, 'LA': .59}, 'duty': .63,
                     'H': 133, 'HF': 133, 'xcF': 24, 'xcR': -27, 'stride': 71, 'lift': 12, 'liftR': 33, 'kFront': -1, 'kRear': 1, 'cycleSeconds': 1.125, 'fps': 14.22},
    # Gang 4e (2026-12-10): 1e met veel meer schouderbeweging (31/36 deg i.p.v. 22/20) voor obstakels en oneffen terrein
    # ('--strikt --4e --seed=23 --par=8', 40 gen, run 2 in dev-tools/gang1e_train.py); evalueer met NECK_DX = NECK_DX_GANG1E; = gait.js
    'gang4e': {**GANG3, 'name': 'Gang 4e (verlengde nek, grote schouderzwaai)', 'order': {'LV': 0, 'RA': .1, 'RV': .5, 'LA': .6}, 'duty': .61,
               'H': 133, 'HF': 132, 'xcF': 13, 'xcR': -16, 'stride': 79, 'lift': 11, 'liftR': 28, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .625, 'fps': 25.6},
    'gangK3': {**GANG3, 'name': 'Gang K3 (krachtschouder terrein)', 'order': {'LV': 0, 'RA': .08, 'RV': .5, 'LA': .58}, 'duty': .68,
               'H': 140, 'xcF': 14, 'xcR': -13, 'stride': 60, 'lift': 17, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .615, 'fps': 26.02},
    'gangK4': {**GANG3, 'name': 'Gang K4 (krachtschouder lage-slip / rubber)', 'order': {'LV': 0, 'RA': .08, 'RV': .5, 'LA': .58}, 'duty': .7,
               'H': 137, 'xcF': 14, 'xcR': -19, 'stride': 78, 'lift': 14, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .64, 'fps': 25.0},
    'gangK5': {**GANG3, 'name': 'Gang K5 (krachtschouder golf, 3+ voeten)', 'order': {'LA': 0, 'LV': .25, 'RA': .5, 'RV': .75}, 'duty': .75,
               'H': 135, 'xcF': 12, 'xcR': -12, 'stride': 84, 'lift': 12, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .78, 'fps': 20.51},
    # Gang X1 (extreem, 2026-12-07): laag, grote pas, hoge zwaai, voorknieen naar voor; = gait.js
    'gangX1': {**GANG3, 'name': 'Gang X1 (extreem laag, hoog tillen)', 'order': {'LV': 0, 'RA': .08, 'RV': .5, 'LA': .58}, 'duty': .65,
               'H': 116, 'xcF': 32, 'xcR': -40, 'stride': 108, 'lift': 34, 'kFront': 1, 'kRear': 1, 'cycleSeconds': .8, 'fps': 20},
    # Gang X2a/X2b (2026-12-07): krabhouding (kFront -1) op het tempo van X1; = gait.js
    'gangX2a': {**GANG3, 'name': 'Gang X2a (krab extreem laag, voeten vooruit)', 'order': {'LV': 0, 'RA': .08, 'RV': .5, 'LA': .58}, 'duty': .65,
                'H': 126, 'xcF': 60, 'xcR': -45, 'stride': 40, 'lift': 16, 'liftR': 32, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .8, 'fps': 20},
    'gangX2b': {**GANG3, 'name': 'Gang X2b (krab grote pas)', 'order': {'LV': 0, 'RA': .08, 'RV': .5, 'LA': .58}, 'duty': .65,
                'H': 132, 'xcF': 35, 'xcR': -40, 'stride': 68, 'lift': 14, 'liftR': 32, 'kFront': -1, 'kRear': 1, 'cycleSeconds': .8, 'fps': 20},
    # gang_AT_AT (2026-12-07, run 2 with the smoothness penalty): 'optimise-atat 16 out.json 1 7' (front knees forward)
    # and 'optimise-atat 16 out.json -1 7' (krab); = gait.js GANG_SPECS
    'gang_AT_AT': {**GANG3, 'name': 'gang_AT_AT', 'frames': 32, 'order': {'LA': 0, 'LV': .25, 'RA': .5, 'RV': .75}, 'duty': .82,
                   'H': 129, 'xcF': 10, 'xcR': -30, 'stride': 61, 'lift': 30, 'kFront': 1, 'kRear': 1, 'cycleSeconds': 1.5, 'fps': 21.33},
    'gang_AT_AT_krab': {**GANG3, 'name': 'gang_AT_AT (krab)', 'frames': 32, 'order': {'LA': 0, 'LV': .25, 'RA': .5, 'RV': .75}, 'duty': .82,
                        'H': 138, 'xcF': 3, 'xcR': -9, 'stride': 58, 'lift': 16, 'kFront': -1, 'kRear': 1, 'cycleSeconds': 1.375, 'fps': 23.27},
}
# search space: name -> (low, high); fps follows from frames / cycle
KFRONT = -1   # knee bend of the front legs: -1 = lower leg inward (Gang 3 'krab'), +1 = forward (Gang 4); 'optimise ... +1' switches
SPACE = {'H': (105, 142), 'xcF': (-10, 45), 'xcR': (-45, 10), 'stride': (30, 90), 'lift': (10, 30), 'duty': (.5, .75),
         'cycle': (.6, 1.4), 'lag': (-.15, .15)}


def spec_from(x, frames=16):
    v = {k: float(np.clip(x[i], *SPACE[k])) for i, k in enumerate(SPACE)}
    cyc = round(v['cycle'] * frames / 2) / (frames / 2)       # fps an integer multiple of 0.5 frame/s
    lag = round(v['lag'], 2)
    return {'name': 'Gang 7', 'frames': frames, 'order': {'LV': 0, 'RA': round(lag % 1, 2), 'RV': .5, 'LA': round((.5 + lag) % 1, 2)},
            'duty': round(v['duty'], 2), 'H': round(v['H']), 'xcF': round(v['xcF']), 'xcR': round(v['xcR']),
            'stride': round(v['stride']), 'lift': round(v['lift']), 'kFront': KFRONT, 'kRear': 1,
            'cycleSeconds': round(cyc, 3), 'fps': round(frames / cyc, 2)}


def spec_from_atat(x, frames=ATAT_FRAMES):
    v = {k: float(np.clip(x[i], *SPACE_ATAT[k])) for i, k in enumerate(SPACE_ATAT)}
    cyc = round(v['cycle'] * frames / 2) / (frames / 2)       # fps an integer multiple of 0.5 frame/s
    return {'name': 'gang_AT_AT', 'frames': frames, 'order': dict(ATAT_ORDER), 'duty': round(v['duty'], 2), 'H': round(v['H']),
            'xcF': round(v['xcF']), 'xcR': round(v['xcR']), 'stride': round(v['stride']), 'lift': round(v['lift']),
            'kFront': KFRONT, 'kRear': 1, 'cycleSeconds': round(cyc, 3), 'fps': round(frames / cyc, 2)}


def evaluate(sim, spec, drs, walk_s=6., rew=None):
    rew = rew or reward
    try:
        frames = gait_frames(spec)
    except ValueError as e:
        return -200., {'error': str(e)}
    chk = frame_checks(spec, frames)
    pen = 50. * len(chk['problems'])
    if rew is reward_atat:
        sp, chk['max_jump_deg'], chk['max_reach_mm'] = atat_smooth_penalty(spec, frames)
        pen += sp
    ms =[episode(sim, frames, spec['fps'], d, walk_s) for d in drs]
    rs = [rew(m) for m in ms]
    score = float(np.mean(rs) - .5 * np.std(rs)) - pen      # risk-averse: mean minus half a std over the randomised worlds
    agg = {k: round(float(np.mean([m[k] for m in ms])), 2) for k in ('speed_cm_s', 'drift_cm', 'yaw_deg', 'rms_tilt_deg', 'max_tilt_deg', 'energy_J', 'slip_m', 'body_contact_share', 'bob_mm')}
    agg['clearance_mm'] = round(float(np.mean([m['clearance_mm'] for m in ms])), 1)
    agg['contact_share'] = [round(float(v), 3) for v in np.mean([m['contact_share'] for m in ms], 0)]          # LV, RV, RA, LA
    agg['clearance_per_foot_mm'] = [round(float(v), 1) for v in np.mean([m['clearance_per_foot_mm'] for m in ms], 0)]
    agg['crossed_step'] = int(sum(m['crossed_step'] for m in ms))
    agg['falls'] = int(sum(m['fell'] for m in ms))
    agg['episodes'] = len(ms)
    agg['speed_min_cm_s'] = round(float(min(m['speed_cm_s'] for m in ms)), 2)
    agg['checks'] = chk
    return score, agg


def test_set(seed=1234, n=10):
    rng = np.random.default_rng(seed)
    return {'mu=0.30': [random_dr(rng, (.3, .3)) for _ in range(n)],
            'mu=0.45': [random_dr(rng, (.45, .45)) for _ in range(n)],
            'mu=0.80 (oude sim)': [random_dr(rng, (.8, .8)) for _ in range(n)],
            'ruw mu=0.45': [random_dr(rng, (.45, .45), rough=True) for _ in range(n)],
            'drempel 10 mm mu=0.45': [random_dr(rng, (.45, .45), step=(10, 10)) for _ in range(n)],
            'drempel 20 mm mu=0.45': [random_dr(rng, (.45, .45), step=(20, 20)) for _ in range(n)]}


def full_eval(sim, spec, rew=None):
    out = {}
    for k, drs in test_set().items():
        s, agg = evaluate(sim, spec, drs, rew=rew)
        agg['score'] = round(s, 2)
        out[k] = agg
    return out


def optimise(sim, gens=30, lam=12, seed=7, mode='diag'):
    """Separable CMA-ES-style (mu/mu_w, lambda) search in normalised space, common random worlds per generation.
    mode 'diag': the original Gang 7 search from Gang 3; mode 'atat': gang_AT_AT (SPACE_ATAT, reward_atat, lateral sequence)."""
    rng = np.random.default_rng(seed)
    if mode == 'atat':
        space, make, rew = SPACE_ATAT, spec_from_atat, reward_atat
        x0 = np.array([ATAT_START[KFRONT][k] for k in SPACE_ATAT])
    else:
        space, make, rew = SPACE, spec_from, reward
        x0 = np.array([GANG3['H'], GANG3['xcF'], GANG3['xcR'], GANG3['stride'], GANG3['lift'], GANG3['duty'], 1., 0.])
    lo, hi = np.array([v[0] for v in space.values()]), np.array([v[1] for v in space.values()])
    ref = make(x0) if mode == 'atat' else GANG3
    m = (x0 - lo) / (hi - lo)
    sig, diag = .2, np.ones(len(m))
    mu = lam // 2
    w = np.log(mu + .5) - np.log(np.arange(1, mu + 1))
    w /= w.sum()
    best = (-1e9, None, None)
    hist = []
    for g in range(gens):
        drs = [random_dr(rng) for _ in range(4)] + [random_dr(rng, step=(8, 25)) for _ in range(2)]   # 2 of 6 worlds with an obstacle
        z = rng.standard_normal((lam, len(m)))
        xs = np.clip(m + sig * np.sqrt(diag) * z, 0, 1)
        scored = []
        for x in xs:
            spec = make(lo + x * (hi - lo))
            s, agg = evaluate(sim, spec, drs, rew=rew)
            scored.append((s, x, spec, agg))
        scored.sort(key=lambda r: -r[0])
        elite = np.array([r[1] for r in scored[:mu]])
        new_m = (w[:, None] * elite).sum(0)
        step = (elite - m) / max(sig, 1e-6)
        diag = .8 * diag + .2 * (w[:, None] * step ** 2).sum(0) / max(1e-9, sig ** 2 / sig ** 2)
        diag = np.clip(diag / diag.mean(), .2, 5)
        succ = np.mean([r[0] for r in scored[:mu]]) > (hist[-1]['elite_mean'] if hist else -1e9)
        sig = float(np.clip(sig * (1.1 if succ else .85), .03, .4))
        m = new_m
        if scored[0][0] > best[0]:
            best = (scored[0][0], scored[0][2], scored[0][3])
        hist.append({'gen': g, 'best': round(scored[0][0], 2), 'elite_mean': float(np.mean([r[0] for r in scored[:mu]])), 'sigma': round(sig, 3),
                     'spec': scored[0][2]})
        print(f"gen {g:2d} best {scored[0][0]:7.2f} elite {hist[-1]['elite_mean']:7.2f} sigma {sig:.3f} "
              f"v={scored[0][3].get('speed_cm_s')} falls={scored[0][3].get('falls')} bob={scored[0][3].get('bob_mm')} "
              f"{json.dumps({k: scored[0][2][k] for k in ('H', 'xcF', 'xcR', 'stride', 'lift', 'duty', 'cycleSeconds')})} lag={scored[0][2]['order']['RA']}",
              flush=True)
    # re-rank the best of the last generations' winners plus the final mean on fresh worlds (avoid lucky draws)
    cands = [h['spec'] for h in hist[-8:]] + [make(lo + m * (hi - lo)), ref]
    rng2 = np.random.default_rng(4321)
    val = [random_dr(rng2) for _ in range(16)]
    ranked = sorted(((evaluate(sim, c, val, rew=rew)[0], c) for c in cands), key=lambda r: -r[0])
    return ranked, hist


def main():
    global USE_REALISM, USE_REFLEX, KFRONT
    a = sys.argv[1:] or ['check']
    if '--legacy' in a:     # old almost-ideal servo model (reproduces Gang 7/7b)
        USE_REALISM = False
    USE_REFLEX = '--reflex' in a    # random ASSUMED gyro reflex in every world
    a = [x for x in a if not x.startswith('--')]
    sim = Sim()
    if a[0] == 'check':
        for s, k in ((0, 0), (30, 0), (0, 40), (-20, -60), (25, 70)):    # FK of the physics model vs robotToFoot
            d = default_dr()
            sim.build(d)
            ang = {j: (s if 'shoulder' in j else k) for j in JOINTS}
            for n, v in ang.items():
                p.resetJointState(sim.robot, sim.jid[n], math.radians(v), physicsClientId=sim.c)
            p.resetBasePositionAndOrientation(sim.robot, [0, 0, .3], [0, 0, 0, 1], physicsClientId=sim.c)
            sh = p.getLinkState(sim.robot, sim.jid['left-front-shoulder-joint'], physicsClientId=sim.c)[4]
            kn = p.getLinkState(sim.robot, sim.jid['left-front-knee-joint'], physicsClientId=sim.c)[4]
            q = p.getLinkState(sim.robot, sim.jid['left-front-knee-joint'], physicsClientId=sim.c)[5]
            tip = p.multiplyTransforms(kn, q, [0, 0, -LOWER / 1000], [0, 0, 0, 1])[0]
            fx, fy, _, _ = robot_to_foot(s, k)
            print(f's={s:4} k={k:4}  sim foot dx={1000 * (tip[0] - sh[0]):7.2f} dz={1000 * (tip[2] - sh[2]):7.2f}   robotToFoot x={fx:7.2f} y={fy:7.2f}')
        for key, spec in SPECS.items():
            fr = gait_frames(spec)
            print(key, json.dumps(frame_checks(spec, fr)))
    elif a[0] == 'eval':
        print(json.dumps(full_eval(sim, SPECS[a[1]]), indent=1))
    elif a[0] == 'eval-json':
        spec = json.loads(Path(a[1]).read_text(encoding='utf-8'))['best']
        print(json.dumps(full_eval(sim, spec), indent=1))
    elif a[0] == 'optimise':
        gens = int(a[1]) if len(a) > 1 else 30
        out = Path(a[2]) if len(a) > 2 else Path('gait_lab_out.json')
        KFRONT = int(a[3]) if len(a) > 3 else -1
        ranked, hist = optimise(sim, gens)
        best = ranked[0][1]
        doc = {'best': best, 'validation_score': round(ranked[0][0], 2), 'ranked': [(round(s, 2), c) for s, c in ranked],
               'history': hist, 'frames': gait_frames(best), 'checks': frame_checks(best, gait_frames(best)),
               'test_best': full_eval(sim, best), 'test_gang3': full_eval(sim, GANG3), 'model': {'servo': SERVO, 'est': EST}}
        out.write_text(json.dumps(doc, indent=1), encoding='utf-8')
        print('BEST', json.dumps(best))
    elif a[0] == 'optimise-atat':     # gang_AT_AT: optimise-atat [gens] [out.json] [kFront -1|1] [seed]
        gens = int(a[1]) if len(a) > 1 else 24
        out = Path(a[2]) if len(a) > 2 else Path('gait_lab_atat.json')
        KFRONT = int(a[3]) if len(a) > 3 else -1
        seed = int(a[4]) if len(a) > 4 else 7
        ranked, hist = optimise(sim, gens, seed=seed, mode='atat')
        best = ranked[0][1]
        doc = {'best': best, 'validation_score': round(ranked[0][0], 2), 'ranked': [(round(s, 2), c) for s, c in ranked],
               'history': hist, 'frames': gait_frames(best), 'checks': frame_checks(best, gait_frames(best)),
               'test_best': full_eval(sim, best, reward_atat), 'test_gangK5': full_eval(sim, SPECS['gangK5'], reward_atat),
               'test_gang6': full_eval(sim, SPECS['gang6'], reward_atat), 'model': {'servo': SERVO, 'est': EST},
               'smooth': dict(zip(('penalty', 'max_jump_deg', 'max_reach_mm'), atat_smooth_penalty(best, gait_frames(best)))),
               'reward': {'v_cap_cm_s': ATAT_V_CAP, 'w_tilt': W_ATAT_TILT, 'w_bob': W_ATAT_BOB,
                          'max_jump_deg': ATAT_MAX_JUMP, 'max_reach_mm': ATAT_MAX_REACH_MM}}
        out.write_text(json.dumps(doc, indent=1), encoding='utf-8')
        print('BEST', json.dumps(best))


if __name__ == '__main__':
    main()
