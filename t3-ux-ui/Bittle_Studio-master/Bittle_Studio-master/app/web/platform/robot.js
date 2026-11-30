// The real robot: the Bluetooth/USB link of Bittle Link (OpenCat protocol), plus the motor layout that turns the
// 3D robot's joint angles into servo angles and back: servo = joint x direction + zero offset.
import { createLink } from '/web/bittle-link/link.js';
import { teamNul, isLegJoint, twinToRobot, robotToTwin } from './translation.js';

const SEND_EVERY_MS = 33;  // at most ~30 poses a second; above ~20/s Bluetooth may drop frames [not measured]

export function createRobot() {
  const link = createLink();
  let layout = null;         // {joint: {servo, sign, offset}}
  let pending = null, pendingDirect = false, sending = false, lastSent = 0, timer = 0;
  let mirror = false;        // true while the robot's real joint angles drive the 3D robot
  const listeners = { pose: [] };

  // Met "Nulstand: team-nul" aan (translation.js) gaan de pootgewrichten via de team-nul-formule (robothoek = servohoek); het motorplan
  // geeft dan alleen het servonummer (teken en nulpunt van het motorplan tellen voor de poten niet mee). De nek blijft via het motorplan.
  const toServo = (joint, angle) => {
    const entry = layout?.[joint];
    if (!entry) return null;
    const value = teamNul.on && isLegJoint(joint) ? twinToRobot(joint, angle) : angle * entry.sign + entry.offset;
    return Math.max(-125, Math.min(125, Math.round(value)));
  };
  const toJoint = (joint, servoAngle) => {
    const entry = layout[joint];
    return teamNul.on && isLegJoint(joint) ? robotToTwin(joint, servoAngle) : (servoAngle - entry.offset) / entry.sign;
  };

  /** Send a pose (joint degrees) as one binary I packet; poses that come faster than the link replace each other. */
  function sendPose(pose, { direct = false } = {}) {
    if (!link.connected || !layout) return;
    // direct: the angles are already robot (servo) angles, e.g. after the Gait maker's translation table; layout only gives the servo number
    pending = pose;
    pendingDirect = direct;
    if (sending || timer) return;
    const wait = Math.max(0, lastSent + SEND_EVERY_MS - performance.now());
    timer = setTimeout(flush, wait);
  }

  async function flush() {
    timer = 0;
    if (!pending || !link.connected) return;
    const pose = pending, direct = pendingDirect;
    pending = null;
    const pairs = [];
    for (const [joint, angle] of Object.entries(pose)) {
      const servo = layout[joint]?.servo, value = direct ? Math.max(-125, Math.min(125, Math.round(angle))) : toServo(joint, angle);
      if (servo !== undefined && value !== null) pairs.push(servo, value);
    }
    if (!pairs.length) return;
    sending = true;
    lastSent = performance.now();
    try {
      link.cancelStream();
      await link.sendPose(pairs.slice(0, 18), 'Platform');  // 9 joints fill one BLE packet
    } catch (error) {
      link.dispatchEvent(new CustomEvent('log', { detail: { kind: 'ERROR', message: error.message } }));
    } finally {
      sending = false;
      if (pending) sendPose(pending, { direct: pendingDirect });
    }
  }

  // The robot reports its 16 servo angles after j (read positions): give them to whoever mirrors them.
  link.addEventListener('joints', ({ detail }) => {
    if (!layout) return;
    const pose = {};
    for (const joint of Object.keys(layout)) {
      const angle = detail.angles[layout[joint].servo];
      if (Number.isFinite(angle)) pose[joint] = toJoint(joint, angle);
    }
    for (const listener of listeners.pose) listener(pose, mirror);
  });

  return {
    link,
    get connected() { return link.connected; },
    setLayout(value) { layout = value; },
    get layout() { return layout; },
    toServo,
    sendPose,
    onPose(listener) { listeners.pose.push(listener); },
    async command(text) { await link.press(text, 'Platform'); },
    /** Read the legs once (servos go soft for a moment), or keep reading so the legs can be moved by hand. */
    async readOnce() { mirror = true; await link.press('fp', 'Poten lezen'); },
    async readLive() { mirror = true; await link.press('fP', 'Live meelezen'); },
    /** Stop reading: the servos switch on again and hold the pose the legs were moved to. */
    async stopReading() {
      mirror = false;
      if (link.connected) await link.press('#on', 'Live meelezen stoppen');
    },
    get mirroring() { return mirror; },
    /** Gyro (IMU) and battery of the real robot; the readings arrive as 'imu' and 'battery' events on `link`. */
    get imu() { return link.lastImu; },
    get battery() { return link.lastBattery; },
    readImu: () => link.readImu(),
    streamImu: on => link.streamImu(on),
    readBattery: () => link.readBattery(),
    /** One fresh IMU reading, or null when the robot does not answer within `timeoutMs` (or is not connected). */
    async freshImu(timeoutMs = 800) { return link.connected ? link.requestImu(timeoutMs) : null; },
  };
}
