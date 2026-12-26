'use strict';

// 4.2 official Hot Events references and reward contracts observed in
// decrypted 4475/4476 packets. Where the source only showed a panel or paid
// flow, keep it display-only until its settlement contract is known.
const OFFICIAL_EVENT_REFERENCES = Object.freeze([
  ['solar-divine-tree', 'Solar Divine Tree / Blazing Sun Tree', 'Official tree observations; possible GoldenTree UI / C_BOTTLE_OP (8604) match',
    'The official session showed a Solar Divine Tree home entry and a Blazing Sun Tree panel with Treasure Preview, Tree of Ancients Ascension, win records, and draw controls. Their exact route association was not captured. Local Golden Tree data has Bottle_Price and Golden Wand, but no authoritative prize table, activation window, or claim settlement.'],
  ['arcane-feast', 'Arcane Feast', 'Official Hot Events panel; multiplexed route 142',
    'Local route 142 sends the native recipe, task, and progress models; recipes enumerate all nine pairings across three molds and three ingredients, and progress/task claims and one-for-one ingredient offers settle per character. Four pairings, the recipe-board ordering, and 5/7/9 chest rewards are screenshot-backed; the remaining pairings follow the release food-template matrix.'],
  ['angels-blessing', "Angel’s Blessing / Angelic Benediction", 'Official Hot Events panel; client route 9645/131 (AngelBlessingOpReq)',
    'Official panel confirms paid Balens tiers and wish draws, but local payment entitlements, wish pools, and settlement are not available.'],
  ['recharge-gift-pack', 'Recharge Gift Pack', 'Official Hot Events panel, 2026-11-29',
    'Native 4.2 Rebate responses 4461/4463 advertise the Admin-scheduled event, eight cumulative Balens thresholds, and Balens actually credited by successful local recharge products during the configured cycle. Request 8574 refreshes that state. The release has no event-specific reward rows, so milestone claims remain safely rejected until rewards are configured.'],
  ['special-exchange-ii', 'Special Exchange II', 'Official Hot Events panel, 2026-11-29',
    'Captured 4.2 offer exchanges 25 Black Gold Quill Pens for 10 item 208022, up to 2 times. Each claim consumes its listed token.'],
  ['light-up-wartune', 'Light Up Wartune', 'Official Hot Events panel, 2026-11-29',
    'Reach level 1–160 during the event to claim this reward once.'],
  ['stamina-consumption', 'Stamina Consumption', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Official type 505 thresholds are 150/300/450 stamina spent. Local stamina spending updates the same event counter.'],
  ['solo-arena', 'Solo Arena · Hot Event', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Official type 26 thresholds are 3/5/8 completed Solo Arena challenges. Local completed challenges advance the event counter.'],
  ['defeat-riotous-sylph-elite', 'Defeat Riotous Sylph Elite', 'Official Hot Events sidebar, full scan 2026-11-29',
    'The shipped client identifies this counter as PETLAND_KILL_SENIOR (194). Local victories against MasterType 1003 Sylph Atoll senior encounters advance it.'],
  ['dragon-tattoo-upgrade', 'Dragon Tattoo Upgrade', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Official type 509 thresholds are 20/50/100/200 successful tattoo upgrades. Local successful normal and advanced tattoo upgrades advance it.'],
  ['clothing-devour', 'Clothing Devour', 'Official Hot Events sidebar, full scan 2026-11-29',
    'The shipped client identifies type 501 as FASHION_SWALLOW. Local devour progress uses the successful fashion EXP granted by the operation.'],
  ['black-gold-quill-pen', 'Black Gold Quill Pen', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Captured type-10 exchange offers use item 2126907 as their cost and the second listed item as the reward. Local claims verify and consume the cost item.'],
]);

function taskPackage(id, threshold, rewards) {
  return Object.freeze({
    id, threshold,
    condition: Object.freeze({ id: 0, value: 0, bak: 0, bak2: 0, bak3: 0, bak4: 0 }),
    rewards: Object.freeze(rewards.map(([itemId, count]) => Object.freeze({ itemId, count, isBind: true }))),
    limit: 1,
  });
}
function progressPackage(id, conditionId, threshold, rewards) {
  return Object.freeze({
    ...taskPackage(id, threshold, rewards),
    condition: Object.freeze({ id: conditionId, value: threshold, bak: 0, bak2: 0, bak3: 0, bak4: 0 }),
  });
}
function exchangePackage(id, costItemId, costCount, purchaseLimit, rewardItemId, rewardCount) {
  return Object.freeze({
    id, threshold: 0, costItemId, costCount, limit: purchaseLimit,
    condition: Object.freeze({ id: 11, value: costCount, bak: costItemId, bak2: purchaseLimit, bak3: 0, bak4: 0 }),
    offerItems: Object.freeze([Object.freeze({ itemId: costItemId, count: costCount, isBind: true }), Object.freeze({ itemId: rewardItemId, count: rewardCount, isBind: true })]),
    rewards: Object.freeze([Object.freeze({ itemId: rewardItemId, count: rewardCount, isBind: true })]),
  });
}
const OFFICIAL_HOT_EVENT_RULES = Object.freeze({
  'arcane-feast': Object.freeze({ nativePanelOnly: true }),
  'recharge-gift-pack': Object.freeze({
    activeType: 99999, progressKey: 'recharge-balens',
    packages: Object.freeze([
      progressPackage('recharge-099', 99999, 100, []),
      progressPackage('recharge-199', 99999, 200, []),
      progressPackage('recharge-499', 99999, 500, []),
      progressPackage('recharge-999', 99999, 1000, []),
      progressPackage('recharge-1999', 99999, 2000, []),
      progressPackage('recharge-2999', 99999, 3000, []),
      progressPackage('recharge-4999', 99999, 5000, []),
      progressPackage('recharge-9999', 99999, 10000, []),
    ]),
  }),
  'stamina-consumption': Object.freeze({
    activeType: 505, progressKey: 'stamina-spent',
    packages: Object.freeze([
      progressPackage('stamina-150', 505, 150, [[2126907, 1], [-100, 150000], [4020003, 1], [208101, 200]]),
      progressPackage('stamina-300', 505, 300, [[2126907, 1], [-100, 250000], [3020010, 2], [208101, 300]]),
      progressPackage('stamina-450', 505, 450, [[2126906, 1], [208009, 10], [2125147, 2], [208101, 500]]),
    ]),
  }),
  'solo-arena': Object.freeze({
    activeType: 26, progressKey: 'solo-arena-challenges',
    packages: Object.freeze([
      progressPackage('solo-arena-3', 26, 3, [[2126907, 1], [-100, 250000], [2127004, 1], [208101, 200]]),
      progressPackage('solo-arena-5', 26, 5, [[2126907, 1], [208009, 10], [208052, 1], [208101, 300]]),
      progressPackage('solo-arena-8', 26, 8, [[2126907, 1], [-100, 350000], [2126219, 1], [208101, 500]]),
    ]),
  }),
  'defeat-riotous-sylph-elite': Object.freeze({
    activeType: 194, progressKey: 'sylph-atoll-senior-wins',
    packages: Object.freeze([
      progressPackage('sylph-elite-1', 194, 1, [[2126907, 1], [208001, 5], [2271001, 10], [208101, 200]]),
      progressPackage('sylph-elite-3', 194, 3, [[2126907, 1], [-100, 250000], [208017, 2], [208101, 300]]),
      progressPackage('sylph-elite-5', 194, 5, [[2126906, 1], [-100, 350000], [208052, 1], [208101, 500]]),
    ]),
  }),
  'dragon-tattoo-upgrade': Object.freeze({
    activeType: 509, progressKey: 'dragon-tattoo-upgrades',
    packages: Object.freeze([
      progressPackage('tattoo-20', 509, 20, [[2126907, 2], [-100, 150000]]),
      progressPackage('tattoo-50', 509, 50, [[2126907, 3], [-100, 200000], [2125057, 15]]),
      progressPackage('tattoo-100', 509, 100, [[2126907, 4], [-100, 250000], [208020, 1]]),
      progressPackage('tattoo-200', 509, 200, [[2126907, 6], [-100, 400000], [2032201, 1]]),
    ]),
  }),
  'clothing-devour': Object.freeze({
    activeType: 501, progressKey: 'clothing-devour-exp',
    packages: Object.freeze([
      progressPackage('devour-500', 501, 500, [[2126907, 3], [-100, 150000]]),
      progressPackage('devour-1500', 501, 1500, [[2126907, 4], [-100, 200000], [2131181, 1]]),
      progressPackage('devour-2500', 501, 2500, [[2126907, 5], [-100, 250000], [2131181, 1]]),
      progressPackage('devour-4000', 501, 4000, [[2126907, 6], [-100, 400000], [2126203, 10]]),
    ]),
  }),
  'special-exchange-ii': Object.freeze({
    activeType: 10, packages: Object.freeze([
      exchangePackage('special-exchange-ii-1', 2126907, 25, 2, 208022, 10),
    ]),
  }),
  'black-gold-quill-pen': Object.freeze({
    activeType: 10, exchangeCurrencyId: 2126907, packages: Object.freeze([
      exchangePackage('quill-01', 2126907, 150, 2, 2125073, 1),
      exchangePackage('quill-02', 2126907, 65, 2, 2125062, 1),
      exchangePackage('quill-03', 2126907, 27, 50, 2273201, 1),
      exchangePackage('quill-04', 2126907, 15, 50, 9020001, 75),
      exchangePackage('quill-05', 2126907, 15, 15, 9020002, 6),
      exchangePackage('quill-06', 2126907, 150, 5, 2125087, 20),
      exchangePackage('quill-07', 2126907, 45, 10, 208020, 1),
      exchangePackage('quill-08', 2126907, 20, 80, 208024, 20),
      exchangePackage('quill-09', 2126907, 10, 60, 4010001, 1),
      exchangePackage('quill-10', 2126907, 20, 5, 2060031, 1),
      exchangePackage('quill-11', 2126907, 5, 20, 2030102, 1),
      exchangePackage('quill-12', 2126907, 36, 30, 2131140, 1),
      exchangePackage('quill-13', 2126907, 1, 150, 208027, 1),
      exchangePackage('quill-14', 2126907, 10, 60, 208014, 100),
      exchangePackage('quill-15', 2126907, 1, 0, 2030101, 50),
    ]),
  }),
  'light-up-wartune': Object.freeze({
    activeType: 45,
    minGrade: 1,
    maxGrade: 160,
    activeDetail: 'Reach level 1–160 during the event to claim this reward once.',
    conditionDetail: 'Available once per character while level 1–160 during the event.',
    packages: Object.freeze([
      Object.freeze({ id: 'light-up-level-reward', limit: 1,
        condition: Object.freeze({ id: 45, value: 1, bak: 160, bak2: 0, bak3: 0, bak4: 0 }),
        rewards: Object.freeze([[2125100, 1], [2125062, 1], [2030503, 1], [2030102, 3], [2125090, 3], [2060014, 1], [2124070, 1]]
          .map(([itemId, count]) => Object.freeze({ itemId, count, isBind: true }))) }),
    ]),
  }),
});

const OFFICIAL_HOT_EVENTS = Object.freeze(OFFICIAL_EVENT_REFERENCES
  .filter((entry) => entry[0] !== 'solar-divine-tree')
  .map((entry) => Object.freeze({
    id: entry[0], name: entry[1],
    ...(OFFICIAL_HOT_EVENT_RULES[entry[0]] || {}),
  })));

const officialHotEventSourceId = (id) => 'local-hot-official-' + String(id || '');
const officialHotEventIds = new Set(OFFICIAL_HOT_EVENTS.map((event) => officialHotEventSourceId(event.id)));

module.exports = {
  OFFICIAL_EVENT_REFERENCES,
  OFFICIAL_HOT_EVENTS,
  OFFICIAL_HOT_EVENT_RULES,
  officialHotEventSourceId,
  officialHotEventIds,
};
