"""Gang-maker: validatie van gang-sets en het /api/gaits-endpoint."""
import shutil
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

import platform_server
from bittle_platform.storage import JOINTS, Store, validate_gait

KNEE = 'left-front-knee-joint'


def gait(**changes):
    key = {'phase': 0, 'angles': {KNEE: 10.5}}
    data = {'variants': [{'name': 'spin', 'tegenfase': {'enabled': True, 'diagonal': 'B'}, 'keyframes': [key, {**key, 'phase': 50}]}]}
    data.update(changes)
    return data


class GaitValidationTest(unittest.TestCase):
    def test_valid_gait_is_normalised(self):
        checked = validate_gait(gait(), 'spin')
        self.assertEqual(checked['format'], 'bittle-gait')
        self.assertEqual(checked['model'], 'stock')
        self.assertEqual(checked['settings'], {'frames': 16, 'jump': 25.0})
        self.assertEqual(checked['variants'][0]['tegenfase'], {'enabled': True, 'diagonal': 'B'})
        self.assertEqual([k['phase'] for k in checked['variants'][0]['keyframes']], [0.0, 50.0])

    def test_rejects_bad_input(self):
        bad = [
            gait(variants=[]),
            gait(variants=[{'name': 'x', 'keyframes': [{'phase': 100, 'angles': {KNEE: 1}}]}]),
            gait(variants=[{'name': 'x', 'keyframes': [{'phase': 0, 'angles': {KNEE: 400}}]}]),
            gait(variants=[{'name': 'x', 'keyframes': [{'phase': 0, 'angles': {'onbekend-joint': 1}}]}]),
            gait(variants=[{'name': '', 'keyframes': []}]),
            gait(variants=[{'name': 'x', 'keyframes': [], 'tegenfase': {'diagonal': 'C'}}]),
            gait(variants=[{'name': 'x', 'keyframes': [{'phase': 0, 'angles': {KNEE: 1}}] * 61}]),
            gait(model='spin'),
            gait(settings={'frames': 3}),
            [],
        ]
        for document in bad:
            with self.assertRaises(ValueError, msg=str(document)[:80]):
                validate_gait(document, 'x')

    def test_neck_and_all_joints_are_allowed(self):
        angles = {joint: 0 for joint in JOINTS}
        checked = validate_gait({'variants': [{'name': 'v', 'keyframes': [{'phase': 0, 'angles': angles}]}]}, 'x')
        self.assertEqual(set(checked['variants'][0]['keyframes'][0]['angles']), set(JOINTS))


class GaitApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = Path(tempfile.mkdtemp())
        cls.saved_store, platform_server.store = platform_server.store, Store(cls.folder)
        cls.client = TestClient(platform_server.app)

    @classmethod
    def tearDownClass(cls):
        platform_server.store = cls.saved_store
        shutil.rmtree(cls.folder)

    def test_save_list_load_delete(self):
        c = self.client
        self.assertEqual(c.put('/api/gaits/spinnengang', json=gait()).json()['name'], 'spinnengang')
        listing = c.get('/api/gaits').json()
        self.assertEqual([(g['name'], g['variants']) for g in listing], [('spinnengang', 1)])
        self.assertEqual(c.get('/api/gaits/spinnengang').json()['variants'][0]['name'], 'spin')
        self.assertEqual(c.get('/api/gaits/onbekend').status_code, 404)
        self.assertEqual(c.put('/api/gaits/slecht', json={'variants': []}).status_code, 400)
        self.assertEqual(c.put('/api/gaits/..geheim', json=gait()).status_code, 400)
        c.delete('/api/gaits/spinnengang').raise_for_status()
        self.assertEqual(c.get('/api/gaits').json(), [])


if __name__ == '__main__':
    unittest.main()

class GaitHtmlVariantTest(unittest.TestCase):
    """Varianten uit de Poten-keyframes-tool (conv 'html'): ruimer hoekbereik, grenzen en de vertaaltabel blijven bewaard."""

    def html_gait(self, angle=-196.8):
        key = {'phase': 0, 'angles': {KNEE: angle}}
        variant = {'name': 'F', 'conv': 'html', 'source': 'poten-keyframes', 'cycleSeconds': 1.6,
                   'limits': {KNEE: [-200, 200], 'onbekend': [1, 2]}, 'keyframes': [key, {**key, 'phase': 50}]}
        return {'variants': [variant], 'vertaling': {'rows': {KNEE: {'sign': -1, 'offset': 90}, 'neck-joint': {'sign': -1}}, 'confirmed': True}}

    def test_html_variant_keeps_wide_angles_and_translation(self):
        checked = validate_gait(self.html_gait(), 'f')
        variant = checked['variants'][0]
        self.assertEqual((variant['conv'], variant['cycleSeconds']), ('html', 1.6))
        self.assertEqual(variant['limits'], {KNEE: [-200.0, 200.0]})
        self.assertEqual(variant['keyframes'][0]['angles'][KNEE], -196.8)
        self.assertEqual(checked['vertaling']['rows'], {KNEE: {'sign': -1, 'offset': 90}})
        self.assertFalse(checked['vertaling']['confirmed'])

    def test_wide_angle_without_html_conv_is_refused(self):
        data = self.html_gait()
        del data['variants'][0]['conv']
        with self.assertRaises(ValueError):
            validate_gait(data, 'f')
