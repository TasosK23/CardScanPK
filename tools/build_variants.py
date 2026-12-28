"""Collects special versions (Cosmos holo, stamped, pattern...) and their TCGplayer prices from tcgcsv.com."""
import json, os, re, sys, time, unicodedata, urllib.request
from datetime import datetime, timezone

BASE = 'https://tcgcsv.com/tcgplayer/3'  # category 3 = English Pokemon
OUT = 'data/variants.json'

def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'CardScanPK/1.0 (personal collection app)'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.load(res)['results']
        except Exception:
            if attempt == 2:
                raise
            time.sleep(5)

def plain(text):
    """Lowercase letters and digits only, accents and (brackets) removed. Same as plain() in prices.js."""
    text = unicodedata.normalize('NFD', re.sub(r'\([^)]*\)', '', text))
    return re.sub(r'[^a-z0-9]', '', text.lower())

# TCGplayer set name -> card database set name, where they differ.
SET_ALIASES = {'smbaseset': 'sunmoon', 'xybaseset': 'xy', 'swordshieldbaseset': 'swordshield',
    'scarletvioletbaseset': 'scarletviolet', 'blackandwhite': 'blackwhite', 'xypromos': 'xyblackstarpromos',
    'blackandwhitepromos': 'bwblackstarpromos', 'smpromos': 'smblackstarpromos'}

def set_key(group_name):
    """"SWSH02: Rebel Clash" -> "rebelclash", to compare with the card database's set name."""
    key = plain(re.sub(r'^(SM|XY|SWSH\d*|SV\d*|ME\d*)\s*(:| -)\s+', '', group_name))
    return SET_ALIASES.get(key, key)

def card_key(name, number):
    """Same rule as cardKey() in prices.js: name + number without leading zeros."""
    left, _, right = number.partition('/')
    strip = lambda s: re.sub(r'^([A-Z]*)0+(?=\d)', r'\1', s.strip().upper())
    return plain(name) + '|' + strip(left) + '/' + strip(right)

# Groups that sell separate (stamped, reprinted) copies of a card, even without a label in the title.
SPECIAL_GROUPS = re.compile(r'prize pack|deck exclusive|blister|league|championship cards|miscellaneous|promo', re.I)

def variants_of(group_name, products, prices):
    """Returns (card key, entry) pairs for products whose title names a special version."""
    by_id = {}
    for p in prices:
        if p.get('marketPrice'):
            by_id.setdefault(p['productId'], []).append(p)
    for product in products:
        number = next((d['value'] for d in product.get('extendedData', []) if d['name'] == 'Number'), '')
        tags = re.findall(r'\(([^)]*)\)', product['name'])
        tags = [t for t in tags if not re.fullmatch(r'[#\d/ ]+', t)]
        special = bool(SPECIAL_GROUPS.search(group_name))
        # Numbers without a total are only safe to match when they carry a prefix, like SWSH050.
        numbered = '/' in number or (special and re.match(r'[A-Za-z]+\d', number))
        if not numbered or not (tags or special):
            continue
        name = re.split(r'\s+-\s+[A-Z]*\d|\s*[\(\[]', product['name'])[0]
        name = re.sub(r'\s+[A-Z]*\d+[A-Z]?/[A-Z]*\d+$', '', name)
        for price in by_id.get(product['productId'], []):
            yield card_key(name, number), {'id': product['productId'], 'tag': ', '.join(tags),
                'print': price['subTypeName'], 'set': group_name, 'usd': price['marketPrice']}

def printings_of(group_name, products, prices):
    """Ordinary printings of main-set cards, for cards whose finishes the card database does not know."""
    promos = set_key(group_name).endswith('blackstarpromos')
    if SPECIAL_GROUPS.search(group_name) and not promos:
        return
    by_id = {}
    for p in prices:
        if p.get('marketPrice'):
            by_id.setdefault(p['productId'], []).append(p)
    for product in products:
        number = next((d['value'] for d in product.get('extendedData', []) if d['name'] == 'Number'), '')
        if not ('/' in number or (promos and re.match(r'[A-Za-z]+\d', number))) or re.search(r'\((?![#\d/ ]+\))', product['name']):
            continue
        name = re.split(r'\s+-\s+[A-Z]*\d|\s*[\(\[]', product['name'])[0]
        for price in by_id.get(product['productId'], []):
            yield card_key(name, number) + '|' + set_key(group_name), {'id': product['productId'],
                'print': price['subTypeName'], 'usd': price['marketPrice']}

def main():
    cards, base, failed = {}, {}, 0
    groups = get(BASE + '/groups')
    for group in groups:
        try:
            gid = group['groupId']
            products, prices = get(f'{BASE}/{gid}/products'), get(f'{BASE}/{gid}/prices')
            for key, entry in variants_of(group['name'], products, prices):
                cards.setdefault(key, []).append(entry)
            for key, entry in printings_of(group['name'], products, prices):
                base.setdefault(key, []).append(entry)
        except Exception as error:
            failed += 1
            print('skipped', group.get('name'), error, file=sys.stderr)
        time.sleep(0.15)
    # Never replace good data with a partial download.
    if failed > 3 or not cards:
        sys.exit(f'{failed} sets failed, keeping the old file')
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as f:
        json.dump({'updated': datetime.now(timezone.utc).date().isoformat(), 'cards': cards, 'base': base}, f, separators=(',', ':'), sort_keys=True)
    print(len(cards), 'cards with special versions')
    print('check:', cards.get(card_key('Ampharos', '029/086')))

if __name__ == '__main__':
    main()
