"""The simulated world built from a Bittle Platform map: same frame as the map, markers readable, live views."""
import math
import unittest

import sim_bridge
import sim_world

try:
    import cv2
    import numpy as np
    HAVE_CV2 = hasattr(cv2, 'aruco')
except ImportError:
    HAVE_CV2 = False

MAPS = ['markers-poc'] + (['standaard-hok'] if (sim_world.MAPS / 'standaard-hok.json').is_file() else [])


def wrap(value):
    return (value + 180.) % 360. - 180.


class MapWorldTest(unittest.TestCase):
    bridges = {}

    @classmethod
    def setUpClass(cls):
        for name in MAPS:
            world_map = sim_world.load_map(name)
            cls.bridges[name] = (world_map, sim_bridge.SimBridge(None, (), world_map=world_map))

    @classmethod
    def tearDownClass(cls):
        for _, bridge in cls.bridges.values():
            bridge.close()
        cls.bridges.clear()

    def test_standaard_hok_is_tested_when_it_exists(self):
        if not (sim_world.MAPS / 'standaard-hok.json').is_file():
            self.skipTest('standaard-hok.json does not exist (yet)')
        self.assertIn('standaard-hok', self.bridges)

    def test_map_pose_equals_the_robot_start_of_the_map(self):
        for name, (world_map, bridge) in self.bridges.items():
            with self.subTest(map=name):
                bridge.reset()
                x, y, heading = sim_world.robot_start(world_map)
                status = bridge.status()
                self.assertEqual(status['map'], world_map['name'])
                pose = status['map_pose']
                self.assertAlmostEqual(pose['x'], x, delta=.05)
                self.assertAlmostEqual(pose['y'], y, delta=.05)
                self.assertLess(abs(wrap(pose['heading'] - heading)), 2.)

    def test_camera_mount_matches_the_platform_default_and_teleport_works(self):
        from bittle_platform.scan import DEFAULT_CAMERA
        for name, (world_map, bridge) in self.bridges.items():
            with self.subTest(map=name):
                bridge.reset()
                status = bridge.teleport(1.0, 0.3, 30.)
                pose = status['camera_pose']
                self.assertAlmostEqual(status['map_pose']['x'], 1.0, delta=.02)
                self.assertLess(abs(wrap(status['map_pose']['heading'] - 30.)), 1.)
                ground = bridge.session.world.height_at(pose['x'], pose['y'])
                self.assertAlmostEqual(pose['z'] - ground, DEFAULT_CAMERA['height'], delta=.012)  # the body settles a few mm
                self.assertAlmostEqual(pose['forward_of_body_m'], DEFAULT_CAMERA['forward'], delta=.006)
                self.assertLess(abs(wrap(pose['yaw'] - status['map_pose']['heading'])), 1.)
                self.assertLess(abs(pose['pitch'] - DEFAULT_CAMERA['tilt']), 1.)
                self.assertEqual((pose['width'], pose['height'], pose['hfov']), (320, 240, 53.))

    def test_no_offset_between_sim_and_map(self):
        for name, (world_map, bridge) in self.bridges.items():
            with self.subTest(map=name):
                x, y, _ = sim_world.robot_start(world_map)
                self.assertAlmostEqual(bridge.status()['position'][0], x, delta=.05)
                self.assertAlmostEqual(bridge.session.scenario['robot']['start']['position'][1], y, delta=1e-6)
                width, height = world_map['size']
                size = bridge.session.scenario['terrain']['size']
                self.assertGreaterEqual(size[0] / 2, width)    # the ground reaches the far map corner
                self.assertGreaterEqual(size[1] / 2, height)

    def test_map_objects_become_bodies(self):
        for name, (world_map, bridge) in self.bridges.items():
            with self.subTest(map=name):
                kinds = {kind for _, kind, _ in bridge.map_bodies}
                for item in world_map['items']:
                    if item['kind'] in ('fence', 'wall', 'house', 'coop', 'obstacle', 'zone', 'dock'):
                        self.assertIn(item['kind'] if item['kind'] != 'wall' else 'wall', kinds)
                if any(i['kind'] == 'house' for i in world_map['items']):
                    self.assertIn('door', kinds)
                self.assertEqual(len(bridge.markers), len(world_map['markers']))

    @unittest.skipUnless(HAVE_CV2, 'opencv with aruco is not installed: marker detection skipped')
    def test_robot_facing_each_marker_sees_it(self):
        detector = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50))
        for name, (world_map, bridge) in self.bridges.items():
            session = bridge.session
            for marker in world_map['markers']:
                with self.subTest(map=name, marker=marker['id']):
                    distance = .6 if marker['size_m'] < .08 else .5   # closer than ~0.4 m the plate leaves the view
                    a = math.radians(marker['yaw'])
                    spot = (marker['x'] + distance * math.cos(a), marker['y'] + distance * math.sin(a))
                    with session.lock:
                        session.robot.place(spot, marker['yaw'] + 180., session.world.height_at)
                        session.sensors.refresh(session.time)
                    jpeg, _ = bridge.frame()
                    image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
                    _, ids, _ = detector.detectMarkers(image)
                    found = [] if ids is None else ids.ravel().tolist()
                    self.assertIn(marker['id'], found, f'saw {found}')
            bridge.reset()

    @unittest.skipUnless(HAVE_CV2, 'opencv with aruco is not installed: marker detection skipped')
    def test_start_pose_camera_sees_a_marker_straight_ahead_in_markers_poc(self):
        world_map, bridge = self.bridges['markers-poc']
        bridge.reset()
        detector = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50))
        image = cv2.imdecode(np.frombuffer(bridge.frame()[0], np.uint8), cv2.IMREAD_COLOR)
        _, ids, _ = detector.detectMarkers(image)
        self.assertIn(1, [] if ids is None else ids.ravel().tolist())
        pose = bridge.status()['map_pose']
        self.assertAlmostEqual(pose['x'], world_map['robot']['x'], delta=.05)
        self.assertAlmostEqual(pose['y'], world_map['robot']['y'], delta=.05)

    def test_live_views_render_images(self):
        for name, (world_map, bridge) in self.bridges.items():
            with self.subTest(map=name):
                top, chase = bridge.view.render_top(), bridge.view.render_chase()
                self.assertEqual(top.shape[1], 480)
                self.assertEqual(top.shape[2], 3)
                self.assertEqual(chase.shape, (300, 480, 3))
                self.assertGreater(float(top.std()), 5.)    # not a blank image
                jpeg = bridge.view.latest('top')
                self.assertEqual(jpeg[:2], b'\xff\xd8')

    def test_viewer_page_and_view_endpoints(self):
        from starlette.testclient import TestClient
        _, bridge = self.bridges['markers-poc']
        client = TestClient(sim_bridge.create_app(bridge, allowed_hosts=('testserver',)))
        page = client.get('/')
        self.assertEqual(page.status_code, 200)
        self.assertIn('Simulatie — live', page.text)
        for kind in ('top', 'chase'):
            self.assertEqual(client.get(f'/view/{kind}.jpg').content[:2], b'\xff\xd8')
        self.assertEqual(client.get('/view/other.jpg').status_code, 404)
        status = client.get('/status').json()
        self.assertEqual(status['map'], 'markers-poc')
        self.assertEqual(set(status['map_pose']), {'x', 'y', 'heading'})
        self.assertIn('calibration', status)

    def test_a_map_that_is_too_big_is_refused(self):
        big = {'format': 'bittle-map', 'name': 'big', 'size': [30., 30.], 'items': [], 'markers': [], 'robot': None}
        with self.assertRaises(ValueError):
            sim_world.map_scenario(big)

    def test_scenario_mode_still_has_no_map(self):
        path, scenario = sim_bridge.resolve_scenario('markers-poc')
        bridge = sim_bridge.SimBridge(scenario, sim_bridge.load_markers(sim_bridge.default_markers_file(path)))
        try:
            status = bridge.status()
            self.assertIsNone(status['map'])
            self.assertIsNone(status['map_pose'])
            self.assertEqual(sim_world.World, sim_world.coop_session.World)  # the patch was restored
        finally:
            bridge.close()


if __name__ == '__main__':
    unittest.main()
