// Vosherkenning: take training photos with the robot's camera, and run an exported Google Teachable Machine image model
// (TensorFlow.js) on the laptop on the camera frames. A fox seen often enough in a row raises an alarm: a red banner, a
// log line and (if the robot is connected) a beep command. See docs/vosherkenning.md.
// Mount: initFox(document.querySelector('#foxPanel'), { robot })  (robot is optional: without it the alarm is on screen only)
import { h, clear, toast, api } from './ui.js';

// Pinned versions: the Teachable Machine library 0.8.5 needs exactly TensorFlow.js 1.3.1 (its peer dependency).
export const TFJS_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@1.3.1/dist/tf.min.js';
export const TM_URL = 'https://cdn.jsdelivr.net/npm/@teachablemachine/image@0.8.5/dist/teachablemachine-image.min.js';
const KEY = 'bittle-platform.fox';
const DEFAULTS = {
  model: 'vos', label: 'vos', pattern: 'vos|fox|vossen', threshold: 0.8, frames: 3, beep: 'b14 8', beeps: 3, cooldown: 10,
};
const INTERVAL_MS = 500, BURST = 20;

/** Pure alarm rule: the best class whose name matches `pattern` (regex, case-insensitive), or null below the threshold.
 *  predictions: [{className, probability}] */
export function foxHit(predictions, pattern, threshold) {
  let regex;
  try {
    regex = new RegExp(pattern, 'i');
  } catch {
    regex = /vos|fox/i;
  }
  let best = null;
  for (const p of predictions) {
    if (regex.test(p.className) && p.probability >= threshold && (!best || p.probability > best.probability)) best = p;
  }
  return best;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Kon de bibliotheek niet laden (internet nodig): ' + src));
    document.head.append(script);
  });
}

let libraries = null;
function loadLibraries() {
  libraries ||= (async () => {
    if (!window.tf) await loadScript(TFJS_URL);
    if (!window.tmImage) await loadScript(TM_URL);
  })().catch(error => { libraries = null; throw error; });
  return libraries;
}

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function initFox(host, { robot } = {}) {
  const settings = loadSettings();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* not remembered */ } };
  let model = null, loadedName = '', running = false, timer = 0, streak = 0, lastAlarm = 0, bursting = false, destroyed = false;

  const number = (key, min, max) => input => {
    const value = Number(input.value);
    if (Number.isFinite(value)) settings[key] = Math.min(max, Math.max(min, value));
    save();
  };
  const field = (title, key, attrs, parse) => {
    const input = h('input', { value: String(settings[key]), ...attrs });
    input.addEventListener('change', () => { parse ? parse(input) : (settings[key] = input.value.trim()); save(); });
    return h('label', { class: 'fox-field' }, h('span', { text: title }), input);
  };

  // Training photos
  const labelInput = h('input', { value: settings.label, list: 'foxLabels', maxlength: 40, 'aria-label': 'Label' });
  const labelList = h('datalist', { id: 'foxLabels' }, ['vos', 'kip', 'leeg'].map(l => h('option', { value: l })));
  const counts = h('div', { class: 'fox-counts', 'aria-live': 'polite' });
  const photo = h('button', { class: 'primary', onclick: () => capture(false) }, 'Foto nemen');
  const burst = h('button', { onclick: () => capture(true) }, `Burst ${BURST} foto's (1 per 0,5 s)`);

  async function refreshCounts() {
    try {
      const { labels, total } = await api('/api/training/summary');
      const entries = Object.entries(labels);
      counts.textContent = entries.length ? entries.map(([k, v]) => `${k}: ${v}`).join('  |  ') + `  (totaal ${total})`
        : 'Nog geen foto\'s.';
    } catch (error) {
      counts.textContent = error.message;
    }
  }

  async function shoot(label) {
    return api('/api/training/capture?label=' + encodeURIComponent(label), 'POST');
  }

  async function capture(many) {
    if (bursting) { bursting = false; return; }
    const label = labelInput.value.trim().toLowerCase();
    settings.label = label;
    save();
    try {
      if (!many) {
        await shoot(label);
      } else {
        bursting = true;
        burst.textContent = 'Stop burst';
        photo.disabled = true;
        for (let i = 0; i < BURST && bursting && !destroyed; i++) {
          await shoot(label);
          counts.textContent = `Burst ${i + 1}/${BURST} voor "${label}"...`;
          await sleep(500);
        }
      }
    } catch (error) {
      toast(error.message + ' (is de camera verbonden?)', true);
    } finally {
      bursting = false;
      burst.textContent = `Burst ${BURST} foto's (1 per 0,5 s)`;
      photo.disabled = false;
      refreshCounts();
    }
  }

  // Model and detection
  const modelSelect = h('select', { 'aria-label': 'Model' });
  const state = h('div', { class: 'fox-state', role: 'status' }, 'Nog niet gestart.');
  const bars = h('div', { class: 'fox-bars' });
  const banner = h('div', { class: 'fox-banner', role: 'alert', hidden: true });
  const log = h('ol', { class: 'fox-log', 'aria-label': 'Alarmlog' });
  const toggle = h('button', { class: 'primary', onclick: () => (running ? stop() : start()) }, 'Start detectie');

  async function refreshModels() {
    let names = [];
    try {
      names = await api('/api/tm-models');
    } catch (error) {
      state.textContent = error.message;
    }
    clear(modelSelect, names.length ? names.map(n => h('option', { value: n, selected: n === settings.model }, n))
      : h('option', { value: '' }, '(geen model gevonden)'));
    if (!names.length) state.textContent = 'Geen model gevonden: pak de Teachable Machine-export uit in platform-data/models/<naam>/.';
    return names;
  }

  async function ensureModel() {
    const name = modelSelect.value;
    if (!name) throw new Error('Geen model gekozen. Zie de uitleg hieronder.');
    if (model && loadedName === name) return;
    state.textContent = 'Model laden...';
    await loadLibraries();
    const base = `/models/${encodeURIComponent(name)}/`;
    model = await window.tmImage.load(base + 'model.json', base + 'metadata.json');
    loadedName = name;
    settings.model = name;
    save();
  }

  async function start() {
    try {
      await ensureModel();
    } catch (error) {
      model = null;
      state.textContent = error.message;
      return;
    }
    running = true;
    streak = 0;
    toggle.textContent = 'Stop detectie';
    tick();
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    toggle.textContent = 'Start detectie';
    state.textContent = 'Detectie gestopt.';
  }

  async function frame() {
    const response = await fetch('/api/camera/frame.jpg?t=' + Date.now(), { cache: 'no-store' });
    if (!response.ok) throw new Error('Geen camerabeeld: verbind eerst de camera.');
    const url = URL.createObjectURL(await response.blob());
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return await model.predict(image);  // the library resizes to the model's input (224 x 224) and normalises
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function tick() {
    clearTimeout(timer);
    if (!running || destroyed) return;
    if (!document.hidden && host.isConnected) {
      try {
        const predictions = await frame();
        show(predictions);
        state.textContent = 'Detectie loopt.';
      } catch (error) {
        streak = 0;
        state.textContent = error.message || 'Fout bij detectie.';
      }
    }
    if (running && !destroyed) timer = setTimeout(tick, INTERVAL_MS);
  }

  function show(predictions) {
    clear(bars, predictions.map(p => h('div', { class: 'fox-bar' },
      h('span', { class: 'fox-name', text: p.className }),
      h('span', { class: 'fox-track' }, h('span', { class: 'fox-fill', style: `width:${(p.probability * 100).toFixed(0)}%` })),
      h('span', { class: 'fox-pct', text: (p.probability * 100).toFixed(0) + '%' }))));
    const hit = foxHit(predictions, settings.pattern, settings.threshold);
    streak = hit ? streak + 1 : 0;
    if (hit && streak >= settings.frames) alarm(hit);
    else if (!hit) banner.hidden = true;
  }

  async function alarm(hit) {
    banner.hidden = false;
    banner.textContent = `VOS GEZIEN (${hit.className} ${(hit.probability * 100).toFixed(0)}%)`;
    const now = Date.now();
    if (now - lastAlarm < settings.cooldown * 1000) return;
    lastAlarm = now;
    const time = new Date().toLocaleTimeString('nl-BE');
    let action = 'alleen op het scherm (robot niet verbonden)';
    if (robot?.connected && settings.beep) {
      action = `robot: ${settings.beep} x${settings.beeps}`;
      for (let i = 0; i < settings.beeps; i++) {
        try {
          await robot.command(settings.beep);
        } catch (error) {
          action = 'beep mislukt: ' + error.message;
          break;
        }
        await sleep(400);
      }
    }
    log.prepend(h('li', { text: `${time}  ${hit.className} ${(hit.probability * 100).toFixed(0)}%  -> ${action}` }));
    while (log.children.length > 10) log.lastChild.remove();
  }

  modelSelect.addEventListener('change', () => { settings.model = modelSelect.value; save(); model = null; });
  const onVisibility = () => { if (!document.hidden && running) tick(); };
  document.addEventListener('visibilitychange', onVisibility);

  const howto = h('details', { class: 'fox-howto' },
    h('summary', { text: 'Hoe train ik het model?' }),
    h('ol', null,
      h('li', { text: 'Kies een label (vos, kip of leeg) en neem per klasse minstens 100 foto\'s: uit verschillende hoeken, afstanden, achtergronden en lichtomstandigheden. Gebruik "Burst" en verplaats het knuffeldier of de robot tussendoor.' }),
      h('li', { text: 'De foto\'s staan per label in platform-data/training/<label>/.' }),
      h('li', { text: 'Ga naar teachablemachine.withgoogle.com, kies Image Project en Standard image model, en upload de mappen per klasse (de klassenamen zijn de labels, bv. vos, kip, leeg).' }),
      h('li', { text: 'Klik Train Model, daarna Export Model, tabblad TensorFlow.js, Download my model.' }),
      h('li', { text: 'Pak de zip uit in platform-data/models/vos/ (model.json, metadata.json, weights.bin) en klik hieronder op Modellen verversen.' }),
      h('li', { text: 'Kies het model, klik Start detectie. Het alarm gaat af als een klasse met "vos" of "fox" in de naam minstens de drempel haalt, een aantal beelden na elkaar.' })));

  clear(host,
    h('div', { class: 'fox-panel' },
      h('h3', { text: 'Vosherkenning' }),
      banner,
      h('section', null,
        h('h4', { text: 'Trainingsfoto\'s' }),
        h('div', { class: 'fox-row' }, labelInput, labelList, photo, burst),
        counts),
      h('section', null,
        h('h4', { text: 'Detectie' }),
        h('div', { class: 'fox-row' }, modelSelect,
          h('button', { onclick: refreshModels }, 'Modellen verversen'), toggle),
        state, bars,
        h('details', null, h('summary', { text: 'Instellingen alarm' }),
          h('div', { class: 'fox-settings' },
            field('Klassenaam (regex)', 'pattern', { type: 'text' }),
            field('Drempel (0-1)', 'threshold', { type: 'number', min: 0, max: 1, step: 0.05 }, number('threshold', 0, 1)),
            field('Opeenvolgende beelden', 'frames', { type: 'number', min: 1, max: 20, step: 1 }, number('frames', 1, 20)),
            field('Piepcommando', 'beep', { type: 'text' }),
            field('Aantal piepjes', 'beeps', { type: 'number', min: 1, max: 10, step: 1 }, number('beeps', 1, 10)),
            field('Wachttijd (s)', 'cooldown', { type: 'number', min: 0, max: 600, step: 1 }, number('cooldown', 0, 600)))),
        h('h4', { text: 'Alarmlog' }), log),
      howto));

  refreshCounts();
  refreshModels();

  return {
    destroy() { destroyed = true; stop(); document.removeEventListener('visibilitychange', onVisibility); },
    running: () => running,
  };
}
