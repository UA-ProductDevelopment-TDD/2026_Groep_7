"""Simulation bridge: lets the Bittle Platform talk to the PyBullet Coop simulator as if it were a real robot.

It runs as its own process with its own CoopSession (no coop_server needed) and offers two endpoints:

  * a fake XIAO camera board on TCP 127.0.0.1:3333 that speaks the Seeed SSCMA AT subset the platform's camera client
    uses (AT+BREAK, NAME?, VER?, INFO?, SENSOR, SAMPLE/INVOKE) and streams the simulated head camera as JPEG SAMPLE
    events plus DISTANCE lines from the simulated ToF sensor (metres in the sim, centimetres on the wire);
  * a robot endpoint on 127.0.0.1:8791: WebSocket /ws takes Petoi text commands (text frames) and binary I poses
    (binary frames) and answers like the firmware (j, gp, gP, P, gb, gB, z). Plus GET /status, GET /snapshot.jpg and
    POST /reset.

Sim conventions (NOT measured on a real robot):
  * Marker files: [{id, x, y, yaw, size_m, height_m, label}] as in the platform map. x, y in simulator metres, yaw in
    DEGREES = the direction the marker face looks (counter-clockwise from +x), size_m = side of the black square,
    height_m = centre above the ground. Each marker is a thin textured box with a white border of one cell.
  * IMU reply (gp / gP): "MCU: ax ay az yaw pitch roll". ax ay az in g (az about 1.0 standing still), angles in degrees.
    yaw is relative to the heading at connect/reset, LEFT TURN POSITIVE (counter-clockwise). The real firmware's sign
    is [ONBEKEND]; so are the real pitch/roll signs.
  * P reply: "Voltage: x V" from the sim battery state of charge on a linear 6.4-8.4 V scale (a sim convention; the real
    discharge curve is [ONBEKEND]).
Run: python app/sim_bridge.py --scenario markers-poc
"""
import argparse
import asyncio
import base64
import json
import math
import re
import socket
import socketserver
import sys
import tempfile
import threading
import time
from pathlib import Path

import numpy as np
import pybullet as p

import skills
from coop import config
from coop.session import CoopSession

ROBOT_PORT = 8791
CAMERA_PORT = 3333
DEFAULT_ORIGINS = ('http://127.0.0.1:8790', 'http://localhost:8790')
MARKER_CELLS = 6        # a DICT_4X4_50 marker is 4x4 bits plus a black border of one cell
MARKER_MARGIN = 1       # cells of white around it
MARKER_THICKNESS = .004
VOLT_EMPTY, VOLT_FULL = 6.4, 8.4
POSE_SECONDS = .05      # an I pose is a target the servos reach in this time
IMU_STREAM_HZ = 5.


# Markers

def load_markers(path):
    """Validated marker list from a JSON list or from a platform map file (its 'markers')."""
    from bittle_platform.storage import validate_markers
    raw = json.loads(Path(path).read_text(encoding='utf-8'))
    return validate_markers(raw.get('markers') if isinstance(raw, dict) else raw)


def marker_image(marker_id, cell=32):
    """Grey image of an ArUco DICT_4X4_50 marker with a white border of one cell."""
    import cv2
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    core = cv2.aruco.generateImageMarker(dictionary, int(marker_id), MARKER_CELLS * cell)
    return cv2.copyMakeBorder(core, cell * MARKER_MARGIN, cell * MARKER_MARGIN, cell * MARKER_MARGIN,
                              cell * MARKER_MARGIN, cv2.BORDER_CONSTANT, value=255)


def write_plate_obj(file):
    """Unit box (half extent 0.5) whose six faces each carry the whole texture; Bullet's own box UVs do not."""
    faces = [((1, 0, 0), (0, 1, 0), (0, 0, 1)), ((-1, 0, 0), (0, -1, 0), (0, 0, 1)), ((0, 1, 0), (-1, 0, 0), (0, 0, 1)),
             ((0, -1, 0), (1, 0, 0), (0, 0, 1)), ((0, 0, 1), (0, 1, 0), (-1, 0, 0)), ((0, 0, -1), (0, 1, 0), (1, 0, 0))]
    lines = ['vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1']
    for n, r, u in faces:
        lines.append('vn %d %d %d' % n)
    index = 0
    for i, (n, r, u) in enumerate(faces):
        for sr, su in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            v = [n[k] * .5 + r[k] * .5 * sr + u[k] * .5 * su for k in range(3)]
            lines.append('v %g %g %g' % tuple(v))
    for i in range(6):
        b = i * 4
        lines.append('f ' + ' '.join(f'{b + k + 1}/{k + 1}/{i + 1}' for k in range(4)))
    Path(file).write_text('\n'.join(lines) + '\n')


def add_markers(session, markers, folder):
    """Add each marker as a thin textured static box (visible to camera and ToF). Returns [(marker, body id)]."""
    import cv2
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    c, added = session.client, []
    write_plate_obj(folder / 'plate.obj')
    with session.lock:
        for marker in markers:
            file = folder / f"marker-{marker['id']}.png"
            cv2.imwrite(str(file), cv2.cvtColor(marker_image(marker['id']), cv2.COLOR_GRAY2BGR))  # 3 channels: Bullet reads RGB
            texture = p.loadTexture(str(file), physicsClientId=c)
            full = marker['size_m'] * (MARKER_CELLS + 2 * MARKER_MARGIN) / MARKER_CELLS
            half = [MARKER_THICKNESS / 2, full / 2, full / 2]  # local +x is the face normal
            quaternion = p.getQuaternionFromEuler([0, 0, math.radians(marker['yaw'])])
            z = session.world.height_at(marker['x'], marker['y']) + marker['height_m']
            shape = p.createCollisionShape(p.GEOM_BOX, halfExtents=half, physicsClientId=c)
            visual = p.createVisualShape(p.GEOM_MESH, fileName=str(folder / 'plate.obj'), meshScale=[h * 2 for h in half],
                                         rgbaColor=[1, 1, 1, 1], physicsClientId=c)
            body = p.createMultiBody(0, shape, visual, [marker['x'], marker['y'], z], quaternion, physicsClientId=c)
            p.changeVisualShape(body, -1, textureUniqueId=texture, rgbaColor=[1, 1, 1, 1], physicsClientId=c)
            added.append((marker, body))
    return added


# The simulated robot

def wrap180(value):
    return (value + 180.) % 360. - 180.


def encode_jpeg(rgb, quality=80):
    try:
        import cv2
        ok, buffer = cv2.imencode('.jpg', np.ascontiguousarray(rgb[:, :, ::-1]), [cv2.IMWRITE_JPEG_QUALITY, quality])
        if ok:
            return buffer.tobytes()
    except ImportError:
        pass
    import io
    from PIL import Image
    out = io.BytesIO()
    Image.fromarray(rgb).save(out, 'JPEG', quality=quality)
    return out.getvalue()


def resolve_scenario(name):
    """A scenario by file path, or by name in coop-scenarios/."""
    path = Path(name)
    if path.suffix.lower() == '.json' and path.is_file():
        return path, json.loads(path.read_text(encoding='utf-8'))
    path = config.scenario_path(name)
    if not path.is_file():
        raise SystemExit(f'Scenario not found: {name}')
    return path, json.loads(path.read_text(encoding='utf-8'))


def default_markers_file(scenario_path):
    for folder in (scenario_path.parent / 'markers', scenario_path.parent):
        candidate = folder / (scenario_path.stem + '.markers.json')
        if candidate.is_file():
            return candidate
    return None


class SimBridge:
    """A CoopSession plus everything the platform asks of a robot and a camera board."""

    def __init__(self, scenario, markers=(), width=320, height=240, hfov=53., camera_sensor='head-cam',
                 tof_sensor='tof-front', quality=80, texture_folder=None):
        scenario = config.validate(scenario)
        vfov = math.degrees(2 * math.atan(math.tan(math.radians(hfov) / 2) * height / width))
        cameras = [s for s in scenario['sensors'] if s['id'] == camera_sensor and s['type'] == 'camera']
        if not cameras:
            raise ValueError(f'The scenario has no camera sensor "{camera_sensor}"')
        cameras[0].update(width=width, height=height, fov=round(vfov, 3), rate=.5)  # frames are rendered on demand
        self.camera_sensor, self.tof_sensor, self.quality = camera_sensor, tof_sensor, quality
        self.width, self.height, self.hfov = width, height, hfov
        self.session = CoopSession(scenario)
        self.session.set_running(True)
        self.worker = threading.Thread(target=self.session.worker, daemon=True)
        self.worker.start()
        self._tmp = None if texture_folder else tempfile.TemporaryDirectory(prefix='bittle-sim-markers-')
        self.markers = add_markers(self.session, markers, texture_folder or self._tmp.name) if markers else []
        self.random_mind = True
        self._frames, self._wanted, self._fps = None, 0., 6.
        self._frame_lock, self._frame_number, self._frame_jpeg = threading.Lock(), 0, b''
        self.yaw0 = self._heading()
        self.notes = []

    def close(self):
        self.session.close()
        if self._tmp:
            self._tmp.cleanup()

    # Sensors

    def _heading(self):
        with self.session.lock:
            return self.session.robot.body_state(self.session.world.height_at)['heading']

    def reset(self):
        with self.session.lock:
            self.session.reset()
            self.session.set_running(True)
            self.yaw0 = self._heading()

    def frame(self):
        """(JPEG bytes, (width, height)) of the head camera as seen right now."""
        with self.session.lock:
            camera = self.session.camera(self.camera_sensor)
            shot = camera.develop(camera.capture())
        return encode_jpeg(shot['rgb'], self.quality), (self.width, self.height)

    def newest_frame(self, fps):
        """(frame number, JPEG) of the newest rendered frame. A background thread renders (at most `fps` per second,
        and only while someone asks), so a slow render (~0.3 s at 320x240) never holds up the distance readings."""
        self._wanted = time.monotonic()
        if self._frames is None or not self._frames.is_alive():
            self._fps = fps
            self._frames = threading.Thread(target=self._render_loop, daemon=True)
            self._frames.start()
        with self._frame_lock:
            return self._frame_number, self._frame_jpeg

    def _render_loop(self):
        while not self.session.closed and time.monotonic() - self._wanted < 3.:
            started = time.monotonic()
            try:
                jpeg = self.frame()[0]
            except Exception:  # the session was closed under us
                return
            with self._frame_lock:
                self._frame_number, self._frame_jpeg = self._frame_number + 1, jpeg
            time.sleep(max(0., 1 / self._fps - (time.monotonic() - started)))

    def distance_cm(self):
        sensor = self.session.sensors.sensors.get(self.tof_sensor) if self.session.sensors else None
        metres = sensor.reading.get('distance') if sensor and sensor.reading else None
        return None if metres is None else round(metres * 100, 1)

    def imu_line(self):
        with self.session.lock:
            body = self.session.robot.body_state(self.session.world.height_at)
            imu = next((s.reading for s in self.session.sensors.sensors.values() if s.type == 'imu'), None)
        ax, ay, az = [v / 9.81 for v in (imu or {}).get('linear_acceleration', (0., 0., 9.81))]
        yaw = wrap180(body['heading'] - self.yaw0)
        return (f'MCU: {ax:6.2f}{ay:7.2f}{az:7.2f}{yaw:8.1f}{body["pitch"]:8.1f}{body["roll"]:8.1f}\r\n')

    def voltage_line(self):
        charge = self.session.battery.state_of_charge()
        return f'Voltage: {VOLT_EMPTY + (VOLT_FULL - VOLT_EMPTY) * charge:.2f} V\r\n'

    def joints_line(self):
        """Firmware j report: '=', the servo numbers and the 16 servo angles (joint angle * sign + offset)."""
        servo = [0] * 16
        with self.session.lock:
            robot = self.session.robot
            for joint in robot.joints:
                m = robot.mapping.get(joint['name'], {})
                number = m.get('servo')
                if isinstance(number, int) and 0 <= number < 16:
                    degrees = math.degrees(p.getJointState(robot.robot, joint['id'], physicsClientId=robot.client)[0])
                    servo[number] = int(round(degrees * m.get('sign', 1) + float(m.get('offset', 0))))
        return '=\r\n' + '\t'.join(map(str, range(16))) + '\t\r\n' + ',\t'.join(map(str, servo)) + ',\t\r\n'

    def status(self):
        with self.session.lock:
            body = self.session.robot.body_state(self.session.world.height_at)
            return {'scenario': self.session.scenario['name'], 'time': round(self.session.time, 2),
                    'running': self.session.running, 'camera': {'width': self.width, 'height': self.height,
                                                                'hfov': self.hfov},
                    'position': [round(v, 3) for v in body['position'][:2]], 'heading': round(body['heading'], 1),
                    'fallen': body['fallen'], 'distance_cm': self.distance_cm(),
                    'markers': [{'id': m['id'], 'label': m['label']} for m, _ in self.markers]}

    # Commands

    def play(self, plan):
        with self.session.lock:
            self.session._manual()
            self.session.robot.play_skill(plan)
            if not self.session.running:
                self.session.set_running(True)

    def text(self, link, text):
        """Handle one Petoi text command; returns the reply strings, like the firmware's serial output."""
        command = text.strip()
        if not command:
            return []
        if command == 'j':
            return [self.joints_line()]
        if command == 'gp':
            return [self.imu_line()]
        if command == 'gP':
            link.streaming = not link.streaming
            return []
        if command == 'P':
            return [self.voltage_line()]
        if command in ('gb', 'gB'):
            return [f'[sim] {command} ok\r\n']
        if command == 'z':
            self.random_mind = not self.random_mind
            return ['Z\r\n' if self.random_mind else 'z\r\n']
        if command[0] in 'kdmi':
            plan = skills.plan(command, self.session.robot.mapping)
            if plan is None:
                return [f'[sim] command without effect in the simulator: {command}\r\n']
            self.play(plan)
            return []
        return []  # f, fp, :, T, ... : accepted, nothing to simulate

    def binary(self, link, data):
        """Binary frames: 'I' + (servo, signed angle) pairs + '~', or a 'K' skill upload (not simulated)."""
        data = bytes(data)
        if data[:1] == b'I' and data[-1:] == b'~':
            body = data[1:-1]
            if len(body) % 2:
                return ['[sim] bad I pose length\r\n']
            angles = {body[i]: int.from_bytes(body[i + 1:i + 2], 'big', signed=True) for i in range(0, len(body), 2)}
            pose = skills._pose(angles, skills._servo_map(self.session.robot.mapping))
            if pose:
                self.play({'name': 'I', 'segments': [(POSE_SECONDS, pose)], 'loop_from': None})
            return []
        if data[:1] == b'K':
            return ['[sim] K skill uploads are not simulated: use streamed playback\r\n']
        return self.text(link, data.decode('ascii', 'replace'))


class Link:
    """State of one robot connection."""

    def __init__(self):
        self.streaming = False


# Robot endpoint

def create_app(bridge, origins=DEFAULT_ORIGINS, allowed_hosts=('127.0.0.1', 'localhost', '[::1]')):
    from fastapi import FastAPI, WebSocket
    from fastapi.concurrency import run_in_threadpool
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import Response
    from starlette.middleware.trustedhost import TrustedHostMiddleware
    from starlette.websockets import WebSocketDisconnect

    app = FastAPI(title='Bittle simulation bridge')
    app.add_middleware(CORSMiddleware, allow_origins=list(origins), allow_methods=['*'], allow_headers=['*'])
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(allowed_hosts))

    @app.get('/status')
    def status():
        return bridge.status()

    @app.post('/reset')
    def reset():
        bridge.reset()
        return bridge.status()

    @app.get('/snapshot.jpg')
    def snapshot():
        return Response(bridge.frame()[0], media_type='image/jpeg')

    @app.websocket('/ws')
    async def robot(socket_: WebSocket):
        origin = socket_.headers.get('origin')
        if origin is not None and origin not in origins:
            await socket_.close(code=1008)
            return
        await socket_.accept()
        link = Link()

        async def stream():
            while True:
                await asyncio.sleep(1 / IMU_STREAM_HZ)
                if link.streaming:
                    await socket_.send_text(await run_in_threadpool(bridge.imu_line))

        task = asyncio.create_task(stream())
        try:
            while True:
                message = await socket_.receive()
                if message['type'] == 'websocket.disconnect':
                    break
                if message.get('bytes') is not None:
                    replies = await run_in_threadpool(bridge.binary, link, message['bytes'])
                elif message.get('text') is not None:
                    replies = await run_in_threadpool(bridge.text, link, message['text'])
                else:
                    continue
                for reply in replies:
                    await socket_.send_text(reply)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            task.cancel()

    return app


# Fake XIAO camera board

def line(kind, name, data, code=0):
    return (json.dumps({'type': kind, 'name': name, 'code': code, 'data': data}, separators=(',', ':')) + '\n').encode()


class XiaoHandler(socketserver.BaseRequestHandler):
    """One platform connection: AT commands in (CR separated), JSON lines out."""

    def handle(self):
        bridge, fps = self.server.bridge, self.server.fps
        conn = self.request
        conn.settimeout(.02)
        buffer, streaming = b'', False
        next_distance, last_frame = 0., 0
        while not self.server.stopping:
            try:
                data = conn.recv(4096)
                if not data:
                    return
                buffer += data
            except socket.timeout:
                pass
            except OSError:
                return
            try:
                while b'\r' in buffer or b'\n' in buffer:
                    cut = min(i for i in (buffer.find(b'\r'), buffer.find(b'\n')) if i >= 0)
                    command, buffer = buffer[:cut].decode('ascii', 'replace').strip(), buffer[cut + 1:]
                    if command:
                        reply, streaming = self.answer(command, streaming)
                        if reply:
                            conn.sendall(reply)
                now = time.monotonic()
                if now >= next_distance:
                    next_distance = now + .1
                    conn.sendall(line(1, 'DISTANCE', {'cm': bridge.distance_cm(), 'sensor': 'sim-tof'}))
                if streaming:
                    number, jpeg = bridge.newest_frame(fps)
                    if number != last_frame and jpeg:
                        last_frame = number
                        conn.sendall(line(1, 'SAMPLE', {'image': base64.b64encode(jpeg).decode(),
                                                        'resolution': [bridge.width, bridge.height], 'boxes': []}))
            except OSError:
                return

    def answer(self, command, streaming):
        upper = command.upper()
        if not upper.startswith('AT+'):
            return b'', streaming
        name = command[3:].split('=')[0]
        key = name.upper()
        if key == 'BREAK':
            return line(0, name, 0), False
        if key == 'NAME?':
            return line(0, name, 'Bittle simulation camera'), streaming
        if key == 'VER?':
            return line(0, name, {'software': 'sim-bridge', 'hardware': 'simulation', 'at_api': 'v0'}), streaming
        if key == 'INFO?':
            return line(0, name, {'info': ''}), streaming
        if key == 'SENSOR':
            return line(0, name, 0), streaming
        if key in ('SAMPLE', 'INVOKE'):
            return line(0, name, 0), True
        return line(4, name, 0), streaming


class XiaoServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address, bridge, fps):
        super().__init__(address, XiaoHandler)
        self.bridge, self.fps, self.stopping = bridge, fps, False

    def stop(self):
        self.stopping = True
        self.shutdown()
        self.server_close()


def start_xiao(bridge, host='127.0.0.1', port=CAMERA_PORT, fps=6.):
    server = XiaoServer((host, port), bridge, fps)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def main(argv=None):
    parser = argparse.ArgumentParser(description='Bittle simulation bridge (fake XIAO camera + robot WebSocket)')
    parser.add_argument('--scenario', default='default', help='name in coop-scenarios/ or a path to a scenario .json')
    parser.add_argument('--width', type=int, default=320)
    parser.add_argument('--height', type=int, default=240)
    parser.add_argument('--hfov', type=float, default=53., help='horizontal field of view in degrees (platform default 53)')
    parser.add_argument('--fps', type=float, default=6., help='target camera frames per second')
    parser.add_argument('--markers', help='markers JSON (list, or a platform map file); default: <scenario>.markers.json')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--camera-port', type=int, default=CAMERA_PORT)
    parser.add_argument('--robot-port', type=int, default=ROBOT_PORT)
    parser.add_argument('--origin', action='append', help='extra allowed browser origin for the robot WebSocket')
    args = parser.parse_args(argv)
    path, scenario = resolve_scenario(args.scenario)
    marker_file = Path(args.markers) if args.markers else default_markers_file(path)
    markers = load_markers(marker_file) if marker_file else []
    bridge = SimBridge(scenario, markers, args.width, args.height, args.hfov)
    xiao = start_xiao(bridge, args.host, args.camera_port, args.fps)
    print(f'Sim camera (SSCMA AT) on {args.host}:{args.camera_port}  ->  platform camera port wifi://{args.host}:{args.camera_port}')
    print(f'Sim robot on ws://{args.host}:{args.robot_port}/ws   status: http://{args.host}:{args.robot_port}/status')
    print(f'Scenario "{bridge.session.scenario["name"]}", {len(markers)} markers ({marker_file}), '
          f'{args.width}x{args.height} px, horizontal FOV {args.hfov} deg. Ctrl+C stops.', flush=True)
    import uvicorn
    try:
        uvicorn.run(create_app(bridge, DEFAULT_ORIGINS + tuple(args.origin or ())), host=args.host,
                    port=args.robot_port, log_level='warning')
    finally:
        xiao.stop()
        bridge.close()


if __name__ == '__main__':
    sys.exit(main())

