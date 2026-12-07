// Navigation: where is the robot (pose.js), find it with the markers ("Zoek mijn positie") and drive it to the
// charging dock ("Naar laadstation"): occupancy grid + A*, waypoints, a follower with dead reckoning (walk speed,
// turn rate, gyro yaw) that is corrected by marker fixes, and a last visual-servo approach on the dock marker.
// Units: metres and degrees, map frame, heading counter-clockwise from +x (the same as pose.js and map.js).
// Only these robot commands are ever sent (see ALLOWED): never gc, gci, ! or anything that calibrates.
import { $, h, clear, toast, api } from './ui.js';
import { getPose, setPose, onPose, getTruth, setTruth } from './pose.js';

const SIM_STATUS = 'http://127.0.0.1:8791/status';
const ROBOT_RADIUS = 0.13;       // m, the body plus a margin: the map items are inflated by this much
const DOCK_BOX = 0.2;            // m, [ONBEKEND] size of the dock station on the map: a square round the dock point
const APPROACH_DISTANCE = 0.35;  // m, the approach point lies this far in front of the dock
const CELL = 0.02;               // m, occupancy grid
const MAX_BURST = 0.25;          // m per walk burst: short, so that every burst can be re-aimed from the current pose
const HEADING_TOL = 10;          // degrees
const DEFAULT_WALK = 0.05;       // m/s [ONBEKEND for the real robot]
const DEFAULT_TURN = 30;         // deg/s [ONBEKEND for the real robot]
const DOCK_LIMIT_MS = 3 * 60 * 1000, TOTAL_LIMIT_MS = 10 * 60 * 1000;
const NECK_BLIND = [-45, 0, 45];  // blind sweep: 3 neck positions (hfov 53 degrees covers about +-64 degrees together)
const NECK_YAW = 0.85;           // a neck angle turns the camera view by about this fraction of it (scan.py neck_view)
const OBSTACLE_CM = 15;          // forward distance below this, not predicted by the map: an obstacle (chicken, object)
const DIST_FRESH_S = 0.5;        // a distance reading older than this is "not available"
const DOCK_FRONT = 0.12;         // m, face of the dock stop block in front of the dock point [ONBEKEND real dock; sim_world DOCK_STOP_FACE]
const MARKER_RANGE_GAP = 1.2;     // m: a corridor narrower than this is also centred, so that the markers of both walls stay within reach (about 0.6 m each)
const PATROL_CLEARANCE = 0.30;   // m between the patrol loop and the house walls
const DRIFT_CM_PER_M = 8;        // cm lateral uncertainty per metre walked since the last fix. SIM: the body veers 1-4 cm/m (measured, 6 s kwkF runs) plus a heading estimate that can be ~5 degrees off = 9 cm/m; [ONBEKEND for the real robot]
const FIX_UNC_M = 0.06;          // re-fix (a quick marker look) when the estimated lateral uncertainty exceeds this
const NARROW_UNC_M = 0.04;       // ... or already above this before a leg into a narrow corridor
const REAIM_TOL = 6;             // degrees: after every burst the heading is corrected from the CURRENT pose when it is further off than this
const LOOKAHEAD = 0.3;           // m: the carrot on the planned segment that the burst aims at
const KEY = 'bittle-platform.nav';
const ALLOWED = /^(kwkF|kbk|kvtL|kvtR|kbalance|d|m 0 -?\d{1,3}|gp)$/;

class Cancelled extends Error {}

const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const norm = a => ((Number(a) % 360) + 540) % 360 - 180;
const diff = (to, from) => norm(to - from);
const fmt = (v, d = 2) => Number.isFinite(Number(v)) ? Number(v).toFixed(d) : '?';

// ---------------------------------------------------------------- planner (pure functions)

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function distToRect(px, py, r) {
  const a = rad(r.angle || 0), dx = px - r.x, dy = py - r.y;
  const lx = dx * Math.cos(a) + dy * Math.sin(a), ly = -dx * Math.sin(a) + dy * Math.cos(a);
  return Math.hypot(Math.max(Math.abs(lx) - r.w / 2, 0), Math.max(Math.abs(ly) - r.h / 2, 0));
}

/** The things the robot may not drive into, as rectangles and segments (not yet inflated). */
export function obstacles(map, dock) {
  const rects = [], segments = [];
  for (const it of map.items || []) {
    if (['house', 'coop', 'obstacle'].includes(it.kind) && it.w > 0 && it.h > 0) rects.push({ x: it.x, y: it.y, w: it.w, h: it.h, angle: it.angle || 0 });
    if ((it.kind === 'wall' || it.kind === 'fence') && Array.isArray(it.points)) {
      const pts = it.points;
      for (let i = 1; i < pts.length; i++) segments.push([...pts[i - 1], ...pts[i]]);
      if (it.closed && pts.length > 2) segments.push([...pts[pts.length - 1], ...pts[0]]);
    }
  }
  if (dock) rects.push({ x: dock.x, y: dock.y, w: DOCK_BOX, h: DOCK_BOX, angle: dock.heading || 0 });
  return { rects, segments };
}

export function buildGrid(map, dock) {
  const [W, H] = map.size || [10, 10];
  const nx = Math.ceil(W / CELL), ny = Math.ceil(H / CELL);
  const blocked = new Uint8Array(nx * ny);
  const { rects, segments } = obstacles(map, dock);
  const mark = (minx, miny, maxx, maxy, test) => {
    const i0 = Math.max(0, Math.floor((minx - ROBOT_RADIUS) / CELL)), i1 = Math.min(nx - 1, Math.ceil((maxx + ROBOT_RADIUS) / CELL));
    const j0 = Math.max(0, Math.floor((miny - ROBOT_RADIUS) / CELL)), j1 = Math.min(ny - 1, Math.ceil((maxy + ROBOT_RADIUS) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (test((i + .5) * CELL, (j + .5) * CELL)) blocked[j * nx + i] = 1;
  };
  for (const r of rects) {
    const reach = Math.hypot(r.w, r.h) / 2;
    mark(r.x - reach, r.y - reach, r.x + reach, r.y + reach, (x, y) => distToRect(x, y, r) <= ROBOT_RADIUS);
  }
  for (const [ax, ay, bx, by] of segments) {
    mark(Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by),
      (x, y) => distToSegment(x, y, ax, ay, bx, by) <= ROBOT_RADIUS + 0.02);
  }
  return { nx, ny, blocked };
}

const cellOf = (grid, x, y) => [Math.min(grid.nx - 1, Math.max(0, Math.floor(x / CELL))), Math.min(grid.ny - 1, Math.max(0, Math.floor(y / CELL)))];

function nearestFree(grid, [ci, cj], maxMetres = 0.3) {
  const R = Math.ceil(maxMetres / CELL);
  if (!grid.blocked[cj * grid.nx + ci]) return [ci, cj];
  let best = null, bestD = Infinity;
  for (let j = Math.max(0, cj - R); j <= Math.min(grid.ny - 1, cj + R); j++) {
    for (let i = Math.max(0, ci - R); i <= Math.min(grid.nx - 1, ci + R); i++) {
      if (grid.blocked[j * grid.nx + i]) continue;
      const d = Math.hypot(i - ci, j - cj);
      if (d < bestD && d <= R) { bestD = d; best = [i, j]; }
    }
  }
  return best;
}

function lineClear(grid, [ai, aj], [bi, bj]) {
  const steps = Math.ceil(Math.hypot(bi - ai, bj - aj) * 2);
  for (let k = 0; k <= steps; k++) {
    const t = steps ? k / steps : 0;
    const i = Math.round(ai + (bi - ai) * t), j = Math.round(aj + (bj - aj) * t);
    if (grid.blocked[j * grid.nx + i]) return false;
  }
  return true;
}

function astar(grid, start, goal) {
  const { nx, ny, blocked } = grid, N = nx * ny;
  const g = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const hf = [], hi = [];  // binary heap on f
  const push = (f, i) => {
    let k = hf.length; hf.push(f); hi.push(i);
    while (k > 0) { const p = (k - 1) >> 1; if (hf[p] <= f) break; hf[k] = hf[p]; hi[k] = hi[p]; k = p; }
    hf[k] = f; hi[k] = i;
  };
  const pop = () => {
    const top = hi[0], f = hf.pop(), i = hi.pop();
    if (hf.length) {
      let k = 0;
      for (;;) {
        let c = 2 * k + 1; if (c >= hf.length) break;
        if (c + 1 < hf.length && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= f) break;
        hf[k] = hf[c]; hi[k] = hi[c]; k = c;
      }
      hf[k] = f; hi[k] = i;
    }
    return top;
  };
  const heur = (i, j) => { const dx = Math.abs(i - goal[0]), dy = Math.abs(j - goal[1]); return (dx + dy) + (Math.SQRT2 - 2) * Math.min(dx, dy); };
  const s = start[1] * nx + start[0], t = goal[1] * nx + goal[0];
  g[s] = 0; push(heur(...start), s);
  while (hf.length) {
    const cur = pop();
    if (done[cur]) continue;
    done[cur] = 1;
    if (cur === t) break;
    const ci = cur % nx, cj = (cur / nx) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const i = ci + di, j = cj + dj;
      if (i < 0 || j < 0 || i >= nx || j >= ny || blocked[j * nx + i]) continue;
      if (di && dj && (blocked[cj * nx + i] || blocked[j * nx + ci])) continue;  // no cutting corners
      const n = j * nx + i, cost = g[cur] + (di && dj ? Math.SQRT2 : 1);
      if (cost < g[n]) { g[n] = cost; came[n] = cur; push(cost + heur(i, j), n); }
    }
  }
  if (!done[t]) return null;
  const cells = [];
  for (let c = t; c !== -1; c = came[c]) cells.push([c % nx, (c / nx) | 0]);
  return cells.reverse();
}

/** Plan from `from` to `to` ({x, y}) on `map`: {points: [{x, y}] (start, waypoints, goal), length, cells} or {error}. */
export function planRoute(map, dock, from, to) {
  const grid = buildGrid(map, dock);
  const [W, H] = map.size || [10, 10];
  if (![from.x, from.y].every(v => v >= 0) || from.x > W || from.y > H) return { error: 'De robot staat buiten de kaart.' };
  if (to.x < 0 || to.y < 0 || to.x > W || to.y > H) return { error: 'Het doel ligt buiten de kaart.' };
  const start = nearestFree(grid, cellOf(grid, from.x, from.y)), goal = nearestFree(grid, cellOf(grid, to.x, to.y), 0.15);
  if (!start) return { error: 'De robot staat in een obstakel (of te dicht bij een muur of hek).', start: true };
  if (!goal) return { error: 'Het doel ligt in een obstakel.' };
  const cells = astar(grid, start, goal);
  if (!cells) return { error: 'Geen route naar het doel gevonden.' };
  // string pulling: from each point, jump to the furthest cell that can be seen in a straight line
  const keep = [0];
  let at = 0;
  while (at < cells.length - 1) {
    let next = at + 1;
    for (let k = cells.length - 1; k > at + 1; k--) if (lineClear(grid, cells[at], cells[k])) { next = k; break; }
    keep.push(next); at = next;
  }
  const points = keep.map(k => ({ x: (cells[k][0] + .5) * CELL, y: (cells[k][1] + .5) * CELL }));
  points[0] = { x: from.x, y: from.y };
  points[points.length - 1] = { x: to.x, y: to.y };
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return { points, length, cells: cells.length };
}

// ---------------------------------------------------------------- map queries (pure functions)

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

/** Distance (m) from (x, y) looking along `headingDeg` to the first wall, fence, house, obstacle or dock stop of the map, or null. */
export function expectedRange(map, dock, x, y, headingDeg, maxM = 4) {
  const { rects, segments } = obstacles(map, null);
  const segs = segments.slice();
  if (dock) {   // the stop block of the dock: a short wall across the dock axis
    const ux = Math.cos(rad(dock.heading || 0)), uy = Math.sin(rad(dock.heading || 0)), fx = dock.x + DOCK_FRONT * ux, fy = dock.y + DOCK_FRONT * uy;
    segs.push([fx + 0.08 * uy, fy - 0.08 * ux, fx - 0.08 * uy, fy + 0.08 * ux]);
  }
  const dx = Math.cos(rad(headingDeg)), dy = Math.sin(rad(headingDeg));
  let best = null;
  const take = t => { if (t >= 0 && t <= maxM && (best === null || t < best)) best = t; };
  for (const [ax, ay, bx, by] of segs) {
    const ex = bx - ax, ey = by - ay, den = cross(dx, dy, ex, ey);
    if (Math.abs(den) < 1e-9) continue;
    const t = cross(ax - x, ay - y, ex, ey) / den, s = cross(ax - x, ay - y, dx, dy) / den;
    if (s >= 0 && s <= 1) take(t);
  }
  for (const r of rects) {
    const a = rad(r.angle || 0), c = Math.cos(a), s = Math.sin(a), px = x - r.x, py = y - r.y;
    const lp = [px * c + py * s, -px * s + py * c], ld = [dx * c + dy * s, -dx * s + dy * c], half = [r.w / 2, r.h / 2];
    let t0 = 0, t1 = Infinity, ok = true;
    for (let k = 0; k < 2 && ok; k++) {
      if (Math.abs(ld[k]) < 1e-9) { if (Math.abs(lp[k]) > half[k]) ok = false; continue; }
      let a1 = (-half[k] - lp[k]) / ld[k], a2 = (half[k] - lp[k]) / ld[k];
      if (a1 > a2) [a1, a2] = [a2, a1];
      t0 = Math.max(t0, a1); t1 = Math.min(t1, a2);
      if (t0 > t1) ok = false;
    }
    if (ok) take(t0);
  }
  return best;
}

function segmentsCross(x1, y1, x2, y2, [ax, ay, bx, by]) {
  const dx = x2 - x1, dy = y2 - y1, ex = bx - ax, ey = by - ay, den = cross(dx, dy, ex, ey);
  if (Math.abs(den) < 1e-12) return false;
  const t = cross(ax - x1, ay - y1, ex, ey) / den, s = cross(ax - x1, ay - y1, dx, dy) / den;
  return t > 0 && t < 1 && s >= 0 && s <= 1;
}

/** The markers of the map that the camera could see from `pose` ({x, y, heading}): {id, rel (degrees from the heading), dist}. */
export function visibleMarkers(map, pose, minDist = 0.2, maxDist = 1.1, maxOblique = 75) {
  const { rects, segments } = obstacles(map, null), out = [];
  for (const m of map.markers || []) {
    const dx = m.x - pose.x, dy = m.y - pose.y, dist = Math.hypot(dx, dy);
    if (dist < minDist || dist > maxDist) continue;
    const toRobot = deg(Math.atan2(-dy, -dx));                    // from the marker to the robot
    if (Math.abs(diff(toRobot, m.yaw ?? 0)) > maxOblique) continue;       // seen from behind or too obliquely
    const ex = m.x + 0.05 * (pose.x - m.x) / dist, ey = m.y + 0.05 * (pose.y - m.y) / dist;   // a little off the wall the marker hangs on
    let blocked = segments.some(sg => segmentsCross(pose.x, pose.y, ex, ey, sg));
    for (let t = 0; !blocked && t < dist - 0.08; t += 0.02) {
      const px = pose.x + dx * t / dist, py = pose.y + dy * t / dist;
      if (rects.some(r => distToRect(px, py, r) < 0.005)) blocked = true;
    }
    if (!blocked) out.push({ id: m.id, rel: diff(deg(Math.atan2(dy, dx)), pose.heading), dist });
  }
  return out;
}

/** Camera directions (degrees from the heading) ranked by how many markers they should show, best first. */
export function rankDirections(map, pose, hfov = 53, maxDist = 1.1, maxOblique = 75) {
  const vis = visibleMarkers(map, pose, 0.2, maxDist, maxOblique), half = hfov / 2 - 4, ranked = [];
  for (let theta = -180; theta < 180; theta += 5) {
    let score = 0; const ids = [];
    for (const v of vis) if (Math.abs(diff(v.rel, theta)) <= half) { score += 1.3 - v.dist; ids.push(v.id); }   // nearer markers are bigger in the picture
    if (ids.length) ranked.push({ theta, score: score - 0.004 * Math.max(0, Math.abs(theta) - 60), ids });   // a body turn costs time
  }
  ranked.sort((a, b) => (b.score - a.score) || (Math.abs(a.theta) - Math.abs(b.theta)));
  const picked = [];
  for (const r of ranked) if (picked.every(p => Math.abs(diff(r.theta, p.theta)) >= 40)) picked.push(r);
  return picked;
}

/** A rectangle loop round the house at `clearance` metres, clamped to the fence: {points: [{x, y, corner}] CCW, clamped} or {error}. */
export function patrolLoop(map, clearance = PATROL_CLEARANCE) {
  const house = (map.items || []).find(i => i.kind === 'house' && i.w > 0 && i.h > 0);
  if (!house) return { error: 'Deze kaart heeft geen huisje (kind "house"): daar kan geen patrouille omheen.' };
  const fencePts = (map.items || []).filter(i => (i.kind === 'fence') && Array.isArray(i.points)).flatMap(i => i.points);
  const [W, H] = map.size || [10, 10];
  const xs = fencePts.map(p => p[0]), ys = fencePts.map(p => p[1]);
  const lo = [fencePts.length ? Math.min(...xs) : 0, fencePts.length ? Math.min(...ys) : 0];
  const hi = [fencePts.length ? Math.max(...xs) : W, fencePts.length ? Math.max(...ys) : H];
  const a = rad(house.angle || 0), c = Math.cos(a), s = Math.sin(a);
  // d) a corridor between the house and the fence that is narrower than 2 x (clearance + robot radius): the loop runs down its middle
  const axis = Math.abs(house.angle || 0) < 1 && fencePts.length > 0;
  const gap = { w: house.x - house.w / 2 - lo[0], e: hi[0] - house.x - house.w / 2, s: house.y - house.h / 2 - lo[1], n: hi[1] - house.y - house.h / 2 };
  const cl = {}, narrowSide = {};
  for (const k of ["w", "e", "s", "n"]) { narrowSide[k] = axis && gap[k] < Math.max(2 * (clearance + ROBOT_RADIUS), MARKER_RANGE_GAP); cl[k] = narrowSide[k] ? Math.max(0.05, gap[k] / 2) : clearance; }
  const hwE = house.w / 2 + cl.e, hwW = house.w / 2 + cl.w, hhN = house.h / 2 + cl.n, hhS = house.h / 2 + cl.s;
  let clamped = false;
  const toWorld = (lx, ly) => {
    let x = house.x + lx * c - ly * s, y = house.y + lx * s + ly * c;
    const m = ROBOT_RADIUS + 0.05;   // the planner keeps 0.15 m from a fence: a waypoint closer than that would lie in a blocked cell
    const cx = Math.min(hi[0] - m, Math.max(lo[0] + m, x)), cy = Math.min(hi[1] - m, Math.max(lo[1] + m, y));
    if (cx !== x || cy !== y) clamped = true;
    return { x: cx, y: cy };
  };
  const corners = [toWorld(-hwW, -hhS), toWorld(hwE, -hhS), toWorld(hwE, hhN), toWorld(-hwW, hhN)];
  const sideNarrow = [narrowSide.s, narrowSide.e, narrowSide.n, narrowSide.w];   // the side from corner i to corner i+1
  const points = [];
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4];
    points.push({ ...p, corner: true, narrow: sideNarrow[i] || sideNarrow[(i + 3) % 4] }, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, corner: false, narrow: sideNarrow[i] });
  });
  const rect = { x: house.x, y: house.y, w: house.w, h: house.h, angle: house.angle || 0 };
  const tight = points.some(p => distToRect(p.x, p.y, rect) < ROBOT_RADIUS + 0.02);
  return { points, clamped, tight, clearance, centred: sideNarrow.filter(Boolean).length };
}

// ---------------------------------------------------------------- the navigator

export function initNav(root, { robot, getMap, mapApi }) {
  // ---- settings (kept in this browser; the platform server has no place for them yet)
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { stored = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(stored)); } catch { /* private window */ } };
  const sim = { cal: null, seen: false, hasMapPose: false };   // what the simulation bridge says
  let transport = '', cameraSettings = { hfov: 53, forward: 0.1 };

  const positive = v => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
  const walkInfo = () => {
    if (positive(stored.walk_speed_mps)) return { value: Number(stored.walk_speed_mps), source: 'ingesteld' };
    if (transport === 'sim' && sim.cal?.walk) return { value: sim.cal.walk, source: 'simulatie' };
    return { value: DEFAULT_WALK, source: 'standaard [ONBEKEND voor de echte robot]' };
  };
  const turnInfo = () => {
    if (positive(stored.turn_rate_dps)) return { value: Number(stored.turn_rate_dps), source: 'ingesteld' };
    if (transport === 'sim' && sim.cal?.turn) return { value: sim.cal.turn, source: 'simulatie' };
    return { value: DEFAULT_TURN, source: 'standaard [ONBEKEND voor de echte robot]' };
  };
  const walkSpeed = () => walkInfo().value, turnRate = () => turnInfo().value;
  // a) lateral uncertainty of the pose: grows with the distance walked since the last marker fix (editable, cm per metre)
  const driftRate = () => (stored.drift_cm_per_m !== undefined && Number.isFinite(Number(stored.drift_cm_per_m)) && Number(stored.drift_cm_per_m) >= 0 ? Number(stored.drift_cm_per_m) : DRIFT_CM_PER_M) / 100;
  const uncertainty = () => 0.01 + S.sinceFix * driftRate();   // m
  // start delay of the gait: only known for the simulation ([ONBEKEND] for the real robot: then 0)
  const walkDelay = () => (transport === 'sim' && sim.cal?.walkDelay) || 0;
  const turnDelay = () => (transport === 'sim' && sim.cal?.turnDelay) || 0;

  // ---- own state: the pose the navigator integrates (always tracked, published only when a position is known)
  const S = { x: 0, y: 0, heading: 0, known: false, quality: null, yawRef: null, motion: null, sinceFix: 0, neck: null, turned: 0,
    fixes: 0, hist: [], offsets: [], pendingOffset: null, dist: null, obstacle: null, extras: [], runMap: null, distForward: null };
  const cur = getPose();
  if (cur) Object.assign(S, { x: cur.x, y: cur.y, heading: cur.heading, known: true, quality: cur.quality });

  onPose(p => {
    if (p.source === 'odometry') return;   // our own output
    Object.assign(S, { x: p.x, y: p.y, heading: p.heading, known: true, quality: p.quality });
    if (p.source !== 'marker') { S.offsets = []; S.pendingOffset = null; }   // the user placed the robot: the old gyro offset is void
    if (!S.motion) syncGyro();
  });

  const publish = () => { if (S.known) setPose({ x: S.x, y: S.y, heading: S.heading, source: 'odometry', quality: S.quality == null ? null : Math.max(0.1, S.quality - 0.3 * S.sinceFix) }); };

  // Heading model: heading = gyro yaw + offset. The offset is estimated ONLY from good multi-marker fixes (median of the
  // last 3 samples, so one bad fix or a slow gyro drift is followed but not jumped on); a single-marker fix never
  // changes it. Without any estimate yet, a fix heading (also a single marker's) is the best there is and is taken.
  const circMedian = values => {
    const s = values.map(v => norm(v - values[0])).sort((a, b) => a - b);
    return norm(values[0] + s[Math.floor(s.length / 2)]);
  };
  async function syncGyro() {
    const imu = await robot.freshImu(700).catch(() => null);
    if (imu && Number.isFinite(imu.yaw)) {
      const pending = S.pendingOffset; S.pendingOffset = null;
      if (pending != null) {
        S.offsets.push(norm(pending - imu.yaw)); if (S.offsets.length > 3) S.offsets.shift();
        if (S.offsets.length >= 2) S.heading = norm(imu.yaw + circMedian(S.offsets));   // filtered: not the raw fix heading
      }
      S.yawRef = { yaw: imu.yaw, heading: S.heading };
    }
    return !!S.yawRef;
  }

  // ---- panel
  const ui = {};
  const log = message => robot.link.dispatchEvent(new CustomEvent('log', { detail: { kind: 'NAV', message } }));
  const lines = [];
  function say(text) {
    ui.progress.textContent = text;
    if (ui.progress2) ui.progress2.textContent = text;
    log(text);
    lines.push(`${new Date().toLocaleTimeString()}  ${text}`);
    while (lines.length > 12) lines.shift();
    ui.history.textContent = lines.join('\n');
  }
  function setState(text) { ui.state.textContent = text; }

  const numberRow = (label, key, info, unit) => {
    const input = h('input', { type: 'number', min: '0', step: 'any', placeholder: 'auto', 'aria-label': label, value: stored[key] ?? '' });
    const hint = h('span', { class: 'note' });
    input.addEventListener('change', () => { const v = positive(input.value); if (v) stored[key] = v; else delete stored[key]; save(); refresh(); });
    ui[key] = hint;
    ui[key + 'Input'] = input;
    return h('div', { class: 'status-row nav-setting' }, h('span', { text: label }), h('span', { class: 'inline' }, input, h('span', { text: unit }), hint));
  };

  ui.pose = h('strong', { class: 'status-value', text: 'onbekend' });
  ui.source = h('strong', { class: 'status-value', text: '-' });
  ui.state = h('strong', { class: 'status-value', text: 'Rust' });
  ui.progress = h('p', { class: 'note', role: 'status', text: '' });
  ui.history = h('pre', { class: 'nav-history', 'aria-label': 'Verloop' });
  ui.path = h('p', { class: 'note', text: 'Nog geen route.' });
  ui.result = h('div', { role: 'status' });
  ui.truthBox = h('input', { type: 'checkbox', id: 'showTruth' });
  ui.driveBtn = h('button', { type: 'button', class: 'primary', title: 'Plant een route en rijdt naar het laadstation (kaart met dock en markers nodig)' }, 'Naar laadstation');
  ui.locateBtn2 = h('button', { type: 'button', title: 'Kijkt eerst waar markers moeten zijn (als de positie ongeveer bekend is), anders draait de robot tot een marker een positie geeft' }, 'Zoek mijn positie');
  ui.stopBtn = h('button', { type: 'button', class: 'danger', hidden: true, title: 'Stopt alles meteen (ook Esc)' }, 'Stop (Esc)');
  const numInput = (key, fallback, attrs = {}) => {
    const input = h('input', { type: 'number', step: 'any', min: '0', 'aria-label': key, value: stored[key] ?? fallback, ...attrs });
    input.addEventListener('change', () => { const v = Number(input.value); if (Number.isFinite(v) && v >= 0) stored[key] = v; else delete stored[key]; save(); previewPatrol(); });
    return input;
  };
  const checkInput = (key, fallback, text, title) => {
    const input = h('input', { type: 'checkbox' });
    input.checked = stored[key] ?? fallback;
    input.addEventListener('change', () => { stored[key] = input.checked; save(); });
    return { input, label: h('label', { class: 'check', title }, input, ' ' + text) };
  };
  ui.clearance = numInput('patrol_clearance', PATROL_CLEARANCE, { max: '2', 'aria-label': 'Afstand tot het huisje in meter' });
  ui.drift = numInput('drift_cm_per_m', DRIFT_CM_PER_M, { max: '50', 'aria-label': 'Zijwaartse onzekerheid in cm per gelopen meter (sim gemeten; echte robot [ONBEKEND])' });
  ui.laps = numInput('patrol_laps', 1, { step: '1', max: '99', 'aria-label': 'Aantal rondes (0 is tot Stop)' });
  ui.patrolDock = checkInput('patrol_dock', false, 'Na de ronde naar laadstation', 'Rijdt na de laatste ronde naar het laadstation en dokt');
  ui.useDist = checkInput('use_distance', true, 'Afstandssensor gebruiken', 'Obstakelstop (< 15 cm vooruit, niet op de kaart) en afstand bij het dokken');
  ui.patrolBtn = h('button', { type: 'button', class: 'primary', title: 'Rijdt een lus rond het huisje; de route staat groen op de kaart' }, 'Start patrouille');
  ui.previewBtn = h('button', { type: 'button', title: 'Laat de patrouilleroute op de kaart zien' }, 'Toon route');
  ui.goBtn = h('button', { type: 'button', title: 'Klik daarna een punt op de kaart: de robot plant een route en rijdt erheen' }, 'Ga naar punt');
  ui.patrolInfo = h('p', { class: 'note', text: '' });
  ui.dist = h('strong', { class: 'status-value', text: 'niet beschikbaar' });
  ui.distUse = h('p', { class: 'note', text: '' });

  clear(root,
    h('h3', { text: 'Positie' }),
    h('div', { class: 'status-row' }, h('span', { text: 'Geschatte positie' }), ui.pose),
    h('div', { class: 'status-row' }, h('span', { text: 'Bron en leeftijd' }), ui.source),
    h('div', { class: 'status-row' }, h('span', { text: 'Toestand' }), ui.state),
    h('div', { class: 'row', style: 'margin-top:8px' }, ui.locateBtn2, ui.driveBtn, ui.stopBtn),
    ui.progress, ui.path, ui.result,
    h('label', { class: 'check', title: 'Tekent de echte positie van de gesimuleerde robot (alleen bij Simulatie) als gestippelde robot "sim"' }, ui.truthBox, ' Toon echte sim-positie'),
    h('h3', { text: 'Patrouille' }),
    h('div', { class: 'status-row nav-setting' }, h('span', { text: 'Afstand tot het huisje' }), h('span', { class: 'inline' }, ui.clearance, h('span', { text: 'm' }))),
    h('div', { class: 'status-row nav-setting', title: 'Zijwaartse onzekerheid van de positie per gelopen meter sinds de laatste marker-fix; boven 6 cm volgt een nieuwe fix. Sim: gemeten, echte robot [ONBEKEND]' }, h('span', { text: 'Drift (cm per m)' }), h('span', { class: 'inline' }, ui.drift)),
    h('div', { class: 'status-row nav-setting' }, h('span', { text: 'Rondes (0 = tot Stop)' }), h('span', { class: 'inline' }, ui.laps)),
    ui.patrolDock.label,
    h('div', { class: 'row', style: 'margin-top:8px' }, ui.patrolBtn, ui.previewBtn, ui.goBtn),
    ui.patrolInfo,
    h('h3', { text: 'Afstandssensor' }),
    h('div', { class: 'status-row' }, h('span', { text: 'Afstand vooruit' }), ui.dist),
    ui.useDist.label, ui.distUse,
    h('h3', { text: 'Instellingen' }),
    numberRow('Loopsnelheid', 'walk_speed_mps', walkInfo, 'm/s'),
    numberRow('Draaisnelheid', 'turn_rate_dps', turnInfo, 'graden/s'),
    h('p', { class: 'note', text: 'Leeg laten = de waarde van de simulatie, anders een standaardwaarde. Voor de echte robot zijn beide nog te meten.' }),
    h('h3', { text: 'Verloop' }), ui.history);

  function refresh() {
    const w = walkInfo(), t = turnInfo();
    ui.walk_speed_mps.textContent = `${fmt(w.value, 3)} (${w.source})`;
    ui.turn_rate_dps.textContent = `${fmt(t.value, 0)} (${t.source})`;
  }

  setInterval(() => {
    const p = getPose();
    ui.pose.textContent = p ? `${fmt(p.x)} m, ${fmt(p.y)} m, ${fmt(p.heading, 0)}°` : 'onbekend';
    const age = p ? (performance.now() - p.t) / 1000 : null;
    const sourceName = { marker: 'marker', odometry: 'odometrie', manual: 'handmatig', gyro: 'gyro' }[p?.source] || p?.source;
    ui.source.textContent = p ? `${sourceName} · ${age < 10 ? fmt(age, 1) : Math.round(age)} s geleden${p.quality != null ? ` · kwaliteit ${fmt(p.quality)}` : ''}` : '-';
  }, 500);

  // ---- real sim position, only while the robot is the simulation
  const showTruth = () => ui.truthBox.checked;
  try { ui.truthBox.checked = localStorage.getItem(KEY + '.truth') === '1'; } catch { /* default off */ }
  const applyTruthBox = () => { mapApi()?.setShowTruth?.(showTruth()); };
  ui.truthBox.addEventListener('change', () => { try { localStorage.setItem(KEY + '.truth', showTruth() ? '1' : '0'); } catch { /* ignore */ } applyTruthBox(); });
  setTimeout(applyTruthBox, 1500);

  async function pollSim() {
    if (transport !== 'sim') return null;
    try {
      const response = await fetch(SIM_STATUS, { cache: 'no-store' });
      const data = await response.json();
      sim.seen = true;
      sim.hasMapPose = !!data.map_pose;
      const cal = data.calibration;
      if (cal && typeof cal === 'object') {
        // keys as the bridge names them: kwkF_m_s, kwkF_latency_s, kvtL_deg_s, kvtL_latency_s (kvtR is negative)
        const pick = (...res) => { for (const re of res) for (const [k, v] of Object.entries(cal)) if (re.test(k) && Number.isFinite(Math.abs(Number(v))) && Math.abs(Number(v)) > 0) return Math.abs(Number(v)); return null; };
        sim.cal = { walk: pick(/^kwkF.*m_s/i, /walk/i), turn: pick(/^kvtL.*deg_s/i, /turn.*(deg|rate)/i),
          walkDelay: pick(/^kwkF.*latency/i) || 0, turnDelay: pick(/^kvtL.*latency/i) || 0 };
      }
      if (data.camera?.hfov) cameraSettings.hfov = Number(data.camera.hfov) || cameraSettings.hfov;
      setTruth(data.map_pose && Number.isFinite(Number(data.map_pose.x)) ? data.map_pose : null);
      refresh();
      return data;
    } catch {
      return null;   // the bridge is gone: keep the last truth until the connection state says otherwise
    }
  }
  setInterval(pollSim, 500);
  robot.link.addEventListener('state', ({ detail }) => {
    transport = detail.connected ? detail.transport : '';
    if (transport !== 'sim') { setTruth(null); sim.cal = null; sim.hasMapPose = false; }
    else pollSim();
    refresh();
  });
  refresh();

  // ---- run control: one run at a time, everything cancellable
  let run = null;
  const busy = () => !!run;
  function newRun(name) {
    const r = { name, cancelled: false, reason: '' };
    r.promise = new Promise((_, reject) => { r.cancel = reason => { if (r.cancelled) return; r.cancelled = true; r.reason = reason; reject(new Cancelled(reason)); }; });
    r.promise.catch(() => {});
    return r;
  }
  const check = () => { if (run?.cancelled) throw new Cancelled(run.reason); };
  const guard = promise => run ? Promise.race([promise, run.promise]) : promise;
  const sleep = ms => guard(new Promise(resolve => setTimeout(resolve, ms)));

  function stop(reason = 'Gestopt door de gebruiker') { run?.cancel(reason); }
  window.addEventListener('keydown', event => { if (event.key === 'Escape' && run) { stop('Gestopt met Esc'); } });
  ui.stopBtn.addEventListener('click', () => stop());

  function setBusyUi(on) {
    for (const b of [ui.driveBtn, ui.locateBtn2, ui.patrolBtn, ui.goBtn, $('#locateBtn'), $('#markersDetect')]) if (b) b.disabled = on;
    ui.stopBtn.hidden = !on;
    const outer = $('#locateStop'); if (outer) outer.hidden = !on;
  }

  // ---- distance sensor (GET /api/camera/status -> distance {cm, sensor, age_s}); missing or stale = "not available"
  const useDistance = () => ui.useDist.input.checked;
  function freshDistance() {   // metres or null
    const d = S.dist;
    if (!d || d.cm == null || !Number.isFinite(Number(d.cm))) return null;
    const age = (performance.now() - d.at) / 1000 + (Number(d.age_s) || 0);
    return age < DIST_FRESH_S ? Number(d.cm) / 100 : null;
  }
  let distBusy = false;
  async function pollDistance() {
    if (distBusy) return;
    distBusy = true;
    try {
      const status = await api('/api/camera/status');
      S.dist = status.state === 'streaming' && status.distance ? { ...status.distance, at: performance.now() } : null;
    } catch { S.dist = null; }
    distBusy = false;
    const cm = freshDistance();
    ui.dist.textContent = cm === null ? 'niet beschikbaar' : `${fmt(cm * 100, 0)} cm (${S.dist.sensor || 'sensor'}, ${fmt(S.dist.age_s ?? 0, 1)} s oud)`;
    ui.distUse.textContent = cm === null ? 'Zonder afstand rijdt de robot op de kaart en de markers.' : (useDistance() ? `Gebruikt voor: obstakelstop onder ${OBSTACLE_CM} cm en de laatste dokstappen.${S.distNote ? ' ' + S.distNote : ''}` : 'Aanwezig maar uitgezet: niet gebruikt.');
  }
  setInterval(pollDistance, 250);

  /** Distance the map predicts ahead of the camera along the heading (m), or null. */
  function mapRange(map, dock) {
    const f = S.distForward ?? cameraSettings.forward ?? 0.1;
    return expectedRange(map, dock, S.x + f * Math.cos(rad(S.heading)), S.y + f * Math.sin(rad(S.heading)), S.heading);
  }

  async function send(command) {
    if (!ALLOWED.test(command)) throw new Error(`Commando niet toegestaan voor de navigatie: ${command}`);
    if (!robot.connected) throw new Error('De robot is niet verbonden. Kies Simulatie (of verbind de robot).');
    await robot.command(command);
  }

  // ---- motion with dead reckoning
  // The robot starts moving only after the start delay of the gait (kwkF about 0.2 s, kvtL about 1.2 s in the sim).
  function integrate(now, dt, gyroHeading) {
    const m = S.motion;
    if (!m) return;
    const before = S.heading;
    const moving = Math.max(0, Math.min(dt, (now - m.startedAt) / 1000 - m.delay));  // seconds of the last dt in which it moved
    if (gyroHeading != null) S.heading = gyroHeading;
    else if (m.kind === 'turn') S.heading = norm(S.heading + m.sign * turnRate() * moving);
    S.turned += diff(S.heading, before);
    S.hist.push({ t: now, turned: S.turned });
    if (S.hist.length > 80) S.hist.shift();
    if (m.kind === 'walk') {
      const mid = before + diff(S.heading, before) / 2, step = walkSpeed() * m.sign * moving;
      S.x += step * Math.cos(rad(mid)); S.y += step * Math.sin(rad(mid));
      S.sinceFix += Math.abs(step);
    }
    publish();
  }

  const gyroHeading = imu => (imu && S.yawRef && Number.isFinite(imu.yaw)) ? norm(S.yawRef.heading + norm(imu.yaw - S.yawRef.yaw)) : null;

  // Also standing still the body can keep turning for seconds after a stop (the sim's turn coasts on at a few degrees
  // per second): follow the gyro at all times, or the believed heading is off by the time the next step starts.
  let idleBusy = false;
  setInterval(async () => {
    if (idleBusy || S.motion || !S.yawRef || !S.known || !robot.connected) return;
    idleBusy = true;
    try {
      const imu = await robot.freshImu(400).catch(() => null);
      const h = gyroHeading(imu), d = h === null ? 0 : diff(h, S.heading);
      if (h !== null && !S.motion && Math.abs(d) > 0.3) { S.heading = h; S.turned += d; S.hist.push({ t: performance.now(), turned: S.turned }); if (S.hist.length > 80) S.hist.shift(); publish(); }
    } finally { idleBusy = false; }
  }, 300);

  async function motionLoop(m) {
    while (m.active) {
      const imu = S.yawRef ? await robot.freshImu(350).catch(() => null) : null;
      if (!m.active) break;
      // fallen over (the gyro reports a pitch or roll far from level): stop at once instead of walking on its back
      if (imu && (Math.abs(imu.pitch) > 60 || Math.abs(imu.roll) > 60)) { stop(`De robot is gevallen (pitch ${fmt(imu.pitch, 0)}°, roll ${fmt(imu.roll, 0)}°). Zet hem rechtop en probeer opnieuw.`); }
      const now = performance.now(), dt = (now - m.last) / 1000;
      m.last = now;
      integrate(now, dt, gyroHeading(imu));
      if (m.kind === 'walk' && m.sign > 0 && useDistance() && !S.obstacle) checkObstacle(m);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  }

  /** Walking forward: a fresh reading below 15 cm that the map does not explain is an obstacle: stop the walk. */
  function checkObstacle(m) {
    const d = freshDistance();
    if (d === null || d * 100 >= OBSTACLE_CM || performance.now() - m.startedAt < (m.delay + 0.3) * 1000) return;
    const map = S.runMap;
    const predicted = map ? mapRange(map, S.runDock) : null;
    if (predicted !== null && predicted * 100 < d * 100 + 8) return;   // the map has a wall or the dock right there
    S.obstacle = { cm: d * 100, predicted };
    say(`Obstakel op ${fmt(d * 100, 0)} cm vooruit${predicted === null ? ' (de kaart verwacht niets)' : ` (de kaart verwacht ${fmt(predicted * 100, 0)} cm)`}: stoppen`);
    m.wake?.();
  }

  /** After an obstacle stop: wait 2 s and look again. 'clear' = gone, 'replan' = still there (it is now on the map for the planner). */
  async function handleObstacle() {
    const first = S.obstacle;
    S.obstacle = null;
    setState('Obstakel: wachten');
    await sleep(2000);
    await pollDistance();
    const d = freshDistance();
    const predicted = S.runMap ? mapRange(S.runMap, S.runDock) : null;
    if (d === null || d * 100 >= OBSTACLE_CM || (predicted !== null && predicted * 100 < d * 100 + 8)) { say('Obstakel is weg: verder'); setState('Rijden'); return 'clear'; }
    // maybe not an obstacle but a wrong position (the map says free space where the sensor sees something): look at the markers
    if (await cameraOn() && S.runMap?.markers?.length) {
      const before = { x: S.x, y: S.y };
      let fixed = false;
      try { fixed = await quickFix(); } catch (error) { if (error instanceof Cancelled) throw error; }
      const range = S.runMap ? mapRange(S.runMap, S.runDock) : null;
      if (fixed && Math.hypot(S.x - before.x, S.y - before.y) > 0.1 && range !== null && range * 100 < d * 100 + 8) {
        say(`De positie was ${fmt(Math.hypot(S.x - before.x, S.y - before.y) * 100, 0)} cm verkeerd: geen obstakel, de route opnieuw plannen`);
        setState('Rijden');
        return 'replan';
      }
    }
    if (S.extras.length >= 3) throw new Error('Obstakel');
    const f = S.distForward ?? cameraSettings.forward ?? 0.1, reach = f + d + 0.09;
    S.extras.push({ id: 'obstakel-' + S.extras.length, kind: 'obstacle', x: S.x + reach * Math.cos(rad(S.heading)), y: S.y + reach * Math.sin(rad(S.heading)), w: 0.18, h: 0.18 });
    say(`Obstakel blijft staan (${fmt(d * 100, 0)} cm): de route opnieuw plannen`);
    setState('Rijden');
    return 'replan';
  }

  async function startMotion(kind, command, sign) {
    if (S.motion) await stopMotion();
    if (!S.yawRef) await guard(syncGyro());
    check();
    await send(command);
    const m = S.motion = { kind, sign, command, active: true, last: performance.now(), startedAt: performance.now(), delay: kind === 'walk' ? walkDelay() : turnDelay() };
    m.loop = motionLoop(m);
    return m;
  }

  async function stopMotion() {
    const m = S.motion;
    if (!m) return;
    m.active = false;
    try { await send('kbalance'); } catch (error) { log(`kbalance mislukt: ${error.message}`); }
    await m.loop;
    // The gait does not stop at once (a turn coasts on for a second or so): read the gyro until the heading is steady.
    let steady = 0, previous = null;
    for (let k = 0; k < 8 && steady < 2; k++) {
      await new Promise(resolve => setTimeout(resolve, m.kind === 'turn' ? 350 : 150));
      const now = performance.now();
      const imu = S.yawRef ? await robot.freshImu(500).catch(() => null) : null;
      const heading = gyroHeading(imu);
      integrate(now, (now - m.last) / 1000, heading);
      m.last = now;
      if (heading === null) break;
      steady = previous !== null && Math.abs(diff(heading, previous)) < 0.7 ? steady + 1 : 0;
      previous = heading;
      if (m.kind !== 'turn') break;
    }
    S.motion = null;
  }

  async function walkDistance(metres) {
    if (metres <= 0.005) return;
    S.obstacle = null;
    const m = await startMotion('walk', 'kwkF', 1);
    try {
      await guard(new Promise(resolve => { const t = setTimeout(resolve, (metres / walkSpeed() + walkDelay()) * 1000); m.wake = () => { clearTimeout(t); resolve(); }; }));
    } finally { await stopMotion(); }
    return !S.obstacle;   // false: stopped early for an obstacle (S.obstacle says what)
  }

  /** Turn the body `delta` degrees (+ left, counter-clockwise) with kvtL / kvtR bursts, using the gyro when it answers. */
  async function turnBy(delta) {
    if (Math.abs(delta) < 2) return;
    const sign = delta > 0 ? 1 : -1, target = norm(S.heading + delta), lead = Math.max(1.5, turnRate() * 0.3);   // the gait coasts on a little after kbalance
    const started = performance.now(), limit = (Math.abs(delta) / turnRate()) * 2200 + 2500 + turnDelay() * 1000;
    await startMotion('turn', sign > 0 ? 'kvtL' : 'kvtR', sign);
    try {
      for (;;) {
        await sleep(60);
        if (diff(target, S.heading) * sign <= lead) break;
        if (performance.now() - started > limit) break;
      }
    } finally { await stopMotion(); }
  }

  async function faceHeading(target, tolerance = HEADING_TOL) {
    let stuck = 0;
    for (let i = 0; i < 6; i++) {
      check();
      const error = diff(target, S.heading);
      if (Math.abs(error) <= tolerance) return true;
      const before = S.turned;
      await turnBy(error);
      // the gyro says the body hardly turned although it was told to: blocked (against the dock or a fence)?
      if (Math.abs(S.turned - before) < 3 && Math.abs(error) > 15 && ++stuck >= 2) throw new Error('De robot draait niet (vast?)');
    }
    return Math.abs(diff(target, S.heading)) <= tolerance * 1.5;
  }

  // ---- camera and markers
  const mapName = () => getMap()?.current()?.name || '';
  async function cameraFrame() {
    const status = await guard(api('/api/camera/status'));
    return status.state === 'streaming' && status.frame > 0 ? status.frame : null;
  }
  async function freshFrames(n = 2, timeoutMs = 4000) {
    const first = await cameraFrame();
    if (first === null) throw new Error('De camera staat niet aan. Verbind de camera (bv. wifi 127.0.0.1) en probeer opnieuw.');
    const end = performance.now() + timeoutMs;
    while (performance.now() < end) {
      const now = await cameraFrame();
      if (now !== null && now >= first + n) return;
      await sleep(120);
    }
  }
  const cameraOn = async () => { try { return (await api('/api/camera/status')).state === 'streaming'; } catch { return false; } };

  /** Neck straight again, and WAIT: the next move (a turn gait starts at once in the sim) or picture must not overtake it:
   *  a frame taken while the neck still looks 38 degrees aside, read as neck 0, gives a heading that is 38 degrees wrong. */
  async function neckHome() {
    if (S.neck === 0 || !robot.connected) return;
    try { await send('m 0 0'); S.neck = 0; await sleep(700); } catch { /* ignore */ }
  }

  /** One marker look at a neck angle (null: leave the neck where it is): waits for the neck and two new pictures. */
  async function detectAt(neck) {
    if (!mapName()) throw new Error('Kies of bewaar eerst een kaart met markers: de positie wordt tegen de opgeslagen kaart berekend.');
    if (neck !== null && neck !== S.neck) { await send(`m 0 ${Math.round(neck)}`); S.neck = neck; await sleep(650); }
    await freshFrames(2);
    check();
    const data = await guard(api(`/api/markers/detect?map=${encodeURIComponent(mapName())}&neck=${encodeURIComponent(S.neck || 0)}`));
    check();
    return data;
  }

  // (the brief said 2 markers; in the sim every 2-marker fix below quality 0.5 was 0.3 to 0.7 m off, so 3 markers are asked)
  // (a blind single-marker fix was 80 cm off in the sim, so at least 2 markers are asked)
  // and the nearest one at least MIN_SIDE_PX wide: far small markers give a mirrored pose (heading 100+ degrees wrong) in the sim
  const MIN_SIDE_PX = 50;  // the nearest marker must be at least this wide (about 0.7 m for a 10 cm marker): a fix from markers 0.9 m away was 36 cm off
  const withSide = data => data?.robot ? { ...data.robot, maxSide: Math.max(0, ...(data.detections || []).map(d => d.side_px || 0)) } : null;
  const good = r => !!r && r.markers >= 2 && (r.quality >= 0.5 || (r.markers >= 3 && r.quality >= 0.3)) && (r.maxSide === undefined || r.maxSide >= MIN_SIDE_PX);
  const better = (a, b) => !b || (a.quality > b.quality) || (a.quality === b.quality && a.markers > b.markers);

  /** Look from -60 to +60 degrees of neck; stops at the first good fix. Returns the best fix {...robot, turnAt} or null. */
  async function sweep(angles = NECK_BLIND, label = 'Nek draaien') {
    let best = null;
    try {
      for (const angle of angles) {
        say(`${label}: nek ${angle}°`);
        const data = await detectAt(angle);
        const r = withSide(data);
        const ids = (data.detections || []).map(d => '#' + d.id).join(' ');
        if (ids) say(`Gezien bij nek ${angle}°: ${ids}${r ? ` · kwaliteit ${fmt(r.quality)}` : ''}`);
        if (r && better(r, best)) best = { ...r, turnAt: S.turned, neck: angle };
        if (good(best)) break;
      }
    } finally {
      await neckHome();
    }
    return best;
  }

  // A weak fix (one small marker far away) places the robot well but its heading is poor: then only the position is used
  // and the gyro/odometry heading is kept (positionOnly).
  function applyFix(fix, why, positionOnly = false) {
    const multi = (fix.markers >= 2 || fix.joint_fit) && !fix.ambiguous;
    if (!multi && S.yawRef && S.offsets.length) positionOnly = true;   // a single marker never changes the heading once the gyro offset is known
    const heading = positionOnly ? S.heading : norm(fix.heading + (S.turned - fix.turnAt));  // the body may have turned since that picture
    S.pendingOffset = (multi && !positionOnly) ? heading : null;       // syncGyro turns it into an offset sample
    S.sinceFix = 0; S.rej = null; S.fixes++;
    setPose({ x: fix.x, y: fix.y, heading, source: 'marker', quality: fix.quality });
    say(`${why}: ${fmt(fix.x)} m, ${fmt(fix.y)} m, ${fmt(heading, 0)}°${positionOnly ? ' (alleen positie)' : ''} (kwaliteit ${fmt(fix.quality)}, ${fix.markers} marker${fix.markers === 1 ? '' : 's'})`);
  }

  /** "Zoek mijn positie": neck sweep, then turn the body 30 degrees and look again, up to a full turn. */
  const resetNeck = () => neckHome();
  const turnedAt = t => { for (let i = S.hist.length - 1; i >= 0; i--) if (S.hist[i].t <= t) return S.hist[i].turned; return S.hist.length ? S.hist[0].turned : S.turned; };

  /** a) Predictive look: from the rough pose, turn the neck (or the body) to where the map says most markers are. */
  async function predictiveLook(map) {
    const hfov = cameraSettings.hfov || 53;
    const cands = rankDirections(map, { x: S.x, y: S.y, heading: S.heading }, hfov).filter(c => Math.abs(c.theta) <= 100).slice(0, 2);
    if (!cands.length) return null;
    let weak = null;
    for (const c of cands) {
      check();
      let theta = c.theta;
      const world = norm(S.heading + theta);
      if (Math.abs(theta) > 60) {   // out of the neck's reach: turn the body so that the neck can do the rest
        const body = theta - Math.sign(theta) * 30;
        say(`Voorspeld: markers ${c.ids.map(i => '#' + i).join(' ')} liggen ${fmt(theta, 0)}° van de kijkrichting: lijf ${fmt(body, 0)}° draaien`);
        await turnBy(body); await sleep(200);
        theta = diff(world, S.heading);
      } else say(`Voorspeld: markers ${c.ids.map(i => '#' + i).join(' ')} bij ${fmt(theta, 0)}°: nek erheen`);
      const neck = Math.max(-75, Math.min(75, theta / NECK_YAW));
      const data = await detectAt(neck);
      const r = withSide(data);
      if (r && good(r)) return { ...r, turnAt: S.turned, neck };
      if (r && r.markers >= 1 && r.quality >= 0.6 && !r.ambiguous && S.yawRef && getPose()?.source !== 'odometry') return { ...r, turnAt: S.turned, neck, positionOnly: true };
      if (r && (!weak || better(r, weak))) weak = r;
    }
    return null;
  }

  /** b) Turn the body continuously (left) and ask for markers all the time; stop as soon as a good fix arrives. */
  async function turnSearching(maxDeg, trusted) {
    await resetNeck();
    let found = null, weak = null, lastFrame = -1;
    const start = S.turned, limit = (maxDeg / turnRate()) * 2200 + 4000 + turnDelay() * 1000, began = performance.now();
    say(`Draaien en zoeken (hoogstens ${fmt(maxDeg, 0)}°)`);
    await startMotion('turn', 'kvtL', 1);
    try {
      while (S.turned - start < maxDeg && performance.now() - began < limit) {
        check();
        const asked = performance.now();
        let data = null;
        try { data = await guard(api(`/api/markers/detect?map=${encodeURIComponent(mapName())}&neck=0`)); } catch (error) { if (error instanceof Cancelled) throw error; await sleep(150); continue; }
        if (data.frame === lastFrame) { await sleep(60); continue; }
        lastFrame = data.frame;
        const r = withSide(data);
        if (!r) continue;
        // the picture is older than the request: the body turned on since; turnAt makes applyFix add that turn
        const fix = { ...r, turnAt: turnedAt(asked - 220), neck: 0 };
        if (good(r) || (trusted && r.markers >= 1 && r.quality >= 0.6)) { found = fix; break; }
        if ((r.quality >= 0.3 || r.markers >= 2) && (!weak || better(r, weak))) weak = fix;
      }
    } finally { await stopMotion(); }
    if (found) {
      say(`Goede fix tijdens het draaien (${fmt(S.turned - start, 0)}° gedraaid)`);
      // the turn has stopped: a look from standing still must agree with the fix taken in motion (a wrong pair of far
      // markers can give a good-looking fix); then the standing one is used because it is more exact
      let conf = null;
      try { const data = await detectAt(0); const wr = withSide(data); if (wr && good(wr)) conf = { ...wr, turnAt: S.turned, neck: 0 }; } catch (error) { if (error instanceof Cancelled) throw error; }
      if (!conf) {   // the markers left the picture while the body coasted on: look a little to both sides
        try { const s = await sweep([30, -30], 'Controle na het draaien'); if (good(s)) conf = { ...s, turnAt: S.turned }; } catch (error) { if (error instanceof Cancelled) throw error; }
      }
      const movedHeading = norm(found.heading + (S.turned - found.turnAt));
      if (conf && Math.hypot(conf.x - found.x, conf.y - found.y) < 0.15 && Math.abs(diff(conf.heading, movedHeading)) < 25) return conf;
      if (trusted || found.markers >= 3) return found;
      say(conf ? 'De fix klopt niet met de controle: verder zoeken' : 'Geen controlebeeld na het stoppen: verder zoeken');
      if (maxDeg - (S.turned - start) > 40) { const again = await turnSearching(maxDeg - (S.turned - start), trusted); if (again) return again; }
      return { ...found, weakFix: true };   // a full turn found nothing better: the unconfirmed fix is better than none
    }
    return weak ? { ...weak, weakFix: true } : null;
  }

  /** Standing still: look at neck 0, +30, -30. Accept >=2 markers, or 1 non-ambiguous marker within 10 cm of the odometry. */
  async function standingFix() {
    try {
      for (const neck of [0, 30, -30]) {
        check();
        const r = withSide(await detectAt(neck));
        if (!r || r.quality < 0.3) continue;
        const agrees = S.known && Math.hypot(r.x - S.x, r.y - S.y) <= 0.10;
        // lost (blind search): the odometry means nothing, so a NEAR single marker (>= MIN_SIDE_PX wide, quality >= 0.5, unambiguous) counts
        const near = r.markers === 1 && !r.ambiguous && r.quality >= 0.5 && (r.maxSide ?? 0) >= MIN_SIDE_PX;
        if (r.markers >= 2 || (r.markers === 1 && !r.ambiguous && agrees) || near) return { ...r, turnAt: S.turned, neck };
      }
    } finally { await neckHome(); }
    return null;
  }

  async function locateSelf() {
    const turnedAtStart = S.turned, map = getMap()?.current();
    // a) a rough pose exists: look where markers should be
    if (S.known && map?.markers?.length) {
      const fix = await predictiveLook(map);
      await resetNeck();
      if (fix) { applyFix(fix, 'Positie gevonden (voorspelde blik)', !!fix.positionOnly); await syncGyro(); return fix; }
      say('Voorspelde blik gaf geen positie: blind zoeken');
    }
    // c) blind: 3 neck positions, then b) a continuous body turn with detection
    let best = await sweep(NECK_BLIND, 'Zoeken');
    if (!good(best)) {
      const turned = await turnSearching(380, false);
      if (turned && (good(turned) || !best || better(turned, best))) best = turned;
    }
    if (!best) { say(`Geen marker gezien in een hele draai (${fmt(S.turned - turnedAtStart, 0)}°).`); return null; }
    if (!good(best)) {
      // A single-marker or weak fix taken while turning is not trusted (the sim's turn drifts sideways for seconds): stand
      // still and look again; 2 markers, or 1 non-ambiguous marker that agrees with the odometry within 10 cm.
      say('Zwakke fix tijdens het draaien: stilstaand opnieuw kijken');
      let stand = await standingFix();
      if (!stand) {
        const again = await turnSearching(380, false);
        if (again && good(again)) best = again; else stand = await standingFix();
      }
      if (stand) best = stand;
      if (!good(best) && !stand) { say('Geen betrouwbare fix na stilstaan: positie niet overgenomen.'); return null; }
    }
    applyFix(best, 'Positie gevonden');
    await syncGyro();
    return best;
  }

  async function quickFix(forceBetter = false) {
    // c) predictive look: standing still, the neck turns to where the map says markers are near (<= 1.2 m, seen from < 50 degrees)
    const pmap = getMap()?.current(), tried = [];
    if (pmap?.markers?.length && S.known) {
      const angles = rankDirections(pmap, { x: S.x, y: S.y, heading: S.heading }, cameraSettings.hfov || 53, 1.2, 50).slice(0, 3)
        .map(c => Math.round(Math.max(-90, Math.min(90, c.theta / NECK_YAW))));
      if (angles.length) {
        tried.push(...angles);
        const predicted = await sweep([...new Set(angles)], 'Voorspelde blik');
        if (good(predicted) && plausible(predicted, 'Bijsturen (voorspeld)')) { applyFix(predicted, 'Positie bijgesteld (voorspeld)', false); await syncGyro(); return true; }
      }
    }
    const data = await detectAt(0);
    let fix = data.robot && data.robot.quality >= 0.3 ? { ...data.robot, turnAt: S.turned } : null;
    // a corner or goal fix must correct the heading too, and one marker cannot: look round for a 2-marker fix
    const seeking = forceBetter && !good(withSide(data));
    // beside the path the markers hang to the side: look further round than the search does (neck range is 90 degrees)
    if (!fix || seeking) {
      const single = fix;   // look first where the map says markers are (from the odometry pose), else round about
      const map = getMap()?.current();
      const guess = map?.markers?.length ? rankDirections(map, { x: S.x, y: S.y, heading: S.heading }, cameraSettings.hfov || 53).slice(0, 3)
        .map(c => Math.round(Math.max(-90, Math.min(90, c.theta / NECK_YAW)))).filter(a => Math.abs(a) > 8) : [];
      const angles = [...new Set([...guess, -60, 60, -90, 90, -30, 30])].filter(a => !tried.some(b => Math.abs(a - b) < 12)).slice(0, 4);   // do not look again where the predictive look already looked
      fix = (angles.length ? await sweep(angles, 'Bijsturen met de nek') : null) || single;
    }
    if (!fix && data.robot) fix = { ...data.robot, turnAt: S.turned };
    if (!fix || fix.quality < 0.3) return false;   // weak single-marker fixes (quality 0.1-0.3) moved the pose by 20-70 cm in the sim
    // one marker only counts when it is unambiguous and agrees with the odometry within 10 cm (one far/oblique marker was 15-40 cm off)
    // (the sim's walk veers sideways, so a NEAR unambiguous marker - >= MIN_SIDE_PX wide, quality >= 0.5 - may overrule the odometry)
    const nearOne = !fix.ambiguous && fix.quality >= 0.5 && (fix.maxSide ?? 0) >= MIN_SIDE_PX;
    // a) the window in which one marker may overrule the odometry follows the uncertainty (2.5 sigma, at least 10 cm) for a good single marker
    const agree = fix.quality >= 0.5 ? Math.max(0.10, 2.5 * uncertainty()) : 0.10;
    if (fix.markers < 2 && !fix.joint_fit && !nearOne && (fix.ambiguous || Math.hypot(fix.x - S.x, fix.y - S.y) > agree)) { say('Bijsturen: een enkele marker wijkt te veel af van de odometrie: genegeerd'); return false; }
    if (!plausible(fix, 'Bijsturen')) return false;
    // the heading of ONE marker can be 30 degrees off (face-on view): keep the gyro heading unless two markers agree
    applyFix(fix, 'Positie bijgesteld', fix.quality < 0.3 || (fix.markers < 2 && S.yawRef !== null));
    await syncGyro();
    return true;
  }

  // ---- public run wrappers
  async function execute(name, body, { limitMs = TOTAL_LIMIT_MS } = {}) {
    if (run) { toast('De navigatie is al bezig. Stop eerst (Esc).', true); return; }
    run = newRun(name);
    const timer = setTimeout(() => stop(`Afgebroken: ${Math.round(limitMs / 60000)} minuten verstreken`), limitMs);
    ui.result.textContent = '';
    setBusyUi(true);
    ov.plan = null; ov.approach = null; showOverlay();
    S.extras = []; S.obstacle = null; S.distNote = '';
    S.runMap = getMap()?.current() || null;
    S.runDock = null;
    try { S.runDock = S.runMap ? findDock(S.runMap) : null; } catch { /* a map without dock: no dock in the range model */ }
    let aborted = false;
    try {
      if (!robot.connected) throw new Error('De robot is niet verbonden. Klik Simulatie (of verbind de robot).');
      try {
        const s = await api('/api/settings');
        if (s.camera) cameraSettings = { hfov: Number(s.camera.hfov) || 53, forward: Number(s.camera.forward) ?? 0.1 };
        S.distForward = Number.isFinite(Number(s.distance?.forward)) ? Number(s.distance.forward) : null;
      } catch { /* defaults */ }
      if (!await cameraOn()) say('Let op: de camera staat niet aan; de robot rijdt dan alleen op schatting.');
      S.neck = null;
      await syncGyro();
      await body();
    } catch (error) {
      aborted = true;
      const text = error instanceof Cancelled ? `Afgebroken: ${error.message}` : `Afgebroken: ${error.message}`;
      setState('Afgebroken');
      say(text);
      clear(ui.result, h('p', { class: 'warn-text', role: 'alert', text }));
      toast(text, true);
    } finally {
      clearTimeout(timer);
      try { await stopMotion(); } catch { /* already stopped */ }
      if (aborted && robot.connected) { try { await send('kbalance'); } catch { /* ignore */ } }
      await neckHome();
      run = null;
      setBusyUi(false);
      if (!aborted) setState('Rust');
    }
  }

  const locate = () => execute('locate', async () => {
    setState('Zoeken');
    const fix = await locateSelf();
    if (!fix) throw new Error('Geen marker gevonden: richt de robot op een ruimte met markers en probeer opnieuw.');
    setState('Rust');
    clear(ui.result, h('p', { class: 'note', text: 'Positie gevonden en op de kaart gezet.' }));
  }, { limitMs: 3 * 60 * 1000 });

  // ---- drive to the dock
  function findDock(map) {
    const dock = (map.items || []).find(i => i.kind === 'dock');
    if (!dock) throw new Error('Deze kaart heeft geen dock. Teken eerst een Dock op de kaart.');
    const heading = Number(dock.heading) || 0;
    const ux = Math.cos(rad(heading)), uy = Math.sin(rad(heading));
    // The marker the robot drives at: one right on the dock axis, in front of the dock (several labels may say "dock":
    // marker 8 "boven dock" is beside the axis). Else a marker labelled Dock, else the nearest one.
    const onAxis = (map.markers || []).map(m => {
      const dx = m.x - dock.x, dy = m.y - dock.y;
      return { m, along: dx * ux + dy * uy, lateral: Math.abs(-dx * uy + dy * ux) };
    }).filter(c => c.along > 0.05 && c.along < 1.0 && c.lateral < 0.08).sort((a, b) => a.along - b.along)[0];
    let marker = onAxis?.m || (map.markers || []).find(m => /dock/i.test(m.label || ''));
    if (!marker) {
      const near = (map.markers || []).map(m => ({ m, d: Math.hypot(m.x - dock.x, m.y - dock.y) })).sort((a, b) => a.d - b.d)[0];
      if (near && near.d < 0.5) marker = near.m;
    }
    const approach = dock.approach && Number.isFinite(Number(dock.approach.x))
      ? { x: Number(dock.approach.x), y: Number(dock.approach.y), explicit: true }
      : { x: dock.x - APPROACH_DISTANCE * Math.cos(rad(heading)), y: dock.y - APPROACH_DISTANCE * Math.sin(rad(heading)) };
    return { x: dock.x, y: dock.y, heading, approach, marker };
  }

  class Replan extends Error {}
  async function driveLeg(target, tolerance, label, allowReplan = true, { forceFix = false, from = null } = {}) {
    let preFixed = false;
    for (let step = 0; step < 60; step++) {
      check();
      const dx = target.x - S.x, dy = target.y - S.y, distance = Math.hypot(dx, dy);
      if (distance <= tolerance) return;
      // a) before a leg into a narrow corridor the pose must be good: look at the markers first (standing still)
      if (!preFixed && target.narrow && S.yawRef && uncertainty() > NARROW_UNC_M && await cameraOn()) {
        preFixed = true;
        say(`${label}: smalle gang, onzekerheid ${fmt(uncertainty() * 100, 0)} cm: eerst een marker-fix`);
        try { await quickFix(); } catch (error) { if (error instanceof Cancelled) throw error; }
        continue;
      }
      // b) pure pursuit: aim from the CURRENT pose at a carrot LOOKAHEAD ahead of our projection on the planned segment (not at a stale heading)
      let aimX = target.x, aimY = target.y;
      if (from) {
        const sx = target.x - from.x, sy = target.y - from.y, len = Math.hypot(sx, sy);
        if (len > 1e-6) { const along = Math.min(len, Math.max(0, ((S.x - from.x) * sx + (S.y - from.y) * sy) / len) + LOOKAHEAD); aimX = from.x + sx / len * along; aimY = from.y + sy / len * along; }
      }
      const bearing = deg(Math.atan2(aimY - S.y, aimX - S.x));
      if (Math.abs(diff(bearing, S.heading)) > REAIM_TOL) { say(`${label}: draaien naar ${fmt(bearing, 0)}°`); await faceHeading(bearing, REAIM_TOL); }
      const burst = Math.min(MAX_BURST, distance);
      say(`${label}: ${fmt(burst)} m lopen (nog ${fmt(distance)} m)`);
      if (!await walkDistance(burst)) {
        const outcome = await handleObstacle();
        if (outcome === 'replan') { if (allowReplan) throw new Replan(); throw new Error('Obstakel'); }
        continue;
      }
      if (!await cameraOn()) continue;
      // a) only look at the markers when the estimated lateral uncertainty has grown past FIX_UNC_M (gyro heading, odometry distance until then)
      // (a forced fix - a corner - is taken on the last burst, not after every burst of the leg)
      const arriving = distance - burst <= tolerance + 0.03;
      if ((!forceFix || !arriving) && S.yawRef && uncertainty() <= FIX_UNC_M) { say(`${label}: geen markercontrole (onzekerheid ${fmt(uncertainty() * 100, 0)} cm, ${fmt(S.sinceFix * 100, 0)} cm gelopen sinds de laatste fix)`); continue; }
      const before = { x: S.x, y: S.y };
      const fixed = await quickFix(forceFix);
      // a fix that moves the robot far (the first position was wrong): the route was planned from the wrong place
      if (fixed && Math.hypot(S.x - before.x, S.y - before.y) > 0.3 && allowReplan) throw new Replan();
      // lost = the estimated uncertainty has grown past ~15 cm (at the default drift: 1.9 m without a fix), not earlier:
      // a blind search turns the body for minutes and walks it away from where it was
      if (!fixed && S.sinceFix > Math.max(forceFix ? 0.8 : 1.0, driftRate() > 0 ? 0.15 / driftRate() : 0)) {
        setState('Positie kwijt: zoeken');
        if (!await locateSelf()) throw new Error('Lokalisatie kwijt: geen marker gevonden na een volledige draai.');
        setState('Rijden');
      }
    }
    throw new Error(`Punt ${label} niet bereikt na veel pogingen.`);
  }

  // ---- overlay on the map: dock route (cyan), patrol loop (green), goal
  const ov = { plan: null, approach: null, dock: null, patrol: null, goal: null };
  function showOverlay() {
    mapApi()?.setNavOverlay?.(ov.plan || ov.patrol || ov.goal ? { points: ov.plan?.points || [], approach: ov.approach, dock: ov.dock, patrol: ov.patrol, goal: ov.goal } : null);
  }
  const withExtras = map => (S.extras.length ? { ...map, items: [...(map.items || []), ...S.extras] } : map);

  /** Plan from here to `goal` and drive it; replans when the pose jumps or an obstacle stays. `fixAt(i, last)` says where a marker fix is forced. */
  async function driveRoute(map, dock, goal, { tolerance = 0.15, label = 'Punt', forceLast = true, forceAll = false } = {}) {
    for (let attempt = 0; attempt < 5; attempt++) {
      setState('Plannen');
      let plan = planRoute(withExtras(map), dock, { x: S.x, y: S.y }, goal);
      for (let again = 0; plan.start && again < 3; again++) {   // the position is impossible (inside the hut): a bad fix
        say('De positie ligt in een obstakel: dat was een slechte fix. Opnieuw zoeken.');
        await turnBy(40);
        if (!await locateSelf()) throw new Error('Positie onbekend en geen marker gevonden.');
        plan = planRoute(withExtras(map), dock, { x: S.x, y: S.y }, goal);
      }
      if (plan.error) throw new Error(S.extras.length ? 'Obstakel: geen weg om het obstakel heen' : plan.error);
      ov.plan = { points: plan.points }; showOverlay();
      ui.path.textContent = `Route: ${plan.points.length - 1} stuk${plan.points.length === 2 ? '' : 'ken'}, ${fmt(plan.length)} m, ${plan.cells} rastercellen van 2 cm.`;
      say(ui.path.textContent);
      setState('Rijden');
      let replan = false;
      try {
        for (let i = 1; i < plan.points.length; i++) {
          const last = i === plan.points.length - 1;
          await driveLeg(last ? { ...plan.points[i], narrow: goal.narrow } : plan.points[i], last ? tolerance : 0.08, `${label} ${i}/${plan.points.length - 1}`, attempt < 4, { forceFix: forceAll || (last && forceLast), from: plan.points[i - 1] });
          if (!last) {   // far off the planned line (a fix moved the pose): plan again from here
            const a = plan.points[i], b = plan.points[i + 1];
            if (distToSegment(S.x, S.y, a.x, a.y, b.x, b.y) > 0.3) { replan = true; say('Ver van de route: opnieuw plannen'); break; }
          }
        }
      } catch (error) {
        if (!(error instanceof Replan)) throw error;
        replan = true;
        say('De route opnieuw plannen');
      }
      if (!replan) return;
    }
    throw new Error('Route kwijt: te vaak opnieuw gepland.');
  }

  async function ensurePose() {
    if (!getPose() || !S.known) {
      setState('Zoeken');
      say('Positie onbekend: eerst zoeken.');
      if (!await locateSelf()) throw new Error('Positie onbekend en geen marker gevonden.');
    }
  }

  // Odometry is good to a few centimetres, a marker fix can be 20 cm off (an oblique pair of far markers): a fix that
  // jumps further than the odometry can explain is ignored, unless a second fix agrees with it.
  function plausible(r, why, extra = 0) {
    const jump = Math.hypot(r.x - S.x, r.y - S.y), limit = 0.10 + 0.3 * S.sinceFix + extra;
    if (jump <= limit) { S.rej = null; return true; }
    if (S.rej && Math.hypot(r.x - S.rej.x, r.y - S.rej.y) < 0.1) { S.rej = null; say(`${why}: twee fixes zijn het eens, positie overgenomen`); return true; }
    S.rej = { x: r.x, y: r.y };
    say(`${why}: fix genegeerd (sprong van ${fmt(jump * 100, 0)} cm)`);
    return false;
  }

  // In the dock phase every marker fix is filtered: one marker close by can jump by 10 cm and its heading is poor.
  // Two or more markers (joint fit) are trusted; a single marker only moves the position half way and never the heading.
  function dockFix(r) {
    const multi = r.markers >= 2 || r.joint_fit;
    if (!plausible(r, 'Dock', 0.12)) return false;
    const k = multi ? 0.7 : 0.5;
    const heading = multi ? norm(S.heading + 0.5 * diff(r.heading, S.heading)) : S.heading;
    S.sinceFix = 0; S.fixes++;
    setPose({ x: S.x + k * (r.x - S.x), y: S.y + k * (r.y - S.y), heading, source: 'marker', quality: r.quality });
    say(`Positie bijgesteld (dock): ${fmt(S.x)} m, ${fmt(S.y)} m, ${fmt(heading, 0)}° (${r.markers} marker${r.markers === 1 ? '' : 's'}, kwaliteit ${fmt(r.quality)})`);
    return true;
  }

  async function dockApproach(dock) {
    const started = performance.now();   // the 3 minutes count from here
    setState('Dokken');
    const heading = dock.heading, ux = Math.cos(rad(heading)), uy = Math.sin(rad(heading));
    say(`Naar de dockrichting draaien (${fmt(heading, 0)}°)`);
    await faceHeading(heading, 4);
    const hfov = cameraSettings.hfov || 53, forward = cameraSettings.forward ?? 0.1;
    const markerSize = dock.marker?.size_m || 0.05;
    const along = dock.marker ? (dock.marker.x - dock.x) * ux + (dock.marker.y - dock.y) * uy : 0.1;
    const dockedDistance = Math.max(0.05, along - forward);
    const where = () => { const rx = dock.x - S.x, ry = dock.y - S.y; return { rem: rx * ux + ry * uy, lat: -rx * uy + ry * ux, dist: Math.hypot(rx, ry) }; };
    // Distance sensor in the final approach: the map says how far the dock stop should be; when the reading disagrees by
    // more than 3 cm the reading is believed (the position along the dock axis is set from it) and docking ends when it
    // is at most the expected docked distance.
    const sensorF = S.distForward ?? forward, dockedReading = Math.max(0.03, DOCK_FRONT - sensorF);
    let distUsed = 0, lastDm = null, stalls = 0, lastStep = 0;
    const distCheck = () => {
      if (!useDistance()) return null;
      const dm = freshDistance(), w = where();
      if (dm === null || Math.abs(w.lat) > 0.1 || Math.abs(diff(S.heading, heading)) > 25 || dm > 0.25) return null;   // beyond 25 cm it may be the fence behind the dock (the ray misses the stop block)
      const expected = S.runMap ? mapRange(S.runMap, S.runDock) : null;
      if (expected !== null && dm > expected + 0.10) { S.distNote = `Afstand ${fmt(dm * 100, 0)} cm: de sensor ziet het dock niet (verder dan verwacht): niet gebruikt.`; return null; }   // the ray passes the stop block
      if (expected !== null && Math.abs(dm - expected) <= 0.03) { S.distNote = `Afstand ${fmt(dm * 100, 0)} cm klopt met de kaart (${fmt(expected * 100, 0)} cm).`; return { rem: w.rem, docked: dm <= dockedReading + 0.005, trusted: false }; }
      const rem = dm + sensorF - DOCK_FRONT;
      if (Math.abs(rem - w.rem) > 0.02) {
        S.x = dock.x - rem * ux + w.lat * uy; S.y = dock.y - rem * uy - w.lat * ux;   // r = rem*u + lat*n, n = (-uy, ux)
        publish(); distUsed++;
        say(`Afstand ${fmt(dm * 100, 0)} cm wijkt af van de kaart (${expected === null ? 'geen' : fmt(expected * 100, 0)} cm): gemeten afstand gebruikt, nog ${fmt(Math.max(0, rem) * 100, 0)} cm`);
      }
      S.distNote = `Afstand ${fmt(dm * 100, 0)} cm wijkt af van de kaart: gemeten waarde gebruikt.`;
      return { rem, docked: dm <= dockedReading + 0.005, trusted: true };
    };
    // The estimate says docked: look once more at the dock marker and believe that (a walked burst may fall short).
    let verifies = 0;
    const arrived = async () => {
      const dc = distCheck();
      if (dc?.docked) return true;
      if (where().dist > 0.03 && where().rem > 0.02) return false;
      if (verifies++ >= 3) return true;
      let data = null;
      try { data = await detectAt(0); } catch (error) { if (error instanceof Cancelled) throw error; return true; }
      let seenFix = data?.robot && data.robot.quality >= 0.3 ? data.robot : null;
      if (!seenFix) { try { seenFix = await sweep([-30, 30, -60, 60], 'Controle bij het dock'); } catch (error) { if (error instanceof Cancelled) throw error; } if (seenFix && seenFix.quality < 0.3) seenFix = null; }
      if (seenFix) {
        setPose({ x: 0.3 * S.x + 0.7 * seenFix.x, y: 0.3 * S.y + 0.7 * seenFix.y, heading: S.heading, source: 'marker', quality: seenFix.quality });
        say('Controle bij het dock: ' + fmt(S.x) + ' m, ' + fmt(S.y) + ' m (nog ' + fmt(Math.max(0, where().rem)) + ' m)');
      }
      return where().dist <= 0.03 || where().rem <= 0.02;
    };
    for (let i = 0; i < 40; i++) {
      check();
      if (performance.now() - started > DOCK_LIMIT_MS) throw new Error('Afgebroken: het dokken duurde langer dan 3 minuten');
      if (await arrived()) return { how: 'positie' };
      let data = null, fixed = false;
      try { data = await detectAt(0); } catch (error) { if (error instanceof Cancelled) throw error; say(error.message); }
      let seen = null, imageWidth = 320;
      if (data) {
        imageWidth = data.image_size?.[0] || imageWidth;
        seen = (data.detections || []).find(d => dock.marker && d.id === dock.marker.id);
        if (data.robot && data.robot.quality >= 0.05) { fixed = dockFix(data.robot); await syncGyro(); }
      }
      const dc = distCheck();
      if (dc?.docked) return { how: `afstand ${fmt((freshDistance() ?? 0) * 100, 0)} cm <= ${fmt(dockedReading * 100, 0)} cm` };
      if (dc) {   // walking on but the distance no longer shrinks: the nose is against the dock
        const dm = freshDistance();
        stalls = lastDm !== null && dm !== null && lastDm - dm < 0.005 && lastStep >= 0.02 ? stalls + 1 : 0;
        lastDm = dm;
        if (stalls >= 2 && dm !== null && dm < 0.12) return { how: `afstand ${fmt(dm * 100, 0)} cm blijft staan: tegen de dock` };
      }
      let { rem, lat, dist } = where();
      if (dist <= 0.03 || rem <= 0.02) { if (await arrived()) return { how: 'positie' }; ({ rem, lat, dist } = where()); }
      if (seen) {
        const expectedPx = (imageWidth / 2 / Math.tan(rad(hfov / 2))) * markerSize / dockedDistance;
        if (seen.side_px >= expectedPx) return { how: `marker ${fmt(seen.side_px, 0)} px >= ${fmt(expectedPx, 0)} px` };
      }
      // Steer to a point on the dock axis a little further on: that pulls the robot onto the axis and straightens it.
      let aim = norm(heading + Math.max(-25, Math.min(25, deg(Math.atan2(lat, Math.max(0.15, Math.min(rem, 0.3)))))));
      if (!fixed && seen) {   // no usable position: keep the dock marker in the middle of the picture (marker left = turn left)
        const cx = seen.corners.reduce((s, c) => s + c[0], 0) / seen.corners.length;
        const off = (cx - imageWidth / 2) / imageWidth;
        if (Math.abs(off) > 0.08) { aim = norm(S.heading - off * hfov * 0.8); say(`Marker ${off > 0 ? 'rechts' : 'links'} van het midden (${fmt(off * 100, 0)}%)`); }
        else aim = S.heading;
      }
      const turn = diff(aim, S.heading);
      if (Math.abs(turn) > 5) { say(`Dokken: kijkrichting ${fmt(S.heading, 0)}° naar ${fmt(aim, 0)}° (zijwaartse fout ${fmt(lat * 100, 0)} cm)`); await turnBy(turn); await sleep(300); }
      ({ rem } = where());
      const step = Math.max(0.02, Math.min(0.1, rem * 0.6));
      say(`Dokken: ${fmt(step)} m (nog ${fmt(Math.max(0, rem))} m)`);
      lastStep = step;
      if (!await walkDistance(step)) { if (await handleObstacle() === 'replan') throw new Error('Obstakel'); }
    }
    throw new Error('Dokken is niet gelukt binnen het aantal pogingen.');
  }
  async function dockSequence(map, dock) {
    ov.approach = dock.approach; ov.dock = dock; showOverlay();
    await driveRoute(map, dock, dock.approach, { tolerance: 0.15, label: 'Punt', forceLast: true });
    const outcome = await dockApproach(dock);
    await send('kbalance');
    await send('d');
    setState('Gedockt');
    const errEst = Math.hypot(S.x - dock.x, S.y - dock.y);
    let text = `Gedockt (${outcome.how}). Fout volgens de schatting: ${fmt(errEst * 100, 1)} cm.`;
    await pollSim();
    const truth = getTruth();
    if (truth) {
      const e = Math.hypot(truth.x - dock.x, truth.y - dock.y);
      text += ` Echte sim-positie: ${fmt(truth.x)} m, ${fmt(truth.y)} m, fout ${fmt(e * 100, 1)} cm, hoekfout ${fmt(Math.abs(diff(truth.heading, dock.heading)), 0)}°.`;
    } else if (transport === 'sim') text += ' (De simulatie geeft geen map_pose: geen vergelijking met de echte positie.)';
    say(text);
    clear(ui.result, h('p', { class: 'note', text }));
    toast('Gedockt.');
  }

  const driveToDock = () => execute('dock', async () => {
    const map = getMap()?.current();
    if (!map?.name) throw new Error('Kies of bewaar eerst een kaart met dock en markers.');
    const dock = findDock(map);
    await ensurePose();
    await dockSequence(map, dock);
  });

  // ---- patrol: a loop round the house, from the map
  function patrolPlan() {
    const map = getMap()?.current();
    if (!map) return { error: 'Geen kaart geladen.' };
    const clearance = Number.isFinite(Number(stored.patrol_clearance)) ? Number(stored.patrol_clearance) : PATROL_CLEARANCE;
    return { map, ...patrolLoop(map, clearance) };
  }
  function previewPatrol() {
    if (!ui.patrolInfo) return null;
    const p = patrolPlan();
    if (p.error) { ui.patrolInfo.textContent = p.error; ov.patrol = null; showOverlay(); return p; }
    ov.patrol = { points: p.points };
    showOverlay();
    let len = 0;
    for (let i = 0; i < p.points.length; i++) { const a = p.points[i], b = p.points[(i + 1) % p.points.length]; len += Math.hypot(b.x - a.x, b.y - a.y); }
    ui.patrolInfo.textContent = `Route: 4 hoeken en 4 tussenpunten, ${fmt(len)} m per ronde${p.clamped ? ' (aan het hek begrensd)' : ''}${p.centred ? ` (${p.centred} smalle gang${p.centred === 1 ? '' : 'en'} in het midden)` : ''}${p.tight ? ' - Let op: op sommige plekken te dicht bij het huisje voor de robot' : ''}.`;
    return p;
  }
  ui.previewBtn.addEventListener('click', previewPatrol);

  const patrol = () => {
    const laps = Math.max(0, Math.round(Number(stored.patrol_laps ?? 1)));
    return execute('patrol', async () => {
      const p = patrolPlan();
      if (p.error) throw new Error(p.error);
      if (p.tight) throw new Error('De patrouilleroute komt te dicht bij het huisje: kies een grotere afstand.');
      const map = p.map, dock = (() => { try { return findDock(map); } catch { return null; } })();
      if (!mapName()) throw new Error('Kies of bewaar eerst een kaart met markers.');
      previewPatrol();
      await ensurePose();
      // start at the nearest waypoint, then go round counter-clockwise
      let first = 0, bestD = Infinity;
      p.points.forEach((q, i) => { const d = Math.hypot(q.x - S.x, q.y - S.y); if (d < bestD) { bestD = d; first = i; } });
      const loop = [...p.points.slice(first), ...p.points.slice(0, first)];
      const lapStats = [];
      const t0 = performance.now(), fixes0 = S.fixes;
      for (let lap = 1; !laps || lap <= laps; lap++) {
        const lapStart = performance.now(), lapFixes = S.fixes;
        setState(`Patrouille: ronde ${lap}`);
        // the first lap starts by driving to the first waypoint; later laps close the loop back to it
        for (let i = 0; i < loop.length; i++) {
          const w = loop[i];
          await driveRoute(map, dock, w, { tolerance: 0.08, label: `Ronde ${lap} punt ${i + 1}/${loop.length}`, forceLast: w.corner });
          if (i === 0 && lap === 1) say('Eerste punt bereikt: de ronde begint');
        }
        await driveRoute(map, dock, loop[0], { tolerance: 0.08, label: `Ronde ${lap} terug naar start`, forceLast: true });
        const secs = (performance.now() - lapStart) / 1000, fixes = S.fixes - lapFixes;
        let text = `Ronde ${lap}: ${fmt(secs, 0)} s, ${fixes} marker-fixes.`;
        await pollSim();
        const truth = getTruth();
        if (truth) text += ` Fout t.o.v. de echte sim-positie: ${fmt(Math.hypot(truth.x - S.x, truth.y - S.y) * 100, 1)} cm.`;
        lapStats.push(text);
        say(text);
        clear(ui.result, h('div', {}, ...lapStats.map(t => h('p', { class: 'note', text: t }))));
      }
      say(`Patrouille klaar: ${laps} ronde${laps === 1 ? '' : 's'}, ${fmt((performance.now() - t0) / 1000, 0)} s, ${S.fixes - fixes0} fixes.`);
      if (stored.patrol_dock) {
        if (!dock) throw new Error('Deze kaart heeft geen dock.');
        say('Na de ronde naar het laadstation');
        await dockSequence(map, dock);
      } else setState('Rust');
    }, { limitMs: laps ? (laps * 8 + 6) * 60 * 1000 : 60 * 60 * 1000 });
  };

  // ---- go to a point: click the map
  let picking = false;
  function stopPicking() { picking = false; ui.goBtn.textContent = 'Ga naar punt'; mapApi()?.cancelPick?.(); }
  const goTo = (x, y) => execute('goto', async () => {
    const map = getMap()?.current();
    if (!mapName()) throw new Error('Kies of bewaar eerst een kaart met markers.');
    let dock = null; try { dock = findDock(map); } catch { /* no dock on this map */ }
    ov.goal = { x, y }; showOverlay();
    await ensurePose();
    await driveRoute(map, dock, { x, y }, { tolerance: 0.1, label: 'Doel', forceLast: true });
    const truth = (await pollSim(), getTruth());
    const text = `Doel bereikt: ${fmt(S.x)} m, ${fmt(S.y)} m${truth ? `; echte sim-positie ${fmt(truth.x)} m, ${fmt(truth.y)} m (fout ${fmt(Math.hypot(truth.x - x, truth.y - y) * 100, 1)} cm t.o.v. het doel)` : ''}.`;
    say(text); setState('Rust'); clear(ui.result, h('p', { class: 'note', text })); toast('Doel bereikt.');
  }, { limitMs: 15 * 60 * 1000 });
  ui.goBtn.addEventListener('click', () => {
    if (picking) { stopPicking(); return; }
    const api2 = mapApi();
    if (!api2?.pickPoint) { toast('De kaart is nog niet geladen.', true); return; }
    picking = true; ui.goBtn.textContent = 'Klik op de kaart... (annuleer)';
    api2.pickPoint(point => { picking = false; ui.goBtn.textContent = 'Ga naar punt'; goTo(point.x, point.y); });
  });
  window.addEventListener('keydown', event => { if (event.key === 'Escape' && picking) stopPicking(); });

  // ---- buttons
  ui.driveBtn.addEventListener('click', driveToDock);
  ui.patrolBtn.addEventListener('click', patrol);
  ui.locateBtn2.addEventListener('click', locate);
  $('#locateBtn')?.addEventListener('click', locate);
  $('#locateStop')?.addEventListener('click', () => stop());
  ui.progress2 = $('#locateProgress');
  let previewed = null;   // show the patrol loop again when another map is loaded
  setInterval(() => {
    if (run) return;
    const name = mapName();
    if (name && name !== previewed) { previewed = name; try { previewPatrol(); } catch { /* ignore */ } }
  }, 1000);

  /** Zet een instelling zoals het invoerveld dat doet (zelfde opslag): walk_speed_mps, turn_rate_dps of drift_cm_per_m. */
  function setSetting(key, value) {
    if (!['walk_speed_mps', 'turn_rate_dps', 'drift_cm_per_m'].includes(key)) return false;
    const v = Number(value);
    const good = key === 'drift_cm_per_m' ? Number.isFinite(v) && v >= 0 : positive(v);
    if (!good) delete stored[key]; else stored[key] = v;
    save();
    const input = key === 'drift_cm_per_m' ? ui.drift : ui[key + 'Input'];
    if (input) input.value = stored[key] ?? '';
    refresh();
    return true;
  }
  return { busy, locate, driveToDock, patrol, goTo, stop, planRoute, previewPatrol, setSetting };
}
