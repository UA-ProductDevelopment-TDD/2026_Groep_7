// Neck scan and the controls of the 3D surroundings (docs/3d-omgeving.md).
//
// Neck scan: the robot stands still and turns only its head from -90° (right) to +90° (left) in steps of 15°; at
// every stop the server keeps the camera photo and the ToF grid (/api/scans/{id}/step). The 3D view shows each stop as
// soon as it is taken. Without a connected robot the head does not move (the 3D robot still shows it), so all photos
// look the same way: fine to try the steps, not a real scan.
import { h, clear, toast, api, sleep } from './ui.js';
import { depthRows, orient } from './depth.js';

const ANGLES = Array.from({ length: 13 }, (_, i) => -90 + 15 * i);
const SETTLE_MS = 300, FIRST_SETTLE_MS = 700;

export function initScan(root, { twin, robot, omgeving, camera, setNeck }) {
  let scans = [], running = null, shown = null;
  const select = h('select', { 'aria-label': 'Getoonde scan' });
  const liveBox = h('input', { type: 'checkbox', checked: true });
  const scanButton = h('button', { type: 'button', class: 'primary', title: 'Hoofd van rechts naar links draaien; bij elke stand een foto en het ToF-raster' }, 'Nek-scan');
  const stopButton = h('button', { type: 'button', hidden: true }, 'Stop scan');
  const deleteButton = h('button', { type: 'button', title: 'Deze scan wissen (foto\'s en metingen)' }, 'Wis');
  const wideButton = h('button', { type: 'button', title: 'Uitzoomen om de omgeving te zien' }, 'Overzicht');
  const info = h('span', { class: 'note', role: 'status' });
  const orientRows = (depth, settings) => orient(depthRows(depth), settings.tof);

  async function refresh(keep = shown?.id) {
    try { scans = await api('/api/scans'); } catch (error) { toast(error.message, true); scans = []; }
    clear(select, h('option', { value: '', text: scans.length ? 'Geen scan tonen' : 'Nog geen scans' }),
      scans.map(s => h('option', { value: s.id, text: `${s.name} · ${s.photos} foto's, ${s.grids} rasters` })));
    select.value = scans.some(s => s.id === keep) ? keep : '';
    deleteButton.disabled = !select.value;
  }

  async function show(id) {
    shown = id ? await api(`/api/scans/${id}`).catch(error => { toast(error.message, true); return null; }) : null;
    omgeving.showScan(shown, orientRows);
    deleteButton.disabled = !shown;
  }

  async function run() {
    if (!camera.settings) return toast('De instellingen zijn nog niet geladen.', true);
    const status = await api('/api/camera/status').catch(() => ({ state: 'off' }));
    if (status.state === 'off') return toast('Verbind eerst de camera bovenaan (Camera + ToF).', true);
    if (!robot.connected) toast('De robot is niet verbonden: het hoofd draait alleen in 3D, alle foto\'s kijken dezelfde kant op.');
    running = { stopped: false };
    scanButton.hidden = true; stopButton.hidden = false;
    try {
      let scan = await api('/api/scans', 'POST', {});
      shown = scan;
      for (const [k, neck] of ANGLES.entries()) {
        if (running.stopped) break;
        setNeck(neck);
        info.textContent = `Nek ${neck}° (${k + 1}/${ANGLES.length})…`;
        await sleep(k ? SETTLE_MS : FIRST_SETTLE_MS);
        scan = await api(`/api/scans/${scan.id}/step`, 'POST', { neck });
        shown = scan;
        omgeving.showScan(scan, orientRows);
      }
      info.textContent = `${running.stopped ? 'Gestopt' : 'Klaar'}: ${scan.steps.filter(s => s.photo).length} foto's, ${scan.steps.filter(s => s.depth).length} rasters.`;
      await refresh(scan.id);
    } catch (error) {
      toast(error.message, true);
      info.textContent = '';
    } finally {
      setNeck(0);
      running = null;
      scanButton.hidden = false; stopButton.hidden = true;
    }
  }

  select.addEventListener('change', () => show(select.value));
  liveBox.addEventListener('change', () => omgeving.showLive(liveBox.checked));
  scanButton.addEventListener('click', () => run());
  stopButton.addEventListener('click', () => { if (running) running.stopped = true; });
  deleteButton.addEventListener('click', async () => {
    if (!select.value || !confirm('Deze scan wissen (foto\'s en metingen)? Dat kan niet ongedaan gemaakt worden.')) return;
    try { await api(`/api/scans/${select.value}`, 'DELETE'); await show(''); await refresh(''); } catch (error) { toast(error.message, true); }
  });
  let wide = false;
  wideButton.addEventListener('click', () => { wide = !wide; twin.lookAround(wide); wideButton.textContent = wide ? 'Dichtbij' : 'Overzicht'; });

  clear(root, h('label', { class: 'check', title: 'Wat camera en ToF nu zien, in 3D voor de robot' }, liveBox, 'Live'),
    scanButton, stopButton, select, deleteButton, wideButton, info);
  refresh();
  return { stop() { if (running) running.stopped = true; } };
}
