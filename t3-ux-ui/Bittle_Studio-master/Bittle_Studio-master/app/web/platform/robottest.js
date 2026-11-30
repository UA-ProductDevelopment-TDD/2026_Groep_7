// Robottest: een begeleide tab die het team stap voor stap door de eerste test met de echte robot leidt
// (docs/robottest-overdracht.md, meetplan 3.1-3.9). Alles hergebruikt bestaande functies van het platform:
//   robot (commando's, gp/P lezen), de verbindknoppen en camera-knoppen in de kop, markers.detect(), nav (instellingen,
//   Zoek mijn positie, Naar laadstation), de camera-instellingen van Scannen (/api/settings) en de tab Gang-maker.
// Regels: een robotcommando gaat alleen na een klik van een mens; deze tab stuurt NOOIT kalibratiecommando's.
// Kalibreren is een handeling van een mens volgens _config/veiligheid-robot.md. De stand staat in localStorage.
import { $, h, clear, toast, api } from './ui.js';
import { angleDiff } from '/web/bittle-link/sensors.js';
import { servosOffQuiet } from './translation.js';

const KEY = 'bittle-platform.robottest';
const DOC_PATH = 't3-ux-ui/Bittle_Studio-master/Bittle_Studio-master/docs/robottest-overdracht.md';
const ICON = { todo: '○', ok: '✅', warn: '⚠️', bad: '❌' };
const WORD = { todo: 'niet gedaan', ok: 'ok', warn: 'let op', bad: 'fout' };
const LOW_VOLTS = 7.0;  // zelfde grens als robot-status.js (firmware "batterij laag")
const SAFETY = [
  ['read', 'Ik heb _config/veiligheid-robot.md gelezen'],
  ['neutral', 'De robot staat in een neutrale startpositie voor hij aangaat'],
  ['battery', 'De batterij is geladen en goed aangesloten'],
  ['free', 'De robot staat op een standaard of vrij van de grond (eerste test)'],
  ['person', 'Er staat iemand bij de robot'],
  ['stop', 'Ik weet hoe ik stop: knop "Stop (kbalance)" hierboven, "Motoren uit (d)", of Esc tijdens navigatie'],
];
const STEPS = [
  [1, 'Veiligheid'], [2, 'Robot verbinden'], [3, 'Camera verbinden'], [4, 'Nieuwe poten'],
  [5, 'Camera-montage meten'], [6, 'Loopsnelheid'], [7, 'Draaisnelheid en gyro-teken'], [8, 'Navigatie'],
];

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  const steps = {};
  for (const [n] of STEPS) steps[n] = { s: saved.steps?.[n]?.s || 'todo', note: String(saved.steps?.[n]?.note || '') };
  return { who: String(saved.who || ''), checks: saved.checks || {}, steps, v: saved.v || {} };
}

const two = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const fmt = (value, digits = 1) => (Number.isFinite(value) ? Number(value).toFixed(digits) : '-');
const clean = text => String(text).replace(/[\r\n]+/g, ' ').replace(/\|/g, '/').trim();

/**
 * `robot` = createRobot(), `nav` = initNav(...), `markers` = initMarkers(...), `scan` = initScan(...),
 * `selectTab(name)` opens a tab.
 */
export function initRobotTest(root, { robot, nav, markers, scan, selectTab }) {
  const link = robot.link;
  const state = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* privevenster: niet bewaard */ } };
  const ui = {};                 // verwijzingen naar elementen
  const cards = {};              // stap -> {badge, body, buttons}
  let conn = { connected: false, transport: '', testMode: false, simMode: false };
  let running = null;            // lopende tijdgestuurde beweging
  const fake = () => conn.testMode || conn.simMode;
  const safe = () => SAFETY.every(([id]) => state.checks[id]);

  // ---------------------------------------------------------------- stappen en voortgang
  function renderProgress() {
    const ok = STEPS.filter(([n]) => state.steps[n].s === 'ok').length;
    ui.progress.textContent = `Voortgang ${ok}/8`;
    ui.bar.value = ok;
  }
  function setStep(n, s, { auto = false } = {}) {
    // automatisch alleen omhoog (ok) of vanuit "niet gedaan"; een handmatige keuze wordt niet overschreven door "let op"/"fout"
    if (auto && s !== 'ok' && state.steps[n].s !== 'todo') return;
    state.steps[n].s = s;
    const card = cards[n];
    card.badge.textContent = ICON[s];
    card.badge.className = `rt-badge ${s}`;
    card.badge.setAttribute('aria-label', WORD[s]);
    for (const [name, button] of Object.entries(card.buttons)) button.setAttribute('aria-pressed', String(name === s));
    renderProgress();
    save();
  }
  function applyLock() {
    for (const [n] of STEPS) if (n > 1) cards[n].body.disabled = !safe();
    ui.lockNote.hidden = safe();
    setStep(1, safe() ? 'ok' : (state.steps[1].s === 'ok' ? 'todo' : state.steps[1].s), { auto: false });
  }

  function card(n, title, intro, ...body) {
    const badge = h('span', { class: 'rt-badge', role: 'img' });
    const buttons = {};
    for (const s of ['ok', 'warn', 'bad']) {
      buttons[s] = h('button', { type: 'button', class: 'rt-state', title: `Zet op: ${WORD[s]}`, 'aria-label': `Stap ${n}: ${WORD[s]}`, 'aria-pressed': 'false',
        onclick: () => setStep(n, state.steps[n].s === s ? 'todo' : s) }, ICON[s]);
    }
    const fieldset = h('fieldset', { class: 'rt-body', disabled: n > 1 && !safe() }, ...body);
    const note = h('textarea', { rows: 2, class: 'rt-note', placeholder: 'Notitie: wat zag je, wat viel op?', 'aria-label': `Notitie bij stap ${n}`, value: state.steps[n].note });
    note.addEventListener('input', () => { state.steps[n].note = note.value; save(); });
    cards[n] = { badge, body: fieldset, buttons };
    return h('section', { class: 'rt-card', 'aria-label': `Stap ${n}: ${title}` },
      h('div', { class: 'rt-head' }, badge, h('h3', { text: `${n}. ${title}` }), h('span', { class: 'rt-states' }, Object.values(buttons))),
      h('p', { class: 'note', text: intro }), fieldset, note);
  }

  const readout = (label, node) => h('div', { class: 'status-row' }, h('span', { text: label }), node);
  const strong = text => h('strong', { class: 'status-value', text });
  const button = (text, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, text);

  /** Een getalveld dat in `state.v[key]` bewaard wordt. */
  function field(key, label, unit, fallback, attrs = {}) {
    const input = h('input', { type: 'number', step: 'any', 'aria-label': label, value: state.v[key] ?? fallback ?? '', ...attrs });
    input.addEventListener('input', () => { const v = parseFloat(input.value); if (Number.isFinite(v)) state.v[key] = v; else delete state.v[key]; save(); });
    return { input, get: () => parseFloat(input.value), node: h('label', { class: 'field' }, h('span', null, label, h('em', { text: ` ${unit}` })), input) };
  }

  // ---------------------------------------------------------------- robotcommando's (alleen na een klik)
  async function send(command, { moving = false } = {}) {
    if (!robot.connected) { toast('Verbind eerst de robot (stap 2).', true); return false; }
    try {
      if (moving && robot.mirroring) await robot.stopReading();
      await robot.command(command);
      return true;
    } catch (error) { toast(error.message, true); return false; }
  }
  /** Stuur `command`, wacht `seconds`, stuur dan kbalance (of het gevraagde stopcommando). Geeft true als de tijd volledig om is. */
  async function timedRun(command, seconds, label) {
    if (running) { toast('Er loopt al een beweging. Stop die eerst.', true); return false; }
    if (!await send(command, { moving: true })) return false;
    const run = running = { final: 'kbalance', cancelled: false, timer: 0, resolve: null, label };
    setBusy(`${label}: nog ${seconds} s (Stop = kbalance)`);
    await new Promise(resolve => { run.resolve = resolve; run.timer = setTimeout(resolve, seconds * 1000); });
    running = null;
    if (run.final) await send(run.final);
    setBusy('');
    return !run.cancelled;
  }
  async function stopNow(final = 'kbalance') {
    if (running) { running.final = final; running.cancelled = true; clearTimeout(running.timer); running.resolve(); return; }
    await send(final);
  }
  function setBusy(text) { ui.busy.textContent = text; }

  // ---------------------------------------------------------------- stap 2: verbinden en eerste metingen
  const via = { ble: 'Bluetooth', serial: 'USB', test: 'Test (geen robot)', sim: 'Simulatie (geen robot)' };
  function renderConn() {
    const text = conn.connected ? `Verbonden via ${via[conn.transport] || conn.transport}` : 'Niet verbonden';
    ui.conn.textContent = text;
    ui.connBox.hidden = conn.connected;
    ui.disconnectBtn.hidden = !conn.connected;
    ui.fakeNote.hidden = !(conn.connected && fake());
  }
  function answered() { if (!fake()) setStep(2, 'ok', { auto: true }); }

  link.addEventListener('state', ({ detail }) => {
    conn = { connected: detail.connected, transport: detail.transport, testMode: !!detail.testMode, simMode: !!detail.simMode };
    renderConn();
    if (!detail.connected && running) { running.final = null; running.cancelled = true; clearTimeout(running.timer); running.resolve(); }
  });
  link.addEventListener('battery', ({ detail }) => {
    state.v.volts = detail.volts; save();
    ui.volts.textContent = `${fmt(detail.volts, 2)} V${detail.volts < LOW_VOLTS ? ' (laag: laad op)' : ''}`;
    ui.volts.classList.toggle('low', detail.volts < LOW_VOLTS);
    answered();
  });
  link.addEventListener('imu', ({ detail }) => {
    ui.gyro.textContent = `yaw ${fmt(detail.yaw)}°  pitch ${fmt(detail.pitch)}°  roll ${fmt(detail.roll)}°`;
    answered();
  });

  // ---------------------------------------------------------------- stap 3: camera
  function cameraText(status) {
    if (!status) return 'Het platform antwoordt niet.';
    const labels = { off: 'uit (nog niet verbonden)', connecting: 'verbinden...', streaming: 'verbonden', 'no-camera': 'bordje antwoordt, maar ziet geen camera', error: 'probleem' };
    const live = status.state === 'streaming' && status.frame > 0;
    return `${labels[status.state] || status.state}${live ? ` · ${status.fps} beelden/s` : ''}${status.message && !live ? ` · ${status.message}` : ''}`;
  }
  async function pollCamera() {
    if (root.hidden) return;
    let status = null;
    try { status = await api('/api/camera/status'); } catch { /* server herstart */ }
    ui.cam.textContent = cameraText(status);
    const d = status?.distance;
    ui.camDist.textContent = !status || status.state === 'off' ? '-' : !d ? 'geen meting' : d.cm == null ? 'niets binnen bereik' : `${Math.round(d.cm)} cm`;
    if (ui.navProgress) ui.navProgress.textContent = $('#locateProgress')?.textContent || '';
  }
  async function detectMarker() {
    const before = markers.last;
    ui.markerResult.textContent = 'Zoeken...';
    await markers.detect();
    const found = markers.last;
    const ids = found && found !== before ? (found.detections || []).map(d => `#${d.id}`) : [];
    if (ids.length) {
      state.v.marker = ids.join(', '); save();
      ui.markerResult.textContent = `Marker gezien: ${ids.join(', ')}.`;
      setStep(3, 'ok', { auto: true });
    } else {
      ui.markerResult.textContent = $('#markersResult')?.textContent.trim() || 'Geen marker gezien. Houd een geprinte ArUco-marker (DICT_4X4_50) recht voor de camera en probeer opnieuw.';
    }
  }

  // ---------------------------------------------------------------- stap 5: camera-montage
  const cam = {
    height: field('camHeight', 'Hoogte van de lens boven de grond', 'cm', '', { min: 1, max: 200 }),
    tilt: field('camTilt', 'Kanteling omlaag', '°', '', { min: -60, max: 60 }),
    forward: field('camForward', 'Lens vóór het midden van het lijf', 'cm', '', { min: -30, max: 50 }),
  };
  async function loadCamera() {
    try {
      const s = await api('/api/settings');
      cam.height.input.value = +(s.camera.height * 100).toFixed(2);
      cam.tilt.input.value = +Number(s.camera.tilt).toFixed(2);
      cam.forward.input.value = +(s.camera.forward * 100).toFixed(2);
      ui.camInfo.textContent = `Nu opgeslagen: hoogte ${fmt(s.camera.height * 100)} cm, kanteling ${fmt(s.camera.tilt)}°, vooruit ${fmt(s.camera.forward * 100)} cm, kijkhoek ${fmt(s.camera.hfov, 0)}° (blijft ongewijzigd).`;
    } catch (error) { toast(error.message, true); }
  }
  async function saveCamera() {
    const values = [cam.height.get(), cam.tilt.get(), cam.forward.get()];
    if (!values.every(Number.isFinite)) return toast('Vul hoogte, kanteling en vooruit-offset in.', true);
    try {
      const { distance_sources, ...settings } = await api('/api/settings');   // de rest van de instellingen blijft zoals het is
      settings.camera = { ...settings.camera, height: values[0] / 100, tilt: values[1], forward: values[2] / 100 };
      await api('/api/settings', 'PUT', settings);
      await scan?.reloadSettings?.();
      toast('Camera-montage opgeslagen (ook zichtbaar bij Scannen > Instellingen).');
      await loadCamera();
      setStep(5, 'ok', { auto: true });
    } catch (error) { toast(error.message, true); }
  }

  // ---------------------------------------------------------------- stap 6: loopsnelheid
  const walk = {
    sec: field('walkSec', 'Duur', 's', 3, { min: 1, max: 10 }),
    cm: field('walkCm', 'Gemeten afstand', 'cm', '', { min: 0 }),
    dev: field('walkDev', 'Zijwaartse afwijking over die afstand', 'cm', '', { min: 0 }),
    drift: field('walkDrift', 'Zijdrift', 'cm per m', '', { min: 0 }),
  };
  const clampSec = input => Math.min(10, Math.max(1, Number.isFinite(parseFloat(input.value)) ? parseFloat(input.value) : 3));
  function walkSpeed() {
    const cmValue = walk.cm.get(), sec = state.v.walkRunSec ?? clampSec(walk.sec.input);
    return Number.isFinite(cmValue) && cmValue > 0 ? cmValue / 100 / sec : null;
  }
  function showWalk() {
    const speed = walkSpeed();
    const dist = walk.cm.get(), dev = walk.dev.get();
    if (Number.isFinite(dist) && dist > 0 && Number.isFinite(dev)) {
      walk.drift.input.value = +(Math.abs(dev) / (dist / 100)).toFixed(1);
      state.v.walkDrift = parseFloat(walk.drift.input.value); save();
    }
    ui.walkOut.textContent = speed ? `${fmt(speed, 3)} m/s (${fmt(walk.cm.get(), 0)} cm in ${fmt(state.v.walkRunSec ?? clampSec(walk.sec.input), 1)} s, inclusief de start van de gait)` : 'Nog niet berekend';
    return speed;
  }
  function useWalk() {
    const speed = showWalk(), drift = walk.drift.get();
    if (!speed && !Number.isFinite(drift)) return toast('Vul eerst de gemeten afstand in.', true);
    if (speed) nav.setSetting('walk_speed_mps', Math.round(speed * 1000) / 1000);
    if (Number.isFinite(drift) && drift >= 0) nav.setSetting('drift_cm_per_m', drift);
    toast('In Navigatie gezet' + (speed ? ` (loopsnelheid ${fmt(speed, 3)} m/s` : ' (') + (Number.isFinite(drift) ? `${speed ? ', ' : ''}zijdrift ${fmt(drift)} cm/m` : '') + ').');
    setStep(6, 'ok', { auto: true });
  }

  // ---------------------------------------------------------------- stap 7: draaisnelheid en gyro-teken
  const turn = {
    sec: field('turnSec', 'Duur', 's', 3, { min: 1, max: 10 }),
    deg: field('turnDeg', 'Handmatig gemeten hoek (controle)', '°', '', { min: 0 }),
  };
  function showTurn() {
    const t = state.v.turn;
    const manual = turn.deg.get();
    const lines = [];
    if (t) {
      lines.push(`Gyro: yaw ${fmt(t.before)}° naar ${fmt(t.after)}° = ${t.delta >= 0 ? '+' : ''}${fmt(t.delta)}° in ${fmt(t.sec, 1)} s = ${fmt(Math.abs(t.delta) / t.sec, 1)} °/s`);
      lines.push(t.delta > 0 ? '✅ Links draaien laat yaw stijgen: gelijk aan de kaartconventie (tegen de klok in).'
        : t.delta < 0 ? '⚠️ Teken omgekeerd: links draaien laat yaw dalen. Niets is automatisch aangepast; meld dit aan Jolan (code-aanpassing nodig, zie overdracht 3.4).'
          : 'Geen draaiing gemeten.');
      if (Math.abs(t.delta) > 150) lines.push('⚠️ Bijna een halve draai: de gyro-hoek is dan dubbelzinnig. Draai korter.');
    }
    if (Number.isFinite(manual) && manual > 0) {
      const sec = t?.sec ?? clampSec(turn.sec.input);
      lines.push(`Handmeting: ${fmt(manual, 0)}° in ${fmt(sec, 1)} s = ${fmt(manual / sec, 1)} °/s${t ? ` (gyro: ${fmt(Math.abs(t.delta), 0)}°)` : ''}`);
    }
    ui.turnOut.textContent = lines.join('\n') || 'Nog niet gemeten';
  }
  function turnRate() {
    const t = state.v.turn, manual = turn.deg.get();
    if (Number.isFinite(manual) && manual > 0) return { value: manual / (t?.sec ?? clampSec(turn.sec.input)), by: 'handmeting' };
    if (t && t.delta !== 0) return { value: Math.abs(t.delta) / t.sec, by: 'gyro' };
    return null;
  }
  async function runTurn() {
    if (!robot.connected) return toast('Verbind eerst de robot (stap 2).', true);
    const sec = clampSec(turn.sec.input);
    const before = await robot.freshImu(800);
    if (!before) return toast('Geen gyro-antwoord (gp) voor de draai. Controleer de verbinding.', true);
    const finished = await timedRun('kvtL', sec, 'Draai links');
    if (!finished) return;
    await new Promise(resolve => setTimeout(resolve, 1000));   // laten uitdraaien voor de eindmeting
    const after = await robot.freshImu(800);
    if (!after) return toast('Geen gyro-antwoord (gp) na de draai.', true);
    const delta = angleDiff(after.yaw, before.yaw);
    state.v.turn = { before: before.yaw, after: after.yaw, delta, sec, fake: fake() };
    save();
    showTurn();
    if (!fake()) setStep(7, delta > 0 ? 'ok' : 'warn', { auto: true });
  }
  function useTurn() {
    const rate = turnRate();
    if (!rate) return toast('Draai eerst, of vul de handmatig gemeten hoek in.', true);
    nav.setSetting('turn_rate_dps', Math.round(rate.value * 10) / 10);
    toast(`Draaisnelheid ${fmt(rate.value, 1)} °/s (${rate.by}) in Navigatie gezet.`);
    if (state.steps[7].s === 'todo') setStep(7, 'ok', { auto: true });
  }

  // ---------------------------------------------------------------- logboekregel
  function logLine() {
    const v = state.v, parts = [];
    const st = n => WORD[state.steps[n].s];
    parts.push(`Robottest in het platform (Bittle X, BiBoard V1)${fake() ? ', TESTMODUS zonder echte robot' : ''}: ${STEPS.filter(([n]) => state.steps[n].s === 'ok').length}/8 stappen ok`);
    parts.push(`veiligheid ${st(1)}`);
    parts.push(`verbinding ${st(2)}${conn.connected ? ` via ${via[conn.transport] || conn.transport}` : ''}${Number.isFinite(v.volts) ? `, batterij ${fmt(v.volts, 2)} V` : ''}`);
    parts.push(`camera ${st(3)}${v.marker ? `, marker ${v.marker} gezien` : ''}`);
    parts.push(`nieuwe poten ${st(4)}`);
    const heights = [Number.isFinite(v.camHeight) && `hoogte ${fmt(v.camHeight)} cm`, Number.isFinite(v.camTilt) && `kanteling ${fmt(v.camTilt)}°`, Number.isFinite(v.camForward) && `vooruit ${fmt(v.camForward)} cm`].filter(Boolean);
    parts.push(`camera-montage ${st(5)}${heights.length ? ` (${heights.join(', ')})` : ''}`);
    const speed = walkSpeed();
    parts.push(`loopsnelheid ${st(6)}${speed ? ` ${fmt(speed, 3)} m/s` : ''}${Number.isFinite(v.walkDrift) ? `, zijdrift ${fmt(v.walkDrift)} cm/m` : ''}`);
    const rate = turnRate(), t = v.turn;
    parts.push(`draaisnelheid ${st(7)}${rate ? ` ${fmt(rate.value, 1)} °/s (${rate.by})` : ''}${t ? `, gyro-teken links = ${t.delta > 0 ? 'yaw plus (zoals de kaart)' : t.delta < 0 ? 'yaw min (OMGEKEERD)' : 'geen draaiing'}` : ''}`);
    parts.push(`navigatie ${st(8)}${v.found ? ', positie gevonden' : ''}${v.docked ? ', gedockt' : ''}`);
    const notes = STEPS.filter(([n]) => state.steps[n].note.trim()).map(([n]) => `S${n}: ${clean(state.steps[n].note)}`);
    if (notes.length) parts.push(`notities: ${notes.join('; ')}`);
    return `| ${today()} | ${clean(state.who) || '[naam]'} | UX/UI | ${clean(parts.join(', '))} | \`${DOC_PATH}\` |`;
  }
  async function copyLog() {
    const line = logLine();
    ui.logText.value = line;
    ui.logText.hidden = false;
    try {
      await navigator.clipboard.writeText(line);
      toast('Logboekregel gekopieerd. Plak hem bovenaan de tabel in LOGBOEK.md.');
    } catch {
      ui.logText.select();
      toast('Kopiëren lukt hier niet: selecteer de regel hieronder en kopieer met Ctrl+C.', true);
    }
  }

  // ---------------------------------------------------------------- opbouw van het scherm
  ui.progress = h('strong', { class: 'rt-progress' });
  ui.bar = h('progress', { max: 8, value: 0, 'aria-label': 'Voortgang' });
  ui.busy = h('p', { class: 'note', role: 'status' });
  ui.lockNote = h('p', { class: 'warn-text', role: 'status', text: 'Vink eerst alle punten bij stap 1 aan: de volgende stappen zijn nog uit.' });
  ui.who = h('input', { type: 'text', maxlength: 40, placeholder: 'jouw GitHub-naam', 'aria-label': 'Wie (voor de logboekregel)', value: state.who });
  ui.who.addEventListener('input', () => { state.who = ui.who.value; save(); });
  ui.logText = h('textarea', { class: 'rt-note', rows: 3, readonly: true, hidden: true, 'aria-label': 'Logboekregel' });

  // stap 1
  const checks = SAFETY.map(([id, text]) => {
    const box = h('input', { type: 'checkbox', checked: !!state.checks[id] });
    box.addEventListener('change', () => { state.checks[id] = box.checked; applyLock(); });
    return h('label', { class: 'check rt-check' }, box, ' ' + text);
  });

  // stap 2
  ui.conn = strong('Niet verbonden');
  ui.volts = strong('-');
  ui.gyro = strong('-');
  ui.fakeNote = h('p', { class: 'warn-text', hidden: true, text: 'Test- of simulatiemodus: de getallen zijn verzonnen en dit vinkje blijft handmatig.' });
  ui.disconnectBtn = button('Verbreek', () => $('#disconnect').click(), { hidden: true });
  ui.connBox = h('div', { class: 'row' },
    button('Verbind via Bluetooth', () => $('#connectBle').click(), { class: 'primary', title: 'Zelfde als de knop Bluetooth bovenaan (Chrome of Edge)' }),
    button('USB', () => $('#connectUsb').click(), { title: 'Zelfde als de knop USB bovenaan' }),
    button('Test (zonder robot)', () => $('#connectTest').click(), { title: 'Oefenen: commando\'s komen alleen in het logboek' }));

  // stap 3
  ui.cam = strong('-');
  ui.camDist = strong('-');
  ui.markerResult = h('p', { class: 'note', role: 'status' });

  // stap 5
  ui.camInfo = h('p', { class: 'note', role: 'status' });

  // stap 6/7
  ui.walkOut = strong('Nog niet berekend');
  ui.turnOut = h('pre', { class: 'rt-out', role: 'status', text: 'Nog niet gemeten' });
  walk.cm.input.addEventListener('input', showWalk);
  walk.dev.input.addEventListener('input', showWalk);
  walk.sec.input.addEventListener('input', () => { delete state.v.walkRunSec; showWalk(); });
  turn.deg.input.addEventListener('input', showTurn);

  // stap 8
  ui.navProgress = h('p', { class: 'note', role: 'status' });
  const navChecks = [['found', 'Zoek mijn positie: de robot vond zijn positie'], ['docked', 'Naar laadstation: de robot stond aan het eind in het dock']].map(([id, text]) => {
    const box = h('input', { type: 'checkbox', checked: !!state.v[id] });
    box.addEventListener('change', () => {
      state.v[id] = box.checked; save();
      if (state.v.found && state.v.docked) setStep(8, 'ok', { auto: true });
    });
    return h('label', { class: 'check rt-check' }, box, ' ' + text);
  });

  const legBox = h('input', { type: 'checkbox', checked: !!state.v.legs });
  legBox.addEventListener('change', () => { state.v.legs = legBox.checked; save(); setStep(4, legBox.checked ? 'ok' : 'todo'); });

  clear(root,
    h('div', { class: 'rt-top' },
      h('div', { class: 'row spread' }, ui.progress, ui.bar),
      h('div', { class: 'row' }, ui.who, button('Kopieer logboekregel', copyLog, { class: 'primary', title: 'Eén regel in het formaat van LOGBOEK.md, met de gemeten waarden' })),
      ui.logText,
      h('div', { class: 'row rt-stop' },
        button('Stop (kbalance)', () => stopNow('kbalance'), { class: 'danger', title: 'Stuurt kbalance: de robot staat weer stil' }),
        button('Motoren uit (d)', () => stopNow('d'), { class: 'danger', title: 'Stuurt d: alle motoren uit (noodstop)' }),
        button('Servo\'s uit zonder beweging', async () => {
          if (!robot.connected) return toast('Verbind eerst de robot (stap 2).', true);
          if (!confirm('Servo\'s uit zonder beweging? Er gaan commando\'s d 8 t/m d 15 en d 0 naar de robot: hij zakt door. Houd hem vast.')) return;
          try { const sent = await servosOffQuiet(robot); toast(`${sent} commando's d <index> gestuurd. [ONBEKEND: syntax met spatie.]`); } catch (error) { toast(error.message, true); }
        }, { class: 'danger', title: 'd 8 t/m d 15 en d 0: elke servo uit zonder naar een firmwarehouding te bewegen (kale d en kbalance doen dat wel; gevaarlijk bij een gewijzigde nulstand)' })),
      ui.busy),
    card(1, 'Veiligheid', 'Eerst de veiligheid. Zonder alle vinkjes blijven de volgende stappen uit.', ...checks, ui.lockNote),
    card(2, 'Robot verbinden', 'Verbind de robot en lees batterij en gyro. Een antwoord van de robot zet het vinkje vanzelf.',
      readout('Verbinding', ui.conn), ui.connBox, h('div', { class: 'row' }, ui.disconnectBtn),
      h('div', { class: 'row' },
        button('Balans (kbalance)', () => send('kbalance', { moving: true }), { title: 'De robot staat recht op zijn poten' }),
        button('Batterij lezen (P)', async () => { if (await send('P')) { /* antwoord komt als event */ } }),
        button('Gyro lezen (gp)', async () => { if (robot.connected) { try { await robot.readImu(); } catch (e) { toast(e.message, true); } } else toast('Verbind eerst de robot (stap 2).', true); })),
      readout('Batterij', ui.volts), readout('Gyro', ui.gyro), ui.fakeNote,
      h('p', { class: 'note', text: 'Noteer ook de firmwareversie van de robot (Bittle X, BiBoard V1) in de notitie.' })),
    card(3, 'Camera verbinden', 'Wifi-camera (XIAO): zet hem aan. Kent hij nog geen netwerk, dan maakt hij na ongeveer 20 s de hotspot "Bittle-Camera". Verbind daarmee, open 192.168.4.1 (opent meestal vanzelf), kies "Configure WiFi" en je 2,4 GHz-netwerk (5 GHz werkt niet). Daarna: kies bij de camera "Wifi-camera (XIAO)" (adres bittle-camera.local) en klik Verbind.',
      readout('Camera', ui.cam), readout('Afstand sensor (SRF05)', ui.camDist),
      h('div', { class: 'row' },
        button('Naar de camera-instellingen', () => { const target = $('#cameraPort'); target?.scrollIntoView({ block: 'center' }); target?.focus(); }),
        button('Verbind camera', () => { const connect = $('#cameraConnect'); if (connect && !connect.hidden) connect.click(); else toast('De camera is al verbonden (of kies eerst een poort).'); }, { class: 'primary' }),
        button('Marker voor de camera: kijk 1x', detectMarker)),
      ui.markerResult),
    card(4, 'Nieuwe poten', 'Dit platform stuurt nooit kalibratiecommando\'s. Een mens kalibreert de poten volgens _config/veiligheid-robot.md (Joint Calibrator), met de robot veilig vrij van de grond. Test daarna kort de nek en probeer een gang.',
      h('label', { class: 'check rt-check' }, legBox, ' Een mens heeft de poten gekalibreerd volgens de veiligheidsdoc'),
      h('div', { class: 'row' },
        button('Nek -30°', () => send('m 0 -30')), button('Nek 0°', () => send('m 0 0')), button('Nek +30°', () => send('m 0 30')),
        button('Ga naar Gang-maker', () => selectTab('gait'), { class: 'primary' })),
      h('p', { class: 'note', text: 'De sliders van de poten staan bij Besturen. Zet na de test de robot weer op balans (Stop (kbalance)).' })),
    card(5, 'Camera-montage meten', 'Meet met een liniaal en hoekmeter. De waarden komen in dezelfde camera-instellingen als bij Scannen > Instellingen (kijkhoek blijft zoals hij is).',
      h('div', { class: 'grid2' }, cam.height.node, cam.tilt.node, cam.forward.node),
      h('div', { class: 'row' }, button('Lees huidige', loadCamera), button('Opslaan', saveCamera, { class: 'primary' })),
      ui.camInfo,
      h('p', { class: 'note', text: 'Kanteling: het teken ("omlaag" is plus) controleer je met een voorwerp op bekende afstand in een scanbeeld.' })),
    card(6, 'Loopsnelheid', 'Zet de robot met vrije ruimte voor zich en een liniaal ernaast. De knop stuurt kwkF en na de ingestelde tijd kbalance. Meet daarna de afstand en de zijwaartse afwijking.',
      h('div', { class: 'grid2' }, walk.sec.node, walk.cm.node, walk.dev.node, walk.drift.node),
      h('div', { class: 'row' }, button('Loop X s vooruit', async () => {
        const sec = clampSec(walk.sec.input);
        state.v.walkRunSec = sec; save();
        await timedRun('kwkF', sec, 'Vooruit lopen');
        showWalk();
      }, { class: 'primary', title: 'kwkF, na X seconden kbalance' })),
      readout('Loopsnelheid', ui.walkOut),
      h('div', { class: 'row' }, button('Gebruik in navigatie', useWalk, { title: 'Zet walk_speed_mps en drift_cm_per_m in Navigatie > Instellingen' })),
      h('p', { class: 'note', text: 'De zijdrift volgt uit de afwijking en de afstand; je kunt hem ook zelf invullen. Herhaal de meting 3 keer. Opstartvertraging van de gait: [ONBEKEND], zit in de gemeten tijd.' })),
    card(7, 'Draaisnelheid en gyro-teken', 'De knop leest de gyro (gp), stuurt kvtL, daarna kbalance, en leest de gyro opnieuw. Links draaien moet de yaw laten stijgen (kaartconventie: tegen de klok in). Draai niet te lang: de gyro meet maar tot 180°.',
      h('div', { class: 'grid2' }, turn.sec.node, turn.deg.node),
      h('div', { class: 'row' }, button('Draai X s links', runTurn, { class: 'primary', title: 'gp, kvtL, na X seconden kbalance, gp' })),
      ui.turnOut,
      h('div', { class: 'row' }, button('Gebruik in navigatie', useTurn, { title: 'Zet turn_rate_dps in Navigatie > Instellingen (handmeting gaat voor op de gyro)' }))),
    card(8, 'Navigatie', 'Probeer pas als stap 3 tot en met 7 gedaan zijn. Stop kan altijd met Stop hier of Esc.',
      h('div', { class: 'row' },
        button('Zoek mijn positie', () => nav.locate(), { class: 'primary' }),
        button('Naar laadstation', () => nav.driveToDock(), { class: 'primary' }),
        button('Stop navigatie', () => nav.stop('Gestopt in Robottest'), { class: 'danger' })),
      ui.navProgress, ...navChecks,
      h('p', { class: 'note', text: 'Tip: één marker schuin gezien geeft geen positie. Draai de robot zodat hij een marker recht (of twee markers) ziet.' })),
    h('div', { class: 'row rt-reset' }, button('Opnieuw beginnen', () => {
      if (!confirm('Alle vinkjes, waarden en notities van de Robottest wissen?')) return;
      try { localStorage.removeItem(KEY); } catch { /* niets te wissen */ }
      location.reload();
    }, { title: 'Wist alleen de stand van deze tab in deze browser' })));

  for (const [n] of STEPS) setStep(n, state.steps[n].s);
  applyLock();
  renderConn();
  showWalk();
  showTurn();
  loadCamera();
  pollCamera();
  setInterval(pollCamera, 1500);
  return { logLine, get state() { return state; } };
}
