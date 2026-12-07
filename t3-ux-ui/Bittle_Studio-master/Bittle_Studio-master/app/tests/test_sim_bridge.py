"""The simulation bridge: fake XIAO camera, robot WebSocket and ArUco markers in the simulated world."""
import base64
import json
import re
import socket
import time
import unittest

from coop import config
import sim_bridge

try:
    import cv2
    import numpy as np
    HAVE_CV2 = hasattr(cv2, 'aruco')
except ImportError:
    HAVE_CV2 = False


def at(conn, text):
    conn.sendall(text.encode() + b'\r')


def read_lines(conn, until, timeout=10.):
    """JSON lines from the fake XIAO until until(message) is true; returns that message."""
    buffer, end = b'', time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            buffer += conn.recv(65536)
        except socket.timeout:
            continue
        while b'\n' in buffer:
            raw, buffer = buffer.split(b'\n', 1)
            message = json.loads(raw)
            if until(message):
                return message
    raise AssertionError('no matching message in time')


class SimBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path, scenario = sim_bridge.resolve_scenario('markers-poc')
        cls.markers = sim_bridge.load_markers(sim_bridge.default_markers_file(path))
        cls.bridge = sim_bridge.SimBridge(scenario, cls.markers, 320, 240, 53.)

    @classmethod
    def tearDownClass(cls):
        cls.bridge.close()

    def test_markers_file_has_platform_schema(self):
        self.assertEqual(len(self.markers), 5)
        self.assertEqual({m['id'] for m in self.markers}, {0, 1, 2, 3, 4})
        self.assertEqual(len(self.bridge.markers), 5)

    def test_frame_is_a_jpeg_of_the_configured_size(self):
        jpeg, size = self.bridge.frame()
        self.assertEqual(jpeg[:2], b'\xff\xd8')
        self.assertEqual(size, (320, 240))

    @unittest.skipUnless(HAVE_CV2, 'opencv with aruco is not installed: marker detection skipped')
    def test_marker_is_visible_and_decodable(self):
        detector = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50))
        session = self.bridge.session
        # (place, heading degrees, expected id): the start faces the south fence; the others look at other markers.
        views = [((0.3, -1.5), 90., 1), ((-0.6, -1.5), 90., 2), ((-1.0, -1.25), -90., 0), ((2.1, -0.3), 180., 3),
                 ((-2.1, 0.3), 0., 4)]
        for position, heading, expected in views:
            with self.subTest(marker=expected):
                with session.lock:
                    session.robot.place(position, heading, session.world.height_at)
                    session.sensors.refresh(session.time)
                jpeg, _ = self.bridge.frame()
                image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
                _, ids, _ = detector.detectMarkers(image)
                found = [] if ids is None else ids.ravel().tolist()
                self.assertIn(expected, found, f'saw {found}')
        self.bridge.reset()

    def test_text_commands_answer_like_the_firmware(self):
        link = sim_bridge.Link()
        joints = self.bridge.text(link, 'j')[0]
        numbers = joints.split('\r\n')[2].split(',\t')[:-1]
        self.assertEqual(len(numbers), 16)
        self.assertTrue(all(re.fullmatch(r'-?\d+', n) for n in numbers))
        self.assertRegex(self.bridge.text(link, 'gp')[0], r'^MCU:\s+-?\d')
        self.assertRegex(self.bridge.text(link, 'P')[0], r'^Voltage: \d\.\d\d V')
        self.assertEqual(self.bridge.text(link, 'gP'), [])
        self.assertTrue(link.streaming)

    def test_turning_left_makes_yaw_positive(self):
        self.bridge.reset()
        link = sim_bridge.Link()
        self.bridge.text(link, 'kvtL')
        time.sleep(2.5)
        yaw = float(self.bridge.text(link, 'gp')[0].split()[4])
        self.bridge.text(link, 'kbalance')
        self.assertGreater(yaw, 5., f'yaw {yaw}')
        self.bridge.reset()

    def test_binary_pose_moves_a_joint(self):
        self.bridge.reset()
        link = sim_bridge.Link()
        before = self.bridge.joints_line().split('\r\n')[2]
        self.bridge.binary(link, b'I' + bytes([8, 40 & 255]) + b'~')
        time.sleep(.6)
        after = self.bridge.joints_line().split('\r\n')[2]
        self.assertNotEqual(before, after)
        self.bridge.reset()

    def test_fake_xiao_speaks_the_sscma_subset(self):
        server = sim_bridge.start_xiao(self.bridge, '127.0.0.1', 0, fps=8.)
        try:
            conn = socket.create_connection(server.server_address, timeout=2)
            conn.settimeout(.5)
            with conn:
                at(conn, 'AT+BREAK')
                at(conn, 'AT+NAME?')
                name = read_lines(conn, lambda m: m['type'] == 0 and m['name'] == 'NAME?')
                self.assertEqual(name['code'], 0)
                at(conn, 'AT+VER?')
                self.assertIn('software', read_lines(conn, lambda m: m['name'] == 'VER?')['data'])
                at(conn, 'AT+SENSOR=1,1,0')
                self.assertEqual(read_lines(conn, lambda m: m['name'] == 'SENSOR')['code'], 0)
                at(conn, 'AT+SAMPLE=-1')
                self.assertEqual(read_lines(conn, lambda m: m['name'] == 'SAMPLE' and m['type'] == 0)['code'], 0)
                sample = read_lines(conn, lambda m: m['type'] == 1 and m['name'] == 'SAMPLE')
                jpeg = base64.b64decode(sample['data']['image'])
                self.assertEqual(jpeg[:2], b'\xff\xd8')
                self.assertEqual(sample['data']['resolution'], [320, 240])
                distance = read_lines(conn, lambda m: m['type'] == 1 and m['name'] == 'DISTANCE')
                self.assertIn('cm', distance['data'])
        finally:
            server.stop()

    def test_websocket_robot_endpoint(self):
        from starlette.testclient import TestClient
        app = sim_bridge.create_app(self.bridge, allowed_hosts=('testserver',))
        client = TestClient(app)
        self.assertIn('position', client.get('/status').json())
        self.assertEqual(client.get('/snapshot.jpg').content[:2], b'\xff\xd8')
        with client.websocket_connect('/ws', headers={'origin': 'http://127.0.0.1:8790'}) as ws:
            ws.send_text('P')
            self.assertTrue(ws.receive_text().startswith('Voltage:'))
            ws.send_text('gp')
            self.assertTrue(ws.receive_text().startswith('MCU:'))
            ws.send_bytes(b'I' + bytes([8, 10]) + b'~')
            ws.send_text('j')
            self.assertTrue(ws.receive_text().startswith('='))
        with self.assertRaises(Exception):
            with client.websocket_connect('/ws', headers={'origin': 'http://evil.example'}):
                pass


if __name__ == '__main__':
    unittest.main()
