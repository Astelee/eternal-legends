'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  ensureFarmTreeState,
  homeTreeInfoPayload,
  homeTreeWater,
  homeTreeHarvest,
  divineTreeOperation,
} = require('./farm-trees');

const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
function releaseRows(name) {
  const file = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(file, `missing release table ${name}`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}

const config = new Map(releaseRows('t_s_config').map((row) => [row.ConfigName, row.ConfigValue]));
const divineUpgradeRows = new Map(releaseRows('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 160)
  .map((row) => [Number(row.Grades), row]));
const homeTreeItems = releaseRows('t_s_hometreeitem');
const itemTemplates = new Map(releaseRows('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));

function makeAccount(userId, overrides = {}) {
  return {
    userId,
    nickName: `Player${userId}`,
    grade: 10,
    gameState: {
      gold: 20_000_000,
      balens: 100,
      boundBalens: 100,
      farm: { landGrade: 1, gp: 0, totalGp: 0 },
      inventory: [],
      ...(overrides.gameState || {}),
    },
  };
}

test('Home Tree energize respects the 10-minute cooldown, 3 daily waters, and harvest readiness', () => {
  const account = makeAccount(1);
  const startingGold = account.gameState.gold;
  const start = Date.UTC(2026, 9, 28, 12);
  const awardHomeExp = (farm) => ({ ...farm, gp: farm.gp + 1, totalGp: farm.totalGp + 1 });

  const first = homeTreeWater(account, account, { now: start, farmOperationGp: awardHomeExp });
  assert.equal(first.ok, true);
  assert.equal(first.farmExp, 1);
  assert.equal(homeTreeWater(account, account, { now: start + 1000, farmOperationGp: awardHomeExp }).reason,
    'tree-energy-cooldown');
  assert.equal(homeTreeInfoPayload(account, start + 1000).canWater, false);

  const secondAt = start + 10 * 60 * 1000;
  assert.equal(homeTreeWater(account, account, { now: secondAt, farmOperationGp: awardHomeExp }).ok, true);
  const thirdAt = secondAt + 10 * 60 * 1000;
  const third = homeTreeWater(account, account, { now: thirdAt, farmOperationGp: awardHomeExp });
  assert.equal(third.ok, true);
  assert.equal(third.becameHarvestable, true);
  assert.equal(homeTreeInfoPayload(account, thirdAt).fruitCount, 1);
  assert.equal(homeTreeWater(account, account, { now: thirdAt + 10 * 60 * 1000 }).reason, 'tree-harvest-ready');

  const harvested = homeTreeHarvest(account, { now: thirdAt });
  assert.equal(harvested.ok, true);
  assert.equal(homeTreeInfoPayload(account, thirdAt).fruitCount, 0);
  assert.equal(account.gameState.gold, startingGold);
  assert.equal(homeTreeWater(account, account, { now: thirdAt + 10 * 60 * 1000 }).reason,
    'daily-tree-energy-limit');
});

test('Home Tree friend energizing is limited to once per friend per day', () => {
  const visitor = makeAccount(1);
  const owner = makeAccount(2);
  const visitorGold = visitor.gameState.gold;
  const ownerGold = owner.gameState.gold;
  const first = homeTreeWater(visitor, owner, { now: Date.UTC(2026, 9, 28, 12) });
  assert.equal(first.ok, true);
  assert.equal(first.isSelf, false);
  assert.equal(visitor.gameState.gold, visitorGold);
  assert.equal(owner.gameState.gold, ownerGold);
  assert.equal(homeTreeWater(visitor, owner, { now: Date.UTC(2026, 9, 28, 13) }).reason,
    'friend-tree-already-energized');
  assert.equal(ensureFarmTreeState(visitor, Date.UTC(2026, 9, 28, 12)).homeTreeHelp.userIds[0], 2);
});

test('Miracle Tree irrigation charges the configured Gold or Balens and daily caps', () => {
  const account = makeAccount(3);
  let result = divineTreeOperation(account, { opType: 1, payType: 0 }, {
    now: Date.UTC(2026, 9, 28, 12), config, upgradeRows: divineUpgradeRows,
  });
  assert.equal(result.ok, true);
  assert.equal(result.gain, 5);
  assert.equal(account.gameState.gold, 10_000_000);
  assert.equal(account.gameState.divineTree.treeGoldWater, 1);

  result = divineTreeOperation(account, { opType: 1, payType: 2 }, {
    now: Date.UTC(2026, 9, 28, 12), config, upgradeRows: divineUpgradeRows,
  });
  assert.equal(result.ok, true);
  assert.equal(result.gain, 10);
  assert.equal(account.gameState.boundBalens, 85);
  assert.equal(account.gameState.balens, 100);

  account.gameState.divineTree.treeGoldWater = 5;
  const goldBefore = account.gameState.gold;
  result = divineTreeOperation(account, { opType: 1, payType: 0 }, {
    now: Date.UTC(2026, 9, 28, 12), config, upgradeRows: divineUpgradeRows,
  });
  assert.equal(result.reason, 'daily-gold-irrigation-limit');
  assert.equal(account.gameState.gold, goldBefore);
});

test('Miracle Tree cultivation consumes only valid staged items and enforces time/status limits', () => {
  const now = Date.UTC(2026, 9, 28, 12);
  const account = makeAccount(4, {
    gameState: { inventory: [{ id: 'staged-1', templateId: 208073, count: 3, bagType: 0, objectId: 0 }] },
  });
  const result = divineTreeOperation(account, { opType: 0, payType: 0 }, {
    now, config, upgradeRows: divineUpgradeRows, homeTreeItemRows: homeTreeItems, itemTemplates,
  });
  assert.equal(result.ok, true);
  assert.equal(result.trainedItems, 3);
  assert.equal(result.pointGain, 3);
  assert.equal(result.goldSpent, 3000);
  assert.deepEqual(account.gameState.inventory, []);
  assert.equal(account.gameState.divineTree.treeStateValue, 3);
  assert.equal(account.gameState.divineTree.nextTrainTime, now + 108_000);

  account.gameState.inventory.push({ id: 'staged-2', templateId: 208073, count: 2, bagType: 0, objectId: 0 });
  assert.equal(divineTreeOperation(account, { opType: 0 }, {
    now: now + 1000, config, upgradeRows: divineUpgradeRows, homeTreeItemRows: homeTreeItems, itemTemplates,
  }).reason, 'tree-training-cooldown');

  account.gameState.divineTree.nextTrainTime = 0;
  account.gameState.divineTree.treeStateValue = 999;
  assert.equal(divineTreeOperation(account, { opType: 0 }, {
    now: now + 200_000, config, upgradeRows: divineUpgradeRows, homeTreeItemRows: homeTreeItems, itemTemplates,
  }).reason, 'divine-tree-items-exceed-status-cap');
});

test('Miracle Tree claim grants the current grade reward and resets status', () => {
  const account = makeAccount(5, {
    gameState: { divineTree: { dateKey: '2026-10-28', treeGp: 0, treeGrade: 0, treeGoldWater: 0,
      treeDiamondWater: 0, treeStateValue: 1000, nextTrainTime: 0 } },
  });
  const result = divineTreeOperation(account, { opType: 0 }, {
    now: Date.UTC(2026, 9, 28, 12), config, upgradeRows: divineUpgradeRows, homeTreeItemRows: homeTreeItems, itemTemplates,
  });
  assert.equal(result.ok, true);
  assert.equal(result.claimed, true);
  assert.deepEqual(result.rewards, [{ itemId: 2060909, count: 10 }]);
  assert.equal(account.gameState.divineTree.treeStateValue, 0);
});
