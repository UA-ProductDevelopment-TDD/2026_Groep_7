"""Make printable ArUco markers (DICT_4X4_50) for the Bittle platform: one PNG per id and one A4 PDF with all of them.

    python dev-tools/make_markers.py --ids 0 1 2 --size-cm 10 [--out platform-data/markers]

The PDF is made at 300 dpi, so print it at 100% ("actual size", not "fit to page"); the black square of each marker is
then exactly --size-cm wide. Measure it with a ruler and put that number in the map (size_m).
"""
import argparse
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
DPI = 300
A4_MM = (210, 297)
MODULES = 6  # a 4x4 marker is 4 data modules plus a black border of one module on each side


def px(cm):
    return round(cm / 2.54 * DPI)


def font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def marker_tile(marker_id, size_cm, reserve=False):
    """RGB picture: white border (one module wide), the marker, and 'id N' with 'Bittle marker' under it."""
    side = px(size_cm)  # the black square is exactly this wide (to within one pixel of 1/300 inch)
    small = cv2.aruco.generateImageMarker(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50), marker_id, MODULES)
    bitmap = cv2.resize(small, (side, side), interpolation=cv2.INTER_NEAREST)
    border = side // MODULES // 2  # white border: half a module, 0.8 cm for a 10 cm marker
    label_height = 80
    tile = Image.new('RGB', (side + 2 * border, side + 2 * border + label_height), 'white')
    tile.paste(Image.fromarray(np.asarray(bitmap)).convert('RGB'), (border, border))
    draw = ImageDraw.Draw(tile)
    text = f'reserve · id {marker_id}' if reserve else f'id {marker_id}  -  Bittle marker  -  {size_cm:g} cm'
    size = max(18, label_height // 2)
    while draw.textlength(text, font(size)) > tile.width - 10 and size > 10:
        size -= 2
    draw.text((tile.width // 2, side + 2 * border + label_height // 2 - border // 2), text, fill='black',
              font=font(size), anchor='mm')
    return tile


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--ids', type=int, nargs='+', default=[0, 1, 2, 3], help='marker numbers, 0 to 49')
    parser.add_argument('--size-cm', type=float, default=10., help='side of the black square in cm (default 10)')
    parser.add_argument('--extra', default='', help='spare markers after the main ones, as a range such as 16-27 '
                        '(caption "reserve - id N")')
    parser.add_argument('--pdf-name', default='markers-a4.pdf', help='file name of the PDF')
    parser.add_argument('--no-png', action='store_true', help='do not write the PNG files')
    parser.add_argument('--out', type=Path, default=ROOT / 'platform-data' / 'markers', help='output folder')
    args = parser.parse_args()
    if any(not 0 <= i <= 49 for i in args.ids) or len(set(args.ids)) != len(args.ids):
        sys.exit('ids must be different numbers from 0 to 49')
    if not 2 <= args.size_cm <= 25:
        sys.exit('size-cm must be between 2 and 25 (it has to fit on an A4 page)')
    extra = []
    if args.extra:
        low, _, high = args.extra.partition('-')
        extra = list(range(int(low), int(high or low) + 1))
        if any(not 0 <= i <= 49 for i in extra) or set(extra) & set(args.ids):
            sys.exit('--extra: ids from 0 to 49, different from --ids')
    args.out.mkdir(parents=True, exist_ok=True)
    tiles = []
    for marker_id in args.ids:
        tile = marker_tile(marker_id, args.size_cm)
        if not args.no_png:
            tile.save(args.out / f'marker-{marker_id:02d}.png', dpi=(DPI, DPI))
        tiles.append(tile)
    tiles += [marker_tile(i, args.size_cm, reserve=True) for i in extra]
    page_w, page_h = (round(mm / 25.4 * DPI) for mm in A4_MM)
    gap = px(.5)
    pages, page, x, y, row = [], None, gap, gap, 0
    for tile in tiles:
        if page is not None and x + tile.width > page_w - gap:  # next row
            x, y, row = gap, y + row + gap, 0
        if page is None or y + tile.height > page_h - gap:  # next page
            page = Image.new('RGB', (page_w, page_h), 'white')
            pages.append(page)
            x, y, row = gap, gap, 0
        page.paste(tile, (x, y))
        x += tile.width + gap
        row = max(row, tile.height)
    pages[0].save(args.out / args.pdf_name, 'PDF', resolution=DPI, save_all=True, append_images=pages[1:])
    print(f'{len(tiles)} markers of {args.size_cm:g} cm in {args.out} (PNG per id and {args.pdf_name}, {len(pages)} page(s)); '
          'print the PDF at 100%.')


if __name__ == '__main__':
    main()

