"""Snelle controle van de logica van dockgedrag.py, zonder PyBullet.  Gebruik: python test_dockgedrag.py

Controleert volgorde en grenzen, niet of het fysiek werkt: daarvoor is sim_dock.py.
"""
import dockgedrag as d

VOORBEELD_POORT = 115.0    # VERZONNEN testwaarde voor de poorthoogte, niet gemeten


class NepRobot:
    def __init__(self, cfg, laadt_na=None):
        self.cfg, self.laadt_na, self.houdingen, self.stappen = cfg, laadt_na, 0, []

    def meet(self):
        return self.cfg.sta_afstand, 0.0, 0.0      # staat al goed

    def loop(self, richting, sec):
        self.stappen.append(richting)

    def draai(self, graden):
        pass

    def zet_houding(self, hoeken):
        assert hoeken, 'onhaalbare houding gevraagd'
        self.houdingen += 1

    def laadt(self):
        return self.laadt_na is not None and self.houdingen >= self.laadt_na


def main():
    for letter, v in d.VARIANTEN.items():
        for poort in (100, 115, 130):        # elke houding van elke beweging moet binnen de gewrichtsgrenzen liggen
            for stekker in d.stekkerbereik(d.Instellingen(0, poort, letter)):
                c = d.Instellingen(stekker, poort, letter)
                basis = d.houdingshoogte(c)
                for naam, punten in d.bewegingen(c):
                    for u, zij, dh in punten:
                        assert v.houding(u, zij, basis + dh, c), (letter, poort, stekker, naam, u, zij, dh)

        cfg = d.Instellingen(0, VOORBEELD_POORT, letter)
        cfg.stekker_hoogte = VOORBEELD_POORT - v.poort_verschil
        meld = []
        r = NepRobot(cfg, laadt_na=20)
        assert d.dock(r, cfg, log=meld.append) and r.stappen == [] and r.houdingen == 20
        meld.clear()
        r = NepRobot(cfg)
        assert d.dock(r, cfg, log=meld.append) is False
        assert sum(m.startswith('poging') for m in meld) == cfg.pogingen and r.stappen == [-1] * cfg.pogingen
        assert meld[-1].startswith('opgegeven')
        try:
            d.positioneer(NepRobot(cfg), d.Instellingen(40, VOORBEELD_POORT, letter))
            raise AssertionError('had moeten weigeren')
        except d.DockPastNiet:
            pass
        print(f'variant {letter} ({v.naam}): houdingen haalbaar, stopt bij laadstroom, probeert {cfg.pogingen}x, '
              f'weigert verkeerde hoogte. OK')


if __name__ == '__main__':
    main()
