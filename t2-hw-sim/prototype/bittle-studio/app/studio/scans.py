"""Neck scans: the robot stands still and turns its head; at every neck angle the camera's photo and the ToF's 8x8
grid are kept. data/scans/<id>/scan.json + foto-NN.jpg (format: docs/3d-omgeving.md).

Only raw data is stored here (neck angle, photo, grid in millimetres, and the settings of that moment); the page
turns it into 3D (app/web/omgeving.js), so a change in how it is drawn never needs the scan taken again.
"""
import json
import re
import time
import uuid
from pathlib import Path

ID = re.compile(r'^[0-9a-f]{12}$')
FILE = re.compile(r'^foto-\d{2}\.jpg$')
MAX_STEPS = 40


class Scans:
    def __init__(self, folder):
        self.folder = Path(folder)

    def _dir(self, scan_id):
        if not ID.match(str(scan_id)):
            raise KeyError(scan_id)
        path = self.folder / scan_id
        if not (path / 'scan.json').is_file():
            raise KeyError(scan_id)
        return path

    def _save(self, scan):
        path = self.folder / scan['id']
        path.mkdir(parents=True, exist_ok=True)
        temporary = path / 'scan.tmp'
        temporary.write_text(json.dumps(scan, indent=1), encoding='utf-8')
        for attempt in range(20):   # Windows: the file may be read at this very moment
            try:
                temporary.replace(path / 'scan.json')
                break
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(.025)
        return scan

    def create(self, settings, name=''):
        scan = {'format': 'bittle-scan', 'version': 1, 'id': uuid.uuid4().hex[:12], 'created': time.time(),
                'name': str(name or '').strip()[:60] or time.strftime('Scan %d-%m %H:%M'), 'settings': settings, 'steps': []}
        return self._save(scan)

    def load(self, scan_id):
        return json.loads((self._dir(scan_id) / 'scan.json').read_text(encoding='utf-8'))

    def step(self, scan_id, neck, jpeg, depth):
        """Add one stop of the neck: neck angle (degrees, + = left), the photo (JPEG bytes or None), the grid or None."""
        scan = self.load(scan_id)
        if len(scan['steps']) >= MAX_STEPS:
            raise ValueError(f'Een scan heeft hoogstens {MAX_STEPS} standen')
        if isinstance(neck, bool) or not isinstance(neck, (int, float)) or not -120 <= neck <= 120:
            raise ValueError('De nekhoek moet tussen -120 en 120 graden liggen')
        index = len(scan['steps'])
        step = {'index': index, 'neck': float(neck), 'photo': None, 'depth': None, 'time': time.time()}
        if jpeg:
            name = f'foto-{index + 1:02d}.jpg'
            (self._dir(scan_id) / name).write_bytes(jpeg)
            step['photo'] = name
        if depth:
            step['depth'] = {k: depth.get(k) for k in ('sensor', 'rows', 'cols', 'mm', 'status')}
        scan['steps'].append(step)
        return self._save(scan)

    def list(self):
        found = []
        if self.folder.is_dir():
            for file in self.folder.glob('*/scan.json'):
                try:
                    scan = json.loads(file.read_text(encoding='utf-8'))
                except (OSError, ValueError):
                    continue
                found.append({'id': scan['id'], 'name': scan.get('name', ''), 'created': scan.get('created', 0), 'steps': len(scan.get('steps', [])),
                              'photos': sum(1 for s in scan.get('steps', []) if s.get('photo')),
                              'grids': sum(1 for s in scan.get('steps', []) if s.get('depth'))})
        return sorted(found, key=lambda s: s['created'], reverse=True)

    def file(self, scan_id, name):
        if not FILE.match(str(name)):
            raise KeyError(name)
        path = self._dir(scan_id) / name
        if not path.is_file():
            raise KeyError(name)
        return path

    def delete(self, scan_id):
        path = self._dir(scan_id)
        for file in path.iterdir():
            file.unlink()
        path.rmdir()
