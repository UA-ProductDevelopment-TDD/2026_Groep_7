// Bittle Platform: wires the 3D robot, the real robot, the controls, the motion recorder, the motor layout, the camera
// and the map together. One rule keeps them in step: every pose the 3D robot takes is shown on the sliders, and with
// "Robot volgt" on it is sent to the real robot; Petoi skills are sent as commands and the 3D robot plays them along.
import { $, h, clear, toast, api } from './ui.js';
import { createTwin } from './twin.js';
import { createRobot } from './robot.js';
import { initControl } from './control.js';
import { initMotions } from './motions.js';
import { initMotors } from './motors.js';
import { initGait } from './gait.js';
import { initCamera } from './camera.js';
import { initScan } from './scan.js';
import { createEnvironment } from './environment.js';
import { initRobotStatus } from './robot-status.js';
import { initMarkers } from './markers.js';
import { initNav } from './nav.js';
import { initFox } from './fox.js';
import { initRobotTest } from './robottest.js';
import { initNulpunt } from './nulpunt.js';
import { initServoMontage } from './servo-montage.js';
import { teamNul, isLegJoint, robotToTwin } from './translation.js';

const twin = createTwin($('#twinView'), $('#twinOverlay'));
const robot = createRobot();
const follow = $('#followBox');
const modelSelect = $('#modelSelect');
let models = [], model = 'stock';

const following = () => follow.checked && robot.connected;

function manualPose(pose) {
  control.showPose(pose);
  if (following()) robot.sendPose(pose);
}

/** Skill plans come from the server as 3D joint angles through the motor layout (servo = angle x sign + offset). With "Nulstand: team-nul" on,
 *  the real robot gets those servo angles as robot angles, so the 3D robot shows robotToTwin(servo angle) to look like the real one. */
function planForTeamNul(plan) {
  if (!teamNul.on || !robot.layout) return plan;
  const convert = pose => Object.fromEntries(Object.entries(pose).map(([joint, angle]) => {
    const entry = robot.layout[joint];
    return [joint, entry && isLegJoint(joint) ? robotToTwin(joint, angle * entry.sign + entry.offset) : angle];
  }));
  return { ...plan, segments: plan.segments.map(([seconds, pose]) => [seconds, convert(pose)]) };
}

/** A Petoi command: the robot plays it itself (when connected), the 3D robot shows the same skill. */
async function playSkill(command, label) {
  if (robot.mirroring) await robot.stopReading();
  if (robot.connected) await robot.command(command);
  try {
    const plan = await api(`/api/skill?command=${encodeURIComponent(command)}&model=${model}`);
    twin.play(planForTeamNul(plan), { onPose: pose => control.showPose(pose) });
    $('#twinInfo').textContent = `${label}${plan.loop_from !== null ? ' · loopt tot Stop' : ''}`;
  } catch {
    $('#twinInfo').textContent = `${label} (alleen op de echte robot)`;
  }
  if (!robot.connected) toast(`${label}: alleen de 3D-robot (de echte robot is niet verbonden).`);
}

const control = initControl($('#drivePanel'), { twin, robot, playSkill, onManualPose: manualPose });
const motions = initMotions($('#motionsPanel'), { twin, robot, getModel: () => model, onPlayPose: manualPose });
// Gang-maker: speelt op de 3D-robot alleen via showPose (niet naar de echte robot); de echte robot krijgt alleen wat een knop daar vraagt.
try { initGait($('#gaitPanel'), { twin, robot, getModel: () => model, showPose: pose => control.showPose(pose) }); } catch (error) { console.error('Gang-maker', error); }
const motors = initMotors($('#motorsPanel'), {
  robot, getModel: () => model, getPose: () => twin.pose(), onLayout: layout => robot.setLayout(layout),
});
let mapEditor = null;
// The scanned surroundings in 3D round the twin, placed by where the robot stands on the map.
const surroundings = createEnvironment(twin);
const showSurroundings = (scans, turned) => surroundings.set(scans, mapEditor?.current()?.robot, turned);
const scan = initScan($('#scanPanel'), { robot, twin, playSkill, onPose: manualPose, mapApi: () => mapEditor, onScans: showSurroundings });
$('#surroundingsBox').addEventListener('change', event => surroundings.show(event.target.checked));
let wide = false;
$('#lookAround').addEventListener('click', () => {
  wide = !wide;
  twin.lookAround(wide);
  $('#lookAround').textContent = wide ? 'Dichtbij' : 'Overzicht';
});

// The real robot's joints, while reading them, drive the 3D robot.
robot.onPose((pose, mirror) => {
  if (!mirror) return;
  twin.stop();
  twin.setPose(pose);
  control.showPose(twin.pose());
});

// Gyro and battery of the robot
initRobotStatus($('#statusPanel'), robot.link);

// Connection
const connectButtons = ['#connectBle', '#connectUsb', '#connectTest', '#connectSim'].map(id => $(id));
async function connect(transport) {
  try {
    await robot.link.connect(transport);
    if (following()) robot.sendPose(twin.pose());
  } catch (error) {
    if (error.name === 'NotFoundError') return;  // the picker was closed
    toast(error.message, true);
    robot.link.dispatchEvent(new CustomEvent('log', { detail: { kind: 'error', message: `Verbinden via ${transport} lukt niet: ${error.message}` } }));
  }
}
$('#connectSim').addEventListener('click', () => connect('sim'));
$('#connectBle').addEventListener('click', () => connect('ble'));
$('#connectUsb').addEventListener('click', () => connect('serial'));
$('#connectTest').addEventListener('click', () => connect('test'));
$('#disconnect').addEventListener('click', () => robot.link.disconnect());
robot.link.addEventListener('state', ({ detail }) => {
  for (const button of connectButtons) button.hidden = detail.connected;
  $('#disconnect').hidden = !detail.connected;
  $('#robotDot').className = 'dot' + (detail.connected ? ' on' : '');
  const via = { ble: 'Bluetooth', serial: 'USB', test: 'test (geen robot)', sim: 'simulatie (geen robot)' }[detail.transport] || '';
  $('#robotStatus').textContent = detail.connected ? `Verbonden via ${via}` : (detail.message === 'Connection lost' ? 'Verbinding verbroken' : 'Niet verbonden');
});
follow.addEventListener('change', () => { if (following()) robot.sendPose(twin.pose()); });

// Log
const logBox = h('div', { class: 'log', role: 'log', 'aria-live': 'off' });
const commandInput = h('input', { type: 'text', maxlength: 64, placeholder: 'bv. kbalance, ksit, m 0 30, j', 'aria-label': 'Commando voor de robot' });
const sendForm = h('form', { class: 'row', onsubmit: async event => {
  event.preventDefault();
  if (!robot.connected) return toast('Verbind eerst de robot.', true);
  try {
    await robot.command(commandInput.value.trim());
    commandInput.select();
  } catch (error) {
    toast(error.message, true);
  }
} }, commandInput, h('button', { type: 'submit', class: 'primary' }, 'Stuur'));
clear($('#logPanel'), h('h3', { text: 'Commando sturen' }), sendForm,
  h('p', { class: 'note', text: 'Petoi-commando\'s: k + vaardigheid (kwkF, ksit…), m servo hoek, j = gewrichten lezen, d = motoren uit.' }),
  h('h3', { text: 'Logboek' }), logBox);
robot.link.addEventListener('log', ({ detail }) => {
  const line = h('div', { class: detail.kind, text: `${new Date().toLocaleTimeString()}  ${detail.kind}  ${detail.message}` });
  logBox.append(line);
  while (logBox.childElementCount > 400) logBox.firstElementChild.remove();
  logBox.scrollTop = logBox.scrollHeight;
});

// Tabs
const tabButtons = [...document.querySelectorAll('#tabList [role=tab]')];
function selectTab(name, focus = false) {
  for (const button of tabButtons) {
    const on = button.dataset.tab === name;
    button.setAttribute('aria-selected', on);
    button.tabIndex = on ? 0 : -1;
    if (on && focus) button.focus();
  }
  for (const panel of document.querySelectorAll('[role=tabpanel]')) panel.hidden = panel.dataset.tab !== name;
}
tabButtons.forEach((button, index) => {
  button.addEventListener('click', () => selectTab(button.dataset.tab));
  button.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step) selectTab(tabButtons[(index + step + tabButtons.length) % tabButtons.length].dataset.tab, true);
  });
});

// Camera
initCamera({
  onStatus(status) {
    const live = status.state === 'streaming' && status.frame > 0;
    $('#cameraDot').className = 'dot' + (live ? ' on' : status.state === 'off' ? '' : status.state === 'connecting' ? ' wait' : ' bad');
    $('#cameraBadge').textContent = live ? `aan · ${status.fps} beelden/s` : { off: 'uit', connecting: 'starten…', 'no-camera': 'geen camera op het bordje', error: 'probleem', streaming: 'starten…' }[status.state] || status.state;
  },
});

// "Waar ben ik?": ArUco markers in the camera picture give the robot's place on the map.
const nav = initNav($('#navPanel'), { robot, getMap: () => mapEditor, mapApi: () => mapEditor });
try { initFox($('#foxPanel'), { robot }); } catch (error) { console.error('Vos-paneel', error); }
const markers = initMarkers({ getMap: () => mapEditor, getNeck: () => twin.pose()['neck-joint'], isBusy: () => nav.busy() });
// Robottest: begeleide eerste test met de echte robot; hergebruikt robot, nav, markers, scan-instellingen en de tab Gang-maker.
try { initRobotTest($('#robottestPanel'), { robot, nav, markers, scan, selectTab }); } catch (error) { console.error('Robottest', error); }
// Nulpunt-wizard: een mens legt het nulpunt vast en vult de vertaaltabel van de Gang-maker; alle commando's na een klik en bevestiging.
try { initNulpunt($('#nulpuntPanel'), { robot, selectTab }); } catch (error) { console.error('Nulpunt', error); }
// Servo-montage: servo's een voor een op een hoek zetten (10-170, 90 = nulpunt) om poten los te schroeven; alleen na een klik.
try { initServoMontage($('#servoMontagePanel'), { robot, selectTab }); } catch (error) { console.error('Servo-montage', error); }

// Robot model
async function chooseModel(id) {
  model = id;
  const entry = models.find(m => m.id === id);
  try {
    await twin.load(entry.urdf);
  } catch (error) {
    $('#twinOverlay').hidden = false;
    $('#twinOverlay').textContent = error.message;
    $('#twinOverlay').classList.add('error');
  }
  robot.setLayout(motors.modelChanged());
  // Team-nul: de 3D-robot start bij robothoek 0 (poten gestrekt omlaag), zoals de gekalibreerde robot.
  if (teamNul.on) twin.setPose(Object.fromEntries(Object.keys(twin.pose()).map(joint => [joint, robotToTwin(joint, 0)])));
  control.setLimits(twin.limits());
  control.showPose(twin.pose());
  $('#twinInfo').textContent = entry.description;
  try { localStorage.setItem('platform-model', id); } catch { /* private mode */ }
}
modelSelect.addEventListener('change', () => chooseModel(modelSelect.value));

async function boot() {
  [models] = await Promise.all([api('/api/models'), motors.load()]);
  clear(modelSelect, models.map(m => h('option', { value: m.id, text: m.name })));
  let saved = 'stock';
  try { saved = localStorage.getItem('platform-model') || 'stock'; } catch { /* private mode */ }
  modelSelect.value = models.some(m => m.id === saved) ? saved : 'stock';
  await chooseModel(modelSelect.value);
  const info = await api('/api/info');
  // The map is its own module: if it fails to load, everything else still works.
  try {
    const { createMap } = await import('./map.js');
    mapEditor = createMap($('#mapPanel'), { canEdit: info.can_edit, toast, onChange: map => { scan.mapChanged(map); twin.world?.setMap(map); } });
    scan.mapChanged(mapEditor.current());
    twin.world?.setMap(mapEditor.current());
  } catch (error) {
    clear($('#mapPanel'), h('p', { class: 'error-text', text: 'De kaart kon niet laden: ' + error.message }));
  }
  if (!navigator.bluetooth) $('#connectBle').title = 'Bluetooth vanuit de browser werkt alleen in Chrome of Edge, op deze computer';
}

boot().catch(error => toast(error.message, true));

// Versleepbare kolomscheiders (kaart | midden | paneel); breedtes in localStorage, dubbelklik = standaard.
(function setupColumnResizers() {
  const layout = document.querySelector('.layout');
  if (!layout) return;
  const KEY = 'bittle-platform-cols', MIN_A = 260, MIN_B = 260, MIN_C = 340;
  const cols = {};
  const load = () => { try { Object.assign(cols, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* geen opslag */ } };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cols)); } catch (e) { /* geen opslag */ } };
  const narrow = () => window.matchMedia('(max-width: 760px)').matches;
  const wide = () => !window.matchMedia('(max-width: 1250px)').matches;
  const apply = () => {
    for (const k of ['colA', 'colC']) {
      if (cols[k] && !narrow() && (k === 'colC' || wide())) layout.style.setProperty('--' + k, cols[k] + 'px');
      else layout.style.removeProperty('--' + k);
    }
  };
  const poke = () => window.dispatchEvent(new Event('resize'));
  const handles = [];
  const place = () => {
    const r = layout.getBoundingClientRect();
    const map = layout.querySelector('.map-card').getBoundingClientRect();
    const side = layout.querySelector('.side').getBoundingClientRect();
    const mid = layout.querySelector('.camera-card').getBoundingClientRect();
    handles[0].style.left = ((map.right + mid.left) / 2 - r.left) + 'px';
    handles[1].style.left = ((mid.right + side.left) / 2 - r.left) + 'px';
    handles[0].style.display = wide() && !narrow() ? '' : 'none';
    handles[1].style.display = narrow() ? 'none' : '';
  };
  const make = (key, label) => {
    const el = document.createElement('div');
    el.className = 'col-resizer'; el.setAttribute('role', 'separator'); el.setAttribute('aria-orientation', 'vertical'); el.title = label + ' (dubbelklik = standaard)';
    el.addEventListener('pointerdown', ev => {
      ev.preventDefault(); el.setPointerCapture(ev.pointerId); el.classList.add('drag'); document.body.classList.add('col-dragging');
      const total = layout.clientWidth - 20 - 20; // padding + twee gaps
      const startX = ev.clientX;
      const start = key === 'colA' ? layout.querySelector('.map-card').getBoundingClientRect().width : layout.querySelector('.side').getBoundingClientRect().width;
      const move = e => {
        const dx = e.clientX - startX;
        if (key === 'colA') {
          const cw = layout.querySelector('.side').getBoundingClientRect().width;
          cols.colA = Math.round(Math.max(MIN_A, Math.min(start + dx, total - cw - MIN_B)));
        } else {
          const aw = layout.querySelector('.map-card').getBoundingClientRect().width;
          const max = wide() ? total - aw - MIN_B : total - MIN_A;
          cols.colC = Math.round(Math.max(MIN_C, Math.min(start - dx, max)));
        }
        apply(); place(); poke();
      };
      const up = () => { el.classList.remove('drag'); document.body.classList.remove('col-dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); save(); poke(); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
    el.addEventListener('dblclick', () => { delete cols[key]; apply(); place(); save(); poke(); });
    layout.appendChild(el); handles.push(el);
  };
  load(); make('colA', 'Kaart-breedte'); make('colC', 'Paneel-breedte'); apply(); place();
  window.addEventListener('resize', () => { apply(); place(); });
  if (window.ResizeObserver) new ResizeObserver(place).observe(layout);
})();
