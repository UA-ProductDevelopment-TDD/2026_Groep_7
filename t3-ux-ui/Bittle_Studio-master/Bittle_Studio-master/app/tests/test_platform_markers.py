"""ArUco markers: a synthetic picture of a marker at a known place, seen from a known robot pose, must give that pose
back; no marker and an unknown id give no pose; the map format and the API."""
import math
import shutil
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

import platform_server
from bittle_platform import markers
from bittle_platform.storage import Store, validate_map

SIZE = 240
CAMERA = {'height': .1, 'tilt': 0., 'hfov': 53., 'forward': .1}


def render(marker_list, robot, camera=CAMERA, size=SIZE, jpeg=True):
    """A picture (JPEG bytes) of the markers as the camera sees them from robot {x, y, heading}, with the same
    pinhole model the detector assumes. Markers: [{id, x, y, yaw, size_m, height_m}]."""
    matrix = markers.camera_matrix(size, size, camera['hfov'])
    heading, tilt = math.radians(robot['heading']), math.radians(camera['tilt'])
    forward = np.array([math.cos(heading) * math.cos(tilt), math.sin(heading) * math.cos(tilt), -math.sin(tilt)])
    right = np.array([math.sin(heading), -math.cos(heading), 0.])
    down = np.cross(forward, right)
    rotation = np.array([right, down, forward])  # world -> camera
    position = np.array([robot['x'] + camera['forward'] * math.cos(heading),
                         robot['y'] + camera['forward'] * math.sin(heading), camera['height']])
    rvec, _ = cv2.Rodrigues(rotation)
    tvec = -rotation @ position
    picture = np.full((size, size, 3), 150, np.uint8)
    picture += np.random.default_rng(1).integers(0, 12, picture.shape, dtype=np.uint8)
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    for m in marker_list:
        module = 20
        bitmap = cv2.aruco.generateImageMarker(dictionary, m['id'], module * 6)
        sheet = cv2.copyMakeBorder(bitmap, module, module, module, module, cv2.BORDER_CONSTANT, value=255)
        theta, h = math.radians(m['yaw']), m['size_m'] / 2
        x_axis = np.array([-math.sin(theta), math.cos(theta), 0])
        centre = np.array([m['x'], m['y'], m['height_m']])
        corners3 = np.array([centre + sx * h * x_axis + sz * h * np.array([0, 0, 1]) for sx, sz in
                             ((-1, 1), (1, 1), (1, -1), (-1, -1))])
        projected, _ = cv2.projectPoints(corners3, rvec, tvec, matrix, None)
        # the black square starts one module in the sheet; the white border is drawn around it
        a, b = module, module * 7
        source = np.float32([[a, a], [b, a], [b, b], [a, b]])
        transform = cv2.getPerspectiveTransform(source, projected.reshape(4, 2).astype(np.float32))
        warped = cv2.warpPerspective(sheet, transform, (size, size), flags=cv2.INTER_AREA)
        mask = cv2.warpPerspective(np.full(sheet.shape, 255, np.uint8), transform, (size, size))
        picture = np.where(mask[..., None] > 0, warped[..., None].repeat(3, 2), picture)
    if not jpeg:
        return picture
    return cv2.imencode('.jpg', picture, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()


def angle_error(a, b):
    return abs((a - b + 180) % 360 - 180)


class LocateTests(unittest.TestCase):
    wall = {'id': 5, 'x': 2.0, 'y': 0.0, 'yaw': 180., 'size_m': .1, 'height_m': .1, 'label': 'wand'}
    side = {'id': 7, 'x': 2.0, 'y': -0.1, 'yaw': 200., 'size_m': .1, 'height_m': .1, 'label': 'kant'}

    def check(self, result, robot, cm=3., degrees=3.):
        pose = result['robot']
        self.assertIsNotNone(pose)
        self.assertLess(math.hypot(pose['x'] - robot['x'], pose['y'] - robot['y']), cm / 100)
        self.assertLess(angle_error(pose['heading'], robot['heading']), degrees)

    def test_one_marker_straight_on(self):
        robot = {'x': 1.3, 'y': 0.0, 'heading': 0.}
        result = markers.locate(render([self.wall], robot), [self.wall], CAMERA)
        self.assertEqual([d['id'] for d in result['detections']], [5])
        self.check(result, robot)

    def test_one_marker_slanted_and_turned(self):
        robot = {'x': 1.2, 'y': -.25, 'heading': 20.}
        result = markers.locate(render([self.wall], robot), [self.wall], CAMERA)
        self.check(result, robot)

    def test_tilted_camera_and_neck(self):
        camera = {**CAMERA, 'tilt': 12.}
        robot = {'x': 1.3, 'y': .1, 'heading': -10.}
        result = markers.locate(render([self.wall], robot, camera), [self.wall], camera)
        self.check(result, robot)

    def test_several_markers(self):
        robot = {'x': 1.2, 'y': .1, 'heading': 0.}
        picture = render([self.wall, self.side], robot)
        result = markers.locate(picture, [self.wall, self.side], CAMERA)
        self.assertEqual(sorted(d['id'] for d in result['detections']), [5, 7])
        self.assertEqual(result['robot']['markers'], 2)
        self.check(result, robot, cm=4.)

    def test_no_marker(self):
        blank = np.full((SIZE, SIZE, 3), 120, np.uint8)
        result = markers.locate(blank, [self.wall], CAMERA)
        self.assertEqual(result['detections'], [])
        self.assertIsNone(result['robot'])

    def test_unknown_id(self):
        robot = {'x': 1.3, 'y': 0., 'heading': 0.}
        result = markers.locate(render([self.wall], robot), [self.side], CAMERA)
        self.assertEqual(len(result['detections']), 1)
        self.assertFalse(result['detections'][0]['known'])
        self.assertIsNone(result['robot'])

    def test_rejection_reasons(self):
        identity, face = np.zeros(3), np.array([0., 0., .5])
        # camera on the marker's normal: fine
        self.assertIsNone(markers.rejection_reason(np.array([math.pi, 0, 0.]), face, self.wall))
        # camera behind the face (marker frame z < 0)
        self.assertEqual(markers.rejection_reason(identity, face, self.wall), 'camera achter de marker')
        # camera far to the side of the marker, but still in front of it
        rvec = np.array([math.pi, 0, 0.])
        rotation, _ = cv2.Rodrigues(rvec)
        slanted = -rotation @ np.array([.5, 0., .02])     # camera at (0.5, 0, 0.02) in the marker frame
        self.assertEqual(markers.rejection_reason(rvec, slanted, self.wall), 'te schuin gezien')

    def test_known_marker_seen_too_slanted_gets_a_note(self):
        # close to the wall marker and almost along its face: detected, known, but no usable pose
        robot = {'x': 1.85, 'y': -.5, 'heading': 70.}
        result = markers.locate(render([self.wall], robot), [self.wall], CAMERA)
        found = [d for d in result['detections'] if d['id'] == 5]
        self.assertEqual(len(found), 1)
        self.assertTrue(found[0]['known'])
        self.assertIsNone(found[0]['robot'])
        self.assertEqual(found[0].get('note'), 'te schuin gezien')
        self.assertIsNone(result['robot'])

    def test_not_a_picture(self):
        with self.assertRaises(ValueError):
            markers.locate(b'not a jpeg', [], CAMERA)


class MapFormatTests(unittest.TestCase):
    def test_map_without_markers_still_loads(self):
        checked = validate_map({'size': [4, 4], 'items': []}, 'oud')
        self.assertEqual(checked['markers'], [])

    def test_markers_are_checked(self):
        checked = validate_map({'markers': [{'id': 3, 'x': 1, 'y': 2, 'yaw': 90}]}, 'nieuw')
        self.assertEqual(checked['markers'][0], {'id': 3, 'x': 1., 'y': 2., 'yaw': 90., 'size_m': .1, 'height_m': .1,
                                                 'label': ''})
        with self.assertRaises(ValueError):
            validate_map({'markers': [{'id': 99, 'x': 0, 'y': 0}]}, 'x')
        with self.assertRaises(ValueError):
            validate_map({'markers': [{'id': 1, 'x': 0, 'y': 0}, {'id': 1, 'x': 1, 'y': 1}]}, 'x')


class MarkerApiTests(unittest.TestCase):
    class Camera:
        def __init__(self, jpeg):
            self.jpeg = jpeg

        def latest(self):
            return self.jpeg, 7

    @classmethod
    def setUpClass(cls):
        cls.folder = Path(tempfile.mkdtemp())
        cls.saved = platform_server.store, platform_server.camera
        platform_server.store = Store(cls.folder)
        cls.wall = LocateTests.wall
        cls.robot = {'x': 1.3, 'y': 0., 'heading': 0.}
        cls.jpeg = render([cls.wall], cls.robot)
        platform_server.camera = cls.Camera(cls.jpeg)
        cls.client = TestClient(platform_server.app)
        cls.client.put('/api/maps/hok', json={'markers': [cls.wall]})

    @classmethod
    def tearDownClass(cls):
        platform_server.store, platform_server.camera = cls.saved
        shutil.rmtree(cls.folder)

    def test_detect_latest_frame(self):
        body = self.client.get('/api/markers/detect', params={'map': 'hok'}).json()
        self.assertEqual(body['frame'], 7)
        self.assertEqual(body['known_ids'], [5])
        self.assertAlmostEqual(body['robot']['x'], 1.3, delta=.03)

    def test_detect_without_map_gives_detections_only(self):
        body = self.client.get('/api/markers/detect').json()
        self.assertEqual([d['id'] for d in body['detections']], [5])
        self.assertIsNone(body['robot'])

    def test_detect_image(self):
        body = self.client.post('/api/markers/detect-image?map=hok', content=self.jpeg,
                                headers={'content-type': 'image/jpeg'}).json()
        self.assertAlmostEqual(body['robot']['heading'], 0., delta=3)

    def test_errors(self):
        self.assertEqual(self.client.get('/api/markers/detect', params={'map': 'bestaatniet'}).status_code, 404)
        self.assertEqual(self.client.post('/api/markers/detect-image', content=b'x').status_code, 400)
        self.assertEqual(self.client.post('/api/markers/detect-image', content=b'').status_code, 400)


if __name__ == '__main__':
    unittest.main()

