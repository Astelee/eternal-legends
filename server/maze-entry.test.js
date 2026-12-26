'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dayStartAtReset } = require('./daily-sign');
const { MAZE_VARIANTS, mazeInfoForAccount } = require('./maze-info');
const {
  mazeEntryItemRequirement,
  prepareMazeEntry,
} = require('./maze-entry');
const {
  completeReleaseCampaignNode,
  readRun,
  releaseCampaignExitPortal,
  releaseCampaignRoute,
} = require('./release-campaign');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');

function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} release data exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const campaignRows = loadTable('t_s_campaign');
const mapRows = loadTable('t_s_map');
const nodeRows = loadTable('t_s_campaigndata');
const campaignById = new Map(campaignRows.map((row) => [Number(row.CampaignId), row]));

function mapsFor(campaignId) {
  return mapRows.filter((row) => Number(row.CampaignId) === Number(campaignId))
    .sort((left, right) => Number(left.Id) - Number(right.Id));
}

function inventoryItem(templateId, count, pos = 1, bagType = 1) {
  return { id: pos, templateId, count, bagType, objectId: 0, pos };
}

test('Maze start is a free first entry, Continue reuses the active run, and retries cannot duplicate it', () => {
  const now = Date.parse('2026-10-29T12:00:00.000Z');
  const state = { inventory: [inventoryItem(208008, 4), inventoryItem(208037, 3, 2)] };
  const started = prepareMazeEntry(state, {
    campaignId: 8001,
    chooseIndex: 1,
    isDouble: 2,
    campaign: campaignById.get(8001),
    maps: mapsFor(8001),
    grade: 30,
    stamina: 0,
    runId: 'maze-ground-first',
    now,
  });
  assert.equal(started.ok, true);
  assert.equal(started.mapId, 8001);
  assert.equal(started.staminaAfter, 0, 'Maze entry does not charge campaign stamina');
  assert.equal(started.inventoryChanged, false, 'the client marks the first Ground Maze entry free');
  assert.deepEqual(started.gameState.inventory, state.inventory);
  assert.equal(started.progress.enterCount, 1);
  assert.equal(started.progress.towerIndex, 1);

  const continued = prepareMazeEntry(started.gameState, {
    campaignId: 8001,
    chooseIndex: 0,
    isDouble: 2,
    campaign: campaignById.get(8001),
    maps: mapsFor(8001),
    grade: 30,
    stamina: 0,
    now,
  });
  assert.equal(continued.ok, true);
  assert.equal(continued.continueRun, true);
  assert.equal(continued.mapId, 8001);
  assert.equal(continued.progress.enterCount, 1);
  assert.equal(readRun(continued.gameState, 8001).activeRun.attempt, 1);

  const duplicateStart = prepareMazeEntry(started.gameState, {
    campaignId: 8001,
    chooseIndex: 1,
    campaign: campaignById.get(8001),
    maps: mapsFor(8001),
    grade: 30,
    stamina: 0,
    now,
  });
  assert.equal(duplicateStart.ok, false);
  assert.equal(duplicateStart.reason, 'active-run-exists');
});

test('native Continue resumes the saved floor in all three Maze panels', () => {
  const now = Date.parse('2026-10-29T12:00:00.000Z');
  for (const [index, variant] of MAZE_VARIANTS) {
    const maps = mapsFor(variant.campaignId);
    const mapIndex = Math.min(3, maps.length - 1);
    const map = maps[mapIndex];
    const gameState = {
      mazeProgress: { [index]: {
        enterCount: 1,
        maxEnterCount: 1,
        dailyResetAt: dayStartAtReset(now),
        maxIndex: mapIndex,
        towerIndex: mapIndex + 1,
      } },
      releaseCampaignRuns: { [variant.campaignId]: {
        attempts: 1,
        completed: false,
        activeRun: {
          runId: `maze-continue-${variant.campaignId}`,
          attempt: 1,
          status: 'active',
          mapId: Number(map.Id),
          mapIds: maps.slice(mapIndex).map((row) => Number(row.Id)),
          mapIndex: 0,
          clearedNodeIds: [],
        },
      } },
    };

    const info = mazeInfoForAccount({ gameState }, index,
      new Map([[variant.campaignId, campaignById.get(variant.campaignId)]]), now);
    assert.equal(info.towerIndex, mapIndex + 1,
      `Maze ${variant.campaignId} exposes its native Continue button`);

    const continued = prepareMazeEntry(gameState, {
      campaignId: variant.campaignId,
      chooseIndex: 0,
      campaign: campaignById.get(variant.campaignId),
      maps,
      grade: 80,
      stamina: 0,
      now,
    });
    assert.equal(continued.ok, true, `Maze ${variant.campaignId} accepts Continue`);
    assert.equal(continued.continueRun, true);
    assert.equal(continued.mapId, Number(map.Id),
      `Maze ${variant.campaignId} resumes at its saved floor`);
    assert.equal(continued.progress.enterCount, 1,
      `Maze ${variant.campaignId} Continue does not spend another daily entry`);
  }
});

test('Maze entry enforces per-day limits and resets stale counts at the daily boundary', () => {
  const now = Date.parse('2026-10-29T05:01:00.000Z');
  const campaign = campaignById.get(8001);
  const maps = mapsFor(8001);
  const limitedState = { mazeProgress: { 0: {
    enterCount: 1,
    maxEnterCount: 1,
    dailyResetAt: dayStartAtReset(now),
  } } };
  const limited = prepareMazeEntry(limitedState, {
    campaignId: 8001, chooseIndex: 1, campaign, maps, grade: 30, stamina: 0, now,
  });
  assert.equal(limited.ok, false);
  assert.equal(limited.reason, 'daily-entry-limit');

  const newDay = prepareMazeEntry({ mazeProgress: { 0: {
    enterCount: 1,
    maxEnterCount: 1,
    dailyResetAt: dayStartAtReset(now) - 86_400_000,
  } } }, {
    campaignId: 8001, chooseIndex: 1, campaign, maps, grade: 30, stamina: 0, now,
    runId: 'maze-ground-next-day',
  });
  assert.equal(newDay.ok, true);
  assert.equal(newDay.progress.enterCount, 1);
  assert.equal(newDay.progress.dailyResetAt, dayStartAtReset(now));
  assert.equal(mazeInfoForAccount({ gameState: newDay.gameState }, 0,
    new Map([[8001, campaign]]), now).enterCount, 1);
});

test('Maze item costs match the shipped Start flow and consume across main-bag stacks only', () => {
  const ground = { maxIndex: 2, towerIndex: 2 };
  assert.deepEqual(mazeEntryItemRequirement(0, 2, ground), { itemId: 208008, count: 1 });
  assert.equal(mazeEntryItemRequirement(0, 1, ground), null);
  assert.deepEqual(mazeEntryItemRequirement(1, 1, {}), { itemId: 208008, count: 1 });
  assert.deepEqual(mazeEntryItemRequirement(2, 1, {}), { itemId: 208037, count: 3 });

  const now = Date.parse('2026-10-29T12:00:00.000Z');
  const groundState = {
    inventory: [inventoryItem(208008, 1, 1), inventoryItem(208008, 1, 2),
      inventoryItem(208008, 9, 3, 0)],
    mazeProgress: { 0: {
      maxIndex: 2, towerIndex: 2, maxEnterCount: 2, enterCount: 0,
      dailyResetAt: dayStartAtReset(now),
    } },
    releaseCampaignRuns: { 8001: { attempts: 1, completed: true,
      activeRun: { status: 'completed', mapId: 8002, mapIds: [8002] } } },
  };
  const groundStart = prepareMazeEntry(groundState, {
    campaignId: 8001, chooseIndex: 1, isDouble: 2,
    campaign: campaignById.get(8001), maps: mapsFor(8001), grade: 30, stamina: 25, now,
  });
  assert.equal(groundStart.ok, true);
  assert.equal(groundStart.mapId, 8003, 'a new attempt starts on the next uncleared floor');
  assert.equal(groundStart.consumedItem.count, 1);
  assert.deepEqual(groundStart.gameState.inventory.map((item) => [item.pos, item.count]), [[2, 1], [3, 9]]);

  const abyssState = { inventory: [inventoryItem(208008, 1)] };
  const abyssStart = prepareMazeEntry(abyssState, {
    campaignId: 8101, chooseIndex: 1, isDouble: 1,
    campaign: campaignById.get(8101), maps: mapsFor(8101), grade: 30, stamina: 0, now,
  });
  assert.equal(abyssStart.ok, true);
  assert.deepEqual(abyssStart.consumedItem, { itemId: 208008, count: 1 });
  assert.deepEqual(abyssStart.gameState.inventory, []);

  const purgatoryState = { inventory: [inventoryItem(208037, 2), inventoryItem(208037, 1, 2)] };
  const purgatoryStart = prepareMazeEntry(purgatoryState, {
    campaignId: 8301, chooseIndex: 1, isDouble: 1,
    campaign: campaignById.get(8301), maps: mapsFor(8301), grade: 80, stamina: 0, now,
  });
  assert.equal(purgatoryStart.ok, true);
  assert.deepEqual(purgatoryStart.consumedItem, { itemId: 208037, count: 3 });
  assert.deepEqual(purgatoryStart.gameState.inventory, []);
  assert.deepEqual(purgatoryState.inventory.map((item) => item.count), [2, 1], 'input is not mutated');
});

test('Maze level and missing-item failures preserve all saved data', () => {
  const now = Date.parse('2026-10-29T12:00:00.000Z');
  const lowLevelState = { inventory: [inventoryItem(208037, 3)] };
  const lowLevelBefore = structuredClone(lowLevelState);
  const lowLevel = prepareMazeEntry(lowLevelState, {
    campaignId: 8301, chooseIndex: 1, campaign: campaignById.get(8301),
    maps: mapsFor(8301), grade: 79, stamina: 0, now,
  });
  assert.equal(lowLevel.reason, 'level-too-low');
  assert.deepEqual(lowLevelState, lowLevelBefore);

  const missingItemState = { inventory: [inventoryItem(208037, 2)] };
  const missingBefore = structuredClone(missingItemState);
  const missing = prepareMazeEntry(missingItemState, {
    campaignId: 8301, chooseIndex: 1, campaign: campaignById.get(8301),
    maps: mapsFor(8301), grade: 80, stamina: 0, now,
  });
  assert.equal(missing.reason, 'required-entry-item-missing');
  assert.deepEqual(missing.itemRequirement, { itemId: 208037, count: 3 });
  assert.deepEqual(missingItemState, missingBefore);
});

test('all shipped Maze floors have a route and a native exit; hero-only floor bosses clear correctly', () => {
  const mazeCampaignIds = new Set([...MAZE_VARIANTS.values()].map((variant) => variant.campaignId));
  for (const variant of MAZE_VARIANTS.values()) {
    const maps = mapsFor(variant.campaignId);
    assert.equal(maps.length, variant.maxFloor);
    for (const map of maps) {
      const nodes = nodeRows.filter((row) => Number(row.CampaignId) === Number(map.Id));
      assert.ok(releaseCampaignRoute(nodes, map.Id).length > 0, `${map.Id} has a combat route`);
      assert.ok(releaseCampaignExitPortal(nodes, map.Id), `${map.Id} has an exit portal`);
    }
  }

  assert.deepEqual([...mazeCampaignIds], [8001, 8101, 8301]);
  const campaignId = 8301;
  const lastMap = mapsFor(campaignId).at(-1);
  const lastFloorNodes = nodeRows.filter((row) => Number(row.CampaignId) === Number(lastMap.Id));
  const boss = releaseCampaignRoute(lastFloorNodes, lastMap.Id).at(-1);
  assert.equal(Number(boss.MasterType), 42);
  const gameState = {
    releaseCampaignRuns: { [campaignId]: { attempts: 1, completed: false, activeRun: {
      runId: 'maze-last-floor', attempt: 1, status: 'active', mapId: Number(lastMap.Id),
      mapIds: [Number(lastMap.Id)], mapIndex: 0, clearedNodeIds: [], enteredAt: 1,
    } } },
  };
  const complete = completeReleaseCampaignNode(gameState, campaignId, boss, lastFloorNodes,
    { terminalMasterTypes: [41, 42] });
  assert.equal(complete.ok, true);
  assert.equal(complete.campaignComplete, true);
  assert.equal(readRun(complete.gameState, campaignId).completed, true);
});
