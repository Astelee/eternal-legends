'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { purchaseTransferEnergy } = require('./transfer-power');

test('transfer gate energy purchase uses release cost and bound Balens first', () => {
  const account = {
    grade: 80,
    gameState: { transferEnergy: 0, balens: 77, boundBalens: 3 },
  };
  const result = purchaseTransferEnergy(account, { payType: 2 });
  assert.deepEqual({
    ok: result.ok,
    energy: result.currentEnergy,
    cost: result.cost,
    balens: account.gameState.balens,
    bound: account.gameState.boundBalens,
  }, { ok: true, energy: 200, cost: 80, balens: 0, bound: 0 });
});

test('transfer gate energy purchase can pay with regular Balens only', () => {
  const account = {
    grade: 80,
    gameState: { transferEnergy: 195, balens: 2, boundBalens: 50 },
  };
  const result = purchaseTransferEnergy(account, { payType: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.currentEnergy, 200);
  assert.equal(result.cost, 2);
  assert.equal(account.gameState.balens, 0);
  assert.equal(account.gameState.boundBalens, 50);
});

test('transfer gate energy purchase rejects locked, full, invalid and unaffordable requests without mutation', () => {
  for (const [account, request, reason] of [
    [{ grade: 79, gameState: { balens: 20 } }, { payType: 2 }, 'transfer-gate-locked'],
    [{ grade: 80, gameState: { transferEnergy: 200, balens: 20 } }, { payType: 2 }, 'transfer-energy-full'],
    [{ grade: 80, gameState: { balens: 20 } }, { payType: 0 }, 'invalid-pay-type'],
    [{ grade: 80, gameState: { transferEnergy: 0, balens: 1, boundBalens: 1 } }, { payType: 2 }, 'insufficient-balens'],
  ]) {
    const before = structuredClone(account.gameState);
    const result = purchaseTransferEnergy(account, request);
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.deepEqual(account.gameState, before);
  }
});

test('transfer energy starts at 100 and upgrades the former 20 cap to 200', () => {
  const missingEnergy = { grade: 80, gameState: { balens: 40 } };
  const initialized = purchaseTransferEnergy(missingEnergy, { payType: 1 });
  assert.equal(initialized.ok, true);
  assert.equal(initialized.currentEnergy, 200);
  assert.equal(initialized.cost, 40);

  const oldLocalCap = { grade: 80, gameState: {
    transferEnergy: 20,
    transferEnergyCap: 20,
    balens: 72,
  } };
  const migrated = purchaseTransferEnergy(oldLocalCap, { payType: 1 });
  assert.equal(migrated.ok, true);
  assert.equal(migrated.maxEnergy, 200);
  assert.equal(migrated.currentEnergy, 200);
  assert.equal(migrated.cost, 72);
});
