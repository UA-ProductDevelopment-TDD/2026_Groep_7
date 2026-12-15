"""Start het Bittle Platform van het team, aangepast voor het docken. Verandert niets aan hun bestanden.

  ../../../t3-ux-ui/Bittle_Studio-master/Bittle_Studio-master/.venv/Scripts/python.exe start_platform_dock.py

Alleen wat de browser opgestuurd krijgt, is anders:
  1. bittle.urdf: meer kniebereik voor de 3D-robot. Anders kapt hij een voorknie voorbij -35 af, terwijl Gang 1e
     op -51 staat, en de echte robot krijgt wat de 3D-robot toont.
  2. link.js: bij het verbinden en na "Motoren uit" gaat vanzelf gb (gyro uit) naar de robot. De robot onthoudt dat
     niet, en zet na "Motoren uit" de gyro bij het volgende commando weer aan. Spraak en aanraaksensor zet je eenmalig
     uit met Xa en Xb (zie README). Niet XAd sturen: dat zet de spraakmodule weer aan.
     Bij het verbinden vraagt het ook ? (versie) en X? (welke modules aan staan).
  3. main.js: alles wat naar en van de robot gaat, komt in robotlog.txt (deze map, niet in de repo), om te kunnen
     nakijken wat de robot zelf meldt. De losse houdingen van een beweging (I-pakketten) niet.
"""
import sys
import threading
import webbrowser
from datetime import datetime
from pathlib import Path

STUDIO = Path(__file__).resolve().parents[3] / 't3-ux-ui/Bittle_Studio-master/Bittle_Studio-master'
sys.path.insert(0, str(STUDIO / 'app'))
sys.dont_write_bytecode = True
import platform_server  # noqa: E402
from fastapi import Request, Response  # noqa: E402

LOG = Path(__file__).with_name('robotlog.txt')


def aangepast(bestand, vervangingen):
    tekst = (STUDIO / bestand).read_text(encoding='utf-8')
    for oud, nieuw in vervangingen:
        if oud not in tekst:
            raise SystemExit(f'{bestand} is veranderd: "{oud}" staat er niet meer in. Pas start_platform_dock.py aan.')
        tekst = tekst.replace(oud, nieuw)
    return tekst


RUSTIG = """await sendCommand('gb', 'Dock: gyro uit');"""

BIJ_VERBINDEN = RUSTIG + """ await sleep(300); await sendCommand('?', 'Dock: versie'); await sleep(300); await sendCommand('X?', 'Dock: modules');"""
NAAR_LOG = """
robot.link.addEventListener('log', ({ detail }) => {
  if (!detail.message.startsWith('I ·')) fetch('/dock-log', { method: 'POST', body: `${detail.kind}  ${detail.message}` }).catch(() => {});
});
"""

BESTANDEN = {
    '/web/platform/main.js': ('text/javascript', (STUDIO / 'app/web/platform/main.js').read_text(encoding='utf-8') + NAAR_LOG),
    '/assets/bittle/bittle.urdf':('application/xml', aangepast('robot-models/bittle/bittle.urdf', [
        ('lower="-2.18166" upper="2.18166"', 'lower="-3.8" upper="3.8"')])),
    '/web/bittle-link/link.js': ('text/javascript', aangepast('app/web/bittle-link/link.js', [
        ("if (developerMode) await sendCommand('gb', 'Developer mode (on connect)');",
         "developerMode = true; " + BIJ_VERBINDEN),
        ("await sendCommand(command, origin);\n    // gb/gB",
         "await sendCommand(command, origin);\n    if (command === 'd') { await sleep(1500); " + RUSTIG + " }\n    // gb/gB")])),
}


@platform_server.app.middleware('http')
async def voor_het_dock(request, call_next):
    if request.url.path in BESTANDEN:
        soort, tekst = BESTANDEN[request.url.path]
        return Response(tekst, media_type=soort, headers={'Cache-Control': 'no-store'})
    return await call_next(request)


@platform_server.app.post('/dock-log')
async def dock_log(request: Request):
    regel = (await request.body()).decode('utf-8', 'replace')[:300].replace('\n', ' ')
    with LOG.open('a', encoding='utf-8') as bestand:
        bestand.write(f'{datetime.now():%H:%M:%S}  {regel}\n')
    return Response(status_code=204)


if __name__ == '__main__':
    threading.Timer(3, webbrowser.open, ['http://127.0.0.1:8790']).start()
    platform_server.main()
