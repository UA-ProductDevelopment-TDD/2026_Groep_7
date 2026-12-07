// Shared robot pose store for the platform page.
// One place that says where the platform THINKS the robot is (estimate), and, only when the
// simulation bridge runs, where the simulated robot REALLY is (truth, for comparison).
// Units: metres and degrees, map frame, heading counter-clockwise from +x (same as map.robot).
//
// Contract used by map.js, nav.js, markers.js and the 3D view:
//   getPose() -> {x, y, heading, source, quality, t} | null
//   setPose({x, y, heading, source, quality})   source: 'marker' | 'odometry' | 'manual' | 'gyro'
//   onPose(cb) -> unsubscribe          cb(pose) on every change
//   getTruth() / setTruth(pose|null) / onTruth(cb)   simulation ground truth (debug only)

const listeners = {pose: new Set(), truth: new Set()};
let estimate = null;
let truth = null;

function emit(kind, value) {
  for (const cb of listeners[kind]) {
    try { cb(value); } catch (err) { console.error(err); }
  }
}

function normalise(p, source) {
  const heading = ((Number(p.heading) % 360) + 540) % 360 - 180;
  return {
    x: Number(p.x), y: Number(p.y), heading,
    source: p.source || source,
    quality: p.quality ?? null,
    t: performance.now(),
  };
}

export function getPose() { return estimate; }

export function setPose(p) {
  if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) return;
  estimate = normalise(p, 'manual');
  emit('pose', estimate);
}

export function onPose(cb) {
  listeners.pose.add(cb);
  return () => listeners.pose.delete(cb);
}

export function getTruth() { return truth; }

export function setTruth(p) {
  truth = p ? normalise(p, 'sim') : null;
  emit('truth', truth);
}

export function onTruth(cb) {
  listeners.truth.add(cb);
  return () => listeners.truth.delete(cb);
}
