# CardScannerPK
Pokémon card collection app (installable web app). Card data and prices: TCGdex.

Publish: repo Settings → Pages → Deploy from a branch → main, root. Open the page on your phone and choose "Add to Home screen".

Values are estimates: market trend price × condition percentage (editable in Settings).

Scan reads the printed card number on the phone (Tesseract.js, downloaded on first use).

Every release: bump APP_VERSION in update.js and the number in version.json.

Special versions (Cosmos holo etc.) come from tcgcsv.com (TCGplayer), rebuilt daily by .github/workflows/prices.yml.

Scanning uses two small neural networks in the browser (neural-worker.js, models from CollectorVision). The index in data/neural* is rebuilt daily by .github/workflows/neural.yml.

License: the recognition models in models/ are AGPL-3.0 (models/LICENSE); this app's source is public here.
