'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WORG_MAP_ID } = require('./worg-campaign');
const { DUNGEON_MAP_IDS, recoverInterruptedCampaignSession } = require('./campaign-session');

test('recovery abandons unfinished dungeon attempts and removes their saved map positions', () => {
  const gameState = {
    gold: 9876,
    worgLair: { firstClear: true, activeRun: { status: 'first-clear', clearedNodeIds: [102102] } },
    baylonPlains: { activeRun: { status: 'active', clearedNodeIds: [114102] } },
    campaignPositions: {
      [WORG_MAP_ID]: { x: 840, y: 640 },
      1141: { x: 120, y: 300 },
      10002: { x: 640, y: 300 },
    },
  };

  const result = recoverInterruptedCampaignSession(gameState);

  assert.equal(result.changed, true);
  assert.deepEqual(result.abandonedCampaigns, ['worgLair', 'baylonPlains']);
  assert.deepEqual(result.removedMapIds, [WORG_MAP_ID, 1141]);
  assert.equal(result.gameState.worgLair.firstClear, true);
  assert.equal(result.gameState.worgLair.activeRun.status, 'abandoned');
  assert.equal(result.gameState.baylonPlains.activeRun.status, 'abandoned');
  assert.deepEqual(result.gameState.campaignPositions, { 10002: { x: 640, y: 300 } });
  assert.equal(result.gameState.gold, 9876);
  assert.equal(gameState.worgLair.activeRun.status, 'first-clear', 'input state is not mutated');
});

test('recovery preserves a pending Worg boss reward but still abandons other dungeon attempts', () => {
  const gameState = {
    worgLair: { bossDefeated: true, activeRun: { status: 'boss-defeated' } },
    templeIbalizeOuter: { activeRun: { status: 'active' } },
    campaignPositions: { [WORG_MAP_ID]: { x: 480, y: 260 }, 1031: { x: 20, y: 30 } },
  };

  const result = recoverInterruptedCampaignSession(gameState);

  assert.equal(result.pendingWorgReward, true);
  assert.equal(result.gameState.worgLair.activeRun.status, 'boss-defeated');
  assert.deepEqual(result.gameState.campaignPositions, {
    [WORG_MAP_ID]: { x: 480, y: 260 },
  });
  assert.equal(result.gameState.templeIbalizeOuter.activeRun.status, 'abandoned');
});

test('recovery is idempotent for characters already outside supported dungeons', () => {
  const gameState = {
    completedCampaignIds: [1001],
    campaignPositions: { 10002: { x: 640, y: 300 } },
  };

  const result = recoverInterruptedCampaignSession(gameState);

  assert.equal(result.changed, false);
  assert.equal(result.gameState, gameState);
  assert.equal(DUNGEON_MAP_IDS.includes(10002), false);
});

test('recovery abandons release-data campaign runs and clears every saved chapter map position', () => {
  const gameState = {
    releaseCampaignRuns: {
      1007: { attempts: 1, activeRun: { status: 'active', mapId: 1182, mapIds: [1181, 1182] } },
      1006: { attempts: 1, activeRun: { status: 'completed', mapId: 1161, mapIds: [1161] } },
    },
    campaignPositions: { 1181: { x: 20, y: 30 }, 1182: { x: 40, y: 50 }, 1161: { x: 60, y: 70 } },
  };
  const result = recoverInterruptedCampaignSession(gameState);
  assert.equal(result.changed, true);
  assert.deepEqual(result.abandonedCampaigns, ['release:1007']);
  assert.deepEqual(result.removedMapIds, [1181, 1182]);
  assert.equal(result.gameState.releaseCampaignRuns[1007].activeRun.status, 'abandoned');
  assert.equal(result.gameState.releaseCampaignRuns[1006].activeRun.status, 'completed');
  assert.deepEqual(result.gameState.campaignPositions, { 1161: { x: 60, y: 70 } });
});

test('recovery preserves active solo Maze floors and their saved map positions for Continue', () => {
  const gameState = {
    releaseCampaignRuns: {
      8001: { attempts: 1, activeRun: { status: 'active', mapId: 8002, mapIds: [8002, 8003] } },
      8101: { attempts: 1, activeRun: { status: 'active', mapId: 8101, mapIds: [8101, 8102] } },
      8301: { attempts: 1, activeRun: { status: 'active', mapId: 8301, mapIds: [8301, 8302] } },
    },
    campaignPositions: {
      8002: { x: 120, y: 80 },
      8101: { x: 160, y: 80 },
      8301: { x: 200, y: 80 },
    },
  };

  const result = recoverInterruptedCampaignSession(gameState);

  assert.equal(result.changed, false);
  assert.equal(result.gameState, gameState);
  assert.deepEqual(result.abandonedCampaigns, []);
  assert.deepEqual(result.removedMapIds, []);
});

test('recovery preserves a preserved multiplayer run and its map position but still abandons the rest', () => {
  const gameState = {
    releaseCampaignRuns: {
      // Hall of Heroes 9000: the player relogged out of a live room.
      9000: {
        attempts: 1,
        activeRun: { status: 'active', mapId: 2091, mapIds: [2091, 2092], clearedNodeIds: [209102, 209103, 209104] },
      },
      1007: { attempts: 1, activeRun: { status: 'active', mapId: 1182, mapIds: [1181, 1182] } },
    },
    campaignPositions: { 2091: { x: 1090, y: 570 }, 1181: { x: 20, y: 30 }, 1182: { x: 40, y: 50 } },
  };

  const result = recoverInterruptedCampaignSession(gameState, { preserveReleaseCampaignIds: [9000] });

  assert.equal(result.changed, true);
  assert.deepEqual(result.abandonedCampaigns, ['release:1007']);
  assert.deepEqual(result.removedMapIds, [1181, 1182]);
  assert.equal(result.gameState.releaseCampaignRuns[9000].activeRun.status, 'active');
  assert.deepEqual(result.gameState.releaseCampaignRuns[9000].activeRun.clearedNodeIds,
    [209102, 209103, 209104]);
  assert.deepEqual(result.gameState.campaignPositions, { 2091: { x: 1090, y: 570 } });
  assert.equal(result.gameState.releaseCampaignRuns[1007].activeRun.status, 'abandoned');
});
