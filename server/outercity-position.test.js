'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  currentOuterCityPosition,
  defaultOuterCityPosition,
  relocateOuterCityArmy,
} = require('./outercity-position');

const maps = [{ Id: 5, Width: 18000, Height: 12000 }];
const positions = [{ ID: 101, Type: 1, PhysicId: 802411 }];

test('outer-city army initializes at the shipped local-realm town position', () => {
  assert.deepEqual(defaultOuterCityPosition(positions), {
    mapId: 5, posX: 802, posY: 411, leftEnergy: 0,
  });
  assert.deepEqual(currentOuterCityPosition({ gameState: {} }, positions),
    defaultOuterCityPosition(positions));
});

test('outer-city position accepts a 100-Balens move and persists the new position', () => {
  const result = relocateOuterCityArmy({ gameState: { balens: 120, boundBalens: 80 } }, {
    mapId: 0, posX: 700, posY: 300, payType: 1,
  }, maps, positions);
  assert.equal(result.ok, true);
  assert.equal(result.balensSpent, 100);
  assert.equal(result.boundSpent, 0);
  assert.equal(result.gameState.balens, 20);
  assert.equal(result.gameState.boundBalens, 80);
  assert.deepEqual(result.position, { mapId: 5, posX: 700, posY: 300, leftEnergy: 0 });
});

test('outer-city position may spend bound Balens first when the client selects it', () => {
  const result = relocateOuterCityArmy({ gameState: { balens: 50, boundBalens: 75 } }, {
    posX: 700, posY: 300, payType: 2,
  }, maps, positions);
  assert.equal(result.ok, true);
  assert.equal(result.boundSpent, 75);
  assert.equal(result.balensSpent, 25);
  assert.equal(result.gameState.boundBalens, 0);
  assert.equal(result.gameState.balens, 25);
});

test('invalid map coordinates, pay types, and insufficient funds do not mutate state', () => {
  for (const [request, reason, state] of [
    [{ posX: -1, posY: 0, payType: 1 }, 'invalid-position', { balens: 200 }],
    [{ mapId: 6, posX: 1, posY: 1, payType: 1 }, 'invalid-position', { balens: 200 }],
    [{ posX: 1, posY: 1, payType: 0 }, 'invalid-pay-type', { balens: 200 }],
    [{ posX: 1, posY: 1, payType: 1 }, 'insufficient-balens', { balens: 99 }],
    [{ posX: 1, posY: 1, payType: 2 }, 'insufficient-balens', { balens: 60, boundBalens: 39 }],
  ]) {
    const account = { gameState: state };
    const before = structuredClone(account.gameState);
    const result = relocateOuterCityArmy(account, request, maps, positions);
    assert.equal(result.ok, false, reason);
    assert.equal(result.reason, reason);
    assert.deepEqual(account.gameState, before);
  }
});

test('saved position is returned after a later request', () => {
  const account = { gameState: { outerCityArmyPosition: { mapId: 5, posX: 803, posY: 412 } } };
  assert.deepEqual(currentOuterCityPosition(account, positions), {
    mapId: 5, posX: 803, posY: 412, leftEnergy: 0,
  });
});
