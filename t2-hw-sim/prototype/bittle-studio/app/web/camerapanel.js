// Camera + ToF panel: the live camera picture with the ToF's 8x8 grid over it (distance in cm per zone), and the
// buttons that lay the grid right on the picture (mirror, upside down, quarter turn, shift). Those go to the settings
// (data/instellingen.json via /api/instellingen), so the 3D surroundings and the scans use the same.
// The connection itself is in the top bar (main.js).
import { h, clear, toast, api } from './ui.js';
import { depthRows, orient, tofRegion, depthColour } from './depth.js';

const DEPTH_POLL_MS = 120;   // the ToF gives about 15 grids a second

export function initCameraPanel(root, { onDepth } = {}) {
  let settings = null, rows = null, streaming = false;
  const image = h('img', { alt: 'Live camerabeeld', hidden: true });
  const overlay = h('canvas', { 'aria-hidden': 'true' });
  const empty = h('div', { class: 'camera-empty', text: 'Verbind de camera bovenaan (Camera + ToF).' });
  const info = h('p', { class: 'note', role: 'status' });
  const numbers = h('input', { type: 'checkbox', checked: true });
  const toggle = (key, label, title) => {
    const input = h('input', { type: 'checkbox' });
    input.addEventListener('change', () => save({ tof: { [key]: input.checked } }));
    return [key, input, h('label', { class: 'check', title }, input, label)];
  };
  const toggles = [toggle('mirror', 'Spiegelen', 'Links en rechts van het raster omwisselen'),
    toggle('flip', 'Ondersteboven', 'Boven en onder omwisselen'), toggle('rotate', '90° draaien', 'Het raster een kwartslag draaien')];
  const slider = (key, label) => {
    const input = h('input', { type: 'range', min: -.3, max: .3, step: .01, value: 0, 'aria-label': label });
    input.addEventListener('change', () => save({ tof: { [key]: Number(input.value) } }));
    input.addEventListener('input', () => { settings.tof[key] = Number(input.value); draw(); });
    return [key, input, h('label', { class: 'check' }, label, input)];
  };
  const sliders = [slider('shiftX', 'links/rechts'), slider('shiftY', 'op/neer')];

  async function save(change) {
    try { settings = await api('/api/instellingen', 'PUT', change); show(); } catch (error) { toast(error.message, true); }
  }
  function show() {
    for (const [key, input] of toggles) input.checked = !!settings.tof[key];
    for (const [key, input] of sliders) input.value = settings.tof[key];
    draw();
  }

  // the grid over the picture
  function draw() {
    const box = overlay.getBoundingClientRect();
    overlay.width = box.width * devicePixelRatio;
    overlay.height = box.height * devicePixelRatio;
    const g = overlay.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);
    const grid = settings && orient(rows, settings.tof);
    if (!grid || !streaming || !image.naturalWidth) return;
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    const iw = image.naturalWidth * scale, ih = image.naturalHeight * scale, ix = (box.width - iw) / 2, iy = (box.height - ih) / 2;
    const region = tofRegion(settings, image.naturalWidth / image.naturalHeight);
    const rx = ix + region.x * iw, ry = iy + region.y * ih, cw = region.w * iw / grid[0].length, ch = region.h * ih / grid.length;
    g.font = `600 ${Math.max(9, Math.min(13, cw / 3))}px system-ui`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    grid.forEach((row, r) => row.forEach((v, c) => {
      const x = rx + c * cw, y = ry + r * ch;
      g.globalAlpha = .45;
      g.fillStyle = v == null ? '#000' : depthColour(v);
      g.fillRect(x, y, cw, ch);
      g.globalAlpha = 1;
      g.strokeStyle = 'rgba(255,255,255,.18)';
      g.strokeRect(x, y, cw, ch);
      if (numbers.checked && v != null) { g.fillStyle = '#fff'; g.fillText(Math.round(v * 100), x + cw / 2, y + ch / 2); }
    }));
    g.strokeStyle = '#7cc4fa';
    g.strokeRect(rx, ry, cw * grid[0].length, ch * grid.length);
  }

  async function pollStatus() {
    try {
      const status = await api('/api/camera/status');
      const live = status.state === 'streaming' && status.frame > 0;
      if (live && !streaming) image.src = `/api/camera/stream?t=${Date.now()}`;
      if (!live && streaming) image.removeAttribute('src');
      streaming = live;
      image.hidden = !live;
      empty.hidden = live;
      empty.textContent = status.state === 'off' ? 'Verbind de camera bovenaan (Camera + ToF).'
        : status.state === 'no-camera' ? 'Het camerabordje antwoordt, maar ziet geen camera (lintkabel). Het ToF-raster werkt wel in 3D.' : status.message || 'Camera starten…';
    } catch { /* the server is restarting */ }
    setTimeout(pollStatus, 1000);
  }
  async function pollDepth() {
    let depth = null;
    try { depth = await api('/api/camera/depth'); } catch { /* restarting */ }
    rows = depthRows(depth);
    info.textContent = rows ? `ToF 8×8: ${rows.flat().filter(v => v != null).length}/64 zones meten, ${depth.hz} Hz` : '';
    draw();
    onDepth?.(rows && settings ? orient(rows, settings.tof) : null);
    setTimeout(pollDepth, rows ? DEPTH_POLL_MS : 600);
  }

  numbers.addEventListener('change', draw);
  image.addEventListener('load', draw);
  new ResizeObserver(draw).observe(overlay);
  clear(root,
    h('div', { class: 'card-head' }, h('h2', { text: 'Camera + ToF' })),
    h('div', { class: 'camera-view' }, image, overlay, empty),
    info,
    h('div', { class: 'row controls' }, h('label', { class: 'check' }, numbers, 'Afstanden'), ...toggles.map(t => t[2]), ...sliders.map(t => t[2])),
    h('p', { class: 'note', text: 'Leg het raster juist: houd je hand links voor de sensor; staat ze in het raster ook links op de hand in het beeld? Anders Spiegelen, Ondersteboven of 90° draaien. De schuifjes schuiven het raster over het beeld.' }));
  api('/api/instellingen').then(s => { settings = s; show(); }).catch(error => toast(error.message, true));
  pollStatus();
  pollDepth();
  return {
    get settings() { return settings; },
    get image() { return streaming && image.naturalWidth ? image : null; },
  };
}
