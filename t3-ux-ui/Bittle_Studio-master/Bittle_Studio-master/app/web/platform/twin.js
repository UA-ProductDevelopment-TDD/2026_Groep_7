// The 3D robot: a URDF (stock Bittle or the crab legs) drawn with three.js, posed by joint angles in degrees.
// Scene frame = MAP frame (see world3d.js): +x east, +y north, +z up, metres. The Bittle URDF looks along its own +y,
// so a robot with map heading H (degrees CCW from +x) is rotated about z by H - 90 degrees.
// No physics: the body stays where placeRobot() puts it and is lowered so the lowest foot touches the floor. play() animates a plan of
// segments [[seconds, {joint: degrees}]] the way the firmware moves between frames, so the twin and the robot keep time.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { createWorld3d } from './world3d.js';

const numbers = (text, fallback) => (text ? text.trim().split(/\s+/).map(Number) : fallback);
const colourOf = link => (/knee|cover|head|neck/.test(link) ? '#eab94f' : /shoulder/.test(link) ? '#38444f' : /board|imu/.test(link) ? '#355c43' : '#61707b');

function parseUrdf(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Het URDF-bestand is beschadigd');
  const links = [...doc.querySelectorAll('robot > link')].map(link => ({
    name: link.getAttribute('name'),
    visuals: [...link.querySelectorAll(':scope > visual')].map(visual => {
      const origin = visual.querySelector('origin');
      const geometry = visual.querySelector('geometry > *');
      return {
        xyz: numbers(origin?.getAttribute('xyz'), [0, 0, 0]), rpy: numbers(origin?.getAttribute('rpy'), [0, 0, 0]),
        type: geometry?.tagName, filename: geometry?.getAttribute('filename'),
        scale: numbers(geometry?.getAttribute('scale'), [1, 1, 1]), size: numbers(geometry?.getAttribute('size'), [.01, .01, .01]),
        radius: Number(geometry?.getAttribute('radius') || .01), length: Number(geometry?.getAttribute('length') || .01),
      };
    }),
  }));
  const joints = [...doc.querySelectorAll('robot > joint')].map(joint => {
    const origin = joint.querySelector('origin'), limit = joint.querySelector('limit');
    return {
      name: joint.getAttribute('name'), type: joint.getAttribute('type'),
      parent: joint.querySelector('parent').getAttribute('link'), child: joint.querySelector('child').getAttribute('link'),
      xyz: numbers(origin?.getAttribute('xyz'), [0, 0, 0]), rpy: numbers(origin?.getAttribute('rpy'), [0, 0, 0]),
      axis: numbers(joint.querySelector('axis')?.getAttribute('xyz'), [1, 0, 0]),
      lower: limit ? THREE.MathUtils.radToDeg(Number(limit.getAttribute('lower'))) : -180,
      upper: limit ? THREE.MathUtils.radToDeg(Number(limit.getAttribute('upper'))) : 180,
    };
  });
  return { links, joints };
}

const meshes = new Map();
function parseMesh(url) {
  const extension = url.split('?')[0].split('.').pop().toLowerCase();
  if (extension === 'obj') return new OBJLoader().loadAsync(url);
  if (extension === 'stl') return new STLLoader().loadAsync(url).then(geometry => new THREE.Mesh(geometry));  // Bittle's head
  return Promise.reject(new Error(`De 3D-weergave kan geen .${extension}-bestanden tonen`));
}
function loadMesh(url) {
  if (!meshes.has(url)) meshes.set(url, parseMesh(url).catch(error => { meshes.delete(url); throw error; }));
  return meshes.get(url).then(object => object.clone(true));
}

async function makeVisual(visual, linkName, base) {
  let object;
  if (visual.type === 'mesh') {
    object = await loadMesh(new URL(visual.filename, base).href);
    object.scale.fromArray(visual.scale);
  } else if (visual.type === 'box') {
    object = new THREE.Mesh(new THREE.BoxGeometry(...visual.size));
  } else if (visual.type === 'cylinder') {
    const geometry = new THREE.CylinderGeometry(visual.radius, visual.radius, visual.length, 24);
    geometry.rotateX(Math.PI / 2);  // URDF cylinders stand along z
    object = new THREE.Mesh(geometry);
  } else if (visual.type === 'sphere') {
    object = new THREE.Mesh(new THREE.SphereGeometry(visual.radius, 24, 16));
  } else {
    return null;
  }
  const material = new THREE.MeshStandardMaterial({ color: colourOf(linkName), roughness: .5, metalness: .1 });
  object.traverse(child => { if (child.isMesh) { child.material = material; child.castShadow = true; } });
  object.position.fromArray(visual.xyz);
  object.rotation.set(visual.rpy[0], visual.rpy[1], visual.rpy[2], 'ZYX');  // URDF rpy: R = Rz(y) Ry(p) Rx(r)
  return object;
}

export function createTwin(container, overlay) {
  const say = (text, error = false) => { overlay.hidden = !text; overlay.textContent = text || ''; overlay.classList.toggle('error', error); };
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    say('De 3D-weergave heeft WebGL nodig, en die start niet in deze browser.', true);
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#111c26');
  const camera = new THREE.PerspectiveCamera(38, 1, .01, 1000);
  camera.up.set(0, 0, 1);
  camera.position.set(.3, -.28, .2);
  scene.add(new THREE.HemisphereLight('#dfe9f3', '#2a3540', 1.1));
  const sun = new THREE.DirectionalLight('#ffffff', 1.6);
  sun.position.set(1, -1.5, 2.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -.5, right: .5, top: .5, bottom: -.5, near: .1, far: 6 });
  scene.add(sun, sun.target);
  const stage = new THREE.Group();  // the empty-room floor, shown only while no map is loaded (world3d.js draws the map's own)
  scene.add(stage);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(1.2, 48), new THREE.MeshStandardMaterial({ color: '#1e2c38', roughness: 1 }));
  floor.receiveShadow = true;
  stage.add(floor);
  const grid = new THREE.GridHelper(2.4, 24, '#36506a', '#26394b');
  grid.rotation.x = Math.PI / 2;  // GridHelper lies in xz; the URDF world is z-up
  grid.position.z = .0005;
  stage.add(grid);
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, .17, .001), .08, '#7cc4fa', .03, .02);
  const arrowHolder = new THREE.Group();  // follows the robot; the arrow is the robot's forward direction (+y in the Bittle URDF)
  arrowHolder.add(arrow);
  scene.add(arrowHolder);

  let controls = null;
  if (renderer) {
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    container.prepend(renderer.domElement);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, .06);
    controls.enableDamping = true;
    controls.addEventListener('change', () => { dirty = true; });
  }

  let robot = null, joints = {}, pose = {}, dirty = true, animation = null;
  const place = { x: 0, y: 0, heading: 90 };  // where the robot stands on the map (metres, degrees CCW from +x); 90 = facing +y
  let bounds = { minX: -1.2, minY: -1.2, maxX: 1.2, maxY: 1.2 };  // what the top view / overview must show (set by world3d)
  let mode = 'free', freeView = null;
  const modeListeners = new Set();
  const desiredEye = new THREE.Vector3(), desiredLook = new THREE.Vector3(), look = new THREE.Vector3();
  const box = new THREE.Box3();

  function resize() {
    if (!renderer) return;
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (mode === 'top') applyTop();
    dirty = true;
  }
  new ResizeObserver(resize).observe(container);

  // Playing runs on its own timer: animation frames stop in a hidden tab, and the real robot must keep moving.
  let ticking = 0;
  function tick() {
    ticking = 0;
    if (!animation) return;
    step(performance.now());
    if (animation) ticking = setTimeout(tick, 16);
  }

  function frame() {
    requestAnimationFrame(frame);
    if (mode === 'free') controls?.update();   // update() would re-aim the camera at its orbit target
    if (mode === 'follow') followStep();
    if (dirty && renderer) {
      renderer.render(scene, camera);
      dirty = false;
    }
  }
  requestAnimationFrame(frame);

  function apply() {
    for (const [name, joint] of Object.entries(joints)) {
      const value = THREE.MathUtils.degToRad(pose[name] ?? 0);
      joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
    }
    if (robot) {
      robot.position.z = 0;
      robot.updateMatrixWorld(true);
      box.setFromObject(robot);
      if (Number.isFinite(box.min.z)) robot.position.z = -box.min.z;  // stand on the floor
    }
    dirty = true;
  }


  // ---- the robot on the map, and the camera that looks at it
  /** Put the robot at a map pose (metres, degrees CCW from +x). The legs keep following the joint angles. */
  function placeRobot(x, y, heading) {
    if (Number.isFinite(x) && Number.isFinite(y)) Object.assign(place, { x, y, heading: Number.isFinite(heading) ? heading : place.heading });
    const yaw = THREE.MathUtils.degToRad(place.heading - 90);   // URDF forward is +y, map heading 0 is +x
    if (robot) { robot.position.x = place.x; robot.position.y = place.y; robot.rotation.z = yaw; }
    arrowHolder.position.set(place.x, place.y, 0);
    arrowHolder.rotation.z = yaw;
    sun.position.set(place.x + 1, place.y - 1.5, 2.5);          // the shadow box follows the robot
    sun.target.position.set(place.x, place.y, 0);
    if (mode === 'top') applyTop();
    dirty = true;
  }

  function applyTop() {
    const cx = (bounds.minX + bounds.maxX) / 2, cy = (bounds.minY + bounds.maxY) / 2;
    const w = Math.max(.5, bounds.maxX - bounds.minX), h = Math.max(.5, bounds.maxY - bounds.minY);
    const t = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const z = Math.max(h / 2 / t, w / 2 / (t * camera.aspect)) * 1.08;
    camera.up.set(0, 1, 0);                                      // looking straight down: north is up the screen
    camera.position.set(cx, cy, z);
    camera.lookAt(cx, cy, 0);
    dirty = true;
  }

  function followStep() {
    const a = THREE.MathUtils.degToRad(place.heading), fx = Math.cos(a), fy = Math.sin(a);
    desiredEye.set(place.x - fx * .7, place.y - fy * .7, .42);   // behind and above
    desiredLook.set(place.x + fx * .2, place.y + fy * .2, .06);
    if (camera.position.distanceTo(desiredEye) < 1e-4 && look.distanceTo(desiredLook) < 1e-4) return;
    if (camera.position.distanceTo(desiredEye) > 3) { camera.position.copy(desiredEye); look.copy(desiredLook); }  // far jump: no fly-through
    camera.position.lerp(desiredEye, .2);
    look.lerp(desiredLook, .2);
    camera.lookAt(look);
    dirty = true;
  }

  function overview() {
    const cx = (bounds.minX + bounds.maxX) / 2, cy = (bounds.minY + bounds.maxY) / 2;
    const span = Math.max(1, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    camera.position.set(cx, cy - span * .75, span * .85);
    controls.target.set(cx, cy, 0);
  }

  /** 'follow' (behind and above the robot), 'top' (map from above) or 'free' (orbit). */
  function setView(next) {
    if (!['free', 'follow', 'top'].includes(next) || next === mode) return;
    if (mode === 'free' && controls) freeView = { position: camera.position.clone(), target: controls.target.clone() };
    mode = next;
    camera.up.set(0, 0, 1);
    if (controls) controls.enabled = mode === 'free';
    if (mode === 'free') {
      if (freeView) { camera.position.copy(freeView.position); controls?.target.copy(freeView.target); }
      else lookAround(false);
      controls?.update();
    } else if (mode === 'top') {
      applyTop();
    } else {
      look.set(place.x, place.y, .05);
      followStep();
    }
    for (const listener of modeListeners) listener(mode);
    dirty = true;
  }
  async function load(url) {
    stop();
    say('3D-model laden…');
    const response = await fetch(url);
    if (!response.ok) throw new Error('3D-model niet gevonden: ' + url);
    const { links, joints: jointList } = parseUrdf(await response.text());
    const base = new URL(url, location.href);
    const groups = {};
    for (const link of links) {
      const group = new THREE.Group();
      group.name = link.name;
      for (const visual of link.visuals) {
        const object = await makeVisual(visual, link.name, base);
        if (object) group.add(object);
      }
      groups[link.name] = group;
    }
    const children = new Set(jointList.map(joint => joint.child));
    const root = new THREE.Group();
    for (const link of links) if (!children.has(link.name)) root.add(groups[link.name]);
    const found = {};
    for (const joint of jointList) {
      const holder = new THREE.Group();
      holder.position.fromArray(joint.xyz);
      holder.rotation.set(joint.rpy[0], joint.rpy[1], joint.rpy[2], 'ZYX');
      const motion = new THREE.Group();
      holder.add(motion);
      motion.add(groups[joint.child]);
      groups[joint.parent].add(holder);
      if (joint.type === 'revolute' || joint.type === 'continuous') {
        found[joint.name] = { motion, axis: new THREE.Vector3(...joint.axis).normalize(), lower: joint.lower, upper: joint.upper };
      }
    }
    if (robot) scene.remove(robot);
    robot = root;
    joints = found;
    scene.add(robot);
    placeRobot(place.x, place.y, place.heading);
    pose = Object.fromEntries(Object.keys(joints).map(name => [name, clamp(name, pose[name] ?? 0)]));
    apply();
    say('');
    return { joints: Object.entries(joints).map(([name, j]) => ({ name, lower: j.lower, upper: j.upper })) };
  }

  const clamp = (name, value) => (joints[name] ? Math.min(joints[name].upper, Math.max(joints[name].lower, value)) : value);

  function setPose(values) {
    for (const [name, value] of Object.entries(values)) {
      if (name in joints && Number.isFinite(value)) pose[name] = clamp(name, value);
    }
    apply();
  }

  // Plans: ease from the current pose into each segment's pose, like the firmware and the Studio do.
  function play(plan, { onPose, onEnd } = {}) {
    stop();
    if (!plan?.segments?.length) return;
    animation = { plan, index: 0, from: { ...pose }, started: performance.now(), onPose, onEnd };
    if (!ticking) ticking = setTimeout(tick, 0);
  }

  function step(now) {
    const a = animation;
    const [seconds, target] = a.plan.segments[a.index];
    const t = seconds > 0 ? Math.min(1, (now - a.started) / 1000 / seconds) : 1;
    const k = a.plan.ease ? (1 - Math.cos(Math.PI * t)) / 2 : t;
    const values = {};
    for (const [name, value] of Object.entries(target)) {
      const start = a.from[name] ?? pose[name] ?? 0;
      values[name] = start + (value - start) * k;
    }
    setPose(values);
    a.onPose?.({ ...pose });
    if (t < 1) return;
    a.from = { ...pose };
    a.started = now;
    a.index++;
    if (a.index >= a.plan.segments.length) {
      if (a.plan.loop_from === null || a.plan.loop_from === undefined) {
        animation = null;
        a.onEnd?.();
        return;
      }
      a.index = a.plan.loop_from;
    }
  }

  function stop() {
    if (!animation) return;
    const ended = animation.onEnd;
    animation = null;
    ended?.(true);
  }

  // The surroundings (world3d.js, environment.js) live in the same scene; the view can step back to see them.
  function lookAround(wide) {
    if (!controls) return;
    if (mode !== 'free') { mode = 'free'; camera.up.set(0, 0, 1); controls.enabled = true; for (const l of modeListeners) l(mode); }
    if (wide) {
      overview();                                                // the whole map
    } else {
      camera.position.set(place.x + .3, place.y - .28, .2);       // close to the robot
      controls.target.set(place.x, place.y, .06);
    }
    controls.update();
    dirty = true;
  }
  const api = {
    load, setPose, stop, play, resize, lookAround, placeRobot, setView,
    get view() { return mode; },
    onView(listener) { modeListeners.add(listener); return () => modeListeners.delete(listener); },
    /** What the top view and the overview must fit: {minX, minY, maxX, maxY} in map metres. */
    setBounds(next) { bounds = next; if (mode === 'top') applyTop(); dirty = true; },
    /** Show the plain empty floor (no map) or hide it (the map draws its own). */
    showStage(on) { stage.visible = on; dirty = true; },
    place: () => ({ ...place }),
    container,
    add(object) { scene.add(object); dirty = true; },
    invalidate() { dirty = true; },
    pose: () => ({ ...pose }),
    limits: () => Object.fromEntries(Object.entries(joints).map(([name, j]) => [name, [j.lower, j.upper]])),
    get playing() { return !!animation; },
  };
  api.world = createWorld3d(api);
  container.__twin = api;  // so a debug console can reach the twin (container.__twin.world.setMap(map))
  return api;
}
