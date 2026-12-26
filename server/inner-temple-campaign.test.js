'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  INNER_TEMPLE_CAMPAIGN_ID,
  INNER_TEMPLE_MAP_ID,
  INNER_TEMPLE_ENTRY_MIN_GRADE,
  INNER_TEMPLE_ENTRY_STAMINA_COST,
  INNER_TEMPLE_SILVER_CHEST_NODE_ID,
  INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
  innerTempleCampaignState,
  startInnerTempleRun,
  abandonInnerTempleRun,
  innerTempleRouteCombatNodes,
  visibleInnerTempleNodeIds,
  canFightInnerTempleNode,
  nextInnerTempleTargetNodeId,
  prepareInnerTempleChest,
  claimInnerTempleChest,
  prepareInnerTempleMysteryBox,
  claimInnerTempleMysteryBox,
  completeInnerTempleNode,
} = require('./inner-temple-campaign');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const campaigns = loadTable('t_s_campaign');
const maps = loadTable('t_s_map');
const nodes = loadTable('t_s_campaigndata')
  .filter((row) => Number(row.CampaignId) === INNER_TEMPLE_MAP_ID);

test('Inner Temple entry uses the shipped predecessor and level gates plus 20 stamina', () => {
  const campaign = campaigns.find((row) => Number(row.CampaignId) === INNER_TEMPLE_CAMPAIGN_ID);
  assert.equal(Number(campaign.PreCampaignId), 1003);
  assert.equal(Number(campaign.MinLevel), INNER_TEMPLE_ENTRY_MIN_GRADE);
  assert.deepEqual(maps.filter((row) => Number(row.CampaignId) === INNER_TEMPLE_CAMPAIGN_ID)
    .map((row) => Number(row.Id)), [INNER_TEMPLE_MAP_ID]);
  assert.equal(fs.existsSync(path.resolve(__dirname, '..', 'res', 'animation', 'maps', '1061')),
    true, 'the client map terrain bundle exists locally');

  assert.equal(startInnerTempleRun({}, {
    grade: 13, stamina: 100, previousCampaignCleared: false,
  }).reason, 'previous-campaign-incomplete');
  assert.equal(startInnerTempleRun({}, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE - 1, stamina: 100, previousCampaignCleared: true,
  }).reason, 'level-too-low');
  assert.equal(startInnerTempleRun({}, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: INNER_TEMPLE_ENTRY_STAMINA_COST - 1,
    previousCampaignCleared: true,
  }).reason, 'not-enough-stamina');

  const started = startInnerTempleRun({ templeIbalizeOuter: { completed: true } }, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: 100,
    previousCampaignCleared: true,
    runId: 'inner-temple-test',
    now: 2000,
  });
  assert.equal(started.ok, true);
  assert.equal(started.staminaAfter, 80);
  assert.equal(innerTempleCampaignState({ templeIbalizeInner: started.state }).activeRun.mapId,
    INNER_TEMPLE_MAP_ID);
});

test('Inner Temple route follows the release links and exposes noncombat map nodes safely', () => {
  assert.deepEqual(innerTempleRouteCombatNodes(nodes).map((node) => Number(node.Id)),
    [106103, 106104, 106107, 106109]);
  const visible = visibleInnerTempleNodeIds(nodes);
  assert.ok(visible.includes(106110), 'the Silver Treasure Chest node remains visible');
  assert.ok(visible.includes(106112), 'the Mystery Box node remains visible');
  assert.equal(canFightInnerTempleNode({ templeIbalizeInner: { activeRun: {
    status: 'active', mapId: INNER_TEMPLE_MAP_ID, clearedNodeIds: [],
  } } }, nodes.find((node) => Number(node.Id) === 106110), nodes), false,
  'noncombat chests are never passed to the battle builder');
});

test('Inner Temple advances each linked battle to the Divine Statue boss and records completion', () => {
  const started = startInnerTempleRun({}, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: 100,
    previousCampaignCleared: true,
    runId: 'inner-temple-route-test',
  });
  let gameState = { templeIbalizeInner: started.state };
  assert.equal(nextInnerTempleTargetNodeId(gameState, nodes), 106103);

  for (const [index, nodeId] of [106103, 106104, 106107, 106109].entries()) {
    const node = nodes.find((row) => Number(row.Id) === nodeId);
    assert.equal(canFightInnerTempleNode(gameState, node, nodes), true);
    const cleared = completeInnerTempleNode(gameState, node, nodes);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.campaignComplete, index === 3);
    gameState = { templeIbalizeInner: cleared.state };
    assert.equal(nextInnerTempleTargetNodeId(gameState, nodes), [106104, 106107, 106109, null][index]);
  }
  assert.equal(innerTempleCampaignState(gameState).completed, true);
  assert.equal(innerTempleCampaignState(gameState).activeRun.status, 'completed');
  assert.equal(canFightInnerTempleNode(gameState,
    nodes.find((node) => Number(node.Id) === 106109), nodes), false);
});

test('leaving Inner Temple abandons the attempt and the next entry resets to its first node', () => {
  const started = startInnerTempleRun({}, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: 100,
    previousCampaignCleared: true,
    runId: 'first',
  });
  const midway = completeInnerTempleNode({ templeIbalizeInner: started.state },
    nodes.find((node) => Number(node.Id) === 106103), nodes);
  const abandoned = abandonInnerTempleRun({ templeIbalizeInner: midway.state });
  assert.equal(abandoned.activeRun.status, 'abandoned');
  const next = startInnerTempleRun({ templeIbalizeInner: abandoned }, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: 80,
    previousCampaignCleared: true,
    runId: 'second',
  });
  assert.equal(next.ok, true);
  assert.equal(next.state.attempts, 2);
  assert.deepEqual(next.state.activeRun.clearedNodeIds, []);
  assert.equal(nextInnerTempleTargetNodeId({ templeIbalizeInner: next.state }, nodes), 106103);
});

test('Silver Treasure Chest reward is prepared once and cannot be claimed twice in a run', () => {
  const started = startInnerTempleRun({}, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: 100,
    previousCampaignCleared: true,
  });
  const drop = { dropId: 22101, itemId: -100, count: 50000, isBind: true };
  const prepared = prepareInnerTempleChest({ templeIbalizeInner: started.state },
    INNER_TEMPLE_SILVER_CHEST_NODE_ID, drop);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.drop.itemId, -100);
  assert.equal(prepareInnerTempleChest({ templeIbalizeInner: prepared.state },
    INNER_TEMPLE_SILVER_CHEST_NODE_ID, { ...drop, count: 1 }).drop.count, 50000,
  'a retry reuses the same saved drop instead of rolling again');
  const claimed = claimInnerTempleChest({ templeIbalizeInner: prepared.state },
    INNER_TEMPLE_SILVER_CHEST_NODE_ID);
  assert.equal(claimed.ok, true);
  assert.equal(claimed.state.activeRun.claimedDropNodeIds.includes(INNER_TEMPLE_SILVER_CHEST_NODE_ID), true);
  assert.equal(claimInnerTempleChest({ templeIbalizeInner: claimed.state },
    INNER_TEMPLE_SILVER_CHEST_NODE_ID).reason, 'already-claimed');
});

test('Mystery Box roll is retained until confirmation and the node claims once', () => {
  const started = startInnerTempleRun({}, {
    grade: INNER_TEMPLE_ENTRY_MIN_GRADE,
    stamina: 100,
    previousCampaignCleared: true,
  });
  const drops = [
    { dropId: 22001, itemId: 2129001, count: 1, isBind: true },
    { dropId: 22001, itemId: 2040106, count: 1, isBind: true },
  ];
  const prepared = prepareInnerTempleMysteryBox({ templeIbalizeInner: started.state },
    INNER_TEMPLE_MYSTERY_BOX_NODE_ID, drops);
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.drops.map((drop) => drop.itemId), [2129001, 2040106]);
  const retried = prepareInnerTempleMysteryBox({ templeIbalizeInner: prepared.state },
    INNER_TEMPLE_MYSTERY_BOX_NODE_ID, [{ ...drops[0], count: 50 }]);
  assert.deepEqual(retried.drops, drops,
    'reopening after a declined or interrupted prompt retains the same roll');
  const claimed = claimInnerTempleMysteryBox({ templeIbalizeInner: prepared.state },
    INNER_TEMPLE_MYSTERY_BOX_NODE_ID);
  assert.equal(claimed.ok, true);
  assert.deepEqual(claimed.drops, drops);
  assert.ok(claimed.state.activeRun.claimedDropNodeIds.includes(INNER_TEMPLE_MYSTERY_BOX_NODE_ID));
  assert.equal(claimed.state.activeRun.pendingMysteryBoxDrops, null);
  assert.equal(claimInnerTempleMysteryBox({ templeIbalizeInner: claimed.state },
    INNER_TEMPLE_MYSTERY_BOX_NODE_ID).reason, 'already-claimed');
});
