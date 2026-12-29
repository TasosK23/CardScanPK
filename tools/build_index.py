"""Describes every card picture with matcher/match.c, then measures how well matching works on distorted copies.
Run by .github/workflows/index.yml. Writes data/cards.bin (descriptors) and data/cards.json (which card is which)."""
import ctypes, hashlib, io, json, os, random, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

API = 'https://api.tcgdex.net/v2/en/cards'
UA = {'User-Agent': 'CardScanPK/1.0 (personal collection app)'}

subprocess.run(['gcc', '-O3', '-ffast-math', '-shared', '-fPIC', '-o', '/tmp/match.so', 'matcher/match.c', '-lm'], check=True)
C = ctypes.CDLL('/tmp/match.so')
F = ctypes.c_float
C.describe.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_int, F, F, F, F, ctypes.c_void_p]
C.search.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, F, F, F, F]
C.box_buffer.restype = ctypes.POINTER(F)
C.solid.argtypes = [ctypes.c_int, ctypes.c_int, F, F, F, F]
C.solid.restype = F
C.lean.argtypes = [ctypes.c_int, ctypes.c_int]
C.lean.restype = F
C.turn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, F]
C.raw_buffer.restype = ctypes.c_void_p
for name in ('image_buffer', 'card_buffer'):
    getattr(C, name).restype = ctypes.c_void_p
C.index_buffer.restype = ctypes.POINTER(ctypes.c_int)
C.score_buffer.restype = ctypes.POINTER(F)
DIM = C.dim()

def fetch(url):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40) as res:
                return res.read()
        except Exception:
            time.sleep(2 * (attempt + 1))
    return None

EXTRA = 'https://tcgplayer-cdn.tcgplayer.com/product/{}_in_1000x1000.jpg'

def picture(card):
    data = fetch(card['image'] if card['image'].endswith('.jpg') else card['image'] + '/low.webp')
    try:
        image = Image.open(io.BytesIO(data)).convert('RGB') if data else None
        if image and card['image'].endswith('.jpg'):     # a product photo: bring it to the usual size
            image = image.resize((245, 337), Image.LANCZOS)
        return image
    except Exception:
        return None

def describe(image):
    out = ctypes.create_string_buffer(DIM)
    w, h = image.size
    C.describe(image.convert('RGBA').tobytes(), w, h, 0, 0, w, h, out)
    return out.raw

def photo_of(card, rng):
    """The card as a camera might see it: off centre, turned a little, uneven light, blur, glare."""
    W, H = 360, 504
    gw, gh = 300, 420
    back = Image.new('RGB', (W, H), tuple(rng.randrange(30, 200) for _ in range(3)))
    scale = rng.uniform(0.9, 1.08)
    small = card.resize((int(gw * scale), int(gh * scale)), Image.BICUBIC).convert('RGBA')
    small = small.rotate(rng.uniform(-3, 3), expand=True, resample=Image.BICUBIC)
    back.paste(small, ((W - small.width) // 2 + rng.randrange(-16, 17), (H - small.height) // 2 + rng.randrange(-22, 23)), small)
    back = ImageEnhance.Brightness(back).enhance(rng.uniform(0.65, 1.3))
    back = ImageEnhance.Contrast(back).enhance(rng.uniform(0.75, 1.15))
    r, g, b = back.split()
    warm = rng.uniform(0.9, 1.12)
    back = Image.merge('RGB', (r.point(lambda v: min(255, int(v * warm))), g, b.point(lambda v: int(v / warm))))
    glare = Image.new('L', (W, H), 0)
    x, y = rng.randrange(W), rng.randrange(H)
    ImageDraw.Draw(glare).ellipse([x - 50, y - 70, x + 50, y + 70], fill=rng.randrange(60, 170))
    back = Image.composite(Image.new('RGB', (W, H), 'white'), back, glare.filter(ImageFilter.GaussianBlur(30)))
    return back.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.6)))

def search(image, n):
    w, h = image.size
    data = image.convert('RGBA').tobytes()
    ctypes.memmove(C.image_buffer(), data, len(data))
    C.search(n, w, h, 30, 42, 300, 420)
    return [(C.index_buffer()[i], C.score_buffer()[i]) for i in range(5)]

def anywhere(card, rng):
    """A camera frame with the card at any size and place on a plain or grainy table."""
    W, H = 410, 730
    base = tuple(rng.randrange(20, 220) for _ in range(3))
    frame = Image.new('RGB', (W, H), base)
    d = ImageDraw.Draw(frame)
    for _ in range(300):
        x, y = rng.randrange(W), rng.randrange(H)
        d.line([x, y, x + rng.randrange(8, 40), y + rng.randrange(-3, 4)], fill=tuple(max(0, v - rng.randrange(5, 35)) for v in base), width=2)
    w = int(W * rng.uniform(0.4, 0.85))
    h = int(w * 88 / 63)
    small = card.resize((w, h), Image.BICUBIC).convert('RGBA').rotate(rng.uniform(-3, 3), expand=True, resample=Image.BICUBIC)
    frame.paste(small, (rng.randrange(0, max(1, W - small.width)), rng.randrange(0, max(1, H - small.height))), small)
    frame = ImageEnhance.Brightness(frame).enhance(rng.uniform(0.7, 1.25))
    return frame.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.2)))

def follow(image, n, turn=0):
    """Same steps as matcher-worker.js: straighten, find outlines, recognise what is inside them."""
    wide, high = image.size
    data = image.convert('RGBA').tobytes()
    ctypes.memmove(C.raw_buffer(), data, len(data))
    slant = C.lean(wide, high)
    quarter, fine = [(0, slant), (1, slant), (3, slant), (2, slant), (0, 0), (0, slant + 7), (0, slant - 7)][turn]
    C.turn(wide, high, quarter, fine)
    w, h = (high, wide) if quarter & 1 else (wide, high)
    places = [[C.box_buffer()[i * 5 + j] for j in range(4)] for i in range(C.locate(w, h))]
    gh = min(h, w * 88 / 63) * .84
    places.append([(w - gh * 63 / 88) / 2, (h - gh) / 2, gh * 63 / 88, gh])
    count = len(places) - 1
    if count:
        x, y, bw, bh = places[0]
        places.append([x + bw * .08, y + bh * .08, bw * .84, bh * .84])
    solid = max((C.solid(w, h, *p) for p in places[:count]), default=0)
    best, outline = [(-1, -2.0)], False
    for k, place in enumerate(places):
        C.search(n, w, h, *place)
        found = [(C.index_buffer()[i], C.score_buffer()[i]) for i in range(5)]
        if found[0][1] > best[0][1]:
            best, outline = found, k != count and solid >= 0.5
        if best[0][1] >= 0.78:
            break
    return best, outline

def table(rng):
    """What the camera sees with no card: a table or room with grain, shapes and uneven light."""
    W, H = 410, 730
    base = tuple(rng.randrange(20, 235) for _ in range(3))
    frame = Image.new('RGB', (W, H), base)
    d = ImageDraw.Draw(frame)
    for _ in range(rng.randrange(20, 300)):
        x, y = rng.randrange(W), rng.randrange(H)
        d.line([x, y, x + rng.randrange(8, 90), y + rng.randrange(-6, 7)], fill=tuple(max(0, v - rng.randrange(5, 60)) for v in base), width=rng.randrange(1, 5))
    for _ in range(rng.randrange(0, 9)):   # books, phone, keyboard, window frames
        x, y = rng.randrange(W), rng.randrange(H)
        box = [x, y, x + rng.randrange(30, 280), y + rng.randrange(30, 380)]
        fill = tuple(rng.randrange(256) for _ in range(3))
        d.rectangle(box, fill=fill) if rng.random() < 0.6 else d.ellipse(box, fill=fill)
    return frame.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 3)))

def accepts(score, margin, outline):
    """The same rule as fits() in app.js."""
    return score >= (0.68 if outline else 0.8) and margin >= (0.03 if score >= 0.76 else 0.05)

def hard(card, kind, rng):
    """A camera frame with the troubles real scanning has."""
    W, H = 410, 730
    base = tuple(rng.randrange(30, 190) for _ in range(3))
    frame = Image.new('RGB', (W, H), base)
    turned = kind in ('tilt', 'diagonal', 'sideways', 'upside')
    w = int(W * (rng.uniform(0.5, 0.65) if kind in ('diagonal', 'sideways') else rng.uniform(0.55, 0.8)))
    h = int(w * 88 / 63)
    small = card.resize((w, h), Image.BICUBIC)
    if turned:
        degrees = {'tilt': lambda: rng.uniform(5, 13), 'diagonal': lambda: rng.uniform(20, 70),
                   'sideways': lambda: 90 + rng.uniform(-6, 6), 'upside': lambda: 180 + rng.uniform(-6, 6)}[kind]()
        small = small.convert('RGBA').rotate(rng.choice((-1, 1)) * degrees, expand=True, resample=Image.BICUBIC)
    if kind == 'holo':      # rainbow shine sweeping over the card
        rainbow = Image.new('RGB', (w, h))
        d = ImageDraw.Draw(rainbow)
        colours = [(255, 80, 80), (255, 220, 60), (80, 255, 120), (60, 200, 255), (190, 90, 255)]
        start = rng.randrange(5)
        for i in range(-12, 24):
            x = i * w // 12
            d.polygon([(x, 0), (x + w // 12 + 1, 0), (x - h // 3 + w // 12 + 1, h), (x - h // 3, h)], fill=colours[(i + start) % 5])
        small = Image.blend(small, rainbow.filter(ImageFilter.GaussianBlur(8)), rng.uniform(0.2, 0.38))
    x, y = (W - w) // 2 + rng.randrange(-20, 21), (H - h) // 2 + rng.randrange(-40, 41)
    if turned:
        x, y = (W - small.width) // 2 + rng.randrange(-15, 16), (H - small.height) // 2 + rng.randrange(-40, 41)
    frame.paste(small, (x, y), small if turned else None)
    def spot(cx, cy, rx, ry, strength, soft):
        mask = Image.new('L', (W, H), 0)
        ImageDraw.Draw(mask).ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=strength)
        return Image.composite(Image.new('RGB', (W, H), 'white'), frame, mask.filter(ImageFilter.GaussianBlur(soft)))
    if kind == 'glare':
        frame = spot(x + rng.randrange(w), y + rng.randrange(h), rng.randrange(35, 75), rng.randrange(45, 100), 255, 12)
    if kind == 'torch':     # bright middle, dark surroundings
        frame = ImageEnhance.Brightness(frame).enhance(0.75)
        frame = spot(x + w // 2 + rng.randrange(-30, 31), y + h // 2 + rng.randrange(-40, 41), 150, 180, 130, 60)
        frame = spot(x + w // 2 + rng.randrange(-30, 31), y + h // 2 + rng.randrange(-40, 41), 40, 50, 255, 15)
    if kind == 'sleeve':    # plastic holder around the card, with reflections across it
        pad = int(w * rng.uniform(0.05, 0.11))
        plastic = Image.new('L', (W, H), 0)
        d = ImageDraw.Draw(plastic)
        d.rectangle([x - pad, y - pad, x + w + pad, y + h + pad], outline=200, width=3)
        for _ in range(3):
            sx = x + rng.randrange(-pad, w)
            d.line([sx, y - pad, sx + rng.randrange(-60, 61), y + h + pad], fill=rng.randrange(60, 130), width=rng.randrange(8, 30))
        frame = Image.composite(Image.new('RGB', (W, H), 'white'), frame, plastic.filter(ImageFilter.GaussianBlur(1.5)))
    return frame.filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.1)))


def fingers(rng):
    """A hand in view and no card."""
    frame = Image.new('RGB', (410, 730), tuple(rng.randrange(30, 190) for _ in range(3)))
    d = ImageDraw.Draw(frame)
    d.rectangle([0, 0, 410, rng.randrange(60, 200)], fill=tuple(rng.randrange(20, 220) for _ in range(3)))
    for _ in range(rng.randrange(1, 5)):
        x, y = rng.randrange(-80, 300), rng.randrange(150, 700)
        skin = (rng.randrange(90, 220), rng.randrange(60, 150), rng.randrange(40, 120))
        d.line([x - 150, y + 120, x + 60, y], fill=skin, width=rng.randrange(70, 150))
        d.ellipse([x, y - 60, x + 140, y + 60], fill=skin)
    return frame.filter(ImageFilter.GaussianBlur(rng.uniform(0.5, 4)))

def main():
    listing = json.loads(fetch(API) or b'[]')
    listing = sorted((c for c in listing if c.get('image') and '/tcgp/' not in c['image']), key=lambda c: c['id'])
    if len(listing) < 5000:
        sys.exit('card list looks incomplete')
    # Cards TCGdex lists without a picture (the current basic energies): use the shop's picture.
    have = {c['id'] for c in listing}
    for key, name, number, product in json.load(open('data/extra_images.json')):
        if key not in have:
            listing.append({'id': key, 'name': name, 'localId': number, 'image': EXTRA.format(product)})
    listing.sort(key=lambda c: c['id'])
    old = {}
    if os.path.exists('data/cards.json'):
        meta, blob = json.load(open('data/cards.json')), open('data/cards.bin', 'rb').read()
        if meta['dim'] == DIM:
            old = {c[0]: blob[i * DIM:(i + 1) * DIM] for i, c in enumerate(meta['cards'])}
    todo = [c for c in listing if c['id'] not in old]
    print(len(listing), 'cards with pictures,', len(todo), 'new')
    with ThreadPoolExecutor(8) as pool:
        for card, image in zip(todo, pool.map(picture, todo)):
            if image:
                old[card['id']] = describe(image)
    kept = [c for c in listing if c['id'] in old][:C.max_cards()]
    if len(kept) < len(listing) * 0.9:
        sys.exit(f'only {len(kept)} of {len(listing)} pictures, keeping the old index')
    blob = b''.join(old[c['id']] for c in kept)
    os.makedirs('data', exist_ok=True)
    open('data/cards.bin', 'wb').write(blob)
    meta = json.dumps({'dim': DIM, 'cards': [[c['id'], c['name'], c['localId'], c['image'].split('/en/', 1)[-1]] for c in kept]}, separators=(',', ':'))
    open('data/cards.json', 'w').write(meta)
    # The app reads this tiny file every time it opens, to know whether anything changed.
    open('data/cards.ver', 'w').write(hashlib.sha256(blob + meta.encode()).hexdigest()[:16])

    if '--no-tests' in sys.argv:
        return
    # How good is it? Real card pictures, deliberately spoiled.
    ctypes.memmove(C.card_buffer(), blob, len(blob))
    C.prepare(len(kept))
    rng = random.Random(1)
    sample = rng.sample(range(len(kept)), 400)
    with ThreadPoolExecutor(8) as pool:
        images = list(pool.map(picture, [kept[i] for i in sample]))
    exact = same = tried = 0
    right, wrong, spent = [], [], 0.0
    for i, image in zip(sample, images):
        if not image:
            continue
        shot = photo_of(image, rng)
        start = time.time()
        found = search(shot, len(kept))
        spent += time.time() - start
        tried += 1
        first, score = found[0]
        exact += first == i
        same += kept[first]['name'] == kept[i]['name']
        margin = score - next((s for j, s in found[1:] if kept[j]['name'] != kept[first]['name']), 0)
        (right if kept[first]['name'] == kept[i]['name'] else wrong).append((round(score, 3), round(margin, 3)))
    print(f'TEST {tried} cards: exact {exact / tried:.1%}, right name {same / tried:.1%}, {spent / tried * 1000:.0f} ms per search')
    for label, rows in (('right', right), ('wrong', wrong)):
        for k, what in ((0, 'score'), (1, 'margin')):
            values = sorted(r[k] for r in rows)
            if values:
                print(f'TEST {label} {what}: ' + ' '.join(f'p{p}={values[min(len(values) - 1, len(values) * p // 100)]}' for p in (1, 5, 10, 50, 90, 95, 99)))
    # cards anywhere in the frame
    hit = sure = bad = count = 0
    spent = 0.0
    for i, image in list(zip(sample, images))[:250]:
        if not image:
            continue
        frame = anywhere(image, rng)
        start = time.time()
        found, outline = follow(frame, len(kept))
        spent += time.time() - start
        first, score = found[0]
        margin = score - next((s for j, s in found[1:] if kept[j]['name'] != kept[first]['name']), 0)
        accepted = accepts(score, margin, outline)
        count += 1
        hit += kept[first]['name'] == kept[i]['name']
        sure += accepted and kept[first]['name'] == kept[i]['name']
        bad += accepted and kept[first]['name'] != kept[i]['name']
    print(f'TEST anywhere {count} frames: right name {hit / count:.1%}, accepted right {sure / count:.1%}, accepted wrong {bad / count:.1%}, {spent / count * 1000:.0f} ms')
    # tilt, glare, torch light, holo shine and plastic holders, on cards not used to choose the settings
    fresh = random.Random(2027).sample(range(len(kept)), 250)
    with ThreadPoolExecutor(8) as pool:
        pictures = [(i, p) for i, p in zip(fresh, pool.map(picture, [kept[i] for i in fresh])) if p]
    def look(frame):
        """As the app does it: straighten one way after another while unsure."""
        for turn in range(7):
            found, outline = follow(frame, len(kept), turn)
            first, score = found[0]
            if accepts(score, score - next((s for j, s in found[1:] if kept[j]['name'] != kept[first]['name']), 0), outline):
                return first
        return None
    for kind in ('clean', 'tilt', 'diagonal', 'sideways', 'upside', 'glare', 'torch', 'holo', 'sleeve'):
        r = random.Random(41)
        ok = bad = 0
        spent = time.time()
        for i, image in pictures:
            got = look(hard(image, kind, r))
            ok += got is not None and kept[got]['name'] == kept[i]['name']
            bad += got is not None and kept[got]['name'] != kept[i]['name']
        print(f'TEST hard {kind}: accepted right {ok / len(pictures):.0%}, wrong {bad / len(pictures):.1%}, {(time.time() - spent) / len(pictures) * 1000:.0f} ms')
    energy = [i for i, c in enumerate(kept) if c['name'].replace('Basic ', '') in {t + ' Energy' for t in ('Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Fairy')}]
    new = [i for i in energy if kept[i]['id'].startswith(('sve-', 'mee-'))]
    print(f'TEST basic energies in the index: {len(energy)}, of which newly added {len(new)}')
    picked = random.Random(5).sample(energy, min(60, len(energy) - len(new))) + new[:40]
    with ThreadPoolExecutor(8) as pool:
        shown = [(i, p) for i, p in zip(picked, pool.map(picture, [kept[i] for i in picked])) if p]
    for kind in ('clean', 'holo', 'sleeve'):
        r = random.Random(47)
        got = [(i, look(hard(image, kind, r))) for i, image in shown]
        ok = sum(g is not None and kept[g]['name'].replace('Basic ', '') == kept[i]['name'].replace('Basic ', '') for i, g in got)
        bad = sum(g is not None and kept[g]['name'].replace('Basic ', '') != kept[i]['name'].replace('Basic ', '') for i, g in got)
        print(f'TEST energy {kind}: right type {ok / len(got):.0%}, wrong type {bad / len(got):.1%}')
    # one look is enough for a clear match: how often would that happen with no card?
    r = random.Random(43)
    instant = 0
    for k in range(400):
        frame = table(r) if k % 2 else fingers(r)
        for turn in range(7):
            found, outline = follow(frame, len(kept), turn)
            first, score = found[0]
            margin = score - next((s for j, s in found[1:] if kept[j]['name'] != kept[first]['name']), 0)
            if outline and score >= 0.76 and margin >= 0.05:
                instant += 1
                break
    print(f'TEST no card: accepted on a single look {instant} of 400')
    r = random.Random(43)
    empty = [look(table(r) if k % 2 else fingers(r)) for k in range(400)]
    print(f'TEST no card {len(empty)} frames (tables and fingers): accepted {sum(x is not None for x in empty)}')
    # pictures that are not in the index at all must not look like a card
    nothing = []
    for _ in range(40):
        noise = Image.new('RGB', (360, 504), tuple(rng.randrange(256) for _ in range(3)))
        d = ImageDraw.Draw(noise)
        for _ in range(30):
            x, y = rng.randrange(360), rng.randrange(504)
            d.rectangle([x, y, x + rng.randrange(20, 160), y + rng.randrange(20, 160)], fill=tuple(rng.randrange(256) for _ in range(3)))
        nothing.append(search(noise.filter(ImageFilter.GaussianBlur(2)), len(kept))[0][1])
    print('TEST not-a-card best score max', round(max(nothing), 3))

if __name__ == '__main__':
    main()
