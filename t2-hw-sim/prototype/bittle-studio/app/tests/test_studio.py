"""Bittle Studio server: the gait files (data/gangen), the API, and the page's files being served.

Run from the folder app:  ..\\.venv\\Scripts\\python.exe -m unittest discover -s tests -v
"""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

import server
from studio.gangen import Gangen, validate
from studio.instellingen import Instellingen
from studio.scans import Scans

ROOT = Path(__file__).resolve().parents[2]


class GangenTest(unittest.TestCase):
    def test_the_shipped_gaits_are_valid(self):
        found = Gangen(ROOT / 'data' / 'gangen').list()
        # E1 and E2 always ship; the team adds its own gaits next to them, and every one must be valid
        self.assertLessEqual({'gang-e1', 'gang-e2'}, {g['id'] for g in found})
        for g in found:
            validate(g)
        e1 = next(g for g in found if g['id'] == 'gang-e1')['spec']
        # Gang 1e of the team's Gang-maker (main, 2026-12-07), unchanged
        self.assertEqual((e1['H'], e1['HF'], e1['stride'], e1['lift'], e1['duty']), (140, 135, 51, 15, .51))
        self.assertEqual(e1['order'], {'LV': 0, 'RV': .5, 'RA': .91, 'LA': .41})

    def test_validation(self):
        good = json.loads((ROOT / 'data' / 'gangen' / 'gang-e2.json').read_text(encoding='utf-8'))
        self.assertEqual(validate(good)['spec']['stride'], 40)
        for change, message in [({'name': ''}, 'naam'), ({'spec': {**good['spec'], 'stride': 500}}, 'stride'),
                                ({'spec': {**good['spec'], 'kFront': 0}}, 'kFront'),
                                ({'spec': {**good['spec'], 'order': {'LV': 0}}}, 'order')]:
            with self.assertRaisesRegex(ValueError, message):
                validate({**good, **change})

    def test_keyframe_gait(self):
        """A keyframe gait needs per leg 2-12 keyframes {t < 1, x, z >= 0}; recipe settings are not asked for."""
        legs = {leg: [{'t': .5, 'x': -20, 'z': 0}, {'t': 0, 'x': 20, 'z': 0}, {'t': .75, 'x': 0, 'z': 25}] for leg in ('LV', 'RV', 'RA', 'LA')}
        spec = {'type': 'keyframes', 'frames': 24, 'H': 130, 'xcF': 20, 'xcR': -20, 'kFront': -1, 'kRear': 1,
                'cycleSeconds': .8, 'fps': 30, 'legs': legs}
        clean = validate({'name': 'Proef', 'spec': spec})['spec']
        self.assertEqual((clean['type'], [k['t'] for k in clean['legs']['LV']]), ('keyframes', [0, .5, .75]))   # sorted in time
        self.assertNotIn('stride', clean)
        for bad, message in [({'LV': legs['LV'][:1]}, '2 tot 12'), ({'RV': [{'t': 1, 'x': 0, 'z': 0}, {'t': .5, 'x': 0, 'z': 0}]}, 'kleiner dan 1'),
                             ({'RA': [{'t': .2, 'x': 0, 'z': -3}, {'t': .5, 'x': 0, 'z': 0}]}, 'z van poot RA'),
                             ({'LA': [{'t': .2, 'x': 0, 'z': 0}, {'t': .2, 'x': 9, 'z': 0}]}, 'hetzelfde moment')]:
            with self.assertRaisesRegex(ValueError, message):
                validate({'name': 'Proef', 'spec': {**spec, 'legs': {**legs, **bad}}})


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = Path(tempfile.mkdtemp())
        shutil.copytree(ROOT / 'data' / 'gangen', cls.folder / 'gangen')
        cls.saved = server.gangen, server.instellingen, server.scans
        server.gangen = Gangen(cls.folder / 'gangen')
        server.instellingen = Instellingen(cls.folder / 'instellingen.json')
        server.scans = Scans(cls.folder / 'scans')
        cls.client = TestClient(server.app)

    @classmethod
    def tearDownClass(cls):
        server.gangen, server.instellingen, server.scans = cls.saved
        shutil.rmtree(cls.folder)

    def test_settings(self):
        c = self.client
        settings = c.get('/api/instellingen').json()
        self.assertEqual((settings['camera']['hfov'], settings['tof']['fov'], settings['tof']['mirror']), (53, 45, False))
        changed = c.put('/api/instellingen', json={'tof': {'mirror': True, 'shiftX': .05}}).json()
        self.assertEqual((changed['tof']['mirror'], changed['tof']['shiftX'], changed['camera']['height']), (True, .05, .1))
        self.assertTrue(c.get('/api/instellingen').json()['tof']['mirror'])   # kept on disk
        self.assertEqual(c.put('/api/instellingen', json={'camera': {'hfov': 5}}).status_code, 400)

    def test_joint_extremes(self):
        """Kalibreren: measured extremes per joint in servo degrees (0..270), kept on disk, other joints untouched."""
        c = self.client
        self.assertEqual(c.get('/api/instellingen').json()['grenzen']['left-front-knee-joint'], {'min': None, 'max': None})
        changed = c.put('/api/instellingen', json={'grenzen': {'left-front-knee-joint': {'min': 40, 'max': 250}}}).json()
        self.assertEqual(changed['grenzen']['left-front-knee-joint'], {'min': 40, 'max': 250})
        self.assertEqual(changed['grenzen']['neck-joint'], {'min': None, 'max': None})
        self.assertEqual(c.get('/api/instellingen').json()['grenzen']['left-front-knee-joint']['max'], 250)
        self.assertEqual(c.put('/api/instellingen', json={'grenzen': {'neck-joint': {'min': 300}}}).status_code, 400)
        cleared = c.put('/api/instellingen', json={'grenzen': {'left-front-knee-joint': {'min': None, 'max': None}}}).json()
        self.assertEqual(cleared['grenzen']['left-front-knee-joint'], {'min': None, 'max': None})

    def test_zero_points(self):
        """Kalibreren: our zero per joint in servo degrees, as saved on the robot."""
        c = self.client
        self.assertIsNone(c.get('/api/instellingen').json()['nulpunten']['neck-joint'])
        saved = c.put('/api/instellingen', json={'nulpunten': {'left-front-knee-joint': 192}}).json()
        self.assertEqual((saved['nulpunten']['left-front-knee-joint'], saved['nulpunten']['neck-joint']), (192, None))
        self.assertEqual(c.put('/api/instellingen', json={'nulpunten': {'neck-joint': -5}}).status_code, 400)

    def test_neck_scan_without_camera(self):
        """With the camera off a step keeps only the neck angle; the scan, its list entry and deleting work."""
        c = self.client
        scan = c.post('/api/scans', json={'name': 'Proef'}).json()
        self.assertEqual((scan['name'], scan['steps'], scan['settings']['camera']['hfov']), ('Proef', [], 53))
        for neck in (-90, 0, 90):
            scan = c.post(f"/api/scans/{scan['id']}/step", json={'neck': neck}).json()
        self.assertEqual([(s['neck'], s['photo'], s['depth']) for s in scan['steps']], [(-90, None, None), (0, None, None), (90, None, None)])
        self.assertEqual(c.post(f"/api/scans/{scan['id']}/step", json={'neck': 400}).status_code, 400)
        self.assertEqual([(s['id'], s['steps']) for s in c.get('/api/scans').json()], [(scan['id'], 3)])
        self.assertEqual(c.get(f"/api/scans/{scan['id']}/files/scan.json").status_code, 404)
        self.assertEqual(c.get('/api/scans/../../instellingen').status_code, 404)
        self.assertEqual(c.delete(f"/api/scans/{scan['id']}").status_code, 200)
        self.assertEqual(c.get('/api/scans').json(), [])

    def test_a_step_keeps_photo_and_grid(self):
        scans = Scans(self.folder / 'scans-direct')
        scan = scans.create({'camera': {}}, '')
        grid = {'sensor': 'vl53l5cx', 'rows': 8, 'cols': 8, 'mm': [500] * 64, 'status': [5] * 64, 'hz': 15}
        scan = scans.step(scan['id'], 15, b'\xff\xd8fake\xff\xd9', grid)
        step = scan['steps'][0]
        self.assertEqual((step['photo'], step['depth']['mm'][0], 'hz' in step['depth']), ('foto-01.jpg', 500, False))
        self.assertEqual(scans.file(scan['id'], 'foto-01.jpg').read_bytes(), b'\xff\xd8fake\xff\xd9')

    def test_gangen_api(self):
        c = self.client
        self.assertLessEqual({'gang-e1', 'gang-e2'}, {g['id'] for g in c.get('/api/gangen').json()})
        e1 = c.get('/api/gangen/gang-e1').json()
        copy = {**e1, 'name': 'Proef', 'spec': {**e1['spec'], 'stride': 45}}
        self.assertEqual(c.put('/api/gangen/proef', json=copy).json()['spec']['stride'], 45)
        self.assertEqual(c.put('/api/gangen/proef', json={**copy, 'spec': {}}).status_code, 400)
        self.assertEqual(c.put('/api/gangen/Fout Naam', json=copy).status_code, 400)
        self.assertEqual(c.delete('/api/gangen/proef').status_code, 200)
        self.assertEqual(c.get('/api/gangen/proef').status_code, 404)

    def test_page_model_and_camera(self):
        c = self.client
        self.assertIn('Bittle Studio', c.get('/').text)
        for path in ['/web/main.js', '/web/gangen.js', '/web/twin.js', '/web/lib/link.js', '/web/vendor/three/build/three.module.js',
                     '/web/vendor/three/examples/jsm/loaders/STLLoader.js', c.get('/api/info').json()['model']]:
            self.assertEqual(c.get(path).status_code, 200, path)
        self.assertEqual(c.get('/api/camera/status').json()['state'], 'off')
        self.assertEqual(c.get('/api/camera/depth').json(), {})
        self.assertEqual(c.post('/api/camera/connect', json={}).status_code, 400)


if __name__ == '__main__':
    unittest.main()
