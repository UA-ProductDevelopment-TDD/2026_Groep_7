// Walking patterns ("gangen"): choose one, look at it on the 3D robot, play it on the real robot.
//
// A gait file (data/gangen/*.json, docs/gangen.md) holds what makes the frames, in one of two kinds:
// - a RECIPE: the settings of the foot-path generator of the team's Gang-maker (t3-ux-ui .../app/web/platform/gait.js on
//   main, builtinGaitVariant, 2026-12-07): every foot a straight line on the ground (stance) and a cosine arc through
//   the air (swing). Gang E1 and E2 are the team's "Gang 1e" and "Gang E2".
// - KEYFRAMES: per leg a few foot positions in the cycle, joined smoothly (keyframePath; made in keyframes.js).
// Both give per frame a foot position per leg; a small inverse kinematics turns it into robot angles (team-nul). On the
// way, how it is driven now is added (drive: backwards, a bend, the Studio's gyro correction).
//
// Playing on the robot, two ways (robot.js): "Firmware-gang" uploads the frames as the firmware's own gait (K with a
// positive period) and starts it with T; "Live vanuit Studio" streams every frame as an I packet. The drive pad
// (W A S D) sets the direction. Stop = kbalance. E1/E2 are never overwritten from here.
import { h, clear, toast, api, round, sleep } from './ui.js';
import { SERVO } from './robot.js';
import { initKeyframeEditor, recipeToKeyframes } from './keyframes.js';

// ---- the generator (from gait.js on main) ----------------------------------------------------------------------------

export const GAIT_JOINTS = ['left-front-shoulder-joint', 'left-front-knee-joint', 'right-front-shoulder-joint', 'right-front-knee-joint',
  'left-back-shoulder-joint', 'left-back-knee-joint', 'right-back-shoulder-joint', 'right-back-knee-joint'];
const UPPER_MM = 95, LOWER_MM = 55, RAD = Math.PI / 180;   // upper and lower leg of the Try 2 legs (as in the team's tools)
/** Default limits, used for a joint until its extremes are measured in the tab Kalibreren: front shoulders -120..75,
 * back -75..120, knees -75..120 (margin on the firmware's -80/+200). */
const DEFAULT_BOUNDS = joint => (joint.includes('knee') ? [-75, 120] : joint.includes('front') ? [-120, 75] : [-75, 120]);
/** What one I or K packet byte can carry (robot angles): -128..127. */
export const PACKET = [-128, 127];
let measured = {};   // per joint {lo, hi} in robot angles (null = that side not measured), from Kalibreren
/** The measured extremes in robot angles, from the tab Kalibreren (it turns the servo degrees into robot angles). */
export function setJointLimits(limits) { measured = limits || {}; }
/** The limits of a joint in robot angles: the measured extremes where there are, else the defaults; never past the packet. */
export const GANG_BOUNDS = joint => {
  const [lo, hi] = DEFAULT_BOUNDS(joint), m = measured[joint] || {};
  return [Math.max(PACKET[0], m.lo ?? lo), Math.min(PACKET[1], m.hi ?? hi)];
};
/** Robot angles s, k (team-nul) -> knee and foot (mm from the shoulder, x forward, y up): footToRobot the other way. */
export function legFromAngles(s, k) {
  const upper = (-90 - s) * RAD, lower = upper + k * RAD;
  const knee = { x: UPPER_MM * Math.cos(upper), y: UPPER_MM * Math.sin(upper) };
  return { knee, foot: { x: knee.x + LOWER_MM * Math.cos(lower), y: knee.y + LOWER_MM * Math.sin(lower) } };
}
export const LEG_MM = { upper: UPPER_MM, lower: LOWER_MM };
const GANG_LEGS = { LV: ['left-front', true], RV: ['right-front', true], RA: ['right-back', false], LA: ['left-back', false] };

/** Foot (x forward, y up, mm from the shoulder) -> robot angles {s, k}; sign = which way the knee bends; null = out of reach. */
export function footToRobot(x, y, sign) {
  const cosK = (x * x + y * y - UPPER_MM ** 2 - LOWER_MM ** 2) / (2 * UPPER_MM * LOWER_MM);
  if (cosK > 1 || cosK < -1) return null;
  const k = sign * Math.acos(cosK) / RAD;
  const upper = Math.atan2(y, x) / RAD - Math.atan2(LOWER_MM * Math.sin(k * RAD), UPPER_MM + LOWER_MM * Math.cos(k * RAD)) / RAD;
  return { s: ((-90 - upper + 180) % 360 + 360) % 360 - 180, k };
}

/** Foot path of a recipe (the team's generator): (leg, phase 0..1) -> {dx: mm forward of the leg's centre, z: mm above the ground}.
 * Stance: straight backwards on the ground for `duty` of the cycle; swing: a cosine arc up and forward. */
function recipePath(spec) {
  const half = spec.stride / 2, smooth = u => (1 - Math.cos(Math.PI * u)) / 2;
  return (leg, phase) => {
    const shifted = (((phase - spec.order[leg]) % 1) + 1) % 1;
    if (shifted < spec.duty) return { dx: half - spec.stride * shifted / spec.duty, z: 0 };
    const u = (shifted - spec.duty) / (1 - spec.duty), front = GANG_LEGS[leg][1];
    const lift = leg === 'RV' && spec.liftRV != null ? spec.liftRV : front ? spec.lift : (spec.liftR ?? spec.lift);
    return { dx: -half + spec.stride * smooth(u), z: lift * Math.sin(Math.PI * u) };
  };
}

/** Foot path of a keyframe gait: per leg keyframes {t: 0..1 of the cycle, x: mm forward of the leg's centre, z: mm high},
 * joined smoothly (a periodic Catmull-Rom curve); between two keyframes on the ground (z 0) the foot goes straight. */
export function keyframePath(spec) {
  return (leg, phase) => {
    const keys = [...spec.legs[leg]].sort((a, b) => a.t - b.t), n = keys.length;
    let k = n - 1;
    for (let j = 0; j < n; j++) if (keys[j].t <= phase) k = j;
    const at = j => keys[((j % n) + n) % n];
    const t0 = at(k).t, t1 = k + 1 < n ? at(k + 1).t : at(0).t + 1;
    const u = ((((phase - t0) % 1) + 1) % 1) / ((t1 - t0) || 1);
    const p1 = at(k), p2 = at(k + 1);
    if (p1.z === 0 && p2.z === 0) return { dx: p1.x + (p2.x - p1.x) * u, z: 0 };
    const p0 = at(k - 1), p3 = at(k + 2);
    const cr = (a, b, c, d) => .5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
    return { dx: cr(p0.x, p1.x, p2.x, p3.x), z: Math.max(0, cr(p0.z, p1.z, p2.z, p3.z)) };
  };
}

const pathOf = spec => (spec.type === 'keyframes' ? keyframePath(spec) : recipePath(spec));

/** Where a leg's foot path is centred: xc (mm forward of the shoulder) and h (shoulder height above the ground, mm; HF for the front legs). */
export function legBase(spec, leg) {
  const front = GANG_LEGS[leg][1];
  return { xc: leg === 'RV' && spec.xcRV != null ? spec.xcRV : front ? spec.xcF : spec.xcR, h: front && spec.HF != null ? spec.HF : spec.H };
}

/** The foot of one leg at one phase (x forward, y up, mm from the shoulder), as it is driven now (see gaitFrames). */
function footOf(spec, path, leg, phase, drive = {}) {
  const side = GANG_LEGS[leg][0], p = path(leg, phase), { xc, h: hh } = legBase(spec, leg);
  const turn = Math.max(-1, Math.min(1, drive.turn || 0));
  const inner = turn > 0 ? side.startsWith('left') : turn < 0 ? side.startsWith('right') : false;
  return { x: xc + p.dx * (inner ? 1 - 2 * Math.abs(turn) : 1) + (drive.shift || 0), y: -(hh + (drive.lengthen?.[leg] || 0)) + p.z };
}

/**
 * One leg at one phase of the cycle, for drawing it (keyframes.js): foot and knee (mm from the shoulder, x forward,
 * y up), the robot angles s and k (team-nul), and whether they are allowed (ok; else `problem` says why, in Dutch).
 */
export function legAt(spec, leg, phase) {
  const [side, front] = GANG_LEGS[leg], foot = footOf(spec, pathOf(spec), leg, phase);
  const r = footToRobot(foot.x, foot.y, front ? spec.kFront : spec.kRear);
  if (!r) return { foot, knee: null, ok: false, problem: 'voet buiten bereik' };
  const problems = [];
  for (const [part, joint, value] of [['schouder', `${side}-shoulder-joint`, r.s], ['knie', `${side}-knee-joint`, r.k]]) {
    const [lo, hi] = GANG_BOUNDS(joint);
    if (value < lo - 1 || value > hi + 1) problems.push(`${part} buiten ${lo}..${hi}°`);
  }
  const upper = (-90 - r.s) * RAD;   // direction of the upper leg (footToRobot backwards)
  return { foot, knee: { x: UPPER_MM * Math.cos(upper), y: UPPER_MM * Math.sin(upper) }, s: r.s, k: r.k, ok: !problems.length, problem: problems.join(', ') };
}

/** The pose of all legs at one phase (robot angles, put on the bounds); a leg out of reach is left out. */
export function poseAt(spec, phase) {
  const pose = {};
  for (const [leg, [side]] of Object.entries(GANG_LEGS)) {
    const r = legAt(spec, leg, phase);
    if (!r.knee) continue;
    for (const [joint, value] of [[`${side}-shoulder-joint`, r.s], [`${side}-knee-joint`, r.k]]) {
      const [lo, hi] = GANG_BOUNDS(joint);
      pose[joint] = round(Math.max(lo, Math.min(hi, value)), 1);
    }
  }
  return pose;
}

/**
 * The frames of a gait: [{joint: robot angle}] (spec.frames of them), or an Error saying which foot or joint fails.
 * drive: how to walk it now (not stored in the gait): reverse (backwards), turn (-1..1, + = left: the legs on the inside
 * of the bend make a smaller step, at 1 a step backwards = turn on the spot), and per leg `lengthen` {LV: mm} (the Studio's
 * gyro correction: + = that leg longer) and `shift` (mm, all feet forward).
 */
export function gaitFrames(spec, drive = {}) {
  const n = spec.frames, frames = [], path = pathOf(spec);
  for (let i = 0; i < n; i++) {
    const angles = {};
    for (const [leg, [side, front]] of Object.entries(GANG_LEGS)) {
      const f = footOf(spec, path, leg, i / n, drive);
      const r = footToRobot(f.x, f.y, front ? spec.kFront : spec.kRear);
      if (!r) throw new Error(`Voet ${leg} buiten bereik in stand ${i + 1}: maak de pas kleiner of het lichaam lager.`);
      for (const [joint, value] of [[`${side}-shoulder-joint`, r.s], [`${side}-knee-joint`, r.k]]) {
        const [lo, hi] = GANG_BOUNDS(joint);
        // up to 1° over a bound is put on the bound (E1 touches the knee bound -75°: other frame counts sample 0.1-0.2° past it)
        if (value < lo - 1 || value > hi + 1) throw new Error(`${leg} ${joint.includes('knee') ? 'knie' : 'schouder'} ${round(value, 1)}° buiten ${lo}..${hi} in stand ${i + 1}.`
          + (joint.includes('knee') && front ? ' De voorknie kan niet verder plooien: minder optillen vooraan of een kleinere pas.' : ''));
        angles[joint] = round(Math.max(lo, Math.min(hi, value)), 1);
      }
    }
    frames.push(angles);
  }
  if (!!spec.reverse !== !!drive.reverse) { const orig = frames.slice(); frames.forEach((_, i) => { frames[i] = orig[(n - i) % n]; }); }
  return frames;
}

/** The firmware's gait (OpenCatEsp32 skill.h): [period = frames, roll 0, pitch 0, angle ratio 1], then per frame the 8 leg servos 8..15. */
export function buildGaitSkill(frames) {
  if (frames.length < 2 || frames.length > 120) throw new Error('Een firmware-gang heeft 2 tot 120 standen.');
  const data = [frames.length, 0, 0, 1];
  for (const frame of frames) {
    const angles = Array(8).fill(0);
    for (const joint of GAIT_JOINTS) angles[SERVO[joint] - 8] = Math.max(PACKET[0], Math.min(PACKET[1], Math.round(frame[joint])));
    data.push(...angles);
  }
  return data;
}

/** Tempo (s per cycle) and frame rate (frames/s) -> the number of frames (8..120) and the frame rate that gives. */
export function timing(cycleSeconds, fps) {
  const frames = Math.max(8, Math.min(120, Math.round(fps * cycleSeconds)));
  return { frames, fps: round(frames / cycleSeconds, 1) };
}

// ---- robot angles (team-nul) -> angles of the 3D robot (from translation.js on main) ---------------------------------
const TWIN_SIGN = joint => (joint.startsWith('left') ? -1 : 1);
export const robotToTwin = (joint, angle) => (joint.includes('knee') ? TWIN_SIGN(joint) * (angle - 90) : -TWIN_SIGN(joint) * angle) + 0;
export const twinPose = frame => Object.fromEntries(Object.entries(frame).map(([joint, angle]) => [joint, robotToTwin(joint, angle)]));

// ---- the panel --------------------------------------------------------------------------------------------------------

/** The sliders: key, label, lowest, highest, step, how the value reads, only for recipes (not keyframe gaits). */
const SLIDERS = [
  ['cycleSeconds', 'Tempo', .3, 3, .025, (v, s) => `${round(v, 3)} s per cyclus (${round(1 / v, 2)} cycli/s)`],
  ['fps', 'Frame rate', 5, 40, 1, (v, s) => `${round(s.frames / s.cycleSeconds, 1)} frames/s · ${s.frames} standen per cyclus`],
  ['lift', 'Optillen voor', 0, 50, 1, v => `${v} mm (de voorknie mag niet voorbij −75°: dat begrenst dit)`, true],
  ['liftR', 'Optillen achter', 0, 50, 1, v => `${v} mm (achterpoten)`, true],
  ['stride', 'Pas', 10, 120, 1, v => `${v} mm`, true],
];
const PROTECTED = ['gang-e1', 'gang-e2'];   // the team's gaits: never overwritten or deleted from here
const DIRECTIONS = {   // drive pad: [label, title, reverse, turn sign]
  vooruit: ['▲', 'Vooruit (W)', false, 0], achteruit: ['▼', 'Achteruit (S)', true, 0],
  links: ['◀', 'Bocht naar links (A)', false, 1], rechts: ['▶', 'Bocht naar rechts (D)', false, -1],
};
const KEYS = { w: 'vooruit', s: 'achteruit', a: 'links', d: 'rechts' };
const slug = text => text.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'gang';

export function initGangen(root, { twin, robot, editor: editorRoot, stop, showTab }) {
  let editorWanted = false;   // the tab "Wandelpatroon maken" is open: the keyframe editor shows the chosen gait
  let gangen = [], chosen = null, base = null, spec = null, valid = false, ready = false, walking = false, firmwareGait = false;
  const drive = { direction: 'vooruit', reverse: false, turn: 0, bend: .5, lengthen: {}, shift: 0 };
  const gait = { frames: [], cycleSeconds: 1 };   // what the robot walks; robot.walk reads it every frame
  const list = h('div', { class: 'gang-list', role: 'listbox', 'aria-label': 'Gangen' });
  const details = h('div', { class: 'gang-details' });
  const warn = h('p', { class: 'warn-text', role: 'alert' });
  const walkInfo = h('p', { class: 'note', role: 'status' });
  const playButton = h('button', { type: 'button', class: 'primary', onclick: () => play(), title: 'Speelt de gang af op de robot, in een lus zonder pauze. Stop = de rode knop of Esc.' }, 'Speel af op robot');

  // how the gait reaches the robot
  const MODE_KEY = 'bittle-studio.afspelen';
  const mode = h('select', { 'aria-label': 'Hoe de gang naar de robot gaat' },
    h('option', { value: 'firmware', text: 'Firmware-gang (K): de robot speelt hem zelf' }),
    h('option', { value: 'live', text: 'Live vanuit Studio (I-pakketten)' }));
  try { mode.value = localStorage.getItem(MODE_KEY) === 'live' ? 'live' : 'firmware'; } catch { /* private window */ }
  const modeNote = h('p', { class: 'note' });
  const showMode = () => {
    modeNote.textContent = mode.value === 'live'
      ? 'Live: de Studio stuurt elke stand op zijn moment; schuifjes, richting en gyro-correctie werken meteen. Via Bluetooth eerst laag testen (5-10 frames/s).'
      : 'Firmware-gang: de standen gaan één keer naar de robot, die ze zelf in een lus afspeelt. Hoe snel bepaalt de firmware (te meten). Een andere richting stuurt de gang opnieuw; een schuifje: opnieuw Speel af.';
  };
  mode.addEventListener('change', () => { try { localStorage.setItem(MODE_KEY, mode.value); } catch { /* private window */ } showMode(); });
  showMode();

  // drive pad: forward, backward, bend left/right, stop (also W A S D; Esc = Stop everywhere)
  const padButtons = Object.fromEntries(Object.entries(DIRECTIONS).map(([key, [label, title]]) =>
    [key, h('button', { type: 'button', class: 'pad', title, 'aria-label': title, onclick: () => steer(key) }, label)]));
  const bend = h('input', { type: 'range', min: .1, max: 1, step: .05, value: drive.bend, 'aria-label': 'Hoe scherp de bocht' });
  const bendValue = h('span', { class: 'slider-value' });
  const showBend = () => { bendValue.textContent = drive.bend >= 1 ? 'draaien ter plaatse' : `binnenpoten ${Math.round((1 - 2 * drive.bend) * 100)} % pas`; };
  bend.addEventListener('input', () => { drive.bend = Number(bend.value); showBend(); if (drive.turn) { drive.turn = Math.sign(drive.turn) * drive.bend; update(); steerRobot(); } });
  showBend();
  const pad = h('div', { class: 'drive' },
    h('div', { class: 'pad-grid' }, h('span'), padButtons.vooruit, h('span'), padButtons.links,
      h('button', { type: 'button', class: 'pad stop', title: 'Stop (Esc)', 'aria-label': 'Stop', onclick: () => stop() }, '■'),
      padButtons.rechts, h('span'), padButtons.achteruit, h('span')),
    h('div', { class: 'drive-side' }, h('b', { text: 'Besturen' }),
      h('label', { class: 'slider' }, h('span', { text: 'Bocht' }), bend, bendValue),
      h('p', { class: 'note', text: 'Toetsen: W vooruit, S achteruit, A links, D rechts, Esc stop. Zonder robot: alleen in 3D.' })));

  const resetButton = h('button', { type: 'button', onclick: () => choose(chosen), title: 'Alles terug naar de bewaarde gang' }, 'Terug naar origineel');
  const saveAsButton = h('button', { type: 'button', onclick: () => save(true), title: 'De gang zoals hij nu is bewaren als een nieuwe gang in de lijst' }, 'Bewaar als nieuwe gang');
  const saveButton = h('button', { type: 'button', onclick: () => save(false), title: 'De wijzigingen in deze gang bewaren' }, 'Bewaar');
  const deleteButton = h('button', { type: 'button', onclick: remove, title: 'Deze gang wissen' }, 'Wis gang');
  const sliders = SLIDERS.map(([key, label, lo, hi, step, text, recipeOnly]) => {
    const input = h('input', { type: 'range', min: lo, max: hi, step, 'aria-label': label });
    const value = h('span', { class: 'slider-value' });
    input.addEventListener('input', () => change(key, Number(input.value)));
    return { key, input, value, text, recipeOnly, row: h('label', { class: 'slider' }, h('span', { text: label }), input, value) };
  });
  // the bar on top of the tab "Wandelpatroon maken": which gait, tempo, frame rate, save
  const kfGang = h('select', { 'aria-label': 'Gang om te bewerken' });
  kfGang.addEventListener('change', () => {
    const next = gangen.find(g => g.id === kfGang.value);
    if (!next) return;
    if (dirty() && !confirm(`De wijzigingen aan "${chosen.name}" zijn niet bewaard. Toch een andere gang kiezen?`)) { kfGang.value = chosen.id; return; }
    choose(next);
  });
  const kfNumber = (key, attrs) => {
    const input = h('input', { type: 'number', ...attrs });
    input.addEventListener('change', () => { const v = Number(input.value); if (Number.isFinite(v) && v >= attrs.min && v <= attrs.max) change(key, v); syncBar(); });
    return input;
  };
  const kfTempo = kfNumber('cycleSeconds', { min: .3, max: 3, step: .025, 'aria-label': 'Tempo: seconden per cyclus' });
  const kfFps = kfNumber('fps', { min: 5, max: 40, step: 1, 'aria-label': 'Frame rate: standen per seconde' });
  const kfReset = h('button', { type: 'button', onclick: () => choose(chosen), title: 'Alles terug naar de bewaarde gang' }, 'Terug naar origineel');
  const kfSave = h('button', { type: 'button', onclick: () => save(false), title: 'De wijzigingen in deze gang bewaren' }, 'Bewaar');
  const kfSaveAs = h('button', { type: 'button', class: 'primary', onclick: () => save(true), title: 'De gang zoals hij nu is bewaren als een nieuwe gang in de lijst' }, 'Bewaar als nieuwe gang');
  const kfWarn = h('p', { class: 'warn-text', role: 'alert' });
  const kfInfo = h('span', { class: 'note' });
  const toolbar = h('div', { class: 'kf-bar' },
    h('div', { class: 'row' }, h('label', { class: 'check' }, h('b', { text: 'Gang' }), kfGang),
      h('label', { class: 'check' }, 'tempo (s per cyclus)', kfTempo), h('label', { class: 'check' }, 'frame rate (/s)', kfFps), kfInfo,
      h('span', { class: 'kf-spacer' }), kfReset, kfSave, kfSaveAs),
    kfWarn);
  const dirty = () => !!spec && JSON.stringify(spec) !== JSON.stringify(base);
  function syncBar() {
    if (!spec) return;
    kfGang.value = chosen.id;
    if (document.activeElement !== kfTempo) kfTempo.value = spec.cycleSeconds;
    if (document.activeElement !== kfFps) kfFps.value = round(spec.frames / spec.cycleSeconds, 1);
    kfInfo.textContent = `${spec.frames} standen per cyclus${chosen.spec.type === 'keyframes' ? '' : ' · omgezet uit een recept, nog niet bewaard'}`;
    kfWarn.textContent = warn.textContent;
    kfSave.hidden = saveButton.hidden;
    kfSave.disabled = saveButton.disabled;
    kfSaveAs.disabled = saveAsButton.disabled;
    kfReset.disabled = !dirty();
  }
  const editor = initKeyframeEditor(editorRoot, {
    legAt, legBase, poseAt, toolbar, onChange: () => update(),
    onPose: (s, phase) => { twin.stop(); twin.setPose(twinPose(poseAt(s, phase))); },   // the 3D robot follows the play head
    onClose: () => showTab('studio'),
    onTest: testPose, onFollow: followPose, onPlayRecording: playPoses,
    onSaveRecording: () => { update(); save(true); },
  });

  // ---- the keyframe editor's "Uittesten op de robot": one stand at a time as an I packet (robot.ready: safe, servos on)
  let followPending = null, followTimer = 0;
  const FOLLOW_MS = 150;   // "robot volgt mee": at most ~7 stands a second (Bluetooth glues faster packets together)
  const robotReady = () => robot.ready();
  /** One stand {joint: robot angle} to the robot: 'sent', 'offline' (no robot) or 'cancelled'. */
  async function testPose(pose) {
    if (!robot.connected) return 'offline';
    try {
      if (!(await robotReady())) return 'cancelled';
      robot.sendPose(pose);
      return 'sent';
    } catch (error) { toast(error.message, true); return 'cancelled'; }
  }
  function followPose(pose) {
    if (!robot.awake) return;
    followPending = pose;
    if (!followTimer) followTimer = setTimeout(() => { followTimer = 0; if (followPending) robot.sendPose(followPending); followPending = null; }, FOLLOW_MS);
  }
  /** Recorded stands one after the other, `seconds` apart, on the 3D robot and (when connected) the robot; Stop ends it. */
  async function playPoses(poses, seconds) {
    const live = robot.connected && (await robotReady()), before = robot.stops;
    if (robot.connected && !live) return;
    for (const pose of poses) {
      if (robot.stops !== before) return;
      twin.stop(); twin.setPose(twinPose(pose));
      if (live) robot.sendPose(pose);
      if (poses.length > 1) await sleep(seconds * 1000);
    }
  }
  editor.close();

  async function load(select) {
    try { gangen = await api('/api/gangen'); } catch (error) { toast(error.message, true); gangen = []; }
    clear(list, gangen.length ? gangen.map(g => h('button', {
      type: 'button', class: 'gang-item', role: 'option', 'aria-selected': 'false', 'data-id': g.id, onclick: () => choose(g),
    }, h('b', { text: g.name }), h('small', { text: `${g.spec.type === 'keyframes' ? 'keyframes · ' : ''}${g.author || ''}` }))) : h('p', { class: 'note', text: 'Geen gangen in data/gangen/.' }));
    clear(kfGang, gangen.map(g => h('option', { value: g.id, text: g.spec.type === 'keyframes' ? g.name : `${g.name} (recept, wordt keyframes)` })));
    const next = gangen.find(g => g.id === (select || chosen?.id)) || gangen[0];
    if (next) choose(next);
  }

  function choose(gang) {
    chosen = gang;
    for (const item of list.children) item.setAttribute('aria-selected', String(item.dataset.id === gang.id));
    base = structuredClone(gang.spec);
    if (base.type !== 'keyframes') base.liftR ??= base.lift;   // the back legs lift as the front ones unless the recipe says otherwise
    spec = structuredClone(base);
    editor.close();
    render();
    if (editorWanted) openEditor();
  }

  function render() {
    const s = spec, keyframes = s.type === 'keyframes';
    const row = (label, value) => h('tr', null, h('th', { text: label }), h('td', { text: value }));
    clear(details,
      h('h3', { text: chosen.name }),
      h('p', { class: 'note', text: chosen.note }),
      h('div', { class: 'sliders' }, sliders.filter(sl => !(keyframes && sl.recipeOnly)).map(sl => sl.row)),
      warn,
      h('table', { class: 'gang-spec' },
        row('Lichaamshoogte', `${s.H} mm${s.HF != null ? ` (voor ${s.HF} mm)` : ''}`),
        keyframes
          ? row('Keyframes', Object.entries(s.legs).map(([leg, keys]) => `${leg} ${keys.length}`).join(' · '))
          : [row('Steun', `${Math.round(s.duty * 100)} % van de cyclus`),
            row('Volgorde (fase)', Object.entries(s.order).map(([leg, v]) => `${leg} ${Math.round(v * 100)}%`).join(' · '))]),
      h('div', { class: 'row' },
        keyframes
          ? h('button', { type: 'button', onclick: () => showTab('keyframes'), title: 'Voetbanen aanpassen in het tabblad Wandelpatroon maken' }, 'Bewerk keyframes')
          : h('button', { type: 'button', onclick: () => showTab('keyframes'), title: 'Zet deze gang om naar keyframes (start, einde en top van elke pas) en open hem in het tabblad Wandelpatroon maken' }, 'Maak keyframe-gang hiervan'),
        resetButton, saveButton, saveAsButton, deleteButton),
      walkInfo);
    for (const slider of sliders) slider.input.value = spec[slider.key];
    deleteButton.hidden = saveButton.hidden = PROTECTED.includes(chosen.id);
    update();
  }

  function toKeyframes() {
    const t = timing(spec.cycleSeconds, spec.fps);
    spec = recipeToKeyframes({ ...spec, frames: t.frames });
    render();
    editor.open(spec);
    syncBar();
  }

  /** The tab "Wandelpatroon maken" opens: the chosen gait in the editor (a recipe is turned into keyframes first). */
  function openEditor() {
    editorWanted = true;
    if (!chosen) return;   // load() chooses one and comes back here
    if (spec.type !== 'keyframes') return toKeyframes();
    if (!editor.isOpen) editor.open(spec);
    syncBar();
  }
  function closeEditor() {
    editorWanted = false;
    if (!editor.isOpen) return;
    editor.close();
    preview();
  }

  /** A slider moved: tempo and frame rate together give the number of frames. */
  function change(key, value) {
    spec[key] = value;
    if (key === 'lift' && base.liftRV != null) spec.liftRV = base.lift ? round(base.liftRV * value / base.lift, 1) : value;
    if (key === 'cycleSeconds' || key === 'fps') spec.frames = timing(spec.cycleSeconds, spec.fps).frames;
    update();
  }

  /** Make the frames of the gait as it is driven now; the 3D robot (unless quiet) and a live walk follow at once.
   * What fails keeps the last good frames. */
  function update(quiet = false) {
    for (const slider of sliders) slider.value.textContent = slider.text(spec[slider.key], spec);
    let frames;
    try { frames = makeFrames(); } catch (error) {
      if (quiet) return;   // keep walking as before
      valid = false;
      warn.textContent = `${error.message}${walking ? ' De robot loopt verder met de laatste instelling die wel kon.' : ''}`;
      saveButton.disabled = saveAsButton.disabled = true;
      syncBar();
      return;
    }
    gait.frames = frames;
    gait.cycleSeconds = spec.cycleSeconds;
    if (quiet) return;
    valid = true;
    warn.textContent = '';
    const changed = JSON.stringify(spec) !== JSON.stringify(base);
    saveButton.disabled = resetButton.disabled = !changed;
    saveAsButton.disabled = false;
    syncBar();
    preview();
  }

  /** The frames with the gyro correction, or the largest part of it that fits; an Error when even none fits. */
  function makeFrames() {
    let failure;
    for (const part of [1, .75, .5, .25, 0]) {
      const scaled = { ...drive, shift: drive.shift * part, lengthen: Object.fromEntries(Object.entries(drive.lengthen).map(([leg, v]) => [leg, v * part])) };
      try { return gaitFrames(spec, scaled); } catch (error) { failure = error; }
    }
    throw failure;
  }

  /** Loop the gait on the 3D robot; while the keyframe editor is open, the 3D robot follows its play head instead. */
  function preview() {
    if (editor.isOpen) return editor.sync();
    if (!valid) return twin.stop();
    const seconds = gait.cycleSeconds / gait.frames.length;
    twin.play({ segments: gait.frames.map(frame => [seconds, twinPose(frame)]), loop_from: 0, ease: false });
  }

  /** Drive pad: set the direction; the 3D robot shows it, a connected robot walks it. */
  function steer(direction) {
    const [, , reverse, sign] = DIRECTIONS[direction];
    Object.assign(drive, { direction, reverse, turn: sign * drive.bend });
    for (const [key, button] of Object.entries(padButtons)) button.classList.toggle('active', key === direction);
    update();
    steerRobot();
  }
  function steerRobot() {
    if (!robot.connected) return;
    if (walking) return;   // live: the new frames are already being walked
    play();
  }

  async function play() {
    if (!valid) return toast('Deze instelling kan niet gemaakt worden (zie de melding).', true);
    if (!robot.connected) return toast('Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', true);
    if (!ready && !confirm('Staat de robot klaar? Eerst op een standaard of met iemand die hem opvangt (veiligheid-robot.md). Stop = de rode knop of Esc.')) return;
    ready = true;
    preview();
    if (mode.value === 'firmware') {
      try {
        await robot.gait(buildGaitSkill(gait.frames), `${chosen.name} · ${drive.direction}`);
        firmwareGait = true;
        walkInfo.textContent = `Firmware-gang ${drive.direction}: ${gait.frames.length} standen per cyclus. Stop = de rode knop of Esc.`;
      } catch (error) { toast(error.message, true); }
      return;
    }
    walking = true;
    playButton.disabled = true;
    walkInfo.textContent = 'De robot gaat eerst in balanshouding (servo\'s aan), daarna loopt hij. Schuifjes en richting werken meteen; Stop = de rode knop of Esc.';
    try {
      // I packets do not switch servos on after rest (d), so first the balance pose
      const before = robot.stops;
      await robot.command('kbalance');
      await sleep(1000);
      if (robot.stops === before) await robot.walk(gait, ({ asked, carried, skipped }) => {
        walkInfo.textContent = skipped
          ? `Gevraagd ${round(asked, 1)} frames/s, de verbinding haalt ${round(carried, 1)}: ${skipped} standen overgeslagen om op tijd te blijven. Verlaag de frame rate of gebruik USB.`
          : `De robot loopt ${drive.direction}: ${round(carried, 1)} frames/s, alles op tijd.`;
      });
    } catch (error) { toast(error.message, true); }
    walking = false;
    playButton.disabled = false;
    walkInfo.textContent = '';
  }
  // Stop (kbalance, from anywhere) ends a firmware gait: the pad then starts it again
  robot.link.addEventListener('tx', ({ detail }) => { if (!detail.binary && detail.text === 'kbalance' && firmwareGait) { firmwareGait = false; walkInfo.textContent = ''; } });

  async function save(asNew) {
    const keyframes = spec.type === 'keyframes';
    let id = chosen.id, name = chosen.name;
    if (asNew || PROTECTED.includes(id)) {
      name = prompt('Naam van de nieuwe gang:', `${chosen.name.replace(/\s*\((aangepast|keyframes).*\)$/, '')} (${keyframes ? 'keyframes' : 'aangepast'})`)?.trim();
      if (!name) return;
      id = slug(name);
      for (let k = 2; gangen.some(g => g.id === id); k++) id = `${slug(name).slice(0, 36)}-${k}`;
    }
    const t = timing(spec.cycleSeconds, spec.fps);
    const changes = keyframes ? ['keyframes'] : SLIDERS.filter(([key]) => spec[key] !== base[key]).map(([key, label]) => `${label.toLowerCase()} ${base[key]} → ${spec[key]}`);
    const note = asNew || PROTECTED.includes(chosen.id)
      ? `Gemaakt van "${chosen.name}" (${new Date().toLocaleDateString('nl-BE')}): ${changes.join(', ') || 'zelfde instellingen'}.`
      : chosen.note;
    try {
      await api(`/api/gangen/${id}`, 'PUT', { name, author: 'Bittle Studio', note, spec: { ...spec, frames: t.frames, fps: t.fps } });
      toast(`Bewaard als "${name}" (data/gangen/${id}.json).`);
      await load(id);
    } catch (error) { toast(error.message, true); }
  }

  async function remove() {
    if (PROTECTED.includes(chosen.id) || !confirm(`Gang "${chosen.name}" wissen (data/gangen/${chosen.id}.json)? Dat kan niet ongedaan gemaakt worden.`)) return;
    try { await api(`/api/gangen/${chosen.id}`, 'DELETE'); chosen = null; await load(); } catch (error) { toast(error.message, true); }
  }

  // keys W A S D (not while typing in a field)
  document.addEventListener('keydown', event => {
    const direction = KEYS[event.key.toLowerCase()];
    if ((document.body.dataset.tab || 'studio') !== 'studio') return;   // only in the tab Studio do W A S D make the robot walk
    if (!direction || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.('input, select, textarea')) return;
    event.preventDefault();
    steer(direction);
  });

  clear(root,
    h('div', { class: 'card-head' }, h('h2', { text: 'Gangen' }),
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: preview, title: 'Speelt de gekozen gang in een lus op de 3D-robot' }, 'Bekijk in 3D'),
        mode, playButton)),
    modeNote,
    pad,
    h('div', { class: 'gang-body' }, list, details));
  padButtons.vooruit.classList.add('active');
  load();
  return {
    reload: load,
    openEditor, closeEditor,
    /** The measured extremes changed (Kalibreren): make the frames again with the new limits. */
    limitsChanged() { if (spec) update(); },
    /** The Studio's gyro correction (gyro.js): per leg longer/shorter (mm) and all feet forward (mm). */
    setCorrection({ lengthen, shift }) {
      drive.lengthen = lengthen || {};
      drive.shift = shift || 0;
      if (spec) update(true);
    },
  };
}
