"""Builds the simulated 3D world from a Bittle Platform map, renders live views and measures sim calibration.

The map frame IS the sim frame: x to the right, y up (north), metres, heading in degrees counter-clockwise from +x. A
robot that stands at (4.3, 2.5) in the sim stands at (4.3, 2.5) on the Platform map (no offset).

How: the CoopSession is configured with an empty world (no fence, house, chickens or stones of its own) whose flat ground
is centred on the sim origin and is big enough to hold the whole map (map size + 1 m on every side, at most 40 m wide).
Then this module adds the map's objects as Bullet bodies: fences/walls as thin walls, house/coop/obstacle as boxes (a house
gets a coloured door patch on its local +x wall), zones as flat coloured patches, the dock as a plate with a stop block and
ArUco markers as textured plates. Sim values (speeds, latency) are SIM values: nothing here was measured on a real robot.
"""
import copy
import json
import math
import re
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import numpy as np
import pybullet as p

from coop import config
from coop import session as coop_session
from coop.world import World
from engine import PROJECT

MAPS = PROJECT / 'platform-data' / 'maps'
CALIBRATION_FILE = Path(__file__).with_name('sim_calibration.json')
MARKER_CELLS = 6        # a DICT_4X4_50 marker is 4x4 bits plus a black border of one cell
MARKER_MARGIN = 1       # cells of white around it
MARKER_THICKNESS = .004
FENCE_HEIGHT, WALL_HEIGHT, WALL_THICKNESS = .30, .30, .01  # .01: markers sit 7 mm from the wall line, on its face
HOUSE_HEIGHT, OBSTACLE_HEIGHT = .40, .20
DOCK_PLATE, DOCK_STOP, DOCK_STOP_FACE = (.22, .16, .004), (.03, .16, .06), .12   # a stop block of 10 cm would hide markers behind the dock
DEFAULT_RECT = {'coop': (1.2, .8), 'house': (1., 1.), 'obstacle': (.3, .3), 'zone': (1., 1.)}
COLORS = {'floor': '#b7c4a0', 'edge': '#2b2b2b', 'fence': '#c8a46a', 'wall': '#c9d1d9', 'house': '#8a4b3b',
          'coop': '#f0883e', 'obstacle': '#6e7681', 'door': '#2f81f7', 'dock': '#ffd33d'}
ZONE_COLORS = ('#58a6ff', '#d29922', '#a371f7', '#3fb950', '#f778ba')
TEMPLATE = 'markers-poc'    # coop scenario whose robot, camera, ToF and IMU the map world reuses


# Loading a map

def map_path(name):
    """Path of a map by name (platform-data/maps/<name>.json) or by an existing .json path."""
    path = Path(str(name))
    if path.suffix.lower() == '.json' and path.is_file():
        return path
    from bittle_platform.storage import check_name
    return MAPS / (check_name(name) + '.json')


def load_map(name):
    """The map validated like the Platform does. Raises FileNotFoundError / ValueError."""
    from bittle_platform.storage import validate_map
    path = map_path(name)
    if not path.is_file():
        raise FileNotFoundError(f'Map not found: {path}')
    return validate_map(json.loads(path.read_text(encoding='utf-8')), path.stem)


def robot_start(world_map):
    """(x, y, heading) of the robot on the map; the middle of the map facing +x when the map has none."""
    robot = world_map.get('robot')
    if robot:
        return robot['x'], robot['y'], robot['heading']
    return world_map['size'][0] / 2, world_map['size'][1] / 2, 0.


def map_scenario(world_map, template=None):
    """A coop scenario with an empty flat world around the map, the robot at the map's start pose, no animals."""
    scenario = copy.deepcopy(template) if template else json.loads(
        config.scenario_path(TEMPLATE).read_text(encoding='utf-8'))
    width, height = world_map['size']
    # The ground is centred on the sim origin, so it must reach 2 x (map size + 1 m) to hold the map [0, w] x [0, h].
    size = [min(40., 2 * (width + 1.)), min(40., 2 * (height + 1.))]
    if size[0] < 2 * (width + .2) or size[1] < 2 * (height + .2):
        raise ValueError('The map is too big for the simulator (at most about 19 x 19 m)')
    resolution = max(.05, math.sqrt(size[0] * size[1] / 200000.))
    scenario['name'] = 'map-' + str(world_map['name'])
    scenario['notes'] = 'Generated from a Bittle Platform map; the sim frame equals the map frame.'
    scenario['terrain'].update(size=size, resolution=round(resolution, 3), roughness=0., flat_margin=0.)
    scenario['mud'] = []
    scenario['stones'] = {**scenario.get('stones', {}), 'count': 0}
    scenario['chickens'] = {**scenario['chickens'], 'inside': 0, 'outside': 0}
    scenario['visitors'] = []
    x, y, heading = robot_start(world_map)
    scenario['robot']['start'] = {'position': [x, y], 'heading': heading}
    dock = next((i for i in world_map['items'] if i['kind'] == 'dock'), None)
    scenario['dock']['position'] = [dock['x'], dock['y']] if dock else [x, y]
    scenario['dock']['yaw'] = dock.get('heading', 0.) if dock else 0.
    scenario['patrol']['route'] = [[x, y], [x + .1, y]]
    return scenario


class MapWorld(World):
    """The coop World without the coop: only the flat ground (the map's objects are added afterwards)."""

    def _build_run(self):
        self._fence_probes, self.run_corners = [], []

    def _build_house(self):
        pass

    def _build_dock(self):
        self.dock_z = 0.

    def _build_stones(self):
        pass


@contextmanager
def empty_coop_world(active=True):
    """While active, CoopSession builds MapWorld instead of World (restored afterwards, also for other sessions)."""
    if not active:
        yield
        return
    original = coop_session.World
    coop_session.World = MapWorld
    try:
        yield
    finally:
        coop_session.World = original


# Bodies

def hex_rgba(color, alpha=1.):
    color = color.lstrip('#')
    return [int(color[i:i + 2], 16) / 255 for i in (0, 2, 4)] + [alpha]


def _quaternion(yaw_degrees):
    return p.getQuaternionFromEuler([0, 0, math.radians(yaw_degrees)])


def add_box(client, size, position, yaw, color, solid=True):
    """A static box (size = full extents). Visual-only when not solid: the camera sees it, ToF rays and feet do not."""
    half = [s / 2 for s in size]
    visual = p.createVisualShape(p.GEOM_BOX, halfExtents=half, rgbaColor=hex_rgba(color), physicsClientId=client)
    shape = p.createCollisionShape(p.GEOM_BOX, halfExtents=half, physicsClientId=client) if solid else -1
    return p.createMultiBody(0, shape, visual, position, _quaternion(yaw), physicsClientId=client)


def _local(x, y, yaw, u, v):
    a = math.radians(yaw)
    return x + u * math.cos(a) - v * math.sin(a), y + u * math.sin(a) + v * math.cos(a)


def add_polyline(client, points, closed, height, thickness, color):
    bodies = []
    pairs = list(zip(points, points[1:])) + ([(points[-1], points[0])] if closed and len(points) > 2 else [])
    for (x0, y0), (x1, y1) in pairs:
        length = math.hypot(x1 - x0, y1 - y0)
        if length < 1e-3:
            continue
        yaw = math.degrees(math.atan2(y1 - y0, x1 - x0))
        bodies.append(add_box(client, [length + thickness, thickness, height], [(x0 + x1) / 2, (y0 + y1) / 2, height / 2],
                              yaw, color))
    if len(points) == 1:
        bodies.append(add_box(client, [thickness * 2] * 2 + [height], [points[0][0], points[0][1], height / 2], 0, color))
    return bodies


def _door_patch(x, y, w, h, angle, top, doors):
    """(size, centre) of the door patch of a house. A door item of the map (kind door, or id/label matching deur|door)
    gives the place: the patch goes on the house wall nearest to it. Without a door item: the local +x wall."""
    ph = min(.25, top * .7)
    mine = None
    for d in doors:
        a = math.radians(angle)
        dx, dy = d['x'] - x, d['y'] - y
        lx, ly = dx * math.cos(a) + dy * math.sin(a), -dx * math.sin(a) + dy * math.cos(a)  # door in house coordinates
        walls = [(abs(w / 2 - lx), 1, 0), (abs(-w / 2 - lx), -1, 0), (abs(h / 2 - ly), 0, 1), (abs(-h / 2 - ly), 0, -1)]
        distance, sx, sy = min(walls)
        if mine is None or distance < mine[0]:
            mine = (distance, sx, sy, lx, ly, d)
    if mine is None:
        mine = (0., 1, 0, 0., 0., {})
    _, sx, sy, lx, ly, d = mine
    if sx:   # wall on the local x side: the patch runs along local y
        along = min(max(d.get('w', 0), d.get('h', 0)) or .2, h * .9)
        u, v = sx * (w / 2 + .003), min(max(ly, -h / 2 + along / 2), h / 2 - along / 2) if d else 0.
        size = [.006, along, ph]
    else:
        along = min(max(d.get('w', 0), d.get('h', 0)) or .2, w * .9)
        u, v = min(max(lx, -w / 2 + along / 2), w / 2 - along / 2) if d else 0., sy * (h / 2 + .003)
        size = [along, .006, ph]
    cx, cy = _local(x, y, angle, u, v)
    return size, [cx, cy, ph / 2]


def add_map_objects(client, world_map):
    """Floor, edge, fences, walls, house/coop/obstacle boxes, zones and the dock. Returns [(item id, kind, body)]."""
    width, height = world_map['size']
    found = []
    # Floor slab and edge of the map area, visual only
    found.append(('floor', 'floor', add_box(client, [width, height, .002], [width / 2, height / 2, .001], 0,
                                            COLORS['floor'], solid=False)))
    for name, size, position in (('edge-s', [width, .04, .006], [width / 2, 0, .003]),
                                 ('edge-n', [width, .04, .006], [width / 2, height, .003]),
                                 ('edge-w', [.04, height, .006], [0, height / 2, .003]),
                                 ('edge-e', [.04, height, .006], [width, height / 2, .003])):
        found.append((name, 'edge', add_box(client, size, position, 0, COLORS['edge'], solid=False)))
    zone = 0
    doors = [i for i in world_map['items'] if 'x' in i and (i['kind'] == 'door'
                                                              or re.search(r'deur|door', f"{i['id']} {i.get('label', '')}", re.I))]
    for item in world_map['items']:
        kind = item['kind']
        if kind in ('fence', 'wall') and item.get('points'):
            h = FENCE_HEIGHT if kind == 'fence' else WALL_HEIGHT
            for body in add_polyline(client, item['points'], item.get('closed', False), h, WALL_THICKNESS, COLORS[kind]):
                found.append((item['id'], kind, body))
        elif kind in DEFAULT_RECT and 'x' in item:
            w = item.get('w') or DEFAULT_RECT[kind][0]
            h = item.get('h') or DEFAULT_RECT[kind][1]
            x, y, angle = item['x'], item['y'], item.get('angle', 0.)
            if kind == 'zone' and item in doors:   # a door item is drawn on the house wall, not on the floor
                continue
            if kind == 'zone':
                color = ZONE_COLORS[zone % len(ZONE_COLORS)]
                zone += 1
                found.append((item['id'], kind, add_box(client, [w, h, .003], [x, y, .0035], angle, color, solid=False)))
                continue
            top = HOUSE_HEIGHT if kind in ('house', 'coop') else OBSTACLE_HEIGHT
            found.append((item['id'], kind, add_box(client, [w, h, top], [x, y, top / 2], angle, COLORS[kind])))
            if kind in ('house', 'coop'):
                patch = _door_patch(x, y, w, h, angle, top, doors)
                found.append((item['id'] + '-door', 'door', add_box(client, patch[0], patch[1], angle,
                                                                    COLORS['door'], solid=False)))
        elif kind == 'dock' and 'x' in item:
            x, y, yaw = item['x'], item['y'], item.get('heading', 0.)
            reach = DOCK_PLATE[0] / 2 - .10  # plate from .10 m behind the dock point to the stop block
            px, py = _local(x, y, yaw, reach + .01, 0.)
            found.append((item['id'], kind, add_box(client, list(DOCK_PLATE), [px, py, DOCK_PLATE[2] / 2], yaw,
                                                    COLORS['dock'])))
            sx, sy = _local(x, y, yaw, DOCK_STOP_FACE + DOCK_STOP[0] / 2, 0.)
            found.append((item['id'] + '-stop', kind, add_box(client, list(DOCK_STOP), [sx, sy, DOCK_STOP[2] / 2], yaw,
                                                              COLORS['dock'])))
    return found


# Markers (textured ArUco plates)

def marker_image(marker_id, cell=32):
    """Grey image of an ArUco DICT_4X4_50 marker with a white border of one cell."""
    import cv2
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    core = cv2.aruco.generateImageMarker(dictionary, int(marker_id), MARKER_CELLS * cell)
    return cv2.copyMakeBorder(core, cell * MARKER_MARGIN, cell * MARKER_MARGIN, cell * MARKER_MARGIN,
                              cell * MARKER_MARGIN, cv2.BORDER_CONSTANT, value=255)


def write_plate_obj(file):
    """Unit box (half extent 0.5) whose six faces each carry the whole texture; Bullet's own box UVs do not."""
    faces = [((1, 0, 0), (0, 1, 0), (0, 0, 1)), ((-1, 0, 0), (0, -1, 0), (0, 0, 1)), ((0, 1, 0), (-1, 0, 0), (0, 0, 1)),
             ((0, -1, 0), (1, 0, 0), (0, 0, 1)), ((0, 0, 1), (0, 1, 0), (-1, 0, 0)), ((0, 0, -1), (0, 1, 0), (1, 0, 0))]
    lines = ['vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1']
    for n, r, u in faces:
        lines.append('vn %d %d %d' % n)
    for i, (n, r, u) in enumerate(faces):
        for sr, su in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            v = [n[k] * .5 + r[k] * .5 * sr + u[k] * .5 * su for k in range(3)]
            lines.append('v %g %g %g' % tuple(v))
    for i in range(6):
        b = i * 4
        lines.append('f ' + ' '.join(f'{b + k + 1}/{k + 1}/{i + 1}' for k in range(4)))
    Path(file).write_text('\n'.join(lines) + '\n')


def snap_markers_to_walls(markers, world_map):
    """Copies of the markers, each one that sits ON a fence/wall line pushed out to the wall face it looks away from.

    A marker drawn on the line of a 1 cm wall would end up inside the wall box and be invisible. Only the marker body
    moves (by at most about 1 cm); the map and the markers' reported positions stay as they are.
    """
    segments = []
    for item in world_map['items']:
        if item['kind'] in ('fence', 'wall') and item.get('points'):
            points = item['points']
            segments += list(zip(points, points[1:]))
            if item.get('closed') and len(points) > 2:
                segments.append((points[-1], points[0]))
    result = []
    for marker in markers:
        marker = dict(marker)
        nx, ny = math.cos(math.radians(marker['yaw'])), math.sin(math.radians(marker['yaw']))
        for (x0, y0), (x1, y1) in segments:
            dx, dy = x1 - x0, y1 - y0
            length = math.hypot(dx, dy)
            if length < 1e-6:
                continue
            ux, uy = dx / length, dy / length
            along = (marker['x'] - x0) * ux + (marker['y'] - y0) * uy
            across = -(marker['x'] - x0) * uy + (marker['y'] - y0) * ux       # signed distance to the wall line
            if -.01 <= along <= length + .01 and abs(across) <= WALL_THICKNESS / 2 + MARKER_THICKNESS \
                    and abs(-ux * ny + uy * nx) > .9:                         # the face looks across the wall
                side = 1. if (-uy * nx + ux * ny) > 0 else -1.
                shift = side * (WALL_THICKNESS / 2 + MARKER_THICKNESS / 2 + .0005) - across
                marker['x'] += -uy * shift
                marker['y'] += ux * shift
                break
        result.append(marker)
    return result


def add_markers(session, markers, folder):
    """Add each marker as a thin textured static box (visible to camera and ToF). Returns [(marker, body id)]."""
    import cv2
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    c, added = session.client, []
    write_plate_obj(folder / 'plate.obj')
    with session.lock:
        for marker in markers:
            file = folder / f"marker-{marker['id']}.png"
            cv2.imwrite(str(file), cv2.cvtColor(marker_image(marker['id']), cv2.COLOR_GRAY2BGR))  # 3 channels: Bullet reads RGB
            texture = p.loadTexture(str(file), physicsClientId=c)
            full = marker['size_m'] * (MARKER_CELLS + 2 * MARKER_MARGIN) / MARKER_CELLS
            half = [MARKER_THICKNESS / 2, full / 2, full / 2]  # local +x is the face normal
            quaternion = p.getQuaternionFromEuler([0, 0, math.radians(marker['yaw'])])
            z = session.world.height_at(marker['x'], marker['y']) + marker['height_m']
            shape = p.createCollisionShape(p.GEOM_BOX, halfExtents=half, physicsClientId=c)
            visual = p.createVisualShape(p.GEOM_MESH, fileName=str(folder / 'plate.obj'), meshScale=[h * 2 for h in half],
                                         rgbaColor=[1, 1, 1, 1], physicsClientId=c)
            body = p.createMultiBody(0, shape, visual, [marker['x'], marker['y'], z], quaternion, physicsClientId=c)
            p.changeVisualShape(body, -1, textureUniqueId=texture, rgbaColor=[1, 1, 1, 1], physicsClientId=c)
            added.append((marker, body))
    return added


# Live views

def encode_jpeg(rgb, quality=80):
    import cv2
    ok, buffer = cv2.imencode('.jpg', np.ascontiguousarray(rgb[:, :, ::-1]), [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError('JPEG encoding failed')
    return buffer.tobytes()


class LiveView:
    """Top-down and chase renders of the world, made by a background thread while someone is looking.

    The thread renders at most `fps` rounds per second and sleeps at least 1.5 x the time a round took, so rendering
    takes under 40 percent of the time and the XIAO camera stream keeps its share of the session lock.
    """
    TOP_DISTANCE = 60.      # camera height; with a narrow field of view this is nearly orthographic
    IDLE = 6.               # seconds without a request after which rendering stops

    def __init__(self, session, extent, markers=(), width=480, fps=3.):
        self.session, self.extent, self.markers = session, extent, list(markers)  # extent: (x0, y0, width, height)
        self.width, self.fps = width, fps
        x0, y0, w, h = extent
        self.pad = .03 * max(w, h)
        self.top_size = (width, max(120, int(round(width * (h + 2 * self.pad) / (w + 2 * self.pad)))))
        self.chase_size = (width, 300)
        self._frames, self._wanted, self._thread = {}, 0., None
        self._lock, self._ready = threading.Lock(), threading.Event()
        self.last_render = 0.

    def latest(self, kind, timeout=3.):
        """JPEG of 'top' or 'chase'; waits for the first frame after rendering starts."""
        self._wanted = time.monotonic()
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._ready.clear()
                self._thread = threading.Thread(target=self._loop, daemon=True)
                self._thread.start()
        self._ready.wait(timeout)
        with self._lock:
            return self._frames.get(kind, b'')

    def _loop(self):
        while not self.session.closed and time.monotonic() - self._wanted < self.IDLE:
            started = time.monotonic()
            try:
                frames = {'top': encode_jpeg(self.render_top()), 'chase': encode_jpeg(self.render_chase())}
            except Exception:  # session closed under us
                return
            with self._lock:
                self._frames = frames
            self._ready.set()
            took = time.monotonic() - started
            self.last_render = took
            time.sleep(max(1 / self.fps - took, took * 1.5))

    def _pose(self):
        with self.session.lock:
            body = self.session.robot.body_state(self.session.world.height_at)
        return body['position'], body['heading']

    def render_top(self):
        import cv2
        x0, y0, w, h = self.extent
        pad, (width, height) = self.pad, self.top_size
        cx, cy = x0 + w / 2, y0 + h / 2
        fov = math.degrees(2 * math.atan((h / 2 + pad) / self.TOP_DISTANCE))
        view = p.computeViewMatrix([cx, cy, self.TOP_DISTANCE], [cx, cy, 0], [0, 1, 0])
        projection = p.computeProjectionMatrixFOV(fov, width / height, 1., 100.)
        with self.session.lock:
            image = p.getCameraImage(width, height, view, projection, renderer=p.ER_TINY_RENDERER,
                                     physicsClientId=self.session.client)[2]
        rgb = np.ascontiguousarray(np.asarray(image, np.uint8).reshape(height, width, 4)[:, :, :3])
        scale = width / (w + 2 * pad)

        def pixel(x, y):
            return int(round((x - x0 + pad) * scale)), int(round(height - (y - y0 + pad) * scale))

        for marker, _ in self.markers:
            cv2.circle(rgb, pixel(marker['x'], marker['y']), 3, (0, 220, 255), -1)
            cv2.putText(rgb, str(marker['id']), (pixel(marker['x'], marker['y'])[0] + 4, pixel(marker['x'], marker['y'])[1] - 4),
                        cv2.FONT_HERSHEY_SIMPLEX, .4, (0, 0, 0), 1, cv2.LINE_AA)
        (x, y, _), heading = self._pose()
        centre = pixel(x, y)
        tip = pixel(x + .35 * math.cos(math.radians(heading)), y + .35 * math.sin(math.radians(heading)))
        cv2.circle(rgb, centre, 6, (255, 40, 40), 2)
        cv2.arrowedLine(rgb, centre, tip, (255, 40, 40), 2, tipLength=.35)
        return rgb

    def render_chase(self):
        width, height = self.chase_size
        (x, y, z), heading = self._pose()
        a = math.radians(heading)
        forward = (math.cos(a), math.sin(a))
        eye = [x - .32 * forward[0], y - .32 * forward[1], z + .20]
        target = [x + .30 * forward[0], y + .30 * forward[1], max(z - .02, 0.)]
        view = p.computeViewMatrix(eye, target, [0, 0, 1])
        projection = p.computeProjectionMatrixFOV(75., width / height, .03, 30.)
        with self.session.lock:
            image = p.getCameraImage(width, height, view, projection, renderer=p.ER_TINY_RENDERER,
                                     physicsClientId=self.session.client)[2]
        return np.ascontiguousarray(np.asarray(image, np.uint8).reshape(height, width, 4)[:, :, :3])


VIEWER_HTML = """<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>Simulatie — live</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;padding:16px;background:#0d1117;color:#e6edf3;font:15px system-ui,sans-serif}
h1{font-size:20px;margin:0 0 4px}.sub{color:#8b949e;margin-bottom:12px}
.row{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0}figcaption{color:#8b949e;margin:4px 0}
img{display:block;max-width:100%;border:1px solid #30363d;border-radius:6px;background:#161b22}
#pose{font-family:ui-monospace,Consolas,monospace;margin:10px 0}
</style></head><body>
<h1>Simulatie — live</h1>
<div class="sub" id="map">Kaart laden...</div>
<div id="pose">Positie laden...</div>
<div class="row">
<figure><figcaption>Bovenaanzicht (noorden boven, rode pijl = robot, gele punten = markers)</figcaption><img id="top" alt="Bovenaanzicht"></figure>
<figure><figcaption>Volgcamera achter de robot</figcaption><img id="chase" alt="Volgcamera"></figure>
</div>
<script>
let n = 0;
function swap(id) {
  const img = document.getElementById(id), next = new Image();
  next.onload = () => { img.src = next.src; };
  next.src = '/view/' + id + '.jpg?t=' + (++n);
}
async function pose() {
  try {
    const s = await (await fetch('/status')).json();
    const m = s.map_pose;
    document.getElementById('map').textContent = s.map ? 'Kaart: ' + s.map : 'Scenario: ' + s.scenario + ' (geen kaart)';
    document.getElementById('pose').textContent = m
      ? 'x ' + m.x.toFixed(2) + ' m   y ' + m.y.toFixed(2) + ' m   koers ' + m.heading.toFixed(0) + '\\u00b0'
        + (s.fallen ? '   (omgevallen)' : '') + (s.distance_cm == null ? '' : '   afstand ' + s.distance_cm + ' cm')
      : 'positie ' + s.position.join(', ') + (s.fallen ? ' (omgevallen)' : '');
  } catch (e) { document.getElementById('pose').textContent = 'Geen verbinding met de brug'; }
}
setInterval(() => { swap('top'); swap('chase'); pose(); }, 400);
swap('top'); swap('chase'); pose();
</script></body></html>
"""


# Calibration (sim values only)

def _sample(bridge):
    with bridge.session.lock:
        body = bridge.session.robot.body_state(bridge.session.world.height_at)
        return bridge.session.time, body['position'][0], body['position'][1], body['heading'], body['fallen']


def _run(bridge, command, seconds):
    """Reset, send one command, record (sim time, x, y, unwrapped heading) for `seconds` of sim time."""
    from sim_bridge import Link
    bridge.reset()
    time.sleep(.3)
    t0, x0, y0, h0, _ = _sample(bridge)
    bridge.text(Link(), command)
    rows, last, turns = [], h0, 0.
    while True:
        t, x, y, h, fallen = _sample(bridge)
        turns += (h - last + 180.) % 360. - 180.
        last = h
        rows.append((t - t0, x - x0, y - y0, turns))
        if t - t0 >= seconds or fallen:
            break
        time.sleep(.02)
    bridge.text(Link(), 'kbalance')
    return rows, h0


def _window_rate(rows, key, start, end):
    inside = [(r[0], key(r)) for r in rows if start <= r[0] <= end]
    if len(inside) < 2 or inside[-1][0] - inside[0][0] < .5:
        return None
    return (inside[-1][1] - inside[0][1]) / (inside[-1][0] - inside[0][0])


def measure_calibration(bridge, seconds=6.):
    """Measure forward/backward speed, turn rates and start latency of the standard skills on flat ground.

    The bridge must be a flat open map. Speeds use the window 2 s to `seconds` of sim time (after the start-up); the
    latency is the sim time until the robot has moved 1 cm (or turned 3 degrees). SIM values only.
    """
    result = {'note': 'SIM values from the PyBullet simulation on flat ground; NOT measured on a real robot.',
              'measured': time.strftime('%Y-%m-%d'), 'window_s': [2., seconds]}
    for key, command in (('kwkF_m_s', 'kwkF'), ('kbk_m_s', 'kbk')):
        rows, h0 = _run(bridge, command, seconds)
        direction = (math.cos(math.radians(h0)), math.sin(math.radians(h0)))
        along = lambda r: r[1] * direction[0] + r[2] * direction[1]
        result[key] = round(_window_rate(rows, along, 2., seconds) or 0., 4)
        result[key.replace('_m_s', '_latency_s')] = next((round(r[0], 2) for r in rows if abs(along(r)) > .01), None)
    for key, command in (('kvtL_deg_s', 'kvtL'), ('kvtR_deg_s', 'kvtR')):
        rows, _ = _run(bridge, command, seconds)
        result[key] = round(_window_rate(rows, lambda r: r[3], 2., seconds) or 0., 2)
        result[key.replace('_deg_s', '_latency_s')] = next((round(r[0], 2) for r in rows if abs(r[3]) > 3.), None)
    bridge.reset()
    return result


def load_calibration():
    try:
        return json.loads(CALIBRATION_FILE.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def calibrate_main():
    """python app/sim_world.py --calibrate: measure on a flat 10x10 map and write app/sim_calibration.json."""
    import sim_bridge
    flat = {'format': 'bittle-map', 'version': 1, 'name': 'calibration', 'size': [10., 10.], 'items': [],
            'markers': [], 'robot': {'x': 5., 'y': 5., 'heading': 0.}}
    bridge = sim_bridge.SimBridge(None, (), world_map=flat)
    try:
        result = measure_calibration(bridge)
    finally:
        bridge.close()
    CALIBRATION_FILE.write_text(json.dumps(result, indent=1) + '\n', encoding='utf-8')
    print(json.dumps(result, indent=1))
    return result


if __name__ == '__main__':
    import sys
    if '--calibrate' in sys.argv:
        calibrate_main()
    else:
        print('usage: python app/sim_world.py --calibrate')
