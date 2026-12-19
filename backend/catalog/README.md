# GameVerse catalog audit and expansion

The import added 200 games (IDs 202–401) to the original 201 records. It changed 24 existing cover references. It did not replace local files, rename existing entries, or write to personal libraries.

## Original artwork

All 200 numbered JPGs and their WebP alternatives existed. Reviewing the posters against the database titles exposed mismatched games and editions, some of which had valid filenames. Two pairs were pixel-identical despite representing different installments. Records 60 and 61 showed The Last of Us Part I, and records 102 and 103 showed Kingdom Come: Deliverance II. The import replaced the references on 61 and 103.

[Cover corrections](cover_corrections.json) lists each original path, replacement URL, and source title. Some replacements use artwork for a related edition, including Final Fantasy VII Remake Intergrade and San Andreas – The Definitive Edition. The Spider-Man Remastered change replaces a low-resolution source. The two unnumbered square uploads were later archived during asset cleanup.

Record 201 is a custom entry without a cover. It uses the local planet illustration in the library. The labels on records 1, 73 and 99 appear customized. They remain unchanged. The artwork for 73 follows the description about Basim and uses Assassin's Creed Mirage.

## Local card artwork

The [source inventory](card_sources.csv) identifies all 400 wide images in [the cards folder](../../public/static/images/cards). The [browser lookup](../../public/js/card-art.js) maps the original database value to a filename. A new cover selected by an admin takes precedence because its path has no matching entry. Existing portrait files remain available for narrow slots.

The database retains the original references. Deploy the static files and the revised scripts together. The local assets are store and publisher artwork. Check redistribution rights before publishing them. The artwork may show a specific edition or seasonal promotion.

## New entries

[Game data](games_200.json) includes Steam app IDs, original short summaries, English store metadata, and wide 616 × 353 artwork. The candidate pool came from [SteamSpy](https://steamspy.com/api.php). Each game's Steam store page is available at `https://store.steampowered.com/app/<steam_id>/`. Store data and asset paths came from Steam's IStoreBrowseService. The other cover corrections use PlayStation game pages and Riot Games.

- Ratings are Steam's filtered positive review percentages divided by ten. They are separate from personal ratings.
- Prices are a US dollar snapshot, preferring regular standalone prices where available. They do not track sales automatically.
- Dates generally refer to the Steam release. Microsoft Flight Simulator (2020) uses its original PC release.
- Credits list the first developer and publisher. Tags and player categories map to GameVerse's existing genres and modes. Platform coverage is PC and selected VR support, not a complete console inventory.

## Additional game details

[The second batch](details_200.json) adds a written overview, a primary story category, an engine or framework label and PC requirements to each of the 200 games. Each entry includes its Steam app ID and an engine reference. The overview follows the original short summary on the detail page. Story labels are editorial choices for the main experience. Games with multiple modes can fit more than one category.

The hardware fields come from the Windows section of Steam's app details response, for example [Garry's Mod](https://store.steampowered.com/app/4000/). Long hardware descriptions were condensed to fit the schema. These are publisher listings, including some legacy Windows versions. They do not guarantee current Steam client compatibility. Only 165 games list any recommended hardware in the supported fields. Unlisted values remain null. The schema has one OS field and does not cover every note, peripheral or VR requirement.

Engine references include developer sources, community reports and [SteamDB detections](https://steamdb.info/tech/). Automated detection can identify frameworks or middleware. Treat engine names as best estimates, especially for modified or proprietary technology.

Run `python backend/catalog/enrich_catalog.py` to preview missing values. The batch has already been applied. The optional `--apply` flag fills null engine and description fields and inserts missing story and requirement rows in one transaction. It checks titles and summaries against the original batch and restricts writes to IDs 202–401. It preserves existing rows and personal library data.
- The import uses external artwork URLs as database references. The browser uses the local copies described above.

## Verification

### Original catalog audit

The [correction list](original_corrections.json) records the original and updated field values, added labels and sources. On the first application, 156 games received hardware corrections. The update added 17 genre, 36 platform, 12 mode and six story links. It also filled the engine for ID 1 and the overview for ID 190, set the free price on ID 43 and recorded the US base price for ID 100. The three customized titles and custom record 201 are unchanged.

The review focused on missing links and matching minimum and recommended hardware rows. Bloodborne retains its PS4 hardware. The Last of Us Part II Remastered now lists both PS5 and PC and uses the PC requirements in its single hardware row. For San Andreas the original release determines the hardware, even though the card depicts a later edition.

The review retained existing fields where the store omitted a value, including some older recommendations. For five games with a smaller recommended installation than the new minimum, both tiers use the same minimum disk space. Guild Wars 2 had a copied recommendation below the published minimum. Its unsupported recommended CPU, GPU and RAM are now null. Legacy OS listings do not establish current launcher compatibility. Other prices, editions and platform lists may vary by store and region.

Run `python backend/catalog/repair_originals.py` for a read-only comparison. The corrections have already been applied. The optional `--apply` flag checks titles and prior values, applies the differences in one transaction and checks the result before committing. It never writes personal library rows.

### Expansion import

From the repository root, run `python backend/catalog/import_catalog.py` for the read-only preflight. The batch is already applied. The optional `--apply` flag is for a matching original database. It checks the expected previous covers and duplicate titles, then commits the additions and corrections together. A complete rerun exits without writing.

The post-import API check returned 401 distinct names. All 200 additions had the expected covers, summaries, prices, ratings, platforms, genres and modes. They start as not started with no global favorite or bookmark. The import added 744 genre links, 499 mode links and 205 platform links.

### Card artwork

The 400 wide cards use 395 WebP files and five JPEG files. Keep the filenames in `card_sources.csv` and `public/js/card-art.js` synchronized with `public/static/images/cards/`. The mapping keys are database cover references. Keep the original portrait files and their WebP variants wherever the detail view still uses them.
