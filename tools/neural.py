#!/usr/bin/env python3
"""Builds data/neural.bin: 128 numbers per card from the recognition network (models/milo.onnx),
so the phone can tell cards apart by what they look like. Run by .github/workflows/index.yml.
`--test` also measures recognition on simulated camera frames."""
import io, json, os, random, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

def session(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = os.cpu_count() or 4
    return ort.InferenceSession(path, options, providers=['CPUExecutionProvider'])

DETECT, EMBED = session('models/cornelius.onnx'), session('models/milo.onnx')
MEAN, STD = np.array([.485, .456, .406], np.float32), np.array([.229, .224, .225], np.float32)
SCALE = 512                                     # how a number is stored in one byte

def tensor(image, size):
    x = np.asarray(image.convert('RGB').resize((size, size), Image.BILINEAR), np.float32) / 255
    return ((x - MEAN) / STD).transpose(2, 0, 1)[None]

def embed(image):
    v = EMBED.run(None, {EMBED.get_inputs()[0].name: tensor(image, 448)})[0].ravel()
    return v / max(1e-9, np.linalg.norm(v))

def corners_of(frame):
    out = DETECT.run(None, {DETECT.get_inputs()[0].name: tensor(frame, 384)})
    pts = np.clip(out[0].ravel()[:8], 0, 1).reshape(4, 2) * frame.size
    centre = pts.mean(0)                        # go round the middle, so no corner is taken twice
    quad = pts[np.argsort(np.arctan2(pts[:, 1] - centre[1], pts[:, 0] - centre[0]))]
    edges = np.linalg.norm(quad - np.roll(quad, -1, 0), axis=1)
    return np.roll(quad, -int(edges.argmin()), 0), float(out[2].ravel()[0])

def perspective(src, dst):
    """Coefficients PIL wants: for each point of the result (dst), where it comes from (src)."""
    a, b = [], []
    for (x, y), (u, v) in zip(dst, src):
        a += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        b += [u, v]
    return np.linalg.solve(np.array(a, float), np.array(b, float))

def flatten(frame, quad):
    return frame.transform((448, 448), Image.PERSPECTIVE, perspective(quad, [(0, 0), (447, 0), (447, 447), (0, 447)]), Image.BILINEAR)

def art(flat):
    """The picture window of a flattened card. A reverse holo shines everywhere except here."""
    return flat.crop((36, 49, 412, 211))

def stored(image):
    return np.clip(np.round(embed(image) * SCALE), -127, 127).astype(np.int8)

EXTRA = 'https://tcgplayer-cdn.tcgplayer.com/product/{}_in_1000x1000.jpg'

def url(card):
    return card[3] if card[3].startswith('http') else 'https://assets.tcgdex.net/en/' + card[3]

def fetch(address):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(address, headers={'User-Agent': 'CardScanPK/1.0 (personal collection app)'}), timeout=40) as res:
                return Image.open(io.BytesIO(res.read())).convert('RGB')
        except Exception:
            time.sleep(1 + attempt)
    return None

def picture(card):
    address = url(card)
    if address.endswith('.jpg'):
        return fetch(address)
    return fetch(address + '/high.webp') or fetch(address + '/low.webp')

def build():
    cards = json.load(open('data/cards.json'))['cards']
    old = {}
    if os.path.exists('data/neural.json'):
        meta = json.load(open('data/neural.json'))
        blob = np.fromfile('data/neural.bin', np.int8).reshape(len(meta['cards']), -1)
        old = {(c[0], c[3]): blob[i] for i, c in enumerate(meta['cards'])}
    todo = [c for c in cards if (c[0], c[3]) not in old]
    print(len(cards), 'cards,', len(todo), 'to read', flush=True)
    with ThreadPoolExecutor(12) as pool:
        for at in range(0, len(todo), 200):
            batch = todo[at:at + 200]
            for card, image in zip(batch, pool.map(picture, batch)):
                if image:
                    old[(card[0], card[3])] = stored(image)
            if at % 2000 == 0:
                print(at + len(batch), flush=True)
    have = [c for c in cards if (c[0], c[3]) in old]
    if len(have) < len(cards) * 0.98:
        sys.exit(f'Only {len(have)} of {len(cards)} pictures could be read; keeping the old file.')
    np.stack([old[(c[0], c[3])] for c in have]).tofile('data/neural.bin')
    json.dump({'dim': 128, 'cards': have}, open('data/neural.json', 'w'), separators=(',', ':'))
    open('data/neural.ver', 'w').write(f'{len(have)}-{int(time.time())}\n')
    build_art(have)

def build_art(cards):
    old = {}
    if os.path.exists('data/neural_art.json'):
        keys = json.load(open('data/neural_art.json'))
        blob = np.fromfile('data/neural_art.bin', np.int8).reshape(len(keys), 128)
        old = {tuple(k): blob[i] for i, k in enumerate(keys)}
    todo = [c for c in cards if (c[0], c[3]) not in old]
    print(len(todo), 'picture windows to read', flush=True)
    with ThreadPoolExecutor(12) as pool:
        for at in range(0, len(todo), 200):
            batch = todo[at:at + 200]
            for card, image in zip(batch, pool.map(picture, batch)):
                if image:
                    old[(card[0], card[3])] = stored(art(image.resize((448, 448), Image.BILINEAR)))
            if at % 2000 == 0:
                print(at + len(batch), flush=True)
    np.stack([old.get((c[0], c[3]), np.zeros(128, np.int8)) for c in cards]).tofile('data/neural_art.bin')
    json.dump([[c[0], c[3]] for c in cards], open('data/neural_art.json', 'w'), separators=(',', ':'))

# ---------- tests ----------

def shine(card, rng, strength, keep_art):
    """Coloured bands and rings over the card; keep_art leaves the picture window clean (reverse holo)."""
    w, h = card.size
    bands = Image.new('RGB', (w, h))
    d = ImageDraw.Draw(bands)
    colours = [(255, 90, 90), (255, 225, 80), (90, 255, 130), (80, 200, 255), (200, 100, 255), (255, 255, 255)]
    start, wide = rng.randrange(6), max(8, w // rng.randrange(4, 10))
    for i in range(-20, 40):
        x = i * wide
        d.polygon([(x, 0), (x + wide + 1, 0), (x - h // 2 + wide + 1, h), (x - h // 2, h)], fill=colours[(i + start) % 6])
    step = rng.randrange(w // 9, w // 5)
    for yy in range(0, h, step):
        for xx in range(0, w, step):
            d.ellipse([xx, yy, xx + step * 2 // 3, yy + step * 2 // 3], outline=(255, 255, 255), width=max(2, step // 8))
    out = Image.blend(card, bands.filter(ImageFilter.GaussianBlur(3)), rng.uniform(*strength))
    if keep_art:
        mask = Image.new('L', (w, h), 255)
        ImageDraw.Draw(mask).rectangle([w * .08, h * .11, w * .92, h * .47], fill=0)
        out = Image.composite(out, card, mask)
    return out

def scene(card, kind, rng):
    """A phone frame with the card lying at any angle."""
    W, H = 720, 1280
    base = tuple(rng.randrange(20, 215) for _ in range(3))
    frame = Image.new('RGB', (W, H), base)
    d = ImageDraw.Draw(frame)
    for _ in range(rng.randrange(5, 120)):
        x, y = rng.randrange(W), rng.randrange(H)
        d.line([x, y, x + rng.randrange(-150, 150), y + rng.randrange(-40, 40)], fill=tuple(max(0, v + rng.randrange(-50, 50)) for v in base), width=rng.randrange(1, 8))
    w = int(W * rng.uniform(0.45, 0.75)); h = int(w * 88 / 63)
    small = card.resize((w, h), Image.BICUBIC)
    if kind == 'reverse': small = shine(small, rng, (0.3, 0.55), True)
    if kind == 'strong reverse': small = shine(small, rng, (0.55, 0.75), True)
    if kind == 'full holo': small = shine(small, rng, (0.25, 0.5), False)
    turn = rng.uniform(0, 2 * np.pi) if kind != 'upright' else rng.uniform(-.05, .05)
    c, s = np.cos(turn), np.sin(turn)
    cx, cy = W / 2 + rng.uniform(-50, 50), H / 2 + rng.uniform(-90, 90)
    quad = [(cx + x * c - y * s + rng.uniform(-.04, .04) * w, cy + x * s + y * c + rng.uniform(-.04, .04) * w)
            for x, y in ((-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2))]
    k = perspective([(0, 0), (w, 0), (w, h), (0, h)], quad)
    warped = small.convert('RGBA').transform((W, H), Image.PERSPECTIVE, k, Image.BICUBIC)
    frame.paste(warped, (0, 0), warped)
    if kind == 'glare':
        mask = Image.new('L', (W, H), 0)
        x, y = cx + rng.uniform(-.35, .35) * w, cy + rng.uniform(-.35, .35) * h
        rx, ry = rng.uniform(40, 110), rng.uniform(60, 160)
        ImageDraw.Draw(mask).ellipse([x - rx, y - ry, x + rx, y + ry], fill=255)
        frame = Image.composite(Image.new('RGB', (W, H), 'white'), frame, mask.filter(ImageFilter.GaussianBlur(18)))
    if kind == 'dim':
        frame = ImageEnhance.Brightness(frame).enhance(rng.uniform(.35, .55))
    return frame.filter(ImageFilter.GaussianBlur(rng.uniform(.5, 1.5)))

def test():
    meta = json.load(open('data/neural.json'))
    cards = meta['cards']
    ref = np.fromfile('data/neural.bin', np.int8).reshape(len(cards), 128).astype(np.float32)
    ref /= np.linalg.norm(ref, axis=1, keepdims=True)
    where = {c[0]: i for i, c in enumerate(cards)}
    windows = np.fromfile('data/neural_art.bin', np.int8).reshape(len(cards), 128).astype(np.float32)
    windows /= np.maximum(1, np.linalg.norm(windows, axis=1, keepdims=True))
    combine = {'whole': lambda a, b: a, 'window': lambda a, b: b, 'best': lambda a, b: np.maximum(a, b), 'mean': lambda a, b: (a + b) / 2}

    def recognise(frame):
        quad, sharp = corners_of(frame)
        try:
            flat = flatten(frame, quad)
        except np.linalg.LinAlgError:        # the four corners fell on top of each other: no card
            return {k: (0, [], 0.0, 0.0, sharp) for k in combine}
        sides = [(ref @ embed(f), windows @ embed(art(f))) for f in (flat, flat.rotate(180))]
        out = {}
        for way, f in combine.items():
            best = max((f(a, b) for a, b in sides), key=lambda x: x.max())
            order = np.argsort(-best)[:30]
            first = order[0]
            other = next(best[i] for i in order if cards[i][1] != cards[first][1])
            out[way] = first, [cards[i][1] for i in order[:5]], float(best[first]), float(best[first] - other), sharp
        return out

    def measure(label, group, kind):
        start = time.time()
        every = [(recognise(scene(image, kind, random.Random(k * 7 + 3))), i) for k, (i, image) in enumerate(group)]
        for way in combine:
            report(f'{way:6} {label}', kind, [(r[way], i) for r, i in every], start)

    def report(label, kind, rows, start):
        right = [r[0][0] for r in rows if cards[r[0][0]][1] == cards[r[1]][1]]
        five = sum(cards[i][1] in r[1] for r, i in rows)
        good = [r for r, i in rows if cards[r[0]][1] == cards[i][1]]
        bad = [r for r, i in rows if cards[r[0]][1] != cards[i][1]]
        q = lambda xs, p: round(float(np.percentile(xs, p)), 3) if xs else None
        print(f'TEST {label} {kind}: right {len(good) / len(rows):.1%} in-five {five / len(rows):.1%} | score right p10/p50 {q([r[2] for r in good], 10)}/{q([r[2] for r in good], 50)} wrong p50/p90 {q([r[2] for r in bad], 50)}/{q([r[2] for r in bad], 90)}'
              f' | margin right p10 {q([r[3] for r in good], 10)} wrong p90 {q([r[3] for r in bad], 90)} | sharp p10 {q([r[4] for r, i in rows], 10)} | {(time.time() - start) / len(rows) * 1000:.0f} ms', flush=True)

    sample = random.Random(99).sample(range(len(cards)), 250)
    with ThreadPoolExecutor(8) as pool:
        group = [(i, p) for i, p in zip(sample, pool.map(picture, [cards[i] for i in sample])) if p]
        named = {'me06-034': 'Rotom', 'me06-041': 'Kilowattrel', 'me06-079': 'Delibird'}
        second = []
        for key, product in json.load(open('tools/test_products.json')):
            if key in where:
                second.append((where[key], fetch(EXTRA.format(product))))
        second = [(i, p) for i, p in second if p]
    kinds = ('upright', 'any angle', 'reverse', 'strong reverse', 'full holo', 'glare', 'dim')
    for kind in kinds:
        measure('random', group, kind)
    for kind in kinds:
        measure('new set, second source', second, kind)
    for i, image in second:
        if cards[i][0] in named:
            for kind in ('any angle', 'reverse', 'strong reverse'):
                got = [recognise(scene(image, kind, random.Random(n))) for n in range(20)]
                print(f'TEST {cards[i][1]} {kind}:', ' '.join(f"{w} {sum(cards[g[w][0]][1] == cards[i][1] for g in got)}/20" for w in combine), flush=True)
    empty = [recognise(scene(Image.new('RGB', (300, 420), (90, 80, 70)), 'any angle', random.Random(n)))['mean'] for n in range(60)]
    print('TEST no card: sharp p90', np.percentile([r[4] for r in empty], 90), 'score p90', np.percentile([r[2] for r in empty], 90), 'margin p90', np.percentile([r[3] for r in empty], 90))

if __name__ == '__main__':
    build()
    if '--test' in sys.argv:
        test()
