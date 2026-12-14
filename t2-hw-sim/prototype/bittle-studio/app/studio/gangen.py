"""Walking patterns ("gangen"): one JSON file per gait in data/gangen/ (format: docs/gangen.md).

A gait is not a list of angles but what makes them, in one of two kinds:
- a recipe: the parameters of the foot-path generator of the team's Gang-maker (t3-ux-ui gait.js, builtinGaitVariant);
- keyframes ("type": "keyframes"): per leg a few foot positions in the cycle, joined smoothly by the page.
The page turns either into frames (app/web/gangen.js); here only the gait is checked and stored, so a file can never
hold a gait the page cannot make sense of.
"""
import json
import re
from pathlib import Path

ID = re.compile(r'^[a-z0-9][a-z0-9-]{0,48}$')
LEGS = ('LV', 'RV', 'RA', 'LA')
# name: (lowest, highest, required). Millimetres for heights and distances, fractions of a cycle for duty and order.
COMMON = {
    'frames': (8, 120, True), 'H': (80, 160, True), 'HF': (80, 160, False),
    'xcF': (-80, 80, True), 'xcR': (-80, 80, True), 'xcRV': (-80, 80, False),
    'cycleSeconds': (0.2, 4, True), 'fps': (2, 40, True),
}
RECIPE = {
    'duty': (0.3, 0.9, True), 'stride': (0, 140, True),
    'lift': (0, 50, True), 'liftR': (0, 50, False), 'liftRV': (0, 50, False),
}
KEYFRAME = {'t': (0, 1), 'x': (-80, 80), 'z': (0, 60)}   # t: 0 <= t < 1 of the cycle; x forward of the leg's centre; z height (mm)
KEYS_PER_LEG = (2, 12)


def _number(value, lo, hi, what):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not lo <= value <= hi:
        raise ValueError(f'{what} moet een getal tussen {lo} en {hi} zijn')
    return float(value)


def _keyframes(legs):
    if not isinstance(legs, dict) or set(legs) != set(LEGS):
        raise ValueError('"legs" moet voor elke poot (LV, RV, RA, LA) keyframes geven')
    clean = {}
    for leg in LEGS:
        keys = legs[leg]
        if not isinstance(keys, list) or not KEYS_PER_LEG[0] <= len(keys) <= KEYS_PER_LEG[1]:
            raise ValueError(f'Poot {leg} heeft {KEYS_PER_LEG[0]} tot {KEYS_PER_LEG[1]} keyframes nodig')
        clean[leg] = []
        for key in keys:
            if not isinstance(key, dict):
                raise ValueError(f'Een keyframe van poot {leg} moet een object {{t, x, z}} zijn')
            point = {name: _number(key.get(name), lo, hi, f'Keyframe {name} van poot {leg}') for name, (lo, hi) in KEYFRAME.items()}
            if point['t'] >= 1:
                raise ValueError(f'Keyframe t van poot {leg} moet kleiner dan 1 zijn')
            clean[leg].append(point)
        clean[leg].sort(key=lambda k: k['t'])
        if len({k['t'] for k in clean[leg]}) != len(clean[leg]):
            raise ValueError(f'Twee keyframes van poot {leg} vallen op hetzelfde moment')
    return clean


def validate(raw):
    """A clean gait document {format, version, name, author, note, spec} or ValueError (in Dutch)."""
    if not isinstance(raw, dict):
        raise ValueError('Een gang moet een JSON-object zijn')
    name = str(raw.get('name') or '').strip()
    if not 1 <= len(name) <= 60:
        raise ValueError('Geef de gang een naam (hoogstens 60 tekens)')
    spec = raw.get('spec')
    if not isinstance(spec, dict):
        raise ValueError('De gang mist "spec" (de instellingen van de generator)')
    keyframes = spec.get('type') == 'keyframes'
    clean = {'type': 'keyframes'} if keyframes else {}
    for key, (lo, hi, required) in {**COMMON, **({} if keyframes else RECIPE)}.items():
        value = spec.get(key)
        if value is None:
            if required:
                raise ValueError(f'Instelling "{key}" ontbreekt')
            continue
        clean[key] = _number(value, lo, hi, f'Instelling "{key}"')
        if key == 'frames':
            clean[key] = int(clean[key])
    if keyframes:
        clean['legs'] = _keyframes(spec.get('legs'))
    else:
        order = spec.get('order')
        if not isinstance(order, dict) or set(order) != set(LEGS):
            raise ValueError('"order" moet voor elke poot (LV, RV, RA, LA) een fase geven')
        clean['order'] = {}
        for leg in LEGS:
            value = _number(order[leg], 0, 1, f'De fase van poot {leg}')
            if value >= 1:
                raise ValueError(f'De fase van poot {leg} moet kleiner dan 1 zijn')
            clean['order'][leg] = value
    for key in ('kFront', 'kRear'):
        if spec.get(key) not in (-1, 1):
            raise ValueError(f'"{key}" (knikrichting van de knie) moet -1 of 1 zijn')
        clean[key] = int(spec[key])
    clean['reverse'] = bool(spec.get('reverse', False))
    return {'format': 'bittle-gang', 'version': 1, 'name': name,
            'author': str(raw.get('author') or '').strip()[:60],
            'note': str(raw.get('note') or '').strip()[:600], 'spec': clean}


class Gangen:
    def __init__(self, folder):
        self.folder = Path(folder)

    def path(self, gang_id):
        if not ID.match(str(gang_id)):
            raise ValueError('Een gang-id bestaat uit kleine letters, cijfers en streepjes, bv. gang-e1')
        return self.folder / f'{gang_id}.json'

    def list(self):
        found = []
        for file in sorted(self.folder.glob('*.json')):
            try:
                found.append({'id': file.stem, **validate(json.loads(file.read_text(encoding='utf-8')))})
            except (OSError, ValueError):
                continue  # a broken file is skipped, not shown
        return found

    def get(self, gang_id):
        path = self.path(gang_id)
        if not path.is_file():
            raise KeyError(gang_id)
        return {'id': gang_id, **validate(json.loads(path.read_text(encoding='utf-8')))}

    def put(self, gang_id, raw):
        document = validate(raw)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.path(gang_id).write_text(json.dumps(document, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        return {'id': gang_id, **document}

    def delete(self, gang_id):
        path = self.path(gang_id)
        if not path.is_file():
            raise KeyError(gang_id)
        path.unlink()
