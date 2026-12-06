#!/usr/bin/env python3
"""
Procedural pixel-art puppy sprite generator for the Desktop Dog GNOME extension.

Draws a cute sitting Shiba-style puppy on a 32x32 logical grid using layered
primitives (ellipses / triangles), then adds a 1px silhouette outline.
Emits one crisp SVG per pose (vector rects, shape-rendering=crispEdges) plus a
scaled PNG contact sheet for visual review.
"""
import os
from PIL import Image

W = H = 32  # logical pixel grid

# ---- palette -------------------------------------------------------------
OUT   = '#3b2b22'  # outline (soft dark brown, cuter than pure black)
FUR   = '#f7d7a8'  # cream main fur
DRK   = '#e3b079'  # tan  (head cap, ear outer, back, tail)
LGT   = '#fff7ec'  # near-white (muzzle, chest, paws, tail tip)
NOSE  = '#44332b'  # nose / mouth
EYE   = '#3b2b22'  # eyes
GLINT = '#ffffff'  # eye sparkle
PINK  = '#f4a7b0'  # cheeks / tongue / inner ear
DEEP  = '#d98fa0'  # deeper pink (open mouth)
COL   = '#79c7c5'  # collar (teal)
TAG   = '#ffd166'  # collar tag (gold)
BONE  = '#d9a066'  # biscuit / treat (contrasts against the chest)
BONEHI = '#eac08a' # biscuit highlight
BALL  = '#e58b8b'  # toy ball (soft red)
BALLHI = '#f4b6b6' # ball highlight
HPBAND = '#4a4a55'  # headphone band
HPCUP  = '#35353f'  # headphone ear cup
HPACC  = '#8fd3e8'  # headphone accent
GLASS  = '#4a4a55'  # spectacle rims
LENS   = '#eaf4fb'  # pale glass
LIDTOP = '#5d6775'  # laptop lid (back of the screen)
LIDIN  = '#78859a'  # laptop lid highlight
LIDKEY = '#9aa7b8'  # laptop base / keyboard edge
BOOKCV = '#b5553f'  # book cover
BOOKPG = '#fff7ec'  # book pages
BOOKLN = '#c9b9a6'  # lines of text


def new_grid():
    return [[None] * W for _ in range(H)]


def put(g, x, y, c):
    x = int(round(x)); y = int(round(y))
    if 0 <= x < W and 0 <= y < H:
        g[y][x] = c


def ellipse(g, cx, cy, rx, ry, c):
    x0, x1 = int(cx - rx - 1), int(cx + rx + 1)
    y0, y1 = int(cy - ry - 1), int(cy + ry + 1)
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            nx = (x + 0.5 - cx) / (rx + 0.0001)
            ny = (y + 0.5 - cy) / (ry + 0.0001)
            if nx * nx + ny * ny <= 1.0:
                put(g, x, y, c)


def circle(g, cx, cy, r, c):
    ellipse(g, cx, cy, r, r, c)


def rect(g, x0, y0, x1, y1, c):
    for y in range(int(y0), int(y1) + 1):
        for x in range(int(x0), int(x1) + 1):
            put(g, x, y, c)


def triangle(g, p1, p2, p3, c):
    xs = [p1[0], p2[0], p3[0]]
    ys = [p1[1], p2[1], p3[1]]
    x0, x1 = int(min(xs)), int(max(xs))
    y0, y1 = int(min(ys)), int(max(ys))

    def sign(a, b, p):
        return (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1])

    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            p = (x + 0.5, y + 0.5)
            d1, d2, d3 = sign(p1, p2, p), sign(p2, p3, p), sign(p3, p1, p)
            neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
            pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
            if not (neg and pos):
                put(g, x, y, c)


def outline(g):
    """Wrap the opaque silhouette with a 1px OUT ring (into transparent cells)."""
    ring = []
    for y in range(H):
        for x in range(W):
            if g[y][x] is not None:
                continue
            touches = False
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1),
                           (1, 1), (1, -1), (-1, 1), (-1, -1)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < W and 0 <= ny < H and g[ny][nx] is not None \
                        and g[ny][nx] != OUT:
                    touches = True
                    break
            if touches:
                ring.append((x, y))
    for x, y in ring:
        g[y][x] = OUT


# ---- feature painters ----------------------------------------------------

def draw_eyes(g, mode):
    for cx in (12, 20):
        if mode == 'open':
            ellipse(g, cx, 13, 1.7, 2.1, EYE)
            put(g, cx - 1, 12, GLINT)
        elif mode == 'down':                      # looking down (eating)
            ellipse(g, cx, 14, 1.6, 1.7, EYE)
            put(g, cx - 1, 13, GLINT)
        elif mode == 'blink':                     # closed, neutral
            rect(g, cx - 2, 13, cx + 2, 13, EYE)
        elif mode == 'happy':                     # ^ ^  (closed, cheerful)
            for ox, oy in ((-2, 1), (-1, 0), (0, -1), (1, 0), (2, 1)):
                put(g, cx + ox, 13 + oy, EYE)
        elif mode == 'closed':                    # gentle smiling arc (sleep)
            for ox, oy in ((-2, -1), (-1, 0), (0, 0), (1, 0), (2, -1)):
                put(g, cx + ox, 14 + oy, EYE)
        elif mode == 'angry':                     # narrowed eyes under V brows
            ellipse(g, cx, 14, 1.6, 1.4, EYE)
            put(g, cx - 1, 13, GLINT)
        elif mode == 'sad':                       # droopy half-lidded eyes
            ellipse(g, cx, 14, 1.6, 1.5, EYE)
            rect(g, cx - 2, 12, cx + 2, 12, FUR)  # heavy upper lid
            put(g, cx + 1, 14, GLINT)
        elif mode == 'study':                     # small eyes behind lenses
            ellipse(g, cx, 13, 1.1, 1.35, EYE)
            put(g, cx - 1, 12, GLINT)
        elif mode == 'excited':                   # big sparkly eyes
            ellipse(g, cx, 13, 2.1, 2.4, EYE)
            put(g, cx - 1, 12, GLINT)
            put(g, cx + 1, 14, GLINT)

    # angled brows sell "angry" / "sad" more than the eyes alone
    if mode == 'angry':
        for ox, oy in ((-2, 9), (-1, 9), (0, 10), (1, 10)):      # left  \
            put(g, 12 + ox, oy, OUT)
        for ox, oy in ((2, 9), (1, 9), (0, 10), (-1, 10)):       # right /
            put(g, 20 + ox, oy, OUT)
    elif mode == 'sad':
        for ox, oy in ((-2, 10), (-1, 9), (0, 9), (1, 10)):      # left  /
            put(g, 12 + ox, oy, OUT)
        for ox, oy in ((2, 10), (1, 9), (0, 9), (-1, 10)):       # right \
            put(g, 20 + ox, oy, OUT)


def draw_mouth(g, mode):
    # nose first
    ellipse(g, 16, 16, 1.3, 1.1, NOSE)
    put(g, 15, 16, GLINT)
    if mode == 'smile':
        for x, y in ((14, 19), (15, 20), (16, 20), (17, 20), (18, 19)):
            put(g, x, y, NOSE)
    elif mode == 'tiny':
        for x, y in ((15, 19), (16, 19)):
            put(g, x, y, NOSE)
    elif mode == 'open':
        ellipse(g, 16, 20, 2.2, 1.9, NOSE)
        ellipse(g, 16, 20, 1.3, 1.1, DEEP)
    elif mode == 'tongue':
        ellipse(g, 16, 20, 2.3, 1.9, NOSE)
        ellipse(g, 16, 20, 1.3, 1.0, DEEP)
        ellipse(g, 16, 22, 1.3, 1.6, PINK)      # tongue sticking out
        put(g, 16, 23, DEEP)
    elif mode == 'frown':                       # upside-down smile
        for x, y in ((14, 20), (15, 19), (16, 19), (17, 19), (18, 20)):
            put(g, x, y, NOSE)
    elif mode == 'grin':                        # wide open happy grin
        ellipse(g, 16, 19, 2.7, 1.9, NOSE)
        ellipse(g, 16, 19, 1.8, 1.1, DEEP)
        ellipse(g, 16, 20, 1.3, 0.8, PINK)


def draw_tail(g, pose):
    if pose == 'up':
        for (x, y, r) in ((23, 21, 2.3), (25, 18, 2.3), (26, 15, 2.1)):
            circle(g, x, y, r, DRK)
        circle(g, 26, 13, 1.6, LGT)
    elif pose == 'down':
        for (x, y, r) in ((24, 24, 2.3), (26, 26, 2.2)):
            circle(g, x, y, r, DRK)
        circle(g, 27, 27, 1.5, LGT)
    else:  # side (default resting curl)
        for (x, y, r) in ((24, 23, 2.4), (26, 21, 2.3), (27, 18, 2.0)):
            circle(g, x, y, r, DRK)
        circle(g, 27, 16, 1.5, LGT)


def draw_standing(g, legs):
    """Upright, man-like body: torso, arms, two legs."""
    ellipse(g, 16, 22, 4.6, 4.3, FUR)            # torso
    ellipse(g, 16, 23, 2.7, 3.1, LGT)            # chest/belly

    if legs == 'kick':                           # one leg swung forward
        ellipse(g, 10, 22, 1.7, 2.3, FUR)        # trailing arm
        ellipse(g, 22, 19, 1.7, 2.1, FUR)        # arm up for balance
        rect(g, 13, 25, 15, 29, FUR)             # planted leg
        ellipse(g, 14, 30, 2.1, 1.3, LGT)
        for x in (19, 21, 23):                   # extended leg
            circle(g, x, 27, 1.7, FUR)
        ellipse(g, 25, 27, 2.1, 1.4, LGT)        # kicking foot
    elif legs == 'run':                          # mid-stride
        ellipse(g, 10, 19, 1.7, 2.2, FUR)
        ellipse(g, 22, 23, 1.7, 2.2, FUR)
        for (x, y) in ((14, 26), (12, 28)):      # trailing leg
            circle(g, x, y, 1.7, FUR)
        ellipse(g, 11, 30, 2.1, 1.3, LGT)
        for (x, y) in ((19, 26), (21, 28)):      # leading leg
            circle(g, x, y, 1.7, FUR)
        ellipse(g, 22, 30, 2.1, 1.3, LGT)
    else:                                        # plain stand
        ellipse(g, 10, 22, 1.7, 2.3, FUR)
        ellipse(g, 22, 22, 1.7, 2.3, FUR)
        rect(g, 13, 25, 15, 29, FUR)
        rect(g, 17, 25, 19, 29, FUR)
        ellipse(g, 14, 30, 2.1, 1.3, LGT)
        ellipse(g, 18, 30, 2.1, 1.3, LGT)

    rect(g, 12, 18, 20, 19, COL)                 # collar at the neck
    ellipse(g, 16, 20, 1.2, 1.2, TAG)


def build_treat():
    """Standalone bone biscuit, animated up to the mouth when feeding."""
    g = new_grid()
    rect(g, 9, 14, 23, 18, BONE)
    for cx in (9, 23):
        circle(g, cx, 13, 3.0, BONE)
        circle(g, cx, 19, 3.0, BONE)
    rect(g, 12, 15, 20, 16, BONEHI)
    outline(g)
    return g


def draw_headphones(g):
    """Band hugging the top of the head plus two ear cups."""
    for y in range(0, 17):
        for x in range(W):
            dx, dy = (x + 0.5 - 16), (y + 0.5 - 12)
            d = dx * dx + dy * dy
            if 8.0 ** 2 <= d <= 9.4 ** 2:
                put(g, x, y, HPBAND)
    for cx in (6.5, 25.5):
        ellipse(g, cx, 14, 2.4, 3.1, HPCUP)
        ellipse(g, cx, 14, 1.1, 1.7, HPACC)


def draw_glasses(g):
    """Pale lenses with a thin rim; the eyes are drawn on top afterwards."""
    for cx in (12, 20):
        ellipse(g, cx, 13, 2.7, 2.7, LENS)
    for cx in (12, 20):
        for y in range(9, 18):
            for x in range(W):
                d = (x + 0.5 - cx) ** 2 + (y + 0.5 - 13) ** 2
                if 2.45 ** 2 <= d <= 3.05 ** 2:
                    put(g, x, y, GLASS)
    for x in (15, 16, 17):           # bridge across the nose
        put(g, x, 12, GLASS)


def draw_laptop(g):
    """An open laptop resting on the pet's lap (we see the back of the lid)."""
    eg = new_grid()
    rect(eg, 11, 23, 21, 28, LIDTOP)         # lid, seen from behind
    rect(eg, 12, 24, 20, 27, LIDIN)
    ellipse(eg, 16, 26, 1.2, 1.2, LIDTOP)    # little logo
    rect(eg, 10, 29, 22, 30, LIDKEY)         # base / keyboard edge
    outline(eg)
    for y in range(H):
        for x in range(W):
            if eg[y][x] is not None:
                g[y][x] = eg[y][x]


def draw_book(g):
    """An open book held up in front of the pet."""
    eg = new_grid()
    rect(eg, 8, 21, 24, 29, BOOKCV)          # cover, seen edge-on
    rect(eg, 9, 22, 15, 28, BOOKPG)          # left page
    rect(eg, 17, 22, 23, 28, BOOKPG)         # right page
    rect(eg, 16, 21, 16, 29, BOOKCV)         # spine
    for y in (24, 26):                       # lines of text
        rect(eg, 10, y, 14, y, BOOKLN)
        rect(eg, 18, y, 22, y, BOOKLN)
    outline(eg)
    for y in range(H):
        for x in range(W):
            if eg[y][x] is not None:
                g[y][x] = eg[y][x]


def build_ball():
    """Standalone toy ball, animated separately by the extension."""
    g = new_grid()
    circle(g, 16, 17, 11, BALL)
    circle(g, 12, 13, 3.6, BALLHI)
    for (x, y, r) in ((20, 21, 2.6), (14, 23, 2.0)):
        circle(g, x, y, r, '#d97b7b')
    outline(g)
    return g


def draw_extra(g, extra):
    """Props get their own outline (drawn on a temp grid) so they stay
    readable even when they sit on top of same-coloured fur."""
    if not extra:
        return
    eg = new_grid()
    if extra == 'bone':                           # little bone biscuit, held low
        rect(eg, 13, 28, 19, 29, BONE)
        for cx in (13, 19):
            circle(eg, cx, 27, 1.2, BONE)
            circle(eg, cx, 30, 1.2, BONE)
        rect(eg, 15, 28, 17, 28, BONEHI)
    elif extra == 'ball':                         # bouncy toy ball
        circle(eg, 25, 29, 2.6, BALL)
        put(eg, 24, 28, BALLHI)
        put(eg, 23, 29, BALLHI)
    outline(eg)
    for y in range(H):
        for x in range(W):
            if eg[y][x] is not None:
                g[y][x] = eg[y][x]


# ---- full dog ------------------------------------------------------------

def draw_head(pose, g=None):
    """Head, ears, face and accessories. Returns the grid it drew on, so the
    upright poses can render it smaller and composite it higher up."""
    if g is None:
        g = new_grid()
    cheeks = pose.get('cheeks', 'normal')

    # tan cap, cream face overlay -> two-tone Shiba look
    circle(g, 16, 12, 8.0, DRK)
    ellipse(g, 16, 14, 7.0, 6.2, FUR)

    # ears (outer tan triangle + pink inner)
    triangle(g, (7, 2), (3, 11), (12, 9), DRK)
    triangle(g, (25, 2), (29, 11), (20, 9), DRK)
    triangle(g, (7, 5), (6, 10), (10, 9), PINK)
    triangle(g, (25, 5), (26, 10), (22, 9), PINK)

    if pose.get('headphones'):
        draw_headphones(g)

    ellipse(g, 16, 17, 4.6, 3.6, LGT)            # muzzle

    cr = 1.9 if cheeks == 'big' else 1.4
    ellipse(g, 9, 16, cr, cr * 0.75, PINK)
    ellipse(g, 23, 16, cr, cr * 0.75, PINK)

    if pose.get('glasses'):
        draw_glasses(g)
    draw_eyes(g, pose['eyes'])
    draw_mouth(g, pose['mouth'])
    return g


def blit(dst, src, scale=1.0, cx_dst=16, cy_dst=12, cx_src=16, cy_src=12):
    """Nearest-neighbour composite of one grid onto another."""
    for y in range(H):
        for x in range(W):
            sx = int(round((x - cx_dst) / scale + cx_src))
            sy = int(round((y - cy_dst) / scale + cy_src))
            if 0 <= sx < W and 0 <= sy < H and src[sy][sx] is not None:
                dst[y][x] = src[sy][sx]


def build(pose):
    g = new_grid()
    tail   = pose['tail']
    extra  = pose.get('extra')

    # tail is behind the body
    draw_tail(g, tail)

    if pose.get('body') == 'stand':
        draw_standing(g, pose.get('legs', 'stand'))
    else:
        # body (sitting) + chest
        ellipse(g, 16, 24, 8.2, 7.0, FUR)
        ellipse(g, 16, 25, 4.2, 5.6, LGT)

        # front paws
        ellipse(g, 12, 30, 2.6, 1.9, LGT)
        ellipse(g, 20, 30, 2.6, 1.9, LGT)

        # collar across the neck
        rect(g, 10, 20, 22, 21, COL)
        ellipse(g, 16, 22, 1.3, 1.3, TAG)

    # head (optionally shrunk + raised for the upright poses)
    if pose.get('body') == 'stand':
        blit(g, draw_head(pose), scale=0.90, cy_dst=10)
    else:
        draw_head(pose, g)

    if pose.get('laptop'):
        draw_laptop(g)
    if pose.get('book'):
        draw_book(g)
    draw_extra(g, extra)

    outline(g)
    return g


POSES = {
    'dog-idle':    dict(eyes='open',  mouth='smile',  tail='side'),
    'dog-blink':   dict(eyes='blink', mouth='smile',  tail='side'),
    'dog-wag':     dict(eyes='open',  mouth='smile',  tail='up'),
    'dog-happy':   dict(eyes='happy', mouth='open',   tail='up'),
    'dog-sleep':   dict(eyes='closed', mouth='tiny',  tail='down'),
    'dog-eating':  dict(eyes='down',  mouth='open',   tail='side', extra='bone'),
    'dog-playing': dict(eyes='happy', mouth='tongue', tail='up'),
    'dog-petted':  dict(eyes='happy', mouth='smile',  tail='up',   cheeks='big'),
    # activity / mood poses
    'dog-angry':   dict(eyes='angry', mouth='frown',  tail='down'),
    'dog-sad':     dict(eyes='sad',   mouth='frown',  tail='down'),
    'dog-excited': dict(eyes='excited', mouth='grin', tail='up',   cheeks='big'),
    # music + feeding
    'dog-vibing':  dict(eyes='happy', mouth='open',  tail='up', headphones=True),
    'dog-chew':    dict(eyes='happy', mouth='tiny',  tail='up', cheeks='big'),
    # studying / reading
    'dog-coding':  dict(eyes='study', mouth='smile', tail='side',
                        glasses=True, laptop=True),
    'dog-reading': dict(eyes='down', mouth='smile', tail='side', book=True),
    # upright action poses (kicking the ball, chasing it)
    'dog-kick':    dict(eyes='excited', mouth='open', tail='up',
                        body='stand', legs='kick'),
    'dog-run':     dict(eyes='happy', mouth='tongue', tail='up',
                        body='stand', legs='run'),
    'dog-stand':   dict(eyes='open', mouth='smile', tail='up',
                        body='stand', legs='stand'),
    # irritated with an idle human
    'dog-annoyed': dict(eyes='angry', mouth='frown', tail='side'),
}


def to_svg(g):
    # merge equal-color horizontal runs into single rects -> smaller files
    rects = []
    for y in range(H):
        x = 0
        while x < W:
            c = g[y][x]
            if c is None:
                x += 1
                continue
            x2 = x
            while x2 + 1 < W and g[y][x2 + 1] == c:
                x2 += 1
            rects.append((x, y, x2 - x + 1, 1, c))
            x = x2 + 1
    body = '\n'.join(
        f'  <rect x="{rx}" y="{ry}" width="{rw}" height="{rh}" fill="{c}"/>'
        for (rx, ry, rw, rh, c) in rects)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
        f'width="{W}" height="{H}" shape-rendering="crispEdges">\n'
        f'{body}\n</svg>\n')


def main():
    out_dir = os.environ.get('OUT_DIR', 'assets')
    os.makedirs(out_dir, exist_ok=True)
    grids = {}
    grids['ball'] = build_ball()
    grids['treat'] = build_treat()
    with open(os.path.join(out_dir, 'treat.svg'), 'w') as f:
        f.write(to_svg(grids['treat']))
    print('wrote', os.path.join(out_dir, 'treat.svg'))
    with open(os.path.join(out_dir, 'ball.svg'), 'w') as f:
        f.write(to_svg(grids['ball']))
    print('wrote', os.path.join(out_dir, 'ball.svg'))
    for name, pose in POSES.items():
        g = build(pose)
        grids[name] = g
        with open(os.path.join(out_dir, name + '.svg'), 'w') as f:
            f.write(to_svg(g))
        print('wrote', os.path.join(out_dir, name + '.svg'))

    # preview contact sheet (scaled 12x, nearest neighbour), light grey bg
    scale, cols, pad = 12, 4, 6
    rows = (len(grids) + cols - 1) // cols
    cw, ch = W * scale, H * scale
    sheet = Image.new('RGBA',
                      (cols * cw + (cols + 1) * pad * scale // 6,
                       rows * (ch + 22) + pad), (235, 235, 238, 255))
    from PIL import ImageDraw
    d = ImageDraw.Draw(sheet)
    for i, (name, g) in enumerate(grids.items()):
        tile = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        for y in range(H):
            for x in range(W):
                c = g[y][x]
                if c:
                    r = int(c[1:3], 16); gg = int(c[3:5], 16); b = int(c[5:7], 16)
                    tile.putpixel((x, y), (r, gg, b, 255))
        tile = tile.resize((cw, ch), Image.NEAREST)
        col = i % cols; row = i // cols
        px = col * cw + (col + 1) * (pad * scale // 6)
        py = row * (ch + 22) + pad
        sheet.alpha_composite(tile, (px, py))
        d.text((px + 2, py + ch + 4), name, fill=(40, 40, 40, 255))
    sheet.save(os.path.join(out_dir, '_preview.png'))
    print('wrote', os.path.join(out_dir, '_preview.png'))


if __name__ == '__main__':
    main()
