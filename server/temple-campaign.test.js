'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  TEMPLE_CAMPAIGN_ID,
  TEMPLE_FIRST_MAP_ID,
  TEMPLE_SECOND_MAP_ID,
  TEMPLE_ENTRY_STAMINA_COST,
  TEMPLE_MYSTERY_BOX_NODE_ID,
  prepareTempleMysteryBox,
  claimTempleMysteryBox,
  templeCampaignState,
  startTempleRun,
  abandonTempleRun,
  templeRouteCombatNodes,
  visibleTempleNodeIds,
  canFightTempleNode,
  nextTempleTargetNodeId,
  canUseTemplePortal,
  transitionTempleMap,
  completeTempleNode,
} = require('./temple-campaign');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const maps = loadTable('t_s_map');
const campaignRows = loadTable('t_s_campaign');
const campaignNodes = loadTable('t_s_campaigndata')
  .filter((row) => [TEMPLE_FIRST_MAP_ID, TEMPLE_SECOND_MAP_ID].includes(Number(row.CampaignId)));

test('Temple entry follows the shipped predecessor/level gates and campaign stamina rule', () => {
  const campaign = campaignRows.find((row) => Number(row.CampaignId) === TEMPLE_CAMPAIGN_ID);
  assert.equal(Number(campaign.PreCampaignId), 1002);
  assert.equal(Number(campaign.MinLevel), 9);
  assert.deepEqual(maps.filter((row) => Number(row.CampaignId) === TEMPLE_CAMPAIGN_ID)
    .map((row) => Number(row.Id)), [TEMPLE_FIRST_MAP_ID, TEMPLE_SECOND_MAP_ID]);

  assert.equal(startTempleRun({}, {
    grade: 11, stamina: 100, previousCampaignCleared: false,
  }).reason, 'previous-campaign-incomplete');
  assert.equal(startTempleRun({}, {
    grade: 8, stamina: 100, previousCampaignCleared: true,
  }).reason, 'level-too-low');
  assert.equal(startTempleRun({}, {
    grade: 9, stamina: TEMPLE_ENTRY_STAMINA_COST - 1, previousCampaignCleared: true,
  }).reason, 'not-enough-stamina');

  const started = startTempleRun({ baylonPlains: { completed: true } }, {
    grade: 9, stamina: 100, previousCampaignCleared: true, runId: 'temple-test', now: 1000,
  });
  assert.equal(started.ok, true);
  assert.equal(started.staminaAfter, 80);
  assert.equal(templeCampaignState({ templeIbalizeOuter: started.state }).activeRun.mapId,
    TEMPLE_FIRST_MAP_ID);
});

test('Temple route follows the linked release nodes and filters hidden encounters', () => {
  assert.deepEqual(templeRouteCombatNodes(campaignNodes, TEMPLE_FIRST_MAP_ID)
    .map((node) => Number(node.Id)), [103102, 103106]);
  assert.deepEqual(templeRouteCombatNodes(campaignNodes, TEMPLE_SECOND_MAP_ID)
    .map((node) => Number(node.Id)), [103202, 103206, 103205]);
  assert.equal(visibleTempleNodeIds(campaignNodes, TEMPLE_FIRST_MAP_ID).includes(103111), false);
  assert.equal(visibleTempleNodeIds(campaignNodes, TEMPLE_FIRST_MAP_ID).includes(103112), false);
  assert.equal(visibleTempleNodeIds(campaignNodes, TEMPLE_FIRST_MAP_ID).includes(103105), true,
    'the Enchanted Crystal Mine side encounter is present in the visible release rows');
  assert.equal(canFightTempleNode({ templeIbalizeOuter: { activeRun: {
    status: 'active', mapId: TEMPLE_FIRST_MAP_ID, clearedNodeIds: [],
  } } }, campaignNodes.find((node) => Number(node.Id) === 103105), campaignNodes), true);
});

test('Temple route clears to its portal, then Pheora completes the second map', () => {
  const started = startTempleRun({}, {
    grade: 9, stamina: 100, previousCampaignCleared: true, runId: 'route-test',
  });
  let gameState = { templeIbalizeOuter: started.state };
  assert.equal(nextTempleTargetNodeId(gameState, campaignNodes), 103102);
  assert.equal(canUseTemplePortal(gameState, campaignNodes), false);

  for (const nodeId of [103102, 103106]) {
    const node = campaignNodes.find((row) => Number(row.Id) === nodeId);
    const cleared = completeTempleNode(gameState, node, campaignNodes);
    assert.equal(cleared.ok, true);
    gameState = { templeIbalizeOuter: cleared.state };
  }
  assert.equal(nextTempleTargetNodeId(gameState, campaignNodes), 103107);
  assert.equal(canUseTemplePortal(gameState, campaignNodes), true);
  const transition = transitionTempleMap(gameState, TEMPLE_SECOND_MAP_ID, campaignNodes);
  assert.equal(transition.ok, true);
  gameState = { templeIbalizeOuter: transition.state };
  assert.equal(nextTempleTargetNodeId(gameState, campaignNodes), 103202);

  for (const nodeId of [103202, 103206]) {
    const cleared = completeTempleNode(gameState,
      campaignNodes.find((row) => Number(row.Id) === nodeId), campaignNodes);
    assert.equal(cleared.ok, true);
    gameState = { templeIbalizeOuter: cleared.state };
    assert.equal(nextTempleTargetNodeId(gameState, campaignNodes), nodeId === 103202 ? 103206 : 103205);
  }
  const finished = completeTempleNode(gameState,
    campaignNodes.find((row) => Number(row.Id) === 103205), campaignNodes);
  assert.equal(finished.campaignComplete, true);
  assert.equal(finished.state.completed, true);
  assert.equal(finished.state.activeRun.status, 'completed');
});

test('leaving an unfinished Temple run makes its next attempt begin at map one', () => {
  const started = startTempleRun({}, {
    grade: 9, stamina: 100, previousCampaignCleared: true, runId: 'first',
  });
  const abandoned = abandonTempleRun({ templeIbalizeOuter: started.state });
  assert.equal(abandoned.activeRun.status, 'abandoned');
  const next = startTempleRun({ templeIbalizeOuter: abandoned }, {
    grade: 9, stamina: 80, previousCampaignCleared: true, runId: 'second',
  });
  assert.equal(next.ok, true);
  assert.equal(next.state.attempts, 2);
  assert.equal(next.state.activeRun.mapId, TEMPLE_FIRST_MAP_ID);
  assert.deepEqual(next.state.activeRun.clearedNodeIds, []);
});

test('Temple Mystery Box keeps its roll through declines and claims once', () => {
  const started = startTempleRun({}, {
    grade: 9, stamina: 100, previousCampaignCleared: true, runId: 'mystery-box-test',
  });
  const drops = [
    { dropId: 22001, itemId: 2129001, count: 1, isBind: true },
    { dropId: 22001, itemId: 2040106, count: 1, isBind: true },
  ];
  const prepared = prepareTempleMysteryBox({ templeIbalizeOuter: started.state },
    TEMPLE_MYSTERY_BOX_NODE_ID, drops);
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.drops, drops);

  const reopened = prepareTempleMysteryBox({ templeIbalizeOuter: prepared.state },
    TEMPLE_MYSTERY_BOX_NODE_ID, [{ ...drops[0], count: 99 }]);
  assert.deepEqual(reopened.drops, drops,
    'declining or interrupting the popup does not reroll the rewards');

  const claimed = claimTempleMysteryBox({ templeIbalizeOuter: prepared.state },
    TEMPLE_MYSTERY_BOX_NODE_ID);
  assert.equal(claimed.ok, true);
  assert.deepEqual(claimed.drops, drops);
  assert.ok(claimed.state.activeRun.claimedDropNodeIds.includes(TEMPLE_MYSTERY_BOX_NODE_ID));
  assert.equal(claimed.state.activeRun.pendingMysteryBoxDrops, null);
  assert.equal(claimTempleMysteryBox({ templeIbalizeOuter: claimed.state },
    TEMPLE_MYSTERY_BOX_NODE_ID).reason, 'already-claimed');
});
