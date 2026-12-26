'use strict';

const fs = require('node:fs');
const path = require('node:path');
const WTU_CALENDAR_HISTORY = require('../data/wtu-calendar-history.json');

// Client operation IDs and visible asset families are an inventory, not proof
// that the official server activated them. Core route evidence is based on the
// pinned 4.1.12 and official 4.2.0.0/4.2.1.0 bundles, local request handlers,
// and the corresponding release-table audit. 4.2-only catalog rows stay
// reference-only until their activation and settlement contracts are verified.
const CLIENT_EVENT_OPERATIONS = Object.freeze([
  ['8682', 'Memory Flips (native event)', 'implemented', 'NewMemoryCardMsgReq uses request 8682 and state/message responses 4300/4301; Admin duration and optional item pool drive this same native handler.'],
  ['8604', 'Golden Tree (possible Solar Divine / Blazing Sun Tree match)', 'empty', 'Official 2026-11-29 client shows a Solar Divine Tree home entry and a Blazing Sun Tree panel, but their exact route association was not captured. Local C_BOTTLE_OP returns native inactive snapshots only; the release has draw prices and Golden Wand but no event reward table, activation window, or claim settlement.'],
  [18, 'Recharge Crowd Funding / Public Chairs', 'empty', 'Empty-state response; no local schedule or settlement'],
  [30, 'Foison Horn', 'unavailable', 'No local activity schedule'],
  [31, 'Golden Sheep', 'unavailable', 'No local activity schedule'],
  [38, 'Super Sign-in Card', 'unavailable', 'UI resources exist; no local schedule or claim state'],
  [122, 'Selection Gift Pack', 'empty', 'Empty-state response; no local live schedule'],
  [123, 'Shopping Blind Box', 'unavailable', 'No local event schedule or settlement'],
  [124, 'Super Group Buy', 'unavailable', 'No local event schedule or settlement'],
  [125, 'Festival Discount', 'unavailable', 'No local event schedule or settlement'],
  [126, 'Free Charge', 'unavailable', 'No active client sender or local settlement'],
  [127, 'Exchange Center', 'unavailable', 'No local event schedule or settlement'],
  [128, 'Crazy Shop', 'unavailable', 'No local event schedule or settlement'],
  [129, 'Shopping Festival', 'unavailable', 'Category/UI entry only; no active sender or local handler. Child operations 123/124/125/127/128 have separate no-schedule fallbacks'],
  [130, 'First Pay Add-on', 'unavailable', 'No active client sender or local settlement'],
  [131, 'Angel’s Blessing / Angelic Benediction', 'fallback', 'Official panel confirms three packs: $19.99 gives 2000 Balens, 2000 VIP XP, Angel Wish Ticket I x1 and a key-shaped item x2; $49.99 gives 5000 Balens, 5000 VIP XP, ticket II x1 and key-shaped item x5; $99.99 gives 10000 Balens, 10000 VIP XP, ticket III x1 and key-shaped item x10. Three blessing pools with visible reward quantities appear per tier. Exact IDs for the key and pool items, pool settlement, active dates and daily pray windows still need mapping. Route 9645/131 remains non-mutating; no paid entitlement or wish has been granted locally.'],
  [132, 'Star Wish / Nebula', 'unavailable', 'No local live schedule or reward pool'],
  [133, 'Spring Festival / Synodic Month', 'fallback', 'Named safe route; client has no sender. Overview is server-pushed (4983), with no local activation/task/reward schedule'],
  [134, 'Star-Moon Remains', 'empty', 'Empty-state response; no local claim ledger'],
  [135, 'Day Password', 'fallback', 'Typed no-mutation fallback; no event password schedule or redemption ledger'],
  [136, 'Daily First Recharge', 'fallback', 'Typed no-mutation fallback; generic recharge tables do not define this event schedule or claim ledger'],
  [137, 'Daily Sign-in', 'fallback', 'Typed no-mutation fallback; the separate Seven-day Sign-in ledger is not this event'],
  [138, 'New Moon', 'fallback', 'Typed no-mutation fallback; no event task schedule or progress ledger'],
  [139, 'Full Moon Invasion', 'fallback', 'Typed no-mutation fallback; no invasion schedule, attack settlement, or reward ledger'],
  [140, 'Crescent Moon Gift', 'fallback', 'Typed no-mutation fallback; no event gift catalog or purchase ledger'],
  [141, 'Wish Recruitment', 'partial', 'Release-backed selection, pity draws, progress rewards, shop, and free gifts are wired; the Admin calendar now gates these operations by a local activation window; sign-in/pass ops 5–10 remain safe fallbacks'],
  ['9645/156', 'Christmas Group Buy (4.2)', 'partial', 'Official 4.2 multiplexed route 156 is identified. Five release package rows are cataloged, but their Item fields are empty and no local activation window or purchase settlement exists.'],
  ['9645/157', 'Christmas Group Consume (4.2)', 'fallback', 'Official 4.2 multiplexed route 157 is identified. The legacy eight-row t_s_christask file is not loaded by the 4.2 client and does not define this route’s team score, rewards, window, or settlement ledger.'],
  ['9645/159', 'Bloodfang World Boss Warm-up (4.2)', 'partial', 'Release config specifies a 180-second warm-up, Boss-level trigger 15, and a 5,000,000 Gold reward cap. Local World Boss records personal damage/attempts but has no shared warm-up reward settlement.'],
  ['9645/160', 'Star Chess (4.2)', 'partial', 'Release config specifies 60 board spaces, 12 event spaces, and a 15-second choice timer; item templates define Normal Dice 2200020, Directed Dice 2200021, and Star Chess Avatar Frame 2230504. No event prize-pool rows, activation window, or claim ledger are configured locally.'],
  [142, 'Arcane Feast', 'partial', 'Native route 142 now serves the Admin-scheduled event with nine recipes, quest/recipe progress toward the nine-step chest track, claim-once milestone/task rewards, and one-for-one ingredient offers. The client derives chest progress from recipeList.length; completed quests are encoded as non-recipe sentinel IDs so recipe cards remain accurate. Screenshot-backed milestones include Picante Brilho Dourado at 5, Milky Wheat Soul at 7, and Starlit Moon Title Card at 9. Login, devotion, exchange, and Balens-spend progress are wired; multiplayer-dungeon and Cloud City duel task counters plus some recipe/task reward values remain unresolved.'],
  [143, 'Arcane Corridor', 'empty', 'Empty-state response; no local event schedule'],
  [144, 'Server Subscribe', 'unavailable', 'No local live schedule or subscription provider'],
  [145, 'Server Gathering', 'unavailable', 'No local live schedule or gathering state'],
  [146, 'Charm', 'unavailable', 'No local event schedule'],
  [147, 'Phantom Color / Colorful Wonderland', 'fallback', 'Empty-state draw route; no local activation window/pool. Separate Crisis Collection (9079) now reports local fashion/mount ownership progress, but claims stay disabled without an event window and exact-once ledger'],
  [148, 'Recharge Rank', 'empty', 'Empty-state response; no local ranking/settlement service'],
  [149, 'Treasure Gachapon / Secret Gashapon', 'empty', 'This is the native Gachapon home-icon flow: op 0 receives empty template/player state (866/867); draw/progress/exchange operations 1–5 receive the no-mutation unavailable fallback because no local event window, pool, or claim ledger is configured. Official 4.2 observations on 2026-11-24 and 2026-11-26 showed one/five-draw controls and cumulative milestones; the 2026-11-26 event had ended, and its public prize-pool disclosure exposed match-result rates and some bonus-pool percentages. No active schedule or complete authoritative event pool/settlement was verified'],
  [150, 'Recall / Regress', 'empty', 'Official 4.2 has 194 task rows and 23 sign-in/pass reward rows, but local state lacks the server-owned eligible-player cohort, active window, shop/roulette offers, progress ledger, and paid-pass settlement; keep claims disabled'],
  [151, 'Element Shine', 'empty', 'Uses the native Star-Moon request/state family; empty bootstrap only, no local event schedule or claim ledger'],
  ['9025', 'Sky Relic / Sky Treasure draw', 'partial', 'Temporary seven-day local test window serves the 4.2.1 draw pools, voucher draws, free draw, pity counter, bag settlement, records, and local draw-count ranking score. Official free cadence and score-per-draw conversion are not verified; permanent roster rules and event-end rank mail remain pending.'],
  ['9026', 'Sky Relic / Sky Treasure records', 'partial', 'Temporary local test records are saved per character and shown in self/server tabs; the test window is not a permanent roster activation.'],
  ['9027', 'Sky Relic / Sky Treasure relic exchange', 'partial', 'Temporary local exchange uses the captured 31 offers, voucher costs, and displayed limits with per-character counters. Official bind flags and counter semantics remain unverified; permanent roster rules are pending.'],
  ['9030', 'Sky Relic / Sky Treasure ranking snapshot', 'partial', 'Temporary local round/total snapshots rank characters by the local one-point-per-draw test score. Official score conversion and end-of-event rank reward settlement are not enabled.'],
  ['9031', 'Sky Relic / Sky Treasure ranking history', 'partial', 'Returns this realm’s active-round standings and completed local-round history; total history is added when the event ends. Awaiting live-client confirmation.'],
  [200, 'Charge Lottery', 'empty', 'Empty-state response; no local draw ledger'],
  [201, 'Lucky Blind Box', 'empty', 'Route 201 now returns native inactive state/history responses 434/435; draws remain disabled without a local event window, point source, odds, reward pool, or claim ledger'],
  [202, 'Super Gift Group', 'empty', 'Route 202 now returns native inactive offer state 445 and rejects buys without a local schedule/payment provider; no offers, purchase, or rewards are fabricated'],
  ['9503', 'Recover the Resources (legacy)', 'fallback', 'Native C_RECOVER request; t_s_recover has 7 templates, but missed-activity eligibility, resource balances, and an exact-once recovery ledger are not persisted locally'],
  ['9032', 'Recover the Resources', 'fallback', 'Native C_NEW_RECOVER_REQ request; t_s_recover has 7 templates, but missed-activity eligibility, resource balances, and an exact-once recovery ledger are not persisted locally'],
].map(([routeId, name, status, coverage]) => Object.freeze({
  routeId, name, status, coverage,
  transport: new Set(['8604', '8682', '9025', '9026', '9027', '9030', '9031', '9032', '9503'])
    .has(String(routeId)) ? 'native' : 'multiplexed',
})));

const CLIENT_EVENT_ASSET_FAMILIES = Object.freeze([
  ['Funny / Hot Events', 52, 't_s_activitygiftpackage: 209 official 4.2 release package rows (155 in 4.1.12); local feed/claim path. New issue 301–303 rows are cataloged as references and are not assigned guessed activation dates'],
  ['Official Hot Events panel (2026-11-29)', 11, 'The official 4.2 panel listed Arcane Feast, Angel’s Blessing, Recharge Gift Pack, Special Exchange-II, Light Up Wartune, Stamina Consumption, Solo Arena, Defeat Riotous Sylph Elite, Dragon Tattoo Upgrade, Clothing Devour, and Black Gold Quill Pen. The local Admin roster schedules these names. Arcane Feast now enumerates all nine mold/ingredient pairings and previews matched food before discovery. Recharge Gift Pack uses native Rebate state (4461/4463) and counts actual credited Balens; rewardless claims remain disabled. Angel’s Blessing and Light Up Wartune remain preview-only pending verified local payment/reward/action contracts. Seven other entries retain their captured package/progress settlement. Client confirmation is still pending.'],
  ['Official Hot Events panel (2026-12-06)', 11, 'Live official 4.2.1.0 sidebar scan: Arcane Feast; Special Exchange 12/04; Devotion 12/03; MP Arena 12/03; The Spire 12/03; Honor Level 12/03; Jewel Upgrade 12/03; Total Recharge Days 12/03; Fluffy Snowball 12/03; Special Exchange-I 12/03; Sylph Pact Exchange 12/03. Existing history has Multiplayer Arena for the MP Arena label and reference rows for the other named activities; these historical names do not establish active local schedules or event-specific settlement. Fluffy Snowball has no exact local/history entry; Snowball Exchange is not assumed to be the same event.'],
  ['Sky Relic / Sky Treasure', 27, 'Official 4.2.1.0 language maps TopToolBar.SkyTreasure to “Sky Relic”. The embedded official client and screenshots expose the 31-offer Relic Exchange catalog, current round/total ranking thresholds, and end-of-event email rules. A temporary seven-day local test window now serves captured draw pools, per-character vouchers/pity/records/exchange counts, and local ranking snapshots; the permanent event roster is deferred until official score conversion and full rank mail tiers are mapped. This is distinct from Sky Lottery and Sky Trial requests 8636/8559.'],
  ['Fluffy Snowball (official event reference, 2026-12-06)', 0, 'Seen in the live Hot Events sidebar as “Fluffy Snowball 12/03”. No exact local event route or historical row was found; the single Snowball Exchange historical entry is not treated as an alias. Queued to map its client operation, schedule, rewards, and claim state.'],
  ['Solar Divine Tree / Blazing Sun Tree', 17, 'Official 2026-11-29 client showed a Solar Divine Tree home entry and a Blazing Sun Tree panel with Treasure Preview, Tree of Ancients Ascension, win records, and paid draw controls. Their exact route association was not captured. Bundled GoldenTree FUI/atlas art and local native route 8604 exist, but the local release has no authoritative event reward table or activation/settlement state.'],
  ['Synodic Month / Water Music', 3, '1 FUI package and 2 atlases; server-pushed overview (4983); no dedicated release schedule/task/reward tables; child operations use typed safe fallbacks'],
  ['Colorful Wonderland', 45, 't_s_crisiscollect: 37 release rows are cataloged (8 clothing sets, 9 mount sets, 20 milestones); all 53 required clothing/mount pieces resolve to bundled templates and icon art, and every positive item reward resolves to a bundled template (Balens use pseudo-item -400). Added sets include Lake Ink Feather Casket, Three Ghost Clouds, Twin Heron Casket, Triple Crown Wolf King Chest, Ice-Snow Festival, Iris Festival, Dark Angel’s Love, and Fallen Light Angel. No referenced collection piece or reward is missing from local 4.1.12. Route 9079 now reflects Fashion Book ownership, available fashion/mount cards, and activated mounts; claims remain disabled until Phantom Color scheduling and an exact-once ledger are connected'],
  ['Treasure Gachapon / Secret Gashapon', 3, 'Native route 149 powers the Gachapon home icon and Secret Gashapon UI. Gachapon FUI + 2 atlases and release templates for Ticket (2200006), Ancient Dragon Scale (2200007), Imperial Dragon, Waterstrider Beast, and Forest Guardian rewards are bundled; server has only the empty 866/867 bootstrap because no verified event window, draw pool, or settlement ledger is configured. Official live 4.2 UI observed 2026-11-26: event had ended; panel showed Dragon Scale Shop, Probability Disclosure, Draw Record, 1/5 draws, two token currencies, and cumulative milestones at 100/300/500/800/1200. The disclosure exposed match-result rates and bonus-pool item percentages, but no active event pool or schedule source was verified; do not turn the expired UI into an enabled local draw schedule'],
  ['Daily Recharge', 2, 'Monthly release window (days 1–14); three thresholds, 42 normal/continuous awards, local purchase tracking and claim-once settlement; no admin schedule/reward override'],
  ['Wish Recruitment', 15, 'Release-backed selection, pity draws, progress rewards, shop and free gifts are gated by the Admin calendar; no second reward pool is added; sign-in/pass ops 5–10 remain disabled'],
  ['Shopping Festival', 15, 'Client category is server-active-type gated; route 129 has no sender, and child routes 123/124/125/127/128 lack local event schedules and settlement'],
  ['Plane Crisis', 6, 't_s_crisisevent: 7 and t_s_crisismap: 85; route 9077 lacks local room/battle settlement'],
  ['Active Countdown', 3, 'Client expects a server-pushed start/end window and state; no local producer, release schedule, or reward handler'],
  ['Season Activity', 3, 't_s_season: 42 dated release rows across Seasons 1–3 in official 4.2 (26 across Seasons 1–2 in 4.1.12); pass/task/reward/shop handlers are wired, and Admin lists every window without overriding release-owned schedules'],
  ['New Server Events', 4, 'Official client contract is wired: SevenLogin uses Open Server mainType 2, event type 131, request 8586 package status/claim, response 4496, and state response 499; its 14 release rewards persist per-character across two phases. Seven-day sign-in, 7-Day Goal tasks/rewards, and gift packages remain separate.'],
  ['New Server SevenLogin', 2, 't_s_sevendaylogin: native type-131 Open Server event, two seven-day phases, 8586 package claims, per-character awardRecord, response 499; Gold, Bound Balens, bag items, and mail overflow settle from release rewards.'],
  ['7-Day Sign-in (Benefits check-in)', 2, 't_s_sevensignin: 7 release reward rows; separate from the New Server SevenLogin phased event; local per-character claims'],
  ['7-Day Goal / Seven Target', 3, 't_s_seventarget (80 rows) / t_s_seventreasure (7 rows): local progression and claims; official 4.2 rows match; year-one startup entry begins Day 1 and preserves personal level-15 unlock'],
  ['Super Sign-in', 2, 'UI assets; distinct multiplexed route 38 has no local schedule'],
  ['Carnival', 16, 't_s_carnivaldailychallenge: 5, luckdraw: 47, pointexchange: 38; request 9019 lacks a live schedule/claim ledger'],
]);

const EVENT_UI_PACKAGE_PATTERN = /activity|campaign|carnival|chargerank|confusedtower|dailyrecharge|gachapon|goldenroad|goldensheep|goldentree|guard|guildmaze|login|patrol|petcampaign|planecrisis|pvecampaign|qqgift|seasonactivity|seasonpass|servicelaunchingevent|sevenlogin|seventarget|sharegift|shoppingfestival|singlepass|skytreasure|skytrial|stargazing|supersignin|timegift|treasuremap|wishrecruit|wonderland|worldboss|worldmap/i;

function discoverEventUiPackages() {
  const directory = path.resolve(__dirname, '../../res/release/UI');
  let files = [];
  try { files = fs.readdirSync(directory); } catch { return []; }
  const packageNames = [...new Set(files.filter((name) => name.toLowerCase().endsWith('.fui'))
    .map((name) => name.replace(/\.fui$/i, '').replace(/-[a-f0-9]{8,}$/i, '')))]
    .filter((name) => EVENT_UI_PACKAGE_PATTERN.test(name));
  return packageNames.map((name) => {
    const related = files.filter((file) => file === `${name}.fui`
      || file.startsWith(`${name}_`) || file.startsWith(`${name}-`));
    return {
      name,
      packageFiles: related.filter((file) => file.toLowerCase().endsWith('.fui')).length,
      assetFiles: related.length,
      atlasFiles: related.filter((file) => /_atlas/i.test(file)).length,
      evidence: 'Bundled client UI package and associated release art files; not proof of local event activation.',
    };
  }).sort((left, right) => left.name.localeCompare(right.name));
}

function calendarHistoryKey(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '').replace(/exchange$/, '');
}

function buildCalendarHistoryCatalog() {
  const byKey = new Map();
  for (const entry of WTU_CALENDAR_HISTORY.events || []) {
    const name = String(entry.name || '').trim();
    const key = calendarHistoryKey(name);
    if (!name || !key) continue;
    byKey.set(key, {
      name,
      occurrencesSince2024_03_07: Number(entry.occurrencesSince2024_03_07) || 0,
      observedStarts: [],
    });
  }
  for (const instance of WTU_CALENDAR_HISTORY.datedInstances || []) {
    const name = String(instance.name || '').trim();
    const key = calendarHistoryKey(name);
    if (!name || !key) continue;
    if (!byKey.has(key)) byKey.set(key, { name, occurrencesSince2024_03_07: null, observedStarts: [] });
    const event = byKey.get(key);
    const startDate = String(instance.startDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && !event.observedStarts.includes(startDate)) {
      event.observedStarts.push(startDate);
    }
  }
  return [...byKey.values()].map((entry) => Object.freeze({
    ...entry,
    observedStarts: Object.freeze(entry.observedStarts.sort()),
    status: 'historical-reference-only',
  })).sort((left, right) => left.name.localeCompare(right.name));
}

function buildClientEventInventory() {
  const uiPackages = discoverEventUiPackages();
  const calendarHistory = buildCalendarHistoryCatalog();
  return {
    operations: CLIENT_EVENT_OPERATIONS,
    assetFamilies: CLIENT_EVENT_ASSET_FAMILIES.map(([name, assetFiles, releaseCoverage]) => ({
      name, assetFiles, releaseCoverage,
    })),
    uiPackages,
    calendarHistory: {
      source: WTU_CALENDAR_HISTORY.source,
      eventListSource: WTU_CALENDAR_HISTORY.eventListSource,
      capturedAt: WTU_CALENDAR_HISTORY.capturedAt,
      eventListCapturedAt: WTU_CALENDAR_HISTORY.eventListCapturedAt,
      coverageFrom: WTU_CALENDAR_HISTORY.coverageFrom,
      coverageNote: WTU_CALENDAR_HISTORY.coverageNote,
      eventListCoverage: WTU_CALENDAR_HISTORY.eventListCoverage,
      activationPolicy: WTU_CALENDAR_HISTORY.activationPolicy,
      events: calendarHistory,
    },
    totals: {
      clientOperationRoutes: CLIENT_EVENT_OPERATIONS.length,
      multiplexedEventRoutes: CLIENT_EVENT_OPERATIONS.filter((entry) => entry.transport === 'multiplexed').length,
      nativeEventRoutes: CLIENT_EVENT_OPERATIONS.filter((entry) => entry.transport === 'native').length,
      locallyImplementedRoutes: CLIENT_EVENT_OPERATIONS.filter((entry) => entry.status === 'implemented').length,
      partiallyImplementedRoutes: CLIENT_EVENT_OPERATIONS.filter((entry) => entry.status === 'partial').length,
      clientAssetFamilies: CLIENT_EVENT_ASSET_FAMILIES.length,
      assetFiles: CLIENT_EVENT_ASSET_FAMILIES.reduce((total, [, count]) => total + count, 0),
      clientUiPackages: uiPackages.length,
      clientUiPackageFiles: uiPackages.reduce((total, entry) => total + entry.assetFiles, 0),
      historicalCalendarNames: (WTU_CALENDAR_HISTORY.events || []).length,
      datedEventReferences: (WTU_CALENDAR_HISTORY.datedInstances || []).length,
      mergedCalendarReferences: calendarHistory.length,
    },
  };
}

module.exports = { buildClientEventInventory, buildCalendarHistoryCatalog, discoverEventUiPackages };
