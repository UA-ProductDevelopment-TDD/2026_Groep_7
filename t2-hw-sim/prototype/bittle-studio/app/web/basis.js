// Basic functions of the robot (top bar, "Basis"): each one aan / uit (docs/robot.md, "Basisfuncties").
//   Gyro        aan = the firmware's gyro balance (gB), uit = gb: the same as the Gyro list in the top bar (gyro.js).
//   Spraak      the voice command module: XAc on (replies and reactions), XAd off (Petoi docs, voice command module).
//   Aanraking   back touch: XB on, Xb off (Petoi docs, Bittle X V2; [ONBEKEND] whether this Bittle X has it).
//   Willekeurig the firmware's random behaviours (RandomMind): z only toggles, so link.js sends z until the answer
//               (Z / z) is the state asked for ('#random-on' / '#random-off').
// The robot does not report voice and touch: the buttons show what was sent last since connecting ("?" = not yet).
import { h, clear, toast } from './ui.js';

export function initBasis(root, { robot, gyro }) {
  const link = robot.link;
  const state = { spraak: null, aanraking: null, willekeurig: null };
  const FEATURES = [
    ['gyro', 'Gyro', 'Gyro aan = firmware-balans (gB): de robot houdt zich zelf recht, ook stilstaand. Uit = gb. Zelfde als de gyro-lijst ernaast.'],
    ['spraak', 'Spraak', 'Spraakcommando\'s: aan = XAc (de robot reageert en antwoordt), uit = XAd.'],
    ['aanraking', 'Aanraking', 'Aanraken op de rug: aan = XB, uit = Xb.'],
    ['willekeurig', 'Willekeurig gedrag', 'Het willekeurige gedrag van de firmware (RandomMind, z). Uit zetten bij kalibreren en wandelpatronen testen.'],
  ];
  const isOn = key => (key === 'gyro' ? { firmware: true, uit: false }[gyro.mode] ?? null : state[key]);

  async function set(key, on) {
    if (key === 'gyro') { gyro.setMode(on ? 'firmware' : 'uit'); return show(); }
    if (!link.connected) return toast('Verbind eerst de robot (Bluetooth of USB) in de bovenbalk.', true);
    const label = FEATURES.find(([k]) => k === key)[1];
    try {
      if (key === 'spraak') await link.sendCommand(on ? 'XAc' : 'XAd', label);
      else if (key === 'aanraking') await link.sendCommand(on ? 'XB' : 'Xb', label);
      else await link.press(on ? '#random-on' : '#random-off', label);
      state[key] = on;
      toast(`${label} ${on ? 'aan' : 'uit'}.`);
    } catch (error) { toast(`${label} ${on ? 'aan' : 'uit'} zetten mislukt: ${error.message}`, true); }
    show();
  }

  function show() {
    clear(root, h('span', { class: 'label', text: 'Basis' }), FEATURES.map(([key, label, title]) => {
      const on = isOn(key), studio = key === 'gyro' && gyro.mode === 'studio';
      return h('span', { class: 'seg', role: 'group', 'aria-label': label, title },
        h('span', { class: 'seg-label', text: studio ? `${label} (Studio)` : on === null ? `${label} ?` : label }),
        h('button', { type: 'button', class: on === true ? 'on' : '', 'aria-pressed': String(on === true), onclick: () => set(key, true) }, 'aan'),
        h('button', { type: 'button', class: on === false ? 'on' : '', 'aria-pressed': String(on === false), onclick: () => set(key, false) }, 'uit'));
    }));
  }
  // a new connection: the robot may have other settings again (a restart), so voice, touch and random are unknown
  link.addEventListener('state', ({ detail }) => { if (!detail.connected) { state.spraak = state.aanraking = state.willekeurig = null; show(); } });
  // a typed or other z also says what the random behaviours are now
  link.addEventListener('log', ({ detail }) => {
    if (detail.message === 'Random behaviours on' || detail.message === 'Random behaviours off') { state.willekeurig = detail.message.endsWith('on'); show(); }
  });
  gyro.onChange(show);
  show();
}
