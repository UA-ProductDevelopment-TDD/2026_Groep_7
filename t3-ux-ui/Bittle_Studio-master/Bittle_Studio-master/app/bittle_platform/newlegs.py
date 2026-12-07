"""The hardware team's longer upper legs (Try 2 and Try 3) as robot models for the 3D twin and the Coop simulator.

Source: t2-hw-sim (branch HW_POTEN_2), "Try_2/Try_3_Bovenste_poot_bittle dog.STL". The STLs are in millimetres. The
files in robot-models/bittle/legs/ are copies; the numbers below were measured from them (see docs/nieuwe-poten.md):

* the leg is 110.08 mm long (STL y), 15 mm wide (x) and 26.16 mm deep (z, along the servo axes);
* each end has one round hole of 3.41 mm diameter with its axis along z, at x = 7.5 (the part's centre line). They are
  taken as the shoulder axis and the knee axis. Their spacing is the new shoulder-to-knee length;
* the knee end sits `jog` mm further along z than the shoulder end (the part is a slanted plate);
* both ends are half-round (radius 7.5 mm) around a centre 7.526 mm (shoulder end) and 7.5 mm (knee end) from the tips.

Try 2 (revised with the assembly STL "Try_2_Bovenste_poot_bittle dog_assembly.stl", copied to legs/upper_leg_try2_assembly.stl):
the assembly holds exactly the bar (upper_leg_try2.stl) and the opzetstuk (upper_leg_try2_opzet.stl) placed against each
other as a sandwich, nothing else (no servo, no lower leg). The opzetstuk lies 5.129 mm further along the servo axis and
0.085 mm along the bar. Both parts have half-round ends, so the pivot of the bar is taken at the centre of the half-round
tip (shoulder end and knee end): shoulder-to-knee 95.08 mm. The M3 holes (3.41 mm, 60.3 mm apart) are bolts, not the servo
axis. The servo (Petoi P2S) is not in any STL, so the knee axis = the centre of the knee-end tip is an assumption
([ONBEKEND], see docs/nieuwe-poten.md). The bar and the opzetstuk are both drawn; the P2S servo is not.

Not known from the files (marked [ONBEKEND] in the docs): which end is the shoulder, whether +z of the STL points
outward on the robot, the printed mass and the stock servo-horn offsets. The choices made here are the constants below.

build() writes robot-models/bittle/legs/bittle-<variant>.urdf: a copy of the stock URDF in which the four shoulder
(= upper leg) links use the STL instead of the stock mesh, and the knee joints sit the new distance away.
Run `python bittle_platform/newlegs.py` from app/ to rewrite the files.
"""
import math
import re
import struct
import sys
from pathlib import Path

import numpy as np

PROJECT = Path(__file__).resolve().parents[2]
BITTLE = PROJECT / 'robot-models' / 'bittle'
LEGS_DIR = BITTLE / 'legs'
LEGS = ('left-front', 'right-front', 'left-back', 'right-back')

# Stock upper leg, measured on robot-models/bittle/obj/shoulder*.obj in the shoulder link frame (mm).
STOCK_HOLE_SPACING = 50.0   # shoulder axis to knee axis, both ends 9.2 mm from the mesh end (68.4 mm long)
STOCK_MESH_LENGTH = 68.4
STOCK_HIP_HOLE_Y = 0.38     # shoulder axis in the link frame, along the leg (left legs; right legs mirror it)
STOCK_INNER_FACE_Z = {'left': -1.5, 'right': 0.64}   # where the stock mesh starts along the link's z axis (mm)
JOG_DIRECTION = 1           # +1: the knee end of the STL lies further outward than the shoulder end; -1 flips it

VARIANTS = {
    'try2': {
        'name': 'Try 2', 'file': 'upper_leg_try2.stl', 'opzet': 'upper_leg_try2_opzet.stl',
        'length': 110.078, 'width': 15.0, 'depth': 26.157,
        'hip_hole': (7.5, 24.662, 3.5), 'knee_hole': (7.5, 84.964, 24.66),   # mm, STL frame; z = middle of the hole
        'hip_pivot': (7.5, 7.526, 3.5), 'knee_pivot': (7.5, 102.604, 24.66),   # centres of the half-round tips (assumed axes)
        'opzet_offset': (0.0, 0.085, 5.129),   # mm, opzetstuk relative to the bar (STL frame), from the assembly STL
        'centre_of_mass': (7.5, 54.74, 12.9), 'volume': 5894.4,              # mm, mm3
    },
    'try3': {
        'name': 'Try 3', 'file': 'upper_leg_try3.stl', 'opzet': 'upper_leg_try3_opzet.stl',
        'length': 110.078, 'width': 15.0, 'depth': 26.157,
        'hip_hole': (7.5, 25.141, 3.5), 'knee_hole': (7.5, 84.964, 24.66),
        'centre_of_mass': (7.5, 54.72, 12.98), 'volume': 5796.0,
    },
}


def _axes(variant):
    """(shoulder, knee) axis points in the STL frame: tip centres when known (Try 2), else the hole centres."""
    spec = VARIANTS[variant]
    return spec.get('hip_pivot', spec['hip_hole']), spec.get('knee_pivot', spec['knee_hole'])


def spacing(variant):
    """Shoulder axis to knee axis in the leg plane (mm): between the assumed axes (tip centres, or hole centres for Try 3)."""
    hip, knee = _axes(variant)
    return math.hypot(knee[0] - hip[0], knee[1] - hip[1])


def jog(variant):
    """Offset of the knee end from the shoulder end along the servo axis (mm)."""
    return VARIANTS[variant]['knee_hole'][2] - VARIANTS[variant]['hip_hole'][2]


def read_stl(path):
    """Triangles (n, 3, 3) of a binary or ASCII STL, in file units."""
    data = Path(path).read_bytes()
    count = struct.unpack_from('<I', data, 80)[0] if len(data) >= 84 else 0
    if len(data) == 84 + 50 * count:
        raw = np.frombuffer(data, dtype=np.dtype([('n', '<f4', 3), ('v', '<f4', (3, 3)), ('a', '<u2')]), offset=84, count=count)
        return raw['v'].astype(float)
    numbers = [float(x) for x in re.findall(rb'vertex\s+(\S+)\s+(\S+)\s+(\S+)', data) for x in x]
    return np.array(numbers).reshape(-1, 3, 3)


def measure(path):
    """Bounding box, volume and centre of mass (mm) of a closed STL mesh."""
    triangles = read_stl(path)
    points = triangles.reshape(-1, 3)
    a, b, c = triangles[:, 0], triangles[:, 1], triangles[:, 2]
    tetra = np.einsum('ij,ij->i', a, np.cross(b, c)) / 6.0
    volume = tetra.sum()
    centre = ((a + b + c) / 4.0 * tetra[:, None]).sum(axis=0) / volume
    return {'min': points.min(axis=0), 'max': points.max(axis=0), 'volume': abs(volume), 'centre_of_mass': centre,
            'triangles': len(triangles)}


def hole_vertices(path, centre_xy, radius=1.705, tolerance=0.05):
    """Number of STL vertices on the circle of a hole (axis along z) around centre_xy: a check on the measured centres."""
    points = read_stl(path).reshape(-1, 3)
    distance = np.hypot(points[:, 0] - centre_xy[0], points[:, 1] - centre_xy[1])
    return int((np.abs(distance - radius) < tolerance).sum())


def _rpy_xyz(side, variant):
    """Visual origin of the STL in a shoulder link frame (metres, radians).

    Left legs: the STL is turned half a turn about z so its +y (shoulder to knee) runs along the link's -y, as on the stock
    left links. Right legs use it as it is (+y). The shoulder hole is put on the stock shoulder axis, the inside face at the
    stock mesh's inside face.
    """
    hip = _axes(variant)[0]
    hole = (0.0, STOCK_HIP_HOLE_Y if side == 'left' else -STOCK_HIP_HOLE_Y)
    z0 = STOCK_INNER_FACE_Z[side]
    if side == 'left':
        xyz = (hole[0] + hip[0], hole[1] + hip[1], z0)
        rpy = (0.0, 0.0, math.pi)
    else:
        xyz = (hole[0] - hip[0], hole[1] - hip[1], z0)
        rpy = (0.0, 0.0, 0.0)
    return [v / 1000.0 for v in xyz], rpy


def _fmt(values):
    return ' '.join(f'{v:.9g}' for v in values)


def _edit_link(text, leg, variant, factor):
    """Rewrite one shoulder link: STL visual and collision, centre of mass, mass and inertia."""
    side = leg.split('-')[0]
    start = text.index(f'<link name="{leg}-shoulder-link">')
    end = text.index('</link>', start)
    block = text[start:end]
    xyz, rpy = _rpy_xyz(side, variant)
    com = np.array(VARIANTS[variant]['centre_of_mass'])
    hip = np.array(_axes(variant)[0])
    turned = np.array([-1.0, -1.0, 1.0]) if side == 'left' else np.array([1.0, 1.0, 1.0])
    shoulder_axis = np.array([0.0, STOCK_HIP_HOLE_Y * (1 if side == 'left' else -1), STOCK_INNER_FACE_Z[side]]) / 1000.0
    com_link = turned * (com - np.array([hip[0], hip[1], 0.0])) / 1000.0 + shoulder_axis
    filename = VARIANTS[variant]['file']
    visual_origin = f'<origin xyz="{_fmt(xyz)}" rpy="{_fmt(rpy)}"/>'
    block = re.sub(r'(<visual name="[^"]*">\s*)<origin [^>]*/>(\s*<geometry>\s*)<mesh [^>]*/>',
                   lambda m: f'{m.group(1)}{visual_origin}{m.group(2)}<mesh filename="{filename}" scale="0.001 0.001 0.001"/>', block)
    opzet = VARIANTS[variant].get('opzet_offset')
    if opzet is not None:
        # the opzetstuk as a second visual on the same link: same placement, shifted by its offset in the leg's own frame
        turn = np.array([-1.0, -1.0, 1.0]) if side == 'left' else np.array([1.0, 1.0, 1.0])
        origin2 = [a + b / 1000.0 for a, b in zip(xyz, turn * np.array(opzet))]
        extra = (f'<visual name="{leg}_opzet">\n        <origin xyz="{_fmt(origin2)}" rpy="{_fmt(rpy)}"/>\n'
                 f'        <geometry>\n          <mesh filename="{VARIANTS[variant]["opzet"]}" scale="0.001 0.001 0.001"/>\n'
                 f'        </geometry>\n      </visual>\n      ').replace('\n', '\r\n')
        block = block.replace('<collision name=', extra + '<collision name=', 1)
    block = re.sub(r'(<collision name="[^"]*">\s*)<origin [^>]*/>(\s*<geometry>\s*)<mesh [^>]*/>',
                   lambda m: f'{m.group(1)}{visual_origin}{m.group(2)}<mesh filename="{filename}" scale="0.001 0.001 0.001"/>', block)
    block = re.sub(r'(<inertial>\s*)<origin [^>]*/>', lambda m: f'{m.group(1)}<origin xyz="{_fmt(com_link)}" rpy="0 0 0"/>', block)
    mass = float(re.search(r'<mass value="([^"]*)"', block).group(1))
    block = re.sub(r'<mass value="[^"]*"/>', f'<mass value="{mass * factor:.6g}"/>', block)

    def scaled(match):
        values = {key: float(value) for key, value in re.findall(r'(\w+)="([^"]*)"', match.group(0))}
        return '<inertia ' + ' '.join(f'{key}="{value * factor ** 3:.6g}"' for key, value in values.items()) + '/>'

    block = re.sub(r'<inertia [^>]*/>', scaled, block)
    return text[:start] + block + text[end:]


def _edit_knee(text, leg, variant):
    """Move the knee joint by the new shoulder-to-knee length (and the jog along the servo axis)."""
    side = leg.split('-')[0]
    delta = (spacing(variant) - STOCK_HOLE_SPACING) / 1000.0
    start = text.index(f'<joint name="{leg}-knee-joint"')
    match = re.compile(r'<origin xyz="([^"]*)"').search(text, start)
    x, y, z = (float(v) for v in match.group(1).split())
    y = y - delta if side == 'left' else y + delta
    z = z + JOG_DIRECTION * jog(variant) / 1000.0
    return text[:match.start(1)] + _fmt([x, y, z]) + text[match.end(1):]


def build(variant):
    """Write (and return the path of) the URDF of one variant. The stock URDF is the template (CRLF line ends kept)."""
    text = (BITTLE / 'bittle.urdf').read_bytes().decode('utf-8')
    factor = VARIANTS[variant]['length'] / STOCK_MESH_LENGTH   # leg mass and inertia grow with the length (estimate)
    text = re.sub(r'<robot name="bittle">', f'<robot name="bittle-{variant}">', text)
    for leg in LEGS:
        text = _edit_link(text, leg, variant, factor)
        text = _edit_knee(text, leg, variant)
    text = re.sub(r'filename="((?:obj|head)/)', r'filename="../\1', text)
    LEGS_DIR.mkdir(exist_ok=True)
    path = LEGS_DIR / f'bittle-{variant}.urdf'
    path.write_bytes(text.encode('utf-8'))
    return path


def ensure(variant):
    path = LEGS_DIR / f'bittle-{variant}.urdf'
    return path if path.is_file() else build(variant)


if __name__ == '__main__':
    for key in (sys.argv[1:] or VARIANTS):
        print(build(key))
