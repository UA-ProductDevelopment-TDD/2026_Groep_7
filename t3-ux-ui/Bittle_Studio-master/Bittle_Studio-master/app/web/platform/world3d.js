// The mapped world in 3D: ground, fences, house, zones, dock and ArUco markers drawn from the platform map, with the
// twin robot standing at the platform's estimated pose (pose.js) and a ghost box at the simulator's true pose.
//
// AXES. The three.js scene IS the map frame: +x east, +y north, +z up, metres; map headings are degrees counter-
// clockwise from +x (so 90 = facing north). twin.js already uses z-up (camera.up = +z, URDF z-up); the Bittle URDF looks
// along its own +y, so the twin rotates the robot by (heading - 90) degrees about z. Nothing is mirrored or swapped.
// Map origin is the lower-left corner of the map: the ground covers x 0..size[0], y 0..size[1].
//
// The map reaches this module through setMap(map) (main.js calls it, see the report); static geometry is rebuilt only
// there. Pose updates only move the robot and the ghost. Scan photos (environment.js) live in the same frame.
import * as THREE from 'three';
import { getPose, onPose, getTruth, onTruth } from './pose.js';

const WALL_HEIGHT = .30, WALL_THICKNESS = .02, HOUSE_HEIGHT = .40, DOCK_HEIGHT = .10, OBSTACLE_HEIGHT = .15;
const radians = THREE.MathUtils.degToRad;
const DOOR = /deur|door/i;

const COLOURS = {
  ground: '#1e2c38', grid: '#2b4054', border: '#47627c', wall: '#c9d1d9', fence: '#c8a46a', house: '#8a4b3b', door: '#f0883e',
  coop: '#f0883e', obstacle: '#6e7681', zone: '#388bfd', dock: '#f5d90a',
};

function disposeTree(group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse(o => {
      o.geometry?.dispose();
      if (o.material) { o.material.map?.dispose(); o.material.dispose(); }
    });
  }
}

const solid = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: .8, metalness: 0, ...extra });

/** A box of w (along local x) by d (local y) by height, standing on the floor at map x, y and turned by angle degrees. */
function box(w, d, height, color, x, y, angle = 0, material = solid(color)) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, d, height), material);
  mesh.position.set(x, y, height / 2);
  mesh.rotation.z = radians(angle);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** A flat coloured patch lying just above the ground. */
function patch(w, d, color, x, y, angle, opacity, lift) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }));
  mesh.position.set(x, y, lift);
  mesh.rotation.z = radians(angle);
  mesh.renderOrder = 1;
  return mesh;
}

/** A wall along the line a-b (thin box, WALL_HEIGHT high). */
function wall(a, b, color, material) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < 1e-6) return null;
  return box(length, WALL_THICKNESS, WALL_HEIGHT, color, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI, material);
}

function textSprite(text, height = .09) {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(11,17,24,.9)'; ctx.strokeText(text, 128, 32);
  ctx.fillStyle = '#fff'; ctx.fillText(text, 128, 32);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  sprite.scale.set(height * 4, height, 1);
  sprite.renderOrder = 5;
  return sprite;
}

/** A marker square: black border, white field, the id in black. Facing yaw degrees (the direction its front looks), centre at height z. */
function markerSquare(id, size, x, y, z, yaw) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#fff'; ctx.fillRect(14, 14, 100, 100);
  ctx.fillStyle = '#000'; ctx.font = 'bold 64px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(id), 64, 68);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.PlaneGeometry(size, size);
  geometry.rotateX(Math.PI / 2);   // upright: the plane's up is +z, its normal -y ...
  geometry.rotateZ(Math.PI / 2);   // ... and turned so the normal (the front) is +x
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }));
  mesh.position.set(x + Math.cos(radians(yaw)) * .004, y + Math.sin(radians(yaw)) * .004, z);  // a hair off the wall
  mesh.rotation.z = radians(yaw);  // front now looks along heading `yaw`
  return mesh;
}

export function createWorld3d(twin) {
  const world = new THREE.Group();
  world.name = 'world';
  twin.add(world);
  const ghost = new THREE.Group();
  ghost.name = 'truth-ghost';
  ghost.visible = false;
  {
    // Bittle is about 0.2 m long and 0.1 m wide; long axis along local +x, a nose tick on the front.
    const material = new THREE.MeshBasicMaterial({ color: '#4de1ff', transparent: true, opacity: .35, depthWrite: false });
    const body = new THREE.Mesh(new THREE.BoxGeometry(.2, .1, .08), material);
    body.position.z = .06;
    const nose = new THREE.Mesh(new THREE.BoxGeometry(.06, .03, .03), new THREE.MeshBasicMaterial({ color: '#4de1ff' }));
    nose.position.set(.12, 0, .06);
    ghost.add(body, nose);
  }
  twin.add(ghost);

  let map = null, firstMap = true;

  // ---- robot and ghost follow pose.js
  function placeEstimate() {
    const pose = getPose();
    if (pose) twin.placeRobot(pose.x, pose.y, pose.heading);
    else if (map?.robot) twin.placeRobot(Number(map.robot.x), Number(map.robot.y), Number(map.robot.heading));
  }
  function placeGhost(truth) {
    ghost.visible = !!truth;
    if (truth) {
      ghost.position.set(truth.x, truth.y, 0);
      ghost.rotation.z = radians(truth.heading);   // box long axis is +x: heading 0 = +x needs no extra turn
    }
    twin.invalidate();
  }
  onPose(pose => twin.placeRobot(pose.x, pose.y, pose.heading));
  onTruth(placeGhost);
  placeGhost(getTruth());
  placeEstimate();

  // ---- the static world
  function build() {
    disposeTree(world);
    if (!map) { twin.showStage(true); twin.setBounds({ minX: -1.2, minY: -1.2, maxX: 1.2, maxY: 1.2 }); twin.invalidate(); return; }
    twin.showStage(false);
    const [width, height] = map.size || [10, 10];
    const xs = [], ys = [];
    const note = (x, y) => { if (Number.isFinite(x) && Number.isFinite(y)) { xs.push(x); ys.push(y); } };

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(width, height), solid(COLOURS.ground, { roughness: 1 }));
    ground.position.set(width / 2, height / 2, 0);
    ground.receiveShadow = true;
    world.add(ground);
    const lines = [];                                   // subtle grid: every metre, and the border
    for (let x = 0; x <= width + 1e-6; x += 1) lines.push(x, 0, .001, x, height, .001);
    for (let y = 0; y <= height + 1e-6; y += 1) lines.push(0, y, .001, width, y, .001);
    const gridGeometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    world.add(new THREE.LineSegments(gridGeometry, new THREE.LineBasicMaterial({ color: COLOURS.grid })));
    const border = [0, 0, .002, width, 0, .002, width, 0, .002, width, height, .002, width, height, .002, 0, height, .002, 0, height, .002, 0, 0, .002];
    world.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(border, 3)),
      new THREE.LineBasicMaterial({ color: COLOURS.border })));

    const refIds = new Set((map.markers || []).map(k => k.id));
    for (const it of map.items || []) {
      const kind = it.kind;
      const label = it.label || '';
      if (Array.isArray(it.points) && (kind === 'fence' || kind === 'wall')) {
        const pts = it.points;
        const material = kind === 'fence' ? solid(COLOURS.fence, { transparent: true, opacity: .85 }) : solid(COLOURS.wall);
        const count = it.closed && pts.length > 2 ? pts.length : pts.length - 1;
        for (let i = 0; i < count; i++) {
          const piece = wall(pts[i], pts[(i + 1) % pts.length], COLOURS.fence, material);
          if (piece) world.add(piece);
        }
        pts.forEach(p => note(p[0], p[1]));
        continue;
      }
      const w = Number(it.w) || 0, d = Number(it.h) || 0, angle = Number(it.angle) || 0;   // rects: centre x,y; w along local x
      if (DOOR.test(`${label} ${it.id || ''}`) || kind === 'door') {
        // a door: a coloured patch on the ground in front of / in the wall, and a thin upright panel when it is a rect
        world.add(patch(w || .2, d || .2, COLOURS.door, it.x, it.y, angle, .9, .004));
        world.add(box(w || .2, d || .2, HOUSE_HEIGHT * .8, COLOURS.door, it.x, it.y, angle, solid(COLOURS.door, { transparent: true, opacity: .6 })));
        const tag = textSprite(label || 'Deur'); tag.position.set(it.x, it.y, HOUSE_HEIGHT + .08); world.add(tag);
        note(it.x, it.y);
      } else if (kind === 'house') {
        world.add(box(w, d, HOUSE_HEIGHT, COLOURS.house, it.x, it.y, angle));
        if (label) { const tag = textSprite(label); tag.position.set(it.x, it.y, HOUSE_HEIGHT + .08); world.add(tag); }
        note(it.x - w / 2, it.y - d / 2); note(it.x + w / 2, it.y + d / 2);
      } else if (kind === 'coop') {
        world.add(patch(w, d, COLOURS.coop, it.x, it.y, angle, .18, .003));
        const c = Math.cos(radians(angle)), s = Math.sin(radians(angle));
        const corner = (sx, sy) => [it.x + sx * w / 2 * c - sy * d / 2 * s, it.y + sx * w / 2 * s + sy * d / 2 * c];
        const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
        const material = solid(COLOURS.coop, { transparent: true, opacity: .8 });
        for (let i = 0; i < 4; i++) { const piece = wall(ring[i], ring[(i + 1) % 4], COLOURS.coop, material); if (piece) world.add(piece); }
        ring.forEach(p => note(p[0], p[1]));
      } else if (kind === 'obstacle') {
        world.add(box(w, d, OBSTACLE_HEIGHT, COLOURS.obstacle, it.x, it.y, angle));
        note(it.x - w / 2, it.y - d / 2); note(it.x + w / 2, it.y + d / 2);
      } else if (kind === 'zone') {
        world.add(patch(w, d, COLOURS.zone, it.x, it.y, angle, .28, .003));
        note(it.x - w / 2, it.y - d / 2); note(it.x + w / 2, it.y + d / 2);
      } else if (kind === 'dock') {
        const dock = box(.18, .14, DOCK_HEIGHT, COLOURS.dock, it.x, it.y, Number(it.heading) || 0);
        const nose = box(.04, .06, DOCK_HEIGHT * 1.4, '#3a3200', it.x + Math.cos(radians(it.heading || 0)) * .07, it.y + Math.sin(radians(it.heading || 0)) * .07, Number(it.heading) || 0);
        world.add(dock, nose);
        if (label) { const tag = textSprite(label); tag.position.set(it.x, it.y, DOCK_HEIGHT + .08); world.add(tag); }
        note(it.x, it.y);
      } else if (kind === 'marker') {
        if (!refIds.has(it.marker_id)) {   // the same marker is usually also in map.markers, which has the real size and height
          world.add(markerSquare(it.marker_id ?? '', .1, it.x, it.y, .1, Number(it.heading ?? it.angle) || 0));
          note(it.x, it.y);
        }
      } else if (kind === 'label') {
        const tag = textSprite(label || 'Tekst', .1); tag.position.set(it.x, it.y, .2); world.add(tag);
      }
    }
    for (const k of map.markers || []) {
      world.add(markerSquare(k.id, k.size_m || .1, k.x, k.y, k.height_m ?? .1, k.yaw || 0));
      note(k.x, k.y);
    }
    if (map.robot) note(Number(map.robot.x), Number(map.robot.y));

    // What the top view and the overview show: the content plus a margin, inside the map, at least 2 m wide.
    if (xs.length) {
      let minX = Math.min(...xs) - .7, maxX = Math.max(...xs) + .7, minY = Math.min(...ys) - .7, maxY = Math.max(...ys) + .7;
      for (const [lo, hi, limit, set] of [[minX, maxX, width, (a, b) => { minX = a; maxX = b; }], [minY, maxY, height, (a, b) => { minY = a; maxY = b; }]]) {
        let a = Math.max(0, lo), b = Math.min(limit, hi);
        if (b - a < 2) { const mid = (a + b) / 2; a = Math.max(0, mid - 1); b = Math.min(limit, mid + 1); }
        set(a, b);
      }
      twin.setBounds({ minX, minY, maxX, maxY });
    } else {
      twin.setBounds({ minX: 0, minY: 0, maxX: width, maxY: height });
    }
    twin.invalidate();
  }

  /** The platform map ({size, items, markers, robot, ...}) or null. Rebuilds the static scene; call it when the map changes. */
  function setMap(next) {
    map = next && typeof next === 'object' ? next : null;
    build();
    placeEstimate();
    if (map && firstMap) { firstMap = false; twin.setView('follow'); }   // first time a world appears: ride along with the robot
  }

  // ---- camera mode buttons, inside the 3D view
  const bar = document.createElement('div');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Camerastand');
  bar.style.cssText = 'position:absolute;top:8px;left:8px;display:flex;gap:4px;z-index:3';
  const buttons = {};
  for (const [mode, text, title] of [['follow', 'Volgen', 'Achter en boven de robot'], ['top', 'Bovenaanzicht', 'De kaart van boven'], ['free', 'Vrij', 'Zelf draaien en zoomen']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = title;
    button.style.cssText = 'padding:3px 8px;font:12px system-ui,sans-serif;border:1px solid #47627c;border-radius:4px;background:rgba(17,28,38,.8);color:#dfe9f3;cursor:pointer';
    button.addEventListener('click', () => twin.setView(mode));
    buttons[mode] = button;
    bar.append(button);
  }
  const showMode = mode => {
    for (const [name, button] of Object.entries(buttons)) {
      button.setAttribute('aria-pressed', String(name === mode));
      button.style.background = name === mode ? '#2f6f9f' : 'rgba(17,28,38,.8)';
    }
  };
  twin.onView(showMode);
  showMode(twin.view);
  if (getComputedStyle(twin.container).position === 'static') twin.container.style.position = 'relative';
  twin.container.append(bar);

  return { setMap, get map() { return map; } };
}
