'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  constructionTeamOrders,
  ensureConstructionTeams,
  purchaseConstructionTeam,
} = require('./construction-teams');

test('new accounts receive one idle construction team with stable order identity', () => {
  const account = { userId: 7, gameState: { gold: 25, questProgress: { active: [] } } };
  const initialized = ensureConstructionTeams(account);
  assert.equal(initialized.changed, true);
  assert.deepEqual(initialized.orders, [{ orderId: 7001, orderType: 1, remainTime: 0 }]);
  assert.deepEqual(account.gameState.constructionTeamIds, [7001]);
  assert.equal(account.gameState.gold, 25);
  assert.equal(ensureConstructionTeams(account).changed, false);
});

test('construction-team order lists report active upgrade time and free the team at completion', () => {
  const gameState = {
    constructionTeamCount: 1,
    constructionTeamIds: [7001],
    buildingOrders: [{ orderId: 7001, completeAt: 5000 }],
  };
  assert.deepEqual(constructionTeamOrders(gameState, 7, 2000), [
    { orderId: 7001, orderType: 1, remainTime: 3 },
  ]);
  assert.deepEqual(constructionTeamOrders(gameState, 7, 5000), [
    { orderId: 7001, orderType: 1, remainTime: 0 },
  ]);
});

test('construction-team countdown preserves a zero-based timestamp', () => {
  const gameState = {
    constructionTeamCount: 1,
    constructionTeamIds: [7001],
    buildingOrders: [{ orderId: 7001, completeAt: 300000 }],
  };
  assert.deepEqual(constructionTeamOrders(gameState, 7, 0), [
    { orderId: 7001, orderType: 1, remainTime: 300 },
  ]);
});

test('construction team purchases charge the configured price and unlock the second team', () => {
  const account = { userId: 1, gameState: { balens: 100000 } };
  const result = purchaseConstructionTeam(account, { payType: 1 }, 150);
  assert.equal(result.ok, true);
  assert.equal(result.cost, 150);
  assert.deepEqual(result.order, { orderId: 1002, orderType: 1, remainTime: 0 });
  assert.equal(account.gameState.balens, 99850);
  assert.equal(account.gameState.constructionTeamCount, 2);
  assert.equal(constructionTeamOrders(account.gameState, account.userId).length, 2);
});

test('bound Balens are consumed first only for the client bound-payment choice', () => {
  const account = { userId: 1, gameState: { balens: 100, boundBalens: 75 } };
  const result = purchaseConstructionTeam(account, { payType: 0 }, 150);
  assert.equal(result.ok, true);
  assert.equal(account.gameState.boundBalens, 0);
  assert.equal(account.gameState.balens, 25);
});

test('construction purchases reject insufficient funds and the team cap without charging', () => {
  const poor = { userId: 2, gameState: { balens: 149 } };
  const noFunds = purchaseConstructionTeam(poor, { payType: 1 }, 150);
  assert.equal(noFunds.ok, false);
  assert.equal(noFunds.reason, 'insufficient-balens');
  assert.equal(poor.gameState.balens, 149);

  const full = { userId: 2, gameState: { balens: 500, constructionTeamCount: 2 } };
  const atLimit = purchaseConstructionTeam(full, { payType: 1 }, 150);
  assert.equal(atLimit.ok, false);
  assert.equal(atLimit.reason, 'team-limit-reached');
  assert.equal(full.gameState.balens, 500);
});
