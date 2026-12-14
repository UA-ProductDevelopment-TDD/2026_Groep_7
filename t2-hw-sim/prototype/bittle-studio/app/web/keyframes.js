// Keyframe editor: make a gait by posing the robot's legs in a side view at moments of the cycle; the page joins the
// keyframes smoothly (gangen.js keyframePath) and turns every frame into angles. docs/gangen.md, "Keyframes".
//
// Side view: the robot from its left side (LV and LA in front, RV and RA faint behind) or from its right side. The legs
// are drawn as the robot will hold them at the play head (upper leg, knee, lower leg; inverse kinematics from
// gangen.js legAt). Drag a foot: that leg gets a keyframe at the play head (a new one, or the one already there).
// Drag a numbered point on a foot path: that keyframe moves (a point wins over a foot right next to it, so no second
// keyframe appears beside it). Near the ground a foot snaps onto it (z 0); between two
// keyframes on the ground it goes straight. Red = a joint out of its bounds there.
// Time line: one row per leg; thick = foot on the ground, a block = a turn (the foot in the air, from lift-off to
// touchdown). Drag in it to move the play head, drag a diamond to move a keyframe in time, drag a block to move the whole
// leg in time, double-click in a row to add a keyframe. Times snap to 0.5 % and to the other legs' keyframes (Shift:
// free). The strip under the ruler turns red where more than one foot is in the air. "Elke poot om de beurt" makes a
// gait where the legs step one after the other (LV, RA, RV, LA by default). "Poot voor poot bewaken" (on when the gait
// has never two feet in the air at once): a change that would put two feet in the air at the same time (more than now)
// is undone; a foot dragged up where that is not allowed slides over the ground instead. Undo with Ctrl+Z.
// "Uittesten op de robot": send the stand at the play head to the real robot (button or T; "robot volgt" = it follows
// while you drag), and record every tested stand. The recording plays back stand by stand, and "Maak gang van opname"
// turns it into keyframes (one moment per recorded stand) and saves it as a new gait.
import { h, clear, round, toast } from './ui.js';

export const LEGS = ['LV', 'RV', 'RA', 'LA'];
const LEG_NAMES = { LV: 'linksvoor', RV: 'rechtsvoor', RA: 'rechtsachter', LA: 'linksachter' };
const SIDES = {   // forward: which way the robot's head points on the screen when seen from that side
  links: { label: 'Linkerkant', legs: ['LV', 'LA'], far: ['RV', 'RA'], forward: -1 },
  rechts: { label: 'Rechterkant', legs: ['RV', 'RA'], far: ['LV', 'LA'], forward: 1 },
};
const SIDE_OF = { LV: 'links', LA: 'links', RV: 'rechts', RA: 'rechts' };
const FRONT = { LV: true, RV: true, RA: false, LA: false };
const ROWS = ['LV', 'LA', 'RV', 'RA'];
const COLOURS = { LV: '#7cc4fa', LA: '#6ad08a', RV: '#c9a0ff', RA: '#f2a65a' };
// half the distance between front and back shoulders, only for drawing: bittle-try2.urdf, shoulder joints at y 0.052264 and -0.051923 m
const SHOULDER = 52.1;
const X = [-80, 80], Z = [0, 60], SNAP = 2, MAX_KEYS = 12, SAME = .004;
// moment of each leg relative to the others, per pattern (fraction of the cycle)
const PATTERNS = {
  draf: { label: 'Draf (LV+RA samen, dan RV+LA)', LV: 0, RA: 0, RV: .5, LA: .5 },
  golf: { label: 'Golf (LV, RA, RV, LA na elkaar)', LV: 0, RA: .25, RV: .5, LA: .75 },
  samen: { label: 'Alle poten tegelijk', LV: 0, RA: 0, RV: 0, LA: 0 },
};
const BODY_KEYS = ['legs', 'H', 'HF', 'xcF', 'xcR', 'kFront', 'kRear', 'cycleSeconds', 'frames'];
const STEP = .005;   // time grid of the time line (0.5 % of the cycle)
const t3 = v => round(((v % 1) + 1) % 1, 3);
const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));

/** A recipe as keyframes: per leg the start and end of the stance (on the ground) and the top of the swing. */
export function recipeToKeyframes(spec) {
  const half = spec.stride / 2, legs = {};
  for (const leg of LEGS) {
    const o = spec.order[leg], front = leg === 'LV' || leg === 'RV';
    const lift = leg === 'RV' && spec.liftRV != null ? spec.liftRV : front ? spec.lift : (spec.liftR ?? spec.lift);
    legs[leg] = [
      { t: t3(o), x: half, z: 0 },
      { t: t3(o + spec.duty), x: -half, z: 0 },
      { t: t3(o + spec.duty + (1 - spec.duty) / 2), x: 0, z: lift },
    ].sort((a, b) => a.t - b.t);
  }
  const { H, HF, xcF, xcR, xcRV, kFront, kRear, frames, cycleSeconds, fps, reverse } = spec;
  return Object.fromEntries(Object.entries({ type: 'keyframes', H, HF, xcF, xcR, xcRV, kFront, kRear, frames, cycleSeconds, fps, reverse, legs })
    .filter(([, v]) => v !== undefined));
}

/**
 * root: the card; legAt/legBase/poseAt: gangen.js (one leg at one phase; where its foot path is centred; all robot
 * angles at one phase); toolbar: an element shown under the title (gangen.js: which gait, tempo, save); onChange: the
 * keyframes changed; onPose(spec, phase): show this moment on the 3D robot; onClose: "Terug naar Studio".
 * The real robot (gangen.js): onTest(pose) -> 'sent' | 'offline' | 'cancelled'; onFollow(pose): a stand while "robot
 * volgt" is on (only once onTest sent one); onPlayRecording(poses, seconds): one after the other on the robot and in 3D;
 * onSaveRecording(): the keyframes were replaced by the recording, save them as a new gait.
 */
export function initKeyframeEditor(root, { legAt, legBase, poseAt, toolbar, onChange, onPose, onClose, onTest, onFollow, onPlayRecording, onSaveRecording }) {
  let spec = null, side = 'links', leg = 'LV', selected = null, phase = 0, playing = 0, drag = null, showFar = true;
  let undo = [], redo = [], guard = false, warned = 0;
  let follow = false, recording = [], recordOn = true;   // "Uittesten op de robot"
  const view = h('canvas', { class: 'kf-view', 'aria-label': 'Zijaanzicht van de robot: sleep een voet om een keyframe te maken' });
  const time = h('canvas', { class: 'kf-time', 'aria-label': 'Tijdlijn: één rij per poot' });
  const sideTabs = h('div', { class: 'row', role: 'tablist', 'aria-label': 'Zijaanzicht' });
  const transport = h('div', { class: 'row kf-transport' });
  const readout = h('div', { class: 'kf-readout' });
  const fields = h('div', { class: 'row kf-fields' });
  const turnFields = h('div', { class: 'row kf-fields' });
  const body = h('div', { class: 'row kf-fields' });
  const guardRow = h('div', { class: 'row kf-fields kf-guard' });
  const undoButton = h('button', { type: 'button', title: 'Ongedaan maken (Ctrl+Z)', onclick: () => undoRedo(undo, redo) }, '↶ Ongedaan');
  const redoButton = h('button', { type: 'button', title: 'Opnieuw (Ctrl+Y)', onclick: () => undoRedo(redo, undo) }, '↷ Opnieuw');
  const pattern = h('select', { 'aria-label': 'Patroon voor de andere poten' }, Object.entries(PATTERNS).map(([value, p]) => h('option', { value, text: p.label })));
  const keysOf = l => spec.legs[l];
  const keyAt = (l, t) => keysOf(l).find(k => Math.abs(k.t - t) < SAME || Math.abs(k.t - t) > 1 - SAME);
  const frameOf = p => Math.floor(p * spec.frames + 1e-6) % spec.frames;
  const span = (a, b) => ((b - a) % 1 + 1) % 1;   // from a to b, forward around the cycle
  /** The turns of a leg: every run of keyframes in the air, with the keyframe on the ground before (lift-off, a) and
   * after it (touchdown, b). A leg whose keyframes are all in the air, or all on the ground, has none. */
  function turnsOf(l) {
    const keys = keysOf(l), n = keys.length, turns = [];
    if (keys.every(k => k.z > 0) || keys.every(k => k.z === 0)) return turns;
    for (let i = 0; i < n; i++) {
      if (!(keys[i].z > 0 && keys[(i - 1 + n) % n].z === 0)) continue;
      const run = [keys[(i - 1 + n) % n]];
      let j = i;
      while (keys[j % n].z > 0) run.push(keys[j++ % n]);
      run.push(keys[j % n]);
      turns.push({ a: run[0].t, b: run[run.length - 1].t, keys: run, whole: run[0] === run[run.length - 1] });
    }
    return turns;
  }
  const turnOfKey = (l, key) => turnsOf(l).find(turn => turn.keys.includes(key)) || turnsOf(l)[0] || null;
  /** Give a turn a new lift-off and touchdown moment; its keyframes in the air keep their place within it. */
  function setTurn(l, turn, a, b) {
    const before = span(turn.a, turn.b), after = span(a, b);
    if (turn.whole || after < .02) return toast('Een beurt duurt minstens 2 % van de cyclus.', true), false;
    const moved = turn.keys.map(k => [k, t3(a + span(turn.a, k.t) / before * after)]);
    moved[moved.length - 1][1] = t3(b);
    const others = keysOf(l).filter(k => !turn.keys.includes(k));
    if (others.some(k => span(a, k.t) <= after + 1e-9))
      return toast(`Andere keyframes van ${l} liggen in dat stuk: verplaats of wis die eerst.`, true), false;
    const times = [...others.map(k => k.t), ...moved.map(([, t]) => t)];
    if (new Set(times).size !== times.length) return toast('Twee keyframes zouden op hetzelfde moment vallen.', true), false;
    remember();
    for (const [k, t] of moved) k.t = t;
    keysOf(l).sort((x, y) => x.t - y.t);
    return true;
  }

  // ---- "Poot voor poot bewaken": never (more) feet in the air at the same time
  /** Every moment a foot is in the air: {l, a, len} (a leg with all its keyframes in the air: the whole cycle). */
  const airOf = () => LEGS.flatMap(l => {
    const keys = keysOf(l);
    if (keys.length && keys.every(k => k.z > 0)) return [{ l, a: 0, len: 1 }];
    return turnsOf(l).map(turn => ({ l, a: turn.a, len: turn.whole ? 1 : span(turn.a, turn.b) }));
  });
  /** How long two legs are in the air together, in total (fraction of the cycle), and the pair that overlaps most. */
  function overlap() {
    const air = airOf();
    let total = 0, worst = null, most = 0;
    for (let i = 0; i < air.length; i++) for (let j = i + 1; j < air.length; j++) {
      const p = air[i], q = air[j];
      if (p.l === q.l) continue;
      let both = 0;
      for (const k of [-1, 0, 1]) both += Math.max(0, Math.min(p.a + p.len, q.a + k + q.len) - Math.max(p.a, q.a + k));
      total += both;
      if (both > most) { most = both; worst = [p.l, q.l]; }
    }
    return { total: total < 1e-6 ? 0 : total, worst };
  }
  function warnOverlap(pair) {
    if (performance.now() - warned < 1500) return;
    warned = performance.now();
    toast(`Poot voor poot: dan zijn ${pair[0]} en ${pair[1]} tegelijk in de lucht. Til een voet alleen op in zijn eigen beurt, of zet "Poot voor poot bewaken" uit.`, true);
  }
  /**
   * Make a change to the keyframes (change() returns false = not possible). With the guard on it is undone again when
   * feet would be in the air together longer than before. Returns whether the change stays.
   */
  function guarded(change, { quiet = false } = {}) {
    const saved = Object.fromEntries(LEGS.map(l => [l, keysOf(l).map(k => [k, k.t, k.x, k.z])]));
    const before = guard ? overlap().total : 0;
    const ok = change() !== false, after = ok && guard ? overlap() : null;
    if (ok && (!after || after.total <= before + 1e-6)) return true;
    for (const l of LEGS) spec.legs[l] = saved[l].map(([k, t, x, z]) => Object.assign(k, { t, x, z }));
    if (after && !quiet) warnOverlap(after.worst);
    return false;
  }
  function setGuard(on) {
    guard = on;
    const now = overlap();
    if (on && now.total) toast(`Nu al samen in de lucht: ${now.worst.join(' en ')}. Alleen wijzigingen die dat niet erger maken, gaan nog door.`);
    show();
  }

  // ---- changes and undo
  const snapshot = () => JSON.stringify(Object.fromEntries(BODY_KEYS.map(key => [key, spec[key]])));
  function remember() {
    undo.push(snapshot());
    if (undo.length > 100) undo.shift();
    redo = [];
  }
  function undoRedo(from, to) {
    if (!spec || !from.length) return;
    to.push(snapshot());
    const state = JSON.parse(from.pop());
    for (const key of BODY_KEYS) { if (state[key] === undefined) delete spec[key]; else spec[key] = state[key]; }
    selected = null;
    show(); changed();
  }
  function changed() { draw(); onChange(); onPose(spec, phase); followRobot(); }

  // ---- the play head
  function setPhase(p, { snap = false } = {}) {
    phase = ((p % 1) + 1) % 1;
    if (snap) {   // stick to a keyframe of the legs in view when close
      const near = SIDES[side].legs.flatMap(keysOf).find(k => Math.abs(k.t - phase) < .012);
      if (near) phase = near.t;
    }
    draw(); onPose(spec, phase); followRobot();
    showTransport();
  }
  function play() {
    if (playing) { cancelAnimationFrame(playing); playing = 0; showTransport(); return; }
    let last = performance.now();
    const tick = now => {
      if (!spec) { playing = 0; return; }
      setPhase(phase + (now - last) / 1000 / spec.cycleSeconds);
      last = now;
      playing = requestAnimationFrame(tick);
    };
    playing = requestAnimationFrame(tick);
    showTransport();
  }
  const pause = () => { if (playing) play(); };
  function jumpKey(direction) {
    pause();
    const times = [...new Set(SIDES[side].legs.flatMap(keysOf).map(k => k.t))].sort((a, b) => a - b);
    if (!times.length) return;
    const next = direction > 0 ? times.find(t => t > phase + 1e-4) ?? times[0] : [...times].reverse().find(t => t < phase - 1e-4) ?? times[times.length - 1];
    selected = keyAt(leg, next) || null;
    setPhase(next); show();
  }
  const stepFrame = direction => { pause(); setPhase((frameOf(phase) + direction) / spec.frames); };

  // ---- "Uittesten op de robot": the stand at the play head on the real robot, and a recording of the tested stands
  const MAX_RECORDED = MAX_KEYS;   // every recorded stand becomes a keyframe of every leg
  /** Why the stand at the play head cannot go to the robot (a leg out of reach or a joint out of bounds), or ''. */
  const standProblem = () => LEGS.map(l => [l, legAt(spec, l, phase)]).filter(([, r]) => !r.ok).map(([l, r]) => `${l}: ${r.problem}`).join(', ');
  /** The stand at the play head: per leg the foot as keyframe coordinates, and the robot angles. */
  function standNow() {
    const feet = Object.fromEntries(LEGS.map(l => {
      const { xc, h: height } = legBase(spec, l), r = legAt(spec, l, phase), z = r.foot.y + height;
      return [l, { x: round(clamp(r.foot.x - xc, X), 1), z: z < .5 ? 0 : round(clamp(z, Z), 1) }];
    }));
    return { phase, feet, pose: poseAt(spec, phase) };
  }
  async function testStand() {
    if (!spec) return;
    pause();
    const problem = standProblem();
    if (problem) return toast(`Deze stand kan niet naar de robot: ${problem}.`, true);
    const stand = standNow(), result = await onTest(stand.pose);
    if (result === 'cancelled') return;
    if (recordOn) {
      if (recording.length >= MAX_RECORDED) toast(`De opname is vol (hoogstens ${MAX_RECORDED} standen): wis er eerst een.`, true);
      else { recording.push(stand); showTest(); }
    }
    if (result === 'offline') toast(recordOn ? 'Geen robot verbonden: de stand is alleen opgenomen (en te zien in 3D).' : 'Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', !recordOn);
  }
  async function setFollow(on) {
    follow = false;
    if (on) {
      const problem = standProblem();
      if (problem) { toast(`Deze stand kan niet naar de robot: ${problem}.`, true); return showTest(); }
      const result = await onTest(standNow().pose);
      if (result === 'offline') toast('Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', true);
      follow = result === 'sent';
    }
    showTest();
  }
  /** While "robot volgt" is on: every stand that can be made goes to the robot (gangen.js keeps the pace low). */
  function followRobot() { if (follow && spec && !standProblem()) onFollow(poseAt(spec, phase)); }
  function playRecording() {
    if (!recording.length) return;
    pause();
    onPlayRecording(recording.map(stand => stand.pose), Number(recordSeconds.value) || .5);
  }
  /** The recording as a gait: every recorded stand a moment (evenly over the cycle), for every leg. */
  function recordingToGait() {
    if (recording.length < 2) return toast('Neem minstens 2 standen op.', true);
    const seconds = clamp(Number(recordSeconds.value) || .5, [.1, 3]), n = recording.length;
    remember();
    for (const l of LEGS) spec.legs[l] = recording.map((stand, i) => ({ t: t3(i / n), ...stand.feet[l] }));
    spec.cycleSeconds = round(n * seconds, 3);
    spec.frames = clamp(Math.round((spec.fps || 20) * spec.cycleSeconds), [8, 120]);
    guard = !overlap().total;
    selected = null; phase = 0;
    show(); changed();
    onSaveRecording();
  }
  const recordSeconds = h('input', { type: 'number', value: .5, min: .1, max: 3, step: .05, 'aria-label': 'Tijd per stand in seconden' });
  const testBox = h('div', { class: 'kf-seq kf-test' });
  function showTest() {
    if (!spec) return;
    clear(testBox,
      h('div', { class: 'row' }, h('b', { text: 'Uittesten op de robot' }),
        h('button', { type: 'button', class: 'primary', onclick: testStand, title: 'Stuurt de stand van de afspeelkop naar de robot (toets T)' }, '▶ Test deze stand (T)'),
        h('label', { class: 'check', title: 'Elke stand die je test, komt in de opname hieronder' },
          h('input', { type: 'checkbox', checked: recordOn, onchange: event => { recordOn = event.target.checked; } }), '● neem op'),
        h('label', { class: 'check', title: 'De robot neemt elke stand aan terwijl je sleept of de afspeelkop verschuift (rustig tempo)' },
          h('input', { type: 'checkbox', checked: follow, onchange: event => setFollow(event.target.checked) }), 'robot volgt mee')),
      h('div', { class: 'row kf-recording' }, h('span', { text: `Opname (${recording.length}/${MAX_RECORDED}):` }),
        recording.length ? recording.map((stand, i) => h('span', { class: 'kf-chip' },
          h('button', { type: 'button', title: `Stand ${i + 1} (van ${round(stand.phase * 100, 1)} %) opnieuw naar de robot sturen`, onclick: () => onPlayRecording([stand.pose], 0) }, `${i + 1} · ${round(stand.phase * 100, 1)} %`),
          h('button', { type: 'button', class: 'kf-chip-x', 'aria-label': `Wis stand ${i + 1} uit de opname`, title: 'Wis uit de opname', onclick: () => { recording.splice(i, 1); showTest(); } }, '✕')))
          : h('span', { class: 'note', text: 'nog leeg: zet de afspeelkop op een moment, sleep de voeten en klik Test.' })),
      h('div', { class: 'row' },
        h('label', { class: 'check' }, 'tijd per stand s', recordSeconds),
        h('button', { type: 'button', disabled: !recording.length, onclick: playRecording, title: 'De opgenomen standen na elkaar op de robot (en in 3D); Stop = de rode knop of Esc' }, '▶ Speel opname af'),
        h('button', { type: 'button', disabled: recording.length < 2, onclick: recordingToGait,
          title: 'Vervangt de keyframes door de opname (elke stand een moment, tempo = aantal standen × tijd per stand) en bewaart dat als nieuwe gang. Ctrl+Z zet de keyframes terug.' }, 'Maak gang van opname'),
        h('button', { type: 'button', disabled: !recording.length, onclick: () => { if (confirm('De hele opname wissen?')) { recording = []; showTest(); } } }, 'Wis opname')));
  }

  // ---- the controls
  const number = (label, get, set, attrs) => {
    const { own, ...rest } = attrs;
    const input = h('input', { type: 'number', ...rest, 'aria-label': label });
    input.value = get();
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      const mark = undo.length;
      if (!attrs.own) remember();
      if (!guarded(() => set(v))) undo.length = Math.min(undo.length, mark);
      show(); changed();
    });
    return h('label', { class: 'check' }, label, input);
  };
  const choice = (label, get, set, options) => {
    const select = h('select', { 'aria-label': label }, options.map(([value, text]) => h('option', { value, text })));
    select.value = String(get());
    select.addEventListener('change', () => { remember(); set(Number(select.value)); show(); changed(); });
    return h('label', { class: 'check' }, label, select);
  };

  const playButton = h('button', { type: 'button', class: 'primary', title: 'Speel de cyclus af in de editor en op de 3D-robot (Esc = pauze)', onclick: () => play() }, '▶ Speel');
  const clock = h('span', { class: 'kf-clock', role: 'status' });
  clear(transport,
    h('button', { type: 'button', title: 'Vorige keyframe (van de poten in beeld)', 'aria-label': 'Vorige keyframe', onclick: () => jumpKey(-1) }, '⏮'),
    h('button', { type: 'button', title: 'Vorige stand (pijl links)', 'aria-label': 'Vorige stand', onclick: () => { stepFrame(-1); show(); } }, '‹'),
    playButton,
    h('button', { type: 'button', title: 'Volgende stand (pijl rechts)', 'aria-label': 'Volgende stand', onclick: () => { stepFrame(1); show(); } }, '›'),
    h('button', { type: 'button', title: 'Volgende keyframe (van de poten in beeld)', 'aria-label': 'Volgende keyframe', onclick: () => jumpKey(1) }, '⏭'),
    clock, h('span', { class: 'kf-spacer' }), undoButton, redoButton);
  function showTransport() {
    if (!spec) return;
    playButton.textContent = playing ? '⏸ Pauze' : '▶ Speel';
    clock.textContent = `${round(phase * 100, 1)} % · stand ${frameOf(phase) + 1} van ${spec.frames}`;
    undoButton.disabled = !undo.length;
    redoButton.disabled = !redo.length;
  }

  function show() {
    if (!spec) return;
    clear(sideTabs, h('b', { text: 'Zijaanzicht:' }), Object.entries(SIDES).map(([key, s]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(key === side), class: key === side ? 'primary' : '',
      onclick: () => setSide(key) }, `${s.label} (${s.legs.join(' + ')})`)),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: showFar, onchange: event => { showFar = event.target.checked; draw(); } }), 'andere kant vaag tonen'));
    const index = selected ? keysOf(leg).indexOf(selected) : -1;
    if (index < 0) selected = null;
    const here = keyAt(leg, phase);
    clear(fields,
      h('span', { class: 'kf-leg', style: `--leg:${COLOURS[leg]}`, text: `${leg} (${LEG_NAMES[leg]})` }),
      selected ? [
        h('b', { text: `keyframe ${index + 1} van ${keysOf(leg).length}` }),
        number('moment %', () => round(selected.t * 100, 1), v => { setTime(selected, v / 100); phase = selected.t; }, { min: 0, max: 99.9, step: .5 }),
        number('x mm', () => round(selected.x, 1), v => { selected.x = clamp(v, X); }, { min: X[0], max: X[1], step: 1 }),
        number('hoogte mm', () => round(selected.z, 1), v => { selected.z = clamp(v, Z); }, { min: Z[0], max: Z[1], step: 1 }),
        h('button', { type: 'button', disabled: keysOf(leg).length <= 2, title: 'Wis deze keyframe (Delete); minstens 2 per poot',
          onclick: removeSelected }, 'Wis keyframe'),
      ] : h('span', { class: 'note', text: here ? '' : 'geen keyframe op dit moment' }),
      here && here !== selected ? h('button', { type: 'button', onclick: () => { selected = here; show(); draw(); } }, 'Kies de keyframe hier')
        : !here ? h('button', { type: 'button', disabled: keysOf(leg).length >= MAX_KEYS, title: `Keyframe voor ${leg} op ${round(phase * 100, 1)} %, op de baan die er al is (hoogstens ${MAX_KEYS} per poot)`,
          onclick: () => { addKey(leg, phase); show(); changed(); } }, `+ Keyframe hier (${leg})`) : null);
    const turn = turnOfKey(leg, selected);
    clear(turnFields, turn && !turn.whole ? [
      h('b', { text: `Beurt van ${leg} (voet in de lucht)` }),
      number('van %', () => round(turn.a * 100, 1), v => { setTurn(leg, turn, v / 100, turn.b); }, { min: 0, max: 99.9, step: .5, own: true }),
      number('tot %', () => round(turn.b * 100, 1), v => { setTurn(leg, turn, turn.a, v / 100); }, { min: 0, max: 99.9, step: .5, own: true }),
      h('span', { class: 'note', text: `duurt ${round(span(turn.a, turn.b) * 100, 1)} % = ${round(span(turn.a, turn.b) * spec.cycleSeconds, 2)} s · sleep het blok in de tijdlijn om de hele poot te verschuiven` }),
    ] : h('span', { class: 'note', text: `${leg} heeft geen beurt (geen keyframe in de lucht tussen twee op de grond).` }));
    clear(body,
      number('Lichaamshoogte mm', () => spec.H, v => { spec.H = clamp(v, [80, 160]); }, { min: 80, max: 160, step: 1 }),
      number('voor mm', () => spec.HF ?? spec.H, v => { spec.HF = clamp(v, [80, 160]); }, { min: 80, max: 160, step: 1 }),
      number('midden voorpoten mm', () => spec.xcF, v => { spec.xcF = clamp(v, X); }, { min: X[0], max: X[1], step: 1 }),
      number('midden achterpoten mm', () => spec.xcR, v => { spec.xcR = clamp(v, X); }, { min: X[0], max: X[1], step: 1 }),
      choice('knie voor', () => spec.kFront, v => { spec.kFront = v; }, [[-1, 'plooit naar achter'], [1, 'plooit naar voor']]),
      choice('knie achter', () => spec.kRear, v => { spec.kRear = v; }, [[-1, 'plooit naar achter'], [1, 'plooit naar voor']]));
    clear(guardRow, h('label', { class: 'check', title: 'Een wijziging waardoor twee voeten tegelijk in de lucht zijn, gaat niet door. Een voet die je daar omhoog sleept, schuift over de grond.' },
      h('input', { type: 'checkbox', checked: guard, onchange: event => setGuard(event.target.checked) }),
      h('b', { text: 'Poot voor poot bewaken' })),
    h('span', { class: 'note', text: guard ? 'nooit twee voeten tegelijk in de lucht; optillen en neerzetten blijven op de grond als het anders zou overlappen'
      : 'uit: alles mag (ook draf en andere gangen met meer voeten tegelijk in de lucht)' }));
    showTest();
    showTransport();
  }

  function setSide(next) {
    side = next;
    if (SIDE_OF[leg] !== side) { leg = SIDES[side].legs[0]; selected = null; }
    show(); draw();
  }
  function pickLeg(next) {
    leg = next;
    if (SIDE_OF[leg] !== side) side = SIDE_OF[leg];
  }
  function setTime(key, t) {
    const keys = keysOf(leg);
    t = Math.max(0, Math.min(.999, t3(t)));
    if (keys.some(k => k !== key && Math.abs(k.t - t) < .005)) return;
    key.t = t;
    keys.sort((a, b) => a.t - b.t);
  }
  /** A keyframe for leg l at moment t, on the path it has now; null when the leg has the most it may have. */
  function addKey(l, t) {
    if (keysOf(l).length >= MAX_KEYS) return null;
    remember();
    const { xc, h: height } = legBase(spec, l), r = legAt(spec, l, t);
    const key = { t: t3(t), x: round(clamp(r.foot.x - xc, X), 1), z: round(clamp(r.foot.y + height, Z), 1) };
    keysOf(l).push(key); keysOf(l).sort((a, b) => a.t - b.t);
    leg = l; selected = key;
    return key;
  }
  function removeSelected() {
    if (!selected || keysOf(leg).length <= 2) return;
    const mark = undo.length, gone = selected;
    remember();
    if (!guarded(() => { keysOf(leg).splice(keysOf(leg).indexOf(gone), 1); })) { undo.length = Math.min(undo.length, mark); return; }
    selected = null;
    show(); changed();
  }

  // ---- drawing
  const fit = canvas => {
    const box = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, box.width * devicePixelRatio); canvas.height = Math.max(1, box.height * devicePixelRatio);
    const g = canvas.getContext('2d'); g.scale(devicePixelRatio, devicePixelRatio);
    return [g, box.width, box.height];
  };
  /** World (X mm forward of the body's centre, Y mm above the ground) <-> pixels; the head points `forward` on screen. */
  const viewMap = (w, hgt) => {
    const forward = SIDES[side].forward, pad = 16, scale = Math.min((w - 2 * pad) / 360, (hgt - 2 * pad - 12) / 200);
    const cx = w / 2, gy = hgt - pad - 12;
    return {
      scale, gy,
      toPx: (x, y) => [cx + forward * x * scale, gy - y * scale],
      toMm: (px, py) => [(px - cx) / (forward * scale), (gy - py) / scale],
    };
  };
  const shoulderOf = l => [FRONT[l] ? SHOULDER : -SHOULDER, legBase(spec, l).h];
  const keyWorld = (l, k) => { const [sx, sy] = shoulderOf(l), { xc, h: height } = legBase(spec, l); return [sx + xc + k.x, sy - height + k.z]; };
  const colour = name => getComputedStyle(root).getPropertyValue(name).trim();

  function draw() {
    if (!spec) return;
    const [g, w, hgt] = fit(view), m = viewMap(w, hgt), muted = colour('--muted') || '#8ea1b3', bad = colour('--bad') || '#f2777a';
    g.clearRect(0, 0, w, hgt);
    // grid every 20 mm, the ground
    g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 1;
    for (let x = -180; x <= 180; x += 20) { const [px] = m.toPx(x, 0); g.beginPath(); g.moveTo(px, 0); g.lineTo(px, m.gy); g.stroke(); }
    for (let y = 20; y <= 200; y += 20) { const [, py] = m.toPx(0, y); g.beginPath(); g.moveTo(0, py); g.lineTo(w, py); g.stroke(); }
    g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(0, m.gy, w, hgt - m.gy);
    g.strokeStyle = muted; g.lineWidth = 2; g.beginPath(); g.moveTo(0, m.gy); g.lineTo(w, m.gy); g.stroke();
    g.fillStyle = muted; g.font = '11px system-ui';
    const forward = SIDES[side].forward;
    g.textAlign = forward > 0 ? 'right' : 'left';
    g.fillText(forward > 0 ? 'voor →' : '← voor', forward > 0 ? w - 6 : 6, 14);
    g.textAlign = 'left';
    g.fillText(`${SIDES[side].label}: ${SIDES[side].legs.join(' en ')} vooraan${showFar ? `, ${SIDES[side].far.join(' en ')} vaag erachter` : ''} · raster 20 mm`, 6, hgt - 4);

    const legs = SIDES[side].legs, poses = Object.fromEntries(LEGS.map(l => [l, legAt(spec, l, phase)]));
    if (showFar) for (const l of SIDES[side].far) drawLeg(g, m, l, poses[l], .22, bad);
    drawBody(g, m);
    for (const l of legs) drawPath(g, m, l, bad);
    for (const l of legs) drawLeg(g, m, l, poses[l], 1, bad);
    showReadout(poses);
    drawTime();
  }

  function drawBody(g, m) {
    const back = m.toPx(-SHOULDER, spec.H), front = m.toPx(SHOULDER, spec.HF ?? spec.H);
    const dx = front[0] - back[0], dy = front[1] - back[1], len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
    g.lineCap = 'round';
    g.strokeStyle = '#4b5a67'; g.lineWidth = 26 * m.scale;
    g.beginPath(); g.moveTo(back[0] - ux * 18 * m.scale, back[1] - uy * 18 * m.scale); g.lineTo(front[0] + ux * 14 * m.scale, front[1] + uy * 14 * m.scale); g.stroke();
    // the head, in front of the front shoulders
    const hx = front[0] + ux * 40 * m.scale, hy = front[1] + uy * 40 * m.scale - 14 * m.scale;
    g.fillStyle = '#eab94f'; g.beginPath(); g.arc(hx, hy, 15 * m.scale, 0, 7); g.fill();
    g.fillStyle = '#0b1218'; g.beginPath(); g.arc(hx + ux * 6 * m.scale, hy - 3 * m.scale, 2.5 * m.scale, 0, 7); g.fill();
    g.lineCap = 'butt';
  }

  function drawPath(g, m, l, bad) {
    const [sx, sy] = shoulderOf(l), at = p => { const r = legAt(spec, l, p); return [m.toPx(sx + r.foot.x, sy + r.foot.y), r.ok]; };
    g.lineWidth = 2;
    let [prev] = at(0);
    for (let i = 1; i <= 160; i++) {
      const [point, ok] = at((i / 160) % 1);
      g.strokeStyle = ok ? COLOURS[l] + '99' : bad;
      g.beginPath(); g.moveTo(...prev); g.lineTo(...point); g.stroke();
      prev = point;
    }
    g.fillStyle = COLOURS[l];   // the frames the robot gets
    for (let i = 0; i < spec.frames; i++) { const [[px, py]] = at(i / spec.frames); g.beginPath(); g.arc(px, py, 1.8, 0, 7); g.fill(); }
    g.font = '10px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    keysOf(l).forEach((k, i) => {
      const [px, py] = m.toPx(...keyWorld(l, k));
      g.fillStyle = k === selected ? '#ffd166' : COLOURS[l]; g.beginPath(); g.arc(px, py, 7, 0, 7); g.fill();
      g.fillStyle = '#0b1218'; g.fillText(i + 1, px, py + .5);
    });
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  }

  function drawLeg(g, m, l, r, alpha, bad) {
    const [sx, sy] = shoulderOf(l), shoulder = m.toPx(sx, sy), foot = m.toPx(sx + r.foot.x, sy + r.foot.y);
    g.globalAlpha = alpha;
    const tint = r.ok ? COLOURS[l] : bad;
    g.lineCap = 'round';
    if (r.knee) {
      const knee = m.toPx(sx + r.knee.x, sy + r.knee.y);
      g.strokeStyle = tint; g.lineWidth = Math.max(4, 9 * m.scale);
      g.beginPath(); g.moveTo(...shoulder); g.lineTo(...knee); g.stroke();
      g.lineWidth = Math.max(3, 7 * m.scale);
      g.beginPath(); g.moveTo(...knee); g.lineTo(...foot); g.stroke();
      g.fillStyle = '#0b1218'; g.strokeStyle = tint; g.lineWidth = 2;
      g.beginPath(); g.arc(...knee, 4, 0, 7); g.fill(); g.stroke();
    } else {   // out of reach: a dashed line to where the foot should be
      g.strokeStyle = bad; g.lineWidth = 2; g.setLineDash([5, 4]);
      g.beginPath(); g.moveTo(...shoulder); g.lineTo(...foot); g.stroke(); g.setLineDash([]);
    }
    g.fillStyle = '#e6edf3'; g.beginPath(); g.arc(...shoulder, 4.5, 0, 7); g.fill();
    g.lineCap = 'butt';
    if (alpha === 1) {   // the foot handle: filled = there is a keyframe at the play head
      const here = keyAt(l, phase);
      g.lineWidth = l === leg ? 3 : 2; g.strokeStyle = here === selected && here ? '#ffd166' : '#fff';
      g.fillStyle = here ? tint : '#0b1218';
      g.beginPath(); g.arc(...foot, 9, 0, 7); g.fill(); g.stroke();
      g.fillStyle = '#e6edf3'; g.font = 'bold 11px system-ui'; g.textAlign = 'center';
      g.fillText(l, foot[0], foot[1] - 14); g.textAlign = 'left';
    }
    g.globalAlpha = 1;
  }

  function showReadout(poses) {
    clear(readout, SIDES[side].legs.map(l => {
      const r = poses[l];
      return h('span', { class: r.ok ? '' : 'warn-text', style: `--leg:${COLOURS[l]}` },
        h('i', { class: 'kf-swatch', 'aria-hidden': 'true' }),
        `${l}: ${r.knee ? `schouder ${round(r.s, 1)}° · knie ${round(r.k, 1)}°` : ''}${r.ok ? '' : `${r.knee ? ' · ' : ''}${r.problem}`}`);
    }));
  }

  // ---- the time line: a ruler, a strip (how many feet in the air), then a row per leg
  const RULER = 30, ROW = 30, LEFT = 100, SAMPLES = 240;
  const timeX = (w, t) => LEFT + t * (w - LEFT - 12);
  const timeT = (w, px) => clamp((px - LEFT) / (w - LEFT - 12), [0, .9999]);
  /** Per leg and sample: is the foot on the ground, and are the angles allowed. */
  const sampleLegs = () => Object.fromEntries(ROWS.map(l => {
    const height = legBase(spec, l).h;
    return [l, Array.from({ length: SAMPLES }, (_, i) => { const r = legAt(spec, l, (i + .5) / SAMPLES); return { ground: r.foot.y + height < .5, ok: r.ok }; })];
  }));
  function drawTime() {
    const [g, w, hgt] = fit(time), muted = colour('--muted') || '#8ea1b3', bad = colour('--bad') || '#f2777a', samples = sampleLegs();
    const dx = (w - LEFT - 12) / SAMPLES;
    g.clearRect(0, 0, w, hgt);
    g.font = '10px system-ui'; g.fillStyle = muted;
    for (let i = 0; i <= 20; i++) { const x = timeX(w, i / 20); g.fillRect(x - .5, 13, 1, i % 5 ? 3 : 6); }   // every 5 %
    for (let i = 0; i <= spec.frames; i++) { const x = timeX(w, i / spec.frames); g.fillRect(x - .5, 19, 1, 2); }   // the frames
    for (const f of [0, .25, .5, .75, 1]) { const x = timeX(w, f); g.textAlign = f === 1 ? 'right' : f ? 'center' : 'left'; g.fillText(`${f * 100}%`, x, 10); }
    g.textAlign = 'left'; g.fillText('in de lucht', 6, 27);
    // the strip: grey = all feet on the ground, green = one foot in the air, red = more than one
    for (let i = 0; i < SAMPLES; i++) {
      const up = ROWS.filter(l => !samples[l][i].ground).length;
      g.fillStyle = up > 1 ? bad : up === 1 ? '#6ad08a' : 'rgba(255,255,255,.12)';
      g.fillRect(timeX(w, i / SAMPLES), 22, dx + .5, 5);
    }
    ROWS.forEach((l, row) => {
      const top = RULER + row * ROW, y = top + ROW / 2, near = SIDE_OF[l] === side, dim = near ? 1 : .5;
      if (l === leg) { g.fillStyle = 'rgba(124,196,250,.10)'; g.fillRect(0, top, w, ROW); }
      g.globalAlpha = dim;
      g.fillStyle = COLOURS[l]; g.font = `${l === leg ? 'bold ' : ''}11px system-ui`; g.fillText(l, 6, y - 1);
      g.fillStyle = muted; g.font = '10px system-ui'; g.fillText(LEG_NAMES[l], 6, y + 11);
      // the turns: a block from lift-off to touchdown
      for (const turn of turnsOf(l)) {
        const parts = turn.whole ? [[0, 1]] : turn.b >= turn.a ? [[turn.a, turn.b]] : [[turn.a, 1], [0, turn.b]];
        for (const [t0, t1] of parts) {
          const x0 = timeX(w, t0), x1 = timeX(w, t1);
          g.fillStyle = COLOURS[l] + '33'; g.strokeStyle = COLOURS[l]; g.lineWidth = 1.5;
          g.beginPath(); g.roundRect(x0, top + 4, Math.max(2, x1 - x0), ROW - 8, 5); g.fill(); g.stroke();
        }
        const len = span(turn.a, turn.b), mid = turn.whole ? .5 : (turn.a + len / 2) % 1, label = `${round(len * 100, 1)} %`;
        if (len * (w - LEFT) > 60 && !turn.whole) { g.fillStyle = '#e6edf3'; g.textAlign = 'center'; g.fillText(label, timeX(w, mid), top + 11); g.textAlign = 'left'; }
      }
      // thick = on the ground, thin = in the air; red = a joint out of its bounds
      samples[l].forEach(({ ground, ok }, i) => {
        g.fillStyle = ok ? COLOURS[l] : bad;
        g.globalAlpha = dim * (ground ? .55 : .9);
        g.fillRect(timeX(w, i / SAMPLES), y + (ground ? 2 : 5), dx + .5, ground ? 8 : 2);
      });
      g.globalAlpha = dim;
      for (const k of keysOf(l)) {
        const x = timeX(w, k.t), ky = y + 6;
        g.fillStyle = k === selected ? '#ffd166' : '#fff'; g.strokeStyle = '#0b1218'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, ky - 7); g.lineTo(x + 6, ky); g.lineTo(x, ky + 7); g.lineTo(x - 6, ky); g.closePath(); g.fill(); g.stroke();
      }
      g.globalAlpha = 1;
    });
    const x = timeX(w, phase);
    g.strokeStyle = '#ffd166'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 12); g.lineTo(x, hgt); g.stroke();
    g.fillStyle = '#ffd166'; g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 12); g.closePath(); g.fill();
  }

  // ---- pointer: side view
  const at = (canvas, event) => { const r = canvas.getBoundingClientRect(); return [event.clientX - r.left, event.clientY - r.top]; };
  const capture = (canvas, event) => { try { canvas.setPointerCapture(event.pointerId); } catch { /* not a live pointer */ } };
  function hitView(px, py) {
    const r = view.getBoundingClientRect(), m = viewMap(r.width, r.height), order = [leg, ...SIDES[side].legs.filter(x => x !== leg)];
    // a numbered point first: grabbing a foot right next to one moves that keyframe instead of making a second one beside it
    for (const l of order) for (const k of keysOf(l)) {
      if (SIDE_OF[l] !== side) continue;
      const [kx, ky] = m.toPx(...keyWorld(l, k));
      if (Math.hypot(kx - px, ky - py) < 10) return { type: 'key', leg: l, key: k };
    }
    for (const l of order) {   // then the feet at the play head
      if (SIDE_OF[l] !== side) continue;
      const [sx, sy] = shoulderOf(l), foot = legAt(spec, l, phase).foot, [fx, fy] = m.toPx(sx + foot.x, sy + foot.y);
      if (Math.hypot(fx - px, fy - py) < 14) return { type: 'foot', leg: l };
    }
    return null;
  }
  view.addEventListener('pointerdown', event => {
    if (!spec) return;
    const hit = hitView(...at(view, event));
    if (!hit) return;
    pause();
    leg = hit.leg;
    if (hit.type === 'key') { selected = hit.key; phase = hit.key.t; onPose(spec, phase); }
    else selected = keyAt(leg, phase) || null;
    drag = { ...hit, moved: false };
    capture(view, event); show(); draw();
  });
  view.addEventListener('pointermove', event => {
    if (!drag || drag.canvas) { view.style.cursor = spec && hitView(...at(view, event)) ? 'grab' : 'default'; return; }
    view.style.cursor = 'grabbing';
    if (!drag.moved) {   // first move: the keyframe to drag (dragging a foot makes one at the play head)
      drag.moved = true;
      if (drag.type === 'foot') {
        drag.key = keyAt(drag.leg, phase);
        if (drag.key) remember(); else drag.key = addKey(drag.leg, phase);
        if (!drag.key) { drag = null; toast(`Hoogstens ${MAX_KEYS} keyframes per poot: wis er eerst een.`, true); return; }
      } else remember();
      selected = drag.key;
      drag.fromGround = drag.key.z === 0;
    }
    const r = view.getBoundingClientRect(), m = viewMap(r.width, r.height), [x, y] = m.toMm(...at(view, event));
    const [sx, sy] = shoulderOf(drag.leg), { xc, h: height } = legBase(spec, drag.leg), key = drag.key;
    const nx = round(clamp(x - sx - xc, X), 1), z = y - sy + height, nz = z < SNAP ? 0 : round(clamp(z, Z), 1);
    const put = (px, pz) => () => { key.x = px; key.z = pz; if (!legAt(spec, drag.leg, key.t).knee) return false; };   // never out of reach
    // with the guard on: where lifting would overlap another leg's turn, the foot slides over the ground instead
    // (a point that was on the ground and is only nudged up stays there without a message)
    if (!guarded(put(nx, nz), { quiet: drag.fromGround && nz < 10 }) && nz > 0) guarded(put(nx, 0), { quiet: true });
    show(); changed();
  });
  const endDrag = () => { if (drag) { drag = null; view.style.cursor = 'default'; show(); draw(); } };
  view.addEventListener('pointerup', endDrag);
  view.addEventListener('pointercancel', endDrag);

  // ---- pointer: time line
  const rowOf = y => (y >= RULER ? ROWS[Math.floor((y - RULER) / ROW)] || null : null);
  /** What is under the pointer: a keyframe (diamond), a turn (block) or nothing. */
  function hitTime(px, py) {
    const w = time.getBoundingClientRect().width, l = rowOf(py);
    if (!l) return null;
    const key = keysOf(l).find(k => Math.abs(timeX(w, k.t) - px) < 7);
    if (key) return { type: 'key', leg: l, key };
    const t = timeT(w, px), turn = turnsOf(l).find(tn => tn.whole || span(tn.a, t) < span(tn.a, tn.b));
    return turn ? { type: 'turn', leg: l, turn } : { type: 'row', leg: l };
  }
  /** A moment snapped to the other legs' keyframes (within 7 px) or else to the 0.5 % grid; Shift = no snapping. */
  function snap(t, l, free) {
    if (free) return t3(t);
    const w = time.getBoundingClientRect().width, near = LEGS.filter(o => o !== l).flatMap(keysOf).map(k => k.t)
      .map(c => [c, Math.min(Math.abs(c - t), 1 - Math.abs(c - t))]).sort((x, y) => x[1] - y[1])[0];
    if (near && near[1] * (w - LEFT - 12) < 7) return near[0];
    return t3(Math.round(t / STEP) * STEP);
  }
  time.addEventListener('pointerdown', event => {
    if (!spec) return;
    pause();
    const box = time.getBoundingClientRect(), [px, py] = at(time, event), hit = hitTime(px, py), t = timeT(box.width, px);
    capture(time, event);
    if (hit?.type === 'key') {
      pickLeg(hit.leg); selected = hit.key; drag = { canvas: 'time', key: hit.key, moved: false };
      setPhase(hit.key.t); show(); return;
    }
    if (hit?.type === 'turn' && !hit.turn.whole) {   // the whole leg moves in time
      pickLeg(hit.leg); selected = null;
      drag = { canvas: 'leg', leg: hit.leg, t0: t, turn: hit.turn, keys: [...keysOf(hit.leg)], times: keysOf(hit.leg).map(k => k.t), moved: false };
      time.style.cursor = 'grabbing'; show(); draw(); return;
    }
    if (hit && hit.leg !== leg) { pickLeg(hit.leg); selected = null; show(); }
    drag = { canvas: 'scrub' };
    setPhase(t, { snap: true });
    show();
  });
  time.addEventListener('pointermove', event => {
    const box = time.getBoundingClientRect(), [px, py] = at(time, event), t = timeT(box.width, px);
    if (!drag?.canvas) {
      const hit = spec && hitTime(px, py);
      time.style.cursor = hit?.type === 'key' ? 'ew-resize' : hit?.type === 'turn' ? 'grab' : 'pointer';
      time.title = hit?.type === 'turn' ? `Beurt van ${hit.leg}: sleep om de hele poot in de tijd te verschuiven` : '';
      return;
    }
    if (drag.canvas === 'scrub') { setPhase(t, { snap: true }); show(); return; }
    if (!drag.moved) { drag.moved = true; remember(); }
    if (drag.canvas === 'time') {
      guarded(() => setTime(drag.key, snap(t, leg, event.shiftKey)));
      phase = drag.key.t;
    } else {   // shift every keyframe of the leg; the lift-off (or else the touchdown) snaps
      const raw = t - drag.t0, a = snap(drag.turn.a + raw, drag.leg, event.shiftKey), b = snap(drag.turn.b + raw, drag.leg, event.shiftKey);
      const offA = a - (drag.turn.a + raw), offB = b - (drag.turn.b + raw);
      const shift = raw + (Math.abs(offA) <= Math.abs(offB) ? offA : offB);
      const moveTo = s => () => { drag.keys.forEach((k, i) => { k.t = t3(drag.times[i] + s); }); keysOf(drag.leg).sort((x, y) => x.t - y.t); };
      if (guarded(moveTo(shift), { quiet: true })) drag.last = shift;
      else {   // the guard: go as far as possible towards the pointer, up to the other leg's turn
        let lo = drag.last ?? 0, hi = shift;
        for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (guarded(moveTo(mid), { quiet: true })) lo = mid; else hi = mid; }
        guarded(moveTo(lo), { quiet: true });
        drag.last = lo;
        if (Math.abs(shift - lo) > .002) { moveTo(shift)(); const { worst } = overlap(); moveTo(lo)(); if (worst) warnOverlap(worst); }
      }
    }
    show(); changed();
  });
  for (const type of ['pointerup', 'pointercancel']) time.addEventListener(type, () => { if (drag) { drag = null; time.style.cursor = 'pointer'; show(); draw(); } });
  time.addEventListener('dblclick', event => {
    if (!spec) return;
    const box = time.getBoundingClientRect(), [px, py] = at(time, event), l = rowOf(py);
    if (!l) return;
    const t = snap(timeT(box.width, px), l, event.shiftKey);
    if (keysOf(l).some(k => Math.abs(k.t - t) < .005)) return;
    pickLeg(l);
    if (addKey(l, t)) { phase = t; show(); changed(); }
  });

  // ---- keys: Ctrl+Z / Ctrl+Y, Delete, arrows (not while typing in a field)
  document.addEventListener('keydown', event => {
    if (!spec || root.hidden || event.target.closest?.('input, select, textarea')) return;
    const key = event.key.toLowerCase(), ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === 'z') { event.preventDefault(); return event.shiftKey ? undoRedo(redo, undo) : undoRedo(undo, redo); }
    if (ctrl && key === 'y') { event.preventDefault(); return undoRedo(redo, undo); }
    if (ctrl || event.altKey) return;
    if (key === 'escape') return pause();
    if (key === 't' && onTest) { event.preventDefault(); return testStand(); }
    if (key === 'delete' || key === 'backspace') { if (selected) { event.preventDefault(); removeSelected(); } return; }
    if (key === 'arrowleft' || key === 'arrowright') { event.preventDefault(); stepFrame(key === 'arrowright' ? 1 : -1); show(); }
  });

  // ---- "Elke poot om de beurt": one leg in the air at a time, in the chosen order
  const orderSelects = [0, 1, 2, 3].map(i => {
    const select = h('select', { 'aria-label': `Poot ${i + 1} in de volgorde` }, LEGS.map(l => h('option', { value: l, text: `${l} ${LEG_NAMES[l]}` })));
    select.value = ['LV', 'RA', 'RV', 'LA'][i];   // the classic order for walking one leg at a time
    return select;
  });
  const seqInput = (label, value, attrs) => {
    const input = h('input', { type: 'number', value, ...attrs, 'aria-label': label });
    return [input, h('label', { class: 'check' }, label, input)];
  };
  const [seqStride, seqStrideRow] = seqInput('pas mm', 40, { min: 0, max: 120, step: 1 });
  const [seqLiftF, seqLiftFRow] = seqInput('optillen voor mm', 12, { min: 0, max: 50, step: 1 });
  const [seqLiftR, seqLiftRRow] = seqInput('optillen achter mm', 20, { min: 0, max: 50, step: 1 });
  const [seqTurn, seqTurnRow] = seqInput('tijd per beurt s', .5, { min: .1, max: 2, step: .05 });
  const [seqRest, seqRestRow] = seqInput('rust tussen beurten %', 10, { min: 0, max: 80, step: 5 });
  function sequence() {
    const order = orderSelects.map(select => select.value);
    if (new Set(order).size !== 4) return toast('Kies elke poot één keer in de volgorde.', true);
    const values = [seqStride, seqLiftF, seqLiftR, seqTurn, seqRest].map(input => Number(input.value));
    if (values.some(v => !Number.isFinite(v))) return toast('Vul alle getallen in.', true);
    const [stride, liftF, liftR, perTurn, rest] = values, slot = 1 / 4, gap = clamp(rest, [0, 80]) / 100 * slot, half = clamp(stride, [0, 120]) / 2;
    remember();
    order.forEach((l, i) => {
      const a = i * slot + gap / 2, b = (i + 1) * slot - gap / 2, lift = clamp(FRONT[l] ? liftF : liftR, Z);
      // lift-off at the back, the top halfway, touchdown at the front; on the ground the foot slides back until its next turn
      spec.legs[l] = [{ t: t3(a), x: -half, z: 0 }, { t: t3((a + b) / 2), x: 0, z: lift }, { t: t3(b), x: half, z: 0 }].sort((x, y) => x.t - y.t);
    });
    spec.cycleSeconds = round(4 * clamp(perTurn, [.1, 2]), 3);
    spec.frames = clamp(Math.round((spec.fps || 20) * spec.cycleSeconds), [8, 120]);
    selected = null; leg = order[0]; side = SIDE_OF[leg]; phase = 0; guard = true;
    show(); changed();
  }
  const sequenceBox = h('div', { class: 'kf-seq' },
    h('div', { class: 'row' }, h('b', { text: 'Elke poot om de beurt' }),
      h('span', { class: 'note', text: 'Eén poot tegelijk in de lucht: de hele stap van de eerste poot, dan de hele stap van de volgende, enzovoort. De andere voeten blijven op de grond en schuiven langzaam naar achter.' })),
    h('div', { class: 'row' }, h('span', { text: 'Volgorde:' }), orderSelects.flatMap((select, i) => (i ? [h('span', { text: '→' }), select] : [select]))),
    h('div', { class: 'row' }, seqStrideRow, seqLiftFRow, seqLiftRRow, seqTurnRow, seqRestRow,
      h('button', { type: 'button', class: 'primary', onclick: sequence, title: 'Vervangt de keyframes van alle poten (ongedaan maken: Ctrl+Z)' }, 'Maak: elke poot om de beurt')));

  function copy() {
    const p = PATTERNS[pattern.value], mark = undo.length;
    remember();
    const copied = guarded(() => {
      for (const other of LEGS) if (other !== leg) spec.legs[other] = keysOf(leg).map(k => ({ ...k, t: t3(k.t + p[other] - p[leg]) })).sort((a, b) => a.t - b.t);
    }, { quiet: true });
    if (!copied) {
      undo.length = Math.min(undo.length, mark);
      return toast(`Met dit patroon zijn twee voeten tegelijk in de lucht. ${pattern.value === 'golf' ? `Maak de beurt van ${leg} hoogstens 25 % lang` : 'Kies golf'}, of zet "Poot voor poot bewaken" uit.`, true);
    }
    selected = null;
    show(); changed();
  }

  new ResizeObserver(draw).observe(view);
  new ResizeObserver(() => spec && drawTime()).observe(time);
  clear(root,
    h('div', { class: 'card-head' }, h('h2', { text: 'Wandelpatroon maken (keyframes)' }), h('button', { type: 'button', onclick: () => onClose() }, '← Terug naar Studio')),
    toolbar,
    h('p', { class: 'note', text: 'Zet de afspeelkop op een moment en sleep een voet: die poot krijgt daar een keyframe. Sleep een genummerd punt op een baan om die keyframe te verplaatsen. Op de tijdlijn: sleep om te kijken; sleep een ruitje om een keyframe in de tijd te verplaatsen; sleep een blok (een beurt: voet in de lucht) om de hele poot te verschuiven; dubbelklik in een rij om een keyframe toe te voegen. Tijden klikken vast op 0,5 % en op de keyframes van de andere poten (Shift = vrij). De strook onder de liniaal: groen = één voet in de lucht, rood = meer dan één. Met "Poot voor poot bewaken" aan gaat een wijziging waardoor twee voeten tegelijk in de lucht zijn niet door: een voet die je dan omhoog sleept, schuift over de grond. Dik = voet op de grond; rood = een hoek buiten zijn grenzen. De stipjes zijn de standen die de robot krijgt.' }),
    sideTabs, view, readout, transport, onTest ? testBox : null, time, guardRow, fields, turnFields, sequenceBox,
    h('div', { class: 'row kf-fields' }, h('span', { text: 'Andere poten:' }), pattern,
      h('button', { type: 'button', onclick: copy, title: 'De andere drie poten krijgen dezelfde baan, verschoven in de tijd volgens het patroon' }, 'Kopieer deze poot naar de andere poten')),
    body);
  return {
    open(next) {
      spec = next; selected = null; phase = 0; undo = []; redo = [];
      guard = !overlap().total;   // on when the gait has never two feet in the air at once
      if (SIDE_OF[leg] !== side) leg = SIDES[side].legs[0];
      root.hidden = false; show(); draw(); onPose(spec, phase);
    },
    close() { pause(); spec = null; drag = null; follow = false; root.hidden = true; },
    /** The gait changed outside the editor (a slider, the drive pad): redraw and show the play head again. */
    sync() { if (spec) { draw(); showTransport(); onPose(spec, phase); } },
    get isOpen() { return !!spec; },
  };
}
