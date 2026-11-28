// "Waar ben ik?": asks the platform server to look for the map's ArUco markers in the camera picture
// (GET /api/markers/detect) and shows what it found over the camera image and as a robot position.
import { $, h, clear, toast, api } from './ui.js';
import { setPose } from './pose.js';

const EVERY_MS = 2000, FADE_MS = 8000;

/** `getMap()` returns the map editor (or null), `getNeck()` the neck angle in degrees. */
export function initMarkers({ getMap, getNeck, isBusy = () => false }) {
  const image = $('#cameraImage'), canvas = $('#markerBoxes');
  const button = $('#markersDetect'), auto = $('#markersAuto'), result = $('#markersResult');
  let busy = false, timer = 0, last = null, fade = 0;

  function drawOverlay(data) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    canvas.width = width * devicePixelRatio;
    canvas.height = height * devicePixelRatio;
    const g = canvas.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);
    if (!data || !data.detections?.length || !image.naturalWidth) return;
    // The picture lies "contain" in the view (same maths as the AI boxes in camera.js).
    const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    const left = (width - image.naturalWidth * scale) / 2, top = (height - image.naturalHeight * scale) / 2;
    const [imageWidth, imageHeight] = data.image_size || [image.naturalWidth, image.naturalHeight];
    const sx = image.naturalWidth / imageWidth * scale, sy = image.naturalHeight / imageHeight * scale;
    g.lineWidth = 2;
    g.font = 'bold 13px system-ui';
    for (const d of data.detections) {
      const colour = d.known ? '#57d6c8' : '#f2c14e';
      const points = (d.corners || []).map(([x, y]) => [left + x * sx, top + y * sy]);
      if (points.length < 3) continue;
      g.strokeStyle = g.fillStyle = colour;
      g.beginPath();
      points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.stroke();
      g.beginPath();  // the first corner marks the top-left of the printed pattern
      g.arc(points[0][0], points[0][1], 4, 0, 7);
      g.fill();
      const label = `#${d.id}${d.known ? '' : ' (niet op de kaart)'}`;
      const x = Math.min(...points.map(p => p[0])), y = Math.min(...points.map(p => p[1]));
      g.fillRect(x, y - 18, g.measureText(label).width + 8, 18);
      g.fillStyle = '#062033';
      g.fillText(label, x + 4, y - 5);
    }
  }

  function number(value, digits) { return Number(value).toFixed(digits); }

  function show(data) {
    last = data;
    drawOverlay(data);
    clearTimeout(fade);
    fade = setTimeout(() => drawOverlay(null), FADE_MS);
    const detections = data.detections || [];
    const parts = [];
    if (!detections.length) {
      parts.push(h('p', { class: 'warn-text', text: 'Geen marker gezien. Richt de camera op een geprinte ArUco-marker (DICT_4X4_50) en probeer opnieuw.' }));
    } else {
      const list = detections.map(d => `#${d.id}${d.known ? (d.label ? ` (${d.label})` : '') : ' (staat niet op de kaart)'}${d.note ? `: ${d.note}` : ''}`);
      parts.push(h('p', { class: 'note', text: `Gezien: ${list.join(', ')}` }));
    }
    const robot = data.robot;
    if (robot) {
      const map = getMap();
      parts.push(
        h('div', { class: 'status-row' }, h('span', { text: 'Positie (x, y)' }), h('strong', { class: 'status-value', text: `${number(robot.x, 2)} m, ${number(robot.y, 2)} m` })),
        h('div', { class: 'status-row' }, h('span', { text: 'Kijkrichting' }), h('strong', { class: 'status-value', text: `${number(robot.heading, 0)}°` })),
        h('div', { class: 'status-row' }, h('span', { text: 'Kwaliteit' }), h('strong', { class: 'status-value', text: `${number(robot.quality, 2)} · ${robot.markers} marker${robot.markers === 1 ? '' : 's'}${robot.spread_m != null ? ` · spreiding ${number(robot.spread_m, 2)} m` : ''}` })),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', disabled: !map, onclick: () => use(robot) }, 'Gebruik als robotpositie')));
    } else if (detections.length) {
      const known = detections.filter(d => d.known);
      const reasons = [...new Set(known.map(d => d.note).filter(Boolean))];
      parts.push(h('p', { class: 'warn-text', text: known.length
        ? `Geen positie berekend: ${known.length === 1 ? 'marker wel herkend' : 'markers wel herkend'} maar ${reasons.length ? reasons.join(' / ') : 'niet bruikbaar'} (bv. te schuin of te dichtbij gezien). Draai de robot zodat hij een marker recht(er) ziet, of gebruik 'Zoek mijn positie'.`
        : 'Geen positie berekend: geen enkele geziene marker staat op de kaart.' }));
    }
    clear(result, ...parts);
  }

  function use(robot) {
    const map = getMap();
    setPose({ x: robot.x, y: robot.y, heading: robot.heading, source: 'marker', quality: robot.quality });
    if (map?.setMapRobot?.({ x: robot.x, y: robot.y, heading: robot.heading })) toast('Robot op de kaart gezet. Vergeet niet op te slaan.');
    else toast('Positie gebruikt (de kaart zelf kan niet gewijzigd worden).');
  }

  async function detect() {
    if (busy || isBusy()) return;   // not while the navigation drives the robot and the camera
    busy = true;
    button.disabled = true;
    try {
      const map = getMap()?.current();
      if (!map?.name) throw new Error('Kies of bewaar eerst een kaart met markers: de positie wordt tegen de opgeslagen kaart berekend.');
      const neck = Number(getNeck()) || 0;
      const data = await api(`/api/markers/detect?map=${encodeURIComponent(map.name)}&neck=${encodeURIComponent(neck)}`);
      show(data);
      // "Automatisch": every good fix is used as the robot's position
      if (auto.checked && data.robot && (data.robot.quality >= 0.5 || data.robot.markers >= 2)) {
        setPose({ x: data.robot.x, y: data.robot.y, heading: data.robot.heading, source: 'marker', quality: data.robot.quality });
      }
    } catch (error) {
      drawOverlay(null);
      clear(result, h('p', { class: 'warn-text', role: 'alert', text: error.message }));
      if (auto.checked) { auto.checked = false; stopAuto(); }
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  function stopAuto() { clearInterval(timer); timer = 0; }
  auto.addEventListener('change', () => {
    stopAuto();
    if (auto.checked) { detect(); timer = setInterval(detect, EVERY_MS); }
  });
  button.addEventListener('click', detect);
  return { detect, get last() { return last; } };
}
