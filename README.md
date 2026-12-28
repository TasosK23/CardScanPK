# CardScannerPK
Pokémon card collection app (installable web app). Card data and prices: TCGdex.

Publish: repo Settings → Pages → Deploy from a branch → main, root. Open the page on your phone and choose "Add to Home screen".

Values are estimates: market trend price × condition percentage (editable in Settings).

Scan reads the printed card number on the phone (Tesseract.js, downloaded on first use).

Every release: bump APP_VERSION in update.js and the number in version.json.

Special versions (Cosmos holo etc.) come from tcgcsv.com (TCGplayer), rebuilt daily by .github/workflows/prices.yml.

Scanning matches the card picture (matcher/match.c, compiled to matcher.wasm by matcher/build.sh). The picture index in data/ is rebuilt daily by .github/workflows/index.yml.
