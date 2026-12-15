"""lama.urdf = het Try 2-model van het team (lange poten), met de kop vervangen door Nek_V3 + fixator + een blok als kop.

SCHATTINGEN [ONBEKEND tot gewogen en gemeten]: gewichten, nekhoek, maten van de kop en hoe de nek gedraaid zit.
De fixator telt alleen mee in het gewicht; hoe hij vastzit is niet bekend, dus hij is niet getekend.
Gebruik:  python maak_lama_urdf.py
"""
import math
import re
from pathlib import Path

import lama_sim as L

HIER = Path(__file__).resolve().parent
TOTAAL_KG, NEK_KG, HOEK = (L.LAMA[k][2] for k in ('totaal_kg', 'nek_kg', 'hoek_deg'))
KOP_KG = TOTAAL_KG - NEK_KG
h, LENGTE = math.radians(HOEK), L.NEK_LENGTE


def punt(afstand):   # plek op de as van de nek, in het assenstelsel van head-link (+x = vooruit)
    return (afstand * math.sin(h), 0., afstand * math.cos(h))


nek, kop = punt(LENGTE / 2), punt(LENGTE + .015)
massa = NEK_KG + KOP_KG
com = tuple((NEK_KG * a + KOP_KG * b) / massa for a, b in zip(nek, kop))
d2 = sum(m * ((a[0] - com[0]) ** 2 + (a[2] - com[2]) ** 2) for m, a in ((NEK_KG, nek), (KOP_KG, kop)))
dwars = NEK_KG * LENGTE ** 2 / 12 + d2
xyz = lambda v: ' '.join(f'{c:.4f}' for c in v)

mesh = f'<origin xyz="0 0 0" rpy="0 {h:.4f} 0" />\n      <geometry><mesh filename="lama/Nek_V3.stl" scale="0.001 0.001 0.001" /></geometry>'
blok = f'<origin xyz="{xyz(punt(LENGTE + .015))}" rpy="0 0 0" />\n      <geometry><box size="0.060 0.044 0.044" /></geometry>'
LINK = f"""<link name="head-link">
    <inertial>
      <origin xyz="{xyz(com)}" rpy="0 0 0" />
      <mass value="{massa:.4f}" />
      <inertia ixx="{dwars:.3e}" iyy="{dwars:.3e}" izz="3.0e-05" ixy="0" iyz="0" ixz="0" />
    </inertial>
    <visual>
      {mesh}
    </visual>
    <visual>
      {blok}
    </visual>
    <collision>
      {mesh}
    </collision>
    <collision>
      {blok}
    </collision>
  </link>"""

bron = (L.STUDIO / 'robot-models/bittle/legs/bittle-try2.urdf').read_text(encoding='utf-8')   # lange poten (Try 2), zoals de sim
tekst, n = re.subn(r'<link name="head-link">.*?</link>', lambda _: LINK, bron, flags=re.S)
assert n == 1, 'head-link niet gevonden'
for grens in ('2.18166', '1.39626'):   # meer kniebereik voor het 3D-model, zoals start_platform_dock.py
    tekst = tekst.replace(f'lower="-{grens}"', 'lower="-3.8"').replace(f'upper="{grens}"', 'upper="3.8"')
(HIER / 'lama.urdf').write_text(tekst, encoding='utf-8')
print(f'lama.urdf: nek+kop {massa * 1000:.0f} g, zwaartepunt ervan {com[0] * 1000:.0f} mm voor en {com[2] * 1000:.0f} mm boven het nekgewricht')
