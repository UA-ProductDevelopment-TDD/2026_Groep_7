"""Fox detection: training photo capture (label checks, file written, summary) and the Teachable Machine model
listing and read-only file serving. Temp folders; no real model needed."""
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

import platform_server

JPEG = b'\xff\xd8\xff\xe0fake-jpeg\xff\xd9'


class FoxTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        for name, folder in (('TRAINING', self.tmp / 'training'), ('TM_MODELS', self.tmp / 'models')):
            patcher = mock.patch.object(platform_server, name, folder)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = TestClient(platform_server.app)

    def frame(self, value=(JPEG, 1)):
        patcher = mock.patch.object(platform_server.camera, 'latest', return_value=value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_capture_writes_a_file_and_summary_counts(self):
        self.frame()
        first = self.client.post('/api/training/capture', params={'label': 'vos'})
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()['count'], 1)
        files = list((self.tmp / 'training' / 'vos').glob('*.jpg'))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].read_bytes(), JPEG)
        self.assertEqual(self.client.post('/api/training/capture', params={'label': 'vos'}).json()['count'], 2)
        self.client.post('/api/training/capture', params={'label': 'kip-1'})
        summary = self.client.get('/api/training/summary').json()
        self.assertEqual(summary, {'labels': {'kip-1': 1, 'vos': 2}, 'total': 3})

    def test_summary_without_photos(self):
        self.assertEqual(self.client.get('/api/training/summary').json(), {'labels': {}, 'total': 0})

    def test_bad_labels_are_rejected(self):
        self.frame()
        for label in ('', 'Vos', '../x', 'a/b', 'a b', 'x' * 41, 'vös', '.'):
            response = self.client.post('/api/training/capture', params={'label': label})
            self.assertEqual(response.status_code, 400, label)
        self.assertFalse((self.tmp / 'training').exists())
        self.assertEqual(self.client.post('/api/training/capture', params={'label': 'x' * 40}).status_code, 200)

    def test_capture_without_camera_frame(self):
        self.frame((None, 0))
        self.assertEqual(self.client.post('/api/training/capture', params={'label': 'vos'}).status_code, 404)

    def test_model_listing_and_files(self):
        models = self.tmp / 'models'
        (models / 'vos').mkdir(parents=True)
        (models / 'vos' / 'model.json').write_text('{"a": 1}')
        (models / 'vos' / 'metadata.json').write_text('{"labels": ["vos"]}')
        (models / 'vos' / 'weights.bin').write_bytes(b'\x00\x01\x02')
        (models / 'half').mkdir()
        (models / 'half' / 'model.json').write_text('{}')
        (models / 'secret.txt').write_text('no')
        self.assertEqual(self.client.get('/api/tm-models').json(), ['vos'])
        self.assertEqual(self.client.get('/models/vos/model.json').json(), {'a': 1})
        self.assertEqual(self.client.get('/models/vos/weights.bin').content, b'\x00\x01\x02')

    def test_no_models_folder_and_no_traversal(self):
        self.assertEqual(self.client.get('/api/tm-models').json(), [])
        (self.tmp / 'models').mkdir()
        (self.tmp / 'models' / 'vos').mkdir()
        (self.tmp / 'models' / 'vos' / 'notes.txt').write_text('x')
        (self.tmp / 'secret.json').write_text('{}')
        for path in ('/models/vos/notes.txt', '/models/vos/nope.json', '/models/..%2Fsecret.json',
                     '/models/%2e%2e/secret.json', '/models/vos/..%2F..%2Fsecret.json', '/models/vos/%2e%2e%2fsecret.json'):
            self.assertEqual(self.client.get(path).status_code, 404, path)


if __name__ == '__main__':
    unittest.main()
