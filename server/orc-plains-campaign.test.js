'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ORC_PLAINS_CAMPAIGN_ID,
  ORC_PLAINS_MAP_IDS,
  ORC_PLAINS_ENTRY_MIN_GRADE,
  ORC_PLAINS_ENTRY_STAMINA_COST,
  ORC_PLAINS_MYSTERY_BOX_NODE_ID,
  ORC_PLAINS_MYSTERY_BOX_KEY_ITEM_ID,
  orcPlainsCampaignState,
  startOrcPlainsRun,
  abandonOrcPlainsRun,
  orcPlainsRouteCombatNodes,
  canFightOrcPlainsNode,
  nextOrcPlainsTargetNodeId,
  canUseOrcPlainsPortal,
  transitionOrcPlainsMap,
  completeOrcPlainsNode,
  visibleOrcPlainsNodeIds,
  prepareOrcPlainsMysteryBox,
  claimOrcPlainsMysteryBox,
} = require('./orc-plains-campaign');

function shippedCampaignData() {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const filename = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(filename, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[table];
  };
  return {
    campaign: load('t_s_campaign').find((row) => Number(row.CampaignId) === ORC_PLAINS_CAMPAIGN_ID),
    maps: load('t_s_map').filter((row) => ORC_PLAINS_MAP_IDS.includes(Number(row.Id))),
    nodes: load('t_s_campaigndata').filter((row) => ORC_PLAINS_MAP_IDS.includes(Number(row.CampaignId))),
  };
}

test('Orc Plains entry is gated by its shipped campaign, level, prerequisite, and stamina', () => {
  const { campaign, maps } = shippedCampaignData();
  assert.ok(campaign, 'the bundled campaign row exists');
  assert.deepEqual(maps.map((row) => Number(row.Id)), [...ORC_PLAINS_MAP_IDS]);
  assert.equal(Number(campaign.MinLevel), ORC_PLAINS_ENTRY_MIN_GRADE);
  assert.equal(Number(campaign.PreCampaignId), 1004);
  for (const map of maps) assert.equal(Number(map.MinLevel), ORC_PLAINS_ENTRY_MIN_GRADE);

  assert.equal(startOrcPlainsRun({}, {
    grade: 13, stamina: 200, previousCampaignCleared: false,
  }).reason, 'previous-campaign-incomplete');
  assert.equal(startOrcPlainsRun({}, {
    grade: 12, stamina: 200, previousCampaignCleared: true,
  }).reason, 'level-too-low');
  assert.equal(startOrcPlainsRun({}, {
    grade: 13, stamina: 19, previousCampaignCleared: true,
  }).reason, 'not-enough-stamina');

  const entered = startOrcPlainsRun({}, {
    grade: 13,
    stamina: 200,
    runId: 'orc-attempt-1',
    now: 500,
    previousCampaignCleared: true,
  });
  assert.equal(entered.ok, true);
  assert.equal(entered.staminaAfter, 200 - ORC_PLAINS_ENTRY_STAMINA_COST);
  assert.deepEqual(entered.state.activeRun, {
    runId: 'orc-attempt-1',
    attempt: 1,
    status: 'active',
    mapId: 1081,
    clearedNodeIds: [],
    claimedDropNodeIds: [],
    pendingMysteryBoxDrops: null,
    enteredAt: 500,
  });
});

test('Orc Plains follows the three shipped routes and unlocks portals in order', () => {
  const { nodes } = shippedCampaignData();
  const expectedRoutes = new Map([
    [1081, [108102, 108107]],
    [1082, [108203]],
    [1083, [108303, 108304]],
  ]);
  for (const [mapId, expected] of expectedRoutes) {
    assert.deepEqual(
      orcPlainsRouteCombatNodes(nodes, mapId).map((row) => Number(row.Id)),
      expected,
      `map ${mapId} follows the release NextNodeIds links`,
    );
  }

  const started = startOrcPlainsRun({}, {
    grade: 13, stamina: 200, previousCampaignCleared: true, runId: 'orc-route', now: 1000,
  }).state;
  let gameState = { orcPlains: started };
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108102);
  const first = nodes.find((row) => Number(row.Id) === 108102);
  assert.equal(canFightOrcPlainsNode(gameState, first, nodes), true);
  assert.equal(completeOrcPlainsNode(gameState, first, nodes).campaignComplete, false);
  gameState.orcPlains = completeOrcPlainsNode(gameState, first, nodes).state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108107);
  assert.equal(canUseOrcPlainsPortal(gameState, nodes, 108106), false);

  const second = nodes.find((row) => Number(row.Id) === 108107);
  gameState.orcPlains = completeOrcPlainsNode(gameState, second, nodes).state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108106);
  assert.equal(canUseOrcPlainsPortal(gameState, nodes, 108106), true);
  let transition = transitionOrcPlainsMap(gameState, 1082, nodes, 108106);
  assert.equal(transition.ok, true);
  gameState.orcPlains = transition.state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108203);

  const third = nodes.find((row) => Number(row.Id) === 108203);
  gameState.orcPlains = completeOrcPlainsNode(gameState, third, nodes).state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108207);
  assert.equal(canUseOrcPlainsPortal(gameState, nodes, 108207), true);
  transition = transitionOrcPlainsMap(gameState, 1083, nodes, 108207);
  assert.equal(transition.ok, true);
  gameState.orcPlains = transition.state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108303);

  const fourth = nodes.find((row) => Number(row.Id) === 108303);
  gameState.orcPlains = completeOrcPlainsNode(gameState, fourth, nodes).state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), 108304);
  assert.equal(orcPlainsCampaignState(gameState).completed, false);
  const boss = nodes.find((row) => Number(row.Id) === 108304);
  const result = completeOrcPlainsNode(gameState, boss, nodes);
  assert.equal(result.ok, true);
  assert.equal(result.campaignComplete, true);
  assert.equal(result.state.completed, true);
  assert.equal(result.state.activeRun.status, 'completed');
  gameState.orcPlains = result.state;
  assert.equal(nextOrcPlainsTargetNodeId(gameState, nodes), null);
});

test('Orc Plains rejects out-of-map, duplicate, hidden, and premature completion', () => {
  const { nodes } = shippedCampaignData();
  const started = startOrcPlainsRun({}, {
    grade: 13, stamina: 100, previousCampaignCleared: true,
  }).state;
  const gameState = { orcPlains: started };
  const offRoute = nodes.find((row) => Number(row.Id) === 108103);
  assert.equal(canFightOrcPlainsNode(gameState, offRoute, nodes), true,
    'visible side combat nodes remain fightable');
  const cacheClear = completeOrcPlainsNode(gameState, offRoute, nodes);
  assert.equal(cacheClear.campaignComplete, false);
  assert.ok(visibleOrcPlainsNodeIds(nodes, 1081, { orcPlains: cacheClear.state })
    .includes(108104), 'the treasure cache release row unlocks its first hidden encounter');
  assert.ok(visibleOrcPlainsNodeIds(nodes, 1081, { orcPlains: cacheClear.state })
    .includes(108105), 'the treasure cache release row unlocks its second hidden encounter');
  assert.equal(canFightOrcPlainsNode({ orcPlains: cacheClear.state },
    nodes.find((row) => Number(row.Id) === 108104), nodes), true);

  const offMap = nodes.find((row) => Number(row.Id) === 108203);
  assert.equal(canFightOrcPlainsNode(gameState, offMap, nodes), false);
  assert.equal(completeOrcPlainsNode(gameState, offMap, nodes).reason, 'invalid-node');
  assert.equal(transitionOrcPlainsMap(gameState, 1083, nodes, 108106).reason, 'portal-locked');

  const abandoned = abandonOrcPlainsRun(gameState);
  assert.equal(abandoned.activeRun.status, 'abandoned');
  assert.equal(nextOrcPlainsTargetNodeId({ orcPlains: abandoned }, nodes), null);
});

test('Orc Plains Mystery Box persists its weighted drops and claims the key once', () => {
  const { nodes } = shippedCampaignData();
  const started = startOrcPlainsRun({}, {
    grade: 13, stamina: 100, previousCampaignCleared: true,
  }).state;
  const mapTwo = {
    ...started,
    activeRun: { ...started.activeRun, mapId: ORC_PLAINS_MAP_IDS[1] },
  };
  const gameState = { orcPlains: mapTwo };
  const box = nodes.find((row) => Number(row.Id) === ORC_PLAINS_MYSTERY_BOX_NODE_ID);
  assert.equal(Number(box.Param2), ORC_PLAINS_MYSTERY_BOX_KEY_ITEM_ID,
    'the key requirement matches the shipped node configuration');
  const drops = [{ dropId: 22001, itemId: 2129001, count: 1, isBind: true }];
  const prepared = prepareOrcPlainsMysteryBox(gameState, ORC_PLAINS_MYSTERY_BOX_NODE_ID, drops);
  assert.equal(prepared.ok, true);
  gameState.orcPlains = prepared.state;
  const retried = prepareOrcPlainsMysteryBox(gameState, ORC_PLAINS_MYSTERY_BOX_NODE_ID,
    [{ dropId: 22001, itemId: 2040106, count: 1, isBind: true }]);
  assert.deepEqual(retried.drops, drops, 'retrying the prompt keeps the original reward roll');
  const claimed = claimOrcPlainsMysteryBox({ orcPlains: retried.state },
    ORC_PLAINS_MYSTERY_BOX_NODE_ID);
  assert.equal(claimed.ok, true);
  assert.deepEqual(claimed.drops, drops);
  assert.equal(claimOrcPlainsMysteryBox({ orcPlains: claimed.state },
    ORC_PLAINS_MYSTERY_BOX_NODE_ID).reason, 'already-claimed');
});
