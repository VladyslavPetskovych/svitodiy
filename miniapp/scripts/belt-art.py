"""
Приймальна скриня конвеєра (спрайт 24×22) — з тих самих дощок, що й стрічка.

  python scripts/belt-art.py              → art/belt/crate.png
  python scripts/belt-art.py --preview    → ще й art/belt/preview.png (скриня поруч зі стрічкою, ×8)
  node scripts/gen-island-art.mjs         → потім зібрати її в sprites.png

Стрічку малює рушій (walk/belts.js → drawBeltCell) барвами ряду «Conveyor belts (wooden)» еталонного аркуша:
темні горіхові планки, помаранчеві борти, залізні скоби, жовта стрілка. Скриню складаємо з того самого:
борти-обвідка згори (відкрита, у ній улов), спереду — темні планки в помаранчевій рамі зі скобами,
посередині — жовта стрілка «сюди». Палітра C — та сама, що C у walk/belts.js: міняєш там — міняй і тут.
"""
import sys
from pathlib import Path
from PIL import Image

C = {
    'out': '#2b1a0e',
    'rail': '#b8682c',
    'railHi': '#e3954a',
    'belt': '#3d2c20',
    'slat': '#2a1e15',
    'slatHi': '#54402e',
    'arrow': '#f0c04c',
    'arrowLo': '#a8792a',
    'iron': '#cfc8b8',
    'ironLo': '#6a625a',
}
W, H = 24, 22


def rgb(col):
    return tuple(int(col[i:i + 2], 16) for i in (1, 3, 5)) + (255,)


def crate():
    im = Image.new('RGBA', (W, H)); p = im.load()

    def s(x, y, col):
        if 0 <= x < W and 0 <= y < H: p[x, y] = rgb(col)

    def hline(x0, x1, y, col):
        for x in range(x0, x1 + 1): s(x, y, col)

    def vline(x, y0, y1, col):
        for y in range(y0, y1 + 1): s(x, y, col)

    # ── Верх: відкрита скриня, борт по колу (як борт стрічки: темний край + помаранчева дошка). ──
    hline(1, 22, 0, C['out'])
    hline(1, 22, 1, C['rail'])
    for x in range(1, 23, 4): s(x + 1, 1, C['railHi'])  # відблиск через 4 px, як на борті стрічки
    vline(0, 1, 21, C['out']); vline(23, 1, 21, C['out'])
    vline(1, 2, 6, C['rail']); vline(22, 2, 6, C['rail'])
    hline(2, 21, 2, C['out'])  # внутрішній край: глибина
    vline(2, 2, 6, C['out']); vline(21, 2, 6, C['out'])
    # Дно всередині — поперечні планки, як на стрічці.
    for y in range(3, 7):
        for x in range(3, 21):
            k = x % 4
            s(x, y, C['slat'] if k == 0 else C['slatHi'] if k == 1 else C['belt'])
    hline(3, 20, 3, C['slat'])  # тінь від заднього борту
    # Улов: дві рибини (як на стрічці — тільце вздовж, хвіст, око) і камінці праворуч.
    def fish(fx, fy, back, belly, eye_right):
        """Рибина на два рядки: спинка й черевце, хвіст «ластівкою», око біля морди."""
        step = 1 if eye_right else -1
        for i in range(5):
            s(fx + i * step, fy, back); s(fx + i * step, fy + 1, belly)
        s(fx + 3 * step, fy, '#1b1410')  # око
        s(fx - step, fy - 1, back); s(fx - step, fy + 2, back)  # хвіст
        s(fx + 5 * step, fy + 1, back)  # морда

    fish(5, 4, '#5d7d96', '#c9d6de', True)
    fish(15, 5, '#a3341f', '#e8885a', False)
    for (x, y, col) in ((17, 4, '#b5b9bb'), (18, 4, '#8d9296'), (19, 4, '#6b7074'), (19, 6, '#a2a6a8'), (20, 6, '#6b7074')):
        s(x, y, col)
    # Передній борт згори (верх передньої стінки) зі скобами.
    hline(1, 22, 7, C['rail'])
    for x in range(1, 23, 4): s(x + 1, 7, C['railHi'])
    hline(0, 23, 8, C['out'])

    # ── Передня стінка: темні горизонтальні планки в помаранчевій рамі. ──
    for y in range(9, 21):
        for x in range(3, 21):
            r = (y - 9) % 4
            s(x, y, C['slatHi'] if r == 0 else C['slat'] if r == 3 else C['belt'])
        # Кутові стовпчики — помаранчева дошка зі світлим ребром.
        s(1, y, C['railHi']); s(2, y, C['rail']); s(21, y, C['rail']); s(22, y, C['railHi'] if y % 4 == 1 else C['rail'])
    # Поперечна дошка-пояс посередині, як борт стрічки.
    hline(3, 20, 15, C['rail'])
    for x in range(3, 21, 4): s(x + 1, 15, C['railHi'])
    hline(3, 20, 16, C['out'])
    # Залізні скоби на кутах і на поясі.
    for (x, y) in ((1, 9), (21, 9), (1, 19), (21, 19)):
        s(x, y, C['iron']); s(x + 1, y, C['iron']); s(x, y + 1, C['ironLo']); s(x + 1, y + 1, C['ironLo'])
    for x in (5, 18):
        s(x, 15, C['iron']); s(x, 16, C['ironLo'])
    # Жовта стрілка «сюди» (шеврон униз, як на стрічці: вістря попереду, тінь позаду).
    chevron = ((10, 11), (13, 11), (11, 12), (12, 12))
    for (x, y) in chevron: s(x, y - 1, C['arrowLo'])
    for (x, y) in chevron: s(x, y, C['arrow'])
    hline(1, 22, 21, C['out'])
    s(0, 21, C['out']); s(23, 21, C['out'])
    return im


def belt_cell(im, X, Y, d, open_sides, phase=0):
    """Копія drawBeltCell з walk/belts.js — лише для прев'ю."""
    p = im.load(); CELL = 8
    DIRS = [(1, 0), (0, 1), (-1, 0), (0, -1)]

    def px(x, y, col): p[X + x, Y + y] = rgb(col)
    for y in range(CELL):
        for x in range(CELL): px(x, y, C['belt'])
    dx, dy = DIRS[d]
    for y in range(CELL):
        for x in range(CELL):
            q = x if dx > 0 else CELL - 1 - x if dx < 0 else y if dy > 0 else CELL - 1 - y
            k = (q - phase) % 4
            if k < 2: px(x, y, C['slat'] if k == 0 else C['slatHi'])
    for side in range(4):
        if side in open_sides: continue
        for i in range(CELL):
            ox, oy, ix, iy = ((CELL - 1, i, CELL - 2, i) if side == 0 else (i, CELL - 1, i, CELL - 2) if side == 1
                              else (0, i, 1, i) if side == 2 else (i, 0, i, 1))
            px(ox, oy, C['out']); px(ix, iy, C['railHi'] if i % 4 == 1 else C['rail'])
        if side in (0, 2):
            x0 = CELL - 2 if side == 0 else 1; px(x0, 3, C['iron']); px(x0, 4, C['ironLo'])
        else:
            y0 = CELL - 2 if side == 1 else 1; px(3, y0, C['iron']); px(4, y0, C['ironLo'])
    def at(u, v): return (int(3.5 + u * dx - v * dy), int(3.5 + u * dy + v * dx))
    for (u, v) in ((1, 0), (0, -1), (0, 1)):
        lx, ly = at(u - 1, v); px(lx, ly, C['arrowLo']); x, y = at(u, v); px(x, y, C['arrow'])


if __name__ == '__main__':
    Path('art/belt').mkdir(parents=True, exist_ok=True)
    im = crate()
    im.save('art/belt/crate.png')
    print('art/belt/crate.png', im.size)
    if '--preview' in sys.argv:
        # Прев'ю: стрічка з чотирьох клітинок заїжджає в скриню зліва, на траві.
        pv = Image.new('RGBA', (32 + W + 4, H + 14), (92, 150, 70, 255))
        for i in range(4): belt_cell(pv, i * 8, H + 14 - 8, 0, {0, 2} if i else {0})
        pv.alpha_composite(im, (32, 14))
        pv.resize((pv.width * 8, pv.height * 8), Image.NEAREST).save('art/belt/preview.png')
        print('art/belt/preview.png')
