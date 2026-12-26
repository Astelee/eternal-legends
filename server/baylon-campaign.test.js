'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  BAYLON_FIRST_MAP_ID,
  BAYLON_SECOND_MAP_ID,
  BAYLON_ENTRY_STAMINA_COST,
  baylonCampaignState,
  startBaylonRun,
  abandonBaylonRun,
  baylonRouteCombatNodes,
  visibleBaylonNodeIds,
  canFightBaylonNode,
  nextBaylonTargetNodeId,
  canUseBaylonPortal,
  transitionBaylonMap,
  completeBaylonNode,
} = require('./baylon-campaign');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const maps = loadTable('t_s_map');
const campaignNodes = loadTable('t_s_campaigndata')
  .filter((row) => [BAYLON_FIRST_MAP_ID, BAYLON_SECOND_MAP_ID].includes(Number(row.CampaignId)));
const portalNode = campaignNodes.find((row) => Number(row.Id) === 114106);

test('Baylon run entry follows the shipped predecessor and attempt stamina rule', () => {
  assert.equal(startBaylonRun({}, {
    grade: 9, stamina: 100, previousCampaignCleared: false,
  }).reason, 'previous-campaign-incomplete');
  assert.equal(startBaylonRun({ worgLair: { firstClear: true } }, {
    grade: 6, stamina: 100, previousCampaignCleared: true,
  }).reason, 'level-too-low');
  assert.equal(startBaylonRun({}, {
    grade: 7, stamina: BAYLON_ENTRY_STAMINA_COST - 1, previousCampaignCleared: true,
  }).reason, 'not-enough-stamina');

  const started = startBaylonRun({ worgLair: { firstClear: true } }, {
    grade: 7, stamina: 100, runId: 'test-run', now: 1000, previousCampaignCleared: true,
  });
  assert.equal(started.ok, true);
  assert.equal(started.staminaAfter, 80);
  assert.deepEqual(started.state.activeRun, {
    runId: 'test-run',
    attempt: 1,
    status: 'active',
    mapId: BAYLON_FIRST_MAP_ID,
    clearedNodeIds: [],
    enteredAt: 1000,
  });
  assert.equal(baylonCampaignState({ baylonPlains: started.state }).activeRun.mapId,
    BAYLON_FIRST_MAP_ID);
});

test('Baylon route is derived from release links and hides initially hidden nodes', () => {
  assert.equal(maps.find((row) => Number(row.Id) === BAYLON_FIRST_MAP_ID).CampaignId, 1002);
  assert.equal(maps.find((row) => Number(row.Id) === BAYLON_SECOND_MAP_ID).CampaignId, 1002);
  assert.deepEqual(baylonRouteCombatNodes(campaignNodes, BAYLON_FIRST_MAP_ID)
    .map((node) => Number(node.Id)), [114102, 114104]);
  assert.deepEqual(baylonRouteCombatNodes(campaignNodes, BAYLON_SECOND_MAP_ID)
    .map((node) => Number(node.Id)), [114202, 114206]);
  assert.equal(visibleBaylonNodeIds(campaignNodes, BAYLON_SECOND_MAP_ID).includes(114207), false);
  assert.equal(visibleBaylonNodeIds(campaignNodes, BAYLON_SECOND_MAP_ID).includes(114208), false);
  assert.deepEqual(portalNode.MoveToNodeIds, [114201]);
});

test('Baylon progression clears Taurens, activates the map portal, then reaches Karda', () => {
  const started = startBaylonRun({}, {
    grade: 9, stamina: 100, previousCampaignCleared: true, runId: 'path-run',
  });
  let gameState = { baylonPlains: started.state };
  assert.equal(nextBaylonTargetNodeId(gameState, campaignNodes), 114102);
  assert.equal(canFightBaylonNode(gameState, campaignNodes.find((node) => Number(node.Id) === 114102), campaignNodes), true);
  assert.equal(canUseBaylonPortal(gameState, campaignNodes), false);

  for (const nodeId of [114102, 114104]) {
    const node = campaignNodes.find((row) => Number(row.Id) === nodeId);
    const cleared = completeBaylonNode(gameState, node, campaignNodes);
    assert.equal(cleared.ok, true);
    gameState = { baylonPlains: cleared.state };
  }
  assert.equal(nextBaylonTargetNodeId(gameState, campaignNodes), 114106);
  assert.equal(canUseBaylonPortal(gameState, campaignNodes), true);

  const transition = transitionBaylonMap(gameState, BAYLON_SECOND_MAP_ID, campaignNodes);
  assert.equal(transition.ok, true);
  gameState = { baylonPlains: transition.state };
  assert.equal(nextBaylonTargetNodeId(gameState, campaignNodes), 114202);

  const firstEncounter = completeBaylonNode(gameState,
    campaignNodes.find((row) => Number(row.Id) === 114202), campaignNodes);
  assert.equal(firstEncounter.ok, true);
  gameState = { baylonPlains: firstEncounter.state };
  assert.equal(nextBaylonTargetNodeId(gameState, campaignNodes), 114206);
  assert.equal(completeBaylonNode(gameState,
    campaignNodes.find((row) => Number(row.Id) === 114206), campaignNodes).campaignComplete, true);
});

test('Baylon attempts restart from the entrance after exit', () => {
  const started = startBaylonRun({}, {
    grade: 9, stamina: 100, previousCampaignCleared: true, runId: 'first',
  });
  const abandoned = abandonBaylonRun({ baylonPlains: started.state });
  assert.equal(abandoned.activeRun.status, 'abandoned');
  const next = startBaylonRun({ baylonPlains: abandoned }, {
    grade: 9, stamina: 80, previousCampaignCleared: true, runId: 'second',
  });
  assert.equal(next.ok, true);
  assert.equal(next.state.attempts, 2);
  assert.equal(next.state.activeRun.mapId, BAYLON_FIRST_MAP_ID);
  assert.deepEqual(next.state.activeRun.clearedNodeIds, []);
});
