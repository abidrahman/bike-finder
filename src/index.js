#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const DATA_DIR = path.resolve('data');
const REPORTS_DIR = path.resolve('reports');
const IMPORTS_DIR = path.join(DATA_DIR, 'imports');
const BROWSER_PROFILE_DIR = path.resolve('browser-profile');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const PREFS_PATH = path.join(DATA_DIR, 'preferences.json');
const RESEARCH_CACHE_PATH = path.join(DATA_DIR, 'research-cache.json');
const MANUAL_LISTINGS_PATH = path.join(DATA_DIR, 'manual-listings.txt');
const MARKET_COMPS_PATH = path.join(DATA_DIR, 'market-comps.json');
const CURATION_PATH = path.join(DATA_DIR, 'listing-curation.json');
const CDP_PORT = Number(process.env.BIKE_FINDER_CDP_PORT || 9222);
const CDP_BASE_URL = `http://127.0.0.1:${CDP_PORT}`;
const FORCED_LOOKBACK_DAYS = parseCliNumberArg('--since-days') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_SINCE_DAYS);
const SKIP_MANUAL_IMPORTS = process.argv.includes('--skip-manual') || process.env.BIKE_FINDER_SKIP_MANUAL === '1';
const CLI_MAX_LISTINGS = parseCliNumberArg('--max-listings') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_MAX_LISTINGS);
const CLI_MAX_WEB_RESEARCH = parseCliNumberArg('--max-web-research') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_MAX_WEB_RESEARCH);
const DISABLE_WEB_RESEARCH = process.argv.includes('--no-web') || process.env.BIKE_FINDER_NO_WEB === '1';
const FAST_DETAIL_MODE = process.argv.includes('--fast-detail') || process.env.BIKE_FINDER_FAST_DETAIL === '1';
const SKIP_DETAIL_FETCH = process.argv.includes('--skip-detail') || process.env.BIKE_FINDER_SKIP_DETAIL === '1';
const DETAIL_ATTEMPTS = Math.max(1, Math.floor(parseCliNumberArg('--detail-attempts') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_DETAIL_ATTEMPTS) ?? 1));
const DETAIL_TIMEOUT_MS = Math.max(1000, Math.floor(parseCliNumberArg('--detail-timeout-ms') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_DETAIL_TIMEOUT_MS) ?? (FAST_DETAIL_MODE ? 2500 : 5500)));
const DETAIL_NAVIGATE_WAIT_MS = Math.max(200, Math.floor(parseCliNumberArg('--detail-nav-wait-ms') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_DETAIL_NAV_WAIT_MS) ?? (FAST_DETAIL_MODE ? 350 : 650)));
const REVIEW_PORT = parseCliNumberArg('--review-port') ?? parseOptionalPositiveNumber(process.env.BIKE_FINDER_REVIEW_PORT) ?? 4173;

const DEFAULT_SEARCH_TERMS = [
  'road bike',
  'endurance road bike',
  'commuter bike',
  'fitness bike',
  'hybrid bike',
  'gravel bike',
  'triathlon bike',
  'trek road bike',
  'specialized road bike',
  'giant road bike',
  'cannondale road bike',
];

const KNOWN_BRANDS = [
  'Trek', 'Specialized', 'Giant', 'Cannondale', 'Cervelo', 'Cervélo', 'Felt', 'Scott', 'Bianchi', 'Fuji', 'Jamis', 'Marin',
  'Kona', 'Salsa', 'Surly', 'All-City', 'Canyon', 'Pinarello', 'Colnago', 'BMC', 'Orbea', 'Raleigh', 'Diamondback',
  'Norco', 'Soma', 'State', 'Poseidon', 'Ribble', 'Motobecane', 'Schwinn', 'Vilano', 'Retrospec', 'Priority', 'Co-op',
  'REI', 'Mercier', 'Kestrel', 'Quintana Roo', 'Argon', 'Liv', 'Electra', 'Aventon', 'Rad Power',
];
const DEPARTMENT_STORE_BRANDS = ['Huffy', 'Next', 'Kent', 'Mongoose', 'Roadmaster', 'Hyper', 'Genesis', 'Ozark Trail'];

const CATEGORY_PATTERNS = [
  ['stationary', /\b(peloton|stationary|exercise bike|spin bike|trainer only)\b/i, 8],
  ['kids', /\b(kids?|children|child|boys?|girls?|youth|balance bike|12\s?inch|16\s?inch|20\s?inch)\b/i, 8],
  ['bmx', /\b(bmx|dirt jumper|dk bike)\b/i, 7],
  ['cruiser', /\b(cruiser|beach cruiser|comfort bike)\b/i, 6],
  ['triathlon', /\b(triathlon|tri bike|tt bike|time trial|aero bars?|aerobars?)\b/i, 7],
  ['gravel', /\b(gravel|all-road|all road|cyclocross|cx bike|adventure bike)\b/i, 7],
  ['road', /\b(road bike|endurance|race bike|drop bar|drop bars|105|ultegra|dura-ace|claris|sora|tiagra|red axs|force axs)\b/i, 6],
  ['fitness', /\b(fitness bike|flat bar road|sirrus|fx\s?\d|fastroad|escape)\b/i, 5],
  ['hybrid', /\b(hybrid|dual sport|city bike)\b/i, 5],
  ['commuter', /\b(commuter|commuting|town bike|urban bike|fenders|rack)\b/i, 5],
  ['mountain', /\b(mountain bike|mtb|hardtail|full suspension|29er|27\.5|downhill|enduro)\b/i, 5],
  ['e-bike', /\b(e-?bike|electric bike|rad power|bosch motor|battery)\b/i, 7],
];

const ISSUE_PATTERNS = [
  ['frame_damage', 'Possible frame damage', /\b(cracked frame|frame crack|crack in frame|carbon crack|bent frame)\b/i, 'severe', 'frame_damage'],
  ['missing_wheels', 'Missing both wheels', /\b(no wheels|missing wheels|needs wheels)\b/i, 'high', 'wheel_pair'],
  ['missing_wheel', 'Missing or damaged wheel', /\b(missing (front|rear) wheel|needs (a )?(front|rear)?\s?wheel|bent rim|broken wheel)\b/i, 'high', 'wheel'],
  ['flat_tire', 'Flat tire / tube issue', /\b(flat tire|flat tyre|needs tube|needs tubes|puncture|won't hold air|doesn'?t hold air)\b/i, 'low', 'tube'],
  ['worn_tire', 'Tire replacement likely', /\b(needs tires|needs tyres|worn tires|dry rotted tires|cracked tires)\b/i, 'low', 'tire'],
  ['chain', 'Chain issue', /\b(needs chain|new chain needed|chain broken|broken chain|rusty chain|chain is off)\b/i, 'low', 'chain'],
  ['cassette', 'Cassette/freewheel wear', /\b(needs cassette|worn cassette|freewheel|skipping gears)\b/i, 'medium', 'cassette'],
  ['brakes', 'Brake work needed', /\b(brakes? (need|needs|don'?t|doesn'?t|not working|broken)|needs brake pads|brake pads|brake service)\b/i, 'medium', 'brake_service'],
  ['hydraulic_brake', 'Hydraulic brake service', /\b(needs bleed|brake bleed|hydraulic.*(soft|spongy|not working))\b/i, 'medium', 'hydraulic_brake'],
  ['shifting', 'Shifting/drivetrain work needed', /\b(shifter broken|shifters? (need|needs|not working|broken)|won'?t shift|doesn'?t shift|derailleur bent|needs derailleur|gear issues?)\b/i, 'medium', 'drivetrain_service'],
  ['derailleur', 'Derailleur replacement likely', /\b(rear derailleur broken|front derailleur broken|missing derailleur)\b/i, 'medium', 'derailleur'],
  ['cables', 'Cable/housing service likely', /\b(needs cables|new cables|cables? (stretched|rusty|seized))\b/i, 'low', 'cable_service'],
  ['tune_up', 'Tune-up needed', /\b(needs tune\s?up|could use a tune|needs adjustment|has been sitting|sat in garage|needs work)\b/i, 'low', 'tune_up'],
  ['bearing', 'Bearing service likely', /\b(bottom bracket|headset|hub bearing|bearings? (rough|loose|grindy))\b/i, 'medium', 'bearing_service'],
  ['saddle', 'Saddle/seat missing or damaged', /\b(no seat|missing seat|needs seat|needs saddle|saddle ripped)\b/i, 'low', 'saddle'],
  ['pedals', 'Pedals missing', /\b(no pedals|missing pedals|needs pedals)\b/i, 'low', 'pedals'],
  ['bar_tape', 'Bar tape/grips needed', /\b(needs bar tape|bar tape.*worn|needs grips|grips worn)\b/i, 'low', 'bar_tape'],
  ['ebike_battery', 'E-bike battery/electrical risk', /\b(battery (dead|bad|missing|not charging)|charger missing|electrical issue)\b/i, 'high', 'ebike_battery'],
  ['project', 'Project-bike language', /\b(project bike|for parts|parts bike|as-is|as is|mechanic special)\b/i, 'high', 'unknown_project'],
  ['not_rideable', 'Not currently rideable', /\b(not rideable|can'?t ride|cannot ride|not currently working)\b/i, 'high', 'unknown_project'],
  ['vague_condition', 'Vague condition / unknown maintenance', /\b(i don'?t know much about bikes|don'?t know what it needs|unknown issue|untested|not tested)\b/i, 'medium', 'unknown_project'],
];

const REPAIR_COSTS = {
  tune_up: ['Basic tune-up / safety check', 75, 180],
  tube: ['Tube replacement', 12, 45],
  tire: ['Tire replacement', 30, 100],
  chain: ['Chain replacement', 25, 90],
  cassette: ['Cassette/freewheel replacement', 45, 160],
  brake_service: ['Brake service / pads / adjustment', 35, 150],
  cable_service: ['Cable/housing service', 40, 140],
  drivetrain_service: ['Drivetrain/shifting service', 60, 220],
  derailleur: ['Derailleur replacement/repair', 55, 220],
  wheel: ['Wheel replacement or major wheel repair', 90, 350],
  wheel_pair: ['Wheelset replacement', 180, 650],
  saddle: ['Saddle/seat replacement', 25, 100],
  pedals: ['Pedal replacement', 20, 90],
  bar_tape: ['Road bar tape/grips', 20, 80],
  bearing_service: ['Bottom bracket/headset/hub bearing service', 60, 240],
  hydraulic_brake: ['Hydraulic brake bleed/service', 60, 180],
  ebike_battery: ['E-bike battery/electrical diagnosis', 250, 900],
  frame_damage: ['Frame damage/crack risk', 400, 2000],
  unknown_project: ['Unknown project-bike contingency', 100, 500],
};

const BAD_TITLE_RE = /^(chats?|marketplace|facebook|inbox|notifications?|browse all|buying|selling|details|message|send|today's picks|sponsored|location|categories)$/i;
const METADATA_TITLE_RE = /^(?:·\s*)?(?:within\s*)?\d+\s*mi(?:les)?(?:\s+away)?$|^[A-Z][a-zA-Z .'-]+,\s*[A-Z]{2}$|^\d+$/i;
const PAGE_CHROME_RE = /^(\d+ unread chats?|marketplace|browse all|jobs|notifications|inbox|marketplace access|buying|selling|create new listing|create multiple listings|location|categories|vehicles|property for rent|classifieds|clothing|electronics|entertainment|family|free stuff|garden and outdoors|hobbies|home goods|home improvement supplies|musical instruments|office supplies|pet supplies|property for sale|sporting goods|toys and games|buy-and-sell groups|sponsored|send seller a message|send|today's picks|just listed)$/i;
const ACCESSORY_TITLE_RE = /\b(pump|helmet|tailgate pad|handlebars?|handle bars?|stem\b|saddle|bike seat|child bike seat|bike trailer|dog trailer|seatpost|seat post|shifters?|brake shifters?|brake levers?|brake calipers?|brake lever|derailleur|cassette|chainring|chainrings|cranks?\b|crankset|crank arms?|groupset|group set|mini group|rotors?|bottom bracket|headset|pedals?|tires?|tyres?|tubes?|wheelset|wheels?\b|rim\b|fork\b|shock\b|trainer\b|kickr|repair stand|bike stand|storage stand|plant stand|work stand|hanger\b|rack\b|panniers?|bag\b|basket|lights?|lock\b|kryptonite|bottle cage|accessor(?:y|ies)|jersey|shorts|bib\b|shoes?|cleats?|computer mount|phone mount|conversion kit|e-?bike kit|hub motor|controller|battery only)\b/i;
const EXPLICIT_ACCESSORY_RE = /\b(bike repair stand|storage stand|plant stand|bicycle hanger|bike hanger|work stand|wall mount pump|tailgate pad|smart bike helmet|bike helmet|carbon fiber handlebars?|bike accessories lot|bike trailer|dog bike trailer|cycling tires?|road bike cycling tires|dropbar .*shifters?|factory shock|bike saddle|bike seat|child bike seat|smart trainer|kickr core|bike rack|pannier|frame bag|handlebar bag|road bike stem|bike stem|brake levers?|mini group|groupset|group set|cranks? only|crankset only|chain ?rings? only|hub motor|e-?bike kit|conversion kit|bike mount|kryptonite.*lock|bike lock|priced shoes|jordan\s+4)\b/i;
const COMPLETE_BIKE_RE = /\b((?:road|mountain|hybrid|commuter|fitness|gravel|triathlon|tt|time trial|electric|cruiser|bmx)\s+bike|e-?bike|dual sport)\b/i;
const PROJECT_BIKE_RE = /\b(frameset|frame set|bike frame|bicycle frame|road frame|gravel frame|touring bicycle frame|aluminum bike frame|carbon(?: fibre| fiber)?\s*(?:\d+cm\s*)?frame|project bike|parts bike|mechanic special)\b/i;
const DETAIL_STOP_RE = /^(Location is approximate|Seller information|Seller details|Sponsored|Send seller a message|Today's picks|Related searches|Similar items)$/i;
const STATIONARY_ITEM_RE = /\b(peloton|pro[-\s]?form|weslo|nordictrack|myx\b|echelon spin|spin bike|studio bike|stationary bike|exercise bike|recumbent bike|indoor bicycle|indoor bike|smart trainer|bike trainer|kickr|direto)\b/i;
const MOTORIZED_ITEM_RE = /\b(pit bike|dirt bike|\bSSR\b|fuel injection|\bEFI\b|gas(?:oline)? powered|motorcycle|moped|scooter)\b/i;
const CHILD_ITEM_RE = /\b(woom\s*(?:go\s*)?\d?|balance bike|kids?|children|child|boys?|girls?|youth|little girl|12\s?(?:inch|in|”|")|14\s?(?:inch|in|”|")|16\s?(?:inch|in|”|")|20\s?(?:inch|in|”|")|24\s?(?:inch|in|”|").*youth|trail\s+24|hot\s?rock)\b/i;
const TRICYCLE_ITEM_RE = /\b(adult\s+)?tricycle\b/i;
const NON_BIKE_TITLE_RE = /\b(lego|ninjago|onitsuka|tiger shoes?|jordan\s+4|gym equipment|sasquatch strength|plant stand|storage stand|bicycle hanger|bike hanger)\b/i;
const LOW_VALUE_UNKNOWN_TITLE_RE = /^(bike|2 bikes|bicycles?\b.*|lightweight quality bike)$/i;
const BIKE_MODEL_RE = /\b(dual sport|road warrior|sirrus|crossroads|dolce|alight|domane|caad|speedster|poprad|traveler|outpost trail|mb-?4|f500|q5\b|xr-?7|mountain track|trek\s+1100|impulse|la\s?bomba|linus|delmar|rockhopper|stumpjumper|fx\s?\d|escape|defy|contend|tcr|synapse|quick|bad boy|topstone|checkpoint|diverge|roubaix|allez|emonda|madone|hardrock|city classic|boardwalk|firenze|takara|nishiki|khs|pure cycles|critical fixed|folding bike|fixed gear|fixie|raleigh capri)\b/i;
const SPARSE_ADULT_BIKE_RE = /\b(fixed gear|fixie|fold(?:ing| up)|city classic|boardwalk|adult bike|full sized bike|lightweight quality bike|bike ranger|made in holland|hardrock|takara bike|pure cycles|critical fixed|khs|brentwood|2 bikes|bicycles?\b|bike\b|bicycle\b)\b/i;

const MODEL_FAMILY_PATTERNS = [
  /\bdomane\s+(?:alr?|al|slr?|sl)?\s*\d?\b/i, /\bemonda\s+(?:alr?|slr?|sl)?\s*\d?\b/i, /\bmadone\s+(?:slr?|sl)?\s*\d?\b/i, /\bcheckpoint\s+(?:alr?|sl)?\s*\d?\b/i,
  /\bfx\s*\d(?:\.\d)?\b/i, /\bdual\s+sport\s*\d(?:\.\d)?\b/i, /\bverve\s*\d(?:\.\d)?\b/i,
  /\ballez(?:\s+elite|\s+sport|\s+comp)?\b/i, /\broubaix(?:\s+sl\d?|\s+expert|\s+comp|\s+sport)?\b/i, /\bdiverge(?:\s+e5|\s+elite|\s+comp|\s+sport)?\b/i,
  /\btarmac(?:\s+sl\d?)?\b/i, /\bsirrus\s*(?:x\s*)?\d?(?:\.\d)?\b/i, /\bdolce(?:\s+elite|\s+sport)?\b/i, /\brockhopper(?:\s+comp|\s+sport|\s+expert)?\b/i,
  /\bdefy(?:\s+advanced)?\s*\d?\b/i, /\bcontend(?:\s+ar|\s+sl)?\s*\d?\b/i, /\btcr(?:\s+advanced)?\s*\d?\b/i, /\bescape\s*\d?(?:\s+disc)?\b/i,
  /\bsynapse(?:\s+carbon|\s+alloy)?\s*\d?\b/i, /\bcaad\s*(?:8|9|10|12|13|optimo)?\b/i, /\btopstone(?:\s+carbon|\s+alloy)?\s*\d?\b/i, /\bquick\s*\d?\b/i,
  /\bscott\s+speedster\s*\d?\b/i, /\bspeedster\s*\d?\b/i, /\bjamis\s+(?:ventura|renegade|coda)\b/i, /\bfelt\s+(?:z|f|fr|vr)\s*\d?\b/i,
  /\bcerv[eé]lo\s+(?:r|s|p|c)\s*\d?\b/i, /\bcanyon\s+(?:endurace|ultimate|grail|grizl|roadlite)\b/i,
];

const DRIVETRAIN_TIERS = [
  { label: 'Shimano Dura-Ace', family: 'Shimano', level: 10, valueMultiplier: 1.42, regex: /\bdura[\s-]?ace\b/i },
  { label: 'SRAM Red', family: 'SRAM', level: 10, valueMultiplier: 1.42, regex: /\b(?:sram\s+red|red\s+axs|red\s+etap)\b/i },
  { label: 'Campagnolo Super Record', family: 'Campagnolo', level: 10, valueMultiplier: 1.45, regex: /\bsuper\s+record\b/i },
  { label: 'Shimano Ultegra', family: 'Shimano', level: 8, valueMultiplier: 1.25, regex: /\bultegra\b/i },
  { label: 'SRAM Force', family: 'SRAM', level: 8, valueMultiplier: 1.23, regex: /\b(?:sram\s+force|force\s+axs|force\s+etap)\b/i },
  { label: 'Campagnolo Record/Chorus', family: 'Campagnolo', level: 8, valueMultiplier: 1.22, regex: /\b(?:campagnolo\s+)?(?:record|chorus)\b/i },
  { label: 'Shimano 105', family: 'Shimano', level: 6, valueMultiplier: 1.08, regex: /\b(?:shimano\s*)?105\b/i },
  { label: 'SRAM Rival', family: 'SRAM', level: 6, valueMultiplier: 1.07, regex: /\b(?:sram\s+)?rival\b/i },
  { label: 'Shimano GRX', family: 'Shimano', level: 6, valueMultiplier: 1.08, regex: /\bgrx\s*(?:400|600|800|rx\d+)?\b/i },
  { label: 'Shimano Tiagra', family: 'Shimano', level: 4, valueMultiplier: 0.95, regex: /\btiagra\b/i },
  { label: 'SRAM Apex', family: 'SRAM', level: 4, valueMultiplier: 0.95, regex: /\b(?:sram\s+)?apex\b/i },
  { label: 'Shimano Sora', family: 'Shimano', level: 3, valueMultiplier: 0.88, regex: /\bsora\b/i },
  { label: 'Shimano Claris', family: 'Shimano', level: 2, valueMultiplier: 0.8, regex: /\bclaris\b/i },
  { label: 'Shimano Tourney/Altus/Acera/Alivio', family: 'Shimano', level: 1, valueMultiplier: 0.7, regex: /\b(?:tourney|altus|acera|alivio)\b/i },
];

async function main() {
  await ensureRuntimeDirs();
  if (process.argv.includes('--review')) {
    await startReviewServer();
    return;
  }
  if (process.argv.includes('--reprocess')) {
    await reprocessExistingRun();
    return;
  }
  if (process.argv.includes('--demo')) {
    await runDemo();
    return;
  }

  const rl = createInterface({ input, output });
  try {
    const state = await readJson(STATE_PATH, { seenListings: {} });
    const curation = await readListingCuration();
    const curationStats = summarizeCuration(curation);
    const firstRun = !state.lastRunAt || Object.keys(state.seenListings).length === 0;
    console.log('\n🚲 Bike Finder');
    console.log(firstRun ? 'First run detected: default lookback is 30 days.' : `Previous run: ${state.lastRunAt}`);
    if (curationStats.remove > 0 || curationStats.keep > 0) console.log(`Curation loaded: ${curationStats.keep} kept watchlist item(s), ${curationStats.remove} removed item(s) will be skipped.`);
    if (FORCED_LOOKBACK_DAYS) console.log(`Marketplace lookback override: only searching listings from the last ${FORCED_LOOKBACK_DAYS} day(s).`);
    if (SKIP_MANUAL_IMPORTS) console.log('Manual/imported listings will be skipped for this run.');
    if (CLI_MAX_LISTINGS) console.log(`Runtime listing cap override: ${CLI_MAX_LISTINGS} listing(s).`);
    if (DISABLE_WEB_RESEARCH) console.log('Web comparable research disabled for this run.');
    if (FAST_DETAIL_MODE) console.log('Fast detail mode enabled for this run.');
    if (SKIP_DETAIL_FETCH) console.log('Listing detail page fetches disabled; using search-card data only.');
    else console.log(`Detail fetch budget: ${DETAIL_ATTEMPTS} attempt(s), ${DETAIL_TIMEOUT_MS}ms max wait per listing.`);
    console.log('No npm packages are required. Browser automation uses Chrome DevTools Protocol directly.\n');

    const preferences = await askPreferences(rl, state);
    const collected = [];
    const useFacebook = await promptConfirm(rl, 'Collect listings from Facebook Marketplace now?', true);
    let browserSession;
    if (useFacebook) {
      browserSession = await launchOrConnectChrome(rl);
      if (browserSession) collected.push(...await collectMarketplaceListings(rl, browserSession, preferences, state, curation));
      else await openSearchUrlsFallback(preferences, state);
    }

    const manualCards = SKIP_MANUAL_IMPORTS ? [] : await readManualListingCards(curation);
    const importedCards = SKIP_MANUAL_IMPORTS ? [] : await readImportedListingCards();
    const allExtraCards = dedupe([...manualCards, ...importedCards], (item) => item.url);
    const extraCardsAfterCuration = allExtraCards.filter((card) => !isRemovedListing(card, curation));
    const removedManualImportCount = allExtraCards.length - extraCardsAfterCuration.length;
    const extraCards = extraCardsAfterCuration
      .filter((card) => preferences.rescoreSeenListings || isKeptListing(card, curation) || !state.seenListings[card.url]);
    if (extraCards.length > 0) {
      if (!browserSession) {
        const openBrowserForManual = await promptConfirm(rl, `Found ${extraCards.length} manual/imported listing(s). Open/connect Chrome to detail them now?`, true);
        if (openBrowserForManual) browserSession = await launchOrConnectChrome(rl);
      }
      const detailManual = browserSession
        ? await promptConfirm(rl, `Found ${extraCards.length} manual/imported listing(s). Detail URLs in the browser now?`, true)
        : false;
      if (detailManual && browserSession) collected.push(...await fetchListingDetailsForCards(browserSession, extraCards));
      else collected.push(...extraCards.map(cardToDetails));
    }

    const collectedUnique = dedupe(collected, (listing) => listing.url);
    const removedCollectedCount = collectedUnique.filter((listing) => isRemovedListing(listing, curation)).length;
    const listings = collectedUnique.filter((listing) => !isRemovedListing(listing, curation)).slice(0, preferences.maxListings);
    const researchCache = await readJson(RESEARCH_CACHE_PATH, { entries: {} });
    cleanResearchCache(researchCache);
    const { scored, excluded, processedListings, skippedRemovedCount } = await processListingBatch(listings, preferences, researchCache, { curation });
    const reportScored = await mergeKeptWatchlist(scored, curation);
    const removedSkippedCount = removedManualImportCount + removedCollectedCount + skippedRemovedCount;

    await writeJson(RESEARCH_CACHE_PATH, researchCache);
    await writeReports(reportScored, preferences, { excluded, scannedCount: listings.length, processedListings, curation, removedSkippedCount });
    const scoreMap = new Map(scored.map((item) => [item.listing.url, item.score.total]));
    await writeJson(STATE_PATH, markListingsSeen(state, processedListings, scoreMap));

    console.log('\nDone.');
    console.log('Reports written to reports/latest.md and reports/latest.html.');
    if (reportScored.length > 0) {
      const top = sortByBuyerPriority(reportScored)[0];
      console.log(`Top candidate: ${top.score.total}/100 — ${top.listing.title || top.listing.url}`);
    } else {
      console.log('No bike listings made it through filtering. Try broader searches, data/manual-listings.txt, or data/imports/*.json.');
    }
    if (excluded.length > 0) console.log(`Excluded ${excluded.length} non-bike/accessory listing(s); see reports/latest.html for audit details.`);
    if (removedSkippedCount > 0) console.log(`Skipped ${removedSkippedCount} listing(s) previously marked Remove.`);
  } finally {
    rl.close();
  }
}

async function runDemo() {
  const preferences = defaultPreferences();
  preferences.enableWebResearch = false;
  const curation = await readListingCuration();
  const sampleListings = [
    {
      url: 'demo://trek-domane', source: 'manual', title: '2018 Trek Domane AL 3 Road Bike 56cm', price: 450,
      location: 'Demo City', listedAgeText: '2 days ago', discoveredAt: nowIso(),
      description: 'Good condition Trek Domane aluminum road bike, 56cm, Shimano Sora, 700c wheels. Needs tune up and new chain. Great commuter or beginner tri bike.',
    },
    {
      url: 'demo://project-cannondale', source: 'manual', title: 'Cannondale CAAD road bike project', price: 120,
      location: 'Demo City', listedAgeText: '1 week ago', discoveredAt: nowIso(),
      description: 'Cannondale CAAD frame, no wheels, needs chain, has been sitting. Project bike / mechanic special.',
    },
  ];
  const researchCache = { entries: {} };
  const { scored, excluded, skippedRemovedCount } = await processListingBatch(sampleListings, preferences, researchCache, { log: false, curation });
  const reportScored = await mergeKeptWatchlist(scored, curation);
  await writeReports(reportScored, preferences, { excluded, scannedCount: sampleListings.length - skippedRemovedCount, mode: 'demo', curation, removedSkippedCount: skippedRemovedCount });
  console.log('Demo report written to reports/latest.md and reports/latest.html.');
}

async function reprocessExistingRun() {
  const preferences = { ...defaultPreferences(), ...await readJson(PREFS_PATH, {}) };
  const curation = await readListingCuration();
  const raw = await readJson(path.join(DATA_DIR, 'all-listings.json'), undefined)
    ?? await readJson(path.join(DATA_DIR, 'listings.json'), []);
  const excludedRaw = await readJson(path.join(DATA_DIR, 'excluded-listings.json'), []);
  const listings = dedupe([
    ...raw.map((item) => item.listing || item),
    ...excludedRaw.map((item) => item.listing || item),
  ].filter((listing) => listing?.url), (listing) => listing.url);
  const researchCache = await readJson(RESEARCH_CACHE_PATH, { entries: {} });
  cleanResearchCache(researchCache);
  const reprocessPreferences = { ...preferences, enableWebResearch: false, maxWebResearchQueries: 0 };
  const { scored, excluded, processedListings, skippedRemovedCount } = await processListingBatch(listings, reprocessPreferences, researchCache, { log: true, curation });
  const reportScored = await mergeKeptWatchlist(scored, curation);
  await writeJson(RESEARCH_CACHE_PATH, researchCache);
  await writeReports(reportScored, reprocessPreferences, { excluded, scannedCount: listings.length - skippedRemovedCount, mode: 'reprocess', processedListings, curation, removedSkippedCount: skippedRemovedCount });
  console.log(`Reprocessed ${listings.length - skippedRemovedCount} listing(s): kept ${scored.length}, excluded ${excluded.length}.`);
  if (skippedRemovedCount > 0) console.log(`Skipped ${skippedRemovedCount} listing(s) previously marked Remove.`);
  console.log('Reports written to reports/latest.md and reports/latest.html.');
}

async function processListingBatch(listings, preferences, researchCache, options = {}) {
  const scored = [];
  const excluded = [];
  const processedListings = [];
  const curation = normalizeListingCuration(options.curation);
  const activeListings = [];
  let skippedRemovedCount = 0;
  for (const listing of listings) {
    if (isRemovedListing(listing, curation)) {
      skippedRemovedCount += 1;
      if (options.log !== false) console.log(`Skipping removed listing: ${listing.title || listing.url}`);
    } else {
      activeListings.push(listing);
    }
  }
  const marketContext = await buildMarketContext(activeListings, curation);
  let webQueriesUsed = 0;
  for (const [index, originalListing] of activeListings.entries()) {
    const listing = normalizeListingForAnalysis(originalListing);
    processedListings.push(listing);
    let classification = classifyListingItem(listing);
    if (!classification.include && shouldIncludeKeptManualFallback(listing, curation)) {
      classification = {
        include: true,
        type: 'manual_unverified_marketplace_url',
        confidence: 0.35,
        reason: 'Manually kept Marketplace URL; included even though Facebook did not expose enough detail to verify the item.',
      };
    }
    listing.itemClassification = classification;
    if (options.log !== false) console.log(`\nAnalyzing ${index + 1}/${listings.length}: ${listing.title || listing.url}`);
    if (!classification.include) {
      excluded.push({ listing, classification });
      if (options.log !== false) console.log(`Excluded: ${classification.type} — ${classification.reason}`);
      continue;
    }
    const analysis = analyzeListing(listing, preferences);
    analysis.itemClassification = classification;
    analysis.qualityFlags = buildQualityFlags(listing, analysis);
    const { research, networkQueryUsed } = await researchComparableValue(listing, analysis, preferences, researchCache, preferences.maxWebResearchQueries - webQueriesUsed, marketContext);
    if (networkQueryUsed) webQueriesUsed += 1;
    const score = scoreListing(listing, analysis, research, preferences);
    scored.push(annotateCurationStatus({ listing, analysis, comparable: research, score }, curation));
  }
  return { scored, excluded, processedListings, webQueriesUsed, skippedRemovedCount };
}

async function askPreferences(rl, state) {
  const saved = await readJson(PREFS_PATH, {});
  const defaults = Object.keys(saved).length > 0 && await promptConfirm(rl, 'Use saved preferences as defaults?', true) ? saved : defaultPreferences();
  const locationLabel = await promptText(rl, 'Marketplace location label for this report', defaults.locationLabel);
  const radiusMiles = await promptNumber(rl, 'Search radius in miles', defaults.radiusMiles);
  const minBudget = await promptNumber(rl, 'Minimum price to consider', defaults.minBudget);
  const maxBudget = await promptNumber(rl, 'Maximum asking price budget', defaults.maxBudget);
  const riderHeightInches = parseLengthToInches(await promptText(rl, 'Your height (examples: 5\'10", 70in, 178cm). Blank if unknown', defaults.riderHeightInches ? `${defaults.riderHeightInches}in` : ''));
  const riderInseamInches = parseLengthToInches(await promptText(rl, 'Your cycling inseam if known (examples: 31in, 79cm). Blank if unknown', defaults.riderInseamInches ? `${defaults.riderInseamInches}in` : ''));
  const commuteDistanceMiles = await promptNumber(rl, 'Approximate one-way commute distance in miles', defaults.commuteDistanceMiles);
  const primaryUsages = await promptMulti(rl, 'Primary use cases', ['commute', 'road', 'triathlon', 'trainer', 'fitness', 'gravel'], defaults.primaryUsages);
  const mechanicalComfort = await promptChoice(rl, 'Repair comfort', ['none', 'basic', 'intermediate', 'advanced'], defaults.mechanicalComfort);
  const repairTolerance = await promptChoice(rl, 'Repair tolerance', ['none', 'minor', 'moderate', 'project'], defaults.repairTolerance);
  const includeNeedsWork = await promptConfirm(rl, 'Include “needs work” listings if repair-adjusted value looks good?', defaults.includeNeedsWork);
  const maxListings = await promptNumber(rl, 'Safety cap: maximum listings to analyze this run', defaults.maxListings);
  const firstRunLookbackDays = await promptNumber(rl, 'First-run lookback window in days', defaults.firstRunLookbackDays);
  const searchTerms = (await promptText(rl, 'Marketplace search terms, comma-separated', defaults.searchTerms.join(', '))).split(',').map((term) => term.trim()).filter(Boolean);
  const enableWebResearch = await promptConfirm(rl, 'Enable free best-effort web comparable research? (Slower, may be blocked.)', defaults.enableWebResearch);
  const maxWebResearchQueries = enableWebResearch ? await promptNumber(rl, 'Maximum web research queries this run', defaults.maxWebResearchQueries) : 0;
  const rescoreSeenListings = Object.keys(state.seenListings || {}).length > 0
    ? await promptConfirm(rl, 'Re-score listings already seen in previous runs?', defaults.rescoreSeenListings)
    : true;
  const preferences = { locationLabel, radiusMiles, minBudget, maxBudget, riderHeightInches, riderInseamInches, commuteDistanceMiles, primaryUsages, mechanicalComfort, repairTolerance, includeNeedsWork, maxListings, firstRunLookbackDays, searchTerms, enableWebResearch, maxWebResearchQueries, rescoreSeenListings };
  await writeJson(PREFS_PATH, preferences);
  return preferences;
}

function defaultPreferences() {
  return {
    locationLabel: 'local area', radiusMiles: 25, minBudget: 0, maxBudget: 1200,
    riderHeightInches: undefined, riderInseamInches: undefined, commuteDistanceMiles: 5,
    primaryUsages: ['commute', 'road', 'triathlon', 'trainer'], mechanicalComfort: 'basic', repairTolerance: 'moderate', includeNeedsWork: true,
    maxListings: 75, firstRunLookbackDays: 30, searchTerms: DEFAULT_SEARCH_TERMS, enableWebResearch: true, maxWebResearchQueries: 20, rescoreSeenListings: false,
  };
}

async function promptText(rl, message, defaultValue = '') {
  const suffix = defaultValue !== undefined && defaultValue !== '' ? ` (${defaultValue})` : '';
  const answer = (await rl.question(`${message}${suffix}: `)).trim();
  return answer || defaultValue || '';
}

async function promptNumber(rl, message, defaultValue = 0) {
  while (true) {
    const answer = await promptText(rl, message, String(defaultValue ?? 0));
    const parsed = Number(answer);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    console.log('Please enter a valid non-negative number.');
  }
}

async function promptConfirm(rl, message, defaultValue = true) {
  const suffix = defaultValue ? 'Y/n' : 'y/N';
  const answer = (await rl.question(`${message} (${suffix}): `)).trim().toLowerCase();
  if (!answer) return defaultValue;
  return ['y', 'yes', 'true', '1'].includes(answer);
}

async function promptChoice(rl, message, choices, defaultValue) {
  console.log(`${message}: ${choices.map((choice, index) => `${index + 1}) ${choice}`).join('  ')}`);
  const answer = await promptText(rl, 'Choose by number or value', defaultValue);
  const numeric = Number(answer);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= choices.length) return choices[numeric - 1];
  return choices.includes(answer) ? answer : defaultValue;
}

async function promptMulti(rl, message, choices, defaultValues) {
  console.log(`${message}: ${choices.join(', ')}`);
  const answer = await promptText(rl, 'Enter comma-separated values', defaultValues.join(', '));
  const selected = answer.split(',').map((value) => value.trim()).filter((value) => choices.includes(value));
  return selected.length ? selected : defaultValues;
}

async function launchOrConnectChrome(rl) {
  try {
    await waitForCdp(1200);
    console.log(`Connected to existing Chrome DevTools session on port ${CDP_PORT}.`);
    return { baseUrl: CDP_BASE_URL };
  } catch {
    // Launch below.
  }

  const chromePath = await findChromeExecutable();
  if (!chromePath) {
    console.warn('Could not find Google Chrome/Chromium/Edge/Brave. Falling back to manual search URLs.');
    return undefined;
  }

  await fs.mkdir(BROWSER_PROFILE_DIR, { recursive: true });
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${BROWSER_PROFILE_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    'https://www.facebook.com/marketplace/',
  ];
  const child = spawn(chromePath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  await waitForCdp(12_000);
  console.log('Opened Chrome with a local Bike Finder browser profile.');
  console.log('- Log into Facebook if needed.');
  console.log('- Set/confirm Marketplace location and radius if Facebook asks.');
  console.log('- The app uses your normal visible browser session and does not bypass access controls.\n');
  await rl.question('Press Enter here when Facebook Marketplace is ready in the browser. ');
  return { baseUrl: CDP_BASE_URL };
}

async function waitForCdp(timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${CDP_BASE_URL}/json/version`, { signal: AbortSignal.timeout(700) });
      if (response.ok) return await response.json();
    } catch {
      await sleep(300);
    }
  }
  throw new Error('Chrome DevTools Protocol did not become available.');
}

async function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/opt/homebrew/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // continue
    }
  }
  return undefined;
}

async function collectMarketplaceListings(rl, browserSession, preferences, state, curation = { items: {} }) {
  const page = await openCdpPage(browserSession, 'https://www.facebook.com/marketplace/');
  const cards = await collectSearchCards(page, preferences, state, curation);
  const filtered = cards
    .filter((card) => !isRemovedListing(card, curation))
    .filter((card) => preferences.rescoreSeenListings || isKeptListing(card, curation) || !state.seenListings?.[card.url])
    .slice(0, preferences.maxListings);
  console.log(`\nCollected ${cards.length} unique Marketplace candidates; ${filtered.length} will be detailed/analyzed.`);
  const detailed = await fetchListingDetailsForCards(browserSession, filtered, page);
  await page.close();
  return detailed;
}

async function collectSearchCards(page, preferences, state, curation = { items: {} }) {
  const unique = new Map();
  const lookbackDays = FORCED_LOOKBACK_DAYS || (state.lastRunAt ? undefined : preferences.firstRunLookbackDays);
  for (const term of preferences.searchTerms) {
    if (unique.size >= preferences.maxListings) break;
    const url = buildMarketplaceSearchUrl(term, preferences, lookbackDays);
    console.log(`\nSearching Marketplace: ${term}`);
    await page.navigate(url, 3500);
    let stagnantScrolls = 0;
    let previousCount = unique.size;
    for (let scroll = 0; scroll < 18 && unique.size < preferences.maxListings; scroll += 1) {
      const candidates = await page.evaluate(`(() => {
        const normalize = (url) => {
          try { const parsed = new URL(url, location.origin); const match = parsed.pathname.match(/\\/marketplace\\/item\\/(\\d+)/i); return match ? 'https://www.facebook.com/marketplace/item/' + match[1] + '/' : parsed.href; } catch { return url; }
        };
        return [...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((anchor) => {
          const container = anchor.closest('[role="article"], [data-testid], div') || anchor;
          const image = container.querySelector('img');
          return { url: normalize(anchor.href), text: (container.innerText || container.textContent || '').trim(), imageUrl: image && image.src };
        });
      })()`);
      for (const candidate of candidates || []) {
        const parsed = parseCard(candidate);
        if (!parsed) continue;
        if (isRemovedListing(parsed, curation)) continue;
        if (!preferences.rescoreSeenListings && !isKeptListing(parsed, curation) && state.seenListings?.[parsed.url]) continue;
        unique.set(parsed.url, parsed);
      }
      stagnantScrolls = unique.size === previousCount ? stagnantScrolls + 1 : 0;
      previousCount = unique.size;
      if (stagnantScrolls >= 4) break;
      await page.evaluate('window.scrollBy(0, Math.max(1600, document.body.scrollHeight / 3))');
      await sleep(1500 + Math.floor(Math.random() * 800));
    }
  }
  return [...unique.values()];
}

function buildMarketplaceSearchUrl(term, preferences, lookbackDays) {
  const params = new URLSearchParams({ query: term, exact: 'false', sortBy: 'creation_time_descend' });
  if (preferences.minBudget > 0) params.set('minPrice', String(preferences.minBudget));
  if (preferences.maxBudget > 0) params.set('maxPrice', String(preferences.maxBudget));
  if (preferences.radiusMiles > 0) params.set('radius', String(preferences.radiusMiles));
  if (lookbackDays) params.set('daysSinceListed', String(lookbackDays));
  return `https://www.facebook.com/marketplace/search/?${params.toString()}`;
}

async function fetchListingDetailsForCards(browserSession, cards, existingPage) {
  if (cards.length === 0) return [];
  const results = new Array(cards.length);
  const detailQueue = [];
  for (const [index, card] of cards.entries()) {
    const decision = shouldFetchListingDetail(card);
    if (decision.fetch) {
      detailQueue.push({ index, card });
    } else {
      console.log(`Skipping detail ${index + 1}/${cards.length}: ${card.title || card.url} (${decision.reason})`);
      results[index] = listingFromSkippedDetail(card, decision.reason);
    }
  }
  if (detailQueue.length === 0) return results.filter(Boolean);

  if (existingPage) console.log(`Detailing ${detailQueue.length} listing(s) in one reusable detail tab; the search tab will stay open.`);
  const page = await openCdpPage(browserSession, 'about:blank');
  try {
    for (const [queueIndex, { index, card }] of detailQueue.entries()) {
      console.log(`Detailing ${queueIndex + 1}/${detailQueue.length} (${index + 1}/${cards.length} overall): ${card.title || card.url}`);
      results[index] = await fetchListingDetails(page, card);
      await sleep((FAST_DETAIL_MODE ? 100 : 250) + Math.floor(Math.random() * (FAST_DETAIL_MODE ? 100 : 250)));
    }
  } finally {
    await page.close();
  }
  return results.filter(Boolean);
}

async function fetchListingDetails(page, card, options = {}) {
  const manualMarketplaceUrl = isManualMarketplaceCard(card);
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DETAIL_ATTEMPTS), manualMarketplaceUrl ? 2 : 1);
  const detailTimeoutMs = Math.max(DETAIL_TIMEOUT_MS, manualMarketplaceUrl ? 9000 : 0);
  let lastAssessment;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (attempt > 1) await page.navigate('about:blank', 100);
      await page.navigate(card.url, DETAIL_NAVIGATE_WAIT_MS);
      const { snapshot, assessment } = await waitForListingDetailSnapshot(page, card, detailTimeoutMs);
      lastAssessment = assessment;
      if (!assessment.usable) {
        console.warn(`  Detail attempt ${attempt}/${maxAttempts} incomplete: ${assessment.reason}.`);
        if (assessment.loginOrUnavailable) break;
        await sleep((FAST_DETAIL_MODE ? 150 : 300) + Math.floor(Math.random() * 150));
        continue;
      }

      await expandListingDetails(page);
      await sleep(FAST_DETAIL_MODE ? 120 : 300);
      const expandedSnapshot = await readListingDetailSnapshot(page);
      const expandedAssessment = assessListingDetailSnapshot(expandedSnapshot, card);
      const bestSnapshot = expandedAssessment.score >= assessment.score ? expandedSnapshot : snapshot;
      const bestAssessment = expandedAssessment.score >= assessment.score ? expandedAssessment : assessment;
      console.log(`  Detail loaded: ${bestAssessment.reason}.`);
      return listingFromDetailSnapshot(bestSnapshot, card, bestAssessment);
    }

    console.warn(`  Detail unavailable; using card fallback (${lastAssessment?.reason || 'timed out'}).`);
    return listingFromDetailFallback(card, lastAssessment?.reason || 'detail page did not yield listing content');
  } catch (error) {
    console.warn(`Failed to detail ${card.url}: ${error.message}`);
    return listingFromDetailFallback(card, error.message || 'browser extraction failed');
  }
}

async function waitForListingDetailSnapshot(page, card, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot;
  let lastAssessment;
  while (Date.now() < deadline) {
    lastSnapshot = await readListingDetailSnapshot(page);
    lastAssessment = assessListingDetailSnapshot(lastSnapshot, card);
    if (lastAssessment.usable) return { snapshot: lastSnapshot, assessment: lastAssessment };
    if (lastAssessment.loginOrUnavailable) break;
    await sleep(FAST_DETAIL_MODE ? 250 : 350);
  }
  lastSnapshot = lastSnapshot || await readListingDetailSnapshot(page);
  lastAssessment = lastAssessment || assessListingDetailSnapshot(lastSnapshot, card);
  return { snapshot: lastSnapshot, assessment: lastAssessment };
}

async function readListingDetailSnapshot(page) {
  return await page.evaluate(`(() => {
    const rawText = document.body?.innerText || '';
    const lines = rawText.split('\\n').map((line) => line.trim()).filter(Boolean);
    const h1 = document.querySelector('h1')?.innerText?.trim() || '';
    const imgs = [...document.querySelectorAll('img')].map((img) => img.src).filter(Boolean).slice(0, 8);
    return { lines, h1, imgs, rawText, url: location.href, readyState: document.readyState, title: document.title || '' };
  })()`);
}

async function expandListingDetails(page) {
  await page.evaluate(`(() => [...document.querySelectorAll('[role="button"], span, div')]
    .filter((el) => /see more|more/i.test(el.innerText || '')).slice(0, 8).forEach((el) => { try { el.click(); } catch {} }))()`);
}

function assessListingDetailSnapshot(snapshot = {}, card = {}) {
  const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const rawText = String(snapshot.rawText || '');
  const normalizedText = normalizeWhitespace(rawText);
  const detailMarkerCount = countListingDetailMarkers(lines, rawText);
  const finalUrl = String(snapshot.url || '');
  const expectedItemId = marketplaceItemId(card.url);
  const actualItemId = marketplaceItemId(finalUrl);
  const redirect = describeFacebookRedirect(snapshot, card);
  const urlMatches = snapshotUrlMatchesCard(snapshot.url, card.url);
  const hasTitle = hasListingTitleSignal(snapshot, card);
  const hasPrice = hasListingPriceSignal(snapshot, card);
  const shellOnly = isMarketplaceChromeOnlyText(rawText);
  const loginOrUnavailable = redirect.loginOrUnavailable || /log in to facebook|you must log in|content isn't available|content is unavailable|listing isn't available|this item isn't available|this listing is no longer available/i.test(normalizedText);
  const score = (urlMatches ? 2 : 0) + Math.min(detailMarkerCount, 4) + (hasTitle ? 2 : 0) + (hasPrice ? 1 : 0) - (shellOnly ? 5 : 0) - (loginOrUnavailable ? 5 : 0);
  const likelyManualDetailDespiteUrl = isManualMarketplaceCard(card) && expectedItemId && !actualItemId && detailMarkerCount >= 3 && hasPrice;
  const usable = (urlMatches || likelyManualDetailDespiteUrl) && !shellOnly && !loginOrUnavailable && (detailMarkerCount >= 2 || (hasTitle && hasPrice) || (hasTitle && detailMarkerCount >= 1));
  const reasonParts = [];
  if (!urlMatches) reasonParts.push(`URL did not remain on the target listing (expected item ${expectedItemId || 'unknown'}, ended at ${truncate(finalUrl || 'unknown URL', 220)}${actualItemId ? `; actual item ${actualItemId}` : ''})`);
  if (redirect.reason) reasonParts.push(redirect.reason);
  if (shellOnly) reasonParts.push('only Marketplace shell/sidebar text is visible');
  if (loginOrUnavailable) reasonParts.push('Facebook reports login or unavailable content');
  if (hasTitle) reasonParts.push('title visible');
  if (hasPrice) reasonParts.push('price visible');
  if (detailMarkerCount) reasonParts.push(`${detailMarkerCount} detail marker(s)`);
  if (!reasonParts.length) reasonParts.push(`body has ${normalizedText.length} character(s), no listing markers yet`);
  return { usable, score, reason: reasonParts.join(', '), urlMatches, shellOnly, loginOrUnavailable, hasTitle, hasPrice, detailMarkerCount, finalUrl, expectedItemId, actualItemId };
}

function describeFacebookRedirect(snapshot = {}, card = {}) {
  const finalUrl = String(snapshot.url || '');
  const normalizedText = normalizeWhitespace(snapshot.rawText || '');
  let reason = '';
  let loginOrUnavailable = false;
  try {
    const parsed = new URL(finalUrl, 'https://www.facebook.com');
    const pathName = parsed.pathname.toLowerCase();
    if (/^\/login\b|^\/checkpoint\b|^\/recover\b/.test(pathName)) {
      reason = `Facebook redirected to ${pathName}`;
      loginOrUnavailable = true;
    } else if (pathName === '/marketplace' || pathName === '/marketplace/') {
      reason = 'Facebook redirected to Marketplace home instead of the item page';
    } else if (/unsupportedbrowser|privacy|help|policies/i.test(pathName)) {
      reason = `Facebook redirected to ${pathName}`;
    }
  } catch {
    // Keep text-based checks below.
  }
  if (/this content isn't available|content isn't available right now|this listing is no longer available|listing isn't available|this item isn't available|item isn't available|couldn'?t find this listing|marketplace isn'?t available to you|you can no longer view this listing/i.test(normalizedText)) {
    reason = reason || 'Facebook reports that the listing/content is unavailable';
    loginOrUnavailable = true;
  }
  return { reason, loginOrUnavailable };
}

function listingFromDetailSnapshot(snapshot = {}, card = {}, assessment = {}) {
  const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const title = truncate(sanitizeTitle(snapshot.h1) || sanitizeTitle(card.title) || sanitizeTitle(findLikelyTitle(lines)), 180);
  const price = card.price ?? parseMoney(lines.find((line) => /^\$\s*[0-9]/.test(line)) || snapshot.rawText);
  const description = extractSection(lines, ['Description'], ['Seller information', 'Seller details', 'Location', 'Map', 'Similar items', 'Related searches', 'Marketplace']);
  const location = card.location || extractFollowingLine(lines, 'Location') || extractLocationFromLines(lines);
  const sellerName = extractSellerName(lines);
  const listedAgeText = card.listedAgeText || lines.find((line) => /listed\s+.*ago|\b\d+\s+(minute|hour|day|week|month)s?\s+ago\b/i.test(line));
  return normalizeListingForAnalysis({
    ...card,
    title,
    price,
    description: truncate(description, 6000),
    location: truncate(location, 160),
    sellerName: truncate(sellerName, 120),
    listedAgeText: truncate(listedAgeText, 80),
    imageUrl: card.imageUrl || snapshot.imgs?.[0],
    rawText: truncate(snapshot.rawText, 12000),
    detailStatus: 'loaded',
    detailQuality: assessment.reason,
    detailedAt: nowIso(),
  });
}

function listingFromDetailFallback(card = {}, reason = 'detail page did not yield listing content') {
  const cleanDescription = card.description && !isMarketplaceChromeOnlyText(card.description) ? card.description : card.cardText;
  const fallbackText = [card.rawText, card.text, cleanDescription, card.cardText].find((value) => value && !isMarketplaceChromeOnlyText(value)) || card.cardText || '';
  return normalizeListingForAnalysis({
    ...card,
    description: cleanDescription,
    rawText: fallbackText,
    detailStatus: 'failed',
    detailFailureReason: truncate(reason, 240),
    detailedAt: nowIso(),
  });
}

function listingFromSkippedDetail(card = {}, reason = 'detail fetch skipped') {
  const fallbackText = [card.rawText, card.text, card.description, card.cardText].find((value) => value && !isMarketplaceChromeOnlyText(value)) || card.cardText || '';
  return normalizeListingForAnalysis({
    ...card,
    description: card.description || card.text || card.cardText,
    rawText: fallbackText,
    detailStatus: 'skipped',
    detailSkipReason: truncate(reason, 240),
    detailedAt: nowIso(),
  });
}

function shouldFetchListingDetail(card = {}) {
  if (SKIP_DETAIL_FETCH) return { fetch: false, reason: 'disabled by --skip-detail' };
  if (isManualMarketplaceCard(card)) return { fetch: true, reason: 'manual Marketplace URL' };
  const normalized = normalizeListingForAnalysis(card);
  const classification = classifyListingItem(normalized);
  if (!classification.include && classification.confidence >= 0.85) {
    return { fetch: false, reason: `card prefilter: ${classification.type}` };
  }
  return { fetch: true, reason: classification.reason };
}

function isManualMarketplaceCard(card = {}) {
  return card.source === 'manual' && Boolean(marketplaceItemId(card.url));
}

function shouldIncludeKeptManualFallback(listing = {}, curation = { items: {} }) {
  return isManualMarketplaceCard(listing)
    && isKeptListing(listing, curation)
    && (listing.detailStatus === 'failed' || listing.detailStatus === 'skipped' || !hasUsefulDescription(listing));
}

function snapshotUrlMatchesCard(snapshotUrl, cardUrl) {
  const expectedId = marketplaceItemId(cardUrl);
  if (!expectedId) return true;
  return marketplaceItemId(snapshotUrl) === expectedId;
}

function marketplaceItemId(url) {
  try {
    return new URL(url, 'https://www.facebook.com').pathname.match(/\/marketplace\/item\/(\d+)/i)?.[1];
  } catch {
    return String(url || '').match(/\/marketplace\/item\/(\d+)/i)?.[1];
  }
}

function countListingDetailMarkers(lines = [], rawText = '') {
  const text = String(rawText || '');
  let count = 0;
  if (lines.some((line) => /^Details$/i.test(line))) count += 1;
  if (lines.some((line) => /^Seller (?:information|details)$/i.test(line))) count += 1;
  if (lines.some((line) => /^Condition$/i.test(line))) count += 1;
  if (lines.some((line) => /^(Brand|Material|Type|Wheel size|Frame size|Color)$/i.test(line))) count += 1;
  if (/Location is approximate/i.test(text)) count += 1;
  if (/listed\s+.*(?:ago|in)|\b\d+\s+(?:minute|hour|day|week|month)s?\s+ago\b/i.test(text)) count += 1;
  return count;
}

function hasListingTitleSignal(snapshot = {}, card = {}) {
  if (sanitizeTitle(snapshot.h1)) return true;
  const text = normalizeWhitespace(snapshot.rawText || '').toLowerCase();
  const candidates = [card.title, titleFromCardText(card.cardText, card.price)].map((value) => sanitizeTitle(value)).filter(Boolean);
  for (const candidate of candidates) {
    const normalized = normalizeWhitespace(candidate).toLowerCase();
    if (normalized.length >= 6 && text.includes(normalized)) return true;
    const tokens = [...tokenSet(candidate)].filter((token) => !['bike', 'bicycle'].includes(token));
    if (tokens.length >= 2 && tokens.filter((token) => text.includes(token)).length >= Math.min(3, tokens.length)) return true;
  }
  return false;
}

function hasListingPriceSignal(snapshot = {}, card = {}) {
  const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const cardPrice = normalizeListingPrice(card.price);
  if (cardPrice !== undefined) return lines.some((line) => parseMoney(line) === cardPrice) || new RegExp(`\\$\\s*${String(cardPrice).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}(?:\\D|$)`).test(snapshot.rawText || '');
  return lines.some((line) => isListingPriceLine(line));
}

function isMarketplaceChromeOnlyText(text) {
  const raw = String(text || '');
  const normalized = normalizeWhitespace(raw);
  if (!normalized) return false;
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  if (countListingDetailMarkers(lines, raw) > 0) return false;
  const chromeSignals = [
    /Number of unread notifications/i,
    /Marketplace\s+Browse all\s+Jobs\s+Notifications\s+Inbox/i,
    /Categories\s+Vehicles\s+Property for rent/i,
    /Location\s+[A-Z][a-zA-Z .'-]+,\s*[A-Z]{2}\s+·?\s*Within\s+\d+\s*mi/i,
  ].filter((regex) => regex.test(normalized)).length;
  return chromeSignals > 0 && normalized.length < 1600;
}

async function openCdpPage(browserSession, url) {
  const response = await fetch(`${browserSession.baseUrl}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!response.ok) throw new Error(`Could not create Chrome tab: HTTP ${response.status}`);
  const target = await response.json();
  const cdp = await CdpClient.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return {
    async navigate(nextUrl, waitMs = 2500) {
      await cdp.send('Page.navigate', { url: nextUrl });
      await sleep(waitMs);
    },
    async evaluate(expression) {
      const response = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 12_000 });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.text || 'Browser evaluation failed');
      return response.result?.value;
    },
    async close() {
      try {
        if (target.id) await fetch(`${browserSession.baseUrl}/json/close/${encodeURIComponent(target.id)}`, { signal: AbortSignal.timeout(1200) });
      } catch {
        // Best-effort cleanup; closing the WebSocket below still releases the local client.
      }
      cdp.close();
    },
  };
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
        else resolve(message.result || {});
      }
    });
  }
  static connect(url) {
    if (typeof WebSocket === 'undefined') throw new Error('This Node version lacks global WebSocket; use Node 22+ or 25+');
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new CdpClient(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error('Could not connect to Chrome DevTools WebSocket')), { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(payload);
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP command timed out: ${method}`));
        }
      }, 20_000).unref?.();
    });
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function openSearchUrlsFallback(preferences, state) {
  const lookbackDays = FORCED_LOOKBACK_DAYS || (state.lastRunAt ? undefined : preferences.firstRunLookbackDays);
  const urls = preferences.searchTerms.slice(0, 5).map((term) => buildMarketplaceSearchUrl(term, preferences, lookbackDays));
  console.log('\nOpening a few Marketplace searches in your default browser. Use manual-listings.txt or the console snippet fallback.');
  for (const url of urls) await openUrl(url);
}

function openUrl(url) {
  return new Promise((resolve) => execFile('open', [url], () => resolve()));
}

function parseCard(candidate) {
  const url = normalizeMarketplaceUrl(candidate.url);
  if (!url.includes('/marketplace/item/')) return undefined;
  const lines = String(candidate.text || '').split('\n').map(normalizeWhitespace).filter(Boolean);
  const text = normalizeWhitespace(candidate.text || '');
  const priceLine = lines.find((line) => /\$\s*[0-9]/.test(line));
  const price = parseMoney(candidate.priceText || priceLine || text);
  const title = sanitizeTitle(candidate.title) || sanitizeTitle(inferCardTitle(lines, priceLine));
  const listedAgeText = lines.find((line) => /\b(min|mins|hour|hours|day|days|week|weeks|month|months)\b/i.test(line));
  const location = lines.find((line) => /,\s*[A-Z]{2}\b/.test(line) || /\bmi(?:les)? away\b/i.test(line));
  return normalizeListingForAnalysis({ url, source: 'facebook', title: truncate(title, 160), price, location: truncate(location, 120), listedAgeText, imageUrl: candidate.imageUrl, cardText: truncate(text, 1000), discoveredAt: nowIso(), description: candidate.description });
}

function cardToDetails(card) {
  return normalizeListingForAnalysis({ ...card, description: card.description || card.text || card.cardText, rawText: card.rawText || card.text || card.cardText });
}

async function readManualListingCards(curation = { items: {} }) {
  try {
    const raw = await fs.readFile(MANUAL_LISTINGS_PATH, 'utf8');
    return raw.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((url) => {
      const normalizedUrl = normalizeMarketplaceUrl(url);
      const decision = getListingDecision(normalizedUrl, curation);
      const itemId = marketplaceItemId(normalizedUrl);
      const genericTitle = /^facebook marketplace listing\s+\d+$/i.test(decision?.title || '');
      const title = decision?.title && !genericTitle ? decision.title : decision?.status === 'keep' ? `Manually saved Marketplace bike ${itemId || ''}`.trim() : undefined;
      return { url: normalizedUrl, source: 'manual', title, price: decision?.price, cardText: title, discoveredAt: nowIso() };
    });
  } catch {
    await fs.writeFile(MANUAL_LISTINGS_PATH, '# Paste one Facebook Marketplace listing URL per line. Lines starting with # are ignored.\n', 'utf8');
    return [];
  }
}

async function readImportedListingCards() {
  await fs.mkdir(IMPORTS_DIR, { recursive: true });
  const files = await fs.readdir(IMPORTS_DIR).catch(() => []);
  const cards = [];
  for (const file of files.filter((item) => item.endsWith('.json'))) {
    try {
      const payload = JSON.parse(await fs.readFile(path.join(IMPORTS_DIR, file), 'utf8'));
      const listings = Array.isArray(payload) ? payload : payload.listings || [];
      for (const listing of listings) {
        const card = parseCard({ ...listing, text: listing.text || listing.rawText || listing.description || '', priceText: listing.priceText });
        if (card) cards.push(normalizeListingForAnalysis({ ...card, source: 'manual', description: listing.description || listing.text, rawText: listing.rawText || listing.text }));
      }
    } catch (error) {
      console.warn(`Could not read import ${file}: ${error.message}`);
    }
  }
  return cards;
}

function normalizeListingForAnalysis(listing) {
  const rawText = listing.rawText || listing.text || listing.description || listing.cardText || '';
  const core = extractListingCore(rawText, listing);
  const coreDescription = core.description && !isMarketplaceChromeOnlyText(core.description) ? core.description : undefined;
  const listingDescription = listing.description && !isMarketplaceChromeOnlyText(listing.description) ? listing.description : undefined;
  const cardDescription = listing.cardText && !isMarketplaceChromeOnlyText(listing.cardText) ? listing.cardText : undefined;
  const coreBlockText = core.blockText && !isMarketplaceChromeOnlyText(core.blockText) ? core.blockText : undefined;
  const title = truncate(sanitizeTitle(core.title) || sanitizeTitle(listing.title) || sanitizeTitle(titleFromCardText(listing.cardText, listing.price)) || 'Untitled listing', 180);
  const description = truncate(coreDescription || listingDescription || cardDescription, 6000);
  const price = normalizeListingPrice(listing.price) ?? normalizeListingPrice(core.price);
  const listedAgeText = listing.listedAgeText || core.listedAgeText;
  const location = listing.location || core.location;
  const coreText = normalizeWhitespace([title, description, coreBlockText, listing.cardText].filter(Boolean).join(' '));
  return { ...listing, title, price, description, listedAgeText, location, coreText, rawText };
}

function normalizeListingPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 && price <= 15000 ? price : undefined;
}

function extractListingCore(rawText, listing = {}) {
  const lines = String(rawText || '')
    .split('\n')
    .map((line) => normalizeWhitespace(line.replace(/\u00a0/g, ' ')))
    .filter(Boolean);
  const usefulLines = lines.filter((line) => !PAGE_CHROME_RE.test(line));
  const priceIndexes = usefulLines
    .map((line, index) => ({ line, index, price: parseMoney(line) }))
    .filter((item) => item.price !== undefined && isListingPriceLine(item.line));

  let titleIndex = -1;
  let priceIndex = -1;
  let price = listing.price;
  for (const item of priceIndexes) {
    const previous = previousTitleLine(usefulLines, item.index);
    if (previous && !BAD_TITLE_RE.test(previous.line)) {
      titleIndex = previous.index;
      priceIndex = item.index;
      price = price ?? item.price;
      break;
    }
  }

  const fallbackTitle = sanitizeTitle(listing.title) || sanitizeTitle(titleFromCardText(listing.cardText, listing.price));
  const title = titleIndex >= 0 ? usefulLines[titleIndex] : fallbackTitle;
  const start = titleIndex >= 0 ? titleIndex : 0;
  let end = usefulLines.length;
  for (let index = Math.max(start + 1, 0); index < usefulLines.length; index += 1) {
    if (DETAIL_STOP_RE.test(usefulLines[index])) {
      end = index;
      break;
    }
  }
  const blockLines = usefulLines.slice(start, end);
  const listedAgeText = usefulLines.find((line) => /listed\s+.*(?:ago|in)|\b\d+\s+(minute|hour|day|week|month)s?\s+ago\b/i.test(line));
  const location = extractLocationFromLines(blockLines) || extractLocationFromLines(usefulLines);
  const descriptionLines = blockLines.filter((line, index) => {
    if (index === 0 && line === title) return false;
    if (isListingPriceLine(line) && line.length < 24) return false;
    if (/^(Message|Details|Condition|New|Used|Used –.+|Listed .+|In stock|Public meetup|Door pick-up)$/i.test(line)) return false;
    if (DETAIL_STOP_RE.test(line) || PAGE_CHROME_RE.test(line)) return false;
    return true;
  });
  return {
    title: sanitizeTitle(title),
    price,
    listedAgeText,
    location,
    description: descriptionLines.join('\n').trim(),
    blockText: blockLines.join('\n').trim(),
    priceIndex,
  };
}

function previousTitleLine(lines, priceIndex) {
  for (let index = priceIndex - 1; index >= 0 && index >= priceIndex - 5; index -= 1) {
    const line = lines[index];
    if (!line || PAGE_CHROME_RE.test(line) || isListingPriceLine(line) || /^\d+$/.test(line) || /\bwithin\s+\d+\s+mi\b/i.test(line)) continue;
    if (/^(Condition|Details|Message|Listed .+|In stock)$/i.test(line)) continue;
    if (line.length >= 3 && line.length <= 180) return { line, index };
  }
  return undefined;
}

function isListingPriceLine(line) {
  return /^\s*(?:\$\s*[0-9][0-9,]*(?:\.\d{1,2})?|FREE\b)/i.test(String(line || ''));
}

function titleFromCardText(cardText, price) {
  const text = normalizeWhitespace(cardText || '');
  if (!text) return undefined;
  const withoutPrice = text.replace(/^\$\s*[0-9][0-9,]*(?:\.\d{1,2})?\s*/, '').replace(price ? new RegExp(`^${price}\\s*`) : /^$/, '');
  return withoutPrice.replace(/\b[A-Z][a-zA-Z .'-]+,\s*[A-Z]{2}\b.*$/, '').trim();
}

function sanitizeTitle(title) {
  const value = normalizeWhitespace(title || '').replace(/\s+\|\s+Facebook Marketplace$/i, '').replace(/^\$\s*[0-9][0-9,]*(?:\.\d{1,2})?\s*/, '');
  if (!value || BAD_TITLE_RE.test(value) || METADATA_TITLE_RE.test(value) || value.length < 3) return undefined;
  return value;
}

function extractLocationFromLines(lines) {
  return lines.find((line) => /\b[A-Z][a-zA-Z .'-]+,\s*[A-Z]{2}\b/.test(line))?.match(/\b[A-Z][a-zA-Z .'-]+,\s*[A-Z]{2}\b/)?.[0];
}

function classifyListingItem(listing) {
  const title = normalizeWhitespace(listing.title || '');
  const text = normalizeWhitespace([listing.title, listing.description, listing.coreText].filter(Boolean).join(' '));
  const titleAccessory = ACCESSORY_TITLE_RE.test(title) || EXPLICIT_ACCESSORY_RE.test(title);
  const textAccessory = EXPLICIT_ACCESSORY_RE.test(text);
  const tricycleCue = TRICYCLE_ITEM_RE.test(title) || TRICYCLE_ITEM_RE.test(text);
  const wheelSizeInCompleteBikeTitle = /\b(?:road|mountain|hybrid|commuter|fitness|gravel|cruiser|bmx)\s+bike\b.*\b\d{2}\s?(?:inch|in|”|")?\s*wheels?\b/i.test(title);
  const stationaryCue = STATIONARY_ITEM_RE.test(title) || STATIONARY_ITEM_RE.test(text);
  const motorizedCue = MOTORIZED_ITEM_RE.test(title) || MOTORIZED_ITEM_RE.test(text);
  const childCue = CHILD_ITEM_RE.test(title) || CHILD_ITEM_RE.test(text);
  const modelCue = BIKE_MODEL_RE.test(title) || BIKE_MODEL_RE.test(text);
  const completeBikeTitleCue = /\b(?:road|mountain|hybrid|commuter|fitness|gravel|triathlon|tt|time trial|electric|cruiser|bmx)\s+bike\b(?!\s*(?:stem|saddle|seat|trailer|rack|stand|trainer|tires?|tyres?|wheels?|cranks?|crankset|handlebars?|bars?))/i.test(title) || /\be-?bike\b/i.test(title) || /\bdual sport\b/i.test(title);
  const completeCue = completeBikeTitleCue || modelCue || /\b(ready to ride|rides great|brakes work|gears shift|drivetrain|wheel size|full suspension|hardtail|carbon fork|shimano|sram|campagnolo)\b/i.test(text);
  const projectCue = PROJECT_BIKE_RE.test(title) || PROJECT_BIKE_RE.test(text);
  const frameSizeCue = /\b(?:4[6-9]|5[0-9]|6[0-4])\s*cm\b|\bsize\s*(xs|small|medium|large|xl)\b|\bsize\s*\d{2}\b/i.test(text);
  const brandCue = Boolean(detectBrand(text));

  if (NON_BIKE_TITLE_RE.test(title)) return { include: false, type: 'not_bike_related', confidence: 0.94, reason: 'Title matches a known non-bike/accessory pattern.' };
  if (stationaryCue) return { include: false, type: 'stationary_or_trainer', confidence: 0.96, reason: 'Stationary bike/trainer, not a rideable commute/road bike.' };
  if (motorizedCue) return { include: false, type: 'motorized_not_bicycle', confidence: 0.94, reason: 'Motorized dirt bike/motorcycle-style listing, not a bicycle.' };
  if (tricycleCue) return { include: false, type: 'tricycle', confidence: 0.9, reason: 'Tricycle is outside the road/commuter/tri/trainer use case.' };
  const strongCompleteBikeCue = completeBikeTitleCue || modelCue || frameSizeCue;
  const accessoryOnlyCue = (titleAccessory && !strongCompleteBikeCue) || (textAccessory && !completeCue);
  if (accessoryOnlyCue && !projectCue && !wheelSizeInCompleteBikeTitle && !(completeCue && /\b(with|w\/)\s+(rack|fenders?|lights?)\b/i.test(title))) {
    return { include: false, type: 'bike_accessory_or_component', confidence: 0.95, reason: 'Looks like a bike accessory/component rather than a complete bike.' };
  }
  if (childCue) return { include: false, type: 'kids_bike', confidence: 0.9, reason: 'Kids/youth/balance bike is outside the commuter/road/tri use case.' };
  if (projectCue) return { include: true, type: 'frameset_or_project_bike', confidence: 0.82, reason: 'Project/frame listing may still be worth repair-adjusted analysis.' };
  if (completeCue) return { include: true, type: 'complete_bike', confidence: 0.9, reason: 'Contains complete-bike wording or rideable-bike details.' };
  if (brandCue && frameSizeCue && !titleAccessory) return { include: true, type: 'probable_complete_bike', confidence: 0.68, reason: 'Has bike brand/size clues and no accessory-only wording.' };
  if (frameSizeCue && !titleAccessory) return { include: true, type: 'uncertain_possible_bike', confidence: 0.52, reason: 'Has frame-size clues but needs manual verification.' };
  if (SPARSE_ADULT_BIKE_RE.test(title) || (SPARSE_ADULT_BIKE_RE.test(text) && !titleAccessory)) return { include: true, type: 'sparse_possible_adult_bike', confidence: 0.45, reason: 'Sparse listing appears to be an adult bike but needs manual verification.' };
  if (/\bbike\b/i.test(text)) return { include: false, type: 'bike_related_not_bike', confidence: 0.72, reason: 'Mentions bikes but lacks complete-bike signals.' };
  return { include: false, type: 'not_bike_related', confidence: 0.9, reason: 'No complete-bike signals detected.' };
}

function cleanResearchCache(cache) {
  for (const key of Object.keys(cache.entries || {})) {
    if (/^chats\b/i.test(key)) delete cache.entries[key];
  }
}

function analyzeListing(listing, preferences) {
  const normalized = normalizeListingForAnalysis(listing);
  Object.assign(listing, normalized);
  const fullText = normalizeWhitespace([listing.title, listing.description, listing.coreText].filter(Boolean).join(' '));
  const category = detectCategory(fullText);
  const brand = detectBrand(fullText);
  const model = detectModel(fullText, brand);
  const modelFamily = detectModelFamily(fullText, brand, model);
  const year = detectYear(fullText);
  const material = detectMaterial(fullText);
  const frameSizeCm = detectFrameSizeCm(fullText);
  const alphaSize = detectAlphaSize(fullText);
  const wheelSize = fullText.match(/\b(700c|29er|29\s?inch|27\.5|650b|26\s?inch|24\s?inch|20\s?inch)\b/i)?.[1];
  const brakeType = detectBrakeType(fullText);
  const drivetrain = detectDrivetrainTier(fullText);
  const conditionSignals = collectSignals(fullText, [
    ['excellent condition', /\b(excellent|like new|mint|barely used)\b/i], ['good condition', /\b(good condition|rides great|ready to ride|well maintained)\b/i],
    ['fair/used condition', /\b(fair condition|used condition|normal wear|scratches|scuffs)\b/i], ['stored unused', /\b(stored|sat in garage|has been sitting|not ridden much)\b/i],
    ['recent service', /\b(recently serviced|new tune|fresh tune|new chain|new tires|new tubes|new cables)\b/i],
  ]);
  const positiveSignals = collectSignals(fullText, [
    ['commuter accessories', /\b(fenders?|rack|lights?|basket|pannier)\b/i], ['road drivetrain keywords', /\b(claris|sora|tiagra|105|ultegra|dura-ace|apex|rival|force|red)\b/i],
    ['trainer-friendly wheel size', /\b700c\b/i], ['drop bars for road/tri use', /\bdrop bars?\b/i], ['aero bars included', /\b(aero bars?|aerobars?)\b/i],
    ['newer consumables', /\b(new tires|new tubes|new chain|new cassette|new brake pads)\b/i],
  ]);
  const riskSignals = collectSignals(fullText, [
    ['suspiciously vague seller knowledge', /\b(i don'?t know much about bikes|selling for a friend|found in storage|storage unit)\b/i],
    ['urgent sale language', /\b(need gone asap|must sell today|first come first serve)\b/i], ['serial/proof should be verified', /\b(no serial|serial removed|painted over)\b/i],
  ]);
  if (brand && DEPARTMENT_STORE_BRANDS.some((value) => value.toLowerCase() === brand.toLowerCase())) riskSignals.push('department-store brand; usually lower resale value and lower component quality');
  const issues = ISSUE_PATTERNS.flatMap(([code, label, regex, severity, repairKey]) => {
    const match = fullText.match(regex);
    return match ? [{ code, label, severity, matchedText: match[0], repairKey }] : [];
  });
  const repairEstimate = estimateRepairs(issues, preferences.mechanicalComfort, preferences.repairTolerance);
  const fitAssessment = assessFit({ frameSizeCm, alphaSize }, preferences);
  const useCaseAssessment = assessUseCase(category.category, fullText, preferences);
  const identity = [year, brand, model].filter(Boolean).join(' ') || 'Unidentified bike';
  const comparableIdentity = buildComparableIdentity({ year, brand, model, modelFamily, category: category.category, material, drivetrain, brakeType });
  const issueText = issues.length > 0 ? `${issues.length} issue signal(s), repair risk ${repairEstimate.risk}` : 'no explicit repair issues detected';
  const summary = `${identity} appears to be ${/^[aeiou]/i.test(category.category) ? 'an' : 'a'} ${category.category} listing with ${issueText}. Use-case score: ${Math.round(useCaseAssessment.overallScore)}/100.`;
  return { category: category.category, categoryConfidence: category.confidence, brand, model, modelFamily, year, material, frameSizeCm, alphaSize, wheelSize, brakeType, drivetrain, comparableIdentity, conditionSignals, positiveSignals, riskSignals, issues, repairEstimate, fitAssessment, useCaseAssessment, summary };
}

function detectCategory(text) {
  if (/\b(sirrus|quick cx|quick\b|alight|fx\s?\d|escape|crossroads|dual sport|road warrior|expedition comfort|sportster)\b/i.test(text)) return { category: 'hybrid', confidence: 0.9 };
  if (/\b(poprad|cyclocross|cx\b|gravel|topstone|checkpoint|diverge)\b/i.test(text)) return { category: 'gravel', confidence: 0.9 };
  if (/\b(dolce|traveler|trek\s+1100|speedster|domane|caad|synapse|defy|contend|tcr|roubaix|allez|emonda|madone|bretagne|raleigh capri)\b/i.test(text)) return { category: 'road', confidence: 0.88 };
  if (/\b(hardrock|f500|q5\b|outpost trail|rockhopper|stumpjumper|open\s+1\.0|mountain bike|dual suspension|hardtail)\b/i.test(text)) return { category: 'mountain', confidence: 0.88 };
  const scores = new Map();
  for (const [category, regex, weight] of CATEGORY_PATTERNS) if (regex.test(text)) scores.set(category, (scores.get(category) || 0) + weight);
  if (scores.size === 0) return { category: 'unknown', confidence: /\bbike\b/i.test(text) ? 0.25 : 0.1 };
  const [category, score] = [...scores.entries()].sort((a, b) => b[1] - a[1])[0];
  return { category, confidence: clamp(score / 10, 0.35, 0.95) };
}

function detectBrand(text) {
  for (const brand of [...KNOWN_BRANDS, ...DEPARTMENT_STORE_BRANDS]) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(text)) return /cerv/i.test(brand) ? 'Cervelo' : /co-op|rei/i.test(brand) ? 'REI Co-op' : brand;
  }
  return undefined;
}

function detectModel(text, brand) {
  if (!text) return undefined;
  for (const pattern of MODEL_FAMILY_PATTERNS) {
    const match = text.match(pattern);
    if (match) return cleanModelName(match[0], brand);
  }
  if (!brand) return undefined;
  const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`${escaped}\\s+([a-z0-9][a-z0-9\\s\-/]{1,40})`, 'i'));
  return match ? cleanModelName(match[1], brand) : undefined;
}

function cleanModelName(value, brand) {
  const brandPattern = brand ? new RegExp(`^${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'i') : undefined;
  return normalizeWhitespace(String(value || '')
    .replace(brandPattern || /^$/, '')
    .replace(/\b(road|mountain|hybrid|gravel|commuter|fitness|bike|bicycle|for sale|men'?s|women'?s|size|cm|inch|in)\b/gi, ' ')
    .replace(/["”]/g, ' '))
    .trim()
    .slice(0, 60) || undefined;
}

function detectModelFamily(text, brand, model) {
  const modelText = normalizeWhitespace([brand, model, text].filter(Boolean).join(' '));
  for (const pattern of MODEL_FAMILY_PATTERNS) {
    const match = modelText.match(pattern);
    if (match) return cleanModelName(match[0], brand)?.toLowerCase();
  }
  return model ? normalizeWhitespace(model).toLowerCase().split(/\s+/).slice(0, 3).join(' ') : undefined;
}

function detectDrivetrainTier(text) {
  const fullText = String(text || '');
  const candidates = DRIVETRAIN_TIERS.flatMap((tier) => {
    const flags = tier.regex.flags.includes('g') ? tier.regex.flags : `${tier.regex.flags}g`;
    const regex = new RegExp(tier.regex.source, flags);
    return [...fullText.matchAll(regex)].map((match) => {
      const context = fullText.slice(Math.max(0, match.index - 55), Math.min(fullText.length, match.index + match[0].length + 55));
      const roleBonus = /\b(shifters?|derailleurs?|groups?et|drivetrain|brifters?|levers?|full\s+build|equipped\s+with)\b/i.test(context) ? 24 : 0;
      const componentPenalty = /\b(cranks?|crankset|cassette|chain\b|chainring|seatpost|pedals?|saddle)\b/i.test(context) ? 14 : 0;
      return { tier, evidenceScore: tier.level + roleBonus - componentPenalty };
    });
  });
  return candidates.sort((a, b) => b.evidenceScore - a.evidenceScore || b.tier.level - a.tier.level)[0]?.tier;
}

function detectBrakeType(text) {
  if (/\b(hydraulic\s+disc|hydro\s+disc|hydraulic\b)/i.test(text)) return 'hydraulic disc';
  if (/\b(mechanical\s+disc|cable\s+disc|disc brake|disc brakes)\b/i.test(text)) return 'mechanical disc';
  if (/\b(rim brake|rim brakes|caliper brake|v-brake|cantilever)\b/i.test(text)) return 'rim';
  return 'unknown';
}

function buildComparableIdentity({ year, brand, model, modelFamily, category, material, drivetrain, brakeType }) {
  const modelPart = modelFamily || model;
  const parts = [year, brand, modelPart, drivetrain?.label, material !== 'unknown' ? material : undefined, brakeType !== 'unknown' ? brakeType : undefined, category !== 'unknown' ? category : undefined].filter(Boolean);
  return parts.length ? normalizeWhitespace(parts.join(' ')) : undefined;
}

function detectYear(text) {
  return [...text.matchAll(/\b(19[8-9]\d|20[0-2]\d)\b/g)].map((match) => Number(match[1])).find((year) => year >= 1980 && year <= new Date().getFullYear() + 1);
}

function detectMaterial(text) {
  const structured = String(text || '').match(/\bMaterial\s+(Carbon|Aluminium|Aluminum|Alloy|Steel|Titanium)\b/i);
  if (structured) return normalizeMaterial(structured[1]);
  if (/\bcarbon\s+(?:frame|frameset|bike|road bike)\b/i.test(text)) return 'carbon';
  if (/\btitanium\b|\bti frame\b/i.test(text)) return 'titanium';
  if (/\b(aluminum|aluminium|alloy)\s+(?:frame|bike|road bike|setup)\b/i.test(text)) return 'aluminum';
  if (/\bsteel\s+(?:frame|bike|road bike)|\bcromoly\b|\bchromoly\b|\b4130\b/i.test(text)) return 'steel';
  if (/\bcarbon\b/i.test(text) && !/\bcarbon\s+(fork|seatpost|cranks?|crankset|bar|handlebar|stem|wheel|wheels)\b/i.test(text)) return 'carbon';
  if (/\baluminum\b|\baluminium\b|\balloy\b/i.test(text)) return 'aluminum';
  return 'unknown';
}

function normalizeMaterial(value) {
  if (/carbon/i.test(value)) return 'carbon';
  if (/titanium/i.test(value)) return 'titanium';
  if (/steel/i.test(value)) return 'steel';
  if (/aluminum|aluminium|alloy/i.test(value)) return 'aluminum';
  return 'unknown';
}

function detectFrameSizeCm(text) {
  const cm = [...text.matchAll(/\b(?:size\s*)?(4[6-9]|5[0-9]|6[0-4])\s*cm\b/gi)].map((match) => Number(match[1]));
  if (cm.length) return cm[0];
  const standalone = text.match(/\b(?:frame|size)\s*(4[6-9]|5[0-9]|6[0-4])\b/i);
  return standalone ? Number(standalone[1]) : undefined;
}

function detectAlphaSize(text) {
  const match = text.match(/\b(?:size\s*)?(xs|extra small|small|medium|large|xl|extra large|xxl)\b/i);
  if (!match) return undefined;
  const raw = match[1].toLowerCase();
  if (raw === 'xs' || raw === 'extra small') return 'XS';
  if (raw === 'small') return 'S';
  if (raw === 'medium') return 'M';
  if (raw === 'large') return 'L';
  if (raw === 'xl' || raw === 'extra large') return 'XL';
  if (raw === 'xxl') return 'XXL';
  return undefined;
}

function estimateRepairs(issues, mechanicalComfort, repairTolerance) {
  const itemsByKey = new Map();
  for (const issue of issues) {
    const definition = REPAIR_COSTS[issue.repairKey];
    if (!definition) continue;
    const [label, low, high] = definition;
    const existing = itemsByKey.get(issue.repairKey);
    if (!existing || severityWeight(issue.severity) > severityWeight(existing.severity)) itemsByKey.set(issue.repairKey, { key: issue.repairKey, label, low, high, severity: issue.severity, matchedText: issue.matchedText });
  }
  const items = [...itemsByKey.values()];
  const subtotalLow = items.reduce((sum, item) => sum + item.low, 0);
  const subtotalHigh = items.reduce((sum, item) => sum + item.high, 0);
  const projectLanguage = issues.some((issue) => issue.code === 'project' || issue.code === 'not_rideable');
  const unknownCondition = issues.some((issue) => issue.code === 'vague_condition');
  const comfortMultiplier = mechanicalComfort === 'none' ? 1.25 : mechanicalComfort === 'basic' ? 1 : 0.75;
  const contingency = projectLanguage ? [75 * comfortMultiplier, 350 * comfortMultiplier] : unknownCondition ? [50 * comfortMultiplier, 250 * comfortMultiplier] : [0, 0];
  const low = Math.round(subtotalLow + contingency[0]);
  const high = Math.round(subtotalHigh + contingency[1]);
  const risk = issues.some((issue) => issue.severity === 'severe') ? 'severe'
    : issues.some((issue) => issue.severity === 'high') || high >= 500 ? (repairTolerance === 'project' ? 'high' : 'severe')
      : issues.some((issue) => issue.severity === 'medium') || high >= 225 ? 'medium'
        : issues.some((issue) => issue.severity === 'low') || high > 0 ? 'low' : 'none';
  const notes = items.length ? ['Repair range includes rough parts + typical shop labor; DIY could be cheaper for simple items.'] : ['No explicit repair items detected; still budget for a safety check if maintenance history is unknown.'];
  if (mechanicalComfort === 'none' && items.length) notes.push('Because you selected no repair comfort, assume shop labor for all listed issues.');
  if (issues.some((issue) => issue.repairKey === 'frame_damage')) notes.push('Frame damage is often a walk-away issue unless inspected by a qualified mechanic.');
  return { items, low, high, mid: Math.round((low + high) / 2), risk, notes };
}

function assessFit(detected, preferences) {
  const notes = [];
  if (!preferences.riderHeightInches && !preferences.riderInseamInches) return { score: 60, label: 'Unknown rider size', notes: ['Add rider height/inseam for better frame-size scoring.'] };
  const expectedCm = estimateRoadFrameCm(preferences);
  if (!expectedCm) return { score: 60, label: 'Unknown frame target', notes: ['Could not estimate target road frame size.'] };
  notes.push(`Estimated road-bike target: about ${Math.round(expectedCm)}cm, with personal fit variation.`);
  if (detected.frameSizeCm) {
    const delta = Math.abs(detected.frameSizeCm - expectedCm);
    if (delta <= 2) return { score: 95, label: 'Likely good size match', notes: [...notes, `Detected ${detected.frameSizeCm}cm frame.`] };
    if (delta <= 4) return { score: 75, label: 'Possibly workable size', notes: [...notes, `Detected ${detected.frameSizeCm}cm frame; verify standover/reach.`] };
    return { score: 35, label: 'Likely size mismatch', notes: [...notes, `Detected ${detected.frameSizeCm}cm frame, far from target.`] };
  }
  if (detected.alphaSize) {
    const expectedAlpha = cmToAlphaSize(expectedCm);
    return detected.alphaSize === expectedAlpha
      ? { score: 82, label: 'Alpha size likely matches', notes: [...notes, `Detected size ${detected.alphaSize}.`] }
      : { score: 55, label: 'Alpha size needs verification', notes: [...notes, `Detected size ${detected.alphaSize}; expected roughly ${expectedAlpha}. Brand sizing varies.`] };
  }
  return { score: 58, label: 'No size listed', notes: [...notes, 'Ask seller for frame size and rider height before visiting.'] };
}

function estimateRoadFrameCm(preferences) {
  if (preferences.riderInseamInches) return preferences.riderInseamInches * 2.54 * 0.67;
  const height = preferences.riderHeightInches;
  if (!height) return undefined;
  if (height < 63) return 48;
  if (height < 66) return 51;
  if (height < 69) return 54;
  if (height < 72) return 56;
  if (height < 75) return 58;
  return 61;
}

function cmToAlphaSize(cm) {
  if (cm <= 49) return 'XS';
  if (cm <= 52) return 'S';
  if (cm <= 55) return 'M';
  if (cm <= 58) return 'L';
  if (cm <= 61) return 'XL';
  return 'XXL';
}

function assessUseCase(category, text, preferences) {
  const notes = [];
  let commuteScore = 45, triathlonScore = 35, trainerScore = 45;
  switch (category) {
    case 'road': commuteScore = 72; triathlonScore = 78; trainerScore = 86; notes.push('Road bikes are strong for beginner triathlon/trainer use and workable for commuting if fit/tires are practical.'); break;
    case 'triathlon': commuteScore = 35; triathlonScore = 95; trainerScore = 78; notes.push('Tri bikes are fast for races but often uncomfortable/impractical for commuting.'); break;
    case 'gravel': commuteScore = 88; triathlonScore = 70; trainerScore = 78; notes.push('Gravel/all-road bikes are excellent commute bikes and can handle beginner tri events with faster tires.'); break;
    case 'fitness': case 'hybrid': case 'commuter': commuteScore = 90; triathlonScore = 48; trainerScore = 64; notes.push('Flat-bar commuter/fitness bikes are practical for work trips but slower for triathlon races.'); break;
    case 'mountain': commuteScore = 48; triathlonScore = 25; trainerScore = 45; notes.push('Mountain bikes are usually inefficient for commuting/triathlon unless converted with slick tires.'); break;
    case 'e-bike': commuteScore = 78; triathlonScore = 5; trainerScore = 20; notes.push('E-bikes can commute well but do not fit triathlon/trainer goals.'); break;
    case 'cruiser': case 'bmx': case 'kids': case 'stationary': commuteScore = 15; triathlonScore = 5; trainerScore = category === 'stationary' ? 25 : 10; notes.push('This category is a poor fit for your stated road/commute/tri/trainer goal.'); break;
    default: notes.push('Unknown category; score is conservative until the bike type is verified.');
  }
  if (/\bfenders?\b|\brack\b|\blights?\b/i.test(text)) { commuteScore += 8; notes.push('Commuter accessories are a plus.'); }
  if (/\baero bars?|aerobars?\b/i.test(text)) { triathlonScore += 8; notes.push('Aero bars may help beginner triathlon value if fit is safe.'); }
  if (/\b700c\b|\bquick release\b|\bthru axle\b/i.test(text)) { trainerScore += 5; notes.push('Wheel/axle clues suggest trainer compatibility is worth checking.'); }
  const selectedScores = [];
  if (preferences.primaryUsages.includes('commute')) selectedScores.push(commuteScore);
  if (preferences.primaryUsages.includes('road')) selectedScores.push((triathlonScore + trainerScore) / 2 + 4);
  if (preferences.primaryUsages.includes('triathlon')) selectedScores.push(triathlonScore);
  if (preferences.primaryUsages.includes('trainer')) selectedScores.push(trainerScore);
  if (preferences.primaryUsages.includes('fitness')) selectedScores.push(Math.max(commuteScore, trainerScore));
  if (preferences.primaryUsages.includes('gravel')) selectedScores.push(category === 'gravel' ? 92 : commuteScore - 5);
  return { commuteScore: clamp(commuteScore, 0, 100), triathlonScore: clamp(triathlonScore, 0, 100), trainerScore: clamp(trainerScore, 0, 100), overallScore: clamp(selectedScores.reduce((sum, score) => sum + score, 0) / Math.max(selectedScores.length, 1), 0, 100), notes };
}

async function buildMarketContext(currentListings = [], curation = { items: {} }) {
  const comps = [];
  const addComp = (raw, sourceType, sourceLabel) => {
    if (isRemovedListing(raw?.listing || raw, curation)) return;
    const normalized = normalizeMarketComp(raw, sourceType, sourceLabel);
    if (normalized) comps.push(normalized);
  };

  const manualComps = await readManualMarketComps();
  manualComps.forEach((comp) => addComp(comp, comp.sourceType || comp.source || comp.status || 'manual', comp.sourceLabel || 'Manual market comp'));

  currentListings.filter((listing) => !isRemovedListing(listing, curation)).forEach((listing) => addComp(listing, 'local_active_current_run', 'Current-run local asking comp'));

  const previousScored = await readJson(path.join(DATA_DIR, 'listings.json'), []);
  previousScored.filter((item) => !isRemovedListing(item.listing || item, curation)).forEach((item) => addComp(item.listing || item, 'local_active_history', 'Previous Bike Finder asking comp'));

  const previousAll = await readJson(path.join(DATA_DIR, 'all-listings.json'), []);
  previousAll.filter((listing) => !isRemovedListing(listing.listing || listing, curation)).forEach((listing) => addComp(listing.listing || listing, 'local_active_history', 'Previous scan asking comp'));

  return { comps: dedupe(comps, (comp) => comp.url || `${comp.title}|${comp.price}|${comp.sourceType}`) };
}

async function readManualMarketComps() {
  try {
    const payload = await readJson(MARKET_COMPS_PATH, undefined);
    if (!payload) throw new Error('missing');
    const comps = Array.isArray(payload) ? payload : payload.comps || [];
    return comps.filter((comp) => !isTemplateMarketComp(comp));
  } catch {
    const template = {
      _instructions: 'Optional: paste real comparable bikes here. Prefer sold/completed prices when available. Active asking prices are automatically discounted before scoring.',
      comps: []
    };
    await writeJson(MARKET_COMPS_PATH, template);
    return [];
  }
}

function isTemplateMarketComp(comp) {
  const text = normalizeWhitespace([comp?.title, comp?.notes, comp?.url].filter(Boolean).join(' '));
  return /\bexample\b|delete or replace|before relying on manual comps/i.test(text);
}

function normalizeMarketComp(raw, sourceType = 'manual', sourceLabel = 'Market comp') {
  if (!raw) return undefined;
  const listing = raw.listing || raw;
  const price = Number(listing.price ?? listing.soldPrice ?? listing.askingPrice ?? parseMoney(listing.priceText));
  if (!Number.isFinite(price) || price < 40 || price > 15000) return undefined;
  const normalizedListing = normalizeListingForAnalysis({ ...listing, price, source: sourceType });
  const classification = classifyListingItem(normalizedListing);
  if (!classification.include) return undefined;
  const analysis = analyzeListing({ ...normalizedListing }, defaultPreferences());
  analysis.itemClassification = classification;
  const profile = buildComparableProfile(normalizedListing, analysis);
  return {
    url: normalizedListing.url,
    title: normalizedListing.title,
    price,
    sourceType: normalizeCompSourceType(sourceType, listing.status || listing.source || raw.status || raw.source),
    sourceLabel,
    status: String(listing.status || raw.status || sourceType || '').toLowerCase(),
    location: normalizedListing.location,
    listedAgeText: normalizedListing.listedAgeText,
    notes: listing.notes || raw.notes,
    analysis,
    profile,
  };
}

function buildComparableProfile(listing, analysis) {
  const identity = analysis.comparableIdentity || buildComparableIdentity(analysis);
  const modelText = normalizeWhitespace(analysis.modelFamily || analysis.model || '');
  return {
    identity,
    identityKey: normalizeWhitespace([analysis.year, analysis.brand, modelText, analysis.category, analysis.material, analysis.drivetrain?.label, analysis.brakeType].filter(Boolean).join('|')).toLowerCase(),
    brand: analysis.brand,
    model: analysis.model,
    modelFamily: analysis.modelFamily,
    year: analysis.year,
    category: analysis.category,
    material: analysis.material,
    drivetrainLevel: analysis.drivetrain?.level,
    drivetrainLabel: analysis.drivetrain?.label,
    brakeType: analysis.brakeType,
    itemType: analysis.itemClassification?.type,
    tokens: tokenSet([listing.title, identity, analysis.model, analysis.modelFamily, analysis.category, analysis.material, analysis.drivetrain?.label].filter(Boolean).join(' ')),
  };
}

async function researchComparableValue(listing, analysis, preferences, cache, remainingNetworkBudget, marketContext = { comps: [] }) {
  const profile = buildComparableProfile(listing, analysis);
  const query = buildComparableQuery(listing, analysis, profile);
  const cacheKey = ['v3', profile.identityKey || query, preferences.locationLabel || 'local'].join('|').toLowerCase();
  const cached = cache.entries[cacheKey];
  if (cached && Date.now() - Date.parse(cached.fetchedAt) < 1000 * 60 * 60 * 24 * 14) return { research: cached, networkQueryUsed: false };

  const heuristic = estimateHeuristicValue(listing, analysis, preferences);
  const searchUrls = buildSearchUrls(query, preferences);
  const localComps = findComparableMarketComps(profile, marketContext, listing.url);
  const candidates = [...localComps, ...heuristicComparableCandidates(heuristic, profile)];
  const sources = [
    { label: 'Heuristic value model', url: 'local://heuristic-value-model', snippet: heuristic.note, prices: [heuristic.low, heuristic.mid, heuristic.high] },
    ...localComps.slice(0, 12).map((comp) => ({ label: comp.sourceLabel, url: comp.url || 'local://market-comp', snippet: `${comp.title} — ${dollars(comp.price)} (${comp.status || comp.sourceType}; match ${Math.round(comp.matchScore)}%)`, prices: [comp.price] })),
  ];

  let networkQueryUsed = false;
  if (preferences.enableWebResearch && remainingNetworkBudget > 0 && query.length > 6) {
    networkQueryUsed = true;
    const web = await fetchDuckDuckGoPrices(query);
    sources.push(...web.sources);
    candidates.push(...web.sources.flatMap((source) => (source.prices || []).map((price) => buildComparableCandidate({
      title: source.snippet?.slice(0, 140) || 'DuckDuckGo price mention',
      price,
      url: source.url,
      sourceType: 'web_snippet',
      sourceLabel: source.label,
      status: 'unknown web price mention',
      matchScore: profile.brand || profile.modelFamily ? 48 : 34,
    }))));
  }

  const stats = computeComparableStats(candidates, heuristic, profile);
  const observedPrices = candidates.filter((comp) => comp.sourceType !== 'heuristic').map((comp) => comp.price).filter((price) => Number.isFinite(price));
  const notes = buildComparableNotes(stats, heuristic, localComps, candidates);
  const research = {
    version: 3,
    query,
    profile,
    searchUrls,
    observedPrices,
    estimatedMarketValueLow: stats.low,
    estimatedMarketValueHigh: stats.high,
    estimatedMarketValueMid: stats.mid,
    confidence: stats.confidence,
    compSummary: stats.summary,
    comparableCandidates: stats.usedCandidates.slice(0, 35).map(summarizeComparableCandidate),
    sources,
    notes,
    fetchedAt: nowIso(),
  };
  cache.entries[cacheKey] = research;
  return { research, networkQueryUsed };
}

function buildComparableQuery(listing, analysis, profile = buildComparableProfile(listing, analysis)) {
  const exact = [analysis.year, analysis.brand, analysis.modelFamily || analysis.model, analysis.drivetrain?.label].filter(Boolean).join(' ');
  if (exact.length > 6) return `${exact} used bike sold price`;
  const relaxed = [analysis.brand, analysis.modelFamily || analysis.model, analysis.category !== 'unknown' ? analysis.category : undefined].filter(Boolean).join(' ');
  if (relaxed.length > 6) return `${relaxed} used bike value`;
  return `${profile.identity || listing.title || 'used bicycle'} used bike value`;
}

function buildSearchUrls(query, preferences = defaultPreferences()) {
  const encoded = encodeURIComponent(query);
  const marketplaceParams = new URLSearchParams({ query, exact: 'false' });
  if (preferences.radiusMiles > 0) marketplaceParams.set('radius', String(preferences.radiusMiles));
  return [
    `https://duckduckgo.com/?q=${encoded}`,
    `https://www.ebay.com/sch/i.html?_nkw=${encoded}&LH_Sold=1&LH_Complete=1`,
    `https://www.bicyclebluebook.com/value-guide/search/?content=${encoded}`,
    `https://www.pinkbike.com/buysell/list/?q=${encoded}`,
    `https://www.facebook.com/marketplace/search/?${marketplaceParams.toString()}`,
    `https://offerup.com/search?q=${encoded}`,
    `https://www.theproscloset.com/search?q=${encoded}`,
    `https://buycycle.com/en-us/search?query=${encoded}`,
    `https://www.google.com/search?q=${encodeURIComponent(`${query} site:craigslist.org bicycle`)}`,
    `https://99spokes.com/search?query=${encoded}`,
  ];
}

function normalizeCompSourceType(sourceType, fallback = '') {
  const value = String(sourceType || fallback || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (/sold|completed|ebay_sold|sale/.test(value)) return 'sold';
  if (/bluebook|bbb|guide/.test(value)) return 'guide';
  if (/proscloset|buycycle|retailer|certified/.test(value)) return 'retailer_used';
  if (/pinkbike|offerup|craigslist|facebook|marketplace|active|asking|local/.test(value)) return value.includes('history') ? 'local_active_history' : 'local_active';
  if (/snippet|duckduckgo|web/.test(value)) return 'web_snippet';
  if (/heuristic/.test(value)) return 'heuristic';
  return value || 'manual';
}

function findComparableMarketComps(targetProfile, marketContext, currentUrl) {
  return (marketContext.comps || [])
    .filter((comp) => comp.url !== currentUrl)
    .map((comp) => ({ comp, matchScore: scoreComparableProfile(targetProfile, comp.profile) }))
    .filter(({ matchScore }) => matchScore >= 38)
    .map(({ comp, matchScore }) => buildComparableCandidate({ ...comp, matchScore }))
    .sort((a, b) => (b.matchScore * b.weight) - (a.matchScore * a.weight))
    .slice(0, 40);
}

function scoreComparableProfile(target, comp) {
  if (!target || !comp) return 0;
  let score = 0;
  if (target.brand && comp.brand) score += target.brand.toLowerCase() === comp.brand.toLowerCase() ? 24 : -18;
  else if (!target.brand || !comp.brand) score += 4;

  if (target.modelFamily && comp.modelFamily) {
    score += target.modelFamily === comp.modelFamily ? 30 : tokenOverlapScore(target.modelFamily, comp.modelFamily) * 18;
  } else if (target.model && comp.model) {
    score += tokenOverlapScore(target.model, comp.model) * 20;
  }

  if (target.year && comp.year) {
    const delta = Math.abs(target.year - comp.year);
    score += delta <= 1 ? 15 : delta <= 3 ? 10 : delta <= 6 ? 5 : -4;
  }
  if (target.category && comp.category) score += target.category === comp.category ? 12 : relatedCategories(target.category, comp.category) ? 5 : -8;
  if (target.material && comp.material && target.material !== 'unknown' && comp.material !== 'unknown') score += target.material === comp.material ? 8 : -2;
  if (target.drivetrainLevel && comp.drivetrainLevel) {
    const delta = Math.abs(target.drivetrainLevel - comp.drivetrainLevel);
    score += delta <= 1 ? 8 : delta <= 3 ? 4 : -3;
  }
  if (target.brakeType && comp.brakeType && target.brakeType !== 'unknown' && comp.brakeType !== 'unknown') score += target.brakeType === comp.brakeType ? 4 : -2;
  if ((target.itemType === 'frameset_or_project_bike') !== (comp.itemType === 'frameset_or_project_bike')) score -= 12;
  score += jaccard(target.tokens || new Set(), comp.tokens || new Set()) * 12;
  return clamp(score, 0, 100);
}

function relatedCategories(a, b) {
  const related = [new Set(['road', 'gravel', 'triathlon']), new Set(['hybrid', 'fitness', 'commuter']), new Set(['mountain', 'gravel'])];
  return related.some((set) => set.has(a) && set.has(b));
}

function tokenOverlapScore(a, b) {
  return jaccard(tokenSet(a), tokenSet(b));
}

function buildComparableCandidate(raw) {
  const sourceType = normalizeCompSourceType(raw.sourceType || raw.source || raw.status);
  const rawPrice = Number(raw.rawPrice ?? raw.price);
  if (!Number.isFinite(rawPrice)) return undefined;
  const factor = compPriceFactor(sourceType, raw.status);
  const matchScore = Number.isFinite(raw.matchScore) ? raw.matchScore : 45;
  const sourceWeight = compSourceWeight(sourceType);
  const matchWeight = clamp(matchScore / 70, 0.35, 1.35);
  const weight = raw.weightOverride ?? Number((sourceWeight * matchWeight).toFixed(3));
  return {
    title: raw.title || 'Comparable bike',
    url: raw.url,
    rawPrice,
    price: Math.round(rawPrice * factor),
    sourceType,
    sourceLabel: raw.sourceLabel || sourceType,
    status: raw.status,
    matchScore,
    weight,
    priceAdjustmentFactor: factor,
    notes: raw.notes,
  };
}

function compPriceFactor(sourceType, status = '') {
  const statusText = String(status || '').toLowerCase();
  if (sourceType === 'sold' || /sold|completed/.test(statusText)) return 1;
  if (sourceType === 'retailer_used') return 0.82;
  if (sourceType === 'guide') return 0.95;
  if (sourceType === 'web_snippet') return 0.9;
  if (sourceType === 'heuristic') return 1;
  if (/active|asking|local|marketplace|pinkbike|offerup|craigslist/.test(sourceType) || /active|asking/.test(statusText)) return 0.88;
  return 0.92;
}

function compSourceWeight(sourceType) {
  if (sourceType === 'sold') return 1.25;
  if (sourceType === 'guide') return 0.82;
  if (sourceType === 'retailer_used') return 0.72;
  if (sourceType === 'local_active' || sourceType === 'local_active_current_run') return 0.7;
  if (sourceType === 'local_active_history') return 0.62;
  if (sourceType === 'web_snippet') return 0.38;
  if (sourceType === 'heuristic') return 0.34;
  return 0.78;
}

function heuristicComparableCandidates(heuristic) {
  return [
    buildComparableCandidate({ title: 'Heuristic low estimate', price: heuristic.low, sourceType: 'heuristic', sourceLabel: 'Heuristic low', matchScore: 52, weightOverride: 0.22 }),
    buildComparableCandidate({ title: 'Heuristic midpoint estimate', price: heuristic.mid, sourceType: 'heuristic', sourceLabel: 'Heuristic midpoint', matchScore: 56, weightOverride: 0.36 }),
    buildComparableCandidate({ title: 'Heuristic high estimate', price: heuristic.high, sourceType: 'heuristic', sourceLabel: 'Heuristic high', matchScore: 52, weightOverride: 0.22 }),
  ].filter(Boolean);
}

function computeComparableStats(candidates, heuristic) {
  const usable = removeComparableOutliers(candidates.filter(Boolean).filter((comp) => Number.isFinite(comp.price) && comp.price >= 40 && comp.price <= 15000));
  const used = usable.length ? usable : heuristicComparableCandidates(heuristic);
  let low = Math.round(weightedPercentile(used, 0.25));
  let mid = Math.round(weightedPercentile(used, 0.5));
  let high = Math.round(weightedPercentile(used, 0.75));
  const minHalfWidth = Math.max(40, Math.round(mid * 0.08));
  low = Math.max(50, Math.min(low, mid - minHalfWidth));
  high = Math.max(high, mid + minHalfWidth, low + 75);

  const nonHeuristic = used.filter((comp) => comp.sourceType !== 'heuristic');
  const exactMatchCount = nonHeuristic.filter((comp) => comp.matchScore >= 78).length;
  const strongMatchCount = nonHeuristic.filter((comp) => comp.matchScore >= 62).length;
  const soldCount = nonHeuristic.filter((comp) => comp.sourceType === 'sold').length;
  const totalWeight = nonHeuristic.reduce((sum, comp) => sum + comp.weight, 0);
  const confidence = (soldCount >= 2 && strongMatchCount >= 3) || totalWeight >= 4.5 ? 'high'
    : strongMatchCount >= 2 || totalWeight >= 2.1 || nonHeuristic.length >= 4 ? 'medium'
      : nonHeuristic.length >= 1 ? 'low-medium' : 'low';
  const sourceCounts = used.reduce((acc, comp) => ({ ...acc, [comp.sourceType]: (acc[comp.sourceType] || 0) + 1 }), {});
  return { low, mid, high, confidence, usedCandidates: used.sort((a, b) => b.weight - a.weight), summary: { candidateCount: used.length, nonHeuristicCount: nonHeuristic.length, exactMatchCount, strongMatchCount, soldCount, totalWeight: Number(totalWeight.toFixed(2)), sourceCounts } };
}

function removeComparableOutliers(candidates) {
  const nonHeuristicPrices = candidates.filter((comp) => comp.sourceType !== 'heuristic').map((comp) => comp.price).sort((a, b) => a - b);
  if (nonHeuristicPrices.length < 5) return candidates;
  const q1 = percentile(nonHeuristicPrices, 0.25);
  const q3 = percentile(nonHeuristicPrices, 0.75);
  const iqr = q3 - q1;
  const lowFence = q1 - iqr * 1.5;
  const highFence = q3 + iqr * 1.5;
  return candidates.filter((comp) => comp.sourceType === 'heuristic' || (comp.price >= lowFence && comp.price <= highFence));
}

function weightedPercentile(candidates, percentileValue) {
  const sorted = [...candidates].sort((a, b) => a.price - b.price);
  const totalWeight = sorted.reduce((sum, item) => sum + Math.max(item.weight || 0, 0.001), 0);
  const target = totalWeight * percentileValue;
  let running = 0;
  for (const item of sorted) {
    running += Math.max(item.weight || 0, 0.001);
    if (running >= target) return item.price;
  }
  return sorted.at(-1)?.price || 0;
}

function buildComparableNotes(stats, heuristic, localComps, candidates) {
  const notes = [
    `${stats.summary.nonHeuristicCount} non-heuristic comparable(s) used after source weighting and outlier checks; confidence is ${stats.confidence}.`,
    `Active asking comps are discounted toward likely sale value; retailer/certified-used prices are discounted because they include service/warranty margin.`,
    heuristic.note,
  ];
  if (!localComps.length) notes.unshift('No matching local/manual comps were found; estimate leans heavily on identity-based heuristic and search links.');
  if (stats.summary.exactMatchCount > 0) notes.unshift(`${stats.summary.exactMatchCount} close identity match(es) found for brand/model/year/component context.`);
  if (candidates.some((comp) => comp.sourceType === 'web_snippet')) notes.push('Web snippet prices are low-weight because snippets may mention MSRP, parts, unrelated sizes, or non-sold prices.');
  return notes;
}

function summarizeComparableCandidate(comp) {
  return {
    title: comp.title,
    sourceType: comp.sourceType,
    rawPrice: comp.rawPrice,
    normalizedPrice: comp.price,
    matchScore: Math.round(comp.matchScore),
    weight: comp.weight,
    url: comp.url,
    note: comp.rawPrice !== comp.price ? `Adjusted ${dollars(comp.rawPrice)} → ${dollars(comp.price)} for ${comp.sourceType}.` : undefined,
  };
}

async function fetchDuckDuckGoPrices(query) {
  const url = `https://duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  try {
    const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 BikeFinder/0.2', accept: 'text/html' }, signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return { prices: [], sources: [{ label: 'DuckDuckGo HTML search', url, snippet: `Fetch failed with HTTP ${response.status}.` }] };
    const html = await response.text();
    const snippets = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').split(/<div[^>]+class="[^"]*result[^"]*"[^>]*>/i).map((chunk) => decodeHtml(chunk.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()).filter((text) => text.length > 50).slice(0, 8);
    return { prices: snippets.flatMap(extractPricesFromText), sources: snippets.map((snippet, index) => ({ label: `DuckDuckGo result ${index + 1}`, url, snippet, prices: extractPricesFromText(snippet) })) };
  } catch (error) {
    return { prices: [], sources: [{ label: 'DuckDuckGo HTML search', url, snippet: `Fetch blocked or failed: ${error.message}` }] };
  }
}

function estimateHeuristicValue(listing, analysis, preferences) {
  const categoryMidpoints = { road: 725, triathlon: 1250, gravel: 1100, fitness: 425, hybrid: 425, commuter: 425, mountain: 700, 'e-bike': 1300, cruiser: 250, bmx: 275, kids: 140, stationary: 350, unknown: 375 };
  const baseMid = categoryMidpoints[analysis.category] || categoryMidpoints.unknown;
  const brandMult = !analysis.brand ? 0.84 : /cervelo|pinarello|colnago|bmc|canyon|orbea|quintana|argon|kestrel/i.test(analysis.brand) ? 1.36 : /trek|specialized|giant|cannondale|scott|bianchi|felt|fuji|salsa|surly|kona|marin|jamis|liv/i.test(analysis.brand) ? 1.1 : /huffy|kent|roadmaster|next|hyper|mongoose|genesis|ozark/i.test(analysis.brand) ? 0.42 : 0.88;
  const materialMult = analysis.material === 'carbon' ? 1.42 : analysis.material === 'titanium' ? 1.52 : analysis.material === 'steel' ? 0.94 : analysis.material === 'aluminum' ? 1.0 : 0.9;
  const age = analysis.year ? new Date().getFullYear() - analysis.year : undefined;
  const ageMult = age === undefined ? 0.9 : age <= 2 ? 1.28 : age <= 5 ? 1.12 : age <= 10 ? 0.96 : age <= 18 ? 0.74 : 0.56;
  const drivetrainMult = analysis.drivetrain?.valueMultiplier || 0.92;
  const brakeMult = analysis.brakeType === 'hydraulic disc' ? 1.08 : analysis.brakeType === 'mechanical disc' ? 1.03 : analysis.brakeType === 'rim' ? 0.96 : 1;
  const conditionMult = analysis.repairEstimate.risk === 'severe' ? 0.5 : analysis.repairEstimate.risk === 'high' ? 0.7 : analysis.repairEstimate.risk === 'medium' ? 0.84 : analysis.conditionSignals.some((signal) => /excellent|recent/i.test(signal)) ? 1.1 : 1;
  const identityCompleteness = [analysis.brand, analysis.modelFamily || analysis.model, analysis.year, analysis.material !== 'unknown' ? analysis.material : undefined, analysis.drivetrain].filter(Boolean).length;
  const spread = identityCompleteness >= 4 ? 0.22 : identityCompleteness >= 3 ? 0.28 : identityCompleteness >= 2 ? 0.34 : 0.42;
  const mid = clamp(baseMid * brandMult * materialMult * ageMult * drivetrainMult * brakeMult * conditionMult, 60, Math.max(500, preferences.maxBudget * 3));
  const low = Math.round(clamp(mid * (1 - spread), 50, 12000));
  const high = Math.round(clamp(Math.max(mid * (1 + spread), low + 75), low + 75, 15000));
  return { low, mid: Math.round(mid), high, spread, note: `Heuristic model from category=${analysis.category}, brand=${analysis.brand || 'unknown'}, model=${analysis.modelFamily || analysis.model || 'unknown'}, drivetrain=${analysis.drivetrain?.label || 'unknown'}, material=${analysis.material || 'unknown'}, year=${analysis.year || 'unknown'}; asking price is not used as a market-value anchor.` };
}

function scoreListing(listing, analysis, comparable, preferences) {
  const askingPrice = listing.price ?? comparable.estimatedMarketValueMid;
  const effectiveCostLow = askingPrice + analysis.repairEstimate.low;
  const effectiveCostHigh = askingPrice + analysis.repairEstimate.high;
  const effectiveCostMid = askingPrice + analysis.repairEstimate.mid;
  const marketValueForScoring = conservativeMarketValueForScoring(comparable);
  const dealRatio = effectiveCostMid / Math.max(marketValueForScoring, 1);
  const estimatedSavingsMid = marketValueForScoring - effectiveCostMid;
  const dealAssessment = classifyDeal({ dealRatio, estimatedSavingsMid, comparable, analysis, listing });
  const valueScore = computeValueScore(effectiveCostMid, marketValueForScoring);
  const useFitScore = analysis.useCaseAssessment.overallScore;
  const sizeFitScore = analysis.fitAssessment.score;
  const repairScore = computeRepairScore(analysis, preferences);
  const riskScore = computeRiskScore(analysis, listing);
  const adjustment = scoreAdjustmentForFit(listing, analysis) + dealAssessment.scoreAdjustment;
  const rawTotal = clamp(Math.round(valueScore * 0.4 + useFitScore * 0.18 + sizeFitScore * 0.12 + repairScore * 0.14 + riskScore * 0.16 + adjustment), 0, 100);
  const scoreCaps = buildScoreCaps(listing, analysis, comparable);
  const total = applyScoreCaps(rawTotal, scoreCaps);
  const cautions = [
    ...buildCautions(listing, analysis, comparable, preferences, dealAssessment),
    ...scoreCaps.filter((cap) => rawTotal > cap.cap).map((cap) => `Score capped at ${cap.cap}: ${cap.reason}.`),
  ];
  const score = { total, rawTotal, label: labelForScore(total), dealGrade: dealAssessment.grade, dealLabel: dealAssessment.label, dealRatio: Number(dealRatio.toFixed(2)), valueScore: Math.round(valueScore), useFitScore: Math.round(useFitScore), sizeFitScore: Math.round(sizeFitScore), repairScore: Math.round(repairScore), riskScore: Math.round(riskScore), effectiveCostLow, effectiveCostHigh, effectiveCostMid, marketValueForScoring, estimatedSavingsLow: comparable.estimatedMarketValueLow - effectiveCostHigh, estimatedSavingsMid, estimatedSavingsHigh: comparable.estimatedMarketValueHigh - effectiveCostLow, scoreCaps, reasons: buildReasons(valueScore, analysis, comparable, effectiveCostMid, preferences, dealAssessment, marketValueForScoring), cautions, questionsForSeller: buildQuestions(listing, analysis, preferences) };
  score.buyerBucket = classifyBuyerBucket(score, listing, analysis, comparable, preferences);
  score.buyerPriority = computeBuyerPriority(score, listing, analysis, comparable, preferences);
  return score;
}

function conservativeMarketValueForScoring(comparable) {
  const confidence = comparable.confidence || 'low';
  const compCount = comparable.compSummary?.nonHeuristicCount ?? 0;
  if (confidence === 'low' && compCount === 0) return comparable.estimatedMarketValueLow;
  if (confidence === 'low' || (confidence === 'low-medium' && compCount < 2)) return Math.round((comparable.estimatedMarketValueLow + comparable.estimatedMarketValueMid) / 2);
  return comparable.estimatedMarketValueMid;
}

function buildScoreCaps(listing, analysis, comparable) {
  const caps = [];
  const compCount = comparable.compSummary?.nonHeuristicCount ?? 0;
  if (hasDetailExtractionFailure(listing)) caps.push({ cap: 68, reason: 'listing detail page did not yield usable seller details' });
  if (comparable.confidence === 'low' && compCount === 0) caps.push({ cap: 82, reason: 'market value is heuristic-only with no matching comps' });
  if (comparable.confidence === 'low' && !hasKnownSize(analysis)) caps.push({ cap: 76, reason: 'low comp confidence and missing size' });
  if (!hasUsefulDescription(listing)) caps.push({ cap: 72, reason: 'listing description is too sparse to verify condition/value' });
  if (analysis.itemClassification?.type === 'sparse_possible_adult_bike') caps.push({ cap: 70, reason: 'sparse adult-bike classification needs manual verification' });
  if (analysis.category === 'unknown') caps.push({ cap: 72, reason: 'bike category is uncertain' });
  if (['mountain', 'cruiser', 'bmx', 'e-bike'].includes(analysis.category)) caps.push({ cap: 70, reason: 'use-case mismatch for road/commute/tri/trainer goals' });
  if (!listing.price) caps.push({ cap: 62, reason: 'asking price could not be parsed reliably' });
  return caps;
}

function applyScoreCaps(score, caps) {
  return clamp(Math.min(score, ...caps.map((cap) => cap.cap), 100), 0, 100);
}

function hasKnownSize(analysis) {
  return Boolean(analysis.frameSizeCm || analysis.alphaSize);
}

function hasUsefulDescription(listing) {
  const description = normalizeWhitespace(listing.description || '');
  return description.length >= 80 && !hasDetailExtractionFailure(listing);
}

function hasDetailExtractionFailure(listing) {
  const description = normalizeWhitespace(listing.description || '');
  return listing.detailStatus === 'failed'
    || isMarketplaceChromeOnlyText(listing.description)
    || isMarketplaceChromeOnlyText(listing.rawText)
    || /Number of unread notifications/i.test(description)
    || (/Seattle, Washington/i.test(description) && /Within\s+\d+\s*mi/i.test(description) && description.length < 140);
}

function classifyBuyerBucket(score, listing, analysis, comparable, preferences) {
  const confidence = comparable.confidence || 'low';
  const compCount = comparable.compSummary?.nonHeuristicCount ?? 0;
  const goodUseCase = ['road', 'gravel', 'hybrid', 'fitness', 'commuter'].includes(analysis.category);
  const completeBike = analysis.itemClassification?.type === 'complete_bike' || analysis.itemClassification?.type === 'probable_complete_bike';
  const budgetOk = !listing.price || listing.price <= preferences.maxBudget;
  const repairOk = ['none', 'low', 'medium'].includes(analysis.repairEstimate.risk);
  const credibleValue = ['great', 'good', 'fair-good'].includes(score.dealGrade) && confidence !== 'low';

  if (['bad-value', 'overpriced', 'avoid-risk'].includes(score.dealGrade) || !repairOk || !goodUseCase) {
    return { id: 'likely_pass', label: 'Likely pass', rank: 0, reason: 'Poor value, repair risk, or use-case mismatch.' };
  }
  if (completeBike && goodUseCase && budgetOk && repairOk && hasKnownSize(analysis) && !hasDetailExtractionFailure(listing) && credibleValue) {
    return { id: 'buy_now', label: 'Buy-now shortlist', rank: 4, reason: 'Usable bike, good fit signals, acceptable risk, and credible under-market value.' };
  }
  if (completeBike && goodUseCase && budgetOk && repairOk && credibleValue) {
    return { id: 'credible_value', label: 'Credible value', rank: 3, reason: 'Looks under market, but verify missing size/detail before acting.' };
  }
  if (score.dealGrade === 'speculative' || confidence === 'low' || compCount === 0 || !hasKnownSize(analysis) || hasDetailExtractionFailure(listing)) {
    return { id: 'verify_first', label: 'Verify first', rank: 2, reason: 'Potential value, but low-confidence comps or listing details need manual verification.' };
  }
  return { id: 'watchlist', label: 'Watchlist', rank: 1, reason: 'Kept for review but not a top buyer-priority lead.' };
}

function computeBuyerPriority(score, listing, analysis, comparable, preferences) {
  const bucketRank = score.buyerBucket?.rank ?? 0;
  const compCount = comparable.compSummary?.nonHeuristicCount ?? 0;
  const budgetPenalty = listing.price && listing.price > preferences.maxBudget ? 20 : 0;
  return Math.round(bucketRank * 100 + score.total + confidenceRank(comparable.confidence) * 6 + Math.min(compCount, 4) * 3 - budgetPenalty - score.dealRatio * 4);
}

function classifyDeal({ dealRatio, estimatedSavingsMid, comparable, analysis }) {
  const confidence = comparable.confidence || 'low';
  const compCount = comparable.compSummary?.nonHeuristicCount ?? 0;
  const confidenceStrong = ['high', 'medium'].includes(confidence);
  const confidenceOkay = confidenceStrong || confidence === 'low-medium';
  const majorRepairRisk = ['high', 'severe'].includes(analysis.repairEstimate.risk);
  if (analysis.repairEstimate.risk === 'severe') return { grade: 'avoid-risk', label: 'Avoid unless inspected', scoreAdjustment: -10 };
  if (confidenceStrong && dealRatio <= 0.7 && estimatedSavingsMid >= 150 && !majorRepairRisk) return { grade: 'great', label: 'Great deal', scoreAdjustment: 6 };
  if (confidenceOkay && dealRatio <= 0.82 && estimatedSavingsMid >= 100) return { grade: 'good', label: 'Good deal', scoreAdjustment: 3 };
  if (confidence === 'low' && compCount === 0 && dealRatio <= 0.85 && estimatedSavingsMid >= 50) return { grade: 'speculative', label: 'Speculative value', scoreAdjustment: -3 };
  if (dealRatio <= 0.95 && estimatedSavingsMid >= 25) return { grade: 'fair-good', label: 'Slightly under market', scoreAdjustment: 1 };
  if (dealRatio <= 1.08) return { grade: 'fair', label: 'Fair price', scoreAdjustment: 0 };
  if (dealRatio <= 1.25) return { grade: 'overpriced', label: 'Likely overpriced', scoreAdjustment: -5 };
  return { grade: 'bad-value', label: 'Poor value', scoreAdjustment: -10 };
}

function computeValueScore(effectiveCostMid, marketValueMid) {
  const discount = (marketValueMid - effectiveCostMid) / Math.max(marketValueMid, 1);
  if (discount >= 0.5) return 100;
  if (discount >= 0.35) return 90;
  if (discount >= 0.2) return 78;
  if (discount >= 0.1) return 66;
  if (discount >= 0) return 55;
  if (discount >= -0.15) return 42;
  if (discount >= -0.35) return 25;
  return 10;
}

function computeRepairScore(analysis, preferences) {
  let score = { none: 95, low: 82, medium: 58, high: 32, severe: 5 }[analysis.repairEstimate.risk];
  if (preferences.includeNeedsWork && preferences.repairTolerance === 'project' && analysis.repairEstimate.risk === 'high') score += 18;
  if (preferences.repairTolerance === 'none' && analysis.repairEstimate.risk !== 'none') score -= 25;
  if (analysis.issues.some((issue) => issue.repairKey === 'frame_damage')) score = Math.min(score, 8);
  return clamp(score, 0, 100);
}

function computeRiskScore(analysis, listing) {
  let score = 90;
  score -= analysis.riskSignals.length * 12;
  score -= analysis.issues.filter((issue) => issue.severity === 'high').length * 18;
  score -= analysis.issues.filter((issue) => issue.severity === 'severe').length * 45;
  if (!listing.description || listing.description.length < 40) score -= 12;
  if (!analysis.brand) score -= 8;
  if (!listing.price) score -= 10;
  if (analysis.category === 'stationary' || analysis.category === 'kids') score -= 30;
  if (analysis.itemClassification?.type === 'sparse_possible_adult_bike') score -= 12;
  if (analysis.itemClassification?.type === 'frameset_or_project_bike') score -= 18;
  return clamp(score, 0, 100);
}

function scoreAdjustmentForFit(listing, analysis) {
  let adjustment = 0;
  const type = analysis.itemClassification?.type;
  if (type === 'sparse_possible_adult_bike') adjustment -= 14;
  if (type === 'frameset_or_project_bike') adjustment -= 18;
  if (analysis.category === 'road' || analysis.category === 'hybrid' || analysis.category === 'fitness' || analysis.category === 'gravel') adjustment += 4;
  if (analysis.category === 'mountain') adjustment -= 10;
  if (analysis.category === 'cruiser') adjustment -= 16;
  if (analysis.category === 'bmx') adjustment -= 22;
  if (analysis.category === 'e-bike') adjustment -= 12;
  if (LOW_VALUE_UNKNOWN_TITLE_RE.test(listing.title || '')) adjustment -= 18;
  if (/\b(700c|road bike|hybrid|commuter|gravel|fitness|drop bars?|flat bar road)\b/i.test([listing.title, listing.description].join(' '))) adjustment += 3;
  return adjustment;
}

function buildReasons(valueScore, analysis, comparable, effectiveCostMid, preferences, dealAssessment, marketValueForScoring = comparable.estimatedMarketValueMid) {
  const reasons = [];
  if (dealAssessment?.grade === 'great') reasons.push(`Great deal signal: repair-adjusted midpoint ${dollars(effectiveCostMid)} is about ${Math.round((1 - effectiveCostMid / Math.max(marketValueForScoring, 1)) * 100)}% below confidence-adjusted market value ${dollars(marketValueForScoring)}.`);
  else if (dealAssessment?.grade === 'good') reasons.push(`Good deal signal: repair-adjusted midpoint ${dollars(effectiveCostMid)} is below confidence-adjusted market value ${dollars(marketValueForScoring)}.`);
  else if (dealAssessment?.grade === 'speculative') reasons.push(`Speculative value signal: repair-adjusted midpoint ${dollars(effectiveCostMid)} is below conservative heuristic value ${dollars(marketValueForScoring)}, but needs manual comp verification.`);
  if (valueScore >= 78) reasons.push(`Repair-adjusted midpoint ${dollars(effectiveCostMid)} is meaningfully below confidence-adjusted market value ${dollars(marketValueForScoring)}.`);
  if (analysis.useCaseAssessment.overallScore >= 75) reasons.push('Strong fit for your commute/road/tri/trainer use case.');
  if (analysis.fitAssessment.score >= 80) reasons.push(`Size looks promising: ${analysis.fitAssessment.label}.`);
  if (analysis.positiveSignals.length) reasons.push(`Positive signals: ${analysis.positiveSignals.join(', ')}.`);
  if (preferences.includeNeedsWork && analysis.issues.length && analysis.repairEstimate.risk !== 'severe') reasons.push('Needs-work language may create negotiation room if repairs are confirmed and bounded.');
  return reasons.length ? reasons : ['No standout strengths detected; ranking is mostly conservative.'];
}

function buildCautions(listing, analysis, comparable, preferences, dealAssessment) {
  const cautions = [];
  if (dealAssessment?.grade === 'overpriced' || dealAssessment?.grade === 'bad-value') cautions.push(`${dealAssessment.label}: repair-adjusted cost is high versus weighted market comps.`);
  if (dealAssessment?.grade === 'great' && comparable.confidence === 'low-medium') cautions.push('Great-deal label is based on limited comparable confidence; verify sold comps manually before acting quickly.');
  if (analysis.repairEstimate.risk !== 'none') cautions.push(`Detected repair risk ${analysis.repairEstimate.risk}; estimated repairs ${dollars(analysis.repairEstimate.low)}–${dollars(analysis.repairEstimate.high)}.`);
  if (analysis.riskSignals.length) cautions.push(`Risk signals: ${analysis.riskSignals.join(', ')}.`);
  if (analysis.fitAssessment.score < 70) cautions.push(`Fit uncertainty: ${analysis.fitAssessment.label}.`);
  if (comparable.confidence === 'low') cautions.push('Comparable-value confidence is low; manually inspect included search links.');
  if (!listing.description || listing.description.length < 40) cautions.push('Description is short or missing; ask detailed condition questions.');
  if (analysis.itemClassification?.type === 'sparse_possible_adult_bike') cautions.push('Sparse listing: title suggests an adult bike, but details are too limited to verify fit, condition, or value.');
  if (analysis.itemClassification?.type === 'frameset_or_project_bike') cautions.push('Frame/project listing: confirm all missing parts and budget for a build before comparing against complete bikes.');
  if (['mountain', 'cruiser', 'bmx', 'e-bike'].includes(analysis.category)) cautions.push(`Use-case mismatch: ${analysis.category} is usually less ideal for your road/commute/tri/trainer goals.`);
  if (analysis.category === 'triathlon' && preferences.primaryUsages.includes('commute')) cautions.push('Tri bikes can be awkward for commuting; check comfort, braking position, and cargo options.');
  return cautions;
}

function buildQualityFlags(listing, analysis) {
  const flags = [];
  const type = analysis.itemClassification?.type;
  if (hasDetailExtractionFailure(listing)) flags.push({ label: 'Detail extraction failed', level: 'bad' });
  if (type === 'sparse_possible_adult_bike') flags.push({ label: 'Sparse listing', level: 'warn' });
  if (type === 'frameset_or_project_bike') flags.push({ label: 'Project/frame', level: 'warn' });
  if (!analysis.frameSizeCm && !analysis.alphaSize) flags.push({ label: 'Missing size', level: 'warn' });
  if (!listing.description || listing.description.length < 60) flags.push({ label: 'Low detail', level: 'warn' });
  if (analysis.categoryConfidence < 0.55 || analysis.category === 'unknown') flags.push({ label: 'Category uncertain', level: 'warn' });
  if (['mountain', 'cruiser', 'bmx', 'e-bike'].includes(analysis.category)) flags.push({ label: 'Use-case mismatch', level: 'bad' });
  if (analysis.repairEstimate?.risk && !['none', 'low'].includes(analysis.repairEstimate.risk)) flags.push({ label: `Repair risk: ${analysis.repairEstimate.risk}`, level: 'bad' });
  if (analysis.riskSignals?.length) flags.push({ label: 'Seller/listing risk', level: 'bad' });
  return flags;
}

function buildQuestions(listing, analysis, preferences) {
  const questions = ['What is the exact frame size, and how tall was the rider?', 'Is the bike currently rideable and safe to test ride?', 'Any crashes, frame cracks, dents, or carbon damage?', 'When were the chain, tires, brake pads, and cables last replaced?', 'Do the gears shift through every gear and do both brakes work well?', 'Can you share the serial number or proof of ownership before meeting?'];
  if (analysis.issues.some((issue) => issue.repairKey === 'wheel' || issue.repairKey === 'wheel_pair')) questions.push('Are the wheels included and true? Any hub, spoke, rim, or tire issues?');
  if (analysis.brakeType === 'hydraulic disc') questions.push('When were the hydraulic disc brakes last bled?');
  if (preferences.primaryUsages.includes('trainer')) questions.push('What axle type does it use, and is it compatible with a wheel-on or direct-drive trainer?');
  if (preferences.primaryUsages.includes('triathlon')) questions.push('Would clip-on aero bars fit safely on the handlebar, and is the fit comfortable in an aero position?');
  if (!listing.price) questions.push('What is the actual asking price?');
  return questions;
}

async function writeReports(scoredListings, preferences, metadata = {}) {
  const sorted = sortByBuyerPriority(scoredListings);
  await writeJson(path.join(DATA_DIR, 'listings.json'), sorted);
  await writeJson(path.join(DATA_DIR, 'excluded-listings.json'), metadata.excluded || []);
  if (metadata.processedListings) await writeJson(path.join(DATA_DIR, 'all-listings.json'), metadata.processedListings);
  const markdown = renderMarkdown(sorted, preferences, metadata);
  await fs.writeFile(path.join(REPORTS_DIR, 'latest.md'), markdown, 'utf8');
  await fs.writeFile(path.join(REPORTS_DIR, 'latest.html'), renderHtmlReport(sorted, preferences, metadata), 'utf8');
}

function sortByBuyerPriority(scoredListings) {
  return [...scoredListings].sort((a, b) =>
    (b.score.buyerPriority ?? 0) - (a.score.buyerPriority ?? 0)
    || b.score.total - a.score.total
    || (b.score.estimatedSavingsMid ?? 0) - (a.score.estimatedSavingsMid ?? 0)
    || (a.score.dealRatio ?? 999) - (b.score.dealRatio ?? 999));
}

function renderMarkdown(scoredListings, preferences, metadata = {}) {
  const excluded = metadata.excluded || [];
  const curation = normalizeListingCuration(metadata.curation);
  const curationStats = summarizeCuration(curation);
  const lines = ['# Bike Finder Report', '', `Generated: ${new Date().toLocaleString()}`, `Location label: ${preferences.locationLabel} (${preferences.radiusMiles}mi radius configured)`, `Budget: ${dollars(preferences.minBudget)}–${dollars(preferences.maxBudget)}`, `Use cases: ${preferences.primaryUsages.join(', ')}`, ''];
  lines.push(`Scanned: ${metadata.scannedCount ?? scoredListings.length}`, `Kept bikes/project bikes: ${scoredListings.length}`, `Excluded accessories/non-bikes: ${excluded.length}`, `Curation: ${curationStats.keep} kept, ${curationStats.remove} removed/skipped`, '');
  if (metadata.removedSkippedCount) lines.push(`Previously removed listings skipped this run: ${metadata.removedSkippedCount}`, '');
  if (!scoredListings.length) return [...lines, 'No bike listings made it through filtering. Try lowering filters, increasing the cap, adding URLs to `data/manual-listings.txt`, or moving browser-snippet exports into `data/imports`.', '', ...renderExcludedMarkdown(excluded)].join('\n');
  lines.push('## Buyer-priority shortlist', '', '| Rank | Bucket | Score | Deal | Listing | Asking | Repair-adjusted | Scoring market | Comps | Category | Notes |', '|---:|---|---:|---|---|---:|---:|---:|---|---|---|');
  scoredListings.forEach((item, index) => lines.push(`| ${index + 1} | ${escapePipes(item.score.buyerBucket?.label || 'Review')} | ${item.score.total} | ${escapePipes(item.score.dealLabel)} (${item.score.dealRatio}×) | [${escapePipes(item.listing.title || 'Untitled listing')}](#${anchorFor(item, index)}) | ${dollars(item.listing.price)} | ${dollars(item.score.effectiveCostLow)}–${dollars(item.score.effectiveCostHigh)} | ${dollars(item.score.marketValueForScoring)} | ${escapePipes(item.comparable.confidence)} / ${item.comparable.compSummary?.nonHeuristicCount ?? 0} | ${item.analysis.category} | ${escapePipes(item.score.reasons[0] || item.analysis.summary)} |`));
  lines.push('');
  renderBucketSummaryMarkdown(lines, scoredListings);
  scoredListings.forEach((item, index) => renderListingSection(lines, item, index));
  lines.push(...renderExcludedMarkdown(excluded));
  lines.push('## General inspection checklist', '', '- Meet in a safe public place and verify the seller has legitimate ownership.', '- Check frame/fork carefully for cracks, dents, ripples, corrosion, or carbon damage.', '- Spin both wheels, check rim wobble, spoke tension, tire condition, and hub play.', '- Shift every gear under light load and test both brakes.', '- Check chain stretch if possible; a worn chain can imply cassette/chainring wear.', '- Confirm size/fit before negotiating seriously.', '- For trainer use, confirm axle standard and drivetrain compatibility.');
  return lines.join('\n');
}

function renderBucketSummaryMarkdown(lines, scoredListings) {
  const groups = groupListingsByBucket(scoredListings);
  lines.push('## Buyer buckets', '');
  groups.forEach((group) => {
    lines.push(`### ${group.label}`, '', group.description, '');
    if (!group.items.length) lines.push('- None this run.', '');
    else group.items.slice(0, 8).forEach((item) => lines.push(`- ${item.score.total}/100 · ${item.score.dealLabel} · ${dollars(item.listing.price)} · ${item.listing.title}`));
    lines.push('');
  });
}

function groupListingsByBucket(scoredListings) {
  const definitions = [
    { id: 'buy_now', label: 'Buy-now shortlist', description: 'Best mix of usable bike, fit/use-case alignment, acceptable risk, and credible under-market value.' },
    { id: 'credible_value', label: 'Credible value — verify details', description: 'Likely good value, but missing size/detail or slightly weaker confidence prevents immediate action.' },
    { id: 'verify_first', label: 'Speculative / verify first', description: 'Potential underpriced listings whose value depends on manual comps, size, or detail-page verification.' },
    { id: 'watchlist', label: 'Watchlist', description: 'Worth keeping visible, but not currently a top value lead.' },
    { id: 'likely_pass', label: 'Likely pass', description: 'Poor value, mismatch, or risk relative to your stated goals.' },
  ];
  return definitions.map((definition) => ({ ...definition, items: scoredListings.filter((item) => item.score.buyerBucket?.id === definition.id) }));
}

function renderExcludedMarkdown(excluded) {
  if (!excluded.length) return [];
  const lines = ['## Excluded / non-bike findings', '', '| Reason | Listing | Price | Type |', '|---|---|---:|---|'];
  excluded.slice(0, 80).forEach((item) => {
    lines.push(`| ${escapePipes(item.classification?.reason || 'Excluded')} | [${escapePipes(item.listing?.title || 'Untitled')}](${item.listing?.url || '#'}) | ${dollars(item.listing?.price)} | ${escapePipes(item.classification?.type || 'unknown')} |`);
  });
  lines.push('');
  return lines;
}

function renderListingSection(lines, item, index) {
  lines.push(`## ${index + 1}. ${item.listing.title || 'Untitled listing'}`, `<a id="${anchorFor(item, index)}"></a>`, '');
  if (item.listing.imageUrl) lines.push(`![Listing image](${item.listing.imageUrl})`, '');
  lines.push(`- **Curation:** ${item.curation?.status || 'undecided'}${item.curation?.carriedForward ? ' (carried forward from previous report)' : ''}`, `- **Score:** ${item.score.total}/100 — ${item.score.label}`, `- **Deal grade:** ${item.score.dealLabel} (${item.score.dealRatio}× weighted market midpoint; midpoint savings ${dollars(item.score.estimatedSavingsMid)})`, `- **URL:** ${item.listing.url}`, `- **Asking price:** ${dollars(item.listing.price)}`, `- **Location/listed:** ${item.listing.location || 'unknown'} / ${item.listing.listedAgeText || 'unknown age'}`, `- **Category:** ${item.analysis.category} (${Math.round(item.analysis.categoryConfidence * 100)}% confidence)`, `- **Brand/model/year:** ${[item.analysis.year, item.analysis.brand, item.analysis.model].filter(Boolean).join(' ') || 'unknown'}`, `- **Components:** ${[item.analysis.drivetrain?.label, item.analysis.brakeType !== 'unknown' ? item.analysis.brakeType : undefined, item.analysis.material !== 'unknown' ? item.analysis.material : undefined].filter(Boolean).join(' / ') || 'unknown'}`, `- **Size:** ${item.analysis.frameSizeCm ? `${item.analysis.frameSizeCm}cm` : item.analysis.alphaSize || 'unknown'} — ${item.analysis.fitAssessment.label}`, `- **Estimated market value:** ${dollars(item.comparable.estimatedMarketValueLow)}–${dollars(item.comparable.estimatedMarketValueHigh)} (${item.comparable.confidence} confidence; ${item.comparable.compSummary?.nonHeuristicCount ?? 0} non-heuristic comps)`, `- **Estimated repairs:** ${dollars(item.analysis.repairEstimate.low)}–${dollars(item.analysis.repairEstimate.high)} (${item.analysis.repairEstimate.risk} risk)`, `- **Repair-adjusted total:** ${dollars(item.score.effectiveCostLow)}–${dollars(item.score.effectiveCostHigh)}`, '');
  renderBullets(lines, 'Why it may be good', item.score.reasons);
  renderBullets(lines, 'Cautions', item.score.cautions);
  renderBullets(lines, 'Detected issues', item.analysis.issues.map((issue) => `${issue.label}: “${issue.matchedText}” (${issue.severity})`));
  renderBullets(lines, 'Repair estimate items', item.analysis.repairEstimate.items.map((repair) => `${repair.label}: ${dollars(repair.low)}–${dollars(repair.high)}`));
  renderBullets(lines, 'Questions for seller', item.score.questionsForSeller);
  lines.push('### Comparable research', '', `- Query: \`${item.comparable.query}\``);
  renderBullets(lines, 'Search links', item.comparable.searchUrls.map((url) => `[${url}](${url})`));
  renderBullets(lines, 'Research notes', item.comparable.notes);
  renderBullets(lines, 'Weighted comparable candidates', (item.comparable.comparableCandidates || []).slice(0, 8).map((comp) => `${comp.sourceType}: ${comp.title} — ${dollars(comp.normalizedPrice)} normalized (${comp.matchScore}% match, weight ${comp.weight})${comp.url ? ` — ${comp.url}` : ''}`));
  if (item.listing.description) lines.push('### Description excerpt', '', '```text', item.listing.description.slice(0, 1400), '```', '');
}

function renderBullets(lines, title, values) {
  lines.push(`### ${title}`, '');
  if (!values.length) lines.push('- None detected.');
  else values.forEach((value) => lines.push(`- ${value}`));
  lines.push('');
}

function renderHtmlReport(scoredListings, preferences, metadata = {}) {
  const excluded = metadata.excluded || [];
  const curation = normalizeListingCuration(metadata.curation);
  const curationStats = summarizeCuration(curation);
  const top = scoredListings[0];
  const bucketGroups = groupListingsByBucket(scoredListings);
  const buyNowCount = bucketGroups.find((group) => group.id === 'buy_now')?.items.length ?? 0;
  const greatDealCount = scoredListings.filter((item) => item.score.dealGrade === 'great' || item.score.dealGrade === 'good').length;
  const sectionedCards = renderSectionedInteractiveHtmlCards(scoredListings);
  const summaryRows = renderSummaryRows(scoredListings);
  const removedRows = renderRemovedCurationRows(curation);
  const excludedRows = excluded.slice(0, 120).map((item) => `
    <tr>
      <td><span class="pill muted">${escapeHtml(item.classification?.type || 'excluded')}</span></td>
      <td><a href="${escapeHtml(item.listing?.url || '#')}">${escapeHtml(item.listing?.title || 'Untitled')}</a></td>
      <td>${dollars(item.listing?.price)}</td>
      <td>${escapeHtml(item.classification?.reason || '')}</td>
    </tr>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bike Finder Report</title>
  <style>
    :root { color-scheme: light; --bg:#f6f8fb; --card:#fff; --text:#17202a; --muted:#667085; --border:#d9e2ec; --good:#147d4f; --warn:#b54708; --bad:#b42318; --blue:#175cd3; }
    * { box-sizing: border-box; }
    body { margin:0; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; line-height:1.45; }
    header { background:linear-gradient(135deg,#0f3d2e,#155eef); color:white; padding:2.2rem max(1rem,calc((100vw - 1180px)/2)); }
    main { max-width:1180px; margin:0 auto; padding:1.4rem; }
    h1 { margin:0 0 .35rem; font-size:2rem; }
    h2 { margin:2rem 0 1rem; }
    a { color:var(--blue); text-decoration:none; } a:hover { text-decoration:underline; }
    .subtle { color:var(--muted); }
    header .subtle { color:#d7e3ff; }
    .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(155px,1fr)); gap:.8rem; margin-top:1.2rem; }
    .stat { background:rgba(255,255,255,.14); border:1px solid rgba(255,255,255,.24); border-radius:14px; padding:.9rem; }
    .stat strong { display:block; font-size:1.5rem; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:18px; box-shadow:0 6px 24px rgba(16,24,40,.07); margin:1rem 0; overflow:hidden; }
    .cardTop { display:grid; grid-template-columns:180px 1fr; gap:1rem; padding:1rem; }
    .thumb { width:180px; height:140px; object-fit:cover; background:#eef2f6; border-radius:12px; }
    .noThumb { width:180px; height:140px; display:grid; place-items:center; background:#eef2f6; color:#98a2b3; border-radius:12px; font-weight:700; }
    .titleRow { display:flex; gap:.75rem; align-items:flex-start; justify-content:space-between; }
    .titleRow h3 { margin:.1rem 0 .4rem; font-size:1.25rem; }
    .score { min-width:74px; text-align:center; border-radius:14px; padding:.45rem .6rem; color:white; font-weight:800; }
    .score.good { background:var(--good); } .score.ok { background:var(--warn); } .score.bad { background:var(--bad); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(145px,1fr)); gap:.55rem; margin:.75rem 0; }
    .metric { background:#f8fafc; border:1px solid #edf2f7; border-radius:12px; padding:.55rem; }
    .metric span { display:block; color:var(--muted); font-size:.78rem; }
    .metric strong { display:block; margin-top:.1rem; }
    .pill { display:inline-block; border-radius:999px; padding:.2rem .55rem; font-size:.78rem; font-weight:700; background:#e7f7ef; color:#067647; margin:.1rem .2rem .1rem 0; }
    .pill.warn { background:#fff2e0; color:#b54708; } .pill.bad { background:#fee4e2; color:#b42318; } .pill.muted { background:#eef2f6; color:#475467; }
    .card[data-curation-status="keep"] { border-color:#12b76a; box-shadow:0 6px 24px rgba(18,183,106,.16); }
    .card[data-curation-status="remove"] { opacity:.68; }
    .card[data-pending-curation="true"] .curationBar { border-color:#fdb022; background:#fffcf5; }
    .resultRow[data-pending-curation="true"] td { background:#fffcf5; }
    .curationBar { display:flex; flex-wrap:wrap; align-items:center; gap:.45rem; margin:.65rem 0; padding:.55rem; border:1px solid #edf2f7; border-radius:12px; background:#fbfcfe; }
    .curationBar button { padding:.38rem .55rem; border-radius:999px; font-size:.82rem; }
    .curationBar button[data-status="keep"] { background:#067647; border-color:#067647; }
    .curationBar button[data-status="remove"] { background:#b42318; border-color:#b42318; }
    .curationBar button[data-status="undecided"] { background:#667085; border-color:#667085; }
    .curationBar button.active { outline:3px solid rgba(23,92,211,.22); }
    .curationStatus { font-size:.84rem; color:var(--muted); }
    .curationNotice { display:none; margin:.75rem 0 0; padding:.65rem; border-radius:12px; border:1px solid #fedf89; background:#fffaeb; color:#93370d; }
    .curationNotice.visible { display:block; }
    .submitBar { display:flex; flex-wrap:wrap; align-items:center; gap:.6rem; margin:.8rem 0 0; }
    .submitBar .subtle { font-weight:700; }
    button.secondary { color:var(--blue); background:white; border-color:var(--blue); }
    button:disabled { opacity:.55; cursor:not-allowed; }
    .toolbar { background:var(--card); border:1px solid var(--border); border-radius:18px; box-shadow:0 6px 24px rgba(16,24,40,.06); padding:1rem; margin:0 0 1rem; }
    .controlGrid { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:.75rem; align-items:end; }
    .controlGrid label { display:grid; gap:.25rem; color:var(--muted); font-size:.82rem; font-weight:700; }
    input,select,button { font:inherit; border:1px solid var(--border); border-radius:10px; padding:.5rem .6rem; background:white; color:var(--text); }
    button { cursor:pointer; font-weight:800; color:white; background:var(--blue); border-color:var(--blue); }
    .checkLabel { display:flex !important; gap:.45rem !important; align-items:center; align-self:center; color:var(--text) !important; }
    .checkLabel input { width:1rem; height:1rem; }
    .resultMeta { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.75rem; margin-top:.8rem; }
    .resultMeta strong { font-size:1.05rem; }
    .summaryPanel { background:var(--card); border:1px solid var(--border); border-radius:18px; box-shadow:0 6px 24px rgba(16,24,40,.06); margin:1rem 0; overflow:hidden; }
    .summaryPanel h2 { margin:1rem 1rem .35rem; }
    .summaryPanel > p.subtle, .sectionStatus { margin:.15rem 1rem .75rem; }
    .cardsGroup { padding:0 1rem 1rem; }
    .cardsGroup .card { margin:1rem 0; }
    .tableWrap { overflow:auto; }
    .summaryTable th { white-space:nowrap; }
    .summaryTable tr.resultRow { cursor:pointer; }
    .summaryTable tr.resultRow:hover { background:#f1f6ff; }
    .summaryTable tr[hidden], .resultCard[hidden] { display:none !important; }
    #cardsContainer { scroll-margin-top:1rem; }
    .cols { display:grid; grid-template-columns:1fr 1fr; gap:1rem; padding:0 1rem 1rem; }
    .panel { background:#fbfcfe; border:1px solid #edf2f7; border-radius:14px; padding:.85rem; }
    .panel h4 { margin:.1rem 0 .45rem; }
    ul { margin:.4rem 0 0 1.2rem; padding:0; } li { margin:.25rem 0; }
    details { border-top:1px solid var(--border); padding:.75rem 1rem; }
    summary { cursor:pointer; font-weight:700; }
    table { width:100%; border-collapse:collapse; background:white; border-radius:12px; overflow:hidden; }
    th,td { border-bottom:1px solid var(--border); padding:.55rem; text-align:left; vertical-align:top; }
    th { background:#f8fafc; color:#475467; font-size:.86rem; }
    .empty { background:white; border:1px dashed var(--border); border-radius:16px; padding:2rem; text-align:center; color:var(--muted); }
    @media (max-width:760px) { .cardTop,.cols { grid-template-columns:1fr; } .thumb,.noThumb { width:100%; height:210px; } .titleRow { display:block; } .score { display:inline-block; margin-bottom:.5rem; } }
  </style>
</head>
<body>
  <header>
    <h1>Bike Finder Report</h1>
    <div class="subtle">Generated ${escapeHtml(new Date().toLocaleString())} · ${escapeHtml(preferences.locationLabel)} · Budget ${dollars(preferences.minBudget)}–${dollars(preferences.maxBudget)}</div>
    <div class="stats">
      <div class="stat"><strong>${metadata.scannedCount ?? scoredListings.length}</strong><span>listings scanned</span></div>
      <div class="stat"><strong>${scoredListings.length}</strong><span>bikes kept</span></div>
      <div class="stat"><strong>${excluded.length}</strong><span>accessories/non-bikes excluded</span></div>
      <div class="stat"><strong>${top ? `${top.score.total}/100` : '—'}</strong><span>top score</span></div>
      <div class="stat"><strong>${greatDealCount}</strong><span>great/good deal flags</span></div>
      <div class="stat"><strong>${buyNowCount}</strong><span>buy-now candidates</span></div>
      <div class="stat"><strong>${curationStats.keep}</strong><span>kept watchlist</span></div>
      <div class="stat"><strong>${curationStats.remove}</strong><span>removed/skipped</span></div>
    </div>
  </header>
  <main>
    ${scoredListings.length ? renderReportControls() : ''}
    <section class="summaryPanel"><h2>Curation workflow</h2><div style="padding:0 1rem 1rem"><p class="subtle">Choose <strong>Keep</strong>, <strong>Remove</strong>, or <strong>Undo</strong> across as many listings as you want, then click <strong>Submit selections</strong> to save them to <code>data/listing-curation.json</code>. Removed listings move to the removed section here, then are omitted from active cards and skipped on future scans/reprocesses.</p><div class="submitBar"><button id="submitCuration" type="button" disabled>Submit selections</button><button id="discardPendingCuration" class="secondary" type="button" disabled>Discard pending</button><span id="pendingCurationCount" class="subtle">No pending selections</span></div><div id="curationNotice" class="curationNotice"></div></div></section>
    ${scoredListings.length ? `${renderBucketOverview(bucketGroups)}<section class="summaryPanel"><h2>Sortable listings</h2><div class="tableWrap"><table class="summaryTable" id="resultsTable"><thead><tr><th>#</th><th>Curation</th><th>Bucket</th><th>Score</th><th>Deal</th><th>Asking</th><th>Repair-adj.</th><th>Savings</th><th>Category</th><th>Repair</th><th>Comps</th><th>Posted</th><th>Listing</th></tr></thead><tbody>${summaryRows}</tbody></table></div></section>${sectionedCards}` : '<div class="empty">No bike listings made it through filtering. Check the excluded section below or broaden the search.</div>'}
    <h2>Removed listings / restore</h2>
    ${removedRows ? `<table><thead><tr><th>Status</th><th>Listing</th><th>Price</th><th>Decided</th><th>Action</th></tr></thead><tbody>${removedRows}</tbody></table>` : '<p class="subtle">No listings are currently marked Remove.</p>'}
    <h2>Excluded / non-bike findings</h2>
    ${excluded.length ? `<table><thead><tr><th>Type</th><th>Listing</th><th>Price</th><th>Reason</th></tr></thead><tbody>${excludedRows}</tbody></table>` : '<p class="subtle">No excluded listings.</p>'}
  </main>
  ${renderReportScript(curation)}
</body>
</html>`;
}

function renderRemovedCurationRows(curation) {
  return curationEntries(curation, 'remove').slice(0, 200).map((entry) => `
    <tr class="removedCurationRow" data-url="${escapeAttr(entry.url)}">
      <td><span class="pill bad">Remove</span></td>
      <td><a href="${escapeHtml(entry.url)}">${escapeHtml(entry.title || entry.url)}</a>${entry.reason ? `<br><span class="subtle">${escapeHtml(entry.reason)}</span>` : ''}</td>
      <td>${dollars(entry.price)}</td>
      <td>${escapeHtml(entry.decidedAt || '')}</td>
      <td><button class="curationButton" type="button" data-status="undecided" data-url="${escapeAttr(entry.url)}" data-title="${escapeAttr(entry.title || '')}" data-price="${escapeAttr(entry.price ?? '')}">Restore</button></td>
    </tr>`).join('');
}

function renderBucketOverview(bucketGroups) {
  const sections = bucketGroups.map((group) => `<div class="metric"><span>${escapeHtml(group.label)}</span><strong>${group.items.length}</strong><small>${escapeHtml(group.description)}</small></div>`).join('');
  return `<section class="summaryPanel"><h2>Buyer buckets</h2><div class="grid" style="padding:0 1rem 1rem">${sections}</div></section>`;
}

function renderGroupedHtmlCards(scoredListings) {
  const groups = [
    {
      title: 'Great / good deal candidates',
      description: 'Listings where repair-adjusted cost is meaningfully below weighted comparable market value.',
      items: scoredListings.filter((item) => item.score.dealGrade === 'great' || item.score.dealGrade === 'good'),
    },
    {
      title: 'Best road / commuter candidates',
      description: 'Road, hybrid, fitness, commuter, and gravel bikes that best match the stated goal.',
      items: scoredListings.filter((item) => ['road', 'hybrid', 'fitness', 'commuter', 'gravel'].includes(item.analysis.category) && item.analysis.itemClassification?.type !== 'frameset_or_project_bike' && item.analysis.itemClassification?.type !== 'sparse_possible_adult_bike'),
    },
    {
      title: 'Maybe — verify manually',
      description: 'Sparse, unknown, or lower-confidence bike listings that may still be worth a look.',
      items: scoredListings.filter((item) => item.analysis.itemClassification?.type === 'sparse_possible_adult_bike' || item.analysis.category === 'unknown'),
    },
    {
      title: 'Project / frame candidates',
      description: 'Framesets or project listings. Compare only after estimating missing parts and labor.',
      items: scoredListings.filter((item) => item.analysis.itemClassification?.type === 'frameset_or_project_bike'),
    },
    {
      title: 'Lower fit for current goal',
      description: 'Real bikes, but generally less ideal for road commuting, beginner triathlon, or trainer use.',
      items: scoredListings.filter((item) => ['mountain', 'cruiser', 'bmx', 'e-bike'].includes(item.analysis.category) && item.analysis.itemClassification?.type !== 'frameset_or_project_bike'),
    },
  ];
  const seen = new Set();
  const sections = [];
  for (const group of groups) {
    const items = group.items.filter((item) => !seen.has(item.listing.url));
    items.forEach((item) => seen.add(item.listing.url));
    if (!items.length) continue;
    sections.push(`<section><h2>${escapeHtml(group.title)}</h2><p class="subtle">${escapeHtml(group.description)}</p>${items.map((item, index) => renderHtmlCard(item, index)).join('\n')}</section>`);
  }
  const remaining = scoredListings.filter((item) => !seen.has(item.listing.url));
  if (remaining.length) sections.push(`<section><h2>Other kept listings</h2>${remaining.map((item, index) => renderHtmlCard(item, index)).join('\n')}</section>`);
  return sections.join('\n');
}

function renderReportControls() {
  return `<section class="toolbar" aria-label="Sort and filter listings">
    <div class="controlGrid">
      <label>Search
        <input id="filterText" type="search" placeholder="Title, brand, category, location…" autocomplete="off" />
      </label>
      <label>Sort by
        <select id="sortBy">
          <option value="buyerPriority">Buyer priority</option>
          <option value="scoreDesc">Score: high to low</option>
          <option value="priceAsc">Asking price: low to high</option>
          <option value="priceDesc">Asking price: high to low</option>
          <option value="effectiveAsc">Repair-adjusted: low to high</option>
          <option value="dealBest">Deal quality: best first</option>
          <option value="dealRatioAsc">Deal ratio: low to high</option>
          <option value="postedNewest">Marketplace posted: newest first</option>
          <option value="postedOldest">Marketplace posted: oldest first</option>
          <option value="savingsDesc">Savings: high to low</option>
          <option value="marketDesc">Market value: high to low</option>
          <option value="compDesc">Comp confidence/count</option>
        </select>
      </label>
      <label>Deal category
        <select id="dealFilter">
          <option value="all">All deals</option>
          <option value="great">Great deal</option>
          <option value="good">Good deal</option>
          <option value="speculative">Speculative value</option>
          <option value="fair-good">Slightly under market</option>
          <option value="fair">Fair price</option>
          <option value="overpriced">Likely overpriced</option>
          <option value="bad-value">Poor value</option>
          <option value="avoid-risk">Avoid unless inspected</option>
        </select>
      </label>
      <label>Buyer bucket
        <select id="bucketFilter">
          <option value="all">All buckets</option>
          <option value="buy_now">Buy-now shortlist</option>
          <option value="credible_value">Credible value</option>
          <option value="verify_first">Verify first</option>
          <option value="watchlist">Watchlist</option>
          <option value="likely_pass">Likely pass</option>
        </select>
      </label>
      <label>Bike category
        <select id="categoryFilter">
          <option value="all">All categories</option>
          <option value="road">Road</option>
          <option value="hybrid">Hybrid</option>
          <option value="fitness">Fitness</option>
          <option value="commuter">Commuter</option>
          <option value="gravel">Gravel</option>
          <option value="triathlon">Triathlon</option>
          <option value="mountain">Mountain</option>
          <option value="cruiser">Cruiser</option>
          <option value="bmx">BMX</option>
          <option value="e-bike">E-bike</option>
          <option value="unknown">Unknown</option>
        </select>
      </label>
      <label>Repair risk
        <select id="repairFilter">
          <option value="all">All repair risk</option>
          <option value="none">None</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="severe">Severe</option>
        </select>
      </label>
      <label>Comp confidence
        <select id="confidenceFilter">
          <option value="all">All confidence</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low-medium">Low-medium</option>
          <option value="low">Low</option>
        </select>
      </label>
      <label>Curation
        <select id="curationFilter">
          <option value="all">All statuses</option>
          <option value="keep">Kept</option>
          <option value="undecided">Undecided</option>
          <option value="remove">Removed</option>
          <option value="carried">Carried-forward kept</option>
        </select>
      </label>
      <label>Marketplace posted
        <select id="listedAgeFilter">
          <option value="all">Any posted date</option>
          <option value="1">Last 24 hours</option>
          <option value="3">Last 3 days</option>
          <option value="7">Last 7 days</option>
          <option value="14">Last 14 days</option>
          <option value="30">Last 30 days</option>
          <option value="older">Older than 30 days</option>
          <option value="unknown">Unknown posted date</option>
        </select>
      </label>
      <label>Min asking
        <input id="minPrice" type="number" min="0" step="25" placeholder="$0" />
      </label>
      <label>Max asking
        <input id="maxPrice" type="number" min="0" step="25" placeholder="No max" />
      </label>
      <label>Max repair-adjusted
        <input id="maxEffective" type="number" min="0" step="25" placeholder="No max" />
      </label>
      <label class="checkLabel"><input id="hideLowConfidence" type="checkbox" /> Hide low comp confidence</label>
      <label class="checkLabel"><input id="knownSizeOnly" type="checkbox" /> Known size only</label>
      <label class="checkLabel"><input id="hideMismatch" type="checkbox" /> Hide use-case mismatch</label>
      <button id="resetFilters" type="button">Reset filters</button>
    </div>
    <div class="resultMeta">
      <strong id="resultCount">Showing all listings</strong>
      <span class="subtle">Tip: click a row in the shortlist to jump to the detailed card.</span>
    </div>
  </section>`;
}

function renderInteractiveHtmlCards(scoredListings) {
  return scoredListings.map((item, index) => renderHtmlCard(item, index)).join('\n');
}

function renderSectionedInteractiveHtmlCards(scoredListings) {
  const sections = [
    {
      id: 'keep',
      title: 'Shortlist / kept watchlist',
      description: 'Listings you previously submitted as Keep. Carried-forward items from past reports stay here until you remove or undo them.',
      empty: 'No kept listings match the current filters yet.',
      items: scoredListings.filter((item) => (item.curation?.status || 'undecided') === 'keep'),
    },
    {
      id: 'undecided',
      title: 'New / undecided listings',
      description: 'Listings that are new or have not been submitted as Keep or Remove.',
      empty: 'No new or undecided listings match the current filters.',
      items: scoredListings.filter((item) => !['keep', 'remove'].includes(item.curation?.status || 'undecided')),
    },
    {
      id: 'remove',
      title: 'Marked Remove in this report',
      description: 'Listings marked Remove remain visible here until the next generated report, then they are skipped before scoring.',
      empty: 'No removed listings match the current filters.',
      items: scoredListings.filter((item) => (item.curation?.status || 'undecided') === 'remove'),
    },
  ];
  const body = sections.map((section) => `
    <section class="summaryPanel listingSection" data-section="${escapeAttr(section.id)}"${section.id === 'remove' && section.items.length === 0 ? ' hidden' : ''}>
      <h2>${escapeHtml(section.title)}</h2>
      <p class="subtle">${escapeHtml(section.description)}</p>
      <p class="sectionStatus" data-section-status="${escapeAttr(section.id)}">${section.items.length ? `${section.items.length} listing${section.items.length === 1 ? '' : 's'}` : escapeHtml(section.empty)}</p>
      <div class="cardsGroup" data-section-cards="${escapeAttr(section.id)}">${section.items.map((item) => renderHtmlCard(item, scoredListings.indexOf(item))).join('\n')}</div>
    </section>`).join('\n');
  return `<div id="cardsContainer">${body}</div>`;
}

function renderSummaryRows(scoredListings) {
  return scoredListings.map((item, index) => {
    const meta = listingUiMeta(item, index);
    return `<tr class="resultRow" ${renderDataAttributes(meta)}>
      <td>${index + 1}</td>
      <td><span class="pill ${curationPillClass(meta.curationStatus)}">${escapeHtml(curationLabel(meta.curationStatus))}${meta.curationCarried ? ' · carried' : ''}</span></td>
      <td><span class="pill ${bucketPillClass(item.score.buyerBucket?.id)}">${escapeHtml(item.score.buyerBucket?.label || 'Review')}</span></td>
      <td><strong>${item.score.total}</strong></td>
      <td><span class="pill ${dealPillClass(item.score.dealGrade)}">${escapeHtml(item.score.dealLabel)} · ${item.score.dealRatio}×</span></td>
      <td>${dollars(item.listing.price)}</td>
      <td>${dollars(item.score.effectiveCostMid ?? item.score.effectiveCostLow)}</td>
      <td>${dollars(item.score.estimatedSavingsMid)}</td>
      <td>${escapeHtml(item.analysis.category)}</td>
      <td>${escapeHtml(item.analysis.repairEstimate.risk)}</td>
      <td>${escapeHtml(item.comparable.confidence)} · ${meta.compCount}</td>
      <td>${escapeHtml(meta.postedText)}${meta.postedBucketLabel ? `<br><span class="subtle">${escapeHtml(meta.postedBucketLabel)}</span>` : ''}</td>
      <td><a href="${escapeHtml(item.listing.url || '#')}">${escapeHtml(item.listing.title || 'Untitled')}</a></td>
    </tr>`;
  }).join('');
}

function listingUiMeta(item, index) {
  const effectiveMid = item.score.effectiveCostMid ?? Math.round(((item.score.effectiveCostLow || 0) + (item.score.effectiveCostHigh || 0)) / 2);
  const marketMid = item.comparable.estimatedMarketValueMid || 0;
  const compCount = item.comparable.compSummary?.nonHeuristicCount ?? 0;
  const size = item.analysis.frameSizeCm ? `${item.analysis.frameSizeCm}cm` : item.analysis.alphaSize || '';
  const useMismatch = (item.analysis.qualityFlags || []).some((flag) => flag.label === 'Use-case mismatch');
  const curationStatus = item.curation?.status || 'undecided';
  const curationCarried = Boolean(item.curation?.carriedForward);
  const posted = marketplacePostedAge(item.listing);
  const searchText = [
    item.listing.title,
    item.analysis.brand,
    item.analysis.model,
    item.analysis.modelFamily,
    item.analysis.category,
    item.score.dealLabel,
    item.listing.location,
    item.listing.listedAgeText,
    posted.text,
    posted.bucketLabel,
    size,
  ].filter(Boolean).join(' ').toLowerCase();
  return {
    index,
    searchText,
    score: item.score.total || 0,
    buyerPriority: item.score.buyerPriority || 0,
    bucket: item.score.buyerBucket?.id || 'unknown',
    bucketRank: item.score.buyerBucket?.rank || 0,
    price: item.listing.price ?? Number.POSITIVE_INFINITY,
    effective: Number.isFinite(effectiveMid) ? effectiveMid : Number.POSITIVE_INFINITY,
    savings: item.score.estimatedSavingsMid ?? 0,
    market: marketMid,
    dealGrade: item.score.dealGrade || 'unknown',
    dealRank: dealRank(item.score.dealGrade),
    dealRatio: item.score.dealRatio ?? 999,
    category: item.analysis.category || 'unknown',
    repairRisk: item.analysis.repairEstimate?.risk || 'unknown',
    confidence: item.comparable.confidence || 'low',
    confidenceRank: confidenceRank(item.comparable.confidence),
    compCount,
    knownSize: Boolean(size),
    useMismatch,
    curationStatus,
    curationCarried,
    postedText: posted.text,
    postedAgeDays: posted.daysForSort,
    postedAgeKnown: posted.known,
    postedAgeBucket: posted.bucket,
    postedBucketLabel: posted.bucketLabel,
    url: item.listing.url || '',
    title: item.listing.title || '',
  };
}

function renderDataAttributes(meta) {
  return Object.entries({
    'listing-index': meta.index,
    search: meta.searchText,
    score: meta.score,
    'buyer-priority': meta.buyerPriority,
    bucket: meta.bucket,
    'bucket-rank': meta.bucketRank,
    price: meta.price,
    effective: meta.effective,
    savings: meta.savings,
    market: meta.market,
    'deal-grade': meta.dealGrade,
    'deal-rank': meta.dealRank,
    'deal-ratio': meta.dealRatio,
    category: meta.category,
    repair: meta.repairRisk,
    confidence: meta.confidence,
    'confidence-rank': meta.confidenceRank,
    'comp-count': meta.compCount,
    'known-size': meta.knownSize ? 'true' : 'false',
    'use-mismatch': meta.useMismatch ? 'true' : 'false',
    'curation-status': meta.curationStatus,
    'curation-carried': meta.curationCarried ? 'true' : 'false',
    'listed-age-days': meta.postedAgeDays,
    'listed-age-known': meta.postedAgeKnown ? 'true' : 'false',
    'listed-age-bucket': meta.postedAgeBucket,
    url: meta.url,
  }).map(([key, value]) => `data-${key}="${escapeAttr(value)}"`).join(' ');
}

function marketplacePostedAge(listing = {}) {
  const text = normalizeWhitespace(listing.listedAgeText || listing.postedDateText || listing.postedAtText || '');
  const days = estimateMarketplaceAgeDays(text);
  const known = Number.isFinite(days);
  const bucket = postedAgeBucket(days);
  return {
    text: text || 'unknown',
    days: known ? days : undefined,
    daysForSort: known ? Number(days.toFixed(3)) : 999999,
    known,
    bucket,
    bucketLabel: postedAgeBucketLabel(bucket),
  };
}

function estimateMarketplaceAgeDays(text) {
  const value = normalizeWhitespace(text).toLowerCase();
  if (!value) return undefined;
  if (/\b(just listed|just now|today|this morning|this afternoon|this evening)\b/.test(value)) return 0;
  if (/\byesterday\b/.test(value)) return 1;
  if (/\b(?:less than|under)\s+(?:an?\s+)?(?:hour|day)\b/.test(value)) return 0;
  const relative = value.match(/\b(?:listed\s+)?(?:about\s+|over\s+|almost\s+)?(a|an|one|\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+ago\b/i)
    || value.match(/\b(?:listed\s+)?(?:about\s+|over\s+|almost\s+)?(a|an|one|\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b/i);
  if (relative) {
    const amount = ['a', 'an', 'one'].includes(relative[1]) ? 1 : Number(relative[1]);
    if (!Number.isFinite(amount)) return undefined;
    const unit = relative[2];
    if (/min/.test(unit)) return amount / 1440;
    if (/h/.test(unit)) return amount / 24;
    if (/day/.test(unit)) return amount;
    if (/week/.test(unit)) return amount * 7;
    if (/month/.test(unit)) return amount * 30;
    if (/year/.test(unit)) return amount * 365;
  }
  const absolute = parseMarketplaceAbsoluteDate(value);
  if (absolute) return Math.max(0, (Date.now() - absolute.getTime()) / 86_400_000);
  return undefined;
}

function parseMarketplaceAbsoluteDate(text) {
  const monthMatch = text.match(/\b(?:listed\s+)?((?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:,\s*\d{4})?)\b/i);
  const slashMatch = text.match(/\b(?:listed\s+)?(\d{1,2}\/\d{1,2}\/\d{2,4})\b/i);
  const raw = monthMatch?.[1] || slashMatch?.[1];
  if (!raw) return undefined;
  const withYear = /\d{4}\b/.test(raw) || /\/\d{2,4}$/.test(raw) ? raw : `${raw}, ${new Date().getFullYear()}`;
  const parsed = new Date(withYear);
  if (Number.isNaN(parsed.getTime())) return undefined;
  if (parsed.getTime() > Date.now() + 86_400_000) parsed.setFullYear(parsed.getFullYear() - 1);
  return parsed;
}

function postedAgeBucket(days) {
  if (!Number.isFinite(days)) return 'unknown';
  if (days <= 1) return 'last1';
  if (days <= 3) return 'last3';
  if (days <= 7) return 'last7';
  if (days <= 14) return 'last14';
  if (days <= 30) return 'last30';
  return 'older';
}

function postedAgeBucketLabel(bucket) {
  return {
    last1: 'last 24 hours',
    last3: 'last 3 days',
    last7: 'last 7 days',
    last14: 'last 14 days',
    last30: 'last 30 days',
    older: 'older than 30 days',
    unknown: 'unknown posted date',
  }[bucket] || '';
}

function curationLabel(status) {
  return status === 'keep' ? 'Keep' : status === 'remove' ? 'Remove' : 'Undecided';
}

function curationPillClass(status) {
  return status === 'keep' ? '' : status === 'remove' ? 'bad' : 'muted';
}

function dealPillClass(grade) {
  return grade === 'great' || grade === 'good' ? '' : ['overpriced', 'bad-value', 'avoid-risk'].includes(grade) ? 'bad' : 'warn';
}

function bucketPillClass(bucketId) {
  return bucketId === 'buy_now' || bucketId === 'credible_value' ? '' : bucketId === 'likely_pass' ? 'bad' : 'warn';
}

function dealRank(grade) {
  return { great: 7, good: 6, 'fair-good': 5, speculative: 4, fair: 3, overpriced: 2, 'bad-value': 1, 'avoid-risk': 0 }[grade] ?? 0;
}

function confidenceRank(confidence) {
  return { high: 4, medium: 3, 'low-medium': 2, low: 1 }[confidence] ?? 0;
}

function renderReportScript(curation = { items: {} }) {
  return `<script>
(() => {
  let curationState = ${jsonForScript(normalizeListingCuration(curation))};
  const controls = {
    text: document.getElementById('filterText'), sort: document.getElementById('sortBy'), deal: document.getElementById('dealFilter'),
    bucket: document.getElementById('bucketFilter'), category: document.getElementById('categoryFilter'), repair: document.getElementById('repairFilter'), confidence: document.getElementById('confidenceFilter'),
    curation: document.getElementById('curationFilter'), listedAge: document.getElementById('listedAgeFilter'),
    minPrice: document.getElementById('minPrice'), maxPrice: document.getElementById('maxPrice'), maxEffective: document.getElementById('maxEffective'),
    hideLow: document.getElementById('hideLowConfidence'), knownSize: document.getElementById('knownSizeOnly'), hideMismatch: document.getElementById('hideMismatch'),
    reset: document.getElementById('resetFilters'), count: document.getElementById('resultCount')
  };
  const submitButton = document.getElementById('submitCuration');
  const discardButton = document.getElementById('discardPendingCuration');
  const pendingCount = document.getElementById('pendingCurationCount');
  const cardsContainer = document.getElementById('cardsContainer');
  const tableBody = document.querySelector('#resultsTable tbody');
  const cards = Array.from(document.querySelectorAll('.resultCard'));
  const rows = Array.from(document.querySelectorAll('.resultRow'));
  const sections = Array.from(document.querySelectorAll('.listingSection'));
  const sectionContainers = new Map(Array.from(document.querySelectorAll('[data-section-cards]')).map((element) => [element.dataset.sectionCards, element]));
  const sectionStatuses = new Map(Array.from(document.querySelectorAll('[data-section-status]')).map((element) => [element.dataset.sectionStatus, element]));
  const emptyText = { keep: 'No kept listings match the current filters yet.', undecided: 'No new or undecided listings match the current filters.', remove: 'No removed listings match the current filters.' };
  const rowByIndex = new Map(rows.map((row) => [row.dataset.listingIndex, row]));
  const hasListingControls = Boolean(cardsContainer && tableBody && controls.sort && controls.reset);
  const pendingDecisions = new Map();
  const initialStatusByUrl = new Map();
  const normalizeStatus = (status) => status === 'keep' || status === 'remove' ? status : 'undecided';
  const sectionForStatus = (status) => normalizeStatus(status) === 'keep' ? 'keep' : normalizeStatus(status) === 'remove' ? 'remove' : 'undecided';
  cards.forEach((card) => initialStatusByUrl.set(card.dataset.url, normalizeStatus(card.dataset.curationStatus)));
  document.querySelectorAll('.removedCurationRow').forEach((row) => initialStatusByUrl.set(row.dataset.url, 'remove'));
  const numeric = (el, key, fallback = 0) => {
    const value = Number(el.dataset[key]);
    return Number.isFinite(value) ? value : fallback;
  };
  const comparators = {
    buyerPriority: (a, b) => numeric(b, 'buyerPriority') - numeric(a, 'buyerPriority'),
    scoreDesc: (a, b) => numeric(b, 'score') - numeric(a, 'score'),
    priceAsc: (a, b) => numeric(a, 'price', Infinity) - numeric(b, 'price', Infinity),
    priceDesc: (a, b) => numeric(b, 'price') - numeric(a, 'price'),
    effectiveAsc: (a, b) => numeric(a, 'effective', Infinity) - numeric(b, 'effective', Infinity),
    dealBest: (a, b) => numeric(b, 'dealRank') - numeric(a, 'dealRank') || numeric(a, 'dealRatio', 999) - numeric(b, 'dealRatio', 999),
    dealRatioAsc: (a, b) => numeric(a, 'dealRatio', 999) - numeric(b, 'dealRatio', 999),
    postedNewest: (a, b) => numeric(a, 'listedAgeDays', Infinity) - numeric(b, 'listedAgeDays', Infinity),
    postedOldest: (a, b) => {
      const aKnown = a.dataset.listedAgeKnown === 'true';
      const bKnown = b.dataset.listedAgeKnown === 'true';
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      return numeric(b, 'listedAgeDays') - numeric(a, 'listedAgeDays');
    },
    savingsDesc: (a, b) => numeric(b, 'savings') - numeric(a, 'savings'),
    marketDesc: (a, b) => numeric(b, 'market') - numeric(a, 'market'),
    compDesc: (a, b) => numeric(b, 'confidenceRank') - numeric(a, 'confidenceRank') || numeric(b, 'compCount') - numeric(a, 'compCount'),
  };
  const passesListedAgeFilter = (card) => {
    const filter = controls.listedAge?.value || 'all';
    if (filter === 'all') return true;
    const known = card.dataset.listedAgeKnown === 'true';
    const days = numeric(card, 'listedAgeDays', Infinity);
    if (filter === 'unknown') return !known;
    if (!known) return false;
    if (filter === 'older') return days > 30;
    const maxDays = Number(filter);
    return Number.isFinite(maxDays) ? days <= maxDays : true;
  };
  const passesFilters = (card) => {
    const q = (controls.text.value || '').trim().toLowerCase();
    if (q && !(card.dataset.search || '').includes(q)) return false;
    if (controls.deal.value !== 'all' && card.dataset.dealGrade !== controls.deal.value) return false;
    if (controls.bucket.value !== 'all' && card.dataset.bucket !== controls.bucket.value) return false;
    if (controls.category.value !== 'all' && card.dataset.category !== controls.category.value) return false;
    if (controls.repair.value !== 'all' && card.dataset.repair !== controls.repair.value) return false;
    if (controls.confidence.value !== 'all' && card.dataset.confidence !== controls.confidence.value) return false;
    if (controls.curation.value === 'carried' && card.dataset.curationCarried !== 'true') return false;
    if (!['all', 'carried'].includes(controls.curation.value) && card.dataset.curationStatus !== controls.curation.value) return false;
    if (!passesListedAgeFilter(card)) return false;
    const price = numeric(card, 'price', Infinity);
    const effective = numeric(card, 'effective', Infinity);
    const minPrice = Number(controls.minPrice.value || 0);
    const maxPrice = Number(controls.maxPrice.value || Infinity);
    const maxEffective = Number(controls.maxEffective.value || Infinity);
    if (price < minPrice || price > maxPrice || effective > maxEffective) return false;
    if (controls.hideLow.checked && card.dataset.confidence === 'low') return false;
    if (controls.knownSize.checked && card.dataset.knownSize !== 'true') return false;
    if (controls.hideMismatch.checked && card.dataset.useMismatch === 'true') return false;
    return true;
  };
  const updateSectionVisibility = (visibleBySection, totalBySection) => {
    for (const section of sections) {
      const id = section.dataset.section;
      const visible = visibleBySection[id] || 0;
      const total = totalBySection[id] || 0;
      const status = sectionStatuses.get(id);
      if (status) status.textContent = visible > 0 ? 'Showing ' + visible + ' listing' + (visible === 1 ? '' : 's') : (emptyText[id] || 'No listings match the current filters.');
      section.hidden = id === 'remove' && total === 0;
    }
  };
  const apply = (options = {}) => {
    if (!hasListingControls) return;
    const preserveScroll = Boolean(options.preserveScroll);
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const sorted = [...cards].sort(comparators[controls.sort.value] || comparators.scoreDesc);
    let visible = 0;
    const visibleBySection = { keep: 0, undecided: 0, remove: 0 };
    const totalBySection = { keep: 0, undecided: 0, remove: 0 };
    sorted.forEach((card) => {
      const show = passesFilters(card);
      const section = sectionForStatus(card.dataset.curationStatus);
      totalBySection[section] = (totalBySection[section] || 0) + 1;
      card.hidden = !show;
      (sectionContainers.get(section) || cardsContainer).appendChild(card);
      const row = rowByIndex.get(card.dataset.listingIndex);
      if (row) { row.hidden = !show; tableBody.appendChild(row); }
      if (show) {
        visible += 1;
        visibleBySection[section] = (visibleBySection[section] || 0) + 1;
      }
    });
    updateSectionVisibility(visibleBySection, totalBySection);
    controls.count.textContent = 'Showing ' + visible + ' of ' + cards.length + ' listing' + (cards.length === 1 ? '' : 's');
    if (preserveScroll) {
      window.scrollTo(scrollX, scrollY);
      requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
    }
  };
  Object.values(controls).forEach((control) => {
    if (!hasListingControls) return;
    if (!control || control === controls.count || control === controls.reset) return;
    control.addEventListener('input', apply);
    control.addEventListener('change', apply);
  });
  if (hasListingControls) controls.reset.addEventListener('click', () => {
    ['text', 'minPrice', 'maxPrice', 'maxEffective'].forEach((key) => { controls[key].value = ''; });
    ['deal', 'bucket', 'category', 'repair', 'confidence', 'curation', 'listedAge'].forEach((key) => { controls[key].value = 'all'; });
    controls.sort.value = 'buyerPriority';
    controls.hideLow.checked = false; controls.knownSize.checked = false; controls.hideMismatch.checked = false;
    apply();
  });
  if (hasListingControls) rows.forEach((row) => row.addEventListener('click', (event) => {
    if (event.target.closest('a')) return;
    const card = document.querySelector('.resultCard[data-listing-index="' + row.dataset.listingIndex + '"]');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  const notice = document.getElementById('curationNotice');
  const showNotice = (message) => {
    if (!notice) return;
    notice.textContent = message;
    notice.classList.add('visible');
  };
  const decisionLabel = (status) => normalizeStatus(status) === 'keep' ? 'Kept in watchlist' : normalizeStatus(status) === 'remove' ? 'Marked Remove — skipped next run' : 'Undecided';
  const updateCurationPill = (element, normalized) => {
    if (!element.classList.contains('resultRow')) return;
    const pill = element.querySelector('td:nth-child(2) .pill');
    if (!pill) return;
    pill.textContent = normalized === 'keep' ? 'Keep' : normalized === 'remove' ? 'Remove' : 'Undecided';
    pill.className = 'pill' + (normalized === 'remove' ? ' bad' : normalized === 'keep' ? '' : ' muted');
  };
  const setPendingMarker = (url, pending) => {
    document.querySelectorAll('[data-url="' + CSS.escape(url) + '"]').forEach((element) => {
      if (pending) element.dataset.pendingCuration = 'true';
      else delete element.dataset.pendingCuration;
    });
  };
  const updateCurationUi = (url, status, options = {}) => {
    const normalized = normalizeStatus(status);
    const pending = Boolean(options.pending);
    document.querySelectorAll('[data-url="' + CSS.escape(url) + '"]').forEach((element) => {
      if (element.classList.contains('resultCard') || element.classList.contains('resultRow')) element.dataset.curationStatus = normalized;
      updateCurationPill(element, normalized);
      if (element.classList.contains('resultCard')) {
        element.querySelectorAll('.curationButton').forEach((button) => button.classList.toggle('active', button.dataset.status === normalized));
        const label = element.querySelector('.curationStatus');
        if (label) label.textContent = decisionLabel(normalized) + (pending ? ' · pending submit' : '');
      }
      if (element.classList.contains('removedCurationRow')) {
        const pill = element.querySelector('.pill');
        if (pill) {
          pill.textContent = normalized === 'undecided' ? (pending ? 'Restore pending' : 'Restored') : curationLabel(normalized);
          pill.className = 'pill' + (normalized === 'remove' ? ' bad' : normalized === 'keep' ? '' : ' muted');
        }
      }
    });
    setPendingMarker(url, pending);
    if (hasListingControls) apply({ preserveScroll: true });
  };
  const readDecisionFromButton = (button) => {
    const price = Number(button.dataset.price);
    const decision = { url: button.dataset.url, status: normalizeStatus(button.dataset.status), title: button.dataset.title };
    if (Number.isFinite(price)) decision.price = price;
    return decision;
  };
  const updatePendingControls = () => {
    const count = pendingDecisions.size;
    if (pendingCount) pendingCount.textContent = count ? count + ' pending selection' + (count === 1 ? '' : 's') : 'No pending selections';
    if (submitButton) submitButton.disabled = count === 0;
    if (discardButton) discardButton.disabled = count === 0;
  };
  const stageCuration = (button) => {
    const decision = readDecisionFromButton(button);
    const original = initialStatusByUrl.get(decision.url) || 'undecided';
    const pending = decision.status !== original;
    if (pending) pendingDecisions.set(decision.url, decision);
    else pendingDecisions.delete(decision.url);
    updateCurationUi(decision.url, decision.status, { pending });
    updatePendingControls();
    showNotice(pending ? 'Staged ' + curationLabel(decision.status) + ' for “' + (decision.title || decision.url) + '”. Click Submit selections to save.' : 'Selection returned to its saved state; nothing pending for this listing.');
  };
  const discardPending = () => {
    for (const [url] of pendingDecisions) updateCurationUi(url, initialStatusByUrl.get(url) || 'undecided', { pending: false });
    pendingDecisions.clear();
    updatePendingControls();
    showNotice('Discarded pending selections. No changes were saved.');
  };
  const submitPending = async () => {
    const decisions = [...pendingDecisions.values()];
    if (!decisions.length) return;
    if (submitButton) submitButton.disabled = true;
    try {
      const response = await fetch('/api/curation/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decisions }) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const payload = await response.json();
      curationState = payload.curation || curationState;
      decisions.forEach((decision) => {
        const savedStatus = normalizeStatus(decision.status);
        initialStatusByUrl.set(decision.url, savedStatus);
        updateCurationUi(decision.url, savedStatus, { pending: false });
      });
      pendingDecisions.clear();
      updatePendingControls();
      showNotice('Submitted ' + decisions.length + ' selection' + (decisions.length === 1 ? '' : 's') + ' to data/listing-curation.json. Removed listings will be skipped on the next run.');
    } catch (error) {
      const draft = JSON.parse(localStorage.getItem('bikeFinderCurationDraft') || '{"items":{}}');
      decisions.forEach((decision) => {
        if (decision.status === 'undecided') delete draft.items[decision.url];
        else draft.items[decision.url] = { ...decision, decidedAt: new Date().toISOString() };
      });
      localStorage.setItem('bikeFinderCurationDraft', JSON.stringify(draft, null, 2));
      updatePendingControls();
      showNotice('Could not reach the local review server, so pending selections were saved only as a browser draft. Run npm run review and click Submit selections again to persist them to data/listing-curation.json.');
    }
  };
  document.querySelectorAll('.curationButton').forEach((button) => button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    stageCuration(button);
  }));
  if (submitButton) submitButton.addEventListener('click', submitPending);
  if (discardButton) discardButton.addEventListener('click', discardPending);
  updatePendingControls();
  apply();
})();
</script>`;
}

function renderHtmlCard(item, index) {
  const scoreClass = item.score.total >= 75 ? 'good' : item.score.total >= 55 ? 'ok' : 'bad';
  const image = item.listing.imageUrl ? `<img class="thumb" src="${escapeHtml(item.listing.imageUrl)}" alt="Listing image" />` : '<div class="noThumb">No image</div>';
  const flagPills = (item.analysis.qualityFlags || []).map((flag) => `<span class="pill ${flag.level === 'bad' ? 'bad' : flag.level === 'warn' ? 'warn' : 'muted'}">${escapeHtml(flag.label)}</span>`).join('');
  const dealClass = dealPillClass(item.score.dealGrade);
  const compCount = item.comparable.compSummary?.nonHeuristicCount ?? 0;
  const meta = listingUiMeta(item, index);
  const curationStatus = meta.curationStatus;
  const curationText = curationStatus === 'keep' ? 'Kept in watchlist' : curationStatus === 'remove' ? 'Marked Remove — skipped next run' : 'Undecided';
  const curationButtons = ['keep', 'remove', 'undecided'].map((status) => `<button class="curationButton ${status === curationStatus ? 'active' : ''}" type="button" data-status="${status}" data-url="${escapeAttr(item.listing.url || '')}" data-title="${escapeAttr(item.listing.title || '')}" data-price="${escapeAttr(item.listing.price ?? '')}">${status === 'keep' ? 'Keep' : status === 'remove' ? 'Remove' : 'Undo'}</button>`).join('');
  return `<article class="card resultCard" id="${escapeHtml(anchorFor(item, index))}" ${renderDataAttributes(meta)}>
    <div class="cardTop">
      ${image}
      <div>
        <div class="titleRow"><h3><a href="${escapeHtml(item.listing.url)}">${escapeHtml(index + 1)}. ${escapeHtml(item.listing.title || 'Untitled listing')}</a></h3><div class="score ${scoreClass}">${item.score.total}<br><small>/100</small></div></div>
        <div><span class="pill">${escapeHtml(item.score.label)}</span><span class="pill ${dealClass}">${escapeHtml(item.score.dealLabel)} · ${item.score.dealRatio}×</span><span class="pill muted">${escapeHtml(item.analysis.itemClassification?.type || item.analysis.category)}</span><span class="pill muted">${escapeHtml(item.analysis.category)}</span>${flagPills}</div>
        <div><span class="pill ${bucketPillClass(item.score.buyerBucket?.id)}">${escapeHtml(item.score.buyerBucket?.label || 'Review')}</span><span class="subtle">${escapeHtml(item.score.buyerBucket?.reason || '')}</span></div>
        <div class="curationBar"><strong>Curation:</strong>${curationButtons}<span class="curationStatus">${escapeHtml(curationText)}${meta.curationCarried ? ' · carried forward from previous report' : ''}</span></div>
        <div class="grid">
          <div class="metric"><span>Asking</span><strong>${dollars(item.listing.price)}</strong></div>
          <div class="metric"><span>Repair-adjusted</span><strong>${dollars(item.score.effectiveCostLow)}–${dollars(item.score.effectiveCostHigh)}</strong></div>
          <div class="metric"><span>Market estimate</span><strong>${dollars(item.comparable.estimatedMarketValueLow)}–${dollars(item.comparable.estimatedMarketValueHigh)}</strong></div>
          <div class="metric"><span>Midpoint savings</span><strong>${dollars(item.score.estimatedSavingsMid)}</strong></div>
          <div class="metric"><span>Comp confidence</span><strong>${escapeHtml(item.comparable.confidence)} · ${compCount} comps</strong></div>
          <div class="metric"><span>Size</span><strong>${escapeHtml(item.analysis.frameSizeCm ? `${item.analysis.frameSizeCm}cm` : item.analysis.alphaSize || 'unknown')}</strong></div>
          <div class="metric"><span>Location</span><strong>${escapeHtml(item.listing.location || 'unknown')}</strong></div>
          <div class="metric"><span>Posted on Marketplace</span><strong>${escapeHtml(meta.postedText)}</strong><small>${escapeHtml(meta.postedBucketLabel || '')}</small></div>
        </div>
      </div>
    </div>
    <div class="cols">
      <section class="panel"><h4>Why it may be good</h4>${htmlList(item.score.reasons)}</section>
      <section class="panel"><h4>Watch outs</h4>${htmlList(item.score.cautions.length ? item.score.cautions : ['No major cautions detected by heuristics.'])}</section>
    </div>
    <details><summary>Score breakdown, repairs, and seller questions</summary>
      <div class="grid">
        <div class="metric"><span>Value</span><strong>${item.score.valueScore}/100</strong></div>
        <div class="metric"><span>Use fit</span><strong>${item.score.useFitScore}/100</strong></div>
        <div class="metric"><span>Size fit</span><strong>${item.score.sizeFitScore}/100</strong></div>
        <div class="metric"><span>Repair</span><strong>${item.score.repairScore}/100</strong></div>
        <div class="metric"><span>Risk</span><strong>${item.score.riskScore}/100</strong></div>
        <div class="metric"><span>Deal ratio</span><strong>${item.score.dealRatio}×</strong></div>
      </div>
      <h4>Detected issues</h4>${htmlList(item.analysis.issues.map((issue) => `${issue.label}: “${issue.matchedText}” (${issue.severity})`), 'None detected.')}
      <h4>Repair estimate items</h4>${htmlList(item.analysis.repairEstimate.items.map((repair) => `${repair.label}: ${dollars(repair.low)}–${dollars(repair.high)}`), 'No explicit repair items detected.')}
      <h4>Questions for seller</h4>${htmlList(item.score.questionsForSeller)}
    </details>
    <details><summary>Description and comparable-search links</summary>
      <p>${escapeHtml((item.listing.description || item.listing.coreText || '').slice(0, 1800))}</p>
      <h4>Comparable query</h4><p><code>${escapeHtml(item.comparable.query)}</code></p>
      <h4>Weighted comparable candidates</h4>${htmlList((item.comparable.comparableCandidates || []).slice(0, 10).map((comp) => `${comp.sourceType}: ${comp.title} — ${dollars(comp.normalizedPrice)} normalized (${comp.matchScore}% match, weight ${comp.weight})${comp.note ? `; ${comp.note}` : ''}`), 'No weighted comparable candidates available.')}
      ${htmlList(item.comparable.searchUrls.map((url) => `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`), 'No search links generated.', false)}
    </details>
  </article>`;
}

function htmlList(values, empty = 'None.', escapeValues = true) {
  if (!values?.length) return `<p class="subtle">${escapeHtml(empty)}</p>`;
  return `<ul>${values.map((value) => `<li>${escapeValues ? escapeHtml(value) : value}</li>`).join('')}</ul>`;
}

function emptyListingCuration() {
  return { version: 1, updatedAt: nowIso(), items: {} };
}

async function readListingCuration() {
  const existing = await readJson(CURATION_PATH, undefined);
  const normalized = normalizeListingCuration(existing);
  if (!existing) await writeListingCuration(normalized);
  return normalized;
}

async function writeListingCuration(curation) {
  await writeJson(CURATION_PATH, normalizeListingCuration({ ...curation, updatedAt: nowIso() }));
}

function normalizeListingCuration(payload) {
  const output = emptyListingCuration();
  const sourceItems = Array.isArray(payload) ? Object.fromEntries(payload.map((item) => [item.url, item])) : payload?.items || {};
  for (const [rawKey, rawDecision] of Object.entries(sourceItems || {})) {
    const status = normalizeCurationStatus(rawDecision?.status || rawDecision?.decision);
    if (!status) continue;
    const url = rawDecision?.url || rawKey;
    const key = curationKey(url);
    if (!key) continue;
    output.items[key] = {
      url: key,
      status,
      title: truncate(rawDecision?.title, 180),
      price: normalizeListingPrice(rawDecision?.price),
      reason: truncate(rawDecision?.reason, 240),
      decidedAt: rawDecision?.decidedAt || rawDecision?.updatedAt || payload?.updatedAt || nowIso(),
      lastSeenAt: rawDecision?.lastSeenAt,
    };
  }
  output.updatedAt = payload?.updatedAt || output.updatedAt;
  return output;
}

function normalizeCurationStatus(status) {
  const value = String(status || '').toLowerCase().trim();
  if (value === 'keep' || value === 'kept') return 'keep';
  if (value === 'remove' || value === 'removed' || value === 'skip' || value === 'hide') return 'remove';
  return undefined;
}

function curationKey(listingOrUrl) {
  const rawUrl = typeof listingOrUrl === 'string' ? listingOrUrl : listingOrUrl?.url;
  if (!rawUrl) return undefined;
  return normalizeMarketplaceUrl(rawUrl);
}

function getListingDecision(listingOrUrl, curation = { items: {} }) {
  const key = curationKey(listingOrUrl);
  return key ? normalizeListingCuration(curation).items[key] : undefined;
}

function curationStatusForListing(listingOrUrl, curation = { items: {} }) {
  return getListingDecision(listingOrUrl, curation)?.status || 'undecided';
}

function isRemovedListing(listingOrUrl, curation = { items: {} }) {
  return curationStatusForListing(listingOrUrl, curation) === 'remove';
}

function isKeptListing(listingOrUrl, curation = { items: {} }) {
  return curationStatusForListing(listingOrUrl, curation) === 'keep';
}

function summarizeCuration(curation = { items: {} }) {
  return Object.values(normalizeListingCuration(curation).items).reduce((acc, item) => ({ ...acc, [item.status]: (acc[item.status] || 0) + 1, total: acc.total + 1 }), { keep: 0, remove: 0, total: 0 });
}

function curationEntries(curation = { items: {} }, status) {
  const entries = Object.values(normalizeListingCuration(curation).items).sort((a, b) => String(b.decidedAt || '').localeCompare(String(a.decidedAt || '')));
  return status ? entries.filter((entry) => entry.status === status) : entries;
}

function annotateCurationStatus(item, curation = { items: {} }, extras = {}) {
  const decision = getListingDecision(item.listing, curation);
  return {
    ...item,
    curation: {
      status: decision?.status || 'undecided',
      decidedAt: decision?.decidedAt,
      reason: decision?.reason,
      carriedForward: Boolean(extras.carriedForward),
    },
  };
}

async function mergeKeptWatchlist(scored, curation = { items: {} }) {
  const normalized = normalizeListingCuration(curation);
  const byUrl = new Map(scored.map((item) => [curationKey(item.listing), annotateCurationStatus(item, normalized)]));
  const previousScored = await readJson(path.join(DATA_DIR, 'listings.json'), []);
  for (const previous of previousScored) {
    const listing = previous?.listing || previous;
    const key = curationKey(listing);
    if (!key || byUrl.has(key) || !isKeptListing(key, normalized) || isRemovedListing(key, normalized)) continue;
    if (previous?.listing && previous?.analysis && previous?.comparable && previous?.score) byUrl.set(key, annotateCurationStatus(previous, normalized, { carriedForward: true }));
  }
  return [...byUrl.values()];
}

function applyCurationUpdate(curation, update = {}) {
  const next = normalizeListingCuration(curation);
  const key = curationKey(update.url);
  if (!key) throw new Error('A listing URL is required.');
  const status = normalizeCurationStatus(update.status);
  if (!status) {
    delete next.items[key];
    next.updatedAt = nowIso();
    return next;
  }
  const existing = next.items[key] || {};
  next.items[key] = {
    ...existing,
    url: key,
    status,
    title: truncate(update.title || existing.title, 180),
    price: normalizeListingPrice(update.price) ?? existing.price,
    reason: truncate(update.reason || existing.reason, 240),
    decidedAt: existing.decidedAt || nowIso(),
    lastSeenAt: nowIso(),
  };
  next.updatedAt = nowIso();
  return next;
}

function applyCurationBatch(curation, updates = []) {
  if (!Array.isArray(updates)) throw new Error('A decisions array is required.');
  if (updates.length > 500) throw new Error('Too many curation decisions in one request.');
  return updates.reduce((next, update) => applyCurationUpdate(next, update), curation);
}

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

async function startReviewServer() {
  await ensureRuntimeDirs();
  const server = createServer(async (request, response) => {
    try {
      await handleReviewRequest(request, response);
    } catch (error) {
      sendJson(response, 500, { ok: false, error: error.message || String(error) });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(REVIEW_PORT, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${REVIEW_PORT}/`;
  console.log(`Bike Finder review server running at ${url}`);
  console.log('Use Keep / Remove / Undo, then Submit selections to save to data/listing-curation.json. Press Ctrl+C to stop.');
  await openUrl(url);
}

async function handleReviewRequest(request, response) {
  const url = new URL(request.url || '/', `http://127.0.0.1:${REVIEW_PORT}`);
  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/reports/latest.html')) {
    try {
      sendText(response, 200, await renderReviewHtmlFromData(), 'text/html; charset=utf-8');
    } catch (dynamicError) {
      const htmlPath = path.join(REPORTS_DIR, 'latest.html');
      try {
        const html = await fs.readFile(htmlPath, 'utf8');
        sendText(response, 200, html, 'text/html; charset=utf-8');
      } catch {
        sendText(response, 404, `<h1>No report yet</h1><p>Run <code>npm run start</code>, <code>npm run demo</code>, or <code>npm run reprocess</code> first.</p><p>${escapeHtml(dynamicError.message || '')}</p>`, 'text/html; charset=utf-8');
      }
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/curation') {
    sendJson(response, 200, { ok: true, curation: await readListingCuration() });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/curation/batch') {
    const body = await readRequestJson(request);
    const decisions = Array.isArray(body) ? body : body.decisions;
    const updated = applyCurationBatch(await readListingCuration(), decisions);
    await writeListingCuration(updated);
    sendJson(response, 200, { ok: true, curation: updated, savedCount: decisions.length });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/curation') {
    const body = await readRequestJson(request);
    const updated = applyCurationUpdate(await readListingCuration(), body);
    await writeListingCuration(updated);
    sendJson(response, 200, { ok: true, curation: updated, decision: getListingDecision(body.url, updated) });
    return;
  }
  sendJson(response, 404, { ok: false, error: 'Not found' });
}

async function renderReviewHtmlFromData() {
  const rawScored = await readJson(path.join(DATA_DIR, 'listings.json'), undefined);
  if (!Array.isArray(rawScored)) throw new Error('No data/listings.json report data found.');
  const preferences = { ...defaultPreferences(), ...await readJson(PREFS_PATH, {}) };
  const curation = await readListingCuration();
  const excluded = await readJson(path.join(DATA_DIR, 'excluded-listings.json'), []);
  const activeScored = rawScored
    .filter((item) => item?.listing?.url && item?.score && item?.analysis && item?.comparable)
    .filter((item) => !isRemovedListing(item.listing, curation))
    .map((item) => annotateCurationStatus(item, curation, { carriedForward: Boolean(item.curation?.carriedForward) }));
  return renderHtmlReport(sortByBuyerPriority(activeScored), preferences, { excluded, scannedCount: activeScored.length, curation });
}

function readRequestJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        request.destroy();
        reject(new Error('Request body too large.'));
      }
    });
    request.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON request body.')); }
    });
    request.on('error', reject);
  });
}

function sendJson(response, statusCode, payload) {
  sendText(response, statusCode, `${JSON.stringify(payload, null, 2)}\n`, 'application/json; charset=utf-8');
}

function sendText(response, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  response.writeHead(statusCode, { 'content-type': contentType, 'cache-control': 'no-store' });
  response.end(text);
}

function markListingsSeen(state, listings, scores) {
  const timestamp = nowIso();
  const next = { ...state, lastRunAt: timestamp, seenListings: { ...(state.seenListings || {}) } };
  for (const listing of listings) next.seenListings[listing.url] = { url: listing.url, firstSeenAt: next.seenListings[listing.url]?.firstSeenAt || listing.discoveredAt || timestamp, lastSeenAt: timestamp, title: listing.title, price: listing.price, lastScore: scores.get(listing.url) };
  return next;
}

async function ensureRuntimeDirs() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(REPORTS_DIR, { recursive: true });
  await fs.mkdir(IMPORTS_DIR, { recursive: true });
  await fs.mkdir(BROWSER_PROFILE_DIR, { recursive: true });
}

async function readJson(filePath, fallback) {
  try { return JSON.parse(await fs.readFile(filePath, 'utf8')); } catch { return fallback; }
}
async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
function nowIso() { return new Date().toISOString(); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function normalizeWhitespace(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
function dollars(value) { return typeof value === 'number' && Number.isFinite(value) ? `$${Math.round(value).toLocaleString('en-US')}` : 'unknown'; }
function parseMoney(value) {
  const text = String(value || '').trim();
  if (!text) return undefined;
  const dollarMatch = text.match(/\$\s*([0-9][0-9,]{0,5})(?:\.\d{1,2})?(?!\d)/);
  if (dollarMatch) return Number(dollarMatch[1].replace(/,/g, ''));
  const wholeLineMatch = text.match(/^(?:USD\s*)?([0-9][0-9,]{0,5})(?:\.\d{1,2})?$/i);
  return wholeLineMatch ? Number(wholeLineMatch[1].replace(/,/g, '')) : undefined;
}
function normalizeMarketplaceUrl(url) { try { const parsed = new URL(url, 'https://www.facebook.com'); const match = parsed.pathname.match(/\/marketplace\/item\/(\d+)/i); return match ? `https://www.facebook.com/marketplace/item/${match[1]}/` : parsed.href; } catch { return String(url).trim(); } }
function truncate(value, maxLength) { if (!value) return value; return String(value).length <= maxLength ? String(value) : `${String(value).slice(0, maxLength - 1)}…`; }
function slugify(value) { return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80); }
function dedupe(items, keyFn) { const seen = new Set(); return items.filter((item) => { const key = keyFn(item); if (seen.has(key)) return false; seen.add(key); return true; }); }
function percentile(values, percentileValue) { if (!values.length) return undefined; const sorted = [...values].sort((a, b) => a - b); const index = clamp((sorted.length - 1) * percentileValue, 0, sorted.length - 1); const lower = Math.floor(index); const upper = Math.ceil(index); return lower === upper ? sorted[lower] : sorted[lower] * (1 - (index - lower)) + sorted[upper] * (index - lower); }
function tokenSet(value) { return new Set(String(value || '').toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 3 && !['bike', 'bicycle', 'road', 'used', 'sale', 'size'].includes(token))); }
function jaccard(a, b) { const left = a instanceof Set ? a : tokenSet(a); const right = b instanceof Set ? b : tokenSet(b); if (!left.size && !right.size) return 0; const intersection = [...left].filter((token) => right.has(token)).length; const union = new Set([...left, ...right]).size; return union ? intersection / union : 0; }
function extractPricesFromText(text) { return [...new Set([...String(text || '').matchAll(/\$\s*([0-9][0-9,]{1,8})(?:\.\d{1,2})?/g)].map((match) => Number(match[1].replace(/,/g, ''))).filter((price) => price >= 40 && price <= 15000))]; }
function decodeHtml(value) { return String(value).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' '); }
function escapeHtml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escapeAttr(value) { return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function escapePipes(value) { return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' '); }
function anchorFor(item, index) { return `${index + 1}-${slugify(item.listing.title || item.listing.url)}`; }
function inferCardTitle(lines, priceLine) { return lines.find((line) => line !== priceLine && line.length >= 4 && !/\b(miles away|listed|available|marketplace|seller|shipping|delivery)\b/i.test(line) && !/^\$/.test(line)); }
function findLikelyTitle(lines) { return lines.find((line) => line.length > 5 && !/^\$/.test(line) && !/^facebook$/i.test(line)); }
function extractFollowingLine(lines, header) { const index = lines.findIndex((line) => line.toLowerCase() === header.toLowerCase()); return index >= 0 ? lines[index + 1] : undefined; }
function extractSection(lines, startHeaders, stopHeaders) { const startIndex = lines.findIndex((line) => startHeaders.some((header) => line.toLowerCase() === header.toLowerCase())); if (startIndex < 0) return undefined; const section = []; for (let index = startIndex + 1; index < lines.length; index += 1) { const line = lines[index]; if (stopHeaders.some((header) => line.toLowerCase() === header.toLowerCase())) break; section.push(line); } return section.length ? section.join('\n') : undefined; }
function extractSellerName(lines) { const index = lines.findIndex((line) => /seller information|seller details/i.test(line)); return index >= 0 ? lines.slice(index + 1, index + 4).find((line) => !/joined facebook|seller|profile/i.test(line)) : undefined; }
function collectSignals(text, definitions) { return definitions.filter(([, regex]) => regex.test(text)).map(([label]) => label); }
function severityWeight(severity) { return { info: 0, low: 1, medium: 2, high: 3, severe: 4 }[severity] || 0; }
function labelForScore(score) { return score >= 88 ? 'Excellent deal candidate' : score >= 75 ? 'Strong candidate' : score >= 62 ? 'Worth considering' : score >= 45 ? 'Only if details check out' : 'Likely pass'; }
function parseCliNumberArg(name) {
  const inline = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return parseOptionalPositiveNumber(inline.slice(name.length + 1));
  const index = process.argv.indexOf(name);
  if (index >= 0) return parseOptionalPositiveNumber(process.argv[index + 1]);
  return undefined;
}
function parseOptionalPositiveNumber(value) {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
function parseLengthToInches(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return undefined;
  const feetInches = raw.match(/^(\d+)\s*(?:'|ft|feet)\s*(\d+(?:\.\d+)?)?\s*(?:"|in|inch|inches)?$/);
  if (feetInches) return Number(feetInches[1]) * 12 + (feetInches[2] ? Number(feetInches[2]) : 0);
  const cm = raw.match(/^(\d+(?:\.\d+)?)\s*cm$/);
  if (cm) return Number(cm[1]) / 2.54;
  const inches = raw.match(/^(\d+(?:\.\d+)?)\s*(?:in|inch|inches|")?$/);
  return inches ? Number(inches[1]) : undefined;
}

main().catch((error) => {
  console.error('\nBike Finder failed:');
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
