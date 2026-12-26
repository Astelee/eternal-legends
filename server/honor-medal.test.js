'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  honorMedalBonuses,
  performHonorMedalOperation,
} = require('./honor-medal');

const itemTemplates = new Map([
  [30100001, { TemplateId: 30100001, MasterType: 1, SonType: 1302, NeedGrades: 1 }],
  [30100012, { TemplateId: 30100012, MasterType: 1, SonType: 1301, NeedGrades: 1 }],
  [208093, { TemplateId: 208093, MasterType: 2, SonType: 208 }],
  [208090, { TemplateId: 208090, MasterType: 2, SonType: 208 }],
]);

function makeAccount(inventory = [], extra = {}) {
  return {
    userId: 42,
    grade: 80,
    gameState: { gold: 2000000, inventory, ...extra },
  };
}

function equippedMedal(overrides = {}) {
  return {
    id: 1,
    templateId: 30100001,
    count: 1,
    bagType: 4,
    objectId: 42,
    pos: 14,
    medalLv: 0,
    validDate: 10080,
    beginDate: '2026-10-27 12:00:00',
    ...overrides,
  };
}

const upgradeRows = [
  { MedalId: 30100001, MedalLv: 0, Consume: 1000000, Item: '208093,4', Attr: '23,895|24,100|25,100' },
  { MedalId: 30100001, MedalLv: 1, Consume: 0, Item: '', Attr: '23,2275|24,200|25,200' },
];

test('Honor insignia upgrade consumes configured Gold/materials and advances medalLv atomically', () => {
  const account = makeAccount([
    equippedMedal(),
    { id: 2, templateId: 208093, count: 3, bagType: 1, objectId: 0, pos: 0 },
    { id: 3, templateId: 208093, count: 2, bagType: 1, objectId: 0, pos: 1 },
  ]);
  const result = performHonorMedalOperation(account, { op: 1 }, {
    itemTemplates,
    medalRows: upgradeRows,
    now: Date.parse('2026-10-29T12:00:00'),
  });

  assert.equal(result.ok, true);
  assert.equal(result.goldSpent, 1000000);
  assert.equal(result.medalLv, 1);
  assert.equal(result.gameState.gold, 1000000);
  assert.equal(result.gameState.inventory.find((entry) => entry.bagType === 4).medalLv, 1);
  assert.equal(result.gameState.inventory.some((entry) => entry.id === 2), false);
  assert.equal(result.gameState.inventory.find((entry) => entry.id === 3).count, 1);
  assert.equal(account.gameState.gold, 2000000, 'the input account remains unchanged before commit');
});

test('Honor insignia upgrade rejects missing resources or a maxed medal without spending', () => {
  const missing = makeAccount([equippedMedal()]);
  const result = performHonorMedalOperation(missing, { op: 1 }, {
    itemTemplates,
    medalRows: upgradeRows,
    now: Date.now(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'required-item-missing');
  assert.equal(missing.gameState.gold, 2000000);

  const maxed = makeAccount([
    equippedMedal({ medalLv: 1 }),
    { id: 2, templateId: 208093, count: 10, bagType: 1, objectId: 0, pos: 0 },
  ]);
  const maxResult = performHonorMedalOperation(maxed, { op: 1 }, {
    itemTemplates,
    medalRows: upgradeRows,
    now: Date.now(),
  });
  assert.equal(maxResult.ok, false);
  assert.equal(maxResult.reason, 'medal-already-maxed');
  assert.equal(maxed.gameState.inventory[0].medalLv, 1);
  assert.equal(maxed.gameState.gold, 2000000);
});

test('Honor insignia extension charges per selected day and extends from the later of now or expiry', () => {
  const now = Date.parse('2026-10-29T12:00:00');
  const account = makeAccount([
    equippedMedal({ beginDate: '2026-10-27 12:00:00', validDate: 10080 }),
    { id: 2, templateId: 208090, count: 600, bagType: 1, objectId: 0, pos: 0 },
  ]);
  const result = performHonorMedalOperation(account, { op: 2, delayDays: 2 }, {
    itemTemplates,
    medalRows: upgradeRows,
    timeCost: '208090,300',
    extensionDays: 1,
    now,
  });

  assert.equal(result.ok, true);
  assert.equal(result.delayDays, 2);
  assert.equal(result.gameState.inventory.find((entry) => entry.bagType === 4).validDate, 10080);
  assert.equal(result.gameState.inventory.find((entry) => entry.id === 2), undefined);
  assert.equal(account.gameState.inventory[1].count, 600);
});

test('Honor medal bonuses use the configured equipped insignia rank and ignore bag or expired items', () => {
  const now = Date.parse('2026-10-29T12:00:00');
  const rows = [
    ...upgradeRows,
    { MedalId: 30100012, MedalLv: 0, Attr: '24,50|25,50' },
  ];
  const account = makeAccount([
    equippedMedal({ medalLv: 1, beginDate: '2026-10-27 12:00:00', validDate: 10080 }),
    { id: 2, templateId: 30100012, count: 1, bagType: 4, objectId: 42, pos: 13, medalLv: 0 },
    { id: 3, templateId: 30100001, count: 1, bagType: 1, objectId: 0, pos: 0, medalLv: 1 },
    equippedMedal({ id: 4, pos: 15, medalLv: 0, beginDate: '2026-10-20 12:00:00', validDate: 60 }),
  ]);
  assert.deepEqual(honorMedalBonuses(account, rows, itemTemplates, now), {
    DefensePenetration: 2275,
    CriticalResistance: 250,
    ParryPenetration: 250,
  });
});
