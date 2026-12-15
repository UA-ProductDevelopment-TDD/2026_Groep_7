"""Maakt de URDF's van het laadstation uit de STL-delen in meshes/.  Gebruik: python maak_urdf.py

Assenstelsel van de URDF (meter): oorsprong in het midden van de basis op de vloer,
x = voorkant van het dock (daar komt de robot vandaan), y = links, z = omhoog.
Alle maten hieronder komen uit de STL-bestanden (mm), niet van een gemeten print.
"""
import math
from pathlib import Path

MAP = Path(__file__).resolve().parent

BASIS_DIK = 2.0            # schijf van de basis
SCHUIF_HOOGTE = 35.0
TONG_MIDDEN = 33.5         # midden van het uiteinde van de tong boven de onderkant van de schuif
TONG_VOORKANT = 23.2       # x van het uiteinde van de tong
GAT_STAP = 12.7            # afstand tussen de gaten in de pilaar
SCHUIF_LAAGSTE = 15.5      # onderkant schuif bij de laagste stand waarin beide pennen passen

# Gekozen standen: naam -> aantal gaten boven de laagste stand
STANDEN = {'laadstation_6cm': 1, 'laadstation_7cm': 2, 'laadstation_11cm': 5}

# Geschatte dichtheid (massief PETG, kg/m3) en volumes uit de STL (cm3). Niet gewogen.
DICHTHEID = 1270
VOLUME = {'basis': 8.16, 'pilaar': 56.57, 'schuif': 9.69}


def m(*mm):
    return ' '.join(f'{v / 1000:.5f}' for v in mm)


def inertie(massa, maat_mm):
    """Inertie van een massieve balk met dezelfde buitenmaten (benadering)."""
    a, b, c = (v / 1000 for v in maat_mm)
    k = massa / 12
    return (f'<inertia ixx="{k * (b * b + c * c):.3e}" iyy="{k * (a * a + c * c):.3e}" '
            f'izz="{k * (a * a + b * b):.3e}" ixy="0" ixz="0" iyz="0"/>')


def link(naam, mesh, mesh_xyz, rpy, botsing, midden, maat, kleur):
    massa = VOLUME[naam] / 1e6 * DICHTHEID
    vormen = ''.join(
        f'\n    <collision><origin xyz="{m(*c)}"/><geometry>{g}</geometry></collision>' for c, g in botsing)
    return f'''  <link name="{naam}">
    <inertial><origin xyz="{m(*midden)}"/><mass value="{massa:.4f}"/>{inertie(massa, maat)}</inertial>
    <visual>
      <origin xyz="{m(*mesh_xyz)}" rpy="{' '.join(f'{v:.6f}' for v in rpy)}"/>
      <geometry><mesh filename="meshes/{mesh}" scale="0.001 0.001 0.001"/></geometry>
      <material name="{naam}_kleur"><color rgba="{kleur}"/></material>
    </visual>{vormen}
  </link>
'''


def doos(x, y, z):
    return f'<box size="{m(x, y, z)}"/>'


def vast(naam, ouder, kind, xyz):
    return f'''  <joint name="{naam}" type="fixed">
    <parent link="{ouder}"/><child link="{kind}"/><origin xyz="{m(*xyz)}"/>
  </joint>
'''


def urdf(naam, gaten):
    z = SCHUIF_LAAGSTE + gaten * GAT_STAP      # onderkant schuif boven de vloer
    half = math.pi / 2
    delen = [
        f'<?xml version="1.0"?>\n<!-- Gemaakt door maak_urdf.py, niet met de hand aanpassen.\n'
        f'     Laadpunt (midden uiteinde tong): {z + TONG_MIDDEN:.1f} mm boven de vloer. -->\n'
        f'<robot name="{naam}">\n',
        link('basis', 'base.STL', (-35, -35, 16), (math.pi, 0, half),
             [((0, 0, 1), '<cylinder radius="0.035" length="0.002"/>')],
             (0, 0, 1), (70, 70, 2), '0.3 0.3 0.3 1'),
        link('pilaar', 'Part1.STL', (-25, -25, BASIS_DIK), (half, 0, half),
             [((0, 0, BASIS_DIK + 75), doos(12, 50, 150))],
             (0, 0, BASIS_DIK + 75), (12, 50, 150), '0.55 0.55 0.6 1'),
        # oorsprong van de link 'schuif' = hart van de pilaar, onderkant van de schuif
        link('schuif', 'schuif.STL', (23.2, -27.2, -115), (0, 0, half),
             [((0, 0, SCHUIF_HOOGTE / 2), doos(16.4, 54.4, SCHUIF_HOOGTE)),
              ((15.7, 0, TONG_MIDDEN), doos(15, 10, 3))],
             (0, 0, SCHUIF_HOOGTE / 2), (16.4, 54.4, SCHUIF_HOOGTE), '1 0.8 0.2 1'),
        '  <link name="laadpunt"/>\n',
        vast('basis_pilaar', 'basis', 'pilaar', (0, 0, 0)),
        vast('pilaar_schuif', 'basis', 'schuif', (0, 0, z)),
        vast('schuif_laadpunt', 'schuif', 'laadpunt', (TONG_VOORKANT, 0, TONG_MIDDEN)),
        '</robot>\n',
    ]
    return ''.join(delen), z + TONG_MIDDEN


if __name__ == '__main__':
    for naam, gaten in STANDEN.items():
        tekst, hoogte = urdf(naam, gaten)
        (MAP / f'{naam}.urdf').write_text(tekst, encoding='utf-8', newline='\n')
        print(f'{naam}.urdf: laadpunt op {hoogte:.1f} mm')
