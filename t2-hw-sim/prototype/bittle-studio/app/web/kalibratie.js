// Tab "Kalibreren": every servo in REAL SERVO DEGREES 0..270 (the P1S servo's whole travel, 500..2500 µs), how the
// firmware (OpenCatEsp32, Bittle) turns them into pulses, and our zero per joint (docs/robot.md, "Kalibreren").
//
// The firmware (OpenCat.h, espServo.h, motion.h): servo degrees = 135 + dir * (middleShift + offset + angle), with per
// servo a fixed middleShift and direction (dir) and the calibration offset stored on the robot (c, s). So the zero of a
// joint (robot angle 0, team-nul) sits at Z = 135 + dir * (middleShift + offset), and a servo degree v is the robot
// angle a = dir * (v - Z). The Studio, the gaits and the I packets all use robot angles; this tab shows servo degrees.
//
// - Type a servo degree (or drag a knee / foot in the drawing of all legs): the robot gets a = dir * (v - Z), in one I
//   packet when it fits a byte (-128..127), else as text i servo angle. The firmware Bittle Studio (STUDIO_FIRMWARE)
//   has no joint limits; the standard firmware still clamps (angleLimit).
// - "Nul = hier" marks the servo degree of now as the joint's zero; "Bewaar nulpunten op de robot" sends c servo offset
//   for the marked joints and s (saved on the robot; the robot first goes to its old zero, then to the new one). The
//   Studio firmware goes to this zero at power-on. "Lees nulpunten" sends c and reads the offsets the robot prints.
// - ⇤ min / max ⇥ store where a joint really stops (servo degrees, data/instellingen.json, grenzen); the gaits use them
//   as limits (gangen.js GANG_BOUNDS, in robot angles).
// - Nulpositie (zero()): every joint to its zero (robot angle 0), here and in the tab Studio.
import { h, clear, toast, round, api, sleep } from './ui.js';
import { SERVO } from './robot.js';
import { PACKET, setJointLimits, legFromAngles, robotToTwin } from './gangen.js';

const JOINTS = [   // [joint, name, leg]
  ['neck-joint', 'nek', null],
  ['left-front-shoulder-joint', 'linksvoor schouder', 'LV'], ['left-front-knee-joint', 'linksvoor knie', 'LV'],
  ['right-front-shoulder-joint', 'rechtsvoor schouder', 'RV'], ['right-front-knee-joint', 'rechtsvoor knie', 'RV'],
  ['right-back-shoulder-joint', 'rechtsachter schouder', 'RA'], ['right-back-knee-joint', 'rechtsachter knie', 'RA'],
  ['left-back-shoulder-joint', 'linksachter schouder', 'LA'], ['left-back-knee-joint', 'linksachter knie', 'LA'],
];
// OpenCatEsp32, src/OpenCat.h, BITTLE (not MINI), per servo number 0..15: middleShift and rotationDirection
const MIDDLE_SHIFT = [0, -90, 0, 0, -45, -45, -45, -45, 55, 55, -55, -55, -55, -55, -55, -55];
const DIRECTION = [1, -1, -1, 1, 1, -1, 1, -1, 1, -1, -1, 1, -1, 1, 1, -1];
const MID = 135, TRAVEL = [0, 270], OFFSET = [-128, 127];   // the servo's middle and travel; an offset is one byte
const LEGS = { LV: 'left-front', RV: 'right-front', RA: 'right-back', LA: 'left-back' };
const COLOURS = { LV: '#7cc4fa', LA: '#6ad08a', RV: '#c9a0ff', RA: '#f2a65a' };
const SIDES = [{ label: 'Linkerkant', legs: ['LV', 'LA'], forward: -1 }, { label: 'Rechterkant', legs: ['RV', 'RA'], forward: 1 }];
const SHOULDER = 52.1;   // half the distance between front and back shoulders (bittle-try2.urdf), as keyframes.js
const STORE_KEY = 'bittle-studio.kalibratie';   // a copy in the browser, for a server that does not know these yet
const SEND_MS = 100;   // while dragging: at most ~10 stands a second
const RANGE = Array.from({ length: 16 }, (_, i) => i);   // the firmware prints the servo numbers 0..15 before a list
const meaning = joint => (joint === 'neck-joint' ? '+ = kop naar links' : joint.includes('knee') ? '+ = onderbeen naar voor' : '+ = voet naar achter');
const dirOf = joint => DIRECTION[SERVO[joint]];
/** Our zero in servo degrees for a calibration offset, and back (the offset must fit a byte). */
const zeroOf = (joint, offset) => MID + dirOf(joint) * (MIDDLE_SHIFT[SERVO[joint]] + offset);
const offsetOf = (joint, zero) => Math.round(dirOf(joint) * (zero - MID) - MIDDLE_SHIFT[SERVO[joint]]);
const twinOf = pose => Object.fromEntries(Object.entries(pose).map(([joint, angle]) => [joint, joint === 'neck-joint' ? angle : robotToTwin(joint, angle)]));
const norm = deg => ((deg + 180) % 360 + 360) % 360 - 180;

export function initKalibratie(root, { twin, robot, onLimits }) {
  // zero per joint (servo degrees): read from / saved on the robot; until then offset 0 (not known: marked)
  const zeros = Object.fromEntries(JOINTS.map(([joint]) => [joint, zeroOf(joint, 0)]));
  const known = Object.fromEntries(JOINTS.map(([joint]) => [joint, false]));
  const pending = {};   // joint -> new zero (servo degrees), not on the robot yet
  const values = { ...zeros };   // what the table asks, servo degrees
  let grenzen = Object.fromEntries(JOINTS.map(([joint]) => [joint, { min: null, max: null }]));
  let live = true, step = 5, reported = null, drag = null, sendTimer = 0, warnedServer = false, readingZeros = null;
  const cells = {};
  const status = h('p', { class: 'note', role: 'status' });
  const view = h('canvas', { class: 'cal-view', 'aria-label': 'Alle poten van opzij, zoals de robot ze houdt: sleep een knie of een voet' });

  /** Robot angle (team-nul) of a joint for the servo degree in the table. */
  const angleOf = joint => Math.round(dirOf(joint) * (values[joint] - zeros[joint]));
  const pose = () => Object.fromEntries(JOINTS.map(([joint]) => [joint, angleOf(joint)]));
  const fits = a => a >= PACKET[0] && a <= PACKET[1];

  /** The table to the 3D robot, the drawing and (when connected) the robot. */
  async function send() {
    showAll();
    if (!robot.connected) { status.textContent = 'Geen robot verbonden: alleen de tekening en de 3D-robot tonen de hoeken.'; return false; }
    if (!(await robot.ready())) { status.textContent = 'Niet gestuurd.'; return false; }
    await deliver();
    status.textContent = `Gestuurd om ${new Date().toLocaleTimeString()} (servo-graden): ${JOINTS.map(([joint, , leg]) => `${leg || 'nek'} ${values[joint]}`).join(' · ')}`;
    return true;
  }
  /** One I packet with every angle that fits a byte; the others as text i servo angle (one by one). */
  async function deliver() {
    const p = pose(), inPacket = Object.fromEntries(Object.entries(p).filter(([, a]) => fits(a)));
    if (Object.keys(inPacket).length) robot.sendPose(inPacket);
    for (const [joint, a] of Object.entries(p)) if (!fits(a)) { await sleep(40); await robot.command(`i ${SERVO[joint]} ${a}`); }
  }
  function sendSoon() {
    showAll();
    if (!live || !robot.awake || sendTimer) return;
    sendTimer = setTimeout(() => { sendTimer = 0; deliver().catch(error => toast(error.message, true)); }, SEND_MS);
  }
  function showAll() { for (const [joint] of JOINTS) showRow(joint); twin.stop(); twin.setPose(twinOf(pose())); draw(); }
  function showRow(joint) {
    const c = cells[joint], a = angleOf(joint), z = pending[joint] ?? zeros[joint];
    if (document.activeElement !== c.input) c.input.value = values[joint];
    c.angle.textContent = `${a > 0 ? '+' : ''}${a}°`;
    c.angle.title = fits(a) ? 'robothoek (team-nul): wat de robot krijgt' : 'Past niet in één byte: gaat als tekst (i servo hoek). De standaardfirmware houdt hem tegen (angleLimit), de Studio-firmware niet.';
    c.angle.classList.toggle('warn-text', !fits(a));
    c.zero.textContent = `${round(z, 0)}`;
    c.zero.title = pending[joint] != null ? 'Nieuw nulpunt, nog niet op de robot: klik Bewaar nulpunten op de robot.' : known[joint] ? 'Nulpunt zoals op de robot.' : 'Nog niet gelezen: klik Lees nulpunten van de robot (tot dan: kalibratie 0 aangenomen).';
    c.zero.className = pending[joint] != null ? 'warn-text' : known[joint] ? '' : 'note';
    const g = grenzen[joint] || {};
    c.min.textContent = g.min == null ? '–' : `${g.min}`;
    c.max.textContent = g.max == null ? '–' : `${g.max}`;
    const [lo, hi] = limitsOf(joint);
    c.use.textContent = joint === 'neck-joint' ? '' : lo == null && hi == null ? 'wandelpatroon: standaardgrenzen' : `wandelpatroon: ${lo ?? '…'}..${hi ?? '…'}° (robothoek)`;
    c.report.textContent = reported?.[SERVO[joint]] == null ? '–' : `${round(zeros[joint] + dirOf(joint) * reported[SERVO[joint]], 0)}`;
  }
  /** One value changed (typed, − / +, dragged): within the servo's travel 0..270, nothing else. */
  function set(joint, value, { dragging = false } = {}) {
    if (!Number.isFinite(value)) return showRow(joint);
    values[joint] = Math.max(TRAVEL[0], Math.min(TRAVEL[1], Math.round(value)));
    if (dragging) return sendSoon();
    if (live) send();
    else { showAll(); status.textContent = 'Gewijzigd, nog niet gestuurd: klik Stuur naar de robot.'; }
  }
  /** Nulpositie: every joint to its zero (robot angle 0), sent at once. */
  async function zero() {
    for (const [joint] of JOINTS) values[joint] = zeros[joint];
    const sent = await send();
    if (!sent && !robot.connected) toast('Geen robot verbonden: de 3D-robot staat in de nulpositie. Verbind de robot in de bovenbalk.', true);
    return sent;
  }

  // ---- our zero per joint: marked here, saved on the robot as its calibration offset (c servo offset, then s)
  function markZero(joint) {
    const offset = offsetOf(joint, values[joint]);
    if (offset < OFFSET[0] || offset > OFFSET[1]) return toast(`${JOINTS.find(([j]) => j === joint)[1]}: ${values[joint]} kan geen nulpunt zijn (de kalibratie zou ${offset} worden; de robot bewaart −128..127).`, true);
    pending[joint] = values[joint];
    status.textContent = `${JOINTS.find(([j]) => j === joint)[1]}: nieuw nulpunt ${values[joint]} (kalibratie ${offset}). Nog niet op de robot: klik Bewaar nulpunten op de robot.`;
    showButtons(); showRow(joint);
  }
  async function saveZeros() {
    const joints = Object.keys(pending);
    if (!joints.length) return;
    if (!robot.connected) return toast('Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', true);
    if (!confirm(`Nulpunten bewaren op de robot (${joints.length} gewricht${joints.length > 1 ? 'en' : ''})? De robot gaat eerst naar zijn huidige nul (kalibratiestand), dan naar de nieuwe nulpunten, en bewaart ze (s).`)) return;
    if (!(await robot.ready())) return;
    try {
      for (const joint of joints) { await robot.command(`c ${SERVO[joint]} ${offsetOf(joint, pending[joint])}`); await sleep(150); }
      await robot.command('s');
    } catch (error) { return toast(`Nulpunten niet bewaard: ${error.message}`, true); }
    for (const joint of joints) { zeros[joint] = pending[joint]; known[joint] = true; delete pending[joint]; }
    for (const [joint] of JOINTS) values[joint] = zeros[joint];   // the robot now stands in its (new) zero
    status.textContent = 'Nulpunten bewaard op de robot (s). Hij staat nu in zijn nulpositie.';
    await storeSettings({ nulpunten: Object.fromEntries(joints.map(joint => [joint, zeros[joint]])) });
    limitsChanged(); showButtons(); showAll();
  }
  async function readZeros() {
    if (!robot.connected) return toast('Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', true);
    if (!confirm('Nulpunten lezen: de robot gaat naar zijn nulpositie (kalibratiestand, c) en meldt zijn kalibratie.')) return;
    if (!(await robot.ready())) return;
    readingZeros = performance.now();
    status.textContent = 'Nulpunten lezen…';
    try { await robot.command('c'); } catch (error) { readingZeros = null; toast(error.message, true); }
    setTimeout(() => { if (readingZeros) { readingZeros = null; status.textContent = 'De robot meldde geen kalibratie (zie het Logboek).'; } }, 3000);
  }
  // the robot prints lists of 16 numbers: first the servo numbers 0..15, then the list asked for (c: offsets, j: angles)
  robot.link.addEventListener('joints', ({ detail }) => {
    const list = detail.angles;
    if (!list || list.every((v, i) => v === RANGE[i])) return;
    if (readingZeros && performance.now() - readingZeros < 3000) {
      readingZeros = null;
      for (const [joint] of JOINTS) { zeros[joint] = zeroOf(joint, list[SERVO[joint]]); known[joint] = true; values[joint] = zeros[joint]; delete pending[joint]; }
      status.textContent = 'Nulpunten gelezen: de robot staat in zijn nulpositie.';
      storeSettings({ nulpunten: { ...zeros } });
      limitsChanged(); showButtons(); showAll();
      return;
    }
    reported = list;
    for (const [joint] of JOINTS) showRow(joint);
    status.textContent = 'De robot meldde zijn hoeken (kolom "robot meldt", in servo-graden).';
  });

  // ---- the extremes: where each joint really stops, in servo degrees; the gaits use them as limits (robot angles)
  function limitsOf(joint) {
    const g = grenzen[joint] || {}, d = dirOf(joint);
    const a = [g.min, g.max].map(v => (v == null ? null : Math.round(d * (v - zeros[joint]))));
    if (a[0] != null && a[1] != null) return [Math.min(...a), Math.max(...a)];
    if (a[0] == null && a[1] == null) return [null, null];
    const one = a[0] ?? a[1], low = (a[0] != null) === (d > 0);   // which side the one measured extreme limits
    return low ? [one, null] : [null, one];
  }
  function limitsChanged() {
    setJointLimits(Object.fromEntries(JOINTS.map(([joint]) => { const [lo, hi] = limitsOf(joint); return [joint, { lo, hi }]; })));
    onLimits?.();
  }
  function markExtreme(joint, which) {
    grenzen[joint] = { ...grenzen[joint], [which]: values[joint] };
    const { min, max } = grenzen[joint];
    if (min != null && max != null && min > max) grenzen[joint] = { min: max, max: min };   // the lower one is min
    status.textContent = `${JOINTS.find(([j]) => j === joint)[1]}: ${which === 'min' ? 'ondergrens' : 'bovengrens'} vastgelegd op ${values[joint]} servo-graden.`;
    limitsChanged(); showRow(joint); draw();
    storeSettings({ grenzen: { [joint]: grenzen[joint] } });
  }
  function clearExtremes(joint) {
    grenzen[joint] = { min: null, max: null };
    limitsChanged(); showRow(joint); draw();
    storeSettings({ grenzen: { [joint]: grenzen[joint] } });
  }
  /** Keep zeros and extremes: data/instellingen.json (and a copy in the browser). */
  async function storeSettings(change) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ grenzen, nulpunten: Object.fromEntries(JOINTS.map(([j]) => [j, known[j] ? zeros[j] : null])) })); } catch { /* private window */ }
    try {
      const saved = await api('/api/instellingen', 'PUT', change);
      if ((!saved.grenzen || !saved.nulpunten) && !warnedServer) {
        warnedServer = true;
        toast('Alleen in deze browser bewaard: herstart de Studio (zwart venster sluiten, Start Bittle Studio.cmd) om het in data/instellingen.json te bewaren.', true);
      }
    } catch (error) { toast(`Niet bewaard: ${error.message}`, true); }
  }
  async function loadSettings() {
    let found = {};
    try { found = await api('/api/instellingen'); } catch { /* the server is restarting */ }
    let copy = {};
    try { copy = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { /* private window */ }
    const g = found.grenzen || copy.grenzen, n = found.nulpunten || copy.nulpunten;
    for (const [joint] of JOINTS) {
      if (g?.[joint]) grenzen[joint] = { min: g[joint].min ?? null, max: g[joint].max ?? null };
      if (n?.[joint] != null) { zeros[joint] = n[joint]; known[joint] = true; values[joint] = zeros[joint]; }
    }
    limitsChanged(); showAll();
  }

  // ---- reading the robot's angles
  async function read() {
    if (!robot.connected) return toast('Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', true);
    status.textContent = 'Hoeken lezen…';
    try { await robot.command('fp'); } catch (error) { toast(error.message, true); }
  }
  function takeOver() {
    if (!reported) return toast('Nog geen hoeken gelezen: klik eerst Lees hoeken.', true);
    for (const [joint] of JOINTS) { const v = reported[SERVO[joint]]; if (Number.isFinite(v)) values[joint] = Math.round(zeros[joint] + dirOf(joint) * v); }
    showAll();
    status.textContent = 'De gelezen hoeken staan in de tabel (niet gestuurd).';
  }

  // ---- the drawing: both sides, every leg as it is held now (robot angles from the table), the extremes dashed
  const fit = () => {
    const box = view.getBoundingClientRect();
    view.width = Math.max(1, box.width * devicePixelRatio); view.height = Math.max(1, box.height * devicePixelRatio);
    const g = view.getContext('2d'); g.scale(devicePixelRatio, devicePixelRatio);
    return [g, box.width, box.height];
  };
  const panels = (w, hgt) => SIDES.map((side, i) => {
    const half = w / 2, scale = Math.min((half - 20) / 420, (hgt - 40) / 330), cx = half * i + half / 2, cy = 30 + 165 * scale;
    return { ...side, scale, x0: half * i, toPx: (x, y) => [cx + side.forward * x * scale, cy - y * scale], toMm: (px, py) => [(px - cx) / (side.forward * scale), (cy - py) / scale] };
  });
  const shoulderOf = leg => [leg === 'LV' || leg === 'RV' ? SHOULDER : -SHOULDER, 0];
  function legNow(leg) {
    const [sx, sy] = shoulderOf(leg), s = angleOf(`${LEGS[leg]}-shoulder-joint`), k = angleOf(`${LEGS[leg]}-knee-joint`);
    const { knee, foot } = legFromAngles(s, k);
    return { s, k, shoulder: [sx, sy], knee: [sx + knee.x, sy + knee.y], foot: [sx + foot.x, sy + foot.y] };
  }
  function draw() {
    if (!view.isConnected) return;
    const box = view.getBoundingClientRect();
    if (box.width < 80 || box.height < 80) return;   // not laid out yet (another tab is open)
    const [g, w, hgt] = fit(), muted = getComputedStyle(root).getPropertyValue('--muted').trim() || '#8ea1b3';
    g.clearRect(0, 0, w, hgt);
    g.strokeStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.moveTo(w / 2, 6); g.lineTo(w / 2, hgt - 6); g.stroke();
    for (const p of panels(w, hgt)) {
      g.fillStyle = muted; g.font = '11px system-ui'; g.textAlign = 'left';
      g.fillText(`${p.label}: ${p.legs.join(' en ')} · kop naar ${p.forward > 0 ? 'rechts' : 'links'}`, p.x0 + 8, 14);
      const back = p.toPx(-SHOULDER, 0), front = p.toPx(SHOULDER, 0);
      g.lineCap = 'round'; g.strokeStyle = '#4b5a67'; g.lineWidth = 24 * p.scale;
      g.beginPath(); g.moveTo(back[0] - p.forward * 18 * p.scale, back[1]); g.lineTo(front[0] + p.forward * 14 * p.scale, front[1]); g.stroke();
      const head = p.toPx(SHOULDER + 40, 14);
      g.fillStyle = '#eab94f'; g.beginPath(); g.arc(head[0], head[1], 14 * p.scale, 0, 7); g.fill();
      for (const leg of p.legs) {
        const now = legNow(leg), colour = COLOURS[leg], [S, K, F] = [now.shoulder, now.knee, now.foot].map(pt => p.toPx(...pt));
        g.setLineDash([4, 4]); g.lineWidth = 1.5; g.strokeStyle = colour + '99';
        for (const [part, from, length] of [['shoulder', now.shoulder, 95], ['knee', now.knee, 55]]) {
          const joint = `${LEGS[leg]}-${part}-joint`, m = grenzen[joint] || {};
          for (const v of [m.min, m.max]) {
            if (v == null) continue;
            const a = dirOf(joint) * (v - zeros[joint]), dir = part === 'shoulder' ? (-90 - a) : (-90 - now.s + a);
            const end = p.toPx(from[0] + length * Math.cos(dir * Math.PI / 180), from[1] + length * Math.sin(dir * Math.PI / 180));
            g.beginPath(); g.moveTo(...p.toPx(...from)); g.lineTo(...end); g.stroke();
          }
        }
        g.setLineDash([]);
        g.strokeStyle = colour; g.lineWidth = Math.max(4, 9 * p.scale);
        g.beginPath(); g.moveTo(...S); g.lineTo(...K); g.stroke();
        g.lineWidth = Math.max(3, 7 * p.scale);
        g.beginPath(); g.moveTo(...K); g.lineTo(...F); g.stroke();
        g.fillStyle = '#e6edf3'; g.beginPath(); g.arc(...S, 4.5, 0, 7); g.fill();
        for (const [pt, r] of [[K, 7], [F, 8]]) { g.fillStyle = '#0b1218'; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(...pt, r, 0, 7); g.fill(); g.stroke(); }
        g.fillStyle = '#e6edf3'; g.font = 'bold 11px system-ui'; g.textAlign = 'center';
        g.fillText(leg, F[0], F[1] + 22);
        g.font = '10px system-ui'; g.fillStyle = muted;
        g.fillText(`${values[`${LEGS[leg]}-shoulder-joint`]} / ${values[`${LEGS[leg]}-knee-joint`]}`, F[0], F[1] + 34);
      }
      g.lineCap = 'butt';
    }
  }
  function hit(px, py) {
    const box = view.getBoundingClientRect();
    for (const p of panels(box.width, box.height)) for (const leg of p.legs) {
      const now = legNow(leg), F = p.toPx(...now.foot), K = p.toPx(...now.knee);
      if (Math.hypot(F[0] - px, F[1] - py) < 12) return { panel: p.label, leg, part: 'knee' };   // the foot turns the knee
      if (Math.hypot(K[0] - px, K[1] - py) < 11) return { panel: p.label, leg, part: 'shoulder' };   // the knee turns the shoulder
    }
    return null;
  }
  const at = event => { const r = view.getBoundingClientRect(); return [event.clientX - r.left, event.clientY - r.top]; };
  view.addEventListener('pointerdown', event => {
    drag = hit(...at(event));
    if (!drag) return;
    try { view.setPointerCapture(event.pointerId); } catch { /* not a live pointer */ }
    view.style.cursor = 'grabbing';
  });
  view.addEventListener('pointermove', event => {
    if (!drag) { view.style.cursor = hit(...at(event)) ? 'grab' : 'default'; return; }
    const box = view.getBoundingClientRect(), p = panels(box.width, box.height).find(q => q.label === drag.panel);
    const [x, y] = p.toMm(...at(event)), now = legNow(drag.leg), joint = `${LEGS[drag.leg]}-${drag.part}-joint`;
    const a = drag.part === 'shoulder'
      ? norm(-90 - Math.atan2(y - now.shoulder[1], x - now.shoulder[0]) * 180 / Math.PI)
      : norm(Math.atan2(y - now.knee[1], x - now.knee[0]) * 180 / Math.PI - (-90 - now.s));
    set(joint, zeros[joint] + dirOf(joint) * a, { dragging: true });
  });
  const endDrag = () => { if (!drag) return; drag = null; view.style.cursor = 'default'; if (live) send(); };
  view.addEventListener('pointerup', endDrag);
  view.addEventListener('pointercancel', endDrag);
  new ResizeObserver(draw).observe(view);

  // ---- the table and buttons
  const stepSelect = h('select', { 'aria-label': 'Stap van de − en + knoppen' }, [1, 2, 5, 10].map(v => h('option', { value: v, text: `${v}°` })));
  stepSelect.value = String(step);
  stepSelect.addEventListener('change', () => { step = Number(stepSelect.value); });
  const rows = JOINTS.map(([joint, name]) => {
    const input = h('input', { type: 'number', min: TRAVEL[0], max: TRAVEL[1], step: 1, 'aria-label': `Hoek ${name} in servo-graden` });
    input.addEventListener('change', () => set(joint, Number(input.value)));
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); set(joint, Number(input.value)); } });
    const c = cells[joint] = { input, angle: h('span'), zero: h('b'), min: h('b', { text: '–' }), max: h('b', { text: '–' }), use: h('div', { class: 'note' }), report: h('td', { class: 'num', text: '–' }) };
    return h('tr', {},
      h('td', {}, h('b', { text: name }), h('div', { class: 'note', text: `servo ${SERVO[joint]} · ${meaning(joint)}` })),
      h('td', { class: 'cal-angle' },
        h('button', { type: 'button', class: 'mini', 'aria-label': `${name} ${step}° minder`, onclick: () => set(joint, values[joint] - step) }, '−'),
        input,
        h('button', { type: 'button', class: 'mini', 'aria-label': `${name} ${step}° meer`, onclick: () => set(joint, values[joint] + step) }, '+'),
        h('div', { class: 'note' }, 'robothoek ', c.angle)),
      h('td', { class: 'cal-zero' }, c.zero,
        h('button', { type: 'button', class: 'mini', title: 'Naar het nulpunt van dit gewricht', onclick: () => set(joint, pending[joint] ?? zeros[joint]) }, '→ nul'),
        h('button', { type: 'button', class: 'mini', title: 'De hoek van nu wordt het nulpunt van dit gewricht (daarna: Bewaar nulpunten op de robot)', onclick: () => markZero(joint) }, 'nul = hier')),
      h('td', { class: 'cal-extremes' },
        h('button', { type: 'button', class: 'mini', title: 'Leg de hoek van nu vast als het echte uiterste aan de lage kant', onclick: () => markExtreme(joint, 'min') }, '⇤ min'),
        c.min, h('span', { class: 'note', text: '..' }), c.max,
        h('button', { type: 'button', class: 'mini', title: 'Leg de hoek van nu vast als het echte uiterste aan de hoge kant', onclick: () => markExtreme(joint, 'max') }, 'max ⇥'),
        h('button', { type: 'button', class: 'mini', title: 'Wis de vastgelegde uitersten (dan de standaardgrenzen)', 'aria-label': `Wis de uitersten van ${name}`, onclick: () => clearExtremes(joint) }, '✕'),
        c.use),
      c.report);
  });
  const liveBox = h('input', { type: 'checkbox', checked: live, onchange: event => { live = event.target.checked; } });
  const saveZerosButton = h('button', { type: 'button', class: 'primary', onclick: saveZeros, title: 'Stuurt de nieuwe nulpunten naar de robot (c servo kalibratie) en bewaart ze daar (s)' });
  function showButtons() {
    const n = Object.keys(pending).length;
    saveZerosButton.textContent = n ? `Bewaar nulpunten op de robot (${n})` : 'Bewaar nulpunten op de robot';
    saveZerosButton.disabled = !n;
  }

  clear(root,
    h('div', { class: 'card-head' }, h('h2', { text: 'Kalibreren: servo-graden, nulpunten en uitersten' })),
    h('p', { class: 'note', text: 'Hoeken in echte servo-graden 0..270 (de hele slag van de P1S-servo, 500..2500 µs), zoals de firmware ze naar de servo stuurt. Per gewricht: het nulpunt (waar de robot "0" heeft: poten gestrekt recht omlaag) en de robothoek t.o.v. die nul, die de Studio en de wandelpatronen gebruiken. Zet een gewricht waar zijn nul moet zijn, klik "nul = hier", en daarna "Bewaar nulpunten op de robot": de robot onthoudt ze (kalibratie, s) en gaat er met de Studio-firmware bij het aanzetten naartoe. Breng een gewricht tot waar het echt stopt en klik ⇤ min of max ⇥: dat worden de grenzen van de wandelpatronen. Sleep in de tekening een knie (draait de schouder) of een voet (draait de knie). Eerst op een standaard; een servo die tegen een uiterste duwt, wordt warm. Stop = de rode knop of Esc.' }),
    h('div', { class: 'row cal-actions' },
      h('button', { type: 'button', class: 'primary', onclick: () => send(), title: 'Stuurt alle hoeken van de tabel naar de robot' }, 'Stuur naar de robot'),
      h('label', { class: 'check', title: 'Elke wijziging gaat meteen naar de robot' }, liveBox, 'meteen sturen'),
      h('label', { class: 'check' }, 'stap', stepSelect),
      h('span', { class: 'kf-spacer' }),
      h('button', { type: 'button', onclick: zero, title: 'Elk gewricht naar zijn nulpunt (robothoek 0)' }, 'Nulpositie')),
    h('div', { class: 'row cal-actions' },
      h('button', { type: 'button', onclick: readZeros, title: 'De robot gaat naar zijn nulpositie (c) en meldt zijn kalibratie: daaruit volgen de nulpunten' }, 'Lees nulpunten van de robot'),
      saveZerosButton),
    view,
    h('table', { class: 'cal-table' },
      h('thead', {}, h('tr', {}, ['Servo', 'Hoek (servo-graden 0..270)', 'Nulpunt', 'Echte uitersten (min..max)', 'Robot meldt'].map(text => h('th', { text })))),
      h('tbody', {}, rows)),
    h('div', { class: 'row cal-actions' },
      h('button', { type: 'button', onclick: read, title: 'Vraagt de robot welke hoeken hij heeft (f + j). De servo\'s worden daarbij even slap: hou de robot vast of zet hem op een standaard.' }, 'Lees hoeken van de robot'),
      h('button', { type: 'button', onclick: takeOver, title: 'Zet de gelezen hoeken in de tabel, zonder ze te sturen' }, 'Neem gelezen hoeken over')),
    status);
  showButtons();
  showAll();
  loadSettings();

  return {
    zero,
    /** The tab opens: the 3D robot and the drawing show the table. */
    open() { twin.stop(); twin.setPose(twinOf(pose())); requestAnimationFrame(draw); },
  };
}
