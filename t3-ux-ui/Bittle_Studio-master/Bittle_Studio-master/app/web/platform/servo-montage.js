// Servo-montage: een MENS klikt een servo aan, stelt een hoek in (10-170 "servo-graden", 90 = Petoi-nulpunt) en stuurt die naar de robot,
// zodat de poot losgeschroefd en in de juiste nulstand terug vastgezet kan worden. Hergebruikt de bestaande route van Nulpunt:
// robot.sendPose({gewricht: robothoek}, {direct: true}) = een binair I-pakket met (servo, robothoek). Robothoek = servo-graden - 90.
// Regels: elk commando gaat alleen na een klik van een mens (live bij schuiven staat standaard UIT); nooit een kale 'd', nooit kbalance/krest.
import { h, clear, toast } from './ui.js';
import { SERVO_JOINT, LEG_NAME, servosOffQuiet } from './translation.js';

const MIN = 10, MAX = 170, ZERO = 90, TOOTH = 14.4;
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};
const SERVOS = [0, 8, 9, 10, 11, 12, 13, 14, 15];
const jointOf = servo => (servo === 0 ? 'neck-joint' : SERVO_JOINT[servo]);
const nameOf = servo => (servo === 0 ? 'nek' : LEG_NAME[servo]);
/** Firmwaregrenzen (OpenCatEsp32, stil afgekapt) in robothoek: 8-9 -200..80, 10-15 -80..200, nek -120..120. */
const fwRange = servo => (servo === 0 ? [-120, 120] : servo <= 9 ? [-200, 80] : [-80, 200]);
const toRobot = degrees => degrees - ZERO;
const two = n => String(n).padStart(2, '0');
const clamp = value => Math.max(MIN, Math.min(MAX, Math.round(Number(value))));
const signed = n => (n > 0 ? `+${n}` : String(n));
/** Positie (x, y) van elke servo in het bovenaanzicht (voor = boven). */
const POS = { 0: [150, 72], 8: [100, 100], 9: [200, 100], 11: [100, 210], 10: [200, 210], 12: [48, 100], 13: [252, 100], 15: [48, 210], 14: [252, 210] };

/** Zijaanzicht (neus rechts) van één poot in de nulstand. 'team' (standaard): bovenpoot recht omlaag, onderbeen in lijn; 'petoi': onderbeen haaks naar voren. */
export function legSketch(def = 'team') {
  if (def === 'team') {
    const line = (x1, y1, x2, y2) => svg('line', { x1, y1, x2, y2, stroke: 'currentColor', 'stroke-width': 6, 'stroke-linecap': 'round' });
    const text = (x, y, content, anchor = 'start') => svg('text', { x, y, 'font-size': 11, 'text-anchor': anchor, fill: 'currentColor' }, content);
    return svg('svg', { viewBox: '0 0 220 160', role: 'img', class: 'np-sketch sm-leg', 'aria-label': 'Zijaanzicht van een poot in team-nul: bovenpoot recht omlaag, onderbeen in lijn (gestrekt)' },
      svg('rect', { x: 30, y: 12, width: 120, height: 18, rx: 6, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
      text(90, 25, 'lijf', 'middle'), text(210, 22, 'voor →', 'end'),
      line(60, 30, 60, 80), line(60, 80, 60, 140),
      svg('circle', { cx: 60, cy: 30, r: 5, fill: 'currentColor' }), svg('circle', { cx: 60, cy: 80, r: 5, fill: 'currentColor' }),
      text(70, 58, 'bovenpoot (omlaag)'), text(70, 84, 'knie'), text(70, 118, 'onderbeen (in lijn, gestrekt)'), text(66, 44, 'schouder'));
  }
  const line = (x1, y1, x2, y2) => svg('line', { x1, y1, x2, y2, stroke: 'currentColor', 'stroke-width': 6, 'stroke-linecap': 'round' });
  const text = (x, y, content, anchor = 'start') => svg('text', { x, y, 'font-size': 11, 'text-anchor': anchor, fill: 'currentColor' }, content);
  return svg('svg', { viewBox: '0 0 220 150', role: 'img', class: 'np-sketch sm-leg', 'aria-label': 'Zijaanzicht van een poot in de nulstand: bovenpoot recht omlaag, onderbeen haaks naar voren' },
    svg('rect', { x: 30, y: 12, width: 120, height: 18, rx: 6, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
    text(90, 25, 'lijf', 'middle'), text(210, 22, 'voor →', 'end'),
    line(60, 30, 60, 105), line(60, 105, 130, 105),
    svg('circle', { cx: 60, cy: 30, r: 5, fill: 'currentColor' }), svg('circle', { cx: 60, cy: 105, r: 5, fill: 'currentColor' }),
    text(70, 62, 'bovenpoot (omlaag)'), text(66, 128, 'knie'), text(132, 100, 'onderbeen (haaks naar voren)'),
    svg('text', { x: 66, y: 44, 'font-size': 10, fill: 'currentColor' }, 'schouder'));
}

export function initServoMontage(root, { robot, selectTab }) {
  const state = { def: 'team', selected: 8, value: Object.fromEntries(SERVOS.map(servo => [servo, ZERO])), sent: {}, history: [], who: '' };
  const ui = {};
  const button = (text, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, text);

  // ---- versturen: alleen na een klik, via de bestaande I-pakketroute (zelfde als Nulpunt)
  function ready(servo) {
    if (!robot.connected) { toast('Verbind eerst de robot (of kies Test: dan komen de commando\'s alleen in het logboek).', true); return false; }
    const entry = robot.layout?.[jointOf(servo)];
    if (!entry || entry.servo !== servo) { toast(`Het motorplan wijst gewricht ${nameOf(servo)} niet aan servo ${servo} toe; stuur niet [ONBEKEND].`, true); return false; }
    return true;
  }
  function record(servo, degrees) {
    state.sent[servo] = degrees;
    state.history.push({ servo, degrees });
    ui.lastSent.textContent = `Verstuurd: servo ${servo} (${nameOf(servo)}) = ${degrees} servo-graden = robothoek ${signed(toRobot(degrees))} (I-pakket: ${servo} ${toRobot(degrees)}).`;
    renderMap();
  }
  function sendOne(servo, degrees) {
    if (!ready(servo)) return false;
    robot.sendPose({ [jointOf(servo)]: toRobot(degrees) }, { direct: true });
    record(servo, degrees);
    return true;
  }
  function allZero() {
    if (!SERVOS.every(ready)) return;
    if (!confirm('Alle 9 servo\'s (nek en 8 poten) naar 90 (Petoi-nulpunt, robothoek 0) zetten? De poten bewegen. Houd de robot vast of in de lucht.\n\nCommando: I-pakket met servo 0 en 8-15 op 0')) return;
    robot.sendPose(Object.fromEntries(SERVOS.map(servo => [jointOf(servo), 0])), { direct: true });
    for (const servo of SERVOS) { state.value[servo] = ZERO; record(servo, ZERO); }
    renderPanel();
  }
  async function servosOff() {
    if (!robot.connected) return toast('Verbind eerst de robot.', true);
    if (!confirm('Servo\'s uit zonder beweging? Er gaan commando\'s d 8 t/m d 15 en d 0 naar de robot: hij zakt door. Houd hem vast.')) return;
    try { const sent = await servosOffQuiet(robot); toast(`${sent} commando's d <index> gestuurd. [ONBEKEND: syntax met spatie.]`); } catch (error) { toast(error.message, true); }
  }

  // ---- bovenaanzicht
  ui.map = h('div', { class: 'sm-map' });
  function renderMap() {
    const node = (servo) => {
      const [x, y] = POS[servo], on = servo === state.selected, sent = state.sent[servo];
      const g = svg('g', { class: 'sm-servo' + (on ? ' on' : ''), tabindex: 0, role: 'button', 'aria-pressed': String(on), 'aria-label': `Servo ${servo} ${nameOf(servo)}, waarde ${sent ?? 'nog niet verstuurd'}` },
        svg('circle', { cx: x, cy: y, r: 17, fill: on ? 'var(--accent, #2563eb)' : 'none', stroke: on ? 'var(--accent, #2563eb)' : 'currentColor', 'stroke-width': on ? 4 : 2 }),
        svg('text', { x, y: y + 4, 'font-size': 13, 'font-weight': 700, 'text-anchor': 'middle', fill: on ? '#fff' : 'currentColor' }, String(servo)),
        svg('text', { x, y: y + 32, 'font-size': 10, 'text-anchor': 'middle', fill: 'currentColor' }, servo === 0 ? 'nek' : LEG_NAME[servo].replace(' schouder', ' sch.').replace(' knie', ' knie')),
        svg('text', { x, y: y + 44, 'font-size': 11, 'font-weight': 700, 'text-anchor': 'middle', fill: 'currentColor' }, sent === undefined ? '—' : `${sent}°`));
      const pick = () => { state.selected = servo; renderMap(); renderPanel(); };
      g.addEventListener('click', pick);
      g.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(); } });
      return g;
    };
    clear(ui.map, svg('svg', { viewBox: '0 0 300 280', role: 'group', class: 'sm-top', 'aria-label': 'Bovenaanzicht van de Bittle met 9 servo\'s; voor is boven' },
      svg('rect', { x: 78, y: 70, width: 144, height: 170, rx: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
      svg('circle', { cx: 150, cy: 30, r: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
      svg('text', { x: 150, y: 34, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor' }, 'kop'),
      svg('text', { x: 150, y: 14, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor' }, '↑ voor'),
      svg('text', { x: 150, y: 160, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor', opacity: .6 }, 'lijf'),
      svg('text', { x: 150, y: 266, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor', opacity: .6 }, 'achter'),
      ...SERVOS.map(node)));
  }

  // ---- paneel voor de geselecteerde servo
  ui.panel = h('div', { class: 'sm-panel' });
  function renderPanel() {
    const servo = state.selected, degrees = state.value[servo], angle = toRobot(degrees), [lo, hi] = fwRange(servo);
    const range = h('input', { type: 'range', min: MIN, max: MAX, step: 1, value: degrees, 'aria-label': `Hoek van servo ${servo} in servo-graden` });
    const number = h('input', { type: 'number', min: MIN, max: MAX, step: 1, value: degrees, 'aria-label': `Hoek van servo ${servo} (10-170)`, class: 'sm-number' });
    const info = h('p', { class: 'note', role: 'status' });
    const warn = h('p', { class: 'warn-text', role: 'alert' });
    const show = () => {
      const a = toRobot(state.value[servo]);
      info.textContent = `Servo ${servo} (${nameOf(servo)}): ${state.value[servo]} servo-graden = robothoek ${signed(a)} (firmwarehoek die naar de robot gaat: ${a}).`;
      const out = a < lo || a > hi, edge = a === lo || a === hi, big = Math.abs(a) > 125;
      warn.textContent = out ? `⚠️ Buiten de firmwaregrens (${lo}..${hi}): de firmware kapt dit stil af, de servo komt niet op deze waarde.`
        : big ? '⚠️ Groter dan ±125: de I-byte van het platform wordt op ±125 afgekapt.'
          : edge ? '⚠️ Precies op de firmwaregrens: verder gaat de servo niet.' : '';
    };
    const set = value => { state.value[servo] = clamp(value); range.value = number.value = state.value[servo]; show(); };
    range.addEventListener('input', () => { set(range.value); if (ui.live.checked && robot.connected) sendOne(servo, state.value[servo]); });
    number.addEventListener('change', () => set(number.value));
    ui.live = ui.live || h('input', { type: 'checkbox' });
    clear(ui.panel,
      h('h3', { text: `Servo ${servo}: ${nameOf(servo)}` }),
      h('div', { class: 'row' }, range, number, h('span', { class: 'note', text: 'servo-graden' })),
      h('div', { class: 'row' }, [MIN, 45, ZERO, 135, MAX].map(v => button(String(v), () => set(v), { title: `Zet het schuifje op ${v} (stuurt nog niets)` }))),
      info, warn,
      h('p', { class: 'note', text: `Firmwaregrens van servo ${servo} (OpenCatEsp32, stil afgekapt): robothoek ${lo}..${hi} = servo-graden ${lo + ZERO}..${hi + ZERO}. Dit slider-bereik is ${MIN}-${MAX}. 90 is het Petoi-nulpunt, niet noodzakelijk het mechanische midden van de servo [ONBEKEND].` }),
      h('div', { class: 'row' }, button('Stuur naar servo', () => sendOne(servo, state.value[servo]), { class: 'primary', title: `Stuurt een I-pakket: servo ${servo} naar robothoek ${angle}` }),
        h('label', { class: 'check', title: 'Elke schuifbeweging stuurt meteen een I-pakket. Standaard uit.' }, ui.live, ' live bij schuiven')),
      h('div', { class: 'row' }, button('Alle servo\'s op 90 (nulstand)', allZero, { class: 'danger', title: 'Vraagt eerst om bevestiging; stuurt één I-pakket met 9 servo\'s op robothoek 0' })),
      ui.lastSent);
    show();
  }
  ui.live = h('input', { type: 'checkbox' });
  // ---- montage-instructie: keuze Team-nul (standaard) of Petoi-nul; alleen voor instructie en schets
  ui.guide = h('div', { class: 'sm-guide' });
  function renderGuide() {
    const team = state.def === 'team', tooth = String(TOOTH).replace('.', ',');
    const steps = [
      'Verbind de robot en zet de offsets eerst op 0 (tab Nulpunt: c<index> 0 voor elke servo, daarna s om op te slaan).',
      'Zet alle servo\'s op 90 (knop "Alle servo\'s op 90", of c in de tab Nulpunt).',
      'Maak ALLE poten los (middenschroef los, poot van de as trekken) terwijl de servo\'s 0 vasthouden; draai niet aan de servo.',
      team ? `Monteer de poten in team-nul: bovenpoot loodrecht omlaag, onderbeen in lijn met de bovenpoot (gestrekt), aan de BUITENKANT van de bovenpoot. Kies de dichtste tand (één tand = ${tooth}°).`
        : `Monteer de poten in Petoi-nul: bovenpoot recht omlaag (schouder), onderbeen haaks naar voren ten opzichte van de bovenpoot (knie). Kies de dichtste tand (één tand = ${tooth}°).`,
      'Schroef de poten vast.',
      'Controleer met een lat of liniaal langs de poot en maak een foto; fijnregelen in de tab Nulpunt met − / + en Opslaan (s).'];
    const radio = (id, label) => { const input = h('input', { type: 'radio', name: 'smDef', checked: state.def === id }); input.addEventListener('change', () => { state.def = id; renderGuide(); }); return h('label', { class: 'check rt-check' }, input, ' ' + label); };
    clear(ui.guide,
      h('div', { class: 'row' }, radio('team', 'Team-nul (standaard)'), radio('petoi', 'Petoi-nul')),
      h('ol', null, steps.map(text => h('li', { text }))),
      team ? h('p', { class: 'note', text: 'Team-nul = Petoi-frame + 90° op de knie: het onderbeen zit 6 tanden (86,4°) verder naar achter/omlaag dan bij Petoi; de rest (±3,6°) regel je met de offset.' }) : h('p', { class: 'note', text: 'Petoi-nul is alleen bedoeld voor de instructie en de schets; het platform werkt standaard met team-nul.' }),
      legSketch(state.def));
  }
  ui.lastSent = h('p', { class: 'note', role: 'status' });

  // ---- logregel
  ui.who = h('input', { type: 'text', maxlength: 40, placeholder: 'jouw GitHub-naam', 'aria-label': 'Wie (voor de logboekregel)' });
  ui.who.addEventListener('input', () => { state.who = ui.who.value; });
  ui.logText = h('textarea', { class: 'rt-note', rows: 3, readonly: true, hidden: true, 'aria-label': 'Logboekregel' });
  function logLine() {
    const d = new Date(), date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const last = new Map(state.history.map(item => [item.servo, item.degrees]));
    const sets = [...last].map(([servo, degrees]) => `servo ${servo} = ${degrees} (robothoek ${signed(toRobot(degrees))})`).join(', ') || 'geen servo\'s gezet';
    const text = `Servo-montage in het platform (Bittle X, BiBoard V1): ${sets}; 90 = Petoi-nulpunt`.replace(/[\r\n|]+/g, ' ');
    return `| ${date} | ${state.who.replace(/[\r\n|]+/g, ' ').trim() || '[naam]'} | UX/UI | ${text} | |`;
  }
  async function copyLog() {
    const line = logLine();
    ui.logText.value = line; ui.logText.hidden = false;
    try { await navigator.clipboard.writeText(line); toast('Logboekregel gekopieerd. Plak hem bovenaan de tabel in LOGBOEK.md.'); } catch { ui.logText.select(); toast('Kopiëren lukt hier niet: selecteer de regel en kopieer met Ctrl+C.', true); }
  }

  clear(root,
    h('div', { class: 'np-banner', role: 'alert' }, h('strong', { text: '⚠️ Let op: dit raakt de robot. ' }),
      'Alleen een mens klikt; elk commando gaat pas na een klik op "Stuur naar servo" (of de bevestigde knop "Alle servo\'s op 90"). Houd de robot vast of in de lucht.'),
    h('p', { class: 'warn-text', text: '⚠️ De links/rechts-volgorde (8 LV, 9 RV, 10 RA, 11 LA) is nog niet bevestigd. Gebruik de knop "Test" in de tab Nulpunt: die laat zien welke poot beweegt.' }),
    ui.map, ui.panel,
    h('section', { class: 'rt-card', 'aria-label': 'Montage-instructie' }, h('h3', { text: 'Montage-instructie' }),
      h('p', { class: 'note', text: 'Zet de robot in de lucht of op een standaard.' }),
      ui.guide,
      h('p', { class: 'warn-text', text: 'Gyro-balans kan een kleine correctie optellen; zet hem uit met \'g\' (Gang-maker) of start met \'c\' in de tab Nulpunt.' }),
      h('div', { class: 'row' }, button('Naar Nulpunt', () => selectTab('nulpunt')), button('Naar de Gang-maker', () => selectTab('gait')))),
    h('div', { class: 'row' }, button('Servo\'s uit zonder beweging (d 8 … d 15, d 0)', servosOff, { class: 'danger', title: 'Zet elke servo uit met "d <index>", zonder firmwarehouding' })),
    h('div', { class: 'row' }, ui.who, button('Kopieer logregel', copyLog, { class: 'primary' })),
    ui.logText);
  renderMap(); renderPanel(); renderGuide();
  return { logLine, get state() { return state; } };
}
