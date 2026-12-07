// Robot-status: gyro (yaw, pitch, roll) and battery voltage of the real robot, read with gp / gP / P.
// Needs a connected robot (the test mode answers with made-up numbers, see TEST_IMU in bittle-link/link.js).
import { h, clear, toast } from './ui.js';

const LOW_VOLTS = 7.0;  // the firmware's own "low battery" limit (OpenCat); under 6.8 V it sees no battery at all

/** Fill `element` with the status panel. `link` is the Bittle Link (robot.link). */
export function initRobotStatus(element, link) {
  const value = text => h('strong', { class: 'status-value', text });
  const yaw = value('-'), pitch = value('-'), roll = value('-'), volts = value('-');
  const age = h('p', { class: 'note', role: 'status' });
  const warning = h('p', { class: 'warn-text', role: 'alert', hidden: true });
  let lastImuAt = 0, lastBatteryAt = 0, testing = false;

  const liveButton = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => run(() => link.streamImu(!link.imuStreaming)) }, 'Gyro live aan');
  const buttons = [
    h('button', { type: 'button', onclick: () => run(() => link.readImu()) }, 'Gyro 1x'),
    liveButton,
    h('button', { type: 'button', onclick: () => run(() => link.readBattery()) }, 'Batterij'),
  ];

  async function run(action) {
    if (!link.connected) return toast('Verbind eerst de robot.', true);
    try { await action(); } catch (error) { toast(error.message, true); }
    showLive();
  }

  const degrees = number => `${number.toFixed(1)}°`;
  function showLive() {
    const on = link.connected && link.imuStreaming;
    liveButton.textContent = on ? 'Gyro live uit' : 'Gyro live aan';
    liveButton.setAttribute('aria-pressed', String(on));
  }
  function showAge() {
    const seconds = at => Math.round((Date.now() - at) / 1000);
    const parts = [];
    if (lastImuAt) parts.push(`gyro ${seconds(lastImuAt)} s geleden`);
    if (lastBatteryAt) parts.push(`batterij ${seconds(lastBatteryAt)} s geleden`);
    age.textContent = parts.length ? `Laatste meting: ${parts.join(', ')}` : 'Nog geen meting. Verbind de robot en druk op een knop.';
  }

  link.addEventListener('imu', ({ detail }) => {
    lastImuAt = detail.t;
    yaw.textContent = degrees(detail.yaw); pitch.textContent = degrees(detail.pitch); roll.textContent = degrees(detail.roll);
    showAge();
  });
  link.addEventListener('battery', ({ detail }) => {
    lastBatteryAt = detail.t;
    volts.textContent = `${detail.volts.toFixed(2)} V`;
    const low = detail.volts < LOW_VOLTS;
    volts.classList.toggle('low', low);
    warning.hidden = !low;
    warning.textContent = low ? `Batterij laag (${detail.volts.toFixed(2)} V, grens ${LOW_VOLTS.toFixed(1)} V): laad de batterij op voor je verder gaat.` : '';
    showAge();
  });
  link.addEventListener('state', ({ detail }) => {
    testing = detail.testMode;
    showLive();
    if (!detail.connected) { yaw.textContent = pitch.textContent = roll.textContent = volts.textContent = '-'; warning.hidden = true; lastImuAt = lastBatteryAt = 0; }
    showAge();
  });
  setInterval(() => { if (lastImuAt || lastBatteryAt) showAge(); }, 1000);

  const row = (label, node) => h('div', { class: 'status-row' }, h('span', { text: label }), node);
  clear(element,
    h('h3', { text: 'Robotstatus' }),
    row('Draaiing (yaw)', yaw), row('Voor/achter (pitch)', pitch), row('Zij (roll)', roll), row('Batterij', volts),
    warning, age,
    h('div', { class: 'row' }, buttons),
    h('p', { class: 'note', text: 'Gyro en batterij komen van de robot zelf (gp, gP en P). In testmodus zijn de getallen verzonnen. Welke kant yaw opgaat bij linksom draaien is nog niet op de echte robot gecontroleerd.' }));
  showAge();
  return { get testing() { return testing; } };
}
