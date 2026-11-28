"""Marker localisation against ground truth, on a SIM bridge (never a real robot).

Teleports the simulated robot over a grid of poses in the free space of a map (POST /teleport, sim only), grabs the head
camera frame (GET /snapshot.jpg), runs bittle_platform.markers.locate with the platform's camera settings and compares
the fix with the true pose: position and heading error against the number of markers, distance and view angle.

Start your own bridge first (other ports than the ones the platform uses):
    app\\sim_bridge.py --map standaard-hok --camera-port 3353 --robot-port 8811
Run (from the project root):
    .venv\\Scripts\\python.exe dev-tools\\localisation_check.py --port 8811 [--step 0.2] [--headings 8] [--save frames_dir]
    .venv\\Scripts\\python.exe dev-tools\\localisation_check.py --frames frames_dir      (re-run on saved frames, no bridge)
Camera settings: platform-data/settings.json (else the code defaults); override with --height --tilt --hfov --forward.
"""
import argparse
import json
import math
import statistics
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'app'))

from bittle_platform import markers as mk  # noqa: E402
from bittle_platform.scan import DEFAULT_CAMERA  # noqa: E402


def wrap(value):
    return (value + 180.) % 360. - 180.


def settings_camera():
    path = ROOT / 'platform-data' / 'settings.json'
    camera = dict(DEFAULT_CAMERA)
    try:
        camera.update(json.loads(path.read_text(encoding='utf-8')).get('camera', {}))
    except (OSError, ValueError):
        pass
    return camera


def request(port, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', data=data,
                                 headers={'Content-Type': 'application/json'} if data else {})
    with urllib.request.urlopen(req, timeout=30) as reply:
        return reply.read()


def free_poses(world_map, step, headings, margin=.15):
    """Grid poses inside the first closed fence, outside the houses/obstacles (with a margin)."""
    fence = next(i for i in world_map['items'] if i['kind'] == 'fence')
    xs, ys = [p[0] for p in fence['points']], [p[1] for p in fence['points']]
    boxes = [(i['x'] - i['w'] / 2 - .12, i['y'] - i['h'] / 2 - .12, i['x'] + i['w'] / 2 + .12, i['y'] + i['h'] / 2 + .12)
             for i in world_map['items'] if i['kind'] in ('house', 'coop', 'obstacle')]
    poses, x = [], min(xs) + margin
    while x <= max(xs) - margin + 1e-9:
        y = min(ys) + margin
        while y <= max(ys) - margin + 1e-9:
            if not any(b[0] <= x <= b[2] and b[1] <= y <= b[3] for b in boxes):
                poses += [(round(x, 3), round(y, 3), k * 360. / headings) for k in range(headings)]
            y += step
        x += step
    return poses


def evaluate(jpeg, truth, markers, camera):
    """One row: errors of the fix (None when no fix) plus the geometry of the markers used."""
    result = mk.locate(jpeg, markers, camera, 0.)
    robot = result['robot']
    known = {m['id']: m for m in markers}
    seen = [d for d in result['detections'] if d['known'] and d['robot']]
    row = {'truth': truth, 'seen': len(seen), 'n': 0, 'pos_err': None, 'head_err': None, 'dist': None, 'view': None,
           'max_dist': None}
    if seen:
        row['dist'] = min(d['robot']['distance_m'] for d in seen)
        row['max_dist'] = max(d['robot']['distance_m'] for d in seen)
        row['view'] = min(d['robot']['view_deg'] for d in seen)
    if robot:
        row['n'] = robot.get('markers', 1)
        row['pos_err'] = math.hypot(robot['x'] - truth['x'], robot['y'] - truth['y'])
        row['head_err'] = abs(wrap(robot['heading'] - truth['heading']))
        row['ids'] = [d['id'] for d in seen]
    return row


def pct(values, q):
    values = sorted(values)
    return values[min(len(values) - 1, int(q * len(values)))]


def table(title, rows, key):
    print(f'\n{title}')
    print(f'{"group":>14} {"n":>4} | pos cm: median  p90   max | heading deg: median  p90   max')
    groups = {}
    for row in rows:
        groups.setdefault(key(row), []).append(row)
    for name in sorted(groups, key=str):
        g = groups[name]
        p, h = [r['pos_err'] * 100 for r in g], [r['head_err'] for r in g]
        print(f'{str(name):>14} {len(g):4d} | {statistics.median(p):14.1f} {pct(p, .9):5.1f} {max(p):5.1f} | '
              f'{statistics.median(h):21.1f} {pct(h, .9):5.1f} {max(h):5.1f}')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--port', type=int, default=8811, help='robot port of YOUR OWN sim bridge (default 8811)')
    ap.add_argument('--map', default='standaard-hok')
    ap.add_argument('--step', type=float, default=.2)
    ap.add_argument('--headings', type=int, default=8)
    ap.add_argument('--save', help='folder to keep the frames + truth in (for --frames re-runs)')
    ap.add_argument('--frames', help='evaluate frames saved earlier instead of using a bridge')
    ap.add_argument('--height', type=float)
    ap.add_argument('--tilt', type=float)
    ap.add_argument('--hfov', type=float)
    ap.add_argument('--forward', type=float)
    ap.add_argument('--worst', type=int, default=8)
    args = ap.parse_args(argv)

    camera = settings_camera()
    for key in ('height', 'tilt', 'hfov', 'forward'):
        if getattr(args, key) is not None:
            camera[key] = getattr(args, key)
    from bittle_platform.storage import validate_map
    path = ROOT / 'platform-data' / 'maps' / f'{args.map}.json'
    world_map = validate_map(json.loads(path.read_text(encoding='utf-8')), path.stem)
    markers = world_map['markers']
    print('camera settings used:', camera)

    shots = []      # (jpeg bytes, truth)
    if args.frames:
        folder = Path(args.frames)
        for entry in json.loads((folder / 'truth.json').read_text())['frames']:
            shots.append(((folder / entry['file']).read_bytes(), entry['truth']))
    else:
        status = json.loads(request(args.port, '/status'))
        print('sim camera pose at start:', status.get('camera_pose'))
        folder = Path(args.save) if args.save else None
        index = []
        poses = free_poses(world_map, args.step, args.headings)
        print(f'{len(poses)} poses ...', flush=True)
        for n, (x, y, heading) in enumerate(poses):
            st = json.loads(request(args.port, '/teleport', {'x': x, 'y': y, 'heading': heading}))
            truth = {'x': st['map_pose']['x'], 'y': st['map_pose']['y'], 'heading': st['map_pose']['heading']}
            jpeg = request(args.port, '/snapshot.jpg')
            shots.append((jpeg, truth))
            if folder:
                folder.mkdir(parents=True, exist_ok=True)
                (folder / f'f{n:04d}.jpg').write_bytes(jpeg)
                index.append({'file': f'f{n:04d}.jpg', 'truth': truth})
        if folder:
            (folder / 'truth.json').write_text(json.dumps({'frames': index}))

    rows = [evaluate(jpeg, truth, markers, camera) for jpeg, truth in shots]
    fixed = [r for r in rows if r['pos_err'] is not None]
    print(f'\n{len(rows)} frames, {len(fixed)} with a fix, {sum(1 for r in rows if r["seen"] == 0)} without any known marker')
    if not fixed:
        return 1
    table('by number of markers in the fix', fixed, lambda r: r['n'])
    table('by distance of the nearest marker', fixed, lambda r: f'{int(r["dist"] / .3) * .3:.1f}-{int(r["dist"] / .3) * .3 + .3:.1f} m')
    table('by smallest view angle (deg from the marker normal)', fixed, lambda r: f'{int(r["view"] // 20) * 20}-{int(r["view"] // 20) * 20 + 20}')
    two = [r for r in fixed if r['n'] >= 2 and r['max_dist'] <= 1.3]
    if two:
        p, h = [r['pos_err'] * 100 for r in two], [r['head_err'] for r in two]
        print(f'\n>=2 markers, all within 1.3 m: {len(two)} fixes  median pos {statistics.median(p):.1f} cm  p90 {pct(p, .9):.1f} cm'
              f'  median heading {statistics.median(h):.1f} deg  p90 {pct(h, .9):.1f} deg')
    one = [r for r in fixed if r['n'] == 1]
    if one:
        print(f'1 marker: {len(one)} fixes  median pos {statistics.median([r["pos_err"] * 100 for r in one]):.1f} cm  '
              f'median heading {statistics.median([r["head_err"] for r in one]):.1f} deg')
    print(f'\nworst {args.worst} (by position error):')
    for r in sorted(fixed, key=lambda r: -r['pos_err'])[:args.worst]:
        t = r['truth']
        print(f'  truth ({t["x"]:.2f},{t["y"]:.2f},{t["heading"]:6.1f})  n={r["n"]} ids={r.get("ids")} '
              f'dist {r["dist"]:.2f} view {r["view"]:.0f}  pos {r["pos_err"] * 100:.1f} cm  heading {r["head_err"]:.1f} deg')
    return 0


if __name__ == '__main__':
    sys.exit(main())
