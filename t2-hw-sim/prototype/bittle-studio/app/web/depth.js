// The ToF's 8x8 grid (VL53L5CX on the camera-XIAO): turn the server's {rows, cols, mm, status} into rows of metres,
// lay it the way the sensor is mounted (settings tof: mirror, flip, rotate), fill gaps, colour it, and say where it
// lies in the camera picture. Shared by the camera panel (camerapanel.js) and the 3D surroundings (omgeving.js).

/** Rows of metres, top row first (null = no valid target in that zone), or null without a grid. */
export function depthRows(depth) {
  if (!depth?.mm || !depth.rows || !depth.cols || depth.mm.length !== depth.rows * depth.cols) return null;
  const rows = [];
  for (let r = 0; r < depth.rows; r++) rows.push(depth.mm.slice(r * depth.cols, (r + 1) * depth.cols).map(v => (Number.isFinite(v) ? v / 1000 : null)));
  return rows;
}

/** The grid as it lies in the camera picture, by the settings `tof` {mirror, flip, rotate}. */
export function orient(rows, tof = {}) {
  if (!rows) return null;
  let out = rows.map(row => [...row]);
  if (tof.rotate) out = out[0].map((_, c) => out.map(row => row[c]).reverse());
  if (tof.mirror) out = out.map(row => row.reverse());
  if (tof.flip) out = out.reverse();
  return out;
}

/** Zones without a valid target get the mean of their measured neighbours (else of the whole grid); null if none. */
export function filled(rows) {
  const valid = rows?.flat().filter(v => v != null) || [];
  if (!valid.length) return null;
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  return rows.map((row, r) => row.map((v, c) => {
    if (v != null) return v;
    const around = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const n = rows[r + dr]?.[c + dc]; if (n != null) around.push(n); }
    return around.length ? around.reduce((a, b) => a + b, 0) / around.length : mean;
  }));
}

/** Depth (m) at picture fractions (fx across, fy down) of the ToF square, between zone centres (bilinear, clamped). */
export function depthAt(full, fx, fy) {
  const rows = full.length, cols = full[0].length;
  const x = Math.max(0, Math.min(cols - 1, fx * cols - .5)), y = Math.max(0, Math.min(rows - 1, fy * rows - .5));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1);
  const ax = x - x0, ay = y - y0;
  return (full[y0][x0] * (1 - ax) + full[y0][x1] * ax) * (1 - ay) + (full[y1][x0] * (1 - ax) + full[y1][x1] * ax) * ay;
}

/** Where the ToF's square lies in the camera picture, as fractions {x, y, w, h} (x, y = top left). */
export function tofRegion(settings, aspect = 1) {
  const tan = d => Math.tan(d * Math.PI / 360);
  const w = tan(settings.tof.fov) / tan(settings.camera.hfov), h = w * aspect;   // a wide picture sees less vertically
  return { x: .5 + settings.tof.shiftX - w / 2, y: .5 + settings.tof.shiftY - h / 2, w, h };
}

/** Near is warm, far is cool (0 .. max metres). */
export function depthColour(metres, max = 2) {
  const t = Math.max(0, Math.min(1, metres / max));
  return `hsl(${15 + 235 * t} 85% ${55 - 10 * t}%)`;
}
