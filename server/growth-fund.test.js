'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyGrowthFundRequest,
  growthFundState,
  normalizeGrowthFundClaims,
} = require('./growth-fund');

function loadTable(name) {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`));
  assert.ok(filename, `bundled table ${name} exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const growthFundRows = loadTable('t_s_growthfund');
const itemTemplates = new Map(loadTable('t_s_itemtemplate').map((row) => [Number(row.TemplateId), row]));
const vipGradeThresholds = [
  { Types: 4, Grades: 0, Data: 0 },
  { Types: 4, Grades: 1, Data: 60 },
  { Types: 4, Grades: 2, Data: 120 },
];

function account(overrides = {}) {
  return {
    userId: 7,
    nickName: 'FundTest',
    grade: 10,
    gameState: { gold: 10, balens: 125, boundBalens: 0, inventory: [] },
    ...overrides,
  };
}

function apply(player, op, giftId, overrides = {}) {
  return applyGrowthFundRequest(player, { op, giftId }, {
    rows: growthFundRows,
    itemTemplates,
    bagCapacity: 100,
    vipGradeThresholds,
    now: Date.UTC(2026, 9, 28),
    ...overrides,
  });
}

test('growth-fund state normalizes persisted ID arrays', () => {
  assert.deepEqual(normalizeGrowthFundClaims({
    buyIds: [3, '2', 3, -1], receiveIds: [7, 1.8, 7],
  }), { buyIds: [2, 3], receiveIds: [1, 7] });
  assert.deepEqual(growthFundState(account()), { buyIds: [], receiveIds: [] });
});

test('level gift info returns local persisted purchase and claim state', () => {
  const player = account({ gameState: {
    growthFundClaims: { buyIds: [9], receiveIds: [1] },
  } });
  assert.deepEqual(apply(player, 0, 0), {
    ok: true, reason: 'info', changed: false, buyIds: [9], receiveIds: [1],
  });
});

test('free growth claim grants configured items and currencies once', () => {
  const player = account();
  const result = apply(player, 2, 1);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.receiveIds, [1]);
  assert.equal(player.gameState.gold, 1000010);
  assert.equal(player.gameState.boundBalens, 200);
  assert.equal(player.gameState.balens, 125);
  for (const templateId of [2060014, 208056]) {
    assert.ok(player.gameState.inventory.some((item) => Number(item.templateId) === templateId));
  }
  const before = JSON.stringify(player.gameState);
  const duplicate = apply(player, 2, 1);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.reason, 'already-claimed');
  assert.equal(JSON.stringify(player.gameState), before);
});

test('paid special level gift charges its configured Balens discount and grants once', () => {
  const player = account();
  const result = apply(player, 1, 9);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.buyIds, [9]);
  assert.deepEqual(result.receiveIds, []);
  assert.equal(player.gameState.balens, 26);
  assert.ok(player.gameState.inventory.some((item) => Number(item.templateId) === 2130005));
  const before = JSON.stringify(player.gameState);
  const duplicate = apply(player, 1, 9);
  assert.equal(duplicate.reason, 'already-purchased');
  assert.equal(JSON.stringify(player.gameState), before);
});

test('level, VIP, operation, and balance gates reject without partially granting', () => {
  const locked = account({ grade: 10 });
  assert.equal(apply(locked, 2, 2).reason, 'level-locked');
  assert.equal(apply(locked, 2, 17).reason, 'vip-locked');
  assert.equal(apply(locked, 1, 1).reason, 'gift-not-purchasable');
  assert.equal(apply(locked, 9, 1).reason, 'invalid-operation');
  assert.equal(apply(locked, 2, 999).reason, 'unknown-gift');

  const poor = account({ gameState: { balens: 98, inventory: [], gold: 1 } });
  const before = JSON.stringify(poor.gameState);
  const rejected = apply(poor, 1, 9);
  assert.equal(rejected.reason, 'insufficient-balens');
  assert.equal(JSON.stringify(poor.gameState), before);
});

test('VIP level gift needs the configured VIP threshold and awards its complete reward', () => {
  const player = account({ gameState: { gold: 0, balens: 0, vipGp: 60, inventory: [] } });
  const result = apply(player, 2, 17);
  assert.equal(result.ok, true);
  assert.deepEqual(result.receiveIds, [17]);
  assert.equal(player.gameState.gold, 500000);
  assert.ok(player.gameState.inventory.some((item) => Number(item.templateId) === 2040104));
});

test('full bag routes configured reward items to mail and honors player-facing currency IDs', () => {
  const player = account({
    grade: 140,
    gameState: {
      gold: 0, balens: 0, boundBalens: 0, lordsScore: 4,
      inventory: [{ id: 1, templateId: 1011002, count: 1, bagType: 1, objectId: 0, pos: 0 }],
    },
  });
  const result = apply(player, 2, 106, { bagCapacity: 1 });
  assert.equal(result.ok, true);
  assert.equal(player.gameState.lordsScore, 54);
  assert.equal(player.gameState.boundBalens, 300);
  assert.ok((player.gameState.mailbox || []).length > 0);
  assert.ok(result.deliveries.some((delivery) => delivery.delivery === 'mail'));
});
