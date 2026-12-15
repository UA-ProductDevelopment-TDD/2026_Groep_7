"""Zet de gekozen gangen in besturing.json, dat start_platform_lama.py in de Gang-maker zet als Lama besturen.
  python maak_besturing.py <vooruit.json> <draai_links.json>
De draai-rechts-gang is de draai-links-gang met links en rechts omgewisseld.
"""
import json
import sys
from pathlib import Path

HIER = Path(__file__).resolve().parent
laad = lambda f: json.loads(Path(f).read_text(encoding='utf-8'))
vooruit, links = laad(sys.argv[1]), laad(sys.argv[2])
rechts = {**links, 'strideL': links['strideR'], 'strideR': links['strideL']}
(HIER / 'besturing.json').write_text(json.dumps({'vooruit': vooruit, 'links': links, 'rechts': rechts}, indent=1), encoding='utf-8')
print('besturing.json: vooruit %s mm, links %s/%s mm, rechts %s/%s mm' % (vooruit['stride'], links['strideL'], links['strideR'], rechts['strideL'], rechts['strideR']))
