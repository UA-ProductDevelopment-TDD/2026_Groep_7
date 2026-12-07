"""Locate the robot from printed ArUco markers at known places on the map.

Pure functions, no global state: they work on a camera frame (JPEG bytes or an image array), on a simulated picture
or on a test. Conventions (the same as the rest of the platform): metres, x to the right, y up (north), angles in
degrees counter-clockwise from +x. A marker's `yaw` is the direction its face looks (the normal pointing out of the
printed side); `height_m` is the height of the marker's centre above the floor.

The camera model is an APPROXIMATE pinhole: focal length from the picture width and the horizontal field of view in
the settings, principal point in the middle, no lens distortion. A real calibration (checkerboard) is [ONBEKEND];
with it, pass your own camera matrix to `locate`.
"""
import math

import cv2
import numpy as np

from bittle_platform.scan import NECK_PIVOT, focal, neck_view

DICTIONARY = 'DICT_4X4_50'
MAX_ID = 49
DEFAULT_SIZE_M = .10
MIN_SIDE_PX = 12.          # a marker whose shortest side is smaller than this (pixels) is too small to trust
MAX_VIEW_DEG = 75.         # seen from a more slanting angle than this, the pose is thrown away
GOOD_DISTANCE_M = 1.5      # quality falls to one half at this distance (rough estimate, not measured on hardware)


def camera_matrix(width, height, hfov):
    """Approximate pinhole matrix for a picture size (pixels) and horizontal field of view (degrees)."""
    f = focal(width, hfov)
    return np.array([[f, 0, (width - 1) / 2], [0, f, (height - 1) / 2], [0, 0, 1.]])


def decode(image):
    """A JPEG/PNG (bytes) or an array as a BGR or grey array. Raises ValueError for something that is no picture."""
    if isinstance(image, (bytes, bytearray)):
        image = cv2.imdecode(np.frombuffer(image, np.uint8), cv2.IMREAD_COLOR)
    if image is None or not isinstance(image, np.ndarray) or image.ndim < 2:
        raise ValueError('Dit is geen geldige afbeelding (JPEG of PNG)')
    return image


def detector():
    parameters = cv2.aruco.DetectorParameters()
    parameters.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    return cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, DICTIONARY)), parameters)


def detect(image):
    """Markers in a picture: [{id, corners: [[x, y] x4 (top-left, top-right, bottom-right, bottom-left)]}], by id."""
    image = decode(image)
    corners, ids, _ = detector().detectMarkers(image)
    found = [{'id': int(i), 'corners': c.reshape(4, 2).astype(float)} for i, c in zip(
        ids.ravel() if ids is not None else [], corners)]
    return sorted(found, key=lambda marker: marker['id'])


def poses_in_camera(corners, size_m, matrix):
    """[(rvec, tvec, reprojection error in pixels)] of a marker in the camera frame (x right, y down, z forward),
    best fit first. A flat marker in a small picture has two almost equally good poses (planar ambiguity).
    The marker frame has x right, y up, z out of the printed face; `size_m` is the side of the black square."""
    h = size_m / 2
    square = np.array([[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]], np.float64)
    points = np.asarray(corners, np.float64).reshape(4, 2)
    def error_of(rvec, tvec):
        projected, _ = cv2.projectPoints(square, rvec, tvec, matrix, None)
        return float(np.sqrt(np.mean(np.sum((projected.reshape(4, 2) - points) ** 2, axis=1))))

    found = []
    count, rvecs, tvecs, _ = cv2.solvePnPGeneric(square, points, matrix, None, flags=cv2.SOLVEPNP_IPPE_SQUARE)
    for rvec, tvec in zip(rvecs if count else [], tvecs if count else []):
        found.append((rvec, tvec, error_of(rvec, tvec)))
    if not found or min(f[2] for f in found) > 3.:
        # IPPE fails for a marker exactly face-on (a degenerate case); refine from a face-on guess instead.
        side = max(side_pixels(points), 1e-6)
        guess_z = matrix[0, 0] * size_m / side
        ok, rvec, tvec = cv2.solvePnP(square, points, matrix, None, np.array([math.pi, 0, 0.]),
                                      np.array([0, 0, guess_z]), True, cv2.SOLVEPNP_ITERATIVE)
        if ok:
            found.append((rvec, tvec, error_of(rvec, tvec)))
    if not found:
        raise ValueError('De stand van de markering kon niet berekend worden')
    return sorted(found, key=lambda f: f[2])


def pose_in_camera(corners, size_m, matrix):
    return poses_in_camera(corners, size_m, matrix)[0]


def side_pixels(corners):
    c = np.asarray(corners, float).reshape(4, 2)
    return float(min(np.linalg.norm(c[i] - c[(i + 1) % 4]) for i in range(4)))


def _unit(degrees):
    return np.array([math.cos(math.radians(degrees)), math.sin(math.radians(degrees))])


def rejection_reason(rvec, tvec, marker):
    """Why robot_from_marker would give None for this pose, in short Dutch, or None if the pose is usable."""
    rotation, _ = cv2.Rodrigues(rvec)
    cam_m = (-rotation.T @ tvec.reshape(3))
    if cam_m[2] <= 0:
        return 'camera achter de marker'
    view = math.degrees(math.acos(max(-1., min(1., cam_m[2] / float(np.linalg.norm(cam_m))))))
    if view > MAX_VIEW_DEG:
        return 'te schuin gezien'
    theta = math.radians(marker['yaw'])
    to_world = np.array([[-math.sin(theta), 0, math.cos(theta)],
                         [math.cos(theta), 0, math.sin(theta)],
                         [0, 1, 0]])
    axis = to_world @ (rotation.T @ np.array([0, 0, 1.]))
    if math.hypot(axis[0], axis[1]) < .2:
        return 'kijkhoek onbruikbaar'
    return None


def robot_from_marker(rvec, tvec, marker, camera, neck=0., reproj=0., side_px=None):
    """Where the robot stands, from one marker seen at (rvec, tvec).

    marker: {x, y, yaw, height_m}; camera: settings {height, tilt, hfov, forward}; neck: neck angle in degrees
    (0 if unknown: a turned neck then shows up as a heading error). Returns {x, y, heading, camera: {x, y, z},
    distance_m, view_deg, height_error_m, tilt_measured_deg, reproj_px, quality (0-1)} or None when the pose cannot be
    trusted (camera behind the face, seen too slanted, looking straight up or down)."""
    rotation, _ = cv2.Rodrigues(rvec)
    cam_m = (-rotation.T @ tvec.reshape(3))            # camera position in the marker frame
    axis_m = rotation.T @ np.array([0, 0, 1.])         # optical axis in the marker frame
    theta = math.radians(marker['yaw'])
    # marker frame -> world: x = to the viewer's right, y = up, z = the face normal
    to_world = np.array([[-math.sin(theta), 0, math.cos(theta)],
                         [math.cos(theta), 0, math.sin(theta)],
                         [0, 1, 0]])
    cam = to_world @ cam_m
    axis = to_world @ axis_m
    if cam_m[2] <= 0:
        return None                                    # the camera would be behind the printed face
    distance = float(np.linalg.norm(cam_m))
    view = math.degrees(math.acos(max(-1., min(1., cam_m[2] / distance))))
    if view > MAX_VIEW_DEG or math.hypot(axis[0], axis[1]) < .2:
        return None
    cam_xy = np.array([marker['x'], marker['y']]) + cam[:2]
    cam_z = float(marker.get('height_m', 0.) + cam[2])
    view_yaw = math.degrees(math.atan2(axis[1], axis[0]))
    tilt = math.degrees(math.asin(max(-1., min(1., -axis[2]))))   # measured downward tilt of the optical axis
    return _pose(cam_xy, cam_z, view_yaw, tilt, distance, view, camera, neck, reproj, side_px)


def _pose(cam_xy, cam_z, view_yaw, tilt, distance, view, camera, neck, reproj, side_px):
    neck_yaw = neck_view(neck)[0]
    heading = (view_yaw - neck_yaw + 180) % 360 - 180
    world = heading + neck_yaw
    centre = cam_xy - camera['forward'] * _unit(world) - NECK_PIVOT * (_unit(heading) - _unit(world))
    # quality: near, seen head-on, small reprojection error, and not tiny in the picture
    q_dist = 1 / (1 + (distance / GOOD_DISTANCE_M) ** 2)
    q_view = max(.05, math.cos(math.radians(view))) ** 1.5
    q_err = 1 / (1 + reproj)
    q_size = 1. if side_px is None else min(1., side_px / 40)
    return {'x': float(centre[0]), 'y': float(centre[1]), 'heading': float(heading),
            'camera': {'x': float(cam_xy[0]), 'y': float(cam_xy[1]), 'z': cam_z},
            'distance_m': distance, 'view_deg': view, 'height_error_m': cam_z - camera['height'],
            'tilt_measured_deg': tilt, 'reproj_px': reproj, 'quality': float(q_dist * q_view * q_err * q_size)}


def _project(params, marker, camera, tilt, matrix):
    """Pixels of the marker's four corners for a camera at (x, y, view yaw degrees) at the known height and tilt."""
    x, y, yaw = params
    a, t = math.radians(yaw), math.radians(tilt)
    forward = np.array([math.cos(a) * math.cos(t), math.sin(a) * math.cos(t), -math.sin(t)])
    right = np.array([math.sin(a), -math.cos(a), 0.])
    rotation = np.array([right, np.cross(forward, right), forward])
    theta, h = math.radians(marker['yaw']), marker['size_m'] / 2
    across = np.array([-math.sin(theta), math.cos(theta), 0.])
    centre = np.array([marker['x'], marker['y'], marker.get('height_m', 0.)])
    corners = np.array([centre + sx * h * across + sz * h * np.array([0, 0, 1.])
                        for sx, sz in ((-1, 1), (1, 1), (1, -1), (-1, -1))])
    rvec, _ = cv2.Rodrigues(rotation)
    tvec = -rotation @ np.array([x, y, camera['height']])
    return cv2.projectPoints(corners, rvec, tvec, matrix, None)[0].reshape(4, 2)


def _fit(items, matrix, camera, tilt, params):
    """Levenberg-Marquardt on (x, y, view yaw) of the camera: items = [(marker, detected corners)]. Returns the
    parameters and the RMS corner error in pixels."""
    def residual(p):
        return np.concatenate([(_project(p, m, camera, tilt, matrix) - t).ravel() for m, t in items])

    params = np.asarray(params, float)
    lam = 1e-3
    current = residual(params)
    cost = float(current @ current)
    for _ in range(40):
        jac = np.empty((len(current), 3))
        for k, step in enumerate((1e-4, 1e-4, 1e-3)):
            d = np.zeros(3)
            d[k] = step
            jac[:, k] = (residual(params + d) - current) / step
        delta = np.linalg.solve(jac.T @ jac + lam * np.eye(3), -jac.T @ current)
        trial = residual(params + delta)
        trial_cost = float(trial @ trial)
        if trial_cost < cost:
            params, current, cost, lam = params + delta, trial, trial_cost, lam / 3
            if np.abs(delta).max() < 1e-7:
                break
        else:
            lam *= 4
    return params, math.sqrt(cost / (len(current) / 2))


def refine_joint(items, poses, matrix, camera, neck=0.):
    """One pose from all known markers at once: starts from each marker's own pose and keeps the fit with the smallest
    corner error. Two markers settle what one small, face-on marker cannot (its direction). items =
    [(marker, corners)], poses = their single-marker poses. Returns {x, y, heading, ...} or None."""
    tilt = camera['tilt'] - neck_view(neck)[1]
    best = None
    for pose in poses:
        start = [pose['camera']['x'], pose['camera']['y'], pose['heading'] + neck_view(neck)[0]]
        params, error = _fit(items, matrix, camera, tilt, start)
        if best is None or error < best[1]:
            best = (params, error)
    params, error = best
    quality = max(p['quality'] for p in poses)
    fitted = _pose(params[:2], camera['height'], params[2], tilt, min(p['distance_m'] for p in poses),
                   min(p['view_deg'] for p in poses), camera, neck, error, None)
    fitted.update(quality=quality, markers=len(items), constrained=True)
    return fitted


def refine(pose, marker, corners, matrix, camera, neck=0., side_px=None):
    """The pose again, with the camera height and tilt from the settings taken as known (and no roll): only the
    camera's x, y and view direction are fitted to the corners (Levenberg-Marquardt). This removes most of the
    jitter of a free fit of a small marker. Returns a new pose, or None if the fit goes wrong."""
    tilt = camera['tilt'] - neck_view(neck)[1]
    target = np.asarray(corners, float).reshape(4, 2)
    # start at the free fit's position, looking so that the marker's centre falls where it does in the picture
    # (the free fit's own direction can be the mirrored one of the two poses)
    cx, cy = pose['camera']['x'], pose['camera']['y']
    to_marker = math.degrees(math.atan2(marker['y'] - cy, marker['x'] - cx))
    left = math.degrees(math.atan((matrix[0, 2] - target[:, 0].mean()) / matrix[0, 0]))
    params = np.array([cx, cy, to_marker - left])

    params, error = _fit([(marker, target)], matrix, camera, tilt, params)
    distance = math.hypot(params[0] - marker['x'], params[1] - marker['y'], camera['height'] - marker.get('height_m', 0.))
    fitted = _pose(params[:2], camera['height'], params[2], tilt, distance, pose['view_deg'], camera, neck, error, side_px)
    # keep what the free fit said about the mounting, so the page can warn when it is far off
    fitted.update(height_error_m=pose['height_error_m'], tilt_measured_deg=pose['tilt_measured_deg'], constrained=True)
    return fitted


def prior_cost(pose, camera, neck=0.):
    """How badly a pose disagrees with the camera height and tilt in the settings (lower is better); used to choose
    between the two almost equally good poses of a flat marker."""
    tilt = camera['tilt'] - neck_view(neck)[1]
    return abs(pose['height_error_m']) / .03 + abs(pose['tilt_measured_deg'] - tilt) / 5.


def combine(poses):
    """Weighted average (by quality) of robot poses from several markers; the heading as a circular mean."""
    poses = [p for p in poses if p and p['quality'] > 0]
    if not poses:
        return None
    weights = np.array([p['quality'] for p in poses])
    total = weights.sum()
    x = float(sum(w * p['x'] for w, p in zip(weights, poses)) / total)
    y = float(sum(w * p['y'] for w, p in zip(weights, poses)) / total)
    sin = sum(w * math.sin(math.radians(p['heading'])) for w, p in zip(weights, poses))
    cos = sum(w * math.cos(math.radians(p['heading'])) for w, p in zip(weights, poses))
    spread = max(math.hypot(p['x'] - x, p['y'] - y) for p in poses)
    return {'x': x, 'y': y, 'heading': math.degrees(math.atan2(sin, cos)), 'quality': float(weights.max()),
            'markers': len(poses), 'spread_m': float(spread), 'ambiguous': all(p.get('ambiguous') for p in poses)}


def locate(image, markers, camera, neck=0., matrix=None):
    """Detect the markers in a picture and place the robot.

    markers: the map's marker list [{id, x, y, yaw, size_m, height_m, label}] (may be empty or None);
    camera: settings {height, tilt, hfov, forward}; neck: neck angle in degrees; matrix: a real camera matrix if you
    have one, else the approximate model. Returns {image_size: [w, h], detections: [{id, known, corners, side_px,
    camera_pos: [x, y, z] in the camera frame (metres, if the marker size is known), robot: pose or None, ...}],
    robot: combined pose or None}."""
    image = decode(image)
    height, width = image.shape[:2]
    matrix = camera_matrix(width, height, camera['hfov']) if matrix is None else np.asarray(matrix, float)
    known = {m['id']: m for m in (markers or [])}
    detections, poses, items = [], [], []
    for found in detect(image):
        marker = known.get(found['id'])
        entry = {'id': found['id'], 'known': marker is not None, 'corners': found['corners'].round(1).tolist(),
                 'side_px': round(side_pixels(found['corners']), 1), 'robot': None, 'label': (marker or {}).get('label', '')}
        size = (marker or {}).get('size_m') or DEFAULT_SIZE_M
        if entry['side_px'] >= MIN_SIDE_PX:
            candidates = poses_in_camera(found['corners'], size, matrix)
            rvec, tvec, error = candidates[0]
            pose = None
            if marker is not None:
                # of the (nearly) equally good poses, take the one that fits the known camera height and tilt best
                options = [(robot_from_marker(r, t, marker, camera, neck, e, entry['side_px']), r, t, e)
                           for r, t, e in candidates if e < error + 2.]
                options = [o for o in options if o[0]]
                if not options:
                    entry['note'] = rejection_reason(rvec, tvec, marker) or 'kijkhoek onbruikbaar'
                if options:
                    pose, rvec, tvec, error = min(options, key=lambda o: prior_cost(o[0], camera, neck))
                    # with the known height and tilt, the wrong one of the two poses fits the corners worse
                    fits = [refine(o[0], marker, found['corners'], matrix, camera, neck, entry['side_px'])
                            for o in options]
                    fits = [f for f in fits if f]
                    fitted = min(fits, key=lambda f: f['reproj_px']) if fits else None
                    if fitted and fitted['reproj_px'] <= error + 1.5:   # the settings fit the picture: trust them
                        pose = fitted
                    # Seen (nearly) face-on, the two poses of a flat marker fit equally well and lie far apart: the
                    # one chosen is a coin toss, so it counts for little (and nav.js never takes a heading from it).
                    if len(fits) >= 2:
                        ordered = sorted(fits, key=lambda f: f['reproj_px'])
                        if (ordered[1]['reproj_px'] - ordered[0]['reproj_px'] < 1.
                                and math.hypot(ordered[0]['x'] - ordered[1]['x'], ordered[0]['y'] - ordered[1]['y']) > .05):
                            pose = dict(pose, ambiguous=True, quality=pose['quality'] * .2)
                    poses.append(pose)
                    items.append((marker, found['corners']))
            entry['robot'] = pose
            entry['camera_frame_m'] = [round(float(v), 4) for v in tvec.ravel()]
            entry['reproj_px'] = round(error, 2)
        else:
            entry['note'] = 'te klein in beeld'
        detections.append(entry)
    robot = combine(poses)
    if len(items) >= 2:
        joint = refine_joint(items, poses, matrix, camera, neck)
        if joint['reproj_px'] <= max(p['reproj_px'] for p in poses) + 1.5:
            robot = {'x': joint['x'], 'y': joint['y'], 'heading': joint['heading'], 'quality': joint['quality'],
                     'markers': len(items), 'spread_m': robot['spread_m'], 'reproj_px': joint['reproj_px'],
                     'joint_fit': True}
    return {'image_size': [width, height], 'detections': detections, 'robot': robot}

