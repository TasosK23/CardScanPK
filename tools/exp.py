import ctypes, json, random, sys
from multiprocessing import Pool
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter
sys.path.insert(0, 'tools')
import build_index as B

meta, blob = json.load(open('data/cards.json')), open('data/cards.bin', 'rb').read()
cards = meta['cards']
url = lambda c: c[3] if c[3].startswith('http') else 'https://assets.tcgdex.net/en/' + c[3]

def shine(small, rng, phase):
    """Foil: coloured light ADDED to the card in moving bands, sparkles and a hot patch."""
    w, h = small.size
    bands = Image.new('RGB', (w, h))
    d = ImageDraw.Draw(bands)
    colours = [(255, 60, 60), (255, 230, 40), (40, 255, 110), (40, 190, 255), (200, 70, 255), (0, 0, 0)]
    step = w // 6
    for i in range(-14, 28):
        x = i * step + int(phase * step * 6)
        d.polygon([(x, 0), (x + step + 1, 0), (x - h // 3 + step + 1, h), (x - h // 3, h)], fill=colours[i % 6])
    strength = rng.uniform(0.35, 0.85)
    light = ImageEnhance.Brightness(bands.filter(ImageFilter.GaussianBlur(6))).enhance(strength)
    out = ImageChops.screen(small, light)
    d = ImageDraw.Draw(out)
    for _ in range(rng.randrange(40, 160)):
        x, y, r = rng.randrange(w), rng.randrange(h), rng.randrange(1, 4)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255))
    mask = Image.new('L', (w, h), 0)
    cx, cy = int((phase * 1.4 - 0.2) * w), int(h * rng.uniform(0.15, 0.85))
    ImageDraw.Draw(mask).ellipse([cx - w // 4, cy - h // 5, cx + w // 4, cy + h // 5], fill=rng.randrange(130, 256))
    return Image.composite(Image.new('RGB', (w, h), 'white'), out, mask.filter(ImageFilter.GaussianBlur(w // 10)))

def sequence(card, seed, kind):
    rng = random.Random(seed)
    W, H = 410, 730
    base = tuple(rng.randrange(30, 190) for _ in range(3))
    w = int(W * rng.uniform(0.6, 0.8)); h = int(w * 88 / 63)
    x, y = (W - w) // 2 + rng.randrange(-15, 16), (H - h) // 2 + rng.randrange(-35, 36)
    small = card.resize((w, h), Image.BICUBIC)
    light, phase = rng.uniform(0.65, 1.2), rng.random()
    for k in range(8):
        frame = Image.new('RGB', (W, H), base)
        face = shine(small, rng, (phase + k * 0.11) % 1) if kind == 'foil' else small
        frame.paste(face, (x + rng.randrange(-5, 6), y + rng.randrange(-5, 6)))
        frame = ImageEnhance.Brightness(frame).enhance(light * rng.uniform(0.95, 1.05))
        yield frame.filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.2)))

def record(frame):
    found, outline = B.follow(frame, len(cards), 0)
    data = frame.convert('RGBA').tobytes()
    return [(i, round(s, 3)) for i, s in found if i >= 0], outline

SETTINGS = {'off': {}, 'art85': {'art_percent': 85}, 'art92': {'art_percent': 92}, 'art100': {'art_percent': 100}}

def setup(name):
    for key, value in SETTINGS[name].items():
        (ctypes.c_float if isinstance(value, float) else ctypes.c_int).in_dll(B.C, key).value = value
    ctypes.memmove(B.C.card_buffer(), blob, len(blob))
    B.C.prepare(len(cards))

def job(item):
    seed, image, kind = item
    if kind == 'nothing':
        rng = random.Random(seed)
        first = B.table(rng) if seed % 2 else B.fingers(rng)
        frames = [first.filter(ImageFilter.GaussianBlur(rng.uniform(0.2, 1.0))) for _ in range(6)]
    else:
        frames = sequence(image, seed, kind)
    return [record(f) for f in frames]

name_of = lambda i: cards[i][1]

def margin(found):
    first, score = found[0]
    return score - next((s for j, s in found[1:] if name_of(j) != name_of(first)), 0)

def current(seq):
    """What app.js does now: one clear frame, or two that fit."""
    seen = {}
    for n, (found, outline) in enumerate(seq):
        first, score = found[0]
        if B.accepts(score, margin(found), outline):
            seen[first] = seen.get(first, 0) + 1
            if (score >= 0.76 and margin(found) >= 0.03) or seen[first] >= 2:
                return first, n + 1

def fused(seq, floor, need, lead):
    """Adds up how well each card does over the frames: a moving reflection hurts different parts each time."""
    for n in range(3, len(seq) + 1):
        window = seq[max(0, n - 6):n]
        total, times, best = {}, {}, {}
        for found, _ in window:
            for i, s in found:
                total[i] = total.get(i, 0) + max(0, s - 0.45)
                times[i] = times.get(i, 0) + 1
                best[i] = best.get(i, 0) + s
        top = max(total, key=total.get)
        other = max((v for i, v in total.items() if name_of(i) != name_of(top)), default=0)
        if times[top] >= need and best[top] / times[top] >= floor and (total[top] - other) / len(window) >= lead:
            return top, n

def hard_job(item):
    seed, image, kind = item
    found, outline = B.follow(B.hard(image, kind, random.Random(seed)), len(cards), 0)
    return (found[0][0] if B.accepts(found[0][1], margin(found), outline) else None)


REV = [('me06-001', 727563), ('me06-002', 727564), ('me06-003', 726510), ('me06-004', 727565), ('me06-005', 727566), ('me06-006', 727567), ('me06-007', 727568), ('me06-008', 727569), ('me06-009', 726511), ('me06-010', 727570), ('me06-012', 726513), ('me06-013', 726514), ('me06-015', 727571), ('me06-016', 727572), ('me06-017', 727573), ('me06-018', 726516), ('me06-019', 726517), ('me06-020', 727574), ('me06-021', 727575), ('me06-022', 727576), ('me06-024', 727577), ('me06-025', 727578), ('me06-026', 726519), ('me06-027', 727579), ('me06-028', 727580), ('me06-030', 727581), ('me06-031', 726521), ('me06-032', 726522), ('me06-034', 727582), ('me06-035', 726524), ('me06-036', 726525), ('me06-037', 727583), ('me06-038', 727584), ('me06-039', 727585), ('me06-040', 727586), ('me06-041', 728021), ('me06-042', 728022), ('me06-043', 728023), ('me06-044', 726526), ('me06-045', 726527), ('me06-046', 728024), ('me06-048', 728025), ('me06-049', 728026), ('me06-050', 728027), ('me06-051', 728028), ('me06-052', 728029), ('me06-053', 726529), ('me06-054', 726530), ('me06-055', 726531), ('me06-056', 728031), ('me06-057', 728032), ('me06-058', 726532), ('me06-059', 728033), ('me06-060', 726533), ('me06-061', 728034), ('me06-062', 728035), ('me06-063', 728036), ('me06-064', 728037), ('me06-065', 728038), ('me06-066', 728039), ('me06-068', 728041), ('me06-070', 726535), ('me06-071', 726536), ('me06-072', 726537), ('me06-073', 728042), ('me06-074', 728043), ('me06-075', 726538), ('me06-076', 728044), ('me06-077', 728045), ('me06-078', 726539), ('me06-079', 726540), ('me06-080', 726541), ('me06-081', 728046), ('me06-082', 728047), ('me06-083', 726542), ('me06-085', 726544), ('me06-086', 728048), ('me06-087', 728049), ('me06-089', 726545), ('me06-090', 726546), ('me06-091', 726547), ('me06-092', 726548), ('me06-093', 726549), ('me06-100', 726553), ('me06-101', 726554), ('me06-102', 726555), ('me06-103', 726556)]

def reverse(card, rng, strength):
    """Shine on everything but the picture window, as on a reverse holo."""
    w, h = card.size
    bands = Image.new('RGB', (w, h))
    d = ImageDraw.Draw(bands)
    colours = [(255, 90, 90), (255, 225, 80), (90, 255, 130), (80, 200, 255), (200, 100, 255), (255, 255, 255)]
    start, wide = rng.randrange(6), max(8, w // rng.randrange(5, 10))
    for i in range(-20, 40):
        x = i * wide
        d.polygon([(x, 0), (x + wide + 1, 0), (x - h // 2 + wide + 1, h), (x - h // 2, h)], fill=colours[(i + start) % 6])
    step = rng.randrange(w // 9, w // 5)
    for yy in range(0, h, step):
        for xx in range(0, w, step):
            d.ellipse([xx, yy, xx + step * 2 // 3, yy + step * 2 // 3], outline=(255, 255, 255), width=max(2, step // 8))
    shiny = Image.blend(card, bands.filter(ImageFilter.GaussianBlur(2)), rng.uniform(*strength))
    mask = Image.new('L', (w, h), 255)
    ImageDraw.Draw(mask).rectangle([w * .08, h * .11, w * .92, h * .47], fill=0)
    return Image.composite(shiny, card, mask)

def look_job(item):
    seed, image, kind = item
    rng = random.Random(seed)
    if kind in ('reverse', 'strong'):
        image = reverse(image, rng, (0.3, 0.55) if kind == 'reverse' else (0.55, 0.75))
    found, outline = B.follow(B.hard(image, 'plain' if kind in ('reverse', 'strong') else kind, rng), len(cards), 0)
    return found[0][0], bool(B.accepts(found[0][1], margin(found), outline))

if __name__ == '__main__':
    where = {c['id']: i for i, c in enumerate(cards)}
    fresh = random.Random(99).sample(range(len(cards)), 200)
    with ThreadPoolExecutor(8) as pool:
        pics = [(i, p) for i, p in zip(fresh, pool.map(B.picture, [{'image': url(cards[i])} for i in fresh])) if p]
        new = [(where[k], p) for k, p in REV if k in where]
        other = [(i, p) for (i, _), p in zip(new, pool.map(B.picture, [{'image': B.EXTRA.format(p)} for _, p in new])) if p]
    print('TEST pictures', len(pics), 'new set from the second source', len(other), flush=True)
    for name in SETTINGS:
        with Pool(4, setup, (name,)) as pool:
            for label, group, kind in (('second-source clean', other, 'clean'), ('second-source reverse', other, 'reverse'), ('reverse', pics, 'reverse'),
                                       ('strong', pics, 'strong'), ('clean', pics, 'clean'), ('glare', pics, 'glare'), ('holo', pics, 'holo'), ('sleeve', pics, 'sleeve')):
                got = list(zip(pool.map(look_job, [(k + 500, p, kind) for k, (_, p) in enumerate(group)]), group))
                top = sum(name_of(g) == name_of(i) for (g, _), (i, _) in got) / len(got)
                ok = sum(a and name_of(g) == name_of(i) for (g, a), (i, _) in got) / len(got)
                bad = sum(a and name_of(g) != name_of(i) for (g, a), (i, _) in got) / len(got)
                print(f'TEST {name} {label}: right {ok:.1%} wrong {bad:.1%} best-guess {top:.1%}', flush=True)
            runs = pool.map(job, [(k, None, 'nothing') for k in range(300)])
            print(f'TEST {name} nothing prompts {sum(bool(current(s)) for s in runs)}/300', flush=True)
