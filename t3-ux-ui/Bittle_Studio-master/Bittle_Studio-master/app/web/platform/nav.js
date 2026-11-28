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
const MAX_BURST = 0.6;           // m per walk burst
const HEADING_TOL = 10;          // degrees
const DEFAULT_WALK = 0.05;       // m/s [ONBEKEND for the real robot]
const DEFAULT_TURN = 30;         // deg/s [ONBEKEND for the real robot]
const DOCK_LIMIT_MS = 3 * 60 * 1000, TOTAL_LIMIT_MS = 10 * 60 * 1000;
const NECK_SWEEP = [-60, -30, 0, 30, 60];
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
  if (to.x < 0 || to.y < 0 || to.x > W || to.y > H) return { error: 'Het aanrijpunt van het laadstation ligt buiten de kaart.' };
  const start = nearestFree(grid, cellOf(grid, from.x, from.y)), goal = nearestFree(grid, cellOf(grid, to.x, to.y), 0.15);
  if (!start) return { error: 'De robot staat in een obstakel (of te dicht bij een muur of hek).', start: true };
  if (!goal) return { error: 'Het aanrijpunt van het laadstation ligt in een obstakel.' };
  const cells = astar(grid, start, goal);
  if (!cells) return { error: 'Geen route naar het laadstation gevonden.' };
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
  // start delay of the gait: only known for the simulation ([ONBEKEND] for the real robot: then 0)
  const walkDelay = () => (transport === 'sim' && sim.cal?.walkDelay) || 0;
  const turnDelay = () => (transport === 'sim' && sim.cal?.turnDelay) || 0;

  // ---- own state: the pose the navigator integrates (always tracked, published only when a position is known)
  const S = { x: 0, y: 0, heading: 0, known: false, quality: null, yawRef: null, motion: null, sinceFix: 0, neck: null, turned: 0 };
  const cur = getPose();
  if (cur) Object.assign(S, { x: cur.x, y: cur.y, heading: cur.heading, known: true, quality: cur.quality });

  onPose(p => {
    if (p.source === 'odometry') return;   // our own output
    Object.assign(S, { x: p.x, y: p.y, heading: p.heading, known: true, quality: p.quality });
    if (!S.motion) syncGyro();
  });

  const publish = () => { if (S.known) setPose({ x: S.x, y: S.y, heading: S.heading, source: 'odometry', quality: S.quality == null ? null : Math.max(0.1, S.quality - 0.3 * S.sinceFix) }); };

  async function syncGyro() {
    const imu = await robot.freshImu(700).catch(() => null);
    if (imu && Number.isFinite(imu.yaw)) S.yawRef = { yaw: imu.yaw, heading: S.heading };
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
  ui.locateBtn2 = h('button', { type: 'button', title: 'Draai de nek en het lijf tot een marker een positie geeft' }, 'Zoek mijn positie');
  ui.stopBtn = h('button', { type: 'button', class: 'danger', hidden: true, title: 'Stopt alles meteen (ook Esc)' }, 'Stop (Esc)');

  clear(root,
    h('h3', { text: 'Positie' }),
    h('div', { class: 'status-row' }, h('span', { text: 'Geschatte positie' }), ui.pose),
    h('div', { class: 'status-row' }, h('span', { text: 'Bron en leeftijd' }), ui.source),
    h('div', { class: 'status-row' }, h('span', { text: 'Toestand' }), ui.state),
    h('div', { class: 'row', style: 'margin-top:8px' }, ui.locateBtn2, ui.driveBtn, ui.stopBtn),
    ui.progress, ui.path, ui.result,
    h('label', { class: 'check', title: 'Tekent de echte positie van de gesimuleerde robot (alleen bij Simulatie) als gestippelde robot "sim"' }, ui.truthBox, ' Toon echte sim-positie'),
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
    for (const b of [ui.driveBtn, ui.locateBtn2, $('#locateBtn'), $('#markersDetect')]) if (b) b.disabled = on;
    ui.stopBtn.hidden = !on;
    const outer = $('#locateStop'); if (outer) outer.hidden = !on;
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
    if (m.kind === 'walk') {
      const mid = before + diff(S.heading, before) / 2, step = walkSpeed() * m.sign * moving;
      S.x += step * Math.cos(rad(mid)); S.y += step * Math.sin(rad(mid));
      S.sinceFix += Math.abs(step);
    }
    publish();
  }

  const gyroHeading = imu => (imu && S.yawRef && Number.isFinite(imu.yaw)) ? norm(S.yawRef.heading + norm(imu.yaw - S.yawRef.yaw)) : null;

  async function motionLoop(m) {
    while (m.active) {
      const imu = S.yawRef ? await robot.freshImu(350).catch(() => null) : null;
      if (!m.active) break;
      // fallen over (the gyro reports a pitch or roll far from level): stop at once instead of walking on its back
      if (imu && (Math.abs(imu.pitch) > 60 || Math.abs(imu.roll) > 60)) { stop(`De robot is gevallen (pitch ${fmt(imu.pitch, 0)}°, roll ${fmt(imu.roll, 0)}°). Zet hem rechtop en probeer opnieuw.`); }
      const now = performance.now(), dt = (now - m.last) / 1000;
      m.last = now;
      integrate(now, dt, gyroHeading(imu));
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  }

  async function startMotion(kind, command, sign) {
    if (S.motion) await stopMotion();
    if (!S.yawRef) await guard(syncGyro());
    check();
    await send(command);
    const m = S.motion = { kind, sign, command, active: true, last: performance.now(), startedAt: performance.now(), delay: kind === 'walk' ? walkDelay() : turnDelay() };
    m.loop = motionLoop(m);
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
    await startMotion('walk', 'kwkF', 1);
    try { await sleep((metres / walkSpeed() + walkDelay()) * 1000); } finally { await stopMotion(); }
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
    for (let i = 0; i < 6; i++) {
      check();
      const error = diff(target, S.heading);
      if (Math.abs(error) <= tolerance) return true;
      await turnBy(error);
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
  const good = r => !!r && (r.quality >= 0.5 || r.markers >= 3);
  const better = (a, b) => !b || (a.quality > b.quality) || (a.quality === b.quality && a.markers > b.markers);

  /** Look from -60 to +60 degrees of neck; stops at the first good fix. Returns the best fix {...robot, turnAt} or null. */
  async function sweep(angles = NECK_SWEEP, label = 'Nek draaien') {
    let best = null;
    try {
      for (const angle of angles) {
        say(`${label}: nek ${angle}°`);
        const data = await detectAt(angle);
        const r = data.robot;
        const ids = (data.detections || []).map(d => '#' + d.id).join(' ');
        if (ids) say(`Gezien bij nek ${angle}°: ${ids}${r ? ` · kwaliteit ${fmt(r.quality)}` : ''}`);
        if (r && better(r, best)) best = { ...r, turnAt: S.turned, neck: angle };
        if (good(best)) break;
      }
    } finally {
      if (S.neck !== 0 && robot.connected) { try { await send('m 0 0'); S.neck = 0; } catch { /* ignore */ } }
    }
    return best;
  }

  // A weak fix (one small marker far away) places the robot well but its heading is poor: then only the position is used
  // and the gyro/odometry heading is kept (positionOnly).
  function applyFix(fix, why, positionOnly = false) {
    const heading = positionOnly ? S.heading : norm(fix.heading + (S.turned - fix.turnAt));  // the body may have turned since that picture
    S.sinceFix = 0; S.rej = null;
    setPose({ x: fix.x, y: fix.y, heading, source: 'marker', quality: fix.quality });
    say(`${why}: ${fmt(fix.x)} m, ${fmt(fix.y)} m, ${fmt(heading, 0)}°${positionOnly ? ' (alleen positie)' : ''} (kwaliteit ${fmt(fix.quality)}, ${fix.markers} marker${fix.markers === 1 ? '' : 's'})`);
  }

  /** "Zoek mijn positie": neck sweep, then turn the body 30 degrees and look again, up to a full turn. */
  async function locateSelf() {
    let best = null;
    const turnedAtStart = S.turned;
    for (let turned = 0; turned < 360; turned += 30) {
      check();
      const fix = await sweep(NECK_SWEEP, `Zoeken (${turned}° gedraaid)`);
      if (fix && better(fix, best)) best = fix;
      if (good(best)) break;
      if (turned + 30 < 360) { say(`Geen goede positie: het lijf 30° draaien (${turned + 30}° van 360°)`); await turnBy(30); await sleep(300); }
    }
    if (!best) { say(`Geen marker gezien in een hele draai (${fmt(S.turned - turnedAtStart, 0)}°).`); return null; }
    if (!good(best)) say('Let op: de beste positie is onzeker (lage kwaliteit, 1 marker).');
    applyFix(best, 'Positie gevonden');
    await syncGyro();
    return best;
  }

  async function quickFix() {
    const data = await detectAt(0);
    let fix = data.robot && data.robot.quality >= 0.3 ? { ...data.robot, turnAt: S.turned } : null;
    // beside the path the markers hang to the side: look further round than the search does (neck range is 90 degrees)
    if (!fix) fix = await sweep([-60, 60, -90, 90, -30, 30], 'Bijsturen met de nek');
    if (!fix && data.robot) fix = { ...data.robot, turnAt: S.turned };
    if (!fix || fix.quality < 0.05) return false;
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
    mapApi()?.setNavOverlay?.(null);
    let aborted = false;
    try {
      if (!robot.connected) throw new Error('De robot is niet verbonden. Klik Simulatie (of verbind de robot).');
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
      if (robot.connected && S.neck) { try { await send('m 0 0'); S.neck = 0; } catch { /* ignore */ } }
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
  async function driveLeg(target, tolerance, label, allowReplan = true) {
    for (let step = 0; step < 30; step++) {
      check();
      const dx = target.x - S.x, dy = target.y - S.y, distance = Math.hypot(dx, dy);
      if (distance <= tolerance) return;
      const bearing = deg(Math.atan2(dy, dx));
      if (Math.abs(diff(bearing, S.heading)) > HEADING_TOL) { say(`${label}: draaien naar ${fmt(bearing, 0)}°`); await faceHeading(bearing, HEADING_TOL); }
      const burst = Math.min(MAX_BURST, distance);
      say(`${label}: ${fmt(burst)} m lopen (nog ${fmt(distance)} m)`);
      await walkDistance(burst);
      if (!await cameraOn()) continue;
      const before = { x: S.x, y: S.y };
      const fixed = await quickFix();
      // a fix that moves the robot far (the first position was wrong): the route was planned from the wrong place
      if (fixed && Math.hypot(S.x - before.x, S.y - before.y) > 0.3 && allowReplan) throw new Replan();
      if (!fixed && S.sinceFix > 1.0) {
        setState('Positie kwijt: zoeken');
        if (!await locateSelf()) throw new Error('Lokalisatie kwijt: geen marker gevonden na een volledige draai.');
        setState('Rijden');
      }
    }
    throw new Error(`Punt ${label} niet bereikt na veel pogingen.`);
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
    S.sinceFix = 0;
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
    // The estimate says docked: look once more at the dock marker and believe that (a walked burst may fall short).
    let verifies = 0;
    const arrived = async () => {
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
      await walkDistance(step);
    }
    throw new Error('Dokken is niet gelukt binnen het aantal pogingen.');
  }
  const driveToDock = () => execute('dock', async () => {
    const map = getMap()?.current();
    if (!map?.name) throw new Error('Kies of bewaar eerst een kaart met dock en markers.');
    const dock = findDock(map);
    try { const s = await api('/api/settings'); if (s.camera) cameraSettings = { hfov: Number(s.camera.hfov) || 53, forward: Number(s.camera.forward) ?? 0.1 }; } catch { /* defaults */ }
    if (!getPose() || !S.known) {
      setState('Zoeken');
      say('Positie onbekend: eerst zoeken.');
      if (!await locateSelf()) throw new Error('Positie onbekend en geen marker gevonden.');
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      setState('Plannen');
      let plan = planRoute(map, dock, { x: S.x, y: S.y }, dock.approach);
      // the position is impossible (inside the hut): that was a bad fix, look again from another direction
      for (let again = 0; plan.start && again < 3; again++) {
        say('De positie ligt in een obstakel: dat was een slechte fix. Opnieuw zoeken.');
        await turnBy(40);
        if (!await locateSelf()) throw new Error('Positie onbekend en geen marker gevonden.');
        plan = planRoute(map, dock, { x: S.x, y: S.y }, dock.approach);
      }
      if (plan.error) throw new Error(plan.error);
      mapApi()?.setNavOverlay?.({ points: plan.points, approach: dock.approach, dock });
      ui.path.textContent = `Route: ${plan.points.length - 1} stuk${plan.points.length === 2 ? '' : 'ken'}, ${fmt(plan.length)} m, ${plan.cells} rastercellen van 2 cm.`;
      say(ui.path.textContent);
      setState('Rijden');
      let replan = false;
      try {
        for (let i = 1; i < plan.points.length; i++) {
          const last = i === plan.points.length - 1;
          await driveLeg(plan.points[i], last ? 0.15 : 0.08, `Punt ${i}/${plan.points.length - 1}`, attempt < 3);
          // far off the planned line (a fix moved the pose): plan again from here
          if (!last) {
            const a = plan.points[i], b = plan.points[i + 1];
            if (distToSegment(S.x, S.y, a.x, a.y, b.x, b.y) > 0.3) { replan = true; say('Ver van de route: opnieuw plannen'); break; }
          }
        }
      } catch (error) {
        if (!(error instanceof Replan)) throw error;
        replan = true;
        say('De positie sprong ver: de route opnieuw plannen');
      }
      if (!replan) break;
      if (attempt === 3) throw new Error('Route kwijt: te vaak opnieuw gepland.');
    }
    const outcome = await dockApproach(dock);
    await send('kbalance');
    await send('d');
    setState('Gedockt');
    const estimate = { x: S.x, y: S.y, heading: S.heading };
    const errEst = Math.hypot(estimate.x - dock.x, estimate.y - dock.y);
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
  });

  // ---- buttons
  ui.driveBtn.addEventListener('click', driveToDock);
  ui.locateBtn2.addEventListener('click', locate);
  $('#locateBtn')?.addEventListener('click', locate);
  $('#locateStop')?.addEventListener('click', () => stop());
  ui.progress2 = $('#locateProgress');

  return { busy, locate, driveToDock, stop, planRoute };
}
