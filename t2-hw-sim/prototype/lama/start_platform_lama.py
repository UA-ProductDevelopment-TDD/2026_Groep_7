"""Het Bittle Platform met het lama-model en de lama-gang erbij (en alles van start_platform_dock.py).

  <studio>/.venv/Scripts/python.exe start_platform_lama.py
  - 3D-model: kies "Lama (nek V3)".
  - Gang-maker: klik "Lama 1" of "Lama 2 (hoge stap)". De beelden per seconde staan dan vanzelf goed. Daarna "Live op robot".
Verandert niets aan de bestanden van het team: alleen wat de browser opgestuurd krijgt, is anders.
"""
import json
import sys
import threading
import webbrowser
from pathlib import Path

HIER = Path(__file__).resolve().parent
sys.path.insert(0, str(HIER.parent / 'laadstation'))
sys.dont_write_bytecode = True
import start_platform_dock as dock  # noqa: E402

specs = []
for nr, naam in ((1, 'Lama 1'), (2, 'Lama 2 (hoge stap)')):
    gang = json.loads((HIER / f'gang_lama{nr}.json').read_text(encoding='utf-8'))
    specs.append({'key': f'lama{nr}', 'name': naam, **gang,
                  'summary': f"getraind voor de lama met het afspelen van de robot erbij; {gang['fps']} beelden/s; alleen Live op robot"})

# Besturing (vooruit, draai links, draai rechts): gemaakt door maak_besturing.py
besturing = HIER / 'besturing.json'
b = {}
if besturing.exists():
    b = json.loads(besturing.read_text(encoding='utf-8'))
    for sleutel, naam in (('vooruit', 'Lama vooruit (nieuw)'), ('links', 'Lama draai links'), ('rechts', 'Lama draai rechts')):
        if sleutel in b:
            specs.append({'key': 'lama_' + sleutel, 'name': naam, **b[sleutel], 'summary': f"getraind voor de lama met het afspelen van de robot erbij; {b[sleutel]['fps']} beelden/s; alleen Live op robot"})

# Neushoek stap voor stap: dezelfde gang als "nieuw", alleen de voorpoten zakken (HF = H + neus) en de voorzwaai wordt kleiner (knie max -75 graden)
NEUS = (('neus4', 'Lama nieuw neus +4 mm', '↑ Neus +4'), ('neus0', 'Lama nieuw neus 0 mm', '↑ Neus 0'), ('neusm4', 'Lama nieuw neus -4 mm', '↑ Neus -4'))
neusknoppen = []
for sleutel, naam, knop in NEUS:
    bestand = HIER / f'gang_{sleutel}.json'
    if bestand.exists():
        gang = json.loads(bestand.read_text(encoding='utf-8'))
        specs.append({'key': 'lama_' + sleutel, 'name': naam, **gang, 'summary': f"dezelfde gang als nieuw, voorschouders {gang['HF'] - gang['H']:+d} mm t.o.v. de achterschouders (kleiner = neus lager); {gang['fps']} beelden/s; alleen Live op robot"})
        neusknoppen.append((knop, 'lama_' + sleutel))

STUUR = """  async function lamaRijden(key) {   // Lama besturen: kies de gang en speel hem meteen live (een lopende lus stopt vanzelf)
    const spec = GANG_SPECS.find(s => s.key === key);
    if (!spec) return toast('Deze lama-gang ontbreekt: draai maak_besturing.py.', true);
    let i = variants.findIndex(v => v.name === spec.name);
    if (i < 0) { addBuiltin(spec); i = variants.length - 1; }
    active = i; settings.frames = spec.frames; settings.fps = spec.fps; fpsInput.value = spec.fps; render();
    await playLive();
  }

  async function playLive() {"""
knoppen = [('↑ Vooruit (Lama 1)', 'lama1')] + ([('↑ Vooruit (nieuw)', 'lama_vooruit')] if besturing.exists() and 'vooruit' in b else []) \
    + neusknoppen + [('↺ Draai links', 'lama_links'), ('↻ Draai rechts', 'lama_rechts')]
STUURKNOPPEN = """    h('h3', { text: 'Lama besturen' }),
    h('div', { class: 'row' }, """ + ', '.join(f"mkButton('{naam}', () => lamaRijden('{sleutel}'))" for naam, sleutel in knoppen) + """, mkButton('■ STOP', stopAll)),
    h('p', { class: 'note', text: 'Vink eerst "Robot staat vrij van de grond" aan. Elke knop speelt de gang live op de robot; een andere knop vervangt de vorige. Ook STOP in het rood hieronder werkt.' }),
    h('h3', { text: 'Varianten' }),"""
OKLAMA = """const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const okLama = new Set();   // varianten waarvan de sprongwaarschuwing al bevestigd is (anders vraagt elke stuurknop het opnieuw)"""
SPRONG = "const jumps = findJumps(frames, settings.jump);\n    if (!jumps.length || okLama.has(variant().name)) return true;\n    const ja = confirm(`Er zijn sprongen boven ${settings.jump}° tussen frames (${jumps.map(j => shortName(j.joint)).join(', ')}). Toch doorgaan?`);\n    if (ja) okLama.add(variant().name);\n    return ja;"

dock.BESTANDEN['/web/platform/gait.js'] = ('text/javascript', dock.aangepast('app/web/platform/gait.js', [
    ('export const GANG_SPECS = [', 'export const GANG_SPECS = [\n  ' + ''.join(json.dumps(s) + ',' for s in specs)),
    ('settings.frames = spec.frames;', "settings.frames = spec.frames; if (spec.key.startsWith('lama')) { settings.fps = spec.fps; fpsInput.value = spec.fps; }"),
    # eigen paslengte links en rechts (strideL, strideR) om te draaien
    ('keyframes = [], half = spec.stride / 2, smooth', 'keyframes = [], smooth'),
    ('const foot = (front, phase, leg) => {', "const foot = (front, phase, leg) => { const stride = leg[0] === 'L' ? (spec.strideL ?? spec.stride) : (spec.strideR ?? spec.stride), half = stride / 2;"),
    ('x: xc + half - spec.stride * phase / spec.duty', 'x: xc + half - stride * phase / spec.duty'),
    ('x: xc - half + spec.stride * smooth(u)', 'x: xc - half + stride * smooth(u)'),
    ('const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));', OKLAMA),
    ("const jumps = findJumps(frames, settings.jump);\n    return !jumps.length || confirm(`Er zijn sprongen boven ${settings.jump}° tussen frames (${jumps.map(j => shortName(j.joint)).join(', ')}). Toch doorgaan?`);", SPRONG),
    ('  async function playLive() {', STUUR),
    ("    h('h3', { text: 'Varianten' }),", STUURKNOPPEN)]))
dock.BESTANDEN['/assets/bittle/legs/lama.urdf'] = ('application/xml', (HIER / 'lama.urdf').read_text(encoding='utf-8'))
dock.BESTANDEN['/assets/bittle/legs/lama/Nek_V3.stl'] = ('model/stl', (HIER / 'meshes/Nek_V3.stl').read_bytes())

modellen = dock.platform_server.models
gewoon = modellen.models
modellen.models = lambda: gewoon() + [{'id': 'lama', 'name': 'Lama (nek V3, poten Try 2)', 'urdf': '/assets/bittle/legs/lama.urdf',
                                       'description': 'Nek_V3 van het hardwareteam met een blok als kop. Gewicht, hoek en kop zijn schattingen.'}]

# Het platform bewaart per model een motorindeling. De lama is dezelfde robot, dus die van de gewone Bittle.
from bittle_platform import storage  # noqa: E402
storage.MODELS = storage.MODELS + ('lama',)
lees, schrijf = storage.Store.layouts, storage.Store.put_layout
storage.Store.layouts = lambda self: (lambda r: {**r, 'lama': r['stock']})(lees(self))
storage.Store.put_layout = lambda self, model, layout: schrijf(self, 'stock' if model == 'lama' else model, layout)
if __name__ == '__main__':
    threading.Timer(3, webbrowser.open, ['http://127.0.0.1:8790']).start()
    dock.platform_server.main()
