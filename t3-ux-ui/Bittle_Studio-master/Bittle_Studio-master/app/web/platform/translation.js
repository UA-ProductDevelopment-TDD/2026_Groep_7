// Vertaling van de hoeken van de HTML-tool (dev-tools/poten-keyframes.html) naar robothoeken, gedeeld door de tabs
// Gang-maker en Nulpunt. robothoek = teken x hoek + offset, per gewricht (servo 8-15). Standaard identiteit en NIET
// bevestigd op de robot. Bewaard in localStorage en in het export-bestand van de Gang-maker.
// Hoekconventie van de HTML-tool: 0 = bovenpoot recht omlaag, onderbeen haaks naar voren; positief = voet naar voren,
// links en rechts gelijk. De 3D-robot (URDF) heeft dezelfde nulstand (bovenpoot omlaag, onderbeen naar voren: nagerekend
// uit de URDF), maar draait links tegengesteld: zie TWIN_SIGN.

const KEY = 'bittle-platform.vertaling';

/** OpenCat-servo -> gewricht (zelfde indices als de HTML-tool en het standaard motorplan): LV8 RV9 RA10 LA11, knieen 12-15. */
export const SERVO_JOINT = {
  8: 'left-front-shoulder-joint', 9: 'right-front-shoulder-joint', 10: 'right-back-shoulder-joint', 11: 'left-back-shoulder-joint',
  12: 'left-front-knee-joint', 13: 'right-front-knee-joint', 14: 'right-back-knee-joint', 15: 'left-back-knee-joint',
};
export const TRANSLATION_JOINTS = Object.values(SERVO_JOINT);
export const SERVO_OF = Object.fromEntries(Object.entries(SERVO_JOINT).map(([servo, joint]) => [joint, Number(servo)]));
export const LEG_NAME = { 8: 'LV schouder', 9: 'RV schouder', 10: 'RA schouder', 11: 'LA schouder', 12: 'LV knie', 13: 'RV knie', 14: 'RA knie', 15: 'LA knie' };

/**
 * HTML-hoek -> hoek van de 3D-robot: links draait de URDF-as tegengesteld aan de HTML-conventie (de as van de linkerpoten
 * wijst naar -x, rechts naar +x; nagerekend uit bittle-headless.urdf), rechts is gelijk. Alleen de preview gebruikt dit.
 * De knie-nul van de URDF (onderbeen naar voren) is afgeleid uit het massamiddelpunt van het onderbeen; geen meting.
 */
export const TWIN_SIGN = joint => (String(joint).startsWith('left') ? -1 : 1);

/**
 * Team-nul: de nulstand van de echte robot (gekalibreerd 2026-11-30): bij robothoek 0 staan bovenpoot en onderbeen gestrekt recht omlaag.
 * De 3D-robot (URDF) heeft een andere nul: bij 0 staat het onderbeen haaks naar voren. Met "Nulstand: team-nul" aan rekenen we
 * tussen robothoek R (de waarde die naar de servo gaat) en de hoek t van de 3D-robot. Met u = TWIN_SIGN x t (HTML-conventie):
 *   schouder: R = -u  (R + = voet naar achter; = het oude gedrag: servo = teken van het motorplan x t, zo gemeten op de robot)
 *   knie:     R = u + 90  (u = -90 is gestrekt; R + = onderbeen naar voor, tegengesteld aan de 3D vóór deze aanpassing).
 * Dus t = -TWIN_SIGN x R (schouder) en t = TWIN_SIGN x (R - 90) (knie). De nek blijft ongewijzigd.
 */
const isKnee = joint => String(joint).includes('knee');
export const isLegJoint = joint => /shoulder|knee/.test(String(joint));
export const robotToTwin = (joint, robot) => (!isLegJoint(joint) ? robot : (isKnee(joint) ? TWIN_SIGN(joint) * (robot - 90) : -TWIN_SIGN(joint) * robot) + 0);
export const twinToRobot = (joint, twin) => (!isLegJoint(joint) ? twin : (isKnee(joint) ? TWIN_SIGN(joint) * twin + 90 : -TWIN_SIGN(joint) * twin) + 0);
/** HTML-hoek (conventie van de keyframe-tool) -> robothoek in team-nul (zelfde formule: schouder -u, knie u + 90). */
export const htmlToRobot = (joint, html) => (isKnee(joint) ? html + 90 : -html) + 0;

const NUL_KEY = 'bittle-platform.teamnul';
/** De instelling "Nulstand: team-nul" (standaard aan, bewaard in localStorage). */
export const teamNul = (() => {
  let on = true;
  const listeners = [];
  try { if (localStorage.getItem(NUL_KEY) === '0') on = false; } catch { /* privevenster */ }
  return {
    get on() { return on; },
    set(value) {
      on = !!value;
      try { localStorage.setItem(NUL_KEY, on ? '1' : '0'); } catch { /* privevenster */ }
      for (const fn of listeners) fn(on);
    },
    subscribe(fn) { listeners.push(fn); },
  };
})();

/**
 * Firmware-hoekgrenzen (stil geklemd, compile-time) van de Bittle: index 8-9 {-200, 80}, index 10-15 {-80, 200}, logische graden
 * t.o.v. de Petoi-nulstand. Bron: OpenCatEsp32 src, zie docs/nulpunt-en-gang.md. De I-bytes zijn bovendien -128..127 (hier +-125).
 */
export const firmwareRange = servo => {
  const [lo, hi] = servo <= 9 ? [-200, 80] : [-80, 200];
  return [Math.max(lo, -125), Math.min(hi, 125)];
};

const num = (value, fallback) => (value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback);

export function createVertaling() {
  const state = { rows: {}, confirmed: false, twinClamp: true };
  const listeners = [];
  const reset = () => { for (const joint of TRANSLATION_JOINTS) state.rows[joint] = { sign: 1, offset: 0 }; };
  reset();
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(api.toJSON())); } catch { /* privevenster */ } };
  const fire = () => { persist(); for (const fn of listeners) fn(); };
  const api = {
    /** {sign, offset} van een gewricht. */
    get: joint => state.rows[joint],
    set(joint, patch) {
      const row = state.rows[joint];
      if (!row) return;
      if (patch.sign !== undefined) row.sign = patch.sign < 0 ? -1 : 1;
      if (patch.offset !== undefined) row.offset = Math.max(-180, Math.min(180, Math.round(num(patch.offset, row.offset))));
      state.confirmed = false;   // elke wijziging maakt de bevestiging ongeldig
      fire();
    },
    reset() { reset(); state.confirmed = false; fire(); },
    get isDefault() { return TRANSLATION_JOINTS.every(joint => state.rows[joint].sign === 1 && state.rows[joint].offset === 0); },
    get confirmed() { return state.confirmed; },
    set confirmed(value) { state.confirmed = !!value; fire(); },
    get twinClamp() { return state.twinClamp; },
    set twinClamp(value) { state.twinClamp = !!value; fire(); },
    subscribe(fn) { listeners.push(fn); },
    toJSON() {
      return { rows: Object.fromEntries(TRANSLATION_JOINTS.map(joint => [joint, { ...state.rows[joint] }])), confirmed: state.confirmed, twinClamp: state.twinClamp };
    },
    /** Laadt een bewaarde of geimporteerde vertaling; onbekende of ongeldige waarden vallen terug op de identiteit. */
    load(raw, { silent = false } = {}) {
      reset();
      for (const joint of TRANSLATION_JOINTS) {
        const row = raw?.rows?.[joint];
        state.rows[joint] = { sign: num(row?.sign, 1) < 0 ? -1 : 1, offset: Math.max(-180, Math.min(180, Math.round(num(row?.offset, 0)))) };
      }
      state.confirmed = !!raw?.confirmed;
      state.twinClamp = raw?.twinClamp !== false;
      if (!silent) fire();
    },
    /** Het bereik (robothoek) waarbinnen de robot wordt geklemd: firmwaregrenzen, en met twinClamp ook de limieten van de 3D-robot (strengste). */
    range(joint, twinLimits) {
      const { sign, offset } = state.rows[joint];
      let [lo, hi] = firmwareRange(SERVO_OF[joint]);
      if (state.twinClamp && twinLimits?.[joint]) {
        const [a, b] = twinLimits[joint], s = TWIN_SIGN(joint);
        const [h0, h1] = s > 0 ? [a, b] : [-b, -a];                       // limieten in HTML-hoeken
        const [r0, r1] = [sign * h0 + offset, sign * h1 + offset].sort((x, y) => x - y);
        if (Math.max(lo, r0) <= Math.min(hi, r1)) { lo = Math.max(lo, r0); hi = Math.min(hi, r1); }
      }
      return [lo, hi];
    },
    /** HTML-hoek -> robothoek (geheel getal): eerst de vertaling, dan de klem. Geeft {value, clipped}. */
    toRobot(joint, htmlAngle, twinLimits) {
      const { sign, offset } = state.rows[joint];
      const raw = sign * htmlAngle + offset, [lo, hi] = api.range(joint, twinLimits);
      const value = Math.round(Math.min(hi, Math.max(lo, raw)));
      return { value, clipped: raw < lo - .5 || raw > hi + .5 };
    },
  };
  try { const saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved) api.load(saved, { silent: true }); } catch { /* geen bewaarde waarden */ }
  return api;
}

export const vertaling = createVertaling();

/**
 * "Servo's uit zonder beweging": d 8 ... d 15 en d 0 (de nek), elk na een klik van een mens. Een kale 'd' of 'kbalance' beweegt
 * eerst naar een firmwarehouding (OpenCatEsp32 src, zie docs); "d <index>" zet een servo uit zonder die beweging.
 * [ONBEKEND: de exacte syntax, met of zonder spatie; hier "d 8".] Geeft het aantal verstuurde commando's.
 */
export async function servosOffQuiet(robot) {
  let sent = 0;
  for (const servo of [8, 9, 10, 11, 12, 13, 14, 15, 0]) { await robot.command(`d ${servo}`); sent++; }
  return sent;
}
