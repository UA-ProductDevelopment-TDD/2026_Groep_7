// Bittle Studio: wires the page together. Top bar = connections (robot, camera + ToF), the gyro mode and Stop.
// Tab "Studio": left the 3D robot and its surroundings, right camera + ToF and the walking patterns.
// Tab "Wandelpatroon maken": the keyframe editor (keyframes.js) beside the 3D robot.
// Tab "Kalibreren": every servo to an angle you type (kalibratie.js) beside the 3D robot. Map: CLAUDE.md.
import { $, h, toast, api } from './ui.js';
import { createTwin } from './twin.js';
import { createRobot } from './robot.js';
import { initGangen } from './gangen.js';
import { initGyro } from './gyro.js';
import { initCameraPanel } from './camerapanel.js';
import { createOmgeving } from './omgeving.js';
import { initScan } from './scan.js';
import { initKalibratie } from './kalibratie.js';
import { initBasis } from './basis.js';

const twin = createTwin($('#twinView'), $('#twinOverlay'));
const robot = createRobot();
const gangen = initGangen($('#gangenPanel'), { twin, robot, editor: $('#keyframePanel'), stop: () => stopAll(), showTab: tab => showTab(tab) });
const gyro = initGyro(robot, $('#gyroBox'), { onCorrection: correction => gangen.setCorrection(correction) });
initBasis($('#basisBox'), { robot, gyro });   // Basis: gyro, voice, touch and random behaviours on / off
const kalibratie = initKalibratie($('#kalibratiePanel'), { twin, robot, onLimits: () => gangen.limitsChanged() });   // measured extremes = gait limits
$('#zeroPose').addEventListener('click', () => kalibratie.zero());   // "Nulpositie" in the tab Studio

// ---- tabs: "Studio" (connect, gaits, camera), "Wandelpatroon maken" (the keyframe editor beside the 3D robot) and
// "Kalibreren" (servos to an angle). The tab is in the address (#keyframes, #kalibratie), so a reload keeps it. Same
// page, other layout: studio.css, body[data-tab].
const TABS = ['studio', 'keyframes', 'kalibratie'];
function showTab(tab) {
  if (!TABS.includes(tab)) tab = 'studio';
  document.body.dataset.tab = tab;
  for (const button of document.querySelectorAll('.tabs [role=tab]')) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
  if (location.hash.slice(1) !== (tab === 'studio' ? '' : tab)) history.replaceState(null, '', tab === 'studio' ? location.pathname : `#${tab}`);
  if (tab === 'keyframes') gangen.openEditor(); else gangen.closeEditor();
  if (tab === 'kalibratie') kalibratie.open();
  window.scrollTo({ top: 0 });
}
for (const button of document.querySelectorAll('.tabs [role=tab]')) button.addEventListener('click', () => showTab(button.dataset.tab));
showTab(location.hash.slice(1));
// the 3D robot sticks under the top bar in the keyframe tab; the top bar's height changes when it wraps
new ResizeObserver(() => document.documentElement.style.setProperty('--topbar-h', `${$('.topbar').offsetHeight}px`)).observe($('.topbar'));

// ---- 3D surroundings: live (what camera and ToF see now) and neck scans (docs/3d-omgeving.md)
const omgeving = createOmgeving(twin);
let neck = 0;
const cameraPanel = initCameraPanel($('#cameraPanel'), {
  onDepth: rows => omgeving.setLive({ image: cameraPanel?.image, rows, settings: cameraPanel?.settings, neck }),
});
/** Turn the head: the 3D robot always, the real robot when connected (servo 0, an I packet). */
function setNeck(angle) {
  neck = angle;
  twin.setPose({ 'neck-joint': angle });
  if (robot.connected) robot.sendPose({ 'neck-joint': angle });
}
const scanControls = initScan($('#omgevingBar'), { twin, robot, omgeving, camera: cameraPanel, setNeck });

// ---- the 3D robot: Bittle X with the Try 2 legs
api('/api/info').then(info => twin.load(info.model)).catch(error => {
  $('#twinOverlay').hidden = false;
  $('#twinOverlay').classList.add('error');
  $('#twinOverlay').textContent = `3D-model niet geladen: ${error.message}`;
});

// ---- robot connection
const robotButtons = ['#connectBle', '#connectUsb', '#connectTest'].map(id => $(id));
async function connectRobot(transport) {
  try { await robot.link.connect(transport); } catch (error) { if (error.name !== 'NotFoundError') toast(error.message, true); }
}
$('#connectBle').addEventListener('click', () => connectRobot('ble'));
$('#connectUsb').addEventListener('click', () => connectRobot('serial'));
$('#connectTest').addEventListener('click', () => connectRobot('test'));
$('#disconnectRobot').addEventListener('click', () => robot.link.disconnect());
robot.link.addEventListener('state', ({ detail }) => {
  for (const button of robotButtons) button.hidden = detail.connected;
  $('#disconnectRobot').hidden = !detail.connected;
  $('#robotDot').className = 'dot' + (detail.connected ? ' on' : '');
  const via = { ble: 'Bluetooth', serial: 'USB', test: 'test (geen robot)' }[detail.transport] || '';
  $('#robotStatus').textContent = detail.connected ? `verbonden via ${via}` : (detail.message === 'Connection lost' ? 'verbinding verbroken' : 'niet verbonden');
});
if (!navigator.bluetooth) $('#connectBle').title = 'Bluetooth vanuit de browser werkt alleen in Chrome of Edge';

// ---- Stop (button and Esc): the 3D robot stops, the real robot goes to its balance pose
async function stopAll() {
  twin.stop();
  scanControls.stop();
  try { await robot.stop(); } catch (error) { toast(error.message, true); }
}
$('#stopAll').addEventListener('click', stopAll);
document.addEventListener('keydown', event => { if (event.key === 'Escape') stopAll(); });

// ---- camera + ToF (the camera-XIAO, docs/camera-en-tof.md): connect, and a short status
const WIFI = 'wifi://', HOST_KEY = 'bittle-studio.camera-host';
const port = $('#cameraPort'), host = $('#cameraHost');
try { host.value = localStorage.getItem(HOST_KEY) || 'bittle-camera.local'; } catch { host.value = 'bittle-camera.local'; }
let camera = { state: 'off' };
async function listPorts() {
  try {
    const ports = await api('/api/camera/ports');
    port.replaceChildren(...ports.map(p => h('option', { value: p.device, text: p.wifi ? '📶 Wifi' : `${p.device}${p.likely ? ' · camera' : ''}` })));
  } catch (error) { toast(error.message, true); }
  showCamera();
}
async function connectCamera() {
  let chosen = port.value;
  if (!chosen) return toast('Geen poort gevonden: steek de USB-C van de XIAO in, of kies Wifi.', true);
  if (chosen.startsWith(WIFI)) {
    const address = host.value.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '') || 'bittle-camera.local';
    try { localStorage.setItem(HOST_KEY, address); } catch { /* private window */ }
    chosen = WIFI + address;
  }
  try { camera = await api('/api/camera/connect', 'POST', { port: chosen, resolution: '240' }); } catch (error) { toast(error.message, true); }
  showCamera();
}
function showCamera(depth) {
  const off = camera.state === 'off', live = camera.state === 'streaming' && camera.frame > 0;
  $('#connectCamera').hidden = port.hidden = !off;
  host.hidden = !off || !port.value.startsWith(WIFI);
  $('#disconnectCamera').hidden = off;
  $('#cameraDot').className = 'dot' + (live ? ' on' : off ? '' : camera.state === 'connecting' ? ' wait' : ' bad');
  const tof = depth?.hz ? ` · ToF 8×8 ${depth.hz} Hz` : camera.distance ? ` · afstand ${camera.distance.cm == null ? '–' : Math.round(camera.distance.cm) + ' cm'}` : '';
  $('#cameraStatus').textContent = off ? 'uit' : live ? `beeld ${camera.fps}/s${tof}`
    : { connecting: 'starten…', 'no-camera': `bordje antwoordt, camera niet${tof}`, error: camera.message || 'probleem' }[camera.state] || camera.state;
}
port.addEventListener('change', () => showCamera());
$('#connectCamera').addEventListener('click', connectCamera);
$('#disconnectCamera').addEventListener('click', async () => { camera = await api('/api/camera/disconnect', 'POST').catch(() => ({ state: 'off' })); showCamera(); });
async function pollCamera() {
  try {
    camera = await api('/api/camera/status');
    showCamera(camera.state === 'off' ? null : await api('/api/camera/depth'));
  } catch { /* the server is restarting */ }
  setTimeout(pollCamera, 1000);
}
listPorts();
pollCamera();

// ---- log
const log = $('#log');
robot.link.addEventListener('log', ({ detail }) => {
  if (detail.kind === 'RX' && /^\s*(MCU|ICM)\s*:/.test(detail.message)) return;   // IMU lines: the gyro readout in the top bar shows them
  log.append(h('div', { class: detail.kind, text: `${new Date().toLocaleTimeString()}  ${detail.kind}  ${detail.message}` }));
  while (log.childElementCount > 300) log.firstElementChild.remove();
  log.scrollTop = log.scrollHeight;
});
