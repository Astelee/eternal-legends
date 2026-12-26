'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyFarmOperation,
  applyFriendFarmOperation,
  friendFarmState,
  farmInfoPayload,
  landUpgradeCost,
} = require('./farm');

const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
function readTable(name) {
  const file = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}
const itemTemplates = new Map(readTable('t_s_itemtemplate').map((row) => [Number(row.TemplateId), row]));
const farmUpgradeRows = new Map(readTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 17).map((row) => [Number(row.Grades), row]));
const baseConfig = new Map(readTable('t_s_config').map((row) => [row.ConfigName, row.ConfigValue]));

function account(userId = 7, grade = 30, gameState = {}) {
  return { userId, grade, nickName: `Farm${userId}`, userName: `farm-${userId}`, gameState };
}

test('Ranch animals plant from the bag, consume configured forage, and reap on maturity', () => {
  const player = account(7, 30, {
    inventory: [
      { templateId: 2130201, count: 1, pos: 4, bagType: 1, objectId: 0 },
      { templateId: 2120500, count: 5, pos: 5, bagType: 1, objectId: 0 },
    ],
  });
  const now = Date.UTC(2026, 9, 28, 8, 0, 0);
  const planted = applyFarmOperation(player, {
    opType: 1, pos: 1000, bagPos: 4, templateId: 2130201,
  }, { itemTemplates, now, config: baseConfig, farmUpgradeRows });
  assert.equal(planted.ok, true);
  assert.equal(planted.seedConsumed.templateId, 2130201);
  assert.equal(farmInfoPayload(player).farmLandInfo.find((land) => land.pos === 1000).feedSate, 0);

  const hungryAt = now + Number(itemTemplates.get(2130201).Property1) * 60_000 + 1;
  const fed = applyFarmOperation(player, {
    opType: 11, pos: 1000,
  }, { itemTemplates, now: hungryAt, config: baseConfig, farmUpgradeRows, random: () => 0 });
  assert.equal(fed.ok, true);
  assert.deepEqual(fed.forageConsumed, { itemId: 2120500, count: 5 });
  assert.equal(player.gameState.inventory.some((item) => Number(item.templateId) === 2120500), false);
  assert.equal(farmInfoPayload(player, player, hungryAt).farmLandInfo.find((land) => land.pos === 1000).feedSate, 1);
  assert.equal(farmInfoPayload(player, player, hungryAt).todayFeedCount, 0,
    'feeding the player’s own Ranch does not consume the daily friend-help quota');
  assert.equal(fed.payload.gp, 1, 'feeding earns the configured Farm GP');
  assert.equal(fed.payload.farmLandInfo[0].isWormParam1, true,
    'the fed animal gets new hazard checks for its production cycle');

  const ripeAt = hungryAt + Number(itemTemplates.get(2130201).Property1) * 60_000 + 1;
  const cured = applyFarmOperation(player, { opType: 12, pos: 1000 }, {
    itemTemplates, now: hungryAt + 5 * 60 * 60_000, config: baseConfig, farmUpgradeRows,
    random: () => 0,
  });
  assert.equal(cured.ok, true, 'the configured Ranch worm window accepts CURE');
  assert.equal(cured.payload.farmLandInfo[0].isWormParam1, false);
  assert.equal(cured.payload.gp, 2);

  const reaped = applyFarmOperation(player, {
    opType: 14, pos: 1000,
  }, { itemTemplates, now: ripeAt, config: baseConfig, farmUpgradeRows });
  assert.equal(reaped.ok, true);
  assert.deepEqual(reaped.reward, { kind: 'item', itemId: 2120200, count: 30 });
  const animal = farmInfoPayload(player).farmLandInfo.find((land) => land.pos === 1000);
  assert.equal(animal.itemTemplateId, 2130201, 'reaping collects produce but keeps the animal');
  assert.equal(animal.feedSate, 0, 'reaping starts the next animal feed cycle');
});

test('farm planting does not accept a seed from the Blacksmith staging bag', () => {
  const player = account(8, 30, {
    inventory: [{ templateId: 2160500, count: 1, pos: 4, bagType: 0, objectId: 0 }],
  });
  const before = structuredClone(player.gameState.inventory);
  const result = applyFarmOperation(player, {
    opType: 1, pos: 0, bagPos: 4, templateId: 2160500,
  }, { itemTemplates, now: Date.UTC(2026, 9, 28, 8, 0, 0), config: baseConfig, farmUpgradeRows });
  assert.equal(result.reason, 'seed-not-in-bag');
  assert.deepEqual(player.gameState.inventory, before,
    'farm actions require items in the player bag and leave staged materials untouched');
});

test('all farm seeds currently in Zergling’s bag plant, mature, and yield their configured reward', () => {
  const seedIds = [2160500, 2160392, 2160501, 2160502];
  const player = account(72, 30, {
    inventory: seedIds.map((templateId, index) => ({
      templateId, count: 1, pos: index + 10, bagType: 1, objectId: 0,
    })),
  });
  const baseNow = Date.UTC(2026, 9, 28, 8, 0, 0);
  for (const [index, templateId] of seedIds.entries()) {
    const seed = itemTemplates.get(templateId);
    assert.ok(seed, `seed ${templateId} exists in release data`);
    const planted = applyFarmOperation(player, {
      opType: 1, pos: 0, bagPos: index + 10, templateId,
    }, { itemTemplates, now: baseNow, config: baseConfig, farmUpgradeRows });
    assert.equal(planted.ok, true, `${seed.TemplateName_en} can be planted`);
    assert.deepEqual(planted.seedConsumed, { templateId, bagPos: index + 10 });
    assert.equal(player.gameState.inventory.some((item) => Number(item.templateId) === templateId), false,
      'planting consumes one seed');

    const matureAt = baseNow + Number(seed.Property1) * 60_000 + 1;
    const harvested = applyFarmOperation(player, { opType: 4, pos: 0 }, {
      itemTemplates, now: matureAt, config: baseConfig, farmUpgradeRows,
    });
    assert.equal(harvested.ok, true, `${seed.TemplateName_en} can be harvested`);
    const rewardKind = Number(seed.Property2) === -700 ? 'experience'
      : Number(seed.Property2) === -100 ? 'gold'
        : Number(seed.Property2) === -500 ? 'bound-balens' : 'item';
    assert.deepEqual(harvested.reward, {
      kind: rewardKind,
      itemId: Number(seed.Property2),
      count: Number(seed.Property3),
    }, `${seed.TemplateName_en} yields its configured release reward`);
  }
});

test('growth acceleration halves the remaining crop and animal time instead of completing it instantly', () => {
  const now = Date.UTC(2026, 9, 28, 8, 0, 0);
  const asEpoch = (value) => Date.parse(String(value).replace(' ', 'T'));
  const crop = account(70, 30, {
    balens: 100,
    boundBalens: 0,
    inventory: [{ templateId: 2160001, count: 1, pos: 4, bagType: 1, objectId: 0 }],
  });
  const plantedCrop = applyFarmOperation(crop, {
    opType: 1, pos: 0, bagPos: 4, templateId: 2160001,
  }, { itemTemplates, now, config: baseConfig, farmUpgradeRows });
  assert.equal(plantedCrop.ok, true);
  const cropBefore = plantedCrop.payload.farmLandInfo[0];
  const cropMatureAt = asEpoch(cropBefore.matureTime);
  const cropAccelerateAt = now + Math.floor((cropMatureAt - now) / 4);
  const acceleratedCrop = applyFarmOperation(crop, {
    opType: 7, pos: 0, payType: 1,
  }, { itemTemplates, now: cropAccelerateAt, config: baseConfig, farmUpgradeRows });
  assert.equal(acceleratedCrop.ok, true);
  const cropAfter = acceleratedCrop.payload.farmLandInfo[0];
  const cropAfterAt = asEpoch(cropAfter.matureTime);
  assert.equal(cropAfter.originMatureTime, cropBefore.originMatureTime);
  assert.ok(Math.abs(cropAfterAt - (cropAccelerateAt + (cropMatureAt - cropAccelerateAt) / 2)) < 1100,
    'crop maturity moves halfway through the remaining time');
  assert.ok(cropAfterAt > cropAccelerateAt, 'acceleration does not make the crop instantly ready');
  assert.equal(crop.gameState.balens, 85, 'configured acceleration price is charged once');

  const animal = account(71, 30, {
    balens: 100,
    boundBalens: 0,
    inventory: [
      { templateId: 2130201, count: 1, pos: 4, bagType: 1, objectId: 0 },
      { templateId: 2120500, count: 5, pos: 5, bagType: 1, objectId: 0 },
    ],
  });
  const plantedAnimal = applyFarmOperation(animal, {
    opType: 1, pos: 1000, bagPos: 4, templateId: 2130201,
  }, { itemTemplates, now, config: baseConfig, farmUpgradeRows });
  assert.equal(plantedAnimal.ok, true);
  const animalMatureAt = asEpoch(plantedAnimal.payload.farmLandInfo[0].matureTime);
  const fedAt = animalMatureAt + 1;
  const fedAnimal = applyFarmOperation(animal, { opType: 11, pos: 1000 }, {
    itemTemplates, now: fedAt, config: baseConfig, farmUpgradeRows,
  });
  assert.equal(fedAnimal.ok, true);
  const animalBefore = fedAnimal.payload.farmLandInfo[0];
  const animalOriginalMatureAt = asEpoch(animalBefore.matureTime);
  const acceleratedAnimal = applyFarmOperation(animal, {
    opType: 7, pos: 1000, payType: 1,
  }, { itemTemplates, now: fedAt, config: baseConfig, farmUpgradeRows });
  assert.equal(acceleratedAnimal.ok, true);
  const animalAfter = acceleratedAnimal.payload.farmLandInfo[0];
  const animalAfterAt = asEpoch(animalAfter.matureTime);
  assert.equal(animalAfter.originMatureTime, animalBefore.originMatureTime);
  assert.ok(Math.abs(animalAfterAt - (fedAt + (animalOriginalMatureAt - fedAt) / 2)) < 1100,
    'animal maturity moves halfway through the remaining growth time');
  assert.ok(animalAfterAt > fedAt, 'acceleration does not immediately complete animal growth');
  assert.equal(animal.gameState.balens, 85, 'animal acceleration charges the configured price once');

  const alreadyReady = applyFarmOperation(animal, {
    opType: 7, pos: 1000, payType: 1,
  }, { itemTemplates, now: animalAfterAt, config: baseConfig, farmUpgradeRows });
  assert.equal(alreadyReady.ok, false);
  assert.equal(animal.gameState.balens, 85, 'rejecting an already mature animal does not charge currency');
});

test('crop hazard operations respect their growth windows, clear flags, award capped GP, and reset daily GP', () => {
  const player = account(9, 30, {
    inventory: [{ templateId: 2160001, count: 2, pos: 4, bagType: 1, objectId: 0 }],
  });
  const now = Date.UTC(2026, 9, 28, 8, 0, 0);
  const random = () => 0;
  for (const pos of [0, 1]) {
    const planted = applyFarmOperation(player, {
      opType: 1, pos, bagPos: 4, templateId: 2160001,
    }, { itemTemplates, now, config: baseConfig, farmUpgradeRows, random });
    assert.equal(planted.ok, true);
    assert.equal(planted.payload.farmLandInfo[0].isWormParam1, true);
    assert.equal(planted.payload.farmLandInfo[0].isGrassParam1, true);
  }

  const tooEarly = applyFarmOperation(player, { opType: 2, pos: 0 }, {
    itemTemplates, now: now + 20 * 60_000, config: baseConfig, farmUpgradeRows,
  });
  assert.equal(tooEarly.reason, 'farm-hazard-not-active');

  const worm = applyFarmOperation(player, { opType: 2, pos: 0 }, {
    itemTemplates, now: now + 25 * 60_000, config: baseConfig, farmUpgradeRows,
  });
  assert.equal(worm.ok, true);
  assert.equal(worm.payload.farmLandInfo[0].isWormParam1, false);
  assert.equal(worm.payload.gp, 1);

  const weed = applyFarmOperation(player, { opType: 3, pos: 1 }, {
    itemTemplates, now: now + 25 * 60_000, config: baseConfig, farmUpgradeRows,
  });
  assert.equal(weed.ok, true);
  assert.equal(weed.payload.farmLandInfo[0].isGrassParam1, false);
  assert.equal(weed.payload.gp, 2);

  const nextLevelCap = Number(farmUpgradeRows.get(31).Data);
  player.gameState.farm.gp = nextLevelCap - 1;
  player.gameState.farm.totalGp = 40;
  const secondWorm = applyFarmOperation(player, { opType: 2, pos: 0 }, {
    itemTemplates, now: now + 37 * 60_000, config: baseConfig, farmUpgradeRows,
  });
  assert.equal(secondWorm.ok, true);
  assert.equal(secondWorm.payload.gp, nextLevelCap);
  assert.equal(secondWorm.payload.totalGp, 41);

  const tomorrow = farmInfoPayload(player, player, now + 24 * 60 * 60_000);
  assert.equal(tomorrow.gp, 0, 'daily farm GP resets at the UTC day boundary');
  assert.equal(tomorrow.totalGp, 41, 'historical GP is retained');
  assert.equal(tomorrow.farmLandInfo.find((land) => land.pos === 1).itemTemplateId, 2160001,
    'daily reset leaves crops untouched');
});

test('Ranch slots unlock at configured player levels and land upgrades charge the client price', () => {
  const player = account(8, 15, { balens: 100, boundBalens: 0, inventory: [] });
  const first = applyFarmOperation(player, { opType: 10, pos: 1003 }, {
    itemTemplates, now: Date.UTC(2026, 9, 28), config: baseConfig,
  });
  assert.equal(first.ok, true);
  assert.equal(farmInfoPayload(player).farmLandInfo.filter((land) => land.pos >= 1000).length, 4);
  const next = applyFarmOperation(player, { opType: 10, pos: 1004 }, {
    itemTemplates, now: Date.UTC(2026, 9, 28), config: baseConfig,
  });
  assert.equal(next.reason, 'player-level-too-low');

  const upgrade = applyFarmOperation(player, { opType: 9, payType: 0 }, {
    itemTemplates, now: Date.UTC(2026, 9, 28), config: baseConfig,
  });
  assert.equal(landUpgradeCost(1), 18);
  assert.equal(upgrade.ok, true);
  assert.equal(upgrade.cost, 18);
  assert.equal(player.gameState.balens, 82);
  assert.equal(farmInfoPayload(player).landGrades, 2);
});

test('crop plots auto-unlock at their character-level thresholds', () => {
  const levelNine = account(19, 9);
  const levelTen = account(20, 10);
  const levelTwentyFour = account(21, 24);

  assert.equal(farmInfoPayload(levelNine).farmLandInfo.filter((land) => land.pos < 1000).length, 4);
  assert.equal(farmInfoPayload(levelTen).farmLandInfo.filter((land) => land.pos < 1000).length, 5);
  assert.equal(farmInfoPayload(levelTwentyFour).farmLandInfo.filter((land) => land.pos < 1000).length, 7);
});

test('a level-10 plot is already open when the farm is available', () => {
  const player = account(23, 12, { balens: 0, boundBalens: 0, inventory: [] });
  const result = applyFarmOperation(player, { opType: 10, pos: 4, payType: 0 }, {
    itemTemplates, now: Date.UTC(2026, 9, 28), config: baseConfig,
  });

  assert.equal(result.ok, true);
  assert.equal(result.cost, 0);
  assert.equal(player.gameState.balens, 0);
  assert.equal(player.gameState.boundBalens, 0);
  assert.equal(result.payload.farmLandInfo.filter((land) => land.pos < 1000).length, 5);
});

test('paid crop plots use the configured Unbound Balens price and persist', () => {
  const player = account(22, 35, { balens: 500, boundBalens: 250, inventory: [] });
  const result = applyFarmOperation(player, { opType: 10, pos: 9, payType: 1 }, {
    itemTemplates, now: Date.UTC(2026, 9, 28), config: baseConfig,
  });

  assert.equal(result.ok, true);
  assert.equal(result.cost, 300);
  assert.equal(result.currencyChanged, true);
  assert.equal(player.gameState.balens, 200);
  assert.equal(player.gameState.boundBalens, 250);
  assert.equal(result.payload.farmLandInfo.filter((land) => land.pos < 1000).length, 10);
  assert.equal(player.gameState.farm.cropPlotCount, 10);
});

test('friend-farm status and help operations cover crop theft, crop care, and Ranch feeding', () => {
  const now = Date.UTC(2026, 9, 28, 12, 0, 0);
  const actor = account(40, 30, {
    gold: 1000,
    inventory: [{ templateId: 2120500, count: 5, pos: 8, bagType: 1, objectId: 0 }],
  });
  const friend = account(41, 30, { farm: {
    cropPlotCount: 3,
    pastureCount: 3,
    plots: [
      { pos: 0, itemTemplateId: 2160001, matureTime: new Date(now - 60_000).toISOString(),
        rewardCount: 3000, stolenCount: 0, stolenUsers: [] },
      { pos: 1, itemTemplateId: 2160001, plantingTime: new Date(now - 40 * 60_000).toISOString(),
        matureTime: new Date(now + 20 * 60_000).toISOString(), rewardCount: 3000,
        isWormParam1: true, isGrassParam1: false },
    ],
    pastures: [{ pos: 1000, itemTemplateId: 2130201, feedTime: new Date(now - 60_000).toISOString(),
      matureTime: new Date(now - 60_000).toISOString(), feedSate: 0 }],
  } });

  const available = friendFarmState(actor, friend, { itemTemplates, config: baseConfig, now });
  assert.equal(available.isReap, true, 'ripe crop status enables stealing');
  assert.equal(available.isWorm, true, 'active crop hazard status is sent for the helper');
  assert.equal(available.isFeedLivestock, true, 'hungry Ranch status is sent for the helper');

  const stolen = applyFriendFarmOperation(actor, friend, { opType: 5, pos: 0 }, {
    itemTemplates, farmUpgradeRows, config: baseConfig, now,
  });
  assert.equal(stolen.ok, true);
  assert.deepEqual(stolen.reward, { kind: 'gold', itemId: -100, count: 300 });
  assert.equal(actor.gameState.gold, 1000, 'rewards are returned to the packet handler for one-time grant');
  assert.equal(actor.gameState.farm.todayStolenCount, 1);
  assert.equal(friend.gameState.farm.plots[0].rewardCount, 2700);
  assert.deepEqual(friend.gameState.farm.plots[0].stolenUsers, [actor.userId]);

  const cured = applyFriendFarmOperation(actor, friend, { opType: 12, pos: 1 }, {
    itemTemplates, farmUpgradeRows, config: baseConfig, now,
  });
  assert.equal(cured.ok, true, 'the friend Farm UI sends CURE for an infested crop');
  assert.equal(friend.gameState.farm.plots[1].isWormParam1, false);
  assert.equal(actor.gameState.farm.todayFromFriendGp, 1);

  const fed = applyFriendFarmOperation(actor, friend, { opType: 11, pos: 1000 }, {
    itemTemplates, farmUpgradeRows, config: baseConfig, now,
  });
  assert.equal(fed.ok, true);
  assert.deepEqual(fed.forageConsumed, { itemId: 2120500, count: 5 });
  assert.equal(actor.gameState.inventory.some((item) => Number(item.templateId) === 2120500), false);
  assert.equal(actor.gameState.farm.todayFeedCount, 1);
  assert.equal(friend.gameState.farm.pastures[0].feedSate, 1);
  assert.equal(actor.gameState.farm.todayFromFriendGp, 2);

  const noForageActor = account(42, 30, { inventory: [] });
  friend.gameState.farm.pastures[0].feedSate = 0;
  friend.gameState.farm.pastures[0].feedTime = new Date(now - 60_000).toISOString();
  const beforeFriendFarm = JSON.stringify(friend.gameState.farm);
  const rejectedFeed = applyFriendFarmOperation(noForageActor, friend, { opType: 11, pos: 1000 }, {
    itemTemplates, farmUpgradeRows, config: baseConfig, now: now + 601_000,
  });
  assert.equal(rejectedFeed.ok, false);
  assert.equal(rejectedFeed.reason, 'not-enough-forage',
    'a valid daily-limit rejection does not mutate the target farm');
  assert.equal(JSON.stringify(friend.gameState.farm), beforeFriendFarm);
});
