"""VEROUDERD (2026-11-30): flips the front lower legs and uses the old coop sign convention, not team-nul. Use dev-tools/gait_lab.py.

Three hand-tuned "crab" gaits (trot / crawl / amble) for Bittle with the Try 2 legs: IK foot paths, PyBullet run with the coop-sim servo model, metrics, GIF + PNG strip + JSON per variant.

Usage (from anywhere): .venv\\Scripts\\python.exe dev-tools\\crab_gaits.py [outdir] [variant ...]   (variants: A_draf B_kruip C_ritsel)
Reuses app/coop (CoopRobot servo limits, gaits.solve IK); touches no platform code. Writes a git-ignored front-knee Try 2 URDF to robot-models/bittle/generated/.
"""
import json
import math
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'app'))
import pybullet as p  # noqa: E402
import pybullet_data  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

from coop import frames, gaits  # noqa: E402
from coop import legs as leg_design  # noqa: E402
from coop.robot import CoopRobot  # noqa: E402

TRY2 = ROOT / 'robot-models' / 'bittle' / 'legs' / 'bittle-try2.urdf'
GENERATED = ROOT / 'robot-models' / 'bittle' / 'generated'
URL = '/assets/bittle/generated/bittle-try2-frontknees.urdf'
LEGS = leg_design.LEGS  # left-back, left-front, right-back, right-front (as in coop)
HZ, FRAME_S, SETTLE_S, WALK_S, RAMP_S = 240, .02, 1., 8., .4
SERVO = {'torque': .29, 'speed': 350.0}  # coop default (config.py): unconfirmed retailer torque, loaded speed from skills.py
TOL = .003  # m: a knee/foot counts as "inward" when it is this far toward the body centre from its shoulder
INDEX = {'left-front': 8, 'right-front': 9, 'right-back': 10, 'left-back': 11}  # OpenCat shoulder servo; knee = +4

# Foot path parameters. reach = foot forward (front) / backward (rear) of its shoulder, hip_height = foot below shoulder (m).
VARIANTS = {
    'A_draf': dict(naam='Krab-draf (2-takt, diagonale paren)', hip_height=.060, front_reach=.075, rear_reach=.075,
                   stride=.050, lift=.022, period=.50, duty=.55, profile='arc',
                   phase={'left-front': 0., 'right-back': 0., 'right-front': .5, 'left-back': .5}),
    'B_kruip': dict(naam='Krab-kruip (4-takt, LA-LV-RA-RV)', hip_height=.060, front_reach=.080, rear_reach=.080,
                    stride=.040, lift=.022, period=1.60, duty=.76, profile='box',
                    phase={'left-back': 0., 'left-front': .25, 'right-back': .5, 'right-front': .75}),
    'C_ritsel': dict(naam='Krab-ritsel (laag, diagonale volgorde, korte snelle passen)', hip_height=.050, front_reach=.085,
                     rear_reach=.085, stride=.030, lift=.014, period=.60, duty=.64, profile='arc',
                     phase={'left-back': 0., 'right-front': .25, 'right-back': .5, 'left-front': .75}),
}


def build_urdf():
    """Try 2 URDF with the front lower legs mounted the other way round (knees forward), like coop/legs.py does for 'crab'."""
    tree = ET.parse(TRY2)
    root = tree.getroot()
    links = {l.get('name'): l for l in root.findall('link')}
    joints = {j.get('name'): j for j in root.findall('joint')}
    for leg in ('left-front', 'right-front'):
        leg_design._turn_link(links[f'{leg}-knee-link'])
        leg_design._mirror_limits(joints[f'{leg}-knee-joint'])
    for mesh in root.iter('mesh'):
        if not mesh.get('filename').startswith('../'):
            mesh.set('filename', '../legs/' + mesh.get('filename'))
    GENERATED.mkdir(exist_ok=True)
    out = GENERATED / 'bittle-try2-frontknees.urdf'
    tree.write(out, encoding='unicode', xml_declaration=True)
    return out


def ease(t):
    return (1 - math.cos(math.pi * min(1., max(0., t)))) / 2


def foot_offset(v, ph, stride):
    """(forward, up) offset of a foot at cycle phase ph: backward along the ground, then lifted forward."""
    d = v['duty']
    if ph < d:
        return stride * (.5 - ph / d), 0.
    s = (ph - d) / (1 - d)
    if v['profile'] == 'box':  # straight up, carry forward at height, straight down (as coop's crab)
        q = .25
        carry = ease((s - q) / (1 - 2 * q))
        h = ease(s / q) if s < .5 else ease((1 - s) / q)
        return stride * (-.5 + carry), v['lift'] * h
    return stride * (-.5 + ease(s)), v['lift'] * math.sin(math.pi * s)


def make_table(geometry, v, mapping):
    """One cycle of joint angles at 50 Hz plus the IK knee/foot points (body axes). Returns (stance_pose, rows)."""
    def pose_at(phase, moving=True):
        pose, pts, bad = {}, {}, []
        for leg in LEGS:
            g = geometry[leg]
            reach = v['front_reach'] if 'front' in leg else -v['rear_reach']
            fw, up = foot_offset(v, (phase - v['phase'][leg]) % 1, v['stride']) if moving else (0., 0.)
            pts[leg] = {}
            angles, ok = gaits.solve(g, g['hip'] + np.array([reach + fw, 0., -v['hip_height'] + up]), pts[leg])
            pose.update(angles)
            if not ok:
                bad.append(leg)
        return pose, pts, bad
    stance, _, bad = pose_at(0., False)
    if bad:
        raise ValueError(f'stance unreachable for {bad}')
    n = round(v['period'] / FRAME_S)
    rows, warned = [], set()
    for i in range(n):
        pose, pts, bad = pose_at(i / n)
        warned.update(bad)
        rows.append({'t': round(i * v['period'] / n, 4), 'urdf_deg': {k: round(x, 2) for k, x in pose.items()},
                     'pts': pts})
    return stance, rows, sorted(warned)


def servo_row(urdf_deg, mapping):
    out = {}
    for name, val in urdf_deg.items():
        m = mapping[name]
        out[m['servo']] = round(m['sign'] * val + m['offset'], 1)
    return [out[k] for k in range(8, 16)]  # indices 8..15 = LV RV RA LA shoulders, LV RV RA LA knees


class Rig:
    def __init__(self):
        self.c = p.connect(p.DIRECT)
        p.setGravity(0, 0, -9.81, physicsClientId=self.c)
        p.setTimeStep(1 / HZ, physicsClientId=self.c)
        p.setPhysicsEngineParameter(numSolverIterations=80, physicsClientId=self.c)  # as coop/session.py
        self.plane = p.createMultiBody(0, p.createCollisionShape(p.GEOM_PLANE, physicsClientId=self.c), physicsClientId=self.c)
        p.changeDynamics(self.plane, -1, lateralFriction=1., restitution=0., physicsClientId=self.c)  # x feet .8 = coop ground
        legs = {**leg_design.stock_design(), 'front_knees': 'forward'}
        self.r = CoopRobot(self.c, {'model': URL, 'forward_axis': '+y', 'payload': [], 'legs': legs, 'servo': SERVO,
                                    'gait': {}})
        self.geometry = self.r.gait_legs
        self.legs_design = legs
        for i in self.r.feet.values():
            p.changeDynamics(self.r.robot, i, lateralFriction=.8, physicsClientId=self.c)
        self.hips = {leg: self.r.links[f'{leg}-shoulder-link'] for leg in LEGS}

    def to_body(self):
        pos, q = frames.link_frame(self.c, self.r.robot, -1)
        return pos, frames.inverse(frames.multiply(q, self.r.alignment))

    def leg_points(self):
        """Shoulder, knee, foot tip of each leg in body axes, from Bullet's link poses."""
        pos, inv = self.to_body()
        rel = lambda w: np.array(frames.rotate(inv, [w[i] - pos[i] for i in range(3)]))
        out = {}
        for leg in LEGS:
            hp, _ = frames.link_frame(self.c, self.r.robot, self.hips[leg])
            kp, kq = frames.link_frame(self.c, self.r.robot, self.r.links[f'{leg}-knee-link'])
            tip = p.multiplyTransforms(kp, kq, leg_design.foot_tip(leg, self.legs_design), frames.IDENTITY)[0]
            out[leg] = (rel(hp), rel(kp), rel(tip), tip, kp, kq)
        return out

    def tip_velocity(self, leg, tip):
        s = p.getLinkState(self.r.robot, self.r.links[f'{leg}-knee-link'], computeLinkVelocity=1,
                           computeForwardKinematics=1, physicsClientId=self.c)
        v, w, com = np.array(s[6]), np.array(s[7]), np.array(s[0])
        return v + np.cross(w, np.array(tip) - com)


def run(v, name, rig, table_rows, stance):
    r, c = rig.r, rig.c
    r.running = False
    r.pose(stance)
    q = p.getQuaternionFromEuler([0, 0, frames.base_yaw(0., '+y')])
    p.resetBasePositionAndOrientation(r.robot, [0, 0, 1.], q, physicsClientId=c)
    p.resetBaseVelocity(r.robot, [0, 0, 0], [0, 0, 0], physicsClientId=c)
    for j in r.joints:
        p.resetJointState(r.robot, j['id'], math.radians(r.targets[j['name']]), 0, physicsClientId=c)
    lowest, _ = r.lowest_point()
    p.resetBasePositionAndOrientation(r.robot, [0, 0, 1. + .002 - lowest], q, physicsClientId=c)
    r.running = True
    names = [j['name'] for j in r.joints]
    ids = {j['name']: j['id'] for j in r.joints}
    n = len(table_rows)
    angles = [{k: x for k, x in row['urdf_deg'].items()} for row in table_rows]
    steps = int((SETTLE_S + WALK_S) * HZ)
    log, snaps, viol, slip, nonfoot = [], [], {}, [], 0
    margin = {(leg, k): 9. for leg in LEGS for k in ('knee', 'foot')}
    fell = False
    start_pose = dict(stance)
    for step in range(steps):
        t = step / HZ
        if t < SETTLE_S:
            target = stance
        else:
            tw = t - SETTLE_S
            pos = (tw / FRAME_S) % n
            i0 = int(pos)
            f = pos - i0
            a, b = angles[i0], angles[(i0 + 1) % n]
            gait = {k: a[k] + (b[k] - a[k]) * f for k in a}
            k = ease(tw / RAMP_S) if tw < RAMP_S else 1.
            target = {kk: stance[kk] + (gait[kk] - stance[kk]) * k for kk in gait}
        r.pose(target)
        r.drive_motors()
        p.stepSimulation(physicsClientId=c)
        st = r.body_state()
        fell = fell or st['fallen']
        if step % 2 == 0:
            pts = rig.leg_points()
            contacts = {cp[3] for cp in p.getContactPoints(r.robot, rig.plane, physicsClientId=c) if cp[9] > .02}
            if contacts - set(r.feet.values()):
                nonfoot += 1
            for leg in LEGS:
                hip, knee, foot, tipw, _, _ = pts[leg]
                sgn = 1. if 'front' in leg else -1.
                for key, pt in (('knee', knee), ('foot', foot)):
                    m = sgn * (pt[0] - hip[0])
                    margin[(leg, key)] = min(margin[(leg, key)], m)
                    if t >= SETTLE_S and m < -TOL:
                        viol[(leg, key)] = viol.get((leg, key), 0) + 1
                if r.links[f'{leg}-knee-link'] in contacts and t >= SETTLE_S + 1.:
                    slip.append(float(np.hypot(*rig.tip_velocity(leg, tipw)[:2])))
        if step % 8 == 0:
            log.append((t, st['position'][0], st['position'][1], st['heading'], st['roll'], st['pitch'], st['height']))
        if step % 16 == 0:  # 15 snapshots per second for the renderer
            snaps.append((t, p.getBasePositionAndOrientation(r.robot, physicsClientId=c),
                          {nm: p.getJointState(r.robot, ids[nm], physicsClientId=c)[0] for nm in names}))
    log = np.array(log)
    walk = log[log[:, 0] >= SETTLE_S + 2.]  # skip the settle and the first 2 s of the walk
    dx, dy, dt = walk[-1, 1] - walk[0, 1], walk[-1, 2] - walk[0, 2], walk[-1, 0] - walk[0, 0]
    after = log[log[:, 0] >= SETTLE_S]
    metrics = {
        'speed_cm_s': round(100 * dx / dt, 2), 'drift_cm_per_m': round(100 * dy / dx, 1) if abs(dx) > .02 else None,
        'heading_change_deg': round(float(walk[-1, 3] - walk[0, 3]), 1),
        'max_roll_deg': round(float(np.abs(after[:, 4]).max()), 1), 'max_pitch_deg': round(float(np.abs(after[:, 5]).max()), 1),
        'fell': bool(fell), 'body_height_mm_mean': round(1000 * float(walk[:, 6].mean()), 1),
        'body_height_mm_min': round(1000 * float(after[:, 6].min()), 1),
        'inward_violations_sim': {f'{a}:{b}': n for (a, b), n in sorted(viol.items())},
        'inward_violation_samples': int(sum(viol.values())),
        'min_outward_margin_mm_sim': {f'{a}:{b}': round(1000 * m, 1) for (a, b), m in sorted(margin.items())},
        'belly_or_body_ground_contact_share': round(nonfoot / (steps / 2), 3),
        'foot_slip_mean_cm_s': round(100 * float(np.mean(slip)), 2) if slip else None,
        'foot_slip_vs_body_speed': round(float(np.mean(slip)) / (dx / dt), 2) if slip and dx / dt > .005 else None,
    }
    return metrics, snaps


def commanded_margin(rows, geometry):
    """Smallest outward distance of knee and foot from their shoulder over the commanded table (IK points)."""
    out = {}
    for leg in LEGS:
        sgn = 1. if 'front' in leg else -1.
        for key in ('knee', 'foot'):
            out[f'{leg}:{key}'] = round(1000 * min(sgn * (row['pts'][leg][key][0] - geometry[leg]['hip'][0]) for row in rows), 1)
    return out


# ---------------------------------------------------------------- rendering (separate client with the real meshes)
class Renderer:
    def __init__(self, urdf, w=480, h=300):
        self.c = p.connect(p.DIRECT)
        self.w, self.h = w, h
        p.setAdditionalSearchPath(pybullet_data.getDataPath(), physicsClientId=self.c)
        floor = p.loadURDF('plane.urdf', physicsClientId=self.c)
        p.changeVisualShape(floor, -1, textureUniqueId=-1, rgbaColor=[.62, .66, .68, 1], physicsClientId=self.c)
        self.body = p.loadURDF(str(urdf), [0, 0, .5], physicsClientId=self.c)
        self.joints = {p.getJointInfo(self.body, i, physicsClientId=self.c)[1].decode(): i
                       for i in range(p.getNumJoints(self.body, physicsClientId=self.c))}
        for i in range(-1, p.getNumJoints(self.body, physicsClientId=self.c)):  # colours like the Studio: navy upper legs, yellow lower legs and body
            nm = p.getBodyInfo(self.body, physicsClientId=self.c)[0].decode() if i < 0 else p.getJointInfo(self.body, i, physicsClientId=self.c)[12].decode()
            col = [.08, .12, .3, 1] if 'shoulder' in nm else [.95, .78, .15, 1]
            p.changeVisualShape(self.body, i, rgbaColor=col, physicsClientId=self.c)

    def frame(self, snap, w=None, h=None, label=''):
        t, (pos, orn), jv = snap
        w, h = w or self.w, h or self.h
        p.resetBasePositionAndOrientation(self.body, pos, orn, physicsClientId=self.c)
        for nm, val in jv.items():
            p.resetJointState(self.body, self.joints[nm], val, physicsClientId=self.c)
        view = p.computeViewMatrixFromYawPitchRoll([pos[0] + .02, pos[1], .035], .40, -25, -16, 0, 2, physicsClientId=self.c)
        proj = p.computeProjectionMatrixFOV(45, w / h, .02, 5, physicsClientId=self.c)
        img = p.getCameraImage(w, h, view, proj, shadow=1, lightDirection=[.4, -.5, 1.], renderer=p.ER_TINY_RENDERER,
                               physicsClientId=self.c)[2]
        im = Image.fromarray(np.reshape(np.array(img, dtype=np.uint8), (h, w, 4))[:, :, :3])
        if label:
            ImageDraw.Draw(im).text((6, 4), label, fill=(0, 0, 0))
        return im


def make_media(rend, snaps, v, name, out):
    gif_t0 = SETTLE_S + 3.5
    pic = [rend.frame(s, label=f"{name}  t={s[0] - SETTLE_S:.1f}s") for s in snaps if gif_t0 <= s[0] < gif_t0 + 3.5]
    pic[0].save(out / f'{name}.gif', save_all=True, append_images=pic[1:], duration=int(1000 / 15), loop=0)
    # strip: 6 frames over one gait cycle near the end of the run (snapshots are 1/15 s apart)
    t_end = SETTLE_S + WALK_S - v['period']
    picks = [min(snaps, key=lambda s: abs(s[0] - (t_end + v['period'] * k / 6))) for k in range(6)]
    tiles = [rend.frame(s, 360, 225, f"{name} cyclus {k + 1}/6  t={s[0] - SETTLE_S:.2f}s") for k, s in enumerate(picks)]
    strip = Image.new('RGB', (1080, 450))
    for k, im in enumerate(tiles):
        strip.paste(im, ((k % 3) * 360, (k // 3) * 225))
    strip.save(out / f'{name}_strip.png')


def main():
    args = sys.argv[1:]
    out = Path(args[0]) if args and not args[0] in VARIANTS else Path('crab_out')
    chosen = [a for a in args if a in VARIANTS] or list(VARIANTS)
    out.mkdir(parents=True, exist_ok=True)
    urdf = build_urdf()
    rig = Rig()
    rend = Renderer(urdf)
    summary = {}
    for name in chosen:
        v = VARIANTS[name]
        stance, rows, warned = make_table(rig.geometry, v, rig.r.mapping)
        metrics, snaps = run(v, name, rig, rows, stance)
        metrics['commanded_min_outward_margin_mm'] = commanded_margin(rows, rig.geometry)
        metrics['ik_unreachable_legs'] = warned
        servo_frames = [servo_row(row['urdf_deg'], rig.r.mapping) for row in rows]
        doc = {
            'variant': name, 'omschrijving': v['naam'], 'parameters': {k: x for k, x in v.items() if k != 'naam'},
            'servo_model': SERVO, 'physics_hz': HZ, 'metrics': metrics,
            'conventie': 'servo = sign*urdf_deg + offset (coop default mapping; sign=-1 right side, offset 0, verified=False). '
                         'Servo indices 8..15 = shoulders LV8 RV9 RA10 LA11, knees LV12 RV13 RA14 LA15. URDF 0 deg = thigh down, shin at a right angle.',
            'frame_s': FRAME_S, 'columns_servo_8_15': ['LV8', 'RV9', 'RA10', 'LA11', 'LV12', 'RV13', 'RA14', 'LA15'],
            'stance_servo_8_15': servo_row({k: round(x, 2) for k, x in stance.items()}, rig.r.mapping),
            'frames_servo_8_15': servo_frames,
            'frames_urdf_deg': [dict(t=row['t'], **row['urdf_deg']) for row in rows],
        }
        (out / f'{name}.json').write_text(json.dumps(doc, indent=1), encoding='utf-8')
        make_media(rend, snaps, v, name, out)
        summary[name] = metrics
        print(name, json.dumps({k: metrics[k] for k in ('speed_cm_s', 'drift_cm_per_m', 'heading_change_deg', 'max_roll_deg',
              'max_pitch_deg', 'fell', 'body_height_mm_mean', 'inward_violation_samples', 'belly_or_body_ground_contact_share',
              'foot_slip_vs_body_speed', 'ik_unreachable_legs')}))
        print('  commanded margin mm:', metrics['commanded_min_outward_margin_mm'])
        print('  sim margin mm:', metrics['min_outward_margin_mm_sim'])
    (out / 'summary.json').write_text(json.dumps(summary, indent=1), encoding='utf-8')


if __name__ == '__main__':
    main()


