// Nulpunt-wizard: een MENS legt het nulpunt van de poten vast ("Petoi-standaard" of "plat gestrekt") en vult daarna de vertaaltabel
// van de Gang-maker (HTML-hoek -> robothoek). Bron van de kalibratiecommando's: shared/bronnen/petoi-docs/calibrate-joints-arduino-ide.md:
// 'c' = kalibratiestand (alle servo's naar 0), 'c<index> <offset>' = offset (spatie), 's' = opslaan. Bron van de rest: OpenCatEsp32 src, zie docs.
// Regels: elk commando gaat alleen na een klik van een mens (en een bevestiging); een AI stuurt hier nooit iets.
import { h, clear, toast } from './ui.js';
import { vertaling, SERVO_JOINT, SERVO_OF, LEG_NAME, TRANSLATION_JOINTS, servosOffQuiet } from './translation.js';

const KEY = 'bittle-platform.nulpunt';
const DOC_PATH = 't3-ux-ui/Bittle_Studio-master/Bittle_Studio-master/docs/nulpunt-en-gang.md';
const OFFSET_WARN = 9;       // Petoi-docs: |offset| > 9 -> poot een tand verzetten
const TOOTH = 14.4;          // graden per tand van de servo-as (Petoi-docs, 25 tanden)
const SERVOS = [8, 9, 10, 11, 12, 13, 14, 15];
const DEFS = {
  team: 'Team-nul (poten gestrekt omlaag)',
  petoi: 'Petoi-standaard',
  plat: 'Plat gestrekt (voorpoten naar voren, achterpoten naar achteren)',
};
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const two = n => String(n).padStart(2, '0');
const clean = text => String(text).replace(/[\r\n]+/g, ' ').replace(/\|/g, '/').trim();

/** Zijaanzicht (neus rechts) van de poten bij robothoek 0: Petoi-standaard of plat gestrekt. */
export function sketch(def) {
  const leg = (points, label) => [svg('polyline', { points, fill: 'none', stroke: 'currentColor', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    svg('text', { x: points.split(' ')[0].split(',')[0], y: 150, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor' }, label)];
  const flat = def === 'plat';
  // lijf: x 70-210, y 40-62; voorschouder x 195, achterschouder x 85
  const team = def === 'team';
  const front = team ? '195,51 195,146' : flat ? '195,51 225,51 255,51' : '195,51 195,111 235,111';
  const back = team ? '85,51 85,146' : flat ? '85,51 55,51 25,51' : '85,51 85,111 125,111';
  return svg('svg', { viewBox: '0 0 280 160', role: 'img', class: 'np-sketch', 'aria-label': `Zijaanzicht van de poten bij 0: ${DEFS[def]}` },
    svg('rect', { x: 70, y: 40, width: 140, height: 22, rx: 6, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
    svg('text', { x: 140, y: 55, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor' }, 'lijf'),
    svg('text', { x: 262, y: 30, 'font-size': 11, 'text-anchor': 'end', fill: 'currentColor' }, 'neus →'),
    svg('line', { x1: 10, x2: 270, y1: 120, y2: 120, stroke: 'currentColor', 'stroke-dasharray': '3 4', opacity: .4 }),
    ...leg(front, 'voorpoot'), ...leg(back, 'achterpoot'),
    svg('text', { x: 140, y: 154, 'font-size': 10, 'text-anchor': 'middle', fill: 'currentColor' },
      team ? 'bovenpoot loodrecht omlaag, onderbeen in lijn (gestrekt), aan de buitenkant' : flat ? 'bovenpoot en onderbeen in één lijn, plat' : 'bovenpoot loodrecht op het lijf, onderbeen loodrecht op de bovenpoot'));
}

/** HTML-hoek van elk gewricht in de nulstand "plat gestrekt": voor 0° = bovenpoot omlaag, onderbeen naar voren; positief = voet naar voren. */
export function flatPose(joint) {
  if (joint.includes('knee')) return -90;                       // onderbeen in het verlengde van de bovenpoot
  return joint.includes('front') ? 90 : -90;                    // bovenpoot horizontaal: voor naar voren, achter naar achteren
}
/** Voorgestelde offset voor een gekozen nul: robothoek 0 moet samenvallen met die stand: 0 = teken x pose + offset. */
export const suggestOffset = (def, joint, sign) => {
  // team-knie: html 0 (onderbeen haaks naar voren) ligt 90 graden van team-0 (gestrekt) → offset = 90 x teken.
  // Gemeten op de robot (2026-11-30): knie + = onderbeen naar voor (tegengesteld aan de 3D vóór de team-nul-fix), dus teken +1, offset +90
  // (robot = html + 90; html -90 = gestrekt = robot 0). Eerdere notities hier ("knie + = naar achter", teken -1 / offset -90) waren fout.
  if (def === 'team') return joint.includes('knee') ? Math.abs(TEAM_KNEE_OFFSET) * Math.sign(sign || -1) : 0;
  return def === 'plat' ? Math.round(-sign * flatPose(joint)) : 0;
};
/** Team-nul (robot = teken x html + offset): schouders 8-11 teken -1 offset 0 (+ = voet naar achter); knieen 12-15 teken +1 offset +90 (+ = onderbeen naar voor). Zelfde formule als htmlToRobot in translation.js. */
export const TEAM_SIGN = -1;
const TEAM_KNEE_OFFSET = -90;

/** Zoekt in tekst van de robot de kalibratietabel: de rij 0..15 gevolgd door 16 offsets. Formaat [ONBEKEND], dus tolerant. */
export function parseCalibrationTable(text) {
  const nums = (String(text).match(/-?\d+/g) || []).map(Number);
  for (let i = 0; i + 32 <= nums.length; i++) {
    if (nums.slice(i, i + 16).every((value, k) => value === k)) return nums.slice(i + 16, i + 32);
  }
  return null;
}

export function initNulpunt(root, { robot, selectTab }) {
  const link = robot.link;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  const state = { who: String(saved.who || ''), def: saved.def === 'plat' || saved.def === 'petoi' ? saved.def : 'team', checks: saved.checks || {}, offsets: saved.offsets || {},
    calibrating: false, saved: !!saved.saved, zeroSent: !!saved.zeroSent, zeroOk: !!saved.zeroOk, jointOk: saved.jointOk || {}, table: null };
  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify({ who: state.who, def: state.def, checks: state.checks, offsets: state.offsets, saved: state.saved, zeroSent: state.zeroSent, zeroOk: state.zeroOk, jointOk: state.jointOk })); } catch { /* privevenster */ }
  };
  const ui = {};
  const conditions = [
    ['free', 'De robot hangt vrij van de grond (op een standaard) of ligt plat op tafel, de poten kunnen vrij bewegen'],
    ['battery', 'De batterij is geladen en goed aangesloten'],
    ['hold', 'Iemand houdt de robot vast terwijl de servo\'s draaien'],
    ['stop', 'Ik weet hoe ik stop: knop "Servo\'s uit zonder beweging" hieronder (of de stroom uitzetten)'],
    ['rest', 'Ik weet dat de robot bij het opstarten zelf naar zijn rust-houding beweegt, en dat dat bij een andere nulstand verkeerd is'],
  ];
  const ready = () => conditions.every(([id]) => state.checks[id]);
  const offsetOf = servo => (Number.isFinite(state.offsets[servo]) ? state.offsets[servo] : 0);

  // ---- commando's: alleen na een klik, en na een bevestiging
  async function send(command, question) {
    if (!robot.connected) { toast('Verbind eerst de robot (of kies Test: dan komen de commando\'s alleen in het logboek).', true); return false; }
    if (!ready()) { toast('Vink eerst alle punten bij stap 0 aan.', true); return false; }
    if (!confirm(`${question}\n\nCommando: ${command}`)) return false;
    try { await robot.command(command); return true; } catch (error) { toast(error.message, true); return false; }
  }
  async function pose(values, question) {
    if (!robot.connected) { toast('Verbind eerst de robot (of kies Test).', true); return false; }
    if (!ready()) { toast('Vink eerst alle punten bij stap 0 aan.', true); return false; }
    if (question && !confirm(question)) return false;
    robot.sendPose(values, { direct: true });   // I-pakket via de bestaande route; de hoeken zijn al robothoeken
    return true;
  }
  const button = (text, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, text);

  // ---- stap 0
  function renderWarn() {
    ui.platWarn.hidden = state.def === 'petoi';
    ui.platWarn.textContent = state.def === 'team' ? TEAM_WARN : PLAT_WARN;
  }
  const checks = conditions.map(([id, text]) => {
    const box = h('input', { type: 'checkbox', checked: !!state.checks[id] });
    box.addEventListener('change', () => { state.checks[id] = box.checked; persist(); applyLock(); });
    return h('label', { class: 'check rt-check' }, box, ' ' + text);
  });
  ui.lockNote = h('p', { class: 'warn-text', role: 'status', text: 'Vink eerst alle punten bij stap 0 aan: de volgende stappen zijn nog uit.' });
  const PLAT_WARN = '⚠️ Gekozen: plat gestrekt. De knoppen Stop (kbalance) en Motoren uit (d, kale d) bewegen de robot eerst naar een firmwarehouding (rest/balance), die bij deze nulstand verkeerd is. Gebruik "Servo\'s uit zonder beweging".';
  const TEAM_WARN = '⚠️ Gekozen: team-nul (poten gestrekt omlaag). De Petoi-houdingen (rust bij het opstarten: schouders +75, knieën −55) hebben bij deze nulstand een andere vorm dan Petoi bedoelt. Houd de robot bij het opstarten vast en gebruik nooit Balans of Rusten (kbalance, krest, kale d). Gebruik "Servo\'s uit zonder beweging".';
  ui.platWarn = h('p', { class: 'np-banner', role: 'alert', hidden: true, text: PLAT_WARN });
  const bodies = [];
  function applyLock() { for (const body of bodies) body.disabled = !ready(); ui.lockNote.hidden = ready(); }

  async function servosOff() {
    if (!robot.connected) return toast('Verbind eerst de robot.', true);
    if (!confirm('Servo\'s uit zonder beweging? Er gaan commando\'s d 8 t/m d 15 en d 0 naar de robot: hij zakt door. Houd hem vast.')) return;
    try { const sent = await servosOffQuiet(robot); toast(`${sent} commando's d <index> gestuurd. [ONBEKEND: syntax met spatie.]`); state.calibrating = false; } catch (error) { toast(error.message, true); }
  }

  // ---- stap 1: kies de nul-definitie
  ui.sketch = h('div', { class: 'np-sketches' });
  function renderSketch() {
    clear(ui.sketch, h('figure', { class: 'np-fig' }, sketch(state.def), h('figcaption', { text: `Zo moeten de poten bij 0 staan: ${DEFS[state.def]}` })));
    renderWarn();
  }
  const defRadios = Object.entries(DEFS).map(([id, text]) => {
    const radio = h('input', { type: 'radio', name: 'npDef', checked: state.def === id });
    radio.addEventListener('change', () => { state.def = id; persist(); renderSketch(); renderFillLabel(); });
    return h('label', { class: 'check rt-check' }, radio, ' ' + text);
  });

  // ---- stap 2: kalibratiestand
  async function calibrationState() {
    const text = state.def === 'team'
      ? 'Kalibratiestand: ALLE servo\'s draaien naar 0. Houd de robot vast, poten vrij.\n\nGekozen: team-nul. Monteer de poten (zonder middenschroef) zo dat de bovenpoot loodrecht omlaag staat en het onderbeen in lijn (gestrekt, aan de buitenkant van de bovenpoot).'
      : state.def === 'plat'
      ? 'Kalibratiestand: ALLE servo\'s draaien naar 0. Houd de robot vast, poten vrij.\n\nGekozen: plat gestrekt. Zet de poten (zonder middenschroef) zo op de servo-as dat ze plat gestrekt liggen.'
      : 'Kalibratiestand: ALLE servo\'s draaien naar 0. Houd de robot vast, poten vrij.';
    state.table = null; ui.tableText.textContent = '';
    if (await send('c', text)) { state.calibrating = true; ui.calNote.textContent = 'Kalibratiestand (c) gestuurd. Alle servo\'s staan op 0. Wacht op de kalibratietabel van de robot (als hij die terugstuurt).'; }
  }
  // De kalibratietabel (rij indices, rij offsets) komt als tekst terug op c; [ONBEKEND] hoe hij precies is opgemaakt: tolerant gelezen.
  let rxBuf = '';
  link.addEventListener('rx', ({ detail }) => {
    if (!state.calibrating) return;
    rxBuf = (rxBuf + ' ' + detail.text).slice(-3000);
    const table = parseCalibrationTable(rxBuf);
    if (!table) return;
    state.table = table;
    for (const servo of SERVOS) state.offsets[servo] = table[servo];
    persist(); renderOffsets();
    ui.tableText.textContent = `Kalibratietabel van de robot gelezen (index 0-15): ${table.join(', ')}.`;
  });
  link.addEventListener('state', ({ detail }) => { if (!detail.connected) { state.calibrating = false; ui.calNote.textContent = ''; } });
  ui.calNote = h('p', { class: 'note', role: 'status' });
  ui.tableText = h('p', { class: 'note', role: 'status' });

  // ---- stap 3: offsets per gewricht
  ui.ack = h('input', { type: 'checkbox' });
  ui.rows = h('tbody');
  function renderOffsets() {
    clear(ui.rows, SERVOS.map(servo => {
      const value = offsetOf(servo), big = Math.abs(value) > OFFSET_WARN;
      const step = delta => async () => {
        if (!state.calibrating) return toast('Stuur eerst de kalibratiestand (stap 2).', true);
        if (!ui.ack.checked) return toast('Vink eerst aan dat elke klik meteen een commando stuurt.', true);
        if (!robot.connected) return toast('Verbind eerst de robot.', true);
        const next = value + delta;
        try { await robot.command(`c${servo} ${next}`); state.offsets[servo] = next; state.saved = false; persist(); renderOffsets(); } catch (error) { toast(error.message, true); }
      };
      return h('tr', null, h('th', { scope: 'row', text: `${servo} ${LEG_NAME[servo]}` }),
        h('td', null, button('−', step(-1), { 'aria-label': `Offset van ${LEG_NAME[servo]} min 1`, title: `Stuurt c${servo} ${value - 1}` })),
        h('td', { class: big ? 'warn-text' : '', text: String(value) }),
        h('td', null, button('+', step(1), { 'aria-label': `Offset van ${LEG_NAME[servo]} plus 1`, title: `Stuurt c${servo} ${value + 1}` })),
        h('td', { class: 'warn-text', text: big ? `⚠️ groter dan ${OFFSET_WARN}: poot een tand (${TOOTH}°) verzetten` : '' }));
    }));
  }

  // ---- stap 4 en 5
  async function saveOnRobot() {
    if (await send('s', 'Offsets opslaan op de robot (s). Daarna blijven ze na een herstart bewaard.')) { state.saved = true; persist(); ui.saved.textContent = '✓ Opgeslagen (s gestuurd).'; }
  }
  ui.saved = h('p', { class: 'note', role: 'status', text: state.saved ? '✓ Opgeslagen (s gestuurd).' : '' });
  async function allZero() {
    const values = Object.fromEntries([...TRANSLATION_JOINTS, 'neck-joint'].map(joint => [joint, 0]));
    if (await pose(values, 'Alle gewrichten (en de nek) op robothoek 0 zetten via I-pakketten? De poten bewegen naar de nulstand. Houd de robot vast.')) {
      state.zeroSent = true; persist(); ui.zeroNote.textContent = 'I-pakket met alle gewrichten op 0 gestuurd. [ONBEKEND: of de firmware dit direct na de kalibratiestand accepteert.]';
    }
  }
  ui.zeroNote = h('p', { class: 'note', role: 'status' });
  ui.zeroBox = h('input', { type: 'checkbox', checked: state.zeroOk });
  ui.zeroBox.addEventListener('change', () => { state.zeroOk = ui.zeroBox.checked; persist(); });

  // ---- stap 6: vertaling invullen en per gewricht testen
  // Gemeten op de robot (2026-11-30, docs/kalibratie-2026-11-30.md) en nagerekend uit het 3D-model (TWIN_SIGN, URDF): schouder + = voet naar
  // achter (teken -1, offset 0); knie + = onderbeen naar voor (teken +1, offset +90). Dit is dezelfde formule als de weergave "Nulstand: team-nul".
  // (Een eerdere notitie hier, "schouder + = naar voor, teken +1", kwam uit een F-test met een verkeerde knieformule en is vervallen.)
  // De +10-test hierboven stuurt een VERTAALDE hoek; controleer richtingen rechtstreeks in de tab Servo-montage.
  const teamSign = joint => (String(joint).includes('knee') ? 1 : -1);
  const fillLabel = () => `Vul vertaling voor '${state.def === 'team' ? 'team-nul' : state.def === 'plat' ? 'plat gestrekt' : 'Petoi-standaard'}'`;
  ui.fillButton = button('', () => {
    const team = state.def === 'team', signOf = joint => (team ? teamSign(joint) : vertaling.get(joint).sign);
    const lines = TRANSLATION_JOINTS.map(joint => `${SERVO_OF[joint]} ${LEG_NAME[SERVO_OF[joint]]}: ${team ? `teken ${teamSign(joint) < 0 ? '−1' : '+1'}, ` : ''}offset ${suggestOffset(state.def, joint, signOf(joint))}°`);
    if (!confirm(`De ${team ? 'tekens en offsets' : 'offsets'} van de vertaaltabel in de Gang-maker invullen? ${team ? 'Ze zijn afgeleid uit de firmwarerichtingen en' : 'De tekens blijven zoals ze zijn en'} zijn NIET bevestigd.\n\n${lines.join('\n')}`)) return;
    for (const joint of TRANSLATION_JOINTS) vertaling.set(joint, team ? { sign: teamSign(joint), offset: suggestOffset(state.def, joint, teamSign(joint)) } : { offset: suggestOffset(state.def, joint, vertaling.get(joint).sign) });
    toast('Offsets ingevuld in de vertaaltabel van de Gang-maker (⚠️ nog niet bevestigd). Test nu elk gewricht.');
    renderTrans();
  }, { class: 'primary' });
  function renderFillLabel() { ui.fillButton.textContent = fillLabel(); }
  ui.testJoint = h('select', { 'aria-label': 'Gewricht om te testen' }, SERVOS.map(servo => h('option', { value: SERVO_JOINT[servo], text: `${servo} ${LEG_NAME[servo]}` })));
  ui.testNote = h('p', { class: 'note', role: 'status' });
  ui.transBox = h('div');
  const SEE = { shoulder: 'de bovenpoot zwaait naar voren (de voet gaat naar voren)', knee: 'het onderbeen draait omhoog (de voet gaat omhoog)' };
  const seeOf = joint => (joint.includes('knee') ? SEE.knee : SEE.shoulder);
  async function testJoint() {
    const joint = ui.testJoint.value, servo = SERVO_OF[joint];
    const on = vertaling.toRobot(joint, 10).value, off = vertaling.toRobot(joint, 0).value;
    if (!await pose({ [joint]: on }, `Alleen servo ${servo} (${LEG_NAME[servo]}) gaat kort naar HTML +10° (robothoek ${on}) en na 1,2 s terug naar HTML 0° (robothoek ${off}). Houd de robot vast.`)) return;
    ui.testNote.textContent = `Servo ${servo} staat nu op ${on}. Kijk: bij een goed teken geldt: ${seeOf(joint)}.`;
    await sleep(1200);
    robot.sendPose({ [joint]: off }, { direct: true });
    ui.testNote.textContent = `Servo ${servo} ging naar ${on} en terug naar ${off}. Zag je dat ${seeOf(joint)}?`;
  }
  function flipSign() {
    const joint = ui.testJoint.value, row = vertaling.get(joint), sign = -row.sign;
    vertaling.set(joint, { sign, offset: suggestOffset(state.def, joint, sign) });
    state.jointOk[joint] = false; persist();
    toast(`Teken van ${LEG_NAME[SERVO_OF[joint]]} omgekeerd naar ${sign > 0 ? '+1' : '−1'}${state.def !== 'petoi' ? ' en de offset opnieuw berekend' : ''}. Test opnieuw.`);
    renderTrans();
  }
  function jointOk() { state.jointOk[ui.testJoint.value] = true; persist(); renderTrans(); }
  function renderTrans() {
    const done = TRANSLATION_JOINTS.filter(joint => state.jointOk[joint]).length;
    clear(ui.transBox,
      h('table', { class: 'layout-table' }, h('thead', null, h('tr', null, ['Gewricht', 'Teken', 'Offset', 'Getest'].map(text => h('th', { text })))),
        h('tbody', null, TRANSLATION_JOINTS.map(joint => { const row = vertaling.get(joint); return h('tr', null, h('th', { scope: 'row', text: `${SERVO_OF[joint]} ${LEG_NAME[SERVO_OF[joint]]}` }),
          h('td', { text: row.sign > 0 ? '+1' : '−1' }), h('td', { text: `${row.offset}°` }), h('td', { text: state.jointOk[joint] ? '✓' : '○' })); }))),
      h('p', { class: vertaling.confirmed ? 'note' : 'warn-text', text: vertaling.confirmed ? '✓ Vertaling bevestigd.' : `⚠️ Vertaling nog niet bevestigd (${done}/8 gewrichten getest).` }),
      button('Bevestig de vertaling (alle 8 getest)', () => { vertaling.confirmed = true; renderTrans(); toast('Vertaling bevestigd: de ⚠️ in de Gang-maker verdwijnt.'); }, { disabled: done < 8 || vertaling.confirmed }));
  }
  vertaling.subscribe(renderTrans);

  // ---- logregel
  ui.who = h('input', { type: 'text', maxlength: 40, placeholder: 'jouw GitHub-naam', 'aria-label': 'Wie (voor de logboekregel)', value: state.who });
  ui.who.addEventListener('input', () => { state.who = ui.who.value; persist(); });
  ui.logText = h('textarea', { class: 'rt-note', rows: 3, readonly: true, hidden: true, 'aria-label': 'Logboekregel' });
  function logLine() {
    const d = new Date(), date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const offsets = SERVOS.map(servo => `${servo}:${offsetOf(servo)}`).join(' ');
    const tested = TRANSLATION_JOINTS.filter(joint => state.jointOk[joint]).length;
    const signs = TRANSLATION_JOINTS.map(joint => `${SERVO_OF[joint]}:${vertaling.get(joint).sign > 0 ? '+' : '-'}${vertaling.get(joint).offset}`).join(' ');
    const parts = [`Nulpunt in het platform (Bittle X, BiBoard V1): nul = ${DEFS[state.def]}`, `offsets (c) ${offsets}${state.saved ? ', opgeslagen (s)' : ', NIET opgeslagen'}`,
      `controle op 0 ${state.zeroOk ? 'poten staan zoals gekozen' : 'niet bevestigd'}`, `vertaling (servo:teken en offset) ${signs}, ${tested}/8 getest, ${vertaling.confirmed ? 'bevestigd' : 'NIET bevestigd'}`];
    return `| ${date} | ${clean(state.who) || '[naam]'} | UX/UI | ${clean(parts.join(', '))} | \`${DOC_PATH}\` |`;
  }
  async function copyLog() {
    const line = logLine();
    ui.logText.value = line; ui.logText.hidden = false;
    try { await navigator.clipboard.writeText(line); toast('Logboekregel gekopieerd. Plak hem bovenaan de tabel in LOGBOEK.md.'); } catch { ui.logText.select(); toast('Kopiëren lukt hier niet: selecteer de regel en kopieer met Ctrl+C.', true); }
  }

  // ---- opbouw
  function card(n, title, intro, ...body) {
    const fieldset = h('fieldset', { class: 'rt-body', disabled: n > 0 && !ready() }, ...body);
    if (n > 0) bodies.push(fieldset);
    return h('section', { class: 'rt-card', 'aria-label': `Stap ${n}: ${title}` }, h('div', { class: 'rt-head' }, h('h3', { text: `${n}. ${title}` })), h('p', { class: 'note', text: intro }), fieldset);
  }
  const off = button('Servo\'s uit zonder beweging (d 8 … d 15, d 0)', servosOff, { class: 'danger', title: 'Zet elke servo uit met "d <index>", zonder firmwarehouding. Syntax met spatie [ONBEKEND]' });
  clear(root,
    h('div', { class: 'np-banner', role: 'alert' },
      h('strong', { text: '⚠️ Let op: dit raakt de robot. ' }),
      'Alleen een mens doorloopt deze stappen, met de robot vast of vrij van de grond. Elk commando gaat pas na een klik en een bevestiging. ',
      h('strong', { text: 'Bij een andere nulstand beweegt de robot bij elke herstart (de firmware doet automatisch "rest") naar een verkeerde rust-houding: botsingsrisico, tot de firmware is aangepast.' }),
      ' Bron: OpenCatEsp32 src, zie docs/nulpunt-en-gang.md.'),
    h('div', { class: 'row' }, ui.who, button('Kopieer logboekregel', copyLog, { class: 'primary' }), button('Naar de Gang-maker', () => selectTab('gait'))),
    ui.logText,
    h('section', { class: 'rt-card', 'aria-label': 'Stap 0: voorwaarden' }, h('div', { class: 'rt-head' }, h('h3', { text: '0. Voorwaarden' })),
      h('p', { class: 'note', text: 'Zonder alle vinkjes blijven de volgende stappen uit.' }), ...checks, ui.lockNote,
      h('div', { class: 'row' }, off, button('Willekeurig gedrag uit (z)', async () => {
        if (!robot.connected) return toast('Verbind eerst de robot.', true);
        try { await robot.command('#random-off'); toast('Willekeurig gedrag uit gestuurd (z, gecontroleerd met het antwoord van de robot). Zie het logboek.'); } catch (error) { toast(error.message, true); }
      })),
      h('p', { class: 'note', text: 'De robot speelt uit zichzelf korte skills (hi, dg ...) als willekeurig gedrag aan staat. Zet dat eerst uit.' }),
      h('p', { class: 'warn-text', text: 'Let op: de gewone Stop (kbalance) en Motoren uit (kale d) bewegen eerst naar een firmwarehouding (rest/balance). Bij een gewijzigde nulstand kan dat ongewenst bewegen [ONBEKEND tot bevestigd].' }),
      ui.platWarn),
    card(1, 'Kies de nul-definitie', 'Wat is "0" voor de poten? Dit bepaalt wat je in stap 2 mechanisch doet. Standaard: team-nul voor de nieuwe Try 2-poten.', ...defRadios, ui.sketch,
      h('p', { class: 'note', text: 'Team-nul: schouders (8-11) zoals Petoi, bovenpoot recht omlaag; knieën (12-15) onderbeen in lijn met de bovenpoot (gestrekt), dus ook recht omlaag, aan de buitenkant van de bovenpoot. Team-nul = Petoi-frame + 90° op de knie: onderbeen 6 tanden (86,4°) verder naar achter/omlaag monteren, de rest (±3,6°) via de offset. Bij alle servo\'s op 0 staat de robot op vier gestrekte stelten. Controle: een lat langs de hele poot = één rechte lijn. Firmwarerichting (afgeleid uit Petoi-houdingen, niet op de robot gemeten): schouder + = voet naar achter; knie + = onderbeen draait naar achter.' }),
      h('p', { class: 'note', text: 'Petoi-standaard: volgens de Petoi-docs staan de poten bij 0 loodrecht (bovenpoot loodrecht op het lijf, onderbeen loodrecht op de bovenpoot). Welke kant het onderbeen op wijst staat in de tekst niet; de 3D-robot (URDF) laat het naar voren wijzen [niet gemeten op de robot].' })),
    card(2, 'Kalibratiestand (c)', 'Stuurt c: alle servo\'s draaien naar 0, de robot maakt geluid (tandwielen). Bij "plat gestrekt" zet je de poten (zonder middenschroef) zo op de servo-as dat ze plat gestrekt liggen. Dit is mechanisch omzetten, een tand (14,4°) per keer; draai de servo-as zelf niet.',
      h('div', { class: 'row' }, button('Kalibratiestand (c)', calibrationState, { class: 'primary' })), ui.calNote, ui.tableText),
    card(3, 'Offsets per gewricht (c<index> <offset>)', 'Elke − of + stuurt c<index> <offset> met 1° stap (alleen hele graden). Zoek per poot de offset waarbij de poot in de gekozen nulstand staat. Is |offset| groter dan 9, dan zit de poot niet dicht genoeg bij nul: haal de poot eraf en zet hem een tand (14,4°) verder; dat geeft een tegengestelde, kleinere offset (bron: Petoi-docs, calibrate-joints-arduino-ide.md).',
      h('label', { class: 'check rt-check' }, ui.ack, ' Ik begrijp dat elke klik op − of + meteen een commando naar de robot stuurt'),
      h('table', { class: 'layout-table' }, h('thead', null, h('tr', null, ['Gewricht', '', 'Offset', '', ''].map(text => h('th', { text })))), ui.rows),
      h('p', { class: 'note', text: 'De getallen worden hier lokaal bijgehouden. Stuurt de robot na c zijn kalibratietabel terug, dan neemt het platform die over [ONBEKEND: opmaak van de tabel].' })),
    card(4, 'Opslaan op de robot (s)', 'Zonder s zijn de offsets weg zodra je de kalibratiestand verlaat. Je kunt na elk gewricht opslaan.',
      h('div', { class: 'row' }, button('Opslaan op de robot (s)', saveOnRobot, { class: 'primary' })), ui.saved),
    card(5, 'Controle', 'Zet alle gewrichten op 0 via de I-pakketten (niet via een firmwarehouding). Kijk of de poten staan zoals gekozen.',
      h('div', { class: 'row' }, button('Zet alle gewrichten op 0', allZero, { class: 'primary' })), ui.zeroNote,
      h('label', { class: 'check rt-check' }, ui.zeroBox, ' De poten staan plat gestrekt / zoals gekozen'),
      h('p', { class: 'note', text: 'Controleren met kup of een kale d kan, maar die bewegen naar een firmwarehouding (rust/balans): bij een nieuwe nulstand [ONBEKEND tot bevestigd] niet doen.' })),
    card(6, 'Vertaling voor de Gang-maker', 'De HTML-tool rekent 0° = bovenpoot omlaag, onderbeen naar voren. De knop stelt offsets voor zodat robot-0 de gekozen nulstand wordt (robothoek = teken × hoek + offset). Voor team-nul vult de knop teken −1 en offset 0 in op de schouders (8-11), en teken +1 en offset +90 op de knieën (12-15): robot = −html (schouder) en robot = html + 90 (knie); gemeten: schouder + = voet naar achter, knie + = onderbeen naar voor. Bij de andere keuzes blijft het teken +1 met ⚠️. Test elk gewricht: de echte servorichting is [ONBEKEND].',
      ui.fillButton,
      h('div', { class: 'row' }, ui.testJoint, button('Test één gewricht +10°', testJoint, { class: 'primary', title: 'Zet alleen dit gewricht kort op HTML +10° en daarna terug op 0°' }),
        button('Klopt', jointOk), button('Draait verkeerd → teken omkeren', flipSign, { class: 'danger' })), ui.testNote,
      ui.transBox));
  renderSketch(); renderFillLabel(); renderOffsets(); renderTrans(); applyLock();
  return { logLine, get state() { return state; } };
}
