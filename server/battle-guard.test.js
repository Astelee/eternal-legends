'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  applyBattleGuardOperation,
  battleGuardInfoPayload,
  battleGuardStatBonuses,
} = require('./battle-guard');

const crystalA = {
  ID: 71001, MasterType: 2, SonType: 312, Property1: 101,
  FireResi: 80, WaterResi: 0, WindResi: 0, ElectResi: 0, DarkResi: 0, LightResi: 0,
};
const crystalB = {
  ID: 71002, MasterType: 2, SonType: 312, Property1: 102,
  FireResi: 0, WaterResi: 120, WindResi: 0, ElectResi: 0, DarkResi: 0, LightResi: 0,
};
const itemTemplates = new Map([[crystalA.ID, crystalA], [crystalB.ID, crystalB]]);

function makeAccount() {
  return {
    userId: 3,
    grade: 80,
    gameState: {
      battleGuard: { opened: ['2:1'], slots: { '2:1': [0, 0, 0] }, bound: { '2:1': [false, false, false] } },
      inventory: [
        { id: 1, templateId: crystalA.ID, pos: 5, bagType: 1, objectId: 0, count: 1, bind: false },
        { id: 2, templateId: crystalB.ID, pos: 6, bagType: 1, objectId: 0, count: 1, bind: true },
      ],
    },
  };
}

function operate(account, request) {
  return applyBattleGuardOperation(account, request, {
    itemTemplates,
    unlockRows: [],
    bagCapacity: 80,
  });
}

test('Battle Protection crystal can be inserted, removed, and replaced in a selected slot', () => {
  let account = makeAccount();
  let result = operate(account, { opType: 2, gridType: 2, gridPos: 1, itemPos: 5, jionPos: 2 });
  assert.equal(result.ok, true);
  account = result.account;
  assert.deepEqual(account.gameState.battleGuard.slots['2:1'], [0, crystalA.ID, 0]);
  assert.equal(account.gameState.inventory.some((item) => item.templateId === crystalA.ID), false);
  assert.equal(battleGuardStatBonuses(account, itemTemplates).FireResi, 80);
  assert.deepEqual(battleGuardInfoPayload(account, itemTemplates).watchInfo[0], {
    gridType: 2, gridPos: 1, jion1: 0, jion2: crystalA.ID, jion3: 0,
  });

  result = operate(account, { opType: 3, gridType: 2, gridPos: 1, jionPos: 2 });
  assert.equal(result.ok, true);
  account = result.account;
  assert.deepEqual(account.gameState.battleGuard.slots['2:1'], [0, 0, 0]);
  assert.equal(account.gameState.inventory.some((item) => item.templateId === crystalA.ID && item.count === 1), true);
  assert.equal(battleGuardStatBonuses(account, itemTemplates).FireResi, 0);

  result = operate(account, { opType: 2, gridType: 2, gridPos: 1, itemPos: 6, jionPos: 2 });
  assert.equal(result.ok, true);
  account = result.account;
  assert.deepEqual(account.gameState.battleGuard.slots['2:1'], [0, crystalB.ID, 0]);
  assert.equal(account.gameState.battleGuard.bound['2:1'][1], true);
  assert.equal(battleGuardStatBonuses(account, itemTemplates).WaterResi, 120);
  assert.equal(account.gameState.inventory.some((item) => item.templateId === crystalB.ID), false);
});
