// Gang-maker: van een paar met de hand gezette standen (keyframes) naar één vloeiende, herhalende gang.
// Een variant = een cyclus van keyframes (hoeken + plek in de cyclus, 0-100%). Het gladde verloop is een periodieke
// kubieke Hermite-curve (Catmull-Rom met ongelijke afstanden), bemonsterd op N frames. Varianten zijn te combineren
// (gewogen gemiddelde). Afspelen: op de 3D-robot, live op de robot (I-pakketten, traag) of als firmware-skill (K + T).
// De software stuurt alleen naar de robot op een klik, en pas na het vinkje "Robot staat vrij van de grond".
// Geen kalibratiecommando's hier. Stop = de bestaande stop van de link (kbalance).
import { h, clear, toast, api, round, JOINT_NAMES } from './ui.js';
import { vertaling, SERVO_JOINT, TWIN_SIGN, LEG_NAME, SERVO_OF, TRANSLATION_JOINTS, firmwareRange, servosOffQuiet, robotToTwin, twinToRobot, htmlToRobot } from './translation.js';

// ---- Rekenwerk (zonder DOM, los te testen) ------------------------------------------------------------------------

/** De 8 pootgewrichten (de nek doet niet mee). */
export const GAIT_JOINTS = ['left-front-shoulder-joint', 'left-front-knee-joint', 'right-front-shoulder-joint', 'right-front-knee-joint',
  'left-back-shoulder-joint', 'left-back-knee-joint', 'right-back-shoulder-joint', 'right-back-knee-joint'];
/** Diagonalen (draf): A = linksvoor + rechtsachter, B = rechtsvoor + linksachter. */
export const DIAGONALS = { A: ['left-front', 'right-back'], B: ['right-front', 'left-back'] };
const SHORT = { 'left-front': 'LV', 'right-front': 'RV', 'left-back': 'LA', 'right-back': 'RA' };

/** De poot aan de andere kant van het lijf (links <-> rechts), zelfde voor/achter: LV<->RV, RA<->LA. */
export const partner = joint => joint.replace(/^(left|right)/, side => (side === 'left' ? 'right' : 'left'));
export const jointsOf = diagonal => GAIT_JOINTS.filter(joint => DIAGONALS[diagonal].some(leg => joint.startsWith(leg)));
export const recordedJoints = variant => (variant.tegenfase?.enabled ? jointsOf(variant.tegenfase.diagonal) : GAIT_JOINTS);
export const shortName = joint => `${SHORT[joint.replace(/-(shoulder|knee)-joint$/, '')]} ${joint.includes('shoulder') ? 'schouder' : 'knie'}`;

const wrap = t => ((t % 1) + 1) % 1;
const clampJoint = (limits, joint, value) => {
  const [lower, upper] = limits[joint] || [-180, 180];
  return Math.min(upper, Math.max(lower, value));
};

/** Waarde van een periodieke gladde curve door punten [{t (0..1, oplopend), v}] op tijd t. */
export function curveAt(points, time) {
  const n = points.length;
  if (!n) return 0;
  if (n === 1) return points[0].v;
  const t = wrap(time);
  let i = n - 1;
  for (let k = 0; k < n; k++) { if (points[k].t <= t) i = k; else break; }
  const j = (i + 1) % n, t0 = points[i].t, t1 = points[j].t + (j <= i ? 1 : 0), tt = t < t0 ? t + 1 : t;
  const span = Math.max(1e-6, t1 - t0), u = (tt - t0) / span;
  const tangent = k => {  // richting door de buren, over de periode heen
    const before = (k - 1 + n) % n, after = (k + 1) % n;
    const tb = points[before].t - (k === 0 ? 1 : 0), ta = points[after].t + (k === n - 1 ? 1 : 0);
    return (points[after].v - points[before].v) / Math.max(1e-6, ta - tb);
  };
  const m0 = tangent(i), m1 = tangent(j), u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * points[i].v + (u3 - 2 * u2 + u) * span * m0 + (-2 * u3 + 3 * u2) * points[j].v + (u3 - u2) * span * m1;
}

/** De punten per gewricht van een variant: {joint: [{t, v}]} voor de opgenomen gewrichten. */
export function curvePoints(variant) {
  const keys = [...variant.keyframes].sort((a, b) => a.phase - b.phase);
  return Object.fromEntries(recordedJoints(variant).map(joint => [joint,
    keys.filter(key => Number.isFinite(key.angles?.[joint])).map(key => ({ t: key.phase / 100, v: key.angles[joint] }))]));
}

/** Eén pose (alle 8 gewrichten, geklemd op de limieten) op fase 0..1. Met tegenfase volgt de andere diagonaal 50% later. */
export function poseAt(variant, curves, phase, limits) {
  const pose = {};
  for (const joint of GAIT_JOINTS) {
    const own = curves[joint];
    const value = own ? curveAt(own, phase) : curveAt(curves[partner(joint)] || [], phase + .5);
    pose[joint] = round(clampJoint(limits, joint, value), 2);
  }
  return pose;
}

/** De cyclus als N frames (poses), op gelijke afstanden in de fase. */
export function sampleVariant(variant, frames, limits) {
  const curves = curvePoints(variant);
  return Array.from({ length: frames }, (_, i) => poseAt(variant, curves, i / frames, limits));
}

/** Sprongen groter dan `limit` graden tussen twee opeenvolgende frames (ook van het laatste naar het eerste). */
export function findJumps(frames, limit) {
  const found = [];
  for (const joint of GAIT_JOINTS) {
    let worst = null;
    frames.forEach((frame, i) => {
      const delta = Math.abs(frames[(i + 1) % frames.length][joint] - frame[joint]);
      if (delta > limit && (!worst || delta > worst.delta)) worst = { joint, frame: i, delta: round(delta, 1) };
    });
    if (worst && frames.length > 1) found.push(worst);
  }
  return found;
}

/** Gewogen gemiddelde van varianten, na normalisatie op de cyclus (elk op N frames gebracht). Geeft een nieuwe variant. */
export function combineVariants(items, frames, limits) {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  if (items.length < 2 || !(total > 0)) throw new Error('Kies minstens twee varianten met een gewicht boven 0.');
  const samples = items.map(item => sampleVariant(item.variant, frames, limits));
  const keyframes = Array.from({ length: frames }, (_, i) => ({
    phase: round(i / frames * 100, 2),
    angles: Object.fromEntries(GAIT_JOINTS.map(joint => [joint,
      round(clampJoint(limits, joint, items.reduce((sum, item, k) => sum + item.weight * samples[k][i][joint], 0) / total), 1)])),
  }));
  const first = items[0].variant;
  const extra = hasOwnLimits(first) ? { conv: first.conv, source: 'gecombineerd', limits: first.limits || {}, ...(first.cycleSeconds ? { cycleSeconds: first.cycleSeconds } : {}) } : {};
  return { name: 'gecombineerd', tegenfase: { enabled: false, diagonal: 'A' }, keyframes, ...extra };
}

/** K-pakket (OpenCat-skill, gang in lus) zoals app/motion_export.py firmware_skill het bouwt; 16 servohoeken per frame. */
export function buildSkill(frames, layout, toServo, hz) {
  const n = frames.length;
  if (n < 2 || n > 119) throw new Error('Een skill heeft 2 tot 119 frames.');
  const data = [-n, 0, 0, 1, 0, n - 1, -1];
  let previous = null;
  for (const frame of frames) {
    const angles = Array(16).fill(0);
    for (const joint of GAIT_JOINTS) {
      const servo = layout?.[joint]?.servo, value = toServo(joint, frame[joint]);
      if (servo === undefined || value === null) throw new Error('Het motorplan mist een gewricht: kijk in het tabblad Motoren.');
      angles[servo] = value;
    }
    previous = previous || angles;
    const delta = Math.max(...angles.map((angle, k) => Math.abs(angle - previous[k])));
    data.push(...angles, Math.max(1, Math.min(125, Math.ceil(delta * .02 * hz))), 0, 0, 0);
    previous = angles;
  }
  if (!data.every(value => Number.isInteger(value) && value >= -128 && value <= 127)) throw new Error('De skill bevat een waarde buiten het bereik van een byte.');
  return data;
}

/** Maakt van willekeurige (geïmporteerde) data een geldige variant; ontbrekende hoeken worden 0. */
export function cleanVariant(raw, index = 0) {
  const num = (value, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : fallback);
  const conv = raw?.conv === 'robot' ? 'robot' : raw?.conv === 'html' ? 'html' : null, html = !!conv, max = html ? 360 : 180;
  const keyframes = (Array.isArray(raw?.keyframes) ? raw.keyframes : []).slice(0, 60).map(key => ({
    phase: round(Math.min(99.99, Math.max(0, num(key?.phase, 0))), 2),
    angles: Object.fromEntries(GAIT_JOINTS.map(joint => [joint, round(Math.min(max, Math.max(-max, num(key?.angles?.[joint], 0))), 1)])),
  }));
  const variant = { name: String(raw?.name || `variant ${index + 1}`).slice(0, 60), keyframes,
    tegenfase: { enabled: !!raw?.tegenfase?.enabled, diagonal: raw?.tegenfase?.diagonal === 'B' ? 'B' : 'A' } };
  if (html) {
    variant.conv = conv;
    variant.source = String(raw.source || '').slice(0, 200);
    if (num(raw.cycleSeconds, 0) > 0) variant.cycleSeconds = round(num(raw.cycleSeconds, 0), 2);
    variant.limits = {};
    for (const joint of GAIT_JOINTS) {
      const pair = raw.limits?.[joint];
      if (Array.isArray(pair) && pair.length === 2 && pair.every(v => Number.isFinite(Number(v)))) variant.limits[joint] = [Number(pair[0]), Number(pair[1])];
    }
  }
  return variant;
}
// ---- Hoekconventies en import uit de HTML-tool (zonder DOM, los te testen) -----------------------------------------------
/** conv 'html' = hoeken in de conventie van dev-tools/poten-keyframes.html (0 = bovenpoot omlaag); anders hoeken van de 3D-robot. */
export const isHtml = variant => variant?.conv === 'html';
/** conv 'robot' = ROBOThoeken in team-nul (0 = poten gestrekt omlaag): gaan zonder vertaling direct naar de servo's, geklemd op de firmwaregrenzen. */
export const isRobot = variant => variant?.conv === 'robot';
const hasOwnLimits = variant => isHtml(variant) || isRobot(variant);
/** Grenzen van een HTML-variant per gewricht (uit het bestand; anders +-200 zoals de HTML-tool zelf). */
export const htmlLimits = variant => Object.fromEntries(GAIT_JOINTS.map(joint => [joint, variant.limits?.[joint] || (isRobot(variant) ? firmwareRange(SERVO_OF[joint]) : [-200, 200])]));

/**
 * Een pose in de conventie van de variant -> hoeken van de 3D-robot (alleen voor de preview), geklemd op diens limieten.
 * HTML en 3D-robot hebben dezelfde nulstand; links is het teken tegengesteld (TWIN_SIGN, nagerekend uit de URDF).
 * Geeft {pose, clipped: [gewrichten waarvan de preview afwijkt]}.
 */
export function poseToTwin(variant, pose, twinLimits) {
  if (!hasOwnLimits(variant)) return { pose, clipped: [] };
  const out = {}, clipped = [];
  for (const joint of GAIT_JOINTS) {
    // robot: team-nul-formule (translation.js); html: alleen het linkse teken. Beide geven de hoek van de 3D-robot.
    const wanted = isRobot(variant) ? robotToTwin(joint, pose[joint] ?? 0) : TWIN_SIGN(joint) * (pose[joint] ?? 0), value = clampJoint(twinLimits || {}, joint, wanted);
    if (Math.abs(value - wanted) > 1e-6) clipped.push(joint);
    out[joint] = value;
  }
  return { pose: out, clipped };
}
/** Omgekeerd: een pose van de 3D-robot (bij het opnemen van een stand) naar de conventie van de variant. */
export function poseFromTwin(variant, pose) {
  if (!hasOwnLimits(variant)) return pose;
  if (isRobot(variant)) return Object.fromEntries(GAIT_JOINTS.map(joint => [joint, round(twinToRobot(joint, pose[joint] ?? 0), 1)]));
  return Object.fromEntries(GAIT_JOINTS.map(joint => [joint, round(TWIN_SIGN(joint) * (pose[joint] ?? 0), 1)]));
}

/**
 * Importeert het exportbestand van de Poten-keyframes-tool (type 'bittle-keyframes': frames [{duration (s), angles {8..15}}],
 * limits, inverted per index) als nieuwe variant. Frame i wordt bereikt na de optelsom van de duren t/m i (zo speelt de tool
 * het af); de fase is dat moment, vanaf het eerste frame, als percentage van de hele cyclus. De tool-vlag "teken omkeren"
 * (inverted) draait alleen de tekening: de meetkundige hoek = teken x opgeslagen hoek, en die nemen we over.
 */
export function importKeyframes(raw, name = 'poten-keyframes') {
  if (!raw || raw.type !== 'bittle-keyframes' || !Array.isArray(raw.frames)) throw new Error('Geen geldig bestand: verwacht type "bittle-keyframes" met frames.');
  if (raw.frames.length < 2) throw new Error('Minstens 2 keyframes nodig.');
  if (raw.frames.length > 60) throw new Error('Hoogstens 60 keyframes per variant.');
  const turned = id => (raw.inverted?.[id] ? -1 : 1);
  const durations = raw.frames.map(frame => (Number(frame?.duration) > 0 ? Number(frame.duration) : 0.5));
  let time = 0;
  const ends = durations.map(duration => (time += duration));
  const angle = (frame, id) => {
    const value = Number(frame?.angles?.[id]);
    return round(Math.min(360, Math.max(-360, (Number.isFinite(value) ? value : 0) * turned(id))), 1);
  };
  const keyframes = raw.frames.map((frame, i) => ({
    phase: round(Math.min(99.99, (ends[i] - ends[0]) / time * 100), 2),
    angles: Object.fromEntries(Object.entries(SERVO_JOINT).map(([id, joint]) => [joint, angle(frame, id)])),
  }));
  const limits = {};
  for (const [id, joint] of Object.entries(SERVO_JOINT)) {
    const pair = raw.limits?.[id];
    if (Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)) {
      const [lo, hi] = pair.map(Number);
      limits[joint] = turned(id) < 0 ? [-hi, -lo] : [lo, hi];
    }
  }
  return { name: String(name || 'poten-keyframes').slice(0, 60), conv: 'html', source: 'dev-tools/poten-keyframes.html (export)', cycleSeconds: round(time, 2),
    keyframes, limits, tegenfase: { enabled: false, diagonal: 'A' } };
}

/**
 * Voorbeeld F "Golf overlappend" uit dev-tools/poten-keyframes.html (EXLIST id 'ripple': golf LA, LV, RA, RV met 25% faseverschil,
 * zwaaifase 40%). Dit zijn de keyframes die genDyn() van die tool met de standaardmaten (bovenpoot 95 mm, onderbeen 55 mm) en
 * grenzen +-200 maakt (verkleind tot schouderzwaai +-9,4 graden, zwaaivoet 10 mm, lichaamshoogte 105 mm), 16 frames van 0,1 s;
 * kolommen = servo 8 t/m 15, in graden, HTML-conventie. Niet getest op een echte robot.
 */
const RIPPLE_DURATION = 0.1;
const RIPPLE_FRAMES = [
  [44.5, 55.3, -43.7, -56.3, -181.9, -188, 2.4, 6.8],
  [42.5, 57.3, -45.6, -53.2, -183, -185.6, 1.1, 10],
  [40.5, 56.3, -47.6, -48.9, -183.9, -164.5, -0.5, 13.2],
  [38.6, 54.3, -49.6, -44.4, -184.6, -170, -2.5, 15.5],
  [39.7, 52.3, -51.5, -40.7, -196.8, -173.7, -5, 16.6],
  [42.8, 50.4, -53.5, -38.7, -196, -176.5, -8.4, 17],
  [47.1, 48.4, -55.5, -39.7, -194.3, -178.7, -13, 4.2],
  [51.6, 46.4, -57.4, -41.7, -191.4, -180.5, -21, 3.4],
  [55.3, 44.5, -56.3, -43.7, -188, -181.9, 6.8, 2.4],
  [57.3, 42.5, -53.2, -45.6, -185.6, -183, 10, 1.1],
  [56.3, 40.5, -48.9, -47.6, -164.5, -183.9, 13.2, -0.5],
  [54.3, 38.6, -44.4, -49.6, -170, -184.6, 15.5, -2.5],
  [52.3, 39.7, -40.7, -51.5, -173.7, -196.8, 16.6, -5],
  [50.4, 42.8, -38.7, -53.5, -176.5, -196, 17, -8.4],
  [48.4, 47.1, -39.7, -55.5, -178.7, -194.3, 4.2, -13],
  [46.4, 51.6, -41.7, -57.4, -180.5, -191.4, 3.4, -21]
];
export function rippleVariant() {
  const frames = RIPPLE_FRAMES.map(row => ({ duration: RIPPLE_DURATION, angles: Object.fromEntries(row.map((value, k) => [8 + k, value])) }));
  const variant = importKeyframes({ type: 'bittle-keyframes', frames }, 'F. Golf overlappend');
  variant.source = 'dev-tools/poten-keyframes.html, voorbeeld F "Golf overlappend" (genDyn, standaardmaten)';
  return variant;
}

/**
 * Gang 2 (team-nul): dezelfde beweging als voorbeeld F, maar in ROBOThoeken (conv 'robot'): schouder = -html, knie = html + 90
 * (translation.js htmlToRobot), geklemd op de firmwaregrenzen (servo 8-9: -200..80, 10-15: -80..200) en +-125 (I-pakket).
 * Er gebeurt daarna GEEN vertaling meer. Geeft {variant, clipped: [{frame (1-based), joint, from, to}]}.
 */
export function gang2Variant() {
  const base = rippleVariant(), limits = {}, clipped = [];
  for (const joint of GAIT_JOINTS) limits[joint] = firmwareRange(SERVO_OF[joint]);
  const keyframes = base.keyframes.map((key, index) => ({
    phase: key.phase,
    angles: Object.fromEntries(GAIT_JOINTS.map(joint => {
      const wanted = round(htmlToRobot(joint, key.angles[joint]), 1), [lo, hi] = limits[joint], value = Math.min(hi, Math.max(lo, wanted));
      if (value !== wanted) clipped.push({ frame: index + 1, joint, from: wanted, to: value });
      return [joint, value];
    })),
  }));
  const variant = { name: 'Gang 2 (team-nul)', conv: 'robot', cycleSeconds: base.cycleSeconds, keyframes, limits, tegenfase: { enabled: false, diagonal: 'A' },
    source: 'Voorbeeld F in robothoeken (team-nul): schouder = -html, knie = html + 90; geklemd op firmwaregrenzen en +-125. Niet getest op een echte robot.' };
  const framesOf = joint => [...new Set(clipped.filter(item => item.joint === joint).map(item => item.frame))].join(', ');
  const joints = [...new Set(clipped.map(item => item.joint))];
  variant._note = clipped.length
    ? `Gang 2: ${clipped.length} hoek${clipped.length === 1 ? '' : 'en'} afgekapt op de firmwaregrens: ${joints.map(joint => `${shortName(joint)} (frame ${framesOf(joint)})`).join('; ')}.`
    : '';
  return { variant, clipped };
}

// ---- Gang 3 t/m 6: ingebouwde gangen in ROBOThoeken (conv 'robot'), gemaakt met een kleine IK --------------------------
// Robotframe (team-nul, gemeten): robothoek 0 = bovenpoot en onderbeen gestrekt recht omlaag. Schouder s: + = voet naar achter.
// Knie k: + = onderbeen naar voor t.o.v. de bovenpoot. Met x = vooruit, y = omhoog en hoeken in graden tegen de klok in vanaf +x:
// richting bovenpoot = -90 - s, richting onderbeen = -90 - s + k. Links en rechts krijgen dezelfde robothoek (de firmware spiegelt zelf).
const UPPER_MM = 95, LOWER_MM = 55, RAD = Math.PI / 180;   // zelfde maten als de keyframe-tool en Gang 2
/** Harde grenzen (met marge op firmware -80/+200 en het I-pakket +-125): schouders voor -120..75, achter -75..120, knieen -75..120. */
export const GANG_BOUNDS = joint => (joint.includes('knee') ? [-75, 120] : joint.includes('front') ? [-120, 75] : [-75, 120]);

/** Voet (x, y in mm t.o.v. de schouder) -> {s, k} in robothoeken. sign = knikrichting van de knie (+1 of -1); null = buiten bereik. */
export function footToRobot(x, y, sign) {
  const cosK = (x * x + y * y - UPPER_MM ** 2 - LOWER_MM ** 2) / (2 * UPPER_MM * LOWER_MM);
  if (cosK > 1 || cosK < -1) return null;
  const k = sign * Math.acos(cosK) / RAD;
  const upper = Math.atan2(y, x) / RAD - Math.atan2(LOWER_MM * Math.sin(k * RAD), UPPER_MM + LOWER_MM * Math.cos(k * RAD)) / RAD;
  return { s: ((-90 - upper + 180) % 360 + 360) % 360 - 180, k };
}
/** Omgekeerd: robothoeken -> voet en knie (x, y in mm t.o.v. de schouder, x vooruit, y omhoog). */
export function robotToFoot(s, k) {
  const a = (-90 - s) * RAD, b = (-90 - s + k) * RAD;
  return { x: UPPER_MM * Math.cos(a) + LOWER_MM * Math.cos(b), y: UPPER_MM * Math.sin(a) + LOWER_MM * Math.sin(b), kneeX: UPPER_MM * Math.cos(a), kneeY: UPPER_MM * Math.sin(a) };
}

const GANG_LEGS = { LV: ['left-front', true], RV: ['right-front', true], RA: ['right-back', false], LA: ['left-back', false] };
const GANG_DIAGONAAL = { LV: 0, RA: 0, RV: .5, LA: .5 }, GANG_GOLF = { LA: 0, LV: .25, RA: .5, RV: .75 };
/**
 * Specificaties (mm): H = lichaamshoogte (schouder boven de grond, vast), xcF/xcR = midden van de voetbaan t.o.v. de voor-/achterschouder
 * (voor +, achter -), stride = pas, lift = zwaaihoogte, duty = steunfractie, kFront/kRear = knikrichting (-1 = onderbeen naar achter/binnen
 * bij een voorpoot, +1 = onderbeen naar voor). Gevonden met een raster over H, xc en pas binnen de harde grenzen (voorknie >= -72, geen
 * klem, voet nooit voorbij de eigen schouder naar het midden). Hoger dan ~140 mm of een grotere pas haalt een poot niet (max. reik 150 mm).
 */
export const GANG_SPECS = [
  { key: 'gang3', name: 'Gang 3 (krachtschouder)', frames: 16, order: GANG_DIAGONAAL, duty: .55, H: 140, xcF: 20, xcR: -20, stride: 58, lift: 17, kFront: -1, kRear: 1, cycleSeconds: 1, fps: 16,
    summary: 'krabhouding, pas vooral uit de schouders, diagonale draf' },
  { key: 'gang4', name: 'Gang 4 (afzet-knieën)', frames: 16, order: GANG_DIAGONAAL, duty: .55, H: 140, xcF: 20, xcR: -20, stride: 58, lift: 17, kFront: 1, kRear: 1, cycleSeconds: 1, fps: 16,
    summary: 'voor-onderbenen naar voor (k > 0), achter-onderbenen bijna recht, diagonale draf' },
  { key: 'gang5', name: 'Gang 5 (krab snel)', frames: 12, order: GANG_DIAGONAAL, duty: .6, H: 139, xcF: 25, xcR: -20, stride: 58, lift: 17, kFront: -1, kRear: 1, cycleSeconds: .6, fps: 20,
    summary: 'vorm van Gang 2, voorknie binnen -75, 12 frames, diagonale draf' },
  { key: 'gang6', name: 'Gang 6 (krab golf)', frames: 16, order: GANG_GOLF, duty: .75, H: 140, xcF: 20, xcR: -20, stride: 58, lift: 17, kFront: -1, kRear: 1, cycleSeconds: 1.6, fps: 10,
    summary: 'vorm van Gang 2, golfvolgorde LA-LV-RA-RV, altijd 3 voeten op de grond' },
  // Gang 7: Gang 3 geoptimaliseerd in simulatie (dev-tools/gait_lab.py, docs/loop-training.md): lage wrijving + randomization.
  // Lager lichaam, achtervoeten verder naar achter, kortere snellere pas, 70% steun, achterpoot 6% na de diagonale voorpoot.
  { key: 'gang7', name: 'Gang 7 (sim-geoptimaliseerd)', frames: 16, order: { LV: 0, RA: .06, RV: .5, LA: .56 }, duty: .7, H: 132, xcF: 24, xcR: -45, stride: 30, lift: 12, kFront: -1, kRear: 1, cycleSeconds: .615, fps: 26,
    summary: 'Gang 3 geoptimaliseerd in de sim bij lage grip: lager, korte snelle pas, 70% steun, achterpoot iets later; sim ca. 4 cm/s bij lage wrijving, half zo veel kanteling als Gang 3' },
  // Gang 7b: zelfde optimalisatie, maar voor-onderbenen naar voor (kFront +1, familie van Gang 4). Voet tot 26 mm voorbij de eigen schouder.
  { key: 'gang7b', name: 'Gang 7b (sim, voorknieën naar voor)', frames: 16, order: { LV: 0, RA: .06, RV: .5, LA: .56 }, duty: .75, H: 122, xcF: -6, xcR: -31, stride: 40, lift: 22, kFront: 1, kRear: 1, cycleSeconds: .615, fps: 26,
    summary: 'zelfde optimalisatie met voor-onderbenen naar voor (zoals Gang 4): laag (122 mm), hogere zwaai; sim ca. 6,5 cm/s bij lage wrijving, maar andere houding dan Gang 3' },
  // Gang K1 t/m K3: Krachtschouder-familie (kFront -1, kRear +1: schouders wijd naar buiten zoals Gang 3), met grote schouderzwaai (25-33°)
  // binnen de harde -75° voorkniegrens. Geoptimaliseerd in PyBullet (USE_REALISM=True + speling 1,5-3,5°, 2026-12-06). Nog niet getest op de echte robot.
  { key: 'gangK1', name: 'Gang K1 (krachtschouder stabiel)', frames: 16, order: { LV: 0, RA: .08, RV: .5, LA: .58 }, duty: .72, H: 134, xcF: 19, xcR: -25, stride: 82, lift: 13, kFront: -1, kRear: 1, cycleSeconds: .525, fps: 30.48,
    summary: 'krabhouding met grote schouderzwaai (~30°), 72% steun; sim 18,7 cm/s bij μ 0,30, 1,8° RMS-kanteling, 0/10 vallen' },
  { key: 'gangK2', name: 'Gang K2 (krachtschouder snel)', frames: 16, order: { LV: 0, RA: .98, RV: .5, LA: .48 }, duty: .64, H: 134, xcF: 15, xcR: -23, stride: 90, lift: 11, kFront: -1, kRear: 1, cycleSeconds: .485, fps: 32.99,
    summary: 'krabhouding op maximale schouderzwaai (~33°) en pas (90 mm); sim 23,9 cm/s bij μ 0,30, 1,9° RMS-kanteling, 0/10 vallen' },
  { key: 'gangK3', name: 'Gang K3 (krachtschouder terrein)', frames: 16, order: { LV: 0, RA: .08, RV: .5, LA: .58 }, duty: .68, H: 140, xcF: 14, xcR: -13, stride: 60, lift: 17, kFront: -1, kRear: 1, cycleSeconds: .615, fps: 26.02,
    summary: 'krabhouding met hogere zwaai (17 mm) en ~26° schouderzwaai; laagste slip, beste op 10 mm drempel en asymmetrische grip (yaw 5,9°)' },
  { key: 'gangK4', name: 'Gang K4 (krachtschouder lage-slip / rubber)', frames: 16, order: { LV: 0, RA: .08, RV: .5, LA: .58 }, duty: .7, H: 137, xcF: 14, xcR: -19, stride: 78, lift: 14, kFront: -1, kRear: 1, cycleSeconds: .64, fps: 25,
    summary: 'krabhouding met grote schouderzwaai (~31°), realistische 25 fps, lage slip op rubber (μ 1,0) en koersvast bij 1 gladde poot (yaw 7,4°)' },
  { key: 'gangK5', name: 'Gang K5 (krachtschouder golf, 3+ voeten)', frames: 16, order: GANG_GOLF, duty: .75, H: 135, xcF: 12, xcR: -12, stride: 84, lift: 12, kFront: -1, kRear: 1, cycleSeconds: .78, fps: 20.51,
    summary: 'krabhouding in golfvolgorde (altijd ≥3 voeten aan de grond), grootste schouderzwaai (34°), laagste kanteling (1,3°), rustige 20,5 fps' },
  // Gang K2_2 (2026-12-07): K2 met hogere zwaai van de voorpoten (14 i.p.v. 11 mm; op de robot haalt vooral rechtsvoor de grond nauwelijks los). Lichaam 134 -> 136 mm,
  // voetbaan voor 15 -> 16, pas 90 -> 82 mm om de voorknie binnen -75 te houden (min -73,2). Achterpoten en tempo (0,485 s, 33 fps) zoals K2. Nog niet op de robot getest.
  { key: 'gangK2_2', name: 'Gang K2_2 (K2, voorvoeten hoger)', frames: 16, order: { LV: 0, RA: .98, RV: .5, LA: .48 }, duty: .64, H: 136, xcF: 16, xcR: -23, stride: 82, lift: 14, liftR: 11, kFront: -1, kRear: 1, cycleSeconds: .485, fps: 32.99,
    summary: 'K2 met voorvoeten 14 mm omhoog (K2: 11 mm), pas 82 mm (K2: 90 mm), lichaam 136 mm; sim ca. 22 cm/s bij μ 0,30 (K2: 24), zelfde kanteling' },
  // Gang K2_3 (2026-12-07): K2_2 waarbij alleen de rechtervoorpoot nog hoger zwaait (liftRV 20 mm; linksvoor 14, achter 11). Dat past alleen met een kortere pas (58 mm) en
  // lichaam 140 mm (voorknie min -74,2 van -75). Gevolg: trager (sim ca. 14 cm/s) en de sim wijkt meer af (yaw 9°) door de scheve lift. Nog niet op de robot getest.
  { key: 'gangK2_3', name: 'Gang K2_3 (K2, rechtervoorpoot extra hoog)', frames: 16, order: { LV: 0, RA: .98, RV: .5, LA: .48 }, duty: .64, H: 140, xcF: 24, xcR: -23, stride: 58, lift: 14, liftR: 11, liftRV: 20, kFront: -1, kRear: 1, cycleSeconds: .485, fps: 32.99,
    summary: 'K2_2 met rechtervoorpoot 20 mm omhoog (linksvoor 14, achter 11), pas 58 mm, lichaam 140 mm; sim ca. 14 cm/s, trekt naar een kant (yaw ca. 9°)' },
  // Gang 1e (Jolan, 2026-12-07): diagonale paren (RV+LA, dan LV+RA) voor een robot met VERLENGDE NEK (zwaartepunt ca. 15 % voor; schatting [ONBEKEND]), neus 5 mm omlaag (HF 135 < H 140),
  // altijd minstens een voet aan de grond (steun 51 %). Getraind met dev-tools/gang1e_train.py --strikt (30 gen). Zonder verlengde nek is de balans anders: niet geschikt voor de normale robot.
  { key: 'gang1e', name: 'Gang 1e (verlengde nek, kantelgang)', frames: 16, order: { LV: 0, RA: .91, RV: .5, LA: .41 }, duty: .51, H: 140, HF: 135, xcF: 21, xcR: -26, stride: 51, lift: 15, kFront: -1, kRear: 1, cycleSeconds: .625, fps: 25.6,
    summary: 'diagonale paren met zwaartepunt naar voren (verlengde nek): voorschouders 5 mm lager, 51 % steun, 25,6 fps; sim met verschoven zwaartepunt ca. 13 cm/s (Gang 3 in dezelfde sim 7,6, K1 20); alleen voor de robot met verlengde nek' },
  // Gang E2 (Jolan, 2026-12-07): Gang 1e waarbij de voorpoten bijna gestrekt landen (voorknie bij neerzetten -14 deg i.p.v. -37 deg) en tijdens de steun voor de schouder blijven
  // (de knie buigt dan geleidelijk, de robot rolt over de voet). Getraind met dev-tools/gang1e_train.py --strikt --e2. Alleen voor de robot met verlengde nek.
  { key: 'gangE2', name: 'Gang E2 (verlengde nek, gestrekt landen)', frames: 16, order: { LV: 0, RA: .99, RV: .5, LA: .49 }, duty: .59, H: 144, HF: 141, xcF: 28, xcR: -15, stride: 40, lift: 19, kFront: -1, kRear: 1, cycleSeconds: .625, fps: 25.6,
    summary: 'Gang 1e met gestrekt landende voorpoten (voorknie -14° bij neerzetten, bij 1e -37°), voet blijft voor de schouder; sim met verschoven zwaartepunt ca. 11,6 cm/s (1e: 13,0); alleen voor de robot met verlengde nek' },
  // Gang 3e (2026-12-10): 1e waarbij de achterpoten niet meer slepen (eigen zwaaihoogte achter, liftR). dev-tools/gang1e_train.py --3e --seed=11 (20 gen).
  // Sim (verlengde nek): achtervoeten 48-55 % op de grond (steun 65 %; bij 1e 50-62 % bij steun 51 %), 16-23 mm hoog (1e: 11-15). Nog niet op de robot getest.
  { key: 'gang3e', name: 'Gang 3e (verlengde nek, achterpoten hoger)', frames: 16, order: { LV: 0, RA: .96, RV: .5, LA: .46 }, duty: .65, H: 140, HF: 140, xcF: 11, xcR: -3, stride: 55, lift: 16, liftR: 21, kFront: -1, kRear: 1, cycleSeconds: .75, fps: 21.33,
    summary: 'Gang 1e met hogere achterzwaai (21 mm) en pas 55 mm: achtervoeten slepen niet meer in de sim (16-23 mm hoog, 1e: 11-15), lager kantelen (3,0°, 1e 4,2°), wel trager (ca. 10 cm/s, 1e 13); alleen voor de robot met verlengde nek' },
  // Gang 3e grote pas (2026-12-10): --3e --seed=23. Pas 71 mm en achterzwaai 33 mm (achtervoeten 32-38 mm hoog), maar met de krab-voorknie (grens -75) kan vooraan maar
  // 12 mm zwaai: in de sim slepen nu de VOORvoeten (72-76 % contact bij steun 63 %). Max. 29° per frame (Gang-maker waarschuwt boven 25°). Nog niet op de robot getest.
  { key: 'gang3e_groot', name: 'Gang 3e grote pas (verlengde nek)', frames: 16, order: { LV: 0, RA: .09, RV: .5, LA: .59 }, duty: .63, H: 133, HF: 133, xcF: 24, xcR: -27, stride: 71, lift: 12, liftR: 33, kFront: -1, kRear: 1, cycleSeconds: 1.125, fps: 14.22,
    summary: 'pas 71 mm en achterpoten 33 mm omhoog (achtervoeten vrij, 32-38 mm), rustig 14 fps; maar de voorvoeten slepen in de sim (voorzwaai maar 12 mm door de -75° kniegrens), ca. 7 cm/s; alleen voor de robot met verlengde nek' },
  // Gang 4e (2026-12-10): Gang 1e (diagonale paren, verlengde nek, krabhouding) met veel meer schouderbeweging voor obstakels en oneffen terrein: schouderzwaai 31° voor en
  // 36° achter (1e: 22° en 20°), pas 79 mm, lichaam 133 mm, achtervoeten 28 mm omhoog, voorvoeten 11 mm (de voorknie zit op -74,3 van de -75 grens), steun 61 %.
  // Getraind met dev-tools/gang1e_train.py --strikt --4e (straf onder 32° zwaai, werelden met steentjes en drempels). Alleen voor de robot met verlengde nek. Nog niet op de robot getest.
  { key: 'gang4e', name: 'Gang 4e (verlengde nek, grote schouderzwaai)', frames: 16, order: { LV: 0, RA: .1, RV: .5, LA: .6 }, duty: .61, H: 133, HF: 132, xcF: 13, xcR: -16, stride: 79, lift: 11, liftR: 28, kFront: -1, kRear: 1, cycleSeconds: .625, fps: 25.6,
    summary: 'Gang 1e met grotere schouderzwaai (31° voor, 36° achter; 1e: 22° en 20°) voor obstakels en oneffen terrein; sim met verschoven zwaartepunt ca. 18,6 cm/s (1e: 13), 10/10 over 10 mm en 6/10 over 20 mm (1e: 5/10 en 1/10); alleen voor de robot met verlengde nek' },
  // Gang 3 achterom (Joren, 2026-12-07): exact Gang 3, maar in omgekeerde tijdsrichting (reverse), omdat Gang 3 op de echte robot achteruit loopt. Nog niet getest op de robot.
  { key: 'gang3r', name: 'Gang 3 achterom (krachtschouder omgekeerd)', frames: 16, order: GANG_DIAGONAAL, duty: .55, H: 140, xcF: 20, xcR: -20, stride: 58, lift: 17, kFront: -1, kRear: 1, cycleSeconds: 1, fps: 16, reverse: true,
    summary: 'Gang 3 met omgekeerde tijdsrichting: zelfde houding, hoeken en tempo, maar de voeten bewegen de andere kant op (vooruit als Gang 3 achteruit loopt)' },
  // Gang X1 (extreem, 2026-12-07, op verzoek van het team): lager lichaam (116 mm), pas 108 mm, voeten 34 mm omhoog met actieve knie (voor-onderbenen naar voor,
  // kFront +1, zoals Gang 7b; knie tot ~116° van de 120° grens). Alleen numeriek gecontroleerd (frame_checks), NIET in de sim op balans getest. Rustig tempo (0,8 s).
  { key: 'gangX1', name: 'Gang X1 (extreem laag, hoog tillen)', frames: 16, order: { LV: 0, RA: .08, RV: .5, LA: .58 }, duty: .65, H: 116, xcF: 32, xcR: -40, stride: 108, lift: 34, kFront: 1, kRear: 1, cycleSeconds: .8, fps: 20,
    summary: 'extreme gang: laag (116 mm), pas 108 mm, voeten 34 mm omhoog met actieve knieën; balans niet gesimuleerd, eerst op de standaard en daarna voorzichtig op de vloer' },
  // Gang X2a/X2b (2026-12-07): krabhouding (kFront -1: voorpoten naar voren gehoekt, voor-onderbenen/knieën naar binnen, kRear +1) op hetzelfde tempo als X1
  // (0,8 s, 20 fps). Voorknie blijft binnen de -75° grens (het knelpunt van de krab: lager of grotere pas kan niet zonder die grens te raken). Niet in een echte test.
  { key: 'gangX2a', name: 'Gang X2a (krab extreem laag, voeten vooruit)', frames: 16, order: { LV: 0, RA: .08, RV: .5, LA: .58 }, duty: .65, H: 126, xcF: 60, xcR: -45, stride: 40, lift: 16, liftR: 32, kFront: -1, kRear: 1, cycleSeconds: .8, fps: 20,
    summary: 'krab: laag (126 mm), voorvoeten ver vooruit (60 mm voor de schouder), knieën naar binnen, voorvoet 16 mm en achtervoet 32 mm omhoog; korte pas door de -75° kniegrens' },
  { key: 'gangX2b', name: 'Gang X2b (krab grote pas)', frames: 16, order: { LV: 0, RA: .08, RV: .5, LA: .58 }, duty: .65, H: 132, xcF: 35, xcR: -40, stride: 68, lift: 14, liftR: 32, kFront: -1, kRear: 1, cycleSeconds: .8, fps: 20,
    summary: 'krab: lager (132 mm), voeten vooruit, grote pas (68 mm) met schouders, knieën naar binnen, voorvoet 14 mm en achtervoet 32 mm omhoog' },
  { key: 'gang_AT_AT', name: 'gang_AT_AT', frames: 32, order: GANG_GOLF, duty: .82, H: 129, xcF: 10, xcR: -30, stride: 61, lift: 30, kFront: 1, kRear: 1, cycleSeconds: 1.5, fps: 21.33,
    summary: 'AT-AT-stap: traag, één poot tegelijk (achter dan voor, zelfde kant), vlak lichaam, voeten 30 mm op, voorknieën naar voor; sim ~4,5 cm/s, 8/10 over 10 mm, 2/10 over 20 mm' },
  { key: 'gang_AT_AT_krab', name: 'gang_AT_AT (krab)', frames: 32, order: GANG_GOLF, duty: .82, H: 138, xcF: 3, xcR: -9, stride: 58, lift: 16, kFront: -1, kRear: 1, cycleSeconds: 1.375, fps: 23.27,
    summary: 'AT-AT-stap in de bekende krabhouding (voorknie naar binnen): lagere stap (16 mm), vloeiendst (max. 18° per frame); sim ~4,9 cm/s, 5/10 over 10 mm' },
];

/** Bouwt een ingebouwde gang (conv 'robot', zonder klemmen: elke hoek valt binnen GANG_BOUNDS, anders een fout). */
export function builtinGaitVariant(spec) {
  const n = spec.frames, keyframes = [], half = spec.stride / 2, smooth = u => (1 - Math.cos(Math.PI * u)) / 2;
  const foot = (front, phase, leg) => {   // steun: voet op de grondlijn, lineair naar achter; zwaai: cosinusboog omhoog en naar voor
    const xc = leg === 'RV' && spec.xcRV != null ? spec.xcRV : front ? spec.xcF : spec.xcR;   // xcRV (optioneel): eigen voetbaan-midden voor de rechtervoorpoot
    const hh = front && spec.HF != null ? spec.HF : spec.H;   // HF (optioneel): eigen schouderhoogte voor de voorpoten (neus omlaag als < H)
    if (phase < spec.duty) return { x: xc + half - spec.stride * phase / spec.duty, y: -hh };
    const u = (phase - spec.duty) / (1 - spec.duty);
    // liftR (optioneel): aparte zwaaihoogte voor de achterpoten; liftRV (optioneel): aparte zwaaihoogte voor alleen de rechtervoorpoot
    const lift = leg === 'RV' && spec.liftRV != null ? spec.liftRV : front ? spec.lift : (spec.liftR ?? spec.lift);
    return { x: xc - half + spec.stride * smooth(u), y: -hh + lift * Math.sin(Math.PI * u) };
  };
  const swing = { front: [1e9, -1e9], back: [1e9, -1e9] };
  for (let i = 0; i < n; i++) {
    const angles = {};
    for (const [leg, [side, front]] of Object.entries(GANG_LEGS)) {
      const f = foot(front, (((i / n - spec.order[leg]) % 1) + 1) % 1, leg), r = footToRobot(f.x, f.y, front ? spec.kFront : spec.kRear);
      if (!r) throw new Error(`${spec.name}: voet buiten bereik (frame ${i + 1}, ${leg}).`);
      for (const [joint, value] of [[`${side}-shoulder-joint`, r.s], [`${side}-knee-joint`, r.k]]) {
        const [lo, hi] = GANG_BOUNDS(joint);
        if (value < lo || value > hi) throw new Error(`${spec.name}: ${joint} ${round(value, 1)}° buiten ${lo}..${hi} (frame ${i + 1}).`);
        angles[joint] = round(value, 1);
      }
      const range = swing[front ? 'front' : 'back'], shoulder = angles[`${side}-shoulder-joint`];
      range[0] = Math.min(range[0], shoulder); range[1] = Math.max(range[1], shoulder);
    }
    keyframes.push({ phase: round(i / n * 100, 2), angles });
  }
  // reverse (optioneel): dezelfde beweging in omgekeerde tijdsrichting (stand 1 blijft stand 1, daarna n-1, n-2, ...): de robot loopt de andere kant op
  if (spec.reverse) { const orig = keyframes.map(k => k.angles); keyframes.forEach((k, i) => { k.angles = orig[(n - i) % n]; }); }
  const limits = Object.fromEntries(GAIT_JOINTS.map(joint => [joint, GANG_BOUNDS(joint)]));
  const swingFront = round(swing.front[1] - swing.front[0], 0), swingBack = round(swing.back[1] - swing.back[0], 0);
  const note = `${spec.name}: ${spec.summary}. Pas ${spec.stride} mm, zwaaihoogte ${spec.lift} mm, schouderzwaai ${swingFront}° voor en ${swingBack}° achter (totaal), `
    + `lichaamshoogte ${spec.H} mm, aanbevolen ${spec.fps} frames/s (${n} frames, cyclus ${spec.cycleSeconds} s). Niet getest op een echte robot.`;
  return { name: spec.name, conv: 'robot', cycleSeconds: spec.cycleSeconds, keyframes, limits, tegenfase: { enabled: false, diagonal: 'A' },
    source: `Ingebouwd, robothoeken (team-nul), IK met bovenpoot ${UPPER_MM} mm, onderbeen ${LOWER_MM} mm, geen klemmen. Niet getest op een echte robot.`, _note: note };
}

// ---- Tabblad ------------------------------------------------------------------------------------------------------

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function initGait(root, { twin, robot, getModel, showPose }) {
  let variants = [newVariant('variant 1')];
  let active = 0;
  let setName = '';
  let dirty = false;
  let live = 0;            // loopt "Live op robot" (teller zodat een oude lus stopt)
  const settings = { frames: 16, jump: 25, speed: 1, fps: 4 };
  const weights = new Map();   // variant -> { on, weight }

  function newVariant(name) { return { name, keyframes: [], tegenfase: { enabled: false, diagonal: 'A' } }; }
  const variant = () => variants[active];
  const twinLimits = () => twin.limits();
  const limitsOf = item => (hasOwnLimits(item) ? htmlLimits(item) : twin.limits());   // grenzen in de conventie van de variant
  const limits = () => limitsOf(variant());
  /** Pose van de variant -> 3D-robot (HTML-conventie omgezet, geklemd op de limieten van de 3D-robot). Alleen voor de preview. */
  const toTwin = (frame, item = variant()) => poseToTwin(item, frame, twinLimits()).pose;
  /** Naar de echte robot: HTML-varianten gaan door de vertaaltabel en de klem; 3D-robot-varianten door het motorplan (Motoren). */
  function sendToRobot(item, frame) {
    if (isRobot(item)) return robot.sendPose(frame, { direct: true });   // al robothoeken (team-nul): geen vertaling
    if (!isHtml(item)) return robot.sendPose(frame);
    robot.sendPose(Object.fromEntries(GAIT_JOINTS.map(joint => [joint, vertaling.toRobot(joint, frame[joint], twinLimits()).value])), { direct: true });
  }
  const mark = () => { dirty = true; saveButton.textContent = 'Opslaan ●'; };
  const sampled = () => (variant().keyframes.length ? sampleVariant(variant(), settings.frames, limits()) : []);

  // --- bouwstenen
  const mkButton = (label, action, props = {}) => h('button', { type: 'button', onclick: action, ...props }, label);
  const variantList = h('ul', { class: 'saved gm-variants', 'aria-label': 'Varianten' });
  const combineBox = h('div');
  const tableBox = h('div', { class: 'gm-tablewrap' });
  const chartBox = h('div', { class: 'gm-charts' });
  const warnBox = h('p', { class: 'note', role: 'status' });
  const clipBox = h('p', { class: 'note', role: 'status' });
  const tegen = h('input', { type: 'checkbox' });
  const diagonal = h('select', { 'aria-label': 'Opgenomen diagonaal' },
    h('option', { value: 'A', text: 'A: linksvoor + rechtsachter' }), h('option', { value: 'B', text: 'B: rechtsvoor + linksachter' }));
  const liveButton = h('button', { type: 'button', 'aria-pressed': 'false', onclick: toggleLiveRead,
    title: 'De servo\'s worden slap: beweeg de poten met de hand, de 3D-robot doet mee' }, 'Live meelezen');
  const free = h('input', { type: 'checkbox', id: 'gaitFree' });
  const scrub = h('input', { type: 'range', min: 0, max: 100, step: 1, value: 0, 'aria-label': 'Fase in de cyclus' });
  const scrubLabel = h('b', { text: '0%' });
  const setNameInput = h('input', { type: 'text', maxlength: 60, placeholder: 'bv. spinnengang-1', 'aria-label': 'Naam van de gang-set' });
  setNameInput.addEventListener('input', () => { setName = setNameInput.value; });
  const saveButton = mkButton('Opslaan', save, { class: 'primary' });
  const savedList = h('ul', { class: 'saved' });
  const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
  const playTwin = mkButton('▶ Op 3D-robot', playOnTwin, { class: 'primary' });
  const info = h('p', { class: 'note', role: 'status' });

  function number(label, key, min, max, step, onChange = () => {}) {
    const input = h('input', { type: 'number', min, max, step, value: settings[key], 'aria-label': label });
    input.addEventListener('change', () => {
      const value = Number(input.value);
      if (Number.isFinite(value) && value >= min && value <= max) { settings[key] = value; onChange(); } else input.value = settings[key];
    });
    return h('label', { class: 'gm-field' }, label, input);
  }

  tegen.addEventListener('change', () => {
    const v = variant();
    if (!tegen.checked && v.tegenfase.enabled) {   // de andere diagonaal krijgt de afgeleide waarden als echte hoeken
      const curves = curvePoints(v);
      for (const key of v.keyframes) for (const joint of GAIT_JOINTS) {
        if (!curves[joint]) key.angles[joint] = round(curveAt(curves[partner(joint)], key.phase / 100 + .5), 1);
      }
    }
    v.tegenfase.enabled = tegen.checked;
    mark(); render();
  });
  diagonal.addEventListener('change', () => { variant().tegenfase.diagonal = diagonal.value; mark(); render(); });
  scrub.addEventListener('input', () => {
    scrubLabel.textContent = `${scrub.value}%`;
    if (!variant().keyframes.length) return;
    twin.stop();
    const pose = poseAt(variant(), curvePoints(variant()), Number(scrub.value) / 100, limits());
    twin.setPose(toTwin(pose));
    showPose(twin.pose());
  });

  // --- varianten
  function renderVariants() {
    clear(variantList, variants.map((item, index) => h('li', { class: index === active ? 'current' : '' },
      h('label', { class: 'check' }, h('input', { type: 'radio', name: 'gaitVariant', checked: index === active, onchange: () => { active = index; render(); } }),
        h('span', { text: item.name }), h('small', { class: 'note', text: ` ${item.keyframes.length} stand${item.keyframes.length === 1 ? '' : 'en'}${isHtml(item) ? ' · HTML-conventie' : isRobot(item) ? ' · robothoeken (team-nul)' : ''}` })))));
    clear(combineBox, variants.map(item => {
      const entry = weights.get(item) || { on: false, weight: 1 };
      weights.set(item, entry);
      const box = h('input', { type: 'checkbox', checked: entry.on, 'aria-label': `Combineer ${item.name}` });
      const range = h('input', { type: 'range', min: 0, max: 100, step: 5, value: entry.weight * 100, 'aria-label': `Gewicht ${item.name}` });
      const out = h('b', { text: `${Math.round(entry.weight * 100)}%` });
      box.addEventListener('change', () => { entry.on = box.checked; });
      range.addEventListener('input', () => { entry.weight = Number(range.value) / 100; out.textContent = `${range.value}%`; });
      return h('div', { class: 'gm-weight' }, h('label', { class: 'check' }, box, item.name), range, out);
    }));
  }

  function addVariant(item) { variants.push(item); active = variants.length - 1; mark(); render(); }
  function rename() {
    const value = prompt('Nieuwe naam van de variant:', variant().name);
    if (value && value.trim()) { variant().name = value.trim().slice(0, 60); mark(); render(); }
  }
  function duplicate() { addVariant({ ...structuredClone(variant()), name: `${variant().name} (kopie)`.slice(0, 60) }); }
  function removeVariant() {
    if (variants.length === 1) return toast('Er moet minstens één variant blijven.', true);
    if (!confirm(`Variant "${variant().name}" verwijderen?`)) return;
    weights.delete(variant());
    variants.splice(active, 1);
    active = Math.max(0, active - 1);
    mark(); render();
  }
  function combine() {
    try {
      const items = variants.filter(item => weights.get(item)?.on).map(item => ({ variant: item, weight: weights.get(item).weight }));
      if (new Set(items.map(item => item.variant.conv || '3d')).size > 1) throw new Error('Combineer geen varianten met verschillende hoekconventie (HTML, robothoeken en 3D-robot).');
      const made = combineVariants(items, settings.frames, limitsOf(items[0]?.variant));
      addVariant(made);
      toast(`Variant "gecombineerd" gemaakt uit ${items.length} varianten (${settings.frames} frames).`);
    } catch (error) {
      toast(error.message, true);
    }
  }

  // --- keyframes
  // De stand van de 3D-robot, omgezet naar de conventie van de actieve variant (bij HTML-varianten: links tegengesteld teken).
  const pose = () => poseFromTwin(variant(), Object.fromEntries(GAIT_JOINTS.map(joint => [joint, round(twin.pose()[joint] ?? 0, 1)])));
  function addKeyframe() {
    const v = variant();
    if (v.keyframes.length >= 60) return toast('Een variant heeft hoogstens 60 standen.', true);
    // Voorstel voor de fase: gelijkmatig verdeeld over de cyclus.
    const phases = v.keyframes.map(key => key.phase);
    const phase = phases.length ? round(Math.min(99, Math.max(...phases) + 100 / (phases.length + 1)), 1) : 0;
    v.keyframes.push({ phase, angles: pose() });
    mark(); render();
    toast(`Stand toegevoegd op ${phase}%. Pas de fase in de tabel aan als dat nodig is.`);
  }
  const sortKeys = () => { variant().keyframes.sort((a, b) => a.phase - b.phase); mark(); render(); };

  function renderTable() {
    const v = variant(), joints = recordedJoints(v), range = hasOwnLimits(v) ? 360 : 180;
    if (!v.keyframes.length) return clear(tableBox, h('p', { class: 'note', text: 'Nog geen standen. Zet de robot (of de schuiven bij Besturen) in een stand en klik op "Neem huidige stand".' }));
    const head = h('tr', null, h('th', { text: 'Fase %' }), joints.map(joint => h('th', { text: shortName(joint), title: JOINT_NAMES[joint] })), h('th'));
    const rows = v.keyframes.map((key, index) => {
      const cell = (value, onChange, min, max, label) => {
        const input = h('input', { type: 'number', min, max, step: .5, value, 'aria-label': label });
        input.addEventListener('change', () => {
          const n = Number(input.value);
          if (Number.isFinite(n) && n >= min && n <= max) { onChange(n); mark(); render(); } else input.value = value;
        });
        return h('td', null, input);
      };
      const act = (label, title, action) => h('button', { type: 'button', title, 'aria-label': `${title}, stand ${index + 1}`, onclick: action }, label);
      return h('tr', null,
        cell(key.phase, n => { key.phase = Math.min(99.99, n); }, 0, 99.99, `Fase van stand ${index + 1} (%)`),
        joints.map(joint => cell(key.angles[joint], n => { key.angles[joint] = n; }, -range, range,`${JOINT_NAMES[joint]}, stand ${index + 1} (graden)`)),
        h('td', { class: 'gm-acts' },
          act('👁', 'Toon op de 3D-robot', () => { twin.stop(); twin.setPose(toTwin(key.angles)); showPose(twin.pose()); }),
          act('⟳', 'Vervang door de huidige stand', () => { key.angles = pose(); mark(); render(); }),
          act('✕', 'Verwijder', () => { v.keyframes.splice(index, 1); mark(); render(); })));
    });
    clear(tableBox, h('table', { class: 'gm-table' }, h('thead', null, head), h('tbody', null, rows)));
  }

  // --- grafiek per gewricht
  function renderCharts(frames, jumps) {
    const v = variant();
    if (!v.keyframes.length) return clear(chartBox);
    const curves = curvePoints(v), lim = limits(), jumpJoints = new Set(jumps.map(jump => jump.joint));
    clear(chartBox, GAIT_JOINTS.map(joint => {
      const [lo, hi] = lim[joint] || [-90, 90], W = 150, H = 56;
      const x = phase => 4 + phase * (W - 8), y = value => 4 + (hi - value) / Math.max(1, hi - lo) * (H - 8);
      const own = curves[joint], source = own || curves[partner(joint)] || [];
      const path = Array.from({ length: 81 }, (_, i) => {
        const phase = i / 80;
        const value = clampJoint(lim, joint, own ? curveAt(own, phase) : curveAt(source, phase + .5));
        return `${x(phase).toFixed(1)},${y(value).toFixed(1)}`;
      }).join(' ');
      const dots = (own || []).map(point => svg('circle', { cx: x(point.t), cy: y(clampJoint(lim, joint, point.v)), r: 3, class: 'gm-dot' }));
      const frameDots = frames.map((frame, i) => svg('circle', { cx: x(i / frames.length), cy: y(frame[joint]), r: 1.4, class: 'gm-frame' }));
      return h('figure', { class: 'gm-chart' + (jumpJoints.has(joint) ? ' warn' : '') },
        svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Verloop van ${JOINT_NAMES[joint]}` },
          svg('line', { x1: 4, x2: W - 4, y1: y(0), y2: y(0), class: 'gm-zero' }),
          svg('polyline', { points: path, class: 'gm-line' + (own ? '' : ' derived') }), frameDots, dots),
        h('figcaption', { text: `${shortName(joint)}${own ? '' : ' (tegenfase)'}` }));
    }));
  }

  function renderWarnings(frames, jumps) {
    if (!frames.length) { warnBox.textContent = ''; warnBox.className = 'note'; return; }
    if (!jumps.length) { warnBox.textContent = `Geen sprongen boven ${settings.jump}° tussen twee frames (${frames.length} frames).`; warnBox.className = 'note'; return; }
    warnBox.className = 'note error-text';
    warnBox.textContent = `Let op, sprong boven ${settings.jump}° tussen twee frames: ` + jumps.map(j => `${shortName(j.joint)} ${j.delta}° (bij frame ${j.frame + 1}→${(j.frame + 1) % frames.length + 1})`).join('; ')
      + '. Meer frames, een extra stand of een andere fase maakt het vloeiender.';
  }

  function render() {
    tegen.checked = variant().tegenfase.enabled;
    diagonal.value = variant().tegenfase.diagonal;
    diagonal.disabled = !tegen.checked;
    setNameInput.value = setName;
    renderVariants();
    renderTable();
    const frames = sampled(), jumps = frames.length ? findJumps(frames, settings.jump) : [];
    renderCharts(frames, jumps);
    renderWarnings(frames, jumps);
    renderClip(frames);
  }

  /** Meldt per gewricht wat de klem afkapt (robot) en wat de 3D-preview afwijkt (limieten van de 3D-robot). Alleen HTML-varianten. */
  function renderClip(frames) {
    const item = variant();
    if (!hasOwnLimits(item) || !frames.length) { clipBox.textContent = ''; clipBox.className = 'note'; return; }
    const robotClip = new Set(), previewClip = new Set();
    for (const frame of frames) {
      if (!isRobot(item)) for (const joint of GAIT_JOINTS) if (vertaling.toRobot(joint, frame[joint], twinLimits()).clipped) robotClip.add(shortName(joint));
      for (const joint of poseToTwin(item, frame, twinLimits()).clipped) previewClip.add(shortName(joint));
    }
    const parts = [];
    if (robotClip.size) parts.push(`Robot: de klem kapt hoeken af bij ${[...robotClip].join(', ')} (firmwaregrenzen, bytebereik${vertaling.twinClamp ? ' en limieten van de 3D-robot' : ''}); de beweging op de robot wijkt dan af.`);
    if (previewClip.size) parts.push(`3D-preview: buiten de limieten van het gekozen 3D-model bij ${[...previewClip].join(', ')}; de preview is daar geklemd en toont dus niet precies wat de robot krijgt.`);
    if (isRobot(item) && item._note) parts.unshift(item._note);
    clipBox.className = parts.length ? 'note error-text' : 'note';
    clipBox.textContent = parts.length ? parts.join(' ') : (isRobot(item) ? 'Robothoeken (team-nul): geen vertaling meer; alle hoeken blijven binnen de grenzen van de robot en de 3D-preview.' : 'HTML-variant: alle hoeken blijven binnen de grenzen van de robot en de 3D-preview.');
  }

  // --- de echte robot lezen (zelfde acties als het tabblad Bewegingen); servo's worden slap, dus eerst het vinkje
  function gate(what) {
    if (!robot.connected) { toast(`Verbind eerst de robot (of kies Test) om ${what}.`, true); return false; }
    if (!free.checked) { toast('Vink eerst aan: "Robot staat vrij van de grond / op een standaard".', true); free.focus(); return false; }
    return true;
  }
  async function readOnce() {
    if (!gate('de poten te lezen')) return;
    try { await robot.readOnce(); toast('Poten gelezen: de 3D-robot staat nu zoals de echte.'); } catch (error) { toast(error.message, true); }
  }
  async function toggleLiveRead() {
    try {
      if (robot.mirroring) {
        await robot.stopReading();
        liveButton.setAttribute('aria-pressed', 'false');
        toast('Live meelezen gestopt: de servo\'s houden deze houding vast.');
      } else {
        if (!gate('live mee te lezen')) return;
        await robot.readLive();
        liveButton.setAttribute('aria-pressed', 'true');
        toast('Beweeg de poten met de hand; klik "Neem huidige stand" bij elke stand die je wilt bewaren.');
      }
    } catch (error) { toast(error.message, true); }
  }

  // --- afspelen
  function playable(needFrames = 2) {
    const frames = sampled();
    if (variant().keyframes.length < 2 || frames.length < needFrames) { toast('Maak eerst minstens twee standen.', true); return null; }
    return frames;
  }
  function robotGate(frames, what) {
    if (!gate(what)) return false;
    if (isHtml(variant()) && !vertaling.confirmed
      && !confirm('⚠️ De vertaling naar robothoeken (teken en nulpunt) is nog niet bevestigd op de robot. Een verkeerd teken of nulpunt kan de poten tegen het lijf of tegen elkaar duwen. Robot vrij van de grond en vastgehouden? Toch doorgaan?')) return false;
    const jumps = findJumps(frames, settings.jump);
    return !jumps.length || confirm(`Er zijn sprongen boven ${settings.jump}° tussen frames (${jumps.map(j => shortName(j.joint)).join(', ')}). Toch doorgaan?`);
  }

  function playOnTwin() {
    const frames = playable();
    if (!frames) return;
    stopLive();
    const cycle = variant().cycleSeconds || 2;   // een cyclus duurt 2 s bij snelheid x1, of de totale duur van een import
    const seconds = cycle / settings.speed / frames.length;
    twin.play({ segments: frames.map(frame => [seconds, toTwin(frame)]), loop_from: 0, ease: false }, { onPose: showPose });  // alleen de 3D-robot, niet de echte
    info.textContent = `Speelt "${variant().name}" in een lus op de 3D-robot (cyclus ${(cycle / settings.speed).toFixed(1)} s). Stop met de rode knop.`;
  }

  async function playLive() {
    const frames = playable();
    if (!frames || !robotGate(frames, 'live te spelen')) return;
    if (robot.mirroring) await robot.stopReading();
    twin.stop();
    const id = ++live, interval = 1000 / settings.fps, item = variant();
    info.textContent = `Live op robot: ${settings.fps} frames/s, ${frames.length} frames per cyclus, lus tot Stop.${settings.fps > 20 ? ' Boven ~20 frames/s kan Bluetooth frames overslaan [niet gemeten].' : ''}`;
    let i = 0;
    while (id === live && robot.connected) {
      const frame = frames[i++ % frames.length];
      twin.setPose(toTwin(frame, item));
      showPose(twin.pose());
      sendToRobot(item, frame);    // de bestaande I-streaming van de robot-laag (hoogstens ~30 pakketten per seconde), HTML-hoeken via de vertaling + klem
      await sleep(interval);
    }
    if (id === live) { live = 0; info.textContent = 'Live afspelen gestopt (verbinding weg).'; }
  }
  function stopLive() { live++; }

  async function uploadSkill() {
    const frames = playable();
    if (!frames || !robotGate(frames, 'de skill te uploaden')) return;
    try {
      const hz = Math.min(30, settings.fps);
      const item = variant();
      const toServo = isRobot(item) ? (joint, value) => Math.max(-125, Math.min(125, Math.round(value)))   // robothoeken: direct
        : isHtml(item) ? (joint, value) => vertaling.toRobot(joint, value, twinLimits()).value : robot.toServo;   // HTML: vertaling + klem
      const data = buildSkill(frames, robot.layout, toServo, hz);
      if (robot.mirroring) await robot.stopReading();
      stopLive(); twin.stop();
      await robot.link.uploadSkill(data, `Gang-maker · ${variant().name}`, 'Gang-maker');
      toast(`Skill geüpload (${data.length + 2} bytes, ${frames.length} frames). Klik nu "Speel skill af (T)".`);
      info.textContent = 'Skill staat in de robot. Speel af met "Speel skill af (T)"; Stop of een ander commando stopt hem.';
    } catch (error) { toast(error.message, true); }
  }
  async function playSkillT() {
    if (!gate('de skill af te spelen')) return;
    try { stopLive(); twin.stop(); await robot.command('T'); toast('Commando T gestuurd: de laatst geüploade skill.'); } catch (error) { toast(error.message, true); }
  }

  /** Rode Stop: stopt de eigen lussen, wacht tot geen pose meer in de rij staat en vraagt de robot om balans (kbalance). */
  async function stopAll() {
    stopLive(); twin.stop();
    info.textContent = 'Gestopt.';
    if (!robot.connected) return;
    await sleep(120);
    try { await robot.link.stop(); toast('Stop: de robot krijgt de balanshouding.'); } catch (error) { toast(error.message, true); }
  }
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !root.closest('[role=tabpanel]')?.hidden) stopAll(); });

  // --- opslaan, laden, export, import
  const document_ = () => ({ format: 'bittle-gait', version: 1, name: setName, model: getModel(), settings: { ...settings }, variants, vertaling: vertaling.toJSON() });
  async function save() {
    setName = setNameInput.value.trim();
    if (!setName) { setNameInput.focus(); return toast('Geef de gang-set eerst een naam.', true); }
    try {
      const saved = await api(`/api/gaits/${encodeURIComponent(setName)}`, 'PUT', document_());
      dirty = false; saveButton.textContent = 'Opslaan';
      toast(`Gang-set "${saved.name}" opgeslagen.`);
      refresh();
    } catch (error) { toast(error.message, true); }
  }
  function load(data, name) {
    if (!Array.isArray(data?.variants) || !data.variants.length) throw new Error('Geen geldig gang-bestand: er zijn geen varianten.');
    variants = data.variants.slice(0, 20).map(cleanVariant);
    if (data.vertaling) vertaling.load({ ...data.vertaling, confirmed: false });   // uit een bestand: altijd opnieuw bevestigen
    for (const key of ['frames', 'jump']) if (Number.isFinite(data.settings?.[key])) settings[key] = data.settings[key];
    settings.frames = Math.min(40, Math.max(8, Math.round(settings.frames)));
    active = 0; weights.clear(); setName = name ?? data.name ?? '';
    renderSettings(); render();
  }
  async function open(name) {
    if (dirty && !confirm('Niet opgeslagen wijzigingen weggooien en een andere gang-set openen?')) return;
    try {
      const data = await api(`/api/gaits/${encodeURIComponent(name)}`);
      load(data, data.name); dirty = false; saveButton.textContent = 'Opslaan';
      if (data.model !== getModel()) toast(`Let op: deze gang is gemaakt voor het model "${data.model}".`);
    } catch (error) { toast(error.message, true); }
  }
  async function remove(name) {
    if (!confirm(`Gang-set "${name}" verwijderen?`)) return;
    try { await api(`/api/gaits/${encodeURIComponent(name)}`, 'DELETE'); refresh(); } catch (error) { toast(error.message, true); }
  }
  async function refresh() {
    try {
      const sets = await api('/api/gaits');
      clear(savedList, sets.length ? sets.map(item => h('li', null,
        h('span', null, item.name, h('small', { text: `${item.variants} variant${item.variants === 1 ? '' : 'en'} · ${item.model}` })),
        h('span', { class: 'row' }, mkButton('Openen', () => open(item.name)),
          mkButton('✕', () => remove(item.name), { class: 'danger', 'aria-label': `Verwijder ${item.name}` }))))
        : h('li', { class: 'note', text: 'Nog geen bewaarde gang-sets.' }));
    } catch (error) { clear(savedList, h('li', { class: 'error-text', text: error.message })); }
  }
  function download() {
    const blob = new Blob([JSON.stringify(document_(), null, 1)], { type: 'application/json' });
    const link = h('a', { href: URL.createObjectURL(blob), download: `${setName || 'gang'}.json` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try { load(JSON.parse(await file.text()), file.name.replace(/\.json$/i, '')); mark(); toast('Gang-bestand geladen.'); } catch (error) { toast(`Importeren lukt niet: ${error.message}`, true); }
  });

  // --- importeren uit de HTML-tool (dev-tools/poten-keyframes.html)
  const kfInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
  const pasteBox = h('textarea', { rows: 3, class: 'rt-note', placeholder: 'Of plak hier de JSON uit de Poten-keyframes-tool (knop Kopieer) en klik "Importeer geplakte JSON".', 'aria-label': 'Geplakte Poten-keyframes JSON' });
  function addImported(made) {
    if (variants.length >= 20) return toast('Hoogstens 20 varianten.', true);
    addVariant(made);
    info.textContent = `Variant "${made.name}": ${made.keyframes.length} standen, cyclus ${made.cycleSeconds ?? '?'} s, HTML-hoekconventie. Naar de robot gaat dit via de tabel "Vertaling naar robothoeken" hieronder${vertaling.confirmed ? '' : ' (nog niet bevestigd)'}.`;
    toast(`Variant "${made.name}" geïmporteerd.`);
  }
  function addGang2() {
    if (variants.length >= 20) return toast('Hoogstens 20 varianten.', true);
    const { variant: made } = gang2Variant();
    addVariant(made);
    info.textContent = `Variant "${made.name}": ${made.keyframes.length} standen, cyclus ${made.cycleSeconds} s, robothoeken (team-nul, 0 = poten gestrekt omlaag). Er gebeurt geen vertaling meer. ${made._note}`;
    toast(`Variant "${made.name}" toegevoegd.${made._note ? ' ' + made._note : ''}`, !!made._note);
  }
  function addBuiltin(spec) {   // Gang 3-6: exacte frames (settings.frames = aantal frames van de gang), robothoeken, geen vertaling
    if (variants.length >= 20) return toast('Hoogstens 20 varianten.', true);
    let made;
    try { made = builtinGaitVariant(spec); } catch (error) { return toast(error.message, true); }
    settings.frames = spec.frames;   // eerst zetten: addVariant tekent grafieken en sprongwaarschuwing met settings.frames
    addVariant(made);
    renderSettings();
    info.textContent = `${made._note} Voor vloeiend en snel: Upload als skill (K) en Speel af (T).`;
    toast(`Variant "${made.name}" toegevoegd (${spec.frames} frames).`);
  }
  function importText(text, name) {
    try { addImported(importKeyframes(JSON.parse(text), name)); } catch (error) { toast(`Importeren lukt niet: ${error.message}`, true); }
  }
  kfInput.addEventListener('change', async () => {
    const file = kfInput.files[0];
    kfInput.value = '';
    if (file) importText(await file.text(), file.name.replace(/\.json$/i, ''));
  });

  // --- vertaling naar robothoeken (HTML-hoek -> robothoek = teken x hoek + offset)
  const transBox = h('div');
  function renderTranslation() {
    const rows = TRANSLATION_JOINTS.map(joint => {
      const servo = SERVO_OF[joint], row = vertaling.get(joint), [lo, hi] = firmwareRange(servo);
      const signButton = h('button', { type: 'button', title: 'Teken omkeren', 'aria-label': `Teken van ${LEG_NAME[servo]}`, text: row.sign > 0 ? '+1' : '−1',
        onclick: () => vertaling.set(joint, { sign: -row.sign }) });
      const offset = h('input', { type: 'number', min: -180, max: 180, step: 1, value: row.offset, 'aria-label': `Offset van ${LEG_NAME[servo]} (graden)` });
      offset.addEventListener('change', () => vertaling.set(joint, { offset: offset.value }));
      return h('tr', null, h('th', { scope: 'row', text: `${servo} ${LEG_NAME[servo]}` }), h('td', null, signButton), h('td', null, offset),
        h('td', { text: `${row.offset}°` }), h('td', { text: `${lo}…${hi}` }));
    });
    const confirmedBox = h('input', { type: 'checkbox', checked: vertaling.confirmed });
    confirmedBox.addEventListener('change', () => { vertaling.confirmed = confirmedBox.checked; });
    const twinBox = h('input', { type: 'checkbox', checked: vertaling.twinClamp });
    twinBox.addEventListener('change', () => { vertaling.twinClamp = twinBox.checked; });
    clear(transBox,
      h('p', { class: vertaling.confirmed ? 'note' : 'warn-text', role: 'status',
        text: vertaling.confirmed ? '✓ Door een mens bevestigd op de robot (teken en nulpunt).' : '⚠️ Nog niet bevestigd op de robot: standaard is de identiteit (teken +1, offset 0). Doe eerst het tabblad Nulpunt, stap 6.' }),
      h('table', { class: 'layout-table' }, h('thead', null, h('tr', null, ['Servo en gewricht', 'Teken', 'Offset (°)', 'Robothoek bij HTML 0°', 'Klem (robothoek)'].map(text => h('th', { text })))), h('tbody', null, rows)),
      h('label', { class: 'check' }, confirmedBox, ' Teken en nulpunt zijn door een mens op de robot getest (bevestigd)'),
      h('label', { class: 'check' }, twinBox, ' Klem ook op de limieten van de 3D-robot (de strengste van de twee geldt)'),
      h('div', { class: 'row' }, mkButton('Terug naar identiteit', () => { if (confirm('Alle tekens op +1 en alle offsets op 0 zetten?')) vertaling.reset(); })));
  }
  vertaling.subscribe(() => { renderTranslation(); renderClip(sampled()); });
  renderTranslation();

  // --- servo's uit zonder beweging en gyro-balans (beide alleen na een klik en bevestiging)
  async function servosOff() {
    if (!robot.connected) return toast('Verbind eerst de robot (of kies Test).', true);
    if (!confirm('Servo\'s uit zonder beweging? Er gaan commando\'s d 8 t/m d 15 en d 0 naar de robot: hij zakt door. Houd hem vast of leg hem neer.')) return;
    try { stopLive(); twin.stop(); const sent = await servosOffQuiet(robot); toast(`${sent} commando's d <index> gestuurd. [ONBEKEND: of de firmware de spatie in "d 8" goed leest.]`); } catch (error) { toast(error.message, true); }
  }
  async function toggleGyro() {
    if (!robot.connected) return toast('Verbind eerst de robot (of kies Test).', true);
    if (!confirm('Gyro-balans omschakelen (commando g)? De firmware telt de gyro-correctie ook bij I-streaming op. De toestand is niet uit te lezen: test met de robot op tafel.')) return;
    try { await robot.command('g'); toast('Commando g gestuurd. De toestand (aan of uit) kun je niet uitlezen [ONBEKEND]; na een herstart staat hij weer aan.'); } catch (error) { toast(error.message, true); }
  }

  // --- instellingen (frames, drempel, snelheid)
  const settingsBox = h('div', { class: 'row' });
  function renderSettings() {
    clear(settingsBox,
      number('Frames (8-40)', 'frames', 8, 40, 1, () => { settings.frames = Math.round(settings.frames); render(); }),
      number('Sprongdrempel (°)', 'jump', 1, 90, 1, render));
  }
  renderSettings();
  const speedInput = h('input', { type: 'range', min: .25, max: 2, step: .25, value: 1, 'aria-label': 'Snelheid op de 3D-robot' });
  const speedOut = h('b', { text: '×1' });
  speedInput.addEventListener('input', () => {
    settings.speed = Number(speedInput.value); speedOut.textContent = `×${settings.speed}`;
    if (twin.playing && info.textContent.includes('3D-robot')) playOnTwin();
  });
  const fpsInput = h('input', { type: 'number', min: 1, max: 30, step: 1, value: settings.fps, 'aria-label': 'Frames per seconde voor live en skill' });
  fpsInput.addEventListener('change', () => {
    const value = Number(fpsInput.value);
    if (value >= 1 && value <= 30) { settings.fps = value; if (value > 20) toast('Boven ~20 frames/s kan Bluetooth frames overslaan [niet gemeten]. Voor vloeiend en snel: Upload als skill (K) en Speel af (T).'); } else fpsInput.value = settings.fps;
  });

  clear(root,
    h('h3', { text: 'Varianten' }),
    variantList,
    h('div', { class: 'row' }, mkButton('Nieuw', () => addVariant(newVariant(`variant ${variants.length + 1}`))), mkButton('Hernoemen', rename),
      mkButton('Dupliceren', duplicate), mkButton('Verwijderen', removeVariant, { class: 'danger' })),
    h('h3', { text: 'Importeren uit Poten-keyframes' }),
    h('div', { class: 'row' },
      mkButton('Importeer uit Poten-keyframes (JSON)', () => kfInput.click(), { class: 'primary', title: 'Bestand van de tool dev-tools/poten-keyframes.html (knop Download): wordt een nieuwe variant' }), kfInput,
      mkButton('Importeer geplakte JSON', () => { if (pasteBox.value.trim()) importText(pasteBox.value, 'geplakt'); else toast('Plak eerst de JSON in het veld.', true); }),
      mkButton('Voorbeeld F: Golf overlappend', () => addImported(rippleVariant()), { title: 'Ingebouwd: de 16 keyframes van voorbeeld F uit de Poten-keyframes-tool (standaardmaten)' }),
      mkButton('Gang 2 (team-nul)', addGang2, { title: 'Ingebouwd: dezelfde beweging als F, opgeslagen in robothoeken (team-nul), geklemd op de firmwaregrenzen; geen vertaling meer' }),
      ...GANG_SPECS.map(spec => mkButton(spec.name, () => addBuiltin(spec), { title: `Ingebouwd, robothoeken (team-nul), geen klemmen: ${spec.summary}` }))),
    ...GANG_SPECS.map(spec => h('p', { class: 'note', text: builtinGaitVariant(spec)._note })),
    h('p', { class: 'note', text: 'Tip: voor vloeiend en snel: Upload als skill (K) en Speel af (T): de robot speelt dan zelf af, zonder Bluetooth-vertraging.' }),
    pasteBox,
    h('p', { class: 'note', text: 'Een import wordt een nieuwe variant in de HTML-hoekconventie (0° = bovenpoot recht omlaag, onderbeen haaks naar voren; positief = voet naar voren). De fase volgt uit de duur van de keyframes. De 3D-preview rekent dit om naar de hoeken van de 3D-robot; naar de echte robot gaat het via de vertaaltabel.' }),
    h('h3', { text: 'Standen opnemen' }),
    h('label', { class: 'check', title: 'Je neemt de poten van één diagonaal op; de andere diagonaal loopt automatisch 50% later (draf)' }, tegen, 'Tegenfase: neem één diagonaal op'),
    diagonal,
    h('p', { class: 'note', text: 'Tegenfase: linksvoor en rechtsachter zijn diagonaal A, rechtsvoor en linksachter B. De andere diagonaal krijgt dezelfde hoeken 50% van de cyclus later. [ONBEKEND: of links en rechts op de echte robot met gelijke hoeken dezelfde beweging geven; controleer dit op de 3D-robot en de robot.]' }),
    h('div', { class: 'grid2' },
      mkButton('+ Neem huidige stand', addKeyframe, { class: 'primary', title: 'Neemt de stand van de schuiven (Besturen) of van de live uitgelezen robot' }),
      mkButton('Sorteer op fase', sortKeys),
      mkButton('Lees echte poten', readOnce, { title: 'Leest de hoeken van de echte poten één keer' }), liveButton),
    h('p', { class: 'note', text: 'Zet een stand met de schuiven (tabblad Besturen) of met "Live meelezen" (servo\'s slap, beweeg de poten met de hand) en neem hem op. Fase 0% tot 100% is één stap van de cyclus.' }),
    tableBox,
    h('h3', { text: 'Vloeiend maken' }),
    settingsBox,
    warnBox,
    clipBox,
    chartBox,
    h('div', { class: 'row' }, h('label', { class: 'check' }, 'Fase', scrub, scrubLabel)),
    h('p', { class: 'note', text: 'Lijn = gladde curve, grote stippen = jouw standen, kleine stippen = de frames die worden afgespeeld. Alle hoeken blijven binnen de limieten van de gewrichten.' }),
    h('h3', { text: 'Combineren' }),
    combineBox,
    mkButton('Combineer aangevinkte varianten', combine),
    h('p', { class: 'note', text: 'Gewogen gemiddelde na het op dezelfde cyclus brengen (zelfde aantal frames). Geeft een nieuwe variant "gecombineerd". Zet de varianten zelf op dezelfde fase-start, anders middel je verschoven bewegingen.' }),
    h('h3', { text: 'Vertaling naar robothoeken' }),
    h('p', { class: 'note', text: 'Voor varianten in de HTML-conventie: robothoek = teken × hoek + offset, per gewricht. Alles wat naar de robot gaat (live en K-upload) gaat eerst hierdoor en daarna door de klem op de grenzen (firmware: servo 8-9 tussen −200 en 80, servo 10-15 tussen −80 en 200; bron OpenCatEsp32 src, zie docs/nulpunt-en-gang.md). Varianten die je zelf met de schuiven opneemt (3D-conventie) gaan nog via het motorplan (tabblad Motoren). Het Studio-motorplan impliceert teken −1 voor alle gewrichten t.o.v. de HTML-hoek; dat is niet bevestigd op de robot.' }),
    transBox,
    h('h3', { text: 'Afspelen' }),
    h('label', { class: 'check gm-free' }, free, 'Robot staat vrij van de grond / op een standaard'),
    h('div', { class: 'row' }, playTwin, h('label', { class: 'check' }, 'Snelheid', speedInput, speedOut)),
    h('div', { class: 'row' }, mkButton('Live op robot (traag, max 30 frames/s)', playLive, { title: 'Stuurt de frames één voor één (I-pakketten) in een lus tot Stop' }),
      h('label', { class: 'check' }, fpsInput, 'frames/s')),
    h('div', { class: 'grid2' }, mkButton('Upload als skill (K)', uploadSkill), mkButton('Speel skill af (T)', playSkillT)),
    h('p', { class: 'note', text: 'K-formaat komt uit Bittle Studio, nog niet bevestigd op de echte robot; werkt het niet, gebruik Live op robot.' }),
    h('button', { type: 'button', class: 'gm-stop', onclick: stopAll, title: 'Stopt alles en vraagt de robot om de balanshouding (ook Esc)' }, '■ STOP'),
    h('div', { class: 'row' },
      mkButton('Servo\'s uit zonder beweging (d 8…15, d 0)', servosOff, { class: 'danger', title: 'Zet elke servo uit met "d <index>", zonder naar een firmwarehouding te bewegen. Syntax [ONBEKEND]' }),
      mkButton('Gyro-balans omschakelen (g)', toggleGyro, { title: 'Commando g wisselt de gyro-balans van de firmware; de toestand is niet uit te lezen' })),
    h('p', { class: 'note', text: 'De bestaande STOP stuurt kbalance en beweegt eerst naar een firmwarehouding (OpenCatEsp32 src, zie docs); bij een gewijzigde nulstand (Nulpunt) kan dat ongewenst bewegen. "Servo\'s uit zonder beweging" doet dat niet. Gyro-balans: standaard aan, ook bij I-streaming komt er een correctie bij; g wisselt hem, na een herstart staat hij weer aan, de toestand lezen kan niet [ONBEKEND]. Test dit met de robot op tafel.' }),
    info,
    h('h3', { text: 'Opslaan' }),
    h('div', { class: 'row' }, setNameInput, saveButton,
      mkButton('Export', download, { title: 'Download als JSON-bestand' }), mkButton('Import', () => fileInput.click()), fileInput),
    h('h3', { text: 'Bewaarde gang-sets' }), savedList);

  render();
  refresh();
  return { refresh };
}
