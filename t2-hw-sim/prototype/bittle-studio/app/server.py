"""Bittle Studio: the server behind the one page (app/web/index.html).

Run: python app/server.py [--port 8800] [--lan]   (or "Start Bittle Studio.cmd")
--lan lets teammates on the same network open the page to watch; only this computer can change anything.

What it does (see CLAUDE.md for the map of the project):
- serves the page (/web), the 3D model of the robot (/models) and three.js (/web/vendor);
- keeps the walking patterns ("gangen") as JSON files in data/gangen/ (/api/gangen);
- reads the camera-XIAO (Grove Vision AI V2 camera + VL53L5CX 8x8 ToF) over USB or wifi (/api/camera/...).
The robot itself (Bittle X, BiBoard) is not connected here: the page talks to it over Bluetooth or USB.
"""
import argparse
import ipaddress
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from studio import camera as vision
from studio.gangen import Gangen
from studio.instellingen import Instellingen
from studio.scans import Scans

APP = Path(__file__).resolve().parent
ROOT = APP.parent
PORT = 8800

camera = vision.VisionCamera()
gangen = Gangen(ROOT / 'data' / 'gangen')
instellingen = Instellingen(ROOT / 'data' / 'instellingen.json')
scans = Scans(ROOT / 'data' / 'scans')


@asynccontextmanager
async def lifespan(app):
    yield
    camera.disconnect()


app = FastAPI(title='Bittle Studio', lifespan=lifespan)


def local(host):
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return host in ('localhost', 'testclient')


@app.middleware('http')
async def guard(request: Request, call_next):
    # Viewers on the network may look; only this computer may change gaits or the camera connection.
    if request.method not in ('GET', 'HEAD') and not local(request.client.host if request.client else ''):
        return JSONResponse({'detail': 'Alleen de computer waarop Bittle Studio draait, kan iets wijzigen'}, 403)
    try:
        response = await call_next(request)
    except ValueError as error:
        return JSONResponse({'detail': str(error)}, 400)
    except KeyError as error:
        return JSONResponse({'detail': f'Niet gevonden: {error.args[0] if error.args else ""}'}, 404)
    if request.url.path == '/' or request.url.path.startswith('/web/'):
        response.headers['Cache-Control'] = 'no-cache'
    return response


@app.get('/')
def index():
    return FileResponse(APP / 'web' / 'index.html')


@app.get('/api/info')
def info(request: Request):
    return {'name': 'Bittle Studio', 'can_edit': local(request.client.host if request.client else ''),
            'model': '/models/bittle/legs/bittle-try2.urdf'}


# Walking patterns (data/gangen/*.json, format: docs/gangen.md)

@app.get('/api/gangen')
def gang_list():
    return gangen.list()


@app.get('/api/gangen/{gang_id}')
def gang_get(gang_id: str):
    return gangen.get(gang_id)


@app.put('/api/gangen/{gang_id}')
def gang_put(gang_id: str, body: dict):
    return gangen.put(gang_id, body)


@app.delete('/api/gangen/{gang_id}')
def gang_delete(gang_id: str):
    gangen.delete(gang_id)
    return {'deleted': gang_id}


# Camera-XIAO (docs/camera-en-tof.md): USB serial port, or 'wifi://host' over the XIAO's wifi

@app.get('/api/camera/ports')
def camera_ports():
    return vision.ports()


@app.get('/api/camera/status')
def camera_status():
    return camera.status()


@app.get('/api/camera/depth')
def camera_depth():
    """The newest 8x8 grid of the ToF sensor (millimetres, status per zone), or {} while none comes in."""
    return camera.latest_depth() or {}


@app.post('/api/camera/connect')
def camera_connect(body: dict):
    port = str(body.get('port') or '')
    if not port:
        raise ValueError('Kies de poort van de camera')
    camera.connect(port, str(body.get('resolution', '240')))
    return camera.status()


@app.post('/api/camera/disconnect')
def camera_disconnect():
    camera.disconnect()
    return camera.status()


@app.get('/api/camera/frame.jpg')
def camera_frame():
    jpeg, number = camera.latest()
    if jpeg is None:
        raise KeyError('nog geen camerabeeld')
    return Response(jpeg, media_type='image/jpeg', headers={'Cache-Control': 'no-store', 'X-Frame': str(number)})


@app.get('/api/camera/stream')
def camera_stream():
    """Motion JPEG: an <img> shows it as live video. Ends when the camera is disconnected."""
    def frames():
        number = 0
        while camera.port:
            jpeg, number = camera.wait_frame(number, 2.)
            if jpeg is not None:
                yield b'--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + str(len(jpeg)).encode() + b'\r\n\r\n'
                yield jpeg + b'\r\n'
    return StreamingResponse(frames(), media_type='multipart/x-mixed-replace; boundary=frame',
                             headers={'Cache-Control': 'no-store'})


# Settings of the camera on the head and the ToF grid (docs/3d-omgeving.md)

@app.get('/api/instellingen')
def settings_get():
    return instellingen.get()


@app.put('/api/instellingen')
def settings_put(body: dict):
    return instellingen.put(body)


# Neck scans (docs/3d-omgeving.md): the page turns the neck, the server keeps a photo and a ToF grid per stop

@app.get('/api/scans')
def scan_list():
    return scans.list()


@app.post('/api/scans')
def scan_create(body: dict):
    return scans.create(instellingen.get(), body.get('name', ''))


@app.get('/api/scans/{scan_id}')
def scan_get(scan_id: str):
    return scans.load(scan_id)


@app.post('/api/scans/{scan_id}/step')
def scan_step(scan_id: str, body: dict):
    """One stop of the neck, taken once the head stands still: the second new camera frame (the first one may have
    been taken while the head still moved) and the first ToF grid after this request."""
    start = time.monotonic()
    jpeg = None
    if camera.status()['state'] == 'streaming':
        _, number = camera.latest()
        jpeg, number = camera.wait_frame(number, 2.)
        if jpeg:
            jpeg = camera.wait_frame(number, 2.)[0] or jpeg
    depth = camera.depth_after(start) if camera.port else None
    return scans.step(scan_id, body.get('neck'), jpeg, depth)


@app.get('/api/scans/{scan_id}/files/{name}')
def scan_file(scan_id: str, name: str):
    return FileResponse(scans.file(scan_id, name), headers={'Cache-Control': 'no-cache'})


@app.delete('/api/scans/{scan_id}')
def scan_delete(scan_id: str):
    scans.delete(scan_id)
    return {'deleted': scan_id}


app.mount('/web', StaticFiles(directory=APP / 'web'), name='web')
app.mount('/models', StaticFiles(directory=ROOT / 'robot-models'), name='models')


def main():
    parser = argparse.ArgumentParser(description='Bittle Studio')
    parser.add_argument('--port', type=int, default=PORT)
    parser.add_argument('--lan', action='store_true', help='let computers on this network open the page (view only)')
    args = parser.parse_args()
    import uvicorn
    uvicorn.run(app, host='0.0.0.0' if args.lan else '127.0.0.1', port=args.port)


if __name__ == '__main__':
    main()
