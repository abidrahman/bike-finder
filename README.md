# Bike Finder

A no-install local CLI mini app for finding and scoring used road/commuter bike deals, especially Facebook Marketplace listings that may be underpriced because they need manageable repairs.

## Quick start

```bash
npm run check
npm run demo
npm run reprocess
npm run review
npm run start
```

For a one-off fresh Marketplace scan limited to the last 24 hours, run:

```bash
node src/index.js --since-days=1 --skip-manual
```

`--since-days=1` forces Facebook Marketplace search URLs to use a 1-day lookback even if this is not the first run. `--skip-manual` prevents old URLs/imports from being mixed into that fresh scan.

For a faster scan that avoids slow comparable web research and uses shorter Marketplace detail waits, run:

```bash
node src/index.js --since-days=1 --skip-manual --fast-detail --max-listings=30 --no-web
```

If Facebook detail pages are currently flaky or opening/loading poorly, use card-only mode:

```bash
node src/index.js --since-days=1 --skip-manual --skip-detail --max-listings=30 --no-web
```

Detail fetching now uses one reusable detail tab and falls back to search-card text when a listing page does not load quickly. Tuning options:

- `--fast-detail` — shorter waits between detail checks.
- `--skip-detail` — do not open individual listing detail pages; analyze card/import text only.
- `--detail-timeout-ms=4000` — maximum wait per listing detail page before card fallback.
- `--detail-attempts=2` — retry a detail page a bounded number of times. Default is 1 to avoid long stalls.
- `--detail-nav-wait-ms=500` — initial pause after navigating to a listing detail URL.
- `--max-listings=30` and `--no-web` — useful runtime caps when you want quick triage.

No npm packages are required. The app uses Node built-ins and controls a local Chrome-family browser through the Chrome DevTools Protocol.

## What it does

1. Asks for your bike preferences at runtime: location label, radius, budget, rider size, commute/road/tri/trainer use, and repair tolerance.
2. Opens Chrome with a persistent local `browser-profile/` so you can manually log into Facebook Marketplace.
3. Searches road/commuter-focused terms, with a first-run 30-day lookback and later-run deduplication via `data/state.json`.
4. Reads listing cards and, unless `--skip-detail` is used, detail pages visible to your account. Obvious non-bike cards are prefiltered before detail fetching.
5. Detects issues like missing wheels, flat tires, broken chains, drivetrain problems, cracked frames, project-bike language, and vague descriptions.
6. Estimates repair cost ranges and repair-adjusted total cost.
7. Performs comparable-value research using stronger bike identity extraction, optional manual comps, previous local scan history, weighted source-specific comp normalization, and best-effort DuckDuckGo snippets when enabled.
8. Scores each listing for deal quality, commute fit, beginner tri/trainer fit, rider-size fit, repair-adjusted value, and risk, including explicit Great/Good/Fair/Overpriced deal labels.
9. Lets you curate report items as **Keep** or **Remove** so future runs skip listings you do not care about.
10. Generates `data/listings.json`, `reports/latest.md`, and `reports/latest.html`.

## Facebook Marketplace notes

This tool uses **user-assisted browser automation**. It does not bypass login, CAPTCHA, rate limits, access controls, or Facebook security features. You browse with your own local session.

If automated collection is flaky, use either fallback:

1. Paste listing URLs into `data/manual-listings.txt`, one URL per line.
2. Or open Facebook Marketplace in your browser, paste `src/facebook-collector-snippet.js` into the browser console, download the JSON export, move it into `data/imports/`, then rerun `npm run start`.

## Reports

Open the latest report with:

```bash
open reports/latest.html
```

The report includes ranking, repair estimates, score breakdowns, cautions, seller questions, and manual comp-search links.

## Keep / Remove curation

Each review report has **Keep**, **Remove**, and **Undo** buttons on every listing:

- **Keep** marks a listing as part of your watchlist. Kept listings are highlighted in future reports and can be carried forward from the previous report if they are not rediscovered in a later scan.
- **Remove** marks a listing as something you do not care about. Removed listings are skipped on future runs before detail fetching, scoring, and web comparable research.
- **Undo** clears the decision and returns the listing to normal handling.

Run the local review server after generating a report:

```bash
npm run review
```

This opens the latest report through `http://127.0.0.1:4173/`. You can click Keep/Remove/Undo on many listings, then click **Submit selections** once to save the batch to `data/listing-curation.json`. Until you click Submit, choices are only staged in the browser and can be discarded with **Discard pending**.

On the next `npm run review`, `npm run reprocess`, or fresh scan:

- submitted **Remove** listings are omitted from the active listing cards and skipped by the analyzer,
- submitted **Keep** listings appear in the **Shortlist / kept watchlist** section, including carried-forward listings from previous reports,
- listings without a saved decision appear in **New / undecided listings**.

The report also shows each listing’s Marketplace posted age clearly and adds a **Marketplace posted** filter so you can focus on items posted in the last 24 hours, 3 days, 7 days, 14 days, 30 days, older items, or unknown dates. Facebook often exposes relative text like `2 days ago`; Bike Finder preserves that text and uses a best-effort days estimate for filtering.

If you open `reports/latest.html` directly with `open reports/latest.html`, Submit cannot reach the local review server, so pending choices can only be saved as a browser-local draft. Run `npm run review` and click **Submit selections** to persist them to disk.

The curation file is intentionally ignored by Git because it contains your personal listing decisions.

## Comparable pricing and deal labels

The app now builds a comparable profile from brand, model family, year, frame material, drivetrain tier, brake type, category, and condition/repair risk. Market value is estimated from weighted comps rather than only broad category ranges:

- **Sold/completed comps** such as eBay sold listings receive the most weight.
- **Local active asking comps** from current/prior Bike Finder scans are discounted toward likely sale value.
- **Guide/retailer prices** such as Bicycle Blue Book, The Pro's Closet, or Buycycle are treated as sanity checks/upper-bound references.
- **Web snippet prices** are low-weight because snippets can include MSRP, unrelated parts, or non-sold prices.
- **Heuristics** remain as a fallback but no longer anchor market value to the listing's own asking price.

You can add your own verified comps in `data/market-comps.json` after the first run creates a template. Prefer sold prices when possible:

```json
{
  "comps": [
    {
      "title": "2019 Trek Domane AL 3 Shimano Sora",
      "price": 650,
      "status": "sold",
      "source": "ebay_sold",
      "url": "https://www.ebay.com/..."
    }
  ]
}
```

Deal labels are based on repair-adjusted midpoint cost divided by weighted market midpoint:

- **Great deal:** roughly ≤70% of market with meaningful savings and acceptable repair risk.
- **Good deal:** roughly ≤82% of market.
- **Fair / slightly under market:** near market value.
- **Overpriced / poor value:** repair-adjusted cost is high relative to weighted comps.

## Reprocess an existing run

If a scraper run collected bad titles or too many accessories, rerun the analyzer/report generator without scraping Facebook again:

```bash
npm run reprocess
```

This reads the saved listing data, recovers Marketplace titles from the listing text when possible, filters non-bike items into `data/excluded-listings.json`, and regenerates `reports/latest.html`.

The app now keeps a scan audit trail in:

- `data/all-listings.json` — normalized listings considered by the analyzer
- `data/listings.json` — kept bike/project-bike recommendations
- `data/excluded-listings.json` — accessories, trainers, kids bikes, stationary bikes, and non-bike findings that were filtered out
- `data/listing-curation.json` — your Keep/Remove decisions used to build the watchlist and skip removed listings

## Caveats

- Scores are triage heuristics, not professional appraisals.
- Always inspect frame integrity, drivetrain wear, wheels, braking, fit, serial number, and seller legitimacy before buying.
- Repair estimates vary by local shop labor rates and part quality.
- Facebook may not expose exact listing age consistently; 30-day behavior is best-effort.
