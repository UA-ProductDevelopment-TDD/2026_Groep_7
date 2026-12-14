// Gyro (top bar): what the robot does with its IMU, in one of three modes (docs/robot.md, "Gyro"):
//   uit       the firmware's gyro balance off (gb); lib/link.js also sends gb on connecting (developer mode).
//   firmware  the firmware's own gyro balance on (gB) and kept on, also standing and after Stop: on a slope or a
//             higher object the BiBoard itself adjusts the legs, and during a firmware gait as well.
//   studio    the firmware balance off (gb); the Studio reads the IMU (gP, printed continuously) and changes the gait
//             it streams in "Live vanuit Studio": a tilt makes the legs on the low side longer (slowly, until level),
//             and leaning far forward or backward moves the feet that way (catching a fall). Only while walking Live.
// Both firmware and studio show the tilt in the top bar. [ONBEKEND]: which sign of pitch and roll means nose down and
// left side down on this robot: the readout says what the Studio assumes, and the ⇄ buttons turn it round.
import { h, clear, toast, round } from './ui.js';

const KEY = 'bittle-studio.gyro';
// Studio correction [ONBEKEND, tune on the robot]: how fast the legs level (mm per degree per reading, about 5 a second),
// how far at most, from which tilt the feet move to catch a fall, how far per degree beyond it, and at most.
const LEVEL_GAIN = 0.4, LEVEL_MAX = 20, CATCH_FROM = 6, CATCH_GAIN = 2, CATCH_MAX = 25;

export function initGyro(robot, root, { onCorrection }) {
  const link = robot.link;
  let mode = 'uit', applied = null, signs = { pitch: 1, roll: 1 }, level = { pitch: 0, roll: 0 }, readings = [];
  try {
    mode = ['uit', 'firmware', 'studio'].includes(localStorage.getItem(KEY)) ? localStorage.getItem(KEY) : 'uit';
    signs = { ...signs, ...JSON.parse(localStorage.getItem(`${KEY}.signs`) || '{}') };
  } catch { /* private window */ }

  const select = h('select', { 'aria-label': 'Gyro', title: 'Wat de robot met zijn gyroscoop doet (zie docs/robot.md)' },
    h('option', { value: 'uit', text: 'Gyro uit' }),
    h('option', { value: 'firmware', text: 'Gyro: firmware-balans' }),
    h('option', { value: 'studio', text: 'Gyro: Studio-correctie (Live)' }));
  select.value = mode;
  const readout = h('span', { class: 'status', role: 'status' });
  const flip = (axis, title) => h('button', { type: 'button', class: 'mini', title, onclick: () => {
    signs[axis] = -signs[axis];
    try { localStorage.setItem(`${KEY}.signs`, JSON.stringify(signs)); } catch { /* private window */ }
    toast(`Richting ${axis === 'pitch' ? 'voor/achter' : 'links/rechts'} omgedraaid.`);
  } }, '⇄');
  const flips = h('span', { class: 'row', hidden: true }, flip('pitch', 'Klopt "neus omlaag/omhoog" niet? Draai het om.'), flip('roll', 'Klopt "links/rechts omlaag" niet? Draai het om.'));
  clear(root, select, readout, flips);

  const reset = () => { level = { pitch: 0, roll: 0 }; onCorrection({ lengthen: {}, shift: 0 }); };

  /** Tell the robot what the chosen mode needs (only what changed). */
  async function apply() {
    if (!link.connected) { applied = null; return; }
    if (applied === mode) return;
    try {
      if (mode === 'firmware') await link.press('gB', 'Gyro');
      else if (applied === 'firmware' || applied === null) await link.press('gb', 'Gyro');
      await link.streamImu(mode !== 'uit');
      applied = mode;
    } catch (error) { toast(`Gyro instellen mislukt: ${error.message}`, true); }
    readout.textContent = mode === 'uit' ? '' : 'kanteling: wachten op de IMU…';
    flips.hidden = mode === 'uit';
    reset();
  }

  link.addEventListener('imu', ({ detail }) => {
    if (mode === 'uit') return;
    const now = performance.now();
    readings = [...readings.filter(t => now - t < 3000), now];
    const noseDown = signs.pitch * detail.pitch, leftDown = signs.roll * detail.roll;
    const hz = readings.length > 1 ? (readings.length - 1) / ((now - readings[0]) / 1000) : 0;
    readout.textContent = `${noseDown >= 0 ? 'neus omlaag' : 'neus omhoog'} ${round(Math.abs(noseDown), 1)}° · ${leftDown >= 0 ? 'links omlaag' : 'rechts omlaag'} ${round(Math.abs(leftDown), 1)}° · ${round(hz, 1)}/s`;
    if (mode !== 'studio') return;
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    level = { pitch: clamp(level.pitch + LEVEL_GAIN * noseDown, LEVEL_MAX), roll: clamp(level.roll + LEVEL_GAIN * leftDown, LEVEL_MAX) };
    const beyond = Math.abs(noseDown) - CATCH_FROM;
    // nose down: front legs longer than the back ones; left side down: left legs longer. The gaits stand with almost
    // straight legs (E1: 140 of at most 150 mm), so only shortening is possible: the longest leg stays as it is.
    const want = { LV: level.pitch + level.roll, RV: level.pitch - level.roll, RA: -level.pitch - level.roll, LA: -level.pitch + level.roll };
    const top = Math.max(...Object.values(want));
    onCorrection({
      lengthen: Object.fromEntries(Object.entries(want).map(([leg, v]) => [leg, round(v - top, 1)])),
      shift: beyond > 0 ? Math.sign(noseDown) * Math.min(CATCH_MAX, CATCH_GAIN * beyond) : 0,
    });
  });
  link.addEventListener('state', ({ detail }) => {
    if (!detail.connected) { applied = null; readout.textContent = ''; return; }
    if (applied === null) setTimeout(apply, 300);   // after link.js's own gb on connecting
  });
  // Stop (kbalance) ends a walk: the Studio correction starts from level again
  link.addEventListener('tx', ({ detail }) => { if (!detail.binary && detail.text === 'kbalance') reset(); });

  const listeners = [];
  select.addEventListener('change', () => {
    mode = select.value;
    for (const listener of listeners) listener(mode);
    try { localStorage.setItem(KEY, mode); } catch { /* private window */ }
    apply();
    toast({ uit: 'Gyro uit (gb).', firmware: 'Firmware-balans aan (gB): ook stilstaand. Eerst testen op een standaard.',
      studio: 'Studio-correctie: werkt tijdens Live vanuit Studio. Eerst testen op een standaard.' }[mode]);
  });
  return {
    get mode() { return mode; },
    /** Choose a mode as if it was picked in the list (the Basis buttons). */
    setMode(next) { if (next === mode) return; select.value = next; select.dispatchEvent(new Event('change')); },
    /** onChange(fn): fn(mode) after every change of mode. */
    onChange(listener) { listeners.push(listener); },
  };
}
