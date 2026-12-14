// Pure parser for the robot's sensor replies, with no DOM and no link: easy to check with node.
//   gp / gP : "MCU:" (MPU6050) or "ICM:" (ICM42670), then ax ay az (%6.2f) and yaw pitch roll (%7.1f), padded with spaces.
//   P       : "Voltage: 7.85 V"
// Over USB a reply ends with a newline; over BLE the last newline is NOT sent (the numbers arrive in 10-byte chunks),
// so an IMU line counts as complete when it is followed by anything, or when `flush` says no more data is coming.
// The exact spacing is not guaranteed, so this looks for the prefix and six numbers, whatever separates them.

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';
const IMU = new RegExp(`(MCU|ICM)\\s*:\\s*${Array(6).fill(NUMBER).join('\\s+')}`);
const BATTERY = new RegExp(`Voltage\\s*:\\s*${NUMBER}\\s*V`, 'i');
const KEEP = 300;  // characters of unfinished text to keep between calls

/**
 * Take every complete reading out of `buffer`.
 * Returns {events: [{type: 'imu', ax, ay, az, yaw, pitch, roll, chip} | {type: 'battery', volts}], rest, pending}.
 * `rest` is the text to keep for the next call; `pending` is true when an IMU line is complete but may still be
 * growing (it ends the buffer): call again with flush = true after a short pause.
 */
export function parseSensors(buffer, flush = false) {
  const events = [];
  let text = String(buffer), pending = false;
  for (;;) {
    const imu = IMU.exec(text), battery = BATTERY.exec(text);
    if (!imu && !battery) break;
    if (battery && (!imu || battery.index < imu.index)) {
      events.push({ type: 'battery', volts: Number(battery[1]) });
      text = text.slice(battery.index + battery[0].length);
      continue;
    }
    const end = imu.index + imu[0].length;
    if (end === text.length && !flush) { pending = true; text = text.slice(imu.index); break; }
    const [ax, ay, az, yaw, pitch, roll] = imu.slice(2, 8).map(Number);
    events.push({ type: 'imu', chip: imu[1], ax, ay, az, yaw, pitch, roll });
    text = text.slice(end);
  }
  return { events, rest: pending ? text : text.slice(-KEEP), pending };
}

/** Smallest signed difference between two angles in degrees, in (-180, 180]. */
export function angleDiff(to, from) {
  const d = (to - from) % 360;
  return d > 180 ? d - 360 : d <= -180 ? d + 360 : d;
}
