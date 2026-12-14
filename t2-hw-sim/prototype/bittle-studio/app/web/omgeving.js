// The 3D surroundings round the twin: camera photos given the shape the ToF measures (docs/3d-omgeving.md).
//
// A photo becomes a grid of points. Each point lies along its own viewing ray (pinhole camera, field of view from the
// settings) as far as the ToF says there: inside the ToF's square the depth comes from its 8x8 grid (between zone
// centres), outside it from the nearest edge zone. Where a ray reaches the floor first, the point lies on the floor, so
// the bottom of a photo folds onto the floor and the rest stands up. Zones without a measurement get their neighbours'
// depth; a photo without any grid stands faded at 1 m.
//
// Where the camera is: on the head. The neck turns about an axis 4.8 cm ahead of the body's centre that leans 30°
// forward (Petoi's model), so a neck angle of 90° looks about 74° sideways and a little up (neckView). The twin stands
// at the origin facing +y with z up; its body does not turn (a neck scan turns only the head).
import * as THREE from 'three';
import { filled, depthAt, tofRegion } from './depth.js';

const NECK_PIVOT = 0.048, AXIS_TILT = 30 * Math.PI / 180, RAD = Math.PI / 180;
const SEGMENTS = 24, FLOOR = 0.002, UNKNOWN = 1.0;

/** {yaw left, pitch up} in degrees of a camera on the head with the neck at `neck` degrees. */
export function neckView(neck) {
  const t = neck * RAD, a = AXIS_TILT;
  const forward = Math.sin(a) ** 2 + Math.cos(t) * Math.cos(a) ** 2, left = Math.sin(t) * Math.cos(a);
  const up = Math.sin(a) * Math.cos(a) * (1 - Math.cos(t));
  return { yaw: Math.atan2(left, forward) / RAD, pitch: Math.asin(Math.max(-1, Math.min(1, up))) / RAD };
}

/** The camera in the twin's frame: eye position, view heading (rad, counter-clockwise from +x) and tilt down (rad). */
function cameraPose(settings, neck) {
  const { yaw, pitch } = neckView(neck || 0), heading = (90 + yaw) * RAD, cam = settings.camera;
  const eye = new THREE.Vector3(0, NECK_PIVOT, cam.height).add(new THREE.Vector3(Math.cos(heading), Math.sin(heading), 0).multiplyScalar(cam.forward - NECK_PIVOT));
  return { eye, heading, tilt: (cam.tilt - pitch) * RAD };
}

/**
 * One photo as a 3D surface. rows: the ToF grid as it lies in the picture (orient()), metres, or null.
 * slice [left, right]: degrees either side of the view the photo shows (neighbouring photos join), or null = all of it.
 */
function surface({ settings, neck, rows, texture, aspect, slice = null, opacity = 1 }) {
  const { eye, heading, tilt } = cameraPose(settings, neck);
  const forward = new THREE.Vector3(Math.cos(tilt) * Math.cos(heading), Math.cos(tilt) * Math.sin(heading), -Math.sin(tilt));
  const right = new THREE.Vector3(Math.sin(heading), -Math.cos(heading), 0);
  const up = new THREE.Vector3(Math.sin(tilt) * Math.cos(heading), Math.sin(tilt) * Math.sin(heading), Math.cos(tilt));
  const tanH = Math.tan(settings.camera.hfov * RAD / 2), tanV = tanH / aspect;
  const full = filled(rows), region = tofRegion(settings, aspect);
  const u0 = slice ? Math.max(0, .5 - Math.tan(slice[0] * RAD) / (2 * tanH)) : 0, u1 = slice ? Math.min(1, .5 + Math.tan(slice[1] * RAD) / (2 * tanH)) : 1;
  const positions = [], uvs = [], index = [];
  for (let j = 0; j <= SEGMENTS; j++) {
    const v = j / SEGMENTS;
    for (let i = 0; i <= SEGMENTS; i++) {
      const u = u0 + (u1 - u0) * i / SEGMENTS;
      const depth = full ? depthAt(full, (u - region.x) / region.w, (v - region.y) / region.h) : UNKNOWN;
      const ray = forward.clone().addScaledVector(right, (u - .5) * 2 * tanH).addScaledVector(up, (.5 - v) * 2 * tanV);
      let point = eye.clone().addScaledVector(ray, depth);
      if (point.z < FLOOR && ray.z < 0) point = eye.clone().addScaledVector(ray, (eye.z - FLOOR) / -ray.z);
      positions.push(point.x, point.y, point.z);
      uvs.push(u, 1 - v);
    }
  }
  for (let j = 0; j < SEGMENTS; j++) for (let i = 0; i < SEGMENTS; i++) {
    const a = j * (SEGMENTS + 1) + i, b = a + 1, c = a + SEGMENTS + 1, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const faded = !full || opacity < 1;
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide, transparent: faded, opacity: full ? opacity : .45, depthWrite: !faded }));
}

/** Each photo of a scan shows its own slice: halfway to the photos either side (plus 1°), at most its half field of view. */
function slices(yaws, hfov) {
  const order = yaws.map((yaw, i) => [yaw, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(yaws.length);
  order.forEach(([yaw, i], k) => {
    const left = k < order.length - 1 ? (order[k + 1][0] - yaw) / 2 + 1 : hfov / 2;
    const right = k > 0 ? (yaw - order[k - 1][0]) / 2 + 1 : hfov / 2;
    out[i] = [Math.min(hfov / 2, left), Math.min(hfov / 2, right)];
  });
  return out;
}

export function createOmgeving(twin) {
  const group = new THREE.Group();
  group.name = 'omgeving';
  twin.add(group);
  const scanGroup = new THREE.Group(), liveGroup = new THREE.Group();
  group.add(scanGroup, liveGroup);
  const loader = new THREE.TextureLoader();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const liveTexture = new THREE.CanvasTexture(canvas);
  liveTexture.colorSpace = THREE.SRGBColorSpace;
  let liveOn = true;

  const dispose = parent => { for (const child of [...parent.children]) { parent.remove(child); child.geometry?.dispose(); if (child.material?.map !== liveTexture) child.material?.map?.dispose(); child.material?.dispose(); } };

  return {
    /** What the camera sees now, in the shape the ToF measures now, at neck angle `neck`. */
    setLive({ image, rows, settings, neck = 0 }) {
      dispose(liveGroup);
      if (!liveOn || !settings || (!image && !rows)) { twin.invalidate(); return; }
      if (image) { canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height); liveTexture.needsUpdate = true; }
      const aspect = image ? image.naturalWidth / image.naturalHeight : 1;
      liveGroup.add(surface({ settings, neck, rows, texture: image ? liveTexture : null, aspect, opacity: image ? 1 : .6 }));
      twin.invalidate();
    },
    showLive(on) { liveOn = on; if (!on) { dispose(liveGroup); twin.invalidate(); } },

    /** A scan: every stop of the neck as its slice of photo, shaped by its own grid. `orientRows` lays a raw grid right. */
    showScan(scan, orientRows) {
      dispose(scanGroup);
      if (!scan) { twin.invalidate(); return; }
      const settings = scan.settings, steps = scan.steps.filter(step => step.photo);
      const parts = slices(steps.map(step => neckView(step.neck).yaw), settings.camera.hfov);
      steps.forEach((step, k) => {
        const texture = loader.load(`/api/scans/${scan.id}/files/${step.photo}`, () => twin.invalidate());
        texture.colorSpace = THREE.SRGBColorSpace;
        scanGroup.add(surface({ settings, neck: step.neck, rows: orientRows(step.depth, settings), texture, aspect: 1, slice: parts[k] }));
      });
      twin.invalidate();
    },
    get count() { return scanGroup.children.length; },
  };
}
