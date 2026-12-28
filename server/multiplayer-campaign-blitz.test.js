'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  canBlitzRoom,
  planMultiplayerBlitzRun,
} = require('./multiplayer-campaign-blitz');
const { isReleaseCampaignFloorSequence } = require('./release-campaign');

function releaseConfigTable(table) {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
  assert.ok(file, `the bundled ${table} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
}

const campaigns = releaseConfigTable('t_s_campaign');
const maps = releaseConfigTable('t_s_map');
const nodes = releaseConfigTable('t_s_campaigndata');

function contextFor(campaignId) {
  const campaign = campaigns.find((row) => Number(row.CampaignId) === Number(campaignId));
  assert.ok(campaign, `campaign ${campaignId} exists in release data`);
  const declaredMapIds = String(campaign.MapIds || '').split(/[|,;]/)
    .map(Number).filter((id) => Number.isInteger(id) && id > 0);
  const mapIds = declaredMapIds.length ? declaredMapIds
    : maps.filter((row) => Number(row.CampaignId) === Number(campaignId))
      .map((row) => Number(row.Id)).filter((id) => id > 0);
  const campaignMaps = mapIds.map((mapId) => maps.find((row) => Number(row.Id) === mapId));
  assert.ok(campaignMaps.length > 0 && campaignMaps.every(Boolean),
    `campaign ${campaignId} has all declared maps`);
  return {
    campaignId: Number(campaignId),
    campaign,
    map: campaignMaps[0],
    maps: campaignMaps,
    mapIds,
    nodes: nodes.filter((row) => mapIds.includes(Number(row.CampaignId)))
      .filter((row) => Number(row.NodeState) !== 8
        || Number(row.MasterType) === 62
        || isReleaseCampaignFloorSequence(nodes, Number(row.CampaignId))),
  };
}

test('solo room Blitz is allowed without Pronto; multiplayer waits for every other member', () => {
  const solo = {
    ownerUserId: 10,
    roomPlayer: [{ playerId: 10, playerState: 2 }],
  };
  assert.equal(canBlitzRoom(solo, 10).ok, true);

  const duo = {
    ownerUserId: 10,
    roomPlayer: [
      { playerId: 10, playerState: 2 },
      { playerId: 20, playerState: 2 },
    ],
  };
  assert.equal(canBlitzRoom(duo, 10).reason, 'member-not-ready');
  duo.roomPlayer[1].playerState = 1;
  assert.equal(canBlitzRoom(duo, 10).ok, true);
  assert.equal(canBlitzRoom(duo, 20).reason, 'member-not-ready',
    'the requester is not required to be ready, but the other participant is');
});

test('Hall of Heroes Blitz completes every floor through the native release progression engine', () => {
  const context = contextFor(9000);
  assert.deepEqual(context.mapIds, [2091, 2092],
    'the test dungeon has two maps and must not stop after the first');
  const result = planMultiplayerBlitzRun({
    gameState: {},
    context,
    grade: 30,
    stamina: 100,
    staminaCost: 0,
    previousCampaignCleared: true,
    runId: 'test-hall-blitz',
    now: 1_800_000_000_000,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.gameState.releaseCampaignRuns['9000'].completed, true);
  assert.equal(result.gameState.releaseCampaignRuns['9000'].activeRun.status, 'completed');
  const clearedMaps = new Set(result.clearedNodeIds.map((id) => {
    const node = context.nodes.find((row) => Number(row.Id) === Number(id));
    return Number(node && node.CampaignId);
  }));
  assert.deepEqual([...clearedMaps].sort((a, b) => a - b), [2091, 2092],
    'the Blitz clears combat encounters on both floors');
});

test('Guard War Blitz traverses all five release floors and preserves its boss completion rule', () => {
  const context = contextFor(5911);
  assert.equal(context.mapIds.length, 5);
  const result = planMultiplayerBlitzRun({
    gameState: {},
    context,
    grade: 80,
    stamina: 100,
    staminaCost: 0,
    previousCampaignCleared: true,
    runId: 'test-guard-war-blitz',
    now: 1_800_000_000_001,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.gameState.releaseCampaignRuns['5911'].completed, true);
  const clearedMaps = new Set(result.clearedNodeIds.map((id) => {
    const node = context.nodes.find((row) => Number(row.Id) === Number(id));
    return Number(node && node.CampaignId);
  }));
  assert.equal(clearedMaps.size, 5, 'all five floors are represented in the cleared route');
});

test('Spire Blitz uses its dedicated wave-run state rather than generic campaign progression', () => {
  const context = contextFor(8201);
  const result = planMultiplayerBlitzRun({
    gameState: {},
    context,
    grade: 60,
    stamina: 100,
    previousCampaignCleared: true,
    runId: 'test-spire-blitz',
    now: 1_800_000_000_002,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.campaignType, 'spire-dungeon');
  assert.equal(result.gameState.spireDungeonRuns['8201'].completed, true);
  assert.ok(result.clearedNodeIds.length > 0);
});

test('Blitz validates normal entry stamina and does not mutate the caller state on rejection', () => {
  const context = contextFor(9000);
  const original = { gold: 123, releaseCampaignRuns: {} };
  const result = planMultiplayerBlitzRun({
    gameState: original,
    context,
    grade: 30,
    stamina: 0,
    staminaCost: 20,
    previousCampaignCleared: true,
    runId: 'test-insufficient-stamina',
    now: 1_800_000_000_003,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not-enough-stamina');
  assert.deepEqual(original, { gold: 123, releaseCampaignRuns: {} });
});
