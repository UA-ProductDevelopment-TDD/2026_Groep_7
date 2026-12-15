"""Dockgedrag voor de Bittle: ongeveer voor het dock gaan staan en dan met een eigen beweging inklikken.

Lopen (bestaande gang van het team) hoeft niet precies te zijn: op de echte robot loopt die anders dan in de simulatie.
De nauwkeurigheid komt van wat daarna gebeurt. Drie varianten om te vergelijken:

  A  liggen     onderpoten plat (eerst achter, dan voor), lichaam schuift naar voor; opzij en hoger/lager zoeken
  B  staan      voeten blijven staan, lichaam leunt naar voor; opzij en hoger/lager zoeken
  C  kwispelen  als B, maar een keer rustig naar voor terwijl de neus links-rechts gaat

Dit bestand is alleen logica en stuurt niets naar een robot. De robot wordt aangesproken via een object met:

  meet()                 -> (afstand, zij, hoek): mm van poort tot stekker, mm naar rechts van de robot, graden koersfout
  loop(richting, sec)    richting +1 = naar het dock toe, -1 = ervan weg, met GANG
  draai(graden)          op de plaats draaien
  zet_houding(hoeken)    {gewricht: robothoek in hele graden}, zelfde namen en tekens als gait_lab.py. RUSTIG bewegen
  laadt()                -> True als er laadstroom is

Welke laadpunthoogte heb ik nodig?   python dockgedrag.py 115     (115 = gemeten poorthoogte in mm, staand)
"""
import math
import sys
import types
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import maak_urdf

GANG = 'gang1e'   # loopt volgens docs/loop-training.md tot nu toe het best op de robot (alleen met verlengde nek)

# Kinematica komt rechtstreeks uit de code van het team (dev-tools/gait_lab.py), niet overgetypt.
sys.dont_write_bytecode = True
try:
    import pybullet  # noqa: F401
except ImportError:   # gait_lab heeft pybullet alleen voor zijn simulator nodig, niet voor de kinematica
    sys.modules['pybullet'] = types.ModuleType('pybullet')
sys.path.insert(0, str(Path(__file__).resolve().parents[3]
                       / 't3-ux-ui/Bittle_Studio-master/Bittle_Studio-master/dev-tools'))
import gait_lab  # noqa: E402

SPEC = gait_lab.SPECS[GANG]
# Laadpunthoogtes die de pilaar met gaten om de 12,7 mm toelaat (mm boven de vloer, uit de STL's)
SCHUIFSTANDEN = [round(maak_urdf.SCHUIF_LAAGSTE + k * maak_urdf.GAT_STAP + maak_urdf.TONG_MIDDEN, 1) for k in range(9)]

SCHOUDER_PLAT = 101.0    # mm voorschouder boven de knie-as in variant A
HOOGTE_STAAN = 135.0     # mm achterschouder boven de voet in variant B en C (lager haalt de voorknie niet)


@dataclass
class Instellingen:
    stekker_hoogte: float            # mm boven de vloer (laadpunt in de URDF of zelf gemeten)
    poort_hoogte: float              # mm boven de vloer, robot stil en rechtop. [ONBEKEND]: meten
    variant: str = 'A'
    opzij: bool = True              # False: alleen naar voor en op en neer zoeken (A en B)
    pogingen: int = 3
    rondes: int = 2                  # zo vaak wordt het zoekpatroon herhaald voor hij opnieuw gaat staan
    sta_afstand: float = 20.0        # mm van poort tot stekker waar hij ongeveer gaat staan
    zij_marge: float = 8.0           # mm, "ongeveer recht voor het dock"
    hoek_marge: float = 6.0          # graden
    draai: float = 12.0              # A: mm dat links en rechts verschillend schuiven (draait de neus opzij)
    rol_plat: float = 8.0            # A: mm dat een voorknie van de grond komt (rolt de neus opzij)
    rol_staan: float = 10.0          # B, C: mm verschil tussen linker- en rechterpoten
    scheef: float = 0.0              # A: mm vaste scheefstand van de knieen, + = neus naar rechts (tegen wegtrekken)
    stap_sec: float = 0.2            # lange loopstap
    korte_stap_sec: float = 0.05


class DockPastNiet(Exception):
    pass


def _poot(x, h):
    """(schouder, knie) met de knie zo laag mogelijk, voet x mm voor en h mm onder de schouder. None = onhaalbaar."""
    opties = [r for r in (gait_lab.foot_to_robot(x, -h, 1), gait_lab.foot_to_robot(x, -h, -1)) if r]
    return min(opties, key=lambda r: gait_lab.robot_to_foot(*r)[3]) if opties else None


def _houding(voet):
    """voet(voorpoot, kant) -> (schouder, knie). None als een poot er niet bij kan of een gewricht zijn grens haalt."""
    hoeken = {}
    for _, (naam, voor, kant) in gait_lab.LEGS.items():
        r = voet(voor == 1, kant)
        if r is None:
            return None
        for gewricht, waarde in ((f'{naam}-shoulder-joint', r[0]), (f'{naam}-knee-joint', r[1])):
            laag, hoog = gait_lab.bounds(gewricht)
            if not laag <= waarde <= hoog:
                return None
            hoeken[gewricht] = round(waarde)        # de robot krijgt hele graden
    return hoeken


def rechtop():
    """Stilstand op de voetplaatsen van de gang."""
    return _houding(lambda voor, _: gait_lab.foot_to_robot(
        SPEC['xcF' if voor else 'xcR'], -(SPEC['HF' if voor else 'H']), SPEC['kFront' if voor else 'kRear']))


def plat(u, zij=0.0, schouder=SCHOUDER_PLAT, cfg=None):
    """Liggend op de onderpoten. u: lichaam zoveel mm voor de knieen. zij: -1..1, + = neus naar rechts van de robot.
    schouder: hoogte van de voorschouder boven de knie-as; de achterknieen blijven altijd op de grond."""
    draai = zij * cfg.draai + cfg.scheef if cfg else 0.0
    rol = zij * cfg.rol_plat if cfg else 0.0

    def voet(voor, kant):
        kx = -(u + kant * draai)                        # knie t.o.v. de schouder
        h = math.sqrt(max(gait_lab.UPPER ** 2 - kx ** 2, 0))     # schouder boven een knie die op de grond ligt
        if voor:
            h = schouder + kant * rol                   # voorknie mag van de grond: zo stel je hoogte en rol in
        return _poot(kx + gait_lab.LOWER, h)

    return _houding(voet)


def staand(u, zij=0.0, hoogte=HOOGTE_STAAN, cfg=None):
    """Voeten op de plaats van de gang. u: lichaam zoveel mm naar voor. zij: -1..1, + = neus naar rechts van de robot."""
    rol = zij * cfg.rol_staan if cfg else 0.0

    def voet(voor, kant):
        h = hoogte - (SPEC['H'] - SPEC['HF'] if voor else 0) + kant * rol / 2
        return gait_lab.foot_to_robot(SPEC['xcF' if voor else 'xcR'] - u, -h, SPEC['kFront' if voor else 'kRear'])

    return _houding(voet)


NEUS_LAAG = 20.0     # mm dat de voorkant onderweg lager blijft dan waterpas: zo valt hij niet achterover
U_OVERGANG = 25.0    # lichaam zoveel mm voor de knieen bij het gaan liggen en opstaan


def _diepte(schouder, knie):
    _, voet, _, kniehoogte = gait_lab.robot_to_foot(schouder, knie)
    return -min(voet, kniehoogte)


def waterpas(van, naar, n=12):
    """Tussenhoudingen waarbij voor en achter samen zakken. Gewoon de hoeken mengen kan niet: de voorknie gaat van
    gebogen naar achter tot gebogen naar voor, en halverwege is het voorbeen dan gestrekt (robot kantelt achterover)."""
    pad, vorige = [], dict(van)
    for i in range(1, n + 1):
        t, stand = i / n, {}
        for _, (naam, voor, _) in gait_lab.LEGS.items():
            sk, kk = f'{naam}-shoulder-joint', f'{naam}-knee-joint'
            h = (1 - t) * _diepte(van[sk], van[kk]) + t * _diepte(naar[sk], naar[kk])
            if voor == 1:
                h -= NEUS_LAAG * math.sin(math.pi * t)
            knie = (1 - t) * van[kk] + t * naar[kk]
            laag, hoog = gait_lab.bounds(sk)
            kan = [x / 2 for x in range(2 * laag, 2 * hoog + 1)]
            goed = [x for x in kan if abs(_diepte(x, knie) - h) < 1.2]
            verwacht = vorige[sk] + (naar[sk] - vorige[sk]) / (n - i + 1)
            x = min(goed, key=lambda x: abs(x - verwacht)) if goed else min(kan, key=lambda x: abs(_diepte(x, knie) - h))
            stand[sk], stand[kk] = round(x), round(knie)
        pad.append(stand)
        vorige = stand
    return pad


def liggen_van_staan(cfg):
    """Van de stand van de gang (Gang 1e) naar liggen met de onderpoten plat."""
    return waterpas(rechtop(), plat(U_OVERGANG, 0, SCHOUDER_PLAT, cfg)) + [plat(0, 0, SCHOUDER_PLAT, cfg)]


def staan_van_liggen(cfg):
    """Terug naar de stand van de gang: dezelfde weg omgekeerd."""
    lig = plat(U_OVERGANG, 0, SCHOUDER_PLAT, cfg)
    return [lig] + waterpas(rechtop(), lig)[::-1][1:] + [rechtop()]


# Liggend kruipen: gevonden door in de sim veel varianten te proberen (ongeveer 2 cm vooruit per cyclus, ook met
# servospeling). Niet op de robot getest. Per voor/achterpoten: schouderslag, knieslag (graden), fase van de knie,
# verschuiving van de rusthouding. fase_achter: hoeveel de achterpoten voorlopen (deel van een cyclus).
KRUIP = {'voor': (3.1, 0.8, 0.107, -4.2), 'achter': (12.3, 10.4, 0.879, -0.5), 'fase_achter': 0.844, 'u': -2.4}
KRUIP_STANDEN = 6


def kruipen(cfg):
    """Een kruipcyclus liggend, links en rechts gelijk: KRUIP_STANDEN houdingen na elkaar."""
    basis = plat(KRUIP['u'], 0, SCHOUDER_PLAT, cfg)
    cyclus = []
    for k in range(KRUIP_STANDEN):
        stand = {}
        for _, (naam, voor, _) in gait_lab.LEGS.items():
            a_schouder, a_knie, fase_knie, weg = KRUIP['voor' if voor == 1 else 'achter']
            t = k / KRUIP_STANDEN + (0 if voor == 1 else KRUIP['fase_achter'])
            for soort, hoek in (('shoulder', basis[f'{naam}-shoulder-joint'] + weg + a_schouder * math.sin(2 * math.pi * t)),
                                ('knee', basis[f'{naam}-knee-joint'] - weg + a_knie * math.sin(2 * math.pi * (t + fase_knie)))):
                gewricht = f'{naam}-{soort}-joint'
                laag, hoog = gait_lab.bounds(gewricht)
                stand[gewricht] = round(min(hoog, max(laag, hoek)))
        cyclus.append(stand)
    return cyclus


@dataclass
class Variant:
    naam: str
    poort_verschil: float            # mm dat de poort lager ligt dan staand (uit de physics-sim / kinematica)
    per_mm: float                    # mm poort omhoog per mm houding omhoog
    basis: float                     # houdingshoogte waarbij dat geldt
    dh_grens: tuple                  # zo ver mag de houding lager / hoger
    achter: float                    # u: beginstand
    voor: float                      # u: verste stand
    hoog: float                      # zo veel hoger en lager wordt er gezocht
    klaarzetten: Callable            # -> houdingen om van rechtop naar de beginstand te gaan
    houding: Callable                # (u, zij, hoogte, cfg) -> hoeken
    kwispel: bool = False


VARIANTEN = {
    'A': Variant('liggen', 32.0, 0.75, SCHOUDER_PLAT, (-3, 6), -25, 35, 4, liggen_van_staan, plat),
    'B': Variant('staan', SPEC['H'] - HOOGTE_STAAN, 1.0, HOOGTE_STAAN, (-1, 1), -30, 18, 2,
                 lambda cfg: [staand(0)], staand),
    'C': Variant('kwispelen', SPEC['H'] - HOOGTE_STAAN, 1.0, HOOGTE_STAAN, (-1, 1), -30, 18, 2,
                 lambda cfg: [staand(0)], staand, kwispel=True),
}


def stekkerbereik(cfg):
    """Laadpunthoogtes die bij deze poort en variant passen."""
    v = VARIANTEN[cfg.variant]
    midden = cfg.poort_hoogte - v.poort_verschil
    return midden + v.dh_grens[0] * v.per_mm, midden + v.dh_grens[1] * v.per_mm


def houdingshoogte(cfg):
    """Houdingshoogte die de poort op de stekker brengt."""
    v = VARIANTEN[cfg.variant]
    laag, hoog = stekkerbereik(cfg)
    if not laag <= cfg.stekker_hoogte <= hoog:
        raise DockPastNiet(f'Laadpunt op {cfg.stekker_hoogte:.0f} mm past niet bij een poort op {cfg.poort_hoogte:.0f} mm '
                           f'(variant {cfg.variant}). Zet het laadpunt tussen {laag:.0f} en {hoog:.0f} mm.')
    return v.basis + (cfg.stekker_hoogte - (cfg.poort_hoogte - v.poort_verschil)) / v.per_mm


def beste_schuifstand(cfg):
    """De gatenstand die in het bereik valt, het dichtst bij het midden, of None."""
    laag, hoog = stekkerbereik(cfg)
    kan = [s for s in SCHUIFSTANDEN if laag <= s <= hoog]
    return min(kan, key=lambda s: abs(s - (cfg.poort_hoogte - VARIANTEN[cfg.variant].poort_verschil))) if kan else None


def _pad(van, naar, stap):
    """Tussenstanden van 'van' (niet meegerekend) tot en met 'naar'."""
    n = max(1, math.ceil(abs(naar - van) / stap))
    return [van + (naar - van) * i / n for i in range(1, n + 1)]


def bewegingen(cfg):
    """Het zoekgedrag als lijst (naam, [(u, zij, dh), ...]). Elk blok is ook een knop in maak_testknoppen.py."""
    v = VARIANTEN[cfg.variant]
    d = v.hoog
    if v.kwispel:
        blokken = []
        for naam, dh in (('midden', 0.0), ('lager', -d), ('hoger', d)):
            punten = [(v.achter, 0.0, dh)]
            punten += [(u, z, dh) for u in _pad(v.achter, v.voor, 10) for z in (1.0, 0.0, -1.0, 0.0)]
            punten += [(u, 0.0, dh) for u in _pad(v.voor, v.achter, 9)]
            blokken.append((f'kwispel {naam}', punten))
        return blokken
    groepen = (('recht en beetje opzij', ((0, 0), (.5, 0), (-.5, 0))),
               ('ver opzij', ((1, 0), (-1, 0))),
               ('lager', ((0, -d), (.5, -d), (-.5, -d))),
               ('hoger', ((0, d), (.5, d), (-.5, d))))
    if not cfg.opzij:                                                        # alleen op en neer, ook een stap verder
        groepen = tuple((naam, ((0, dh),)) for naam, dh in
                        (('midden', 0), ('lager', -d), ('hoger', d), ('nog lager', -2 * d), ('nog hoger', 2 * d)))
    blokken = []
    for naam, sweeps in groepen:
        punten = []
        for zij, dh in sweeps:
            punten += [(v.achter, zij, dh)]                                  # achteraan de nieuwe stand aannemen
            punten += [(u, zij, dh) for u in _pad(v.achter, v.voor, 10)]     # naar de stekker
            punten += [(u, zij, dh) for u in _pad(v.voor, v.achter, 30)]     # terug
        blokken.append((naam, punten))
    return blokken


def voor_gaan_staan(robot, cfg, max_beurten=80):
    """Ongeveer recht voor het dock komen met de camera en de gang. True als dat gelukt is."""
    robot.zet_houding(rechtop())
    for _ in range(max_beurten):
        afstand, zij, hoek = robot.meet()
        recht = abs(zij) <= cfg.zij_marge and abs(hoek) <= cfg.hoek_marge
        rest = afstand - cfg.sta_afstand
        if recht and abs(rest) <= 12:
            return True
        if rest < -12 or (rest < 15 and not recht):     # te dicht om nog bij te sturen: terug, opnieuw richten
            if abs(hoek) > cfg.hoek_marge:
                robot.draai(-hoek)
            robot.loop(-1, cfg.stap_sec * 2)
            continue
        gewenst = max(-30, min(30, math.degrees(math.atan2(zij, max(rest, 40)))))
        if abs(gewenst - hoek) > 1:
            robot.draai(gewenst - hoek)
        if rest > 12:
            robot.loop(1, cfg.stap_sec if rest > 60 else cfg.korte_stap_sec)
    return False


def positioneer(robot, cfg, log=print):
    """Het eigen gedrag, vanaf 'staat ongeveer voor het dock'. True = aan het laden (robot blijft zo staan of liggen)."""
    v = VARIANTEN[cfg.variant]
    basis = houdingshoogte(cfg)
    log(f'klaarzetten ({v.naam})')
    for hoeken in v.klaarzetten(cfg):
        robot.zet_houding(hoeken)
    for naam, punten in bewegingen(cfg) * cfg.rondes:
        log(naam)
        for u, zij, dh in punten:
            robot.zet_houding(v.houding(u, zij, basis + dh, cfg))
            if robot.laadt():
                log('aan het laden: stil blijven')
                return True
    log('niets gevonden: rechtstaan')
    for hoeken in (staan_van_liggen(cfg) if cfg.variant == 'A' else [rechtop()]):
        robot.zet_houding(hoeken)
    return False


def dock(robot, cfg, log=print):
    """Volledige procedure na een laadverzoek uit software. True = aan het laden."""
    houdingshoogte(cfg)     # eerst: kan dit wel? Zo niet, niet eens vertrekken.
    for poging in range(1, cfg.pogingen + 1):
        log(f'poging {poging}: ongeveer recht voor het dock gaan staan')
        if not voor_gaan_staan(robot, cfg):
            log('aanloop niet gevonden')
        elif positioneer(robot, cfg, log):
            return True
        robot.zet_houding(rechtop())
        robot.loop(-1, 1.0)
    log('opgegeven: meld aan de gebruiker')
    return False


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Gebruik: python dockgedrag.py <poorthoogte in mm, staand>')
    for letter, v in VARIANTEN.items():
        cfg = Instellingen(0, float(sys.argv[1]), letter)
        laag, hoog = stekkerbereik(cfg)
        beste = beste_schuifstand(cfg)
        advies = f'schuif op {beste} mm' if beste else 'geen gatenstand past, maak een eigen hoogte'
        print(f'variant {letter} ({v.naam}): laadpunt tussen {laag:.0f} en {hoog:.0f} mm -> {advies}')
