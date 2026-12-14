"""Settings of the camera on the head, of the ToF grid and of the joints: data/instellingen.json (format:
docs/3d-omgeving.md, docs/robot.md).

camera: where the camera sits and how it looks (needed to place photos in 3D). tof: how the 8x8 grid lies against
the camera picture (depends on how the sensor is mounted), set with the buttons in the Camera + ToF panel.
grenzen: per joint the measured extremes in real servo degrees (0..270 of the P1S servo), set in the tab Kalibreren;
null = not measured (the page then uses its default bounds).
nulpunten: per joint our zero in real servo degrees, as last read from or saved on the robot (its c offsets); null =
not known yet.
"""
import json
from pathlib import Path

DEFAULTS = {
    # [ONBEKEND] for the real robot: measure and fill in (height of the lens above the floor, how far in front of the
    # body's centre, how far it looks down, horizontal field of view of the camera).
    'camera': {'height': 0.10, 'forward': 0.10, 'tilt': 0.0, 'hfov': 53.0},
    # mirror = swap left and right, flip = upside down, rotate = a quarter turn; shift = where the ToF's square lies in
    # the picture (fraction of the picture, + = right / down).
    'tof': {'mirror': False, 'flip': False, 'rotate': False, 'shiftX': 0.0, 'shiftY': 0.0, 'fov': 45.0},
}
JOINTS = ('neck-joint', 'left-front-shoulder-joint', 'left-front-knee-joint', 'right-front-shoulder-joint',
          'right-front-knee-joint', 'right-back-shoulder-joint', 'right-back-knee-joint', 'left-back-shoulder-joint',
          'left-back-knee-joint')
DEFAULTS['grenzen'] = {joint: {'min': None, 'max': None} for joint in JOINTS}
DEFAULTS['nulpunten'] = {joint: None for joint in JOINTS}
LIMITS = {
    'camera': {'height': (0.01, 1.0), 'forward': (-0.3, 0.5), 'tilt': (-60.0, 60.0), 'hfov': (20.0, 160.0)},
    'tof': {'shiftX': (-0.3, 0.3), 'shiftY': (-0.3, 0.3), 'fov': (20.0, 90.0)},
}


def validate(raw):
    raw = raw if isinstance(raw, dict) else {}
    clean = {}
    for group, defaults in DEFAULTS.items():
        given = raw.get(group) if isinstance(raw.get(group), dict) else {}
        if group == 'grenzen':
            clean[group] = {joint: validate_extremes(joint, given.get(joint)) for joint in JOINTS}
            continue
        if group == 'nulpunten':
            clean[group] = {joint: validate_degrees(f'nulpunten.{joint}', given.get(joint)) for joint in JOINTS}
            continue
        clean[group] = {}
        for key, default in defaults.items():
            value = given.get(key, default)
            if isinstance(default, bool):
                clean[group][key] = bool(value)
                continue
            lo, hi = LIMITS[group][key]
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not lo <= value <= hi:
                raise ValueError(f'{group}.{key} moet een getal tussen {lo} en {hi} zijn')
            clean[group][key] = float(value)
    return clean


def validate_degrees(name, value):
    """Servo degrees 0..270, or None."""
    if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 270):
        raise ValueError(f'{name} moet leeg of een getal tussen 0 en 270 zijn')
    return None if value is None else float(value)


def validate_extremes(joint, raw):
    """{min, max} in servo degrees 0..270, each a number or None."""
    raw = raw if isinstance(raw, dict) else {}
    return {key: validate_degrees(f'grenzen.{joint}.{key}', raw.get(key)) for key in ('min', 'max')}


class Instellingen:
    def __init__(self, path):
        self.path = Path(path)

    def get(self):
        try:
            return validate(json.loads(self.path.read_text(encoding='utf-8')))
        except (OSError, ValueError):
            return validate({})

    def put(self, raw):
        current = self.get()
        merged = {group: {**current[group], **(raw.get(group) or {})} for group in current} if isinstance(raw, dict) else current
        clean = validate(merged)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(clean, indent=2) + '\n', encoding='utf-8')
        return clean
