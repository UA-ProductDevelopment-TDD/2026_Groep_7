"""Standaard hok: build the Bittle Platform map from the sketch, and check / choose the ArUco marker placement.

    python dev-tools/marker_coverage.py --build-map              write platform-data/maps/standaard-hok.json
    python dev-tools/marker_coverage.py --coverage [--map FILE]  coverage report for the markers in the map
    python dev-tools/marker_coverage.py --choose [--max-k 10]    search the smallest marker set that meets the goals\n    python dev-tools/marker_coverage.py --print-markers          printable markers with code, label and place (PNG + A4 PDF)

Everything is a geometric estimate (2D, no lens model, no lighting); it was not tested on a real Bittle.
Change ROBOT_LENGTH_M (or the sketch pixels below) and run --build-map again to regenerate the whole map.

Map frame: metres, +x east (right), +y north (up), origin = south-west inner corner of the fence.
Marker yaw = degrees counter-clockwise from +x = direction the printed face looks.
"""
import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MAP_FILE = ROOT / 'platform-data' / 'maps' / 'standaard-hok.json'

# ---- scale (ASSUMPTION: the Bittle body is 0.20 m long, [ONBEKEND]: measure the real robot)
ROBOT_LENGTH_M = 0.20
SKETCH_ROBOT_LENGTH_PX = 81
M_PER_PX = ROBOT_LENGTH_M / SKETCH_ROBOT_LENGTH_PX

# ---- the sketch, in pixels (image y grows downward)
FIELD_PX = (26, 24, 1152, 645)          # inner side of the fence: x0, y0, x1, y1
HOUSE_PX = (323, 173, 721, 431)
EGGS_PX = (633, 218, 706, 386)
DOOR_PX_X = (363, 469)                  # on the south wall (y = HOUSE_PX[3])
ROBOT_PX = (390, 465, 442, 546)
DOCK_PX = (1036, 490, 1154, 600)
APPROACH_M = 0.35                       # approach point: this far west of the docked robot pose

# ---- camera / detector model (from the platform docs; assumptions where marked)
IMG_W = 240                             # px (the smaller of 240x240 / 320x240: conservative)
HFOV_DEG = 53.0
CAM_HEIGHT_M = 0.10                     # ASSUMPTION: camera height on the head
MAX_DIST_M = 1.3
MAX_VIEW_DEG = 60.0
MIN_PX = 15.0                           # detector minimum is 12 px; 15 gives margin
ROBOT_RADIUS_M = 0.12
GRID_M = 0.05
PATROL_M = 0.30                         # patrol loop round the house: this far from the house walls
HEADING_STEP = 15
FOCAL_PX = IMG_W / 2 / math.tan(math.radians(HFOV_DEG / 2))

MARKER_SIZE_M = 0.10
MARKER_HEIGHT_M = 0.10                  # ASSUMPTION: same as the camera height
MIN_SEP_M = 0.20                        # ASSUMPTION: markers closer together than this count as one (poor baseline, and the printed borders must not touch)

# Chosen marker set (redesign, see docs/standaard-hok.md): code, id, x, y, yaw, size_m, label text.
# Every marker has a purpose; the label in the map is "<code> · <text>". Marker A (id 0, the dock marker) is added by
# build_map: it sits on the east fence behind the dock. House corner markers sit ~8 cm from the corner edge, flat on one wall.
HOUSE = (0.73, 0.53, 1.72, 1.17)        # x0, y0, x1, y1 of the house (checked against geometry() in build_map)
MARKERS = [
    ('B', 1, 2.78, 0.52, 180, 0.10, 'Dock hulp, oostrand'),
    ('C', 2, 0.78, 0.53, -90, 0.08, 'Hok hoek ZW zuidmuur, deur westkant'),
    ('D', 3, 1.20, 0.53, -90, 0.10, 'Deur oostkant, zuidmuur'),
    ('E', 4, 0.73, 0.61, 180, 0.10, 'Hok hoek ZW westmuur'),
    ('F', 5, 0.73, 1.09, 180, 0.10, 'Hok hoek NW westmuur'),
    ('G', 6, 1.72, 0.61, 0, 0.10, 'Hok hoek ZO oostmuur'),
    ('H', 7, 1.72, 1.09, 0, 0.10, 'Hok hoek NO oostmuur'),
    ('I', 8, 0.00, 0.40, 0, 0.10, 'Hek west, zuid'),
    ('J', 9, 0.00, 0.80, 0, 0.10, 'Hek west, midden'),
    ('K', 10, 0.00, 1.15, 0, 0.10, 'Hek west, noord'),
    ('L', 11, 1.00, 0.00, 90, 0.10, 'Hek zuid, west'),
    ('M', 12, 1.30, 0.00, 90, 0.10, 'Hek zuid, oost'),
    ('N', 13, 2.78, 1.00, 180, 0.10, 'Hek oost, zuid'),
    ('O', 14, 2.78, 1.30, 180, 0.10, 'Hek oost, noord'),
    ('P', 15, 1.40, 1.53, -90, 0.10, 'Hek noord, midden'),
]
DOCK_CODE, DOCK_TEXT = 'A', 'Dock'

def cm(v):
    return round(v + 0.0, 2)


def to_m(px_x, px_y):
    x0, _, _, y1 = FIELD_PX
    return (px_x - x0) * M_PER_PX, (y1 - px_y) * M_PER_PX


def geometry():
    """All sizes of the standard field in metres, rounded to the cm."""
    x0, y0, x1, y1 = FIELD_PX
    width, height = cm((x1 - x0) * M_PER_PX), cm((y1 - y0) * M_PER_PX)

    def rect(px):
        ax, ay = to_m(px[0], px[3])      # south-west corner
        bx, by = to_m(px[2], px[1])      # north-east corner
        return cm(ax), cm(ay), cm(bx), cm(by)

    house = rect(HOUSE_PX)
    eggs = rect(EGGS_PX)
    dock_box = rect(DOCK_PX)
    dock_box = (dock_box[0], dock_box[1], min(dock_box[2], width), dock_box[3])   # the fence cuts it off
    door = (cm(to_m(DOOR_PX_X[0], 0)[0]), cm(to_m(DOOR_PX_X[1], 0)[0]), house[1])   # x from, x to, wall y
    rx, ry = to_m((ROBOT_PX[0] + ROBOT_PX[2]) / 2, (ROBOT_PX[1] + ROBOT_PX[3]) / 2)
    robot_w = cm((ROBOT_PX[2] - ROBOT_PX[0]) * M_PER_PX)
    dock_y = cm((dock_box[1] + dock_box[3]) / 2)
    dock_x = cm(dock_box[0] - ROBOT_LENGTH_M / 2)       # robot centre when docked, nose touching the dock
    return {'width': width, 'height': height, 'house': house, 'eggs': eggs, 'dock_box': dock_box, 'door': door,
            'robot': (cm(rx), cm(ry)), 'robot_w': robot_w, 'dock': (dock_x, dock_y),
            'approach': (cm(dock_x - APPROACH_M), dock_y)}


def build_map():
    g = geometry()
    W, H = g['width'], g['height']
    hx0, hy0, hx1, hy1 = g['house']
    ex0, ey0, ex1, ey1 = g['eggs']
    d0, d1, dy = g['door']
    items = [
        {'id': 'hek', 'kind': 'fence', 'label': 'Omheining', 'points': [[0, 0], [W, 0], [W, H], [0, H]], 'closed': True},
        {'id': 'hok', 'kind': 'house', 'label': 'Kippenhok', 'x': round((hx0 + hx1) / 2, 3),
         'y': round((hy0 + hy1) / 2, 3), 'w': cm(hx1 - hx0), 'h': cm(hy1 - hy0)},
        {'id': 'eieren', 'kind': 'zone', 'label': 'Eieren', 'x': round((ex0 + ex1) / 2, 3),
         'y': round((ey0 + ey1) / 2, 3), 'w': cm(ex1 - ex0), 'h': cm(ey1 - ey0)},
        {'id': 'deur', 'kind': 'zone', 'label': 'Deur', 'x': round((d0 + d1) / 2, 3), 'y': dy,
         'w': cm(d1 - d0), 'h': 0.04},
        {'id': 'dock', 'kind': 'dock', 'label': 'Dock', 'x': g['dock'][0], 'y': g['dock'][1], 'heading': 0},
        {'id': 'aanloop', 'kind': 'label', 'label': 'Aanloop', 'x': g['approach'][0], 'y': g['approach'][1]},
    ]
    notes = (f"Standaard hok, uit schets. Oorsprong = zuidwest-binnenhoek van het hek; x oost, y noord. Schaal: "
             f"robotlengte {ROBOT_LENGTH_M:g} m = {SKETCH_ROBOT_LENGTH_PX} px (aanname, [ONBEKEND] meet de echte Bittle). "
             f"Dock: x,y = robotmidden als de robot gedockt staat (neus tegen de dock), heading 0 = naar het oosten "
             f"(de robot loopt het dock in). Aanloop = ({g['approach'][0]}, {g['approach'][1]}), {APPROACH_M} m voor de "
             f"dockpositie, kijkrichting 0. Deur: opening in de zuidmuur van het hok. Markers: zie docs/standaard-hok.md. "
             f"Gegenereerd met dev-tools/marker_coverage.py --build-map.")
    assert tuple(g['house']) == HOUSE, f"HOUSE {HOUSE} does not match the house from the sketch {g['house']}"
    dock_marker = (DOCK_CODE, 0, W, g['dock'][1], 180, MARKER_SIZE_M, DOCK_TEXT)    # id 0 = dock, on the fence behind the dock
    markers = [{'id': i, 'x': x, 'y': y, 'yaw': yaw, 'size_m': size, 'height_m': MARKER_HEIGHT_M, 'label': f'{code} · {label}'}
               for code, i, x, y, yaw, size, label in [dock_marker] + MARKERS]
    return {'format': 'bittle-map', 'version': 1, 'name': 'standaard-hok', 'notes': notes[:1000],
            'size': [3.0, 2.0], 'items': items, 'markers': markers,
            'robot': {'x': g['robot'][0], 'y': g['robot'][1], 'heading': 90}}


# ---------------------------------------------------------------- coverage model

class World:
    def __init__(self, data):
        self.W, self.H = None, None
        self.house = None
        self.dock_box = None
        self.dock_pose = None
        self.start = None
        self.posts = []
        for item in data['items']:
            if item['kind'] == 'fence':
                xs = [p[0] for p in item['points']]
                ys = [p[1] for p in item['points']]
                self.W, self.H = max(xs), max(ys)
            elif item['kind'] == 'house':
                self.house = (item['x'] - item['w'] / 2, item['y'] - item['h'] / 2,
                              item['x'] + item['w'] / 2, item['y'] + item['h'] / 2)
            elif item['kind'] == 'dock':
                self.dock_pose = (item['x'], item['y'], item.get('heading', 0))
            elif item['kind'] == 'obstacle':       # e.g. a door post: blocks the view and the robot
                self.posts.append((item['x'] - item['w'] / 2, item['y'] - item['h'] / 2,
                                   item['x'] + item['w'] / 2, item['y'] + item['h'] / 2))
        g = geometry()
        self.dock_box = g['dock_box']
        self.door = g['door']
        self.start = (data['robot']['x'], data['robot']['y'], data['robot']['heading'])
        self.approach = g['approach']
        self.markers = data.get('markers', [])

    def free_grid(self):
        xs = np.arange(ROBOT_RADIUS_M, self.W - ROBOT_RADIUS_M + 1e-9, GRID_M)
        ys = np.arange(ROBOT_RADIUS_M, self.H - ROBOT_RADIUS_M + 1e-9, GRID_M)
        pts = np.array([(x, y) for x in xs for y in ys])
        keep = np.ones(len(pts), bool)
        for x0, y0, x1, y1 in [self.house, self.dock_box] + self.posts:
            r = ROBOT_RADIUS_M
            inside = (pts[:, 0] > x0 - r) & (pts[:, 0] < x1 + r) & (pts[:, 1] > y0 - r) & (pts[:, 1] < y1 + r)
            keep &= ~inside
        return pts[keep]

    def route(self):
        a = np.array(self.start[:2])
        b = np.array(self.approach)
        n = max(2, int(np.ceil(np.linalg.norm(b - a) / GRID_M)) + 1)
        return np.array([a + (b - a) * t for t in np.linspace(0, 1, n)])

    def loop(self):
        """Patrol loop round the house, counter-clockwise (east along the south side), PATROL_M from the house walls
        (kept ROBOT_RADIUS_M + 1 cm from the fence where the corridor is narrower).
        Returns (points (N,2), heading in degrees of the walking direction (N,))."""
        hx0, hy0, hx1, hy1 = self.house
        x0, x1 = max(hx0 - PATROL_M, ROBOT_RADIUS_M + .01), min(hx1 + PATROL_M, self.W - ROBOT_RADIUS_M - .01)
        y0, y1 = max(hy0 - PATROL_M, ROBOT_RADIUS_M + .01), min(hy1 + PATROL_M, self.H - ROBOT_RADIUS_M - .01)
        pts, head = [], []
        for (ax, ay), (bx, by), h in (((x0, y0), (x1, y0), 0), ((x1, y0), (x1, y1), 90),
                                     ((x1, y1), (x0, y1), 180), ((x0, y1), (x0, y0), 270)):
            n = int(round(math.hypot(bx - ax, by - ay) / GRID_M))
            for i in range(n):
                t = i / n
                pts.append((ax + (bx - ax) * t, ay + (by - ay) * t))
                head.append(h)
        return np.array(pts), np.array(head)


HEADINGS = np.radians(np.arange(0, 360, HEADING_STEP))


def blocked(points, target, rect):
    """True where the segment points->target crosses the (slightly shrunk) rectangle: the house as a 2D box."""
    x0, y0, x1, y1 = (rect[0] + .002, rect[1] + .002, rect[2] - .002, rect[3] - .002)
    d = np.array(target) - points
    t0 = np.zeros(len(points))
    t1 = np.ones(len(points))
    hit = np.ones(len(points), bool)
    for axis, lo, hi in ((0, x0, x1), (1, y0, y1)):
        p = points[:, axis]
        v = d[:, axis]
        with np.errstate(divide='ignore', invalid='ignore'):
            ta = (lo - p) / v
            tb = (hi - p) / v
        tmin = np.where(v == 0, np.where((p >= lo) & (p <= hi), -np.inf, np.inf), np.minimum(ta, tb))
        tmax = np.where(v == 0, np.where((p >= lo) & (p <= hi), np.inf, -np.inf), np.maximum(ta, tb))
        t0 = np.maximum(t0, tmin)
        t1 = np.minimum(t1, tmax)
    return hit & (t0 < t1)


def sees(world, points, marker):
    """Boolean array (len(points), n_headings): the marker is detectable from there with the camera at that heading."""
    mx, my, yaw, size = marker['x'], marker['y'], math.radians(marker['yaw']), marker['size_m']
    d = np.array([mx, my]) - points
    dist = np.hypot(d[:, 0], d[:, 1])
    dist = np.maximum(dist, 1e-6)
    cos_view = (-(d[:, 0] * math.cos(yaw) + d[:, 1] * math.sin(yaw))) / dist
    ok = (dist <= MAX_DIST_M) & (cos_view > math.cos(math.radians(MAX_VIEW_DEG)))
    ok &= FOCAL_PX * size * np.maximum(cos_view, 0) / dist >= MIN_PX
    for rect in [world.house] + world.posts:
        ok &= ~blocked(points, (mx, my), rect)
    bearing = np.arctan2(d[:, 1], d[:, 0])
    rel = (bearing[:, None] - HEADINGS[None, :] + math.pi) % (2 * math.pi) - math.pi
    return ok[:, None] & (np.abs(rel) <= math.radians(HFOV_DEG / 2))


def sees_at(world, point, heading_deg, markers):
    """Ids of the markers seen from one position and heading."""
    out = []
    for m in markers:
        v = sees(world, np.array([point], float), m)[0]
        idx = int(round((heading_deg % 360) / HEADING_STEP)) % len(HEADINGS)
        if v[idx]:
            out.append(m['id'])
    return out


def counts_for(world, points, markers):
    total = np.zeros((len(points), len(HEADINGS)), int)
    for m in markers:
        total += sees(world, points, m)
    return total


def report(world, markers, label=''):
    grid = world.free_grid()
    route = world.route()
    cg = counts_for(world, grid, markers).max(1)
    cr = counts_for(world, route, markers).max(1)
    cd = counts_for(world, route, markers)
    # walking east along the route (heading 0), without rotating
    walk = cd[:, 0]
    a = np.array([world.approach], float)
    dock_view = {m['id'] for m in markers if sees(world, a, m)[0, 0]}
    dock_marker = [m['id'] for m in markers if m['id'] == 0]
    lp, lh = world.loop()
    cl = counts_for(world, lp, markers)
    loop_rot = cl.max(1)
    loop_ahead = cl[np.arange(len(lp)), (lh // HEADING_STEP) % len(HEADINGS)]
    # the same loop walked clockwise: looking straight ahead = the opposite heading
    loop_ahead_cw = cl[np.arange(len(lp)), ((lh + 180) // HEADING_STEP) % len(HEADINGS)]
    res = {'loop_n': len(lp), 'loop_rot_ge1': 100 * float((loop_rot >= 1).mean()),
           'loop_rot_ge2': 100 * float((loop_rot >= 2).mean()),
           'loop_ahead_ge1': 100 * float((loop_ahead >= 1).mean()), 'loop_ahead_ge2': 100 * float((loop_ahead >= 2).mean()),
           'loop_ahead_cw_ge1': 100 * float((loop_ahead_cw >= 1).mean()),
           'loop_ahead_cw_ge2': 100 * float((loop_ahead_cw >= 2).mean()),
           'loop_worst': [tuple(np.round(p, 2)) for p in lp[loop_rot < 2][:6]],
           'markers': len(markers), 'positions': len(grid),
           'pct_ge2': 100 * float((cg >= 2).mean()), 'pct_ge1': 100 * float((cg >= 1).mean()),
           'route_ge2': 100 * float((cr >= 2).mean()), 'route_ge1': 100 * float((cr >= 1).mean()),
           'route_walk_ge1': 100 * float((walk >= 1).mean()), 'route_walk_ge2': 100 * float((walk >= 2).mean()),
           'dock_seen': sorted(dock_view), 'dock_has_marker0': bool(dock_marker)}
    worst = grid[cg == cg.min()]
    res['worst'] = (int(cg.min()), [tuple(np.round(p, 2)) for p in worst[:8]], len(worst))
    res['grid'], res['best'] = grid, cg
    return res


def print_report(world, res, label=''):
    print(f"== {label} {res['markers']} markers, {res['positions']} free positions (5 cm grid)")
    print(f"  rotate: >=1 marker {res['pct_ge1']:.1f}%   >=2 markers {res['pct_ge2']:.1f}%")
    print(f"  route start->approach (rotate): >=1 {res['route_ge1']:.0f}%  >=2 {res['route_ge2']:.0f}%;"
          f" walking east without rotating: >=1 {res['route_walk_ge1']:.0f}%  >=2 {res['route_walk_ge2']:.0f}%")
    print(f"  approach point facing the dock sees ids {res['dock_seen']}")
    print(f"  patrol loop ({res['loop_n']} points, {PATROL_M} m from the house, counter-clockwise): rotate >=1 "
          f"{res['loop_rot_ge1']:.0f}%  >=2 {res['loop_rot_ge2']:.0f}%; looking straight ahead: >=1 "
          f"{res['loop_ahead_ge1']:.0f}%  >=2 {res['loop_ahead_ge2']:.0f}%; clockwise ahead: >=1 "
          f"{res['loop_ahead_cw_ge1']:.0f}%  >=2 {res['loop_ahead_cw_ge2']:.0f}%")
    if res['loop_worst']:
        print(f"  loop points with <2 by rotating: {res['loop_worst']}")
    lowest, spots, n = res['worst']
    print(f"  worst: {n} position(s) see at most {lowest} marker(s), e.g. {spots}")
    grid, best = res['grid'], res['best']
    print('  top view, per 10 cm cell: best number of markers by rotating ( . = no free position, H/D = house/dock)')
    for iy in range(int(round(world.H / 0.1)) - 1, -1, -1):
        row = ''
        for ix in range(int(round(world.W / 0.1))):
            cx, cy = ix * 0.1, iy * 0.1
            sel = (grid[:, 0] >= cx - 1e-9) & (grid[:, 0] < cx + 0.1 - 1e-9) & (grid[:, 1] >= cy - 1e-9) & (grid[:, 1] < cy + 0.1 - 1e-9)
            if sel.any():
                row += str(min(int(best[sel].min()), 9))
            else:
                x, y = cx + .05, cy + .05
                hx0, hy0, hx1, hy1 = world.house
                row += 'H' if hx0 <= x <= hx1 and hy0 <= y <= hy1 else '.'
        print('   ' + row)


# ---------------------------------------------------------------- candidate search

def candidates(world):
    """Marker positions on the inner face of the fence and on the outer faces of the house, every 10 cm."""
    W, H = world.W, world.H
    hx0, hy0, hx1, hy1 = world.house
    d0, d1, _ = world.door
    cand = []
    for x in np.arange(0.2, W - 0.19, 0.1):
        cand.append((cm(x), 0.0, 90, 'Hek zuid'))
        cand.append((cm(x), H, -90, 'Hek noord'))
    for y in np.arange(0.2, H - 0.19, 0.1):
        cand.append((0.0, cm(y), 0, 'Hek west'))
        cand.append((W, cm(y), 180, 'Hek oost'))
    for x in np.arange(hx0 + 0.1, hx1 - 0.09, 0.1):
        if not (d0 - 0.06 <= x <= d1 + 0.06):
            cand.append((cm(x), hy0, -90, 'Hok zuid'))
        cand.append((cm(x), hy1, 90, 'Hok noord'))
    for y in np.arange(hy0 + 0.1, hy1 - 0.09, 0.1):
        cand.append((hx0, cm(y), 180, 'Hok west'))
        cand.append((hx1, cm(y), 0, 'Hok oost'))
    return [{'id': 100 + i, 'x': cm(x), 'y': cm(y), 'yaw': yaw, 'size_m': MARKER_SIZE_M, 'height_m': MARKER_HEIGHT_M, 'label': l}
            for i, (x, y, yaw, l) in enumerate(cand)]


def choose(world, max_k, seed=1, min_k=1, restarts=40):
    rng = np.random.default_rng(seed)
    grid, route = world.free_grid(), world.route()
    pts = np.vstack([grid, route])
    ng = len(grid)
    cand = candidates(world)
    vis = np.array([sees(world, pts, c) for c in cand])           # (C, N, 24)
    fixed = [m for m in world.markers if m['id'] == 0]
    base = np.zeros(pts.shape[:1] + (len(HEADINGS),), int)
    for m in fixed:
        base += sees(world, pts, m)

    xy = np.array([(c['x'], c['y']) for c in cand])
    sep = np.hypot(xy[:, None, 0] - xy[None, :, 0], xy[:, None, 1] - xy[None, :, 1])
    far_from_fixed = np.array([all(math.hypot(c['x'] - m['x'], c['y'] - m['y']) >= MIN_SEP_M for m in fixed)
                               for c in cand])

    def valid(sel):
        return all(far_from_fixed[i] for i in sel) and all(sep[a, b] >= MIN_SEP_M for a in sel for b in sel if a < b)

    def random_valid(k):
        for _ in range(1000):
            sel = []
            for j in rng.permutation(len(cand)):
                if far_from_fixed[j] and all(sep[j, a] >= MIN_SEP_M for a in sel):
                    sel.append(int(j))
                    if len(sel) == k:
                        return sel
        raise RuntimeError('no valid start set')

    def score(sel):
        c = base + vis[list(sel)].sum(0) if sel else base
        best = c.max(1)
        g, r = best[:ng], best[ng:]
        miss1 = int((best < 1).sum())
        frac2 = float((g >= 2).mean())
        route2 = float((r >= 2).mean())
        ok = miss1 == 0 and frac2 >= 0.9 and route2 >= 1.0
        # lexicographic: the hard goals first, then the shape of the coverage
        return (ok, -miss1, min(frac2, .9) + min(route2, 1.0), frac2 + route2), (miss1, frac2, route2)

    results = {}
    for k in range(min_k, max_k + 1):
        best_sel, best_s = None, None
        for _ in range(restarts):
            sel = random_valid(k)
            cur = score(sel)[0]
            improved = True
            while improved:
                improved = False
                for i in range(k):
                    for j in rng.permutation(len(cand)):
                        if j in sel or not valid(sel[:i] + [int(j)] + sel[i + 1:]):
                            continue
                        trial = sel[:i] + [j] + sel[i + 1:]
                        s = score(trial)[0]
                        if s > cur:
                            sel, cur, improved = trial, s, True
            if best_s is None or cur > best_s:
                best_sel, best_s = sel, cur
        stats = score(best_sel)[1]
        results[k] = (best_sel, best_s[0], stats)
        print(f"k={k} extra markers (+ dock marker 0): goals met={best_s[0]}, no-marker positions={stats[0]}, "
              f">=2 {100 * stats[1]:.1f}%, route >=2 {100 * stats[2]:.0f}%", flush=True)
        if best_s[0]:
            return [cand[i] for i in best_sel], results
    return None, results


# ---------------------------------------------------------------- printable markers with code and place

def print_markers(data, out_dir):
    """One PNG per marker plus markers-a4.pdf, each tile with the code, label, id, position and facing under the marker.
    Uses the tile of make_markers.py (marker plus white border) and replaces its text strip."""
    import make_markers as mm
    from PIL import Image, ImageDraw
    out_dir.mkdir(parents=True, exist_ok=True)
    names = {0: 'oost', 90: 'noord', 180: 'west', -90: 'zuid'}
    tiles = []
    for m in sorted(data['markers'], key=lambda m: m['id']):
        base = mm.marker_tile(m['id'], m['size_m'] * 100)
        base = base.crop((0, 0, base.width, base.height - 80 - 30))     # drop the standard text strip (its text hangs 30 px above it)
        strip = 150
        tile = Image.new('RGB', (max(base.width, 900), base.height + strip), 'white')
        tile.paste(base, ((tile.width - base.width) // 2, 0))
        draw = ImageDraw.Draw(tile)
        yaw = int(round(m['yaw']))
        facing = names.get(((yaw + 180) % 360) - 180, f'{yaw} graden')
        lines = [(m['label'], 44), (f"id {m['id']}  -  {m['size_m'] * 100:g} cm  -  hoogte {m['height_m'] * 100:g} cm  -  kijkt naar {facing}", 28),
                 (f"x {m['x'] * 100:g} cm, y {m['y'] * 100:g} cm vanaf de zuidwesthoek van het hek", 28)]
        y = base.height + 8
        for text, size in lines:
            f = mm.font(size)
            while draw.textlength(text, f) > tile.width - 20 and size > 12:
                size -= 2
                f = mm.font(size)
            draw.text((tile.width // 2, y + size // 2), text, fill='black', font=f, anchor='mm')
            y += size + 12
        code = m['label'].split(' ')[0]
        tile.save(out_dir / f"marker-{m['id']:02d}.png", dpi=(mm.DPI, mm.DPI))
        tiles.append(tile)
    page_w, page_h = (round(v / 25.4 * mm.DPI) for v in mm.A4_MM)
    gap = mm.px(.5)
    pages, page, x, y, row = [], None, gap, gap, 0
    for tile in tiles:
        if page is not None and x + tile.width > page_w - gap:
            x, y, row = gap, y + row + gap, 0
        if page is None or y + tile.height > page_h - gap:
            page = Image.new('RGB', (page_w, page_h), 'white')
            pages.append(page)
            x, y, row = gap, gap, 0
        page.paste(tile, (x, y))
        x += tile.width + gap
        row = max(row, tile.height)
    pages[0].save(out_dir / 'markers-a4.pdf', 'PDF', resolution=mm.DPI, save_all=True, append_images=pages[1:])
    print(f'{len(tiles)} markers in {out_dir} (PNG per id and markers-a4.pdf, {len(pages)} page(s)); print at 100%.')

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--build-map', action='store_true')
    ap.add_argument('--coverage', action='store_true')
    ap.add_argument('--choose', action='store_true')
    ap.add_argument('--print-markers', action='store_true', help='make the printable markers (PNG + A4 PDF) with code and place')
    ap.add_argument('--out', type=Path, default=ROOT / 'platform-data' / 'markers' / 'standaard-hok')
    ap.add_argument('--map', type=Path, default=MAP_FILE)
    ap.add_argument('--max-k', type=int, default=10)
    ap.add_argument('--min-k', type=int, default=1)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--restarts', type=int, default=40)
    ap.add_argument('--drop', type=int, nargs='*', default=[], help='with --coverage: marker ids to leave out')
    args = ap.parse_args()
    if args.build_map:
        data = build_map()
        args.map.parent.mkdir(parents=True, exist_ok=True)
        args.map.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding='utf-8')
        print('written', args.map)
        g = geometry()
        print({k: v for k, v in g.items()})
    if args.coverage:
        data = json.loads(args.map.read_text(encoding='utf-8'))
        world = World(data)
        world.markers = [m for m in world.markers if m['id'] not in args.drop]
        print_report(world, report(world, world.markers), 'map markers')
    if args.choose:
        data = json.loads(args.map.read_text(encoding='utf-8'))
        world = World(data)
        picked, _ = choose(world, args.max_k, args.seed, args.min_k, args.restarts)
        print('picked:' if picked else 'no set found', json.dumps(picked) if picked else '')
    if args.print_markers:
        print_markers(json.loads(args.map.read_text(encoding='utf-8')), args.out)
    if not (args.build_map or args.coverage or args.choose or args.print_markers):
        ap.print_help()


if __name__ == '__main__':
    sys.exit(main())




