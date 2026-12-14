// The real robot (Bittle X, BiBoard V1, stock OpenCatEsp32 firmware) over Bluetooth, USB or the test mode, through
// the Bittle Link protocol (lib/link.js, unchanged from the team platform).
//
// All angles here are ROBOT angles in "team-nul" (BESLUITEN.md D009): 0 = upper leg and lower leg straight down;
// shoulder + = foot backwards, knee + = lower leg forwards. They go to the servos as they are (the zero offsets are
// stored on the robot itself, see docs/robot.md).
import { createLink } from './lib/link.js';

/** Joint name -> OpenCat servo number (BiBoard V1, Bittle X): LV 8, RV 9, RA 10, LA 11, knees 12-15. */
export const SERVO = {
  'left-front-shoulder-joint': 8, 'right-front-shoulder-joint': 9, 'right-back-shoulder-joint': 10, 'left-back-shoulder-joint': 11,
  'left-front-knee-joint': 12, 'right-front-knee-joint': 13, 'right-back-knee-joint': 14, 'left-back-knee-joint': 15,
  'neck-joint': 0,   // + = head to the left (as the 3D model); [ONBEKEND] whether the real servo turns the same way
};
const SEND_EVERY_MS = 33;   // at most ~30 poses a second

export function createRobot() {
  const link = createLink();
  let pending = null, timer = 0, lastSent = 0;

  // what one byte of an I packet carries (robot angles): -128..127 = servo degrees 7..262 (servo middle 135 = 0)
  const clamp = value => Math.max(-128, Math.min(127, Math.round(value)));

  /** One pose {joint: robot angle} as one binary I packet; poses that come faster than the link replace each other. */
  function sendPose(pose) {
    if (!link.connected) return;
    pending = pose;
    if (timer) return;
    timer = setTimeout(flush, Math.max(0, lastSent + SEND_EVERY_MS - performance.now()));
  }
  async function flush() {
    timer = 0;
    walkId++;   // a pose from elsewhere (the neck) ends walking
    if (!pending || !link.connected) return;
    const pose = pending;
    pending = null;
    const pairs = Object.entries(pose).filter(([joint]) => joint in SERVO).flatMap(([joint, angle]) => [SERVO[joint], clamp(angle)]);
    lastSent = performance.now();
    try { link.cancelStream(); await link.sendPose(pairs.slice(0, 18), 'Studio'); } catch { /* the log shows it */ }
  }

  // ---- walking, two ways (docs/gangen.md) ----------------------------------------------------------------------------
  // 1. gait(): the firmware's own gait (K with a positive period, then T): loops in the BiBoard, no pause, its gyro
  //    balance can work. (A K with a negative period is a "behaviour": that one paused after every cycle, 2026-12-10.)
  // 2. walk(): the Studio streams every frame as an I packet in real time. Exact frame rate, but over Bluetooth the
  //    firmware may glue packets together when they come too fast (bleUart.h); the team uses about 4 frames/s for this.
  let walkId = 0, stops = 0;
  const note = message => link.dispatchEvent(new CustomEvent('log', { detail: { kind: 'INFO', message } }));

  /**
   * The firmware's own gait: a K packet with a positive period (OpenCatEsp32 skill.h: 4 header bytes, then 8 angles per
   * frame for servos 8-15), then T. The BiBoard then loops it itself without a pause until another command; how fast it
   * plays a frame is the firmware's choice ([ONBEKEND]: to be measured, docs/gangen.md).
   */
  async function gait(values, name) {
    walkId++;
    link.cancelStream();
    const before = stops;
    await link.uploadSkill(values, name, 'Gang');
    await new Promise(resolve => setTimeout(resolve, 150));
    if (stops !== before) return;   // Stop came in between: do not start
    await robotApi.command('T');
  }

  /**
   * Walk until stop(). `gait` = {frames: [{joint: angle}], cycleSeconds} is read again for every frame, so tempo, frame
   * rate and foot path can change while walking. The frame sent is always the one due now (by the phase in the cycle):
   * when the link is slower than the frame rate, frames are skipped rather than queued, so the robot never lags.
   * onReport({asked, carried, skipped}) about every 2 s: frames a second asked and carried, frames skipped.
   */
  function walk(gait, onReport) {
    const id = ++walkId;
    pending = null;
    clearTimeout(timer); timer = 0;
    link.cancelStream();
    const live = () => id === walkId && link.connected;
    note(`Gang live vanuit de Studio: ${gait.frames.length} standen per cyclus, ${(gait.frames.length / gait.cycleSeconds).toFixed(1)} frames/s (I-pakketten)`);
    const run = async () => {
      let phase = 0, last = performance.now(), previous = -1, sent = 0, skipped = 0, since = last, lastN = 0;
      while (live()) {
        const n = gait.frames.length, cycleMs = gait.cycleSeconds * 1000, now = performance.now();
        if (n !== lastN) { previous = -1; lastN = n; }   // other frames: no skips to count across the change
        phase = (phase + (now - last) / cycleMs) % 1;
        last = now;
        const index = Math.floor(phase * n) % n;
        if (index !== previous) {   // a timer that wakes a little early finds the same frame: then only wait again
          if (previous >= 0) skipped += Math.max(0, ((index - previous + n) % n) - 1);
          previous = index;
          const pairs = Object.entries(gait.frames[index]).filter(([joint]) => joint in SERVO).flatMap(([joint, angle]) => [SERVO[joint], clamp(angle)]);
          try { await link.sendPose(pairs, 'Gang'); } catch (error) {
            if (!live()) break;   // stopped or disconnected meanwhile
            note(`Gang gestopt: ${error.message}`);
            throw error;
          }
          sent++;
        }
        if (now - since > 2000 && onReport) {
          onReport({ asked: n / gait.cycleSeconds, carried: sent * 1000 / (now - since), skipped });
          sent = skipped = 0; since = now;
        }
        // sleep until the next frame is due (always through a timer, so Stop gets its turn)
        const after = (phase + (performance.now() - last) / cycleMs) % 1;
        await new Promise(resolve => setTimeout(resolve, Math.max(1, ((index + 1) / n - after) * cycleMs)));
      }
    };
    return run();
  }

  // ---- before single stands (keyframe editor, Kalibreren, Nulpositie): safe, and the servos on
  // I packets do not switch the servos on after rest (d) or a new connection: then first the balance pose (kbalance).
  let awake = false, asked = false;
  link.addEventListener('tx', ({ detail }) => { if (!detail.binary && detail.text === 'd') awake = false; });
  link.addEventListener('state', ({ detail }) => { if (!detail.connected) awake = false; });
  /** The first time: does the robot stand safely (asked once per page)? Then kbalance when needed. False = send nothing. */
  async function ready() {
    if (!link.connected) return false;
    if (!asked && !confirm('Staat de robot klaar? Eerst op een standaard of met iemand die hem opvangt (veiligheid-robot.md). Stop = de rode knop of Esc.')) return false;
    asked = true;
    if (awake) return true;
    const before = stops;
    await robotApi.command('kbalance');
    await new Promise(resolve => setTimeout(resolve, 1000));
    if (stops !== before) return false;   // Stop came in between
    awake = true;
    return true;
  }

  const robotApi = {
    link,
    get connected() { return link.connected; },
    /** Single stands are possible now without asking (ready() ran and the servos are on). */
    get awake() { return link.connected && awake; },
    ready,
    sendPose,
    walk,
    gait,
    /** A Petoi text command (k..., T, gB/gb, ...). */
    async command(text) { await link.press(text, 'Studio'); },
    /** Stop: end walking and streaming, then the firmware's balance pose (kbalance). */
    async stop() { stops++; walkId++; link.cancelStream(); if (link.connected) await link.stop(); },
    /** How often Stop was pressed: a start that waits can check that no Stop came meanwhile. */
    get stops() { return stops; },
  };
  return robotApi;
}
