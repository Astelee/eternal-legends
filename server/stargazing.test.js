'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ensureStargazingDig,
  performStargazingDig,
  performStargazingOperation,
  stargazingResponse,
  stargazingSigns,
  stargazingStatBonuses,
} = require('./stargazing');

const itemTemplates = new Map([
  [4001, { TemplateId: 4001, MaxCount: 99 }],
  [5001, { TemplateId: 5001, MaxCount: 99 }],
]);

function signRows() {
  return {
    mapRows: [
      { Id: 10100001, Type: 1, Rank: 1, StarGrade: 0, Cell: 0,
        Expend: '2001,3', Expend2: '1,0', Consume: 1000,
        AttributeValue: '6,0|7,0|8,0|9,0|10,0' },
      { Id: 10100002, Type: 1, Rank: 1, StarGrade: 0, Cell: 1,
        Expend: '2001,4', Expend2: '1,0', Consume: 2000,
        AttributeValue: '6,2|7,0|8,0|9,0|10,10' },
    ],
    formationRows: [
      { Id: 10100001, Type: 1, Rank: 1, StarGrade: 0, Cell: 0,
        Expend: '3001,10', Consume: 50000, Probably: 50,
        AttributeValue: '6,0|7,0|8,0|9,0|10,0' },
      { Id: 10100002, Type: 1, Rank: 1, StarGrade: 0, Cell: 1,
        Expend: '3001,20', Consume: 100000, Probably: 90,
        AttributeValue: '6,14|7,14|8,14|9,14|10,68' },
    ],
  };
}

function options(overrides = {}) {
  return {
    ...signRows(),
    itemTemplates,
    bagCapacity: 20,
    starGeneralItemId: 2002,
    wishCost: { itemId: 5001, count: 1 },
    ...overrides,
  };
}

function bagItem(id, templateId, count, pos) {
  return { id, templateId, count, bagType: 1, objectId: 0, pos, bind: true };
}

test('Stargazing open initializes and returns all 12 zodiac signs', () => {
  const account = { gameState: { gold: 0, inventory: [] } };
  const result = performStargazingOperation(account, { op: 0 }, options());

  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.response.infoMsg.zodiacSign.length, 12);
  assert.deepEqual(result.response.infoMsg.zodiacSign[0], {
    index: 1,
    mapRank: 1,
    mapStarGrade: 0,
    mapFragments: 0,
    formationPoints: 0,
    formationRank: 1,
    formationStarGrade: 0,
    formationLuck: 0,
    mapProerty: { attack: 0, defence: 0, magicattack: 0, magicdefence: 0, live: 0 },
    formationProperty: { attack: 0, defence: 0, magicattack: 0, magicdefence: 0, live: 0 },
  });
  assert.equal(stargazingSigns(account.gameState).length, 12);
  assert.equal(performStargazingOperation(account, { op: 0 }, options()).changed, false);
});

test('Star Wish spends configured items, grants the weighted release reward and returns row IDs', () => {
  const account = {
    gameState: { gold: 10, inventory: [bagItem(1, 5001, 2, 0)] },
  };
  const result = performStargazingOperation(account, { op: 1, count: 1, usePoint: false }, options({
    dropConditions: [{ CondictionType: 132, DropId: 132010, Para1: [2] }],
    dropRows: [{ Id: 13201001, DropId: 132010, ItemId: 4001, Data: 4, Random: 1, IsBind: 1 }],
    random: () => 0.2,
  }));

  assert.equal(result.ok, true);
  assert.deepEqual(result.response.dropItemIds, [13201001]);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 5001).count, 1);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 4001).count, 4);
});

test('Star Wish is atomic when the reward cannot fit in the player bag', () => {
  const account = {
    gameState: { gold: 10, inventory: [bagItem(1, 5001, 2, 0), bagItem(2, 4001, 99, 1)] },
  };
  const before = structuredClone(account.gameState);
  const result = performStargazingOperation(account, { op: 1, count: 1 }, options({
    bagCapacity: 2,
    dropConditions: [{ CondictionType: 132, DropId: 132010, Para1: [2] }],
    dropRows: [{ Id: 13201001, DropId: 132010, ItemId: 4001, Data: 1, Random: 1, IsBind: 0 }],
  }));

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'bag-full');
  assert.deepEqual(account.gameState, before);
});

test('Star Map consumes sign shards, generic maps and Gold, then applies its stats', () => {
  const account = {
    gameState: {
      gold: 10000,
      inventory: [bagItem(1, 2001, 3, 0), bagItem(2, 2002, 3, 1)],
    },
  };
  const result = performStargazingOperation(account, { op: 3, index: 1 }, options());

  assert.equal(result.ok, true);
  assert.equal(account.gameState.gold, 9000);
  assert.equal(account.gameState.stargazing.zodiacSigns[0].mapFragments, 1);
  assert.equal(account.gameState.inventory.length, 0);
  assert.deepEqual(stargazingStatBonuses(account.gameState, signRows().mapRows, signRows().formationRows), {
    Attack: 2, Defence: 0, MagicAttack: 0, MagicDefence: 0, Live: 10,
  });
  assert.equal(result.response.infoMsg.totalProperty.attack, 2);
});

test('Star Potential failure spends the attempt but preserves its stage and advances pity luck', () => {
  const account = {
    gameState: { gold: 100000, inventory: [bagItem(1, 3001, 20, 0)] },
  };
  const config = options({ random: () => 0.99 });
  const first = performStargazingOperation(account, { op: 2, index: 1 }, config);

  assert.equal(first.ok, true);
  assert.equal(first.succeeded, false);
  assert.equal(account.gameState.gold, 50000);
  assert.equal(account.gameState.inventory[0].count, 10);
  assert.equal(account.gameState.stargazing.zodiacSigns[0].formationPoints, 0);
  assert.equal(account.gameState.stargazing.zodiacSigns[0].formationLuck, 50);
  assert.equal(first.response.infoMsg.zodiacSign[0].formationLuck, 50);

  const second = performStargazingOperation(account, { op: 2, index: 1 }, config);
  assert.equal(second.succeeded, true);
  assert.equal(account.gameState.gold, 0);
  assert.equal(account.gameState.inventory.length, 0);
  assert.equal(account.gameState.stargazing.zodiacSigns[0].formationPoints, 1);
  assert.equal(account.gameState.stargazing.zodiacSigns[0].formationLuck, 0);
});

test('missing formation prerequisite and unsupported premium mode never charge costs', () => {
  const account = { gameState: { gold: 200000, inventory: [bagItem(1, 3001, 20, 0)] } };
  const before = structuredClone(account.gameState);
  const missingMapPrerequisite = performStargazingOperation(account, { op: 3, index: 1 }, options({
    mapRows: [{ ...signRows().mapRows[0], Expend2: '2,0' }, signRows().mapRows[1]],
  }));
  assert.equal(missingMapPrerequisite.ok, false);
  assert.equal(missingMapPrerequisite.reason, 'formation-requirement-not-met');
  assert.deepEqual(account.gameState, before);

  const premiumWish = performStargazingOperation(account, { op: 1, count: 1, usePoint: true }, options());
  assert.equal(premiumWish.ok, false);
  assert.equal(premiumWish.reason, 'balens-wish-mode-unavailable');
  assert.deepEqual(account.gameState, before);
});

test('response snapshot includes the configured properties across zodiac signs', () => {
  const state = { stargazing: { zodiacSigns: [{
    index: 1, mapRank: 1, mapStarGrade: 0, mapFragments: 1,
    formationRank: 1, formationStarGrade: 0, formationPoints: 1, formationLuck: 4,
  }] } };
  const result = stargazingResponse(state, 2, signRows().mapRows, signRows().formationRows);
  assert.equal(result.infoMsg.zodiacSign.length, 12);
  assert.equal(result.infoMsg.zodiacSign[0].formationLuck, 4);
  assert.equal(result.infoMsg.totalProperty.attack, 16);
  assert.equal(result.infoMsg.totalProperty.live, 78);
});

test('field Stargazing creates, preserves, replenishes, and collects release-coordinate sites', () => {
  const account = { gameState: { gold: 0, inventory: [] } };
  const config = {
    dailyMaximum: 30,
    dailyCost: 10,
    maxNodes: 5,
    coordinates: '125,42|120,135|50,165|40,235|35,295|175,297|212,245|230,207|327,115|382,132',
    dayKey: () => 'stargazing-regression-day',
    randomInt: () => 0,
    random: () => 0,
    itemTemplates: new Map([[4001, { TemplateId: 4001, MaxCount: 99 }]]),
    bagCapacity: 20,
    dropConditions: [{ CondictionType: 132, DropId: 132001, Para1: [1] }],
    dropRows: [{ Id: 13200101, DropId: 132001, ItemId: 4001, Data: 1, Random: 1, IsBind: 1 }],
  };

  const first = ensureStargazingDig(account, config);
  assert.equal(first.response.count, 30);
  assert.equal(first.response.node.length, 5);
  assert.equal(account.gameState.stargazing.dig.remainingCoordinates.length, 5);

  const second = ensureStargazingDig(account, config);
  assert.deepEqual(second.response.node, first.response.node);
  assert.equal(account.gameState.stargazing.dig.remainingCoordinates.length, 5);

  const collectedNodeId = first.response.node[0].id;
  const collected = performStargazingDig(account, { op: 5, nodeID: collectedNodeId }, config);
  assert.equal(collected.ok, true);
  assert.equal(collected.response.count, 20);
  assert.equal(collected.response.node.length, 5);
  assert.ok(collected.response.node.every((node) => node.id !== collectedNodeId));
  assert.equal(account.gameState.stargazing.dig.usedCount, 10);
  assert.equal(account.gameState.stargazing.dig.remainingCoordinates.length, 4);
  assert.ok(account.gameState.inventory.some((item) => item.templateId === 4001 && item.count === 1));
});
