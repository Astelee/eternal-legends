'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyVipDungeonExperienceBonus,
  claimVipGift,
  vipGiftStates,
} = require('./vip-system');

function loadReleaseTable(name) {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} release table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const packageRows = loadReleaseTable('t_s_vippackage');
const itemTemplates = new Map(loadReleaseTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const vipGradeThresholds = loadReleaseTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 4);
const vipPrivilegeRows = loadReleaseTable('t_s_vipprerogativetemplate');
const now = Date.UTC(2026, 9, 26, 12);

test('VIP info includes claim states from the shipped package table', () => {
  const states = vipGiftStates({ vipGp: 650 }, packageRows, vipGradeThresholds, now);
  assert.equal(states.length, 19);
  assert.equal(states.find((state) => state.vipGrade === 1).dayGiftState, 0);
  assert.equal(states.find((state) => state.vipGrade === 1).isFreeGift, true);
  assert.equal(states.find((state) => state.vipGrade === 1).isPayGift, true);
  assert.equal(states.find((state) => state.vipGrade === 3).dayGiftState, 1);
  assert.equal(states.find((state) => state.vipGrade === 3).isFreeGift, true);
  assert.equal(states.find((state) => state.vipGrade === 4).dayGiftState, 0);
  assert.equal(states.find((state) => state.vipGrade === 4).isFreeGift, false);
});

test('daily and welfare VIP packs grant configured rewards once and persist claim state', () => {
  const account = {
    userId: 10,
    nickName: 'VIP tester',
    gameState: { vipGp: 60, gold: 0, boundBalens: 0, inventory: [] },
  };
  const options = { packageRows, itemTemplates, vipGradeThresholds, now };

  const daily = claimVipGift(account, { type: -1, grade: 1 }, options);
  assert.equal(daily.ok, true);
  assert.equal(account.gameState.gold, 10000);
  assert.equal(claimVipGift(account, { type: -1, grade: 1 }, options).reason,
    'vip-daily-pack-already-claimed');

  // Gaining the next VIP grade unlocks its daily pack once more on the same day.
  account.gameState.vipGp = 120;
  const upgradedDaily = claimVipGift(account, { type: -1, grade: 2 }, options);
  assert.equal(upgradedDaily.ok, true);
  assert.equal(account.gameState.gold, 25000);
  assert.equal(claimVipGift(account, { type: -1, grade: 1 }, options).reason,
    'vip-daily-pack-not-current-grade');
  assert.equal(claimVipGift(account, { type: -1, grade: 2 }, options).reason,
    'vip-daily-pack-already-claimed');
  const todayStates = vipGiftStates(account.gameState, packageRows, vipGradeThresholds, now);
  assert.equal(todayStates.find((state) => state.vipGrade === 1).dayGiftState, 2);
  assert.equal(todayStates.find((state) => state.vipGrade === 2).dayGiftState, 2);

  const tomorrow = claimVipGift(account, { type: -1, grade: 2 }, { ...options, now: now + 86400000 });
  assert.equal(tomorrow.ok, true);
  assert.equal(account.gameState.gold, 40000);

  const welfare = claimVipGift(account, { type: 0, grade: 2 }, options);
  assert.equal(welfare.ok, true);
  assert.equal(account.gameState.boundBalens, 20);
  assert.equal(account.gameState.inventory.some((item) => Number(item.templateId) === 2030102), true);
  assert.equal(claimVipGift(account, { type: 0, grade: 2 }, options).reason,
    'vip-welfare-pack-already-claimed');
});

test('paid VIP pack charges Balens, grants VIP EXP and mails items when bag is full', () => {
  const account = {
    userId: 11,
    nickName: 'VIP tester',
    gameState: {
      vipGp: 650,
      balens: 500,
      inventory: [{ id: 1, templateId: 999999, count: 1, bagType: 1, objectId: 0, pos: 0 }],
    },
  };
  const options = { packageRows, itemTemplates, vipGradeThresholds, bagCapacity: 1, now };
  const result = claimVipGift(account, { type: 1, grade: 2 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.price, 195);
  assert.equal(account.gameState.balens, 305);
  assert.equal(account.gameState.vipGp, 690);
  assert.equal(account.gameState.mailbox.length, 1);
  assert.equal(result.deliveries.some((entry) => entry.delivery === 'mail'), true);
  assert.equal(claimVipGift(account, { type: 1, grade: 2 }, options).reason,
    'vip-paid-pack-already-claimed');

  const poorAccount = { gameState: { vipGp: 650, balens: 10, inventory: [] } };
  assert.equal(claimVipGift(poorAccount, { type: 1, grade: 2 }, options).reason,
    'insufficient-balens');
  assert.equal(poorAccount.gameState.balens, 10, 'a rejected purchase does not spend currency');
});

test('VIP pack preserves the shipped bind flag for each item', () => {
  const account = {
    userId: 12,
    nickName: 'VIP tester',
    gameState: { vipGp: 650, balens: 500, inventory: [] },
  };
  const result = claimVipGift(account, { type: 1, grade: 3 }, {
    packageRows, itemTemplates, vipGradeThresholds, now,
  });
  assert.equal(result.ok, true);
  assert.equal(account.gameState.inventory.find((item) => Number(item.templateId) === 2032101).bind,
    true);
  assert.equal(account.gameState.inventory.find((item) => Number(item.templateId) === 2014801).bind,
    false);
});

test('VIP dungeon EXP bonus follows the shipped level table', () => {
  const belowUnlock = applyVipDungeonExperienceBonus(100, { vipGp: 1000 },
    vipGradeThresholds, vipPrivilegeRows);
  const unlocked = applyVipDungeonExperienceBonus(100, { vipGp: 1800 },
    vipGradeThresholds, vipPrivilegeRows);
  assert.equal(belowUnlock.total, 100);
  assert.equal(unlocked.bonusPercent, 5);
  assert.equal(unlocked.total, 105);
});
