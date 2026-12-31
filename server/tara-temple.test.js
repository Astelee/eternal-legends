'use strict';

// Tara Temple (Templo de Marte) — the 1st Class Change dungeon.
//
// Diego, 2026-12-30: the Class Change requirement "Complete o Templo de
// Terra" (quest 971) and the event "Templo de Tara" are the SAME place
// (campaign 5902; the pt-BR quest text said "Terra" while the campaign
// itself is "Tara"). Both names were renamed to "Templo de Marte".
// Two bugs blocked the requirement:
//   1. The Crusade scroll (208062) failed with "unsupported-item-effect"
//      because 5902 was never wired into the campaign-reward-attempts
//      system (no daily attempt, no MP gains selection).
//   2. Clearing Tara could never complete the run: the final combat node
//      (235304 "Árbitro Escuro") is MasterType 42, but the default
//      terminal types were [41] only, and the MT 41 node (235305) is a
//      non-combat exit. So 5902 never entered completedCampaignIds and
//      quest 971 could never advance.
// This file proves both fixes plus the Dragon King Abyss (quest 972).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  readRun,
  releaseCampaignRoute,
  releaseCampaignExitPortal,
  startReleaseCampaignRun,
  transitionReleaseCampaignMap,
  nextReleaseCampaignTarget,
  completeReleaseCampaignNode,
} = require('./release-campaign');
const { objectiveForCondition } = require('./quest-system');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');

function releaseConfigTable(table) {
  const file = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
  assert.ok(file, `the bundled ${table} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
}

function campaignData(campaignId) {
  const campaigns = releaseConfigTable('t_s_campaign');
  const maps = releaseConfigTable('t_s_map');
  const nodes = releaseConfigTable('t_s_campaigndata');
  const campaign = campaigns.find((row) => Number(row.CampaignId) === campaignId);
  const floors = maps.filter((row) => Number(row.CampaignId) === campaignId)
    .sort((left, right) => Number(left.Id) - Number(right.Id));
  return { campaign, floors, nodes };
}

// Clear a whole release campaign the way a player does: follow the
// auto-path target (one fightable node at a time), use the exit portal
// between floors, and finish on the last floor. No explicit
// terminalMasterTypes are passed anywhere — the run must complete on its
// own default.
function clearCampaign(campaignId, grade) {
  const { campaign, floors, nodes } = campaignData(campaignId);
  assert.ok(campaign, `release data includes campaign ${campaignId}`);
  const started = startReleaseCampaignRun({}, {
    campaign, map: floors[0], maps: floors, grade, stamina: 1000,
    runId: `tara-temple-test-${campaignId}`, now: 500, previousCampaignCleared: true,
  });
  assert.equal(started.ok, true, `campaign ${campaignId} starts`);
  let gameState = { releaseCampaignRuns: { [String(campaignId)]: started.state } };

  for (const [mapIndex, floor] of floors.entries()) {
    const isLastFloor = mapIndex >= floors.length - 1;
    const portal = isLastFloor ? null
      : releaseCampaignExitPortal(nodes, floor.Id, floors[mapIndex + 1].Id);
    if (!isLastFloor) assert.ok(portal, `floor ${floor.Id} has an exit portal`);
    let steps = 0;
    while (steps < 30) {
      steps += 1;
      const state = readRun(gameState, campaignId);
      if (state.completed && state.activeRun.status === 'completed') return gameState;
      const targetId = Number(nextReleaseCampaignTarget(gameState, campaignId, nodes)) || 0;
      assert.ok(targetId, `floor ${floor.Id} has a next target`);
      if (portal && targetId === Number(portal.Id)) {
        const transitioned = transitionReleaseCampaignMap(gameState, campaignId, portal, nodes);
        assert.equal(transitioned.ok, true, `portal ${portal.Id} enters the next floor`);
        gameState = transitioned.gameState;
        const run = readRun(gameState, campaignId).activeRun;
        assert.equal(run.mapIndex, mapIndex + 1);
        assert.equal(run.mapId, Number(floors[mapIndex + 1].Id));
        break;
      }
      const target = nodes.find((node) => Number(node.Id) === targetId);
      const cleared = completeReleaseCampaignNode(gameState, campaignId, target, nodes);
      assert.equal(cleared.ok, true, `encounter ${targetId} clears`);
      gameState = cleared.gameState;
    }
    assert.ok(steps < 30, `floor ${floor.Id} finishes within the step budget`);
  }
  const finalState = readRun(gameState, campaignId);
  assert.equal(finalState.completed, true, `campaign ${campaignId} completes`);
  assert.equal(finalState.activeRun.status, 'completed');
  return gameState;
}

test('Tara Temple (Templo de Marte) clears across its three floors and completes on the final boss', () => {
  const { campaign, floors, nodes } = campaignData(5902);
  assert.equal(campaign.CampaignName_pt, 'Templo de Marte');
  assert.equal(campaign.CampaignName_en, 'Mars Temple');
  assert.equal(floors.length, 3);
  assert.deepEqual(floors.map((floor) => Number(floor.Id)), [2351, 2352, 2353]);
  for (const floor of floors) assert.equal(floor.MapName_pt, 'Templo de Marte');
  // The final floor's route ends on the MT 42 Árbitro Escuro (235304);
  // its MT 41 node (235305) is a non-combat exit, not a fight.
  const finalRoute = releaseCampaignRoute(nodes, 2353);
  assert.deepEqual(finalRoute.map((node) => Number(node.Id)), [235302, 235303, 235304]);
  assert.equal(Number(finalRoute.at(-1).MasterType), 42);
  clearCampaign(5902, 80);
});

test('Dragon King Abyss (Abismo do Rei Dragão) completes on its final boss', () => {
  const { campaign, floors, nodes } = campaignData(4401);
  assert.equal(campaign.CampaignName_pt, 'Abismo do Rei Dragão');
  assert.equal(floors.length, 1);
  assert.equal(Number(floors[0].Id), 4401);
  // Its final node (440106 "Sirius do Dragão") is MasterType 41.
  const route = releaseCampaignRoute(nodes, 4401);
  assert.equal(Number(route.at(-1).Id), 440106);
  assert.equal(Number(route.at(-1).MasterType), 41);
  clearCampaign(4401, 80);
});

test('Class Change requirements 971 and 972 read the renamed names and the cleared campaigns', () => {
  const conditions = releaseConfigTable('t_s_questcondiction');
  const templates = releaseConfigTable('t_s_questtemplate');
  const items = releaseConfigTable('t_s_itemtemplate');

  const cond971 = conditions.find((row) => Number(row.TemplateId) === 971);
  const cond972 = conditions.find((row) => Number(row.TemplateId) === 972);
  assert.equal(Number(cond971.CondictionType), 14);
  assert.equal(Number(cond971.Para1), 5902);
  assert.equal(cond971.CondictionTitle_pt, 'Complete o Templo de Marte');
  assert.equal(cond971.CondictionTitle_en, 'Clear Mars Temple');
  assert.equal(Number(cond972.CondictionType), 106);
  assert.equal(Number(cond972.Para1), 4401);
  assert.equal(cond972.CondictionTitle_pt, 'Complete o Abismo do Rei Dragão');

  const quest971 = templates.find((row) => Number(row.TemplateId) === 971);
  assert.equal(quest971.Title_pt, 'Templo de Marte');
  assert.equal(quest971.Title_en, 'Mars Temple');
  assert.equal(quest971.Detail_pt, 'Complete o Templo de Marte uma vez');

  const scroll = items.find((row) => Number(row.TemplateId) === 208062);
  assert.equal(scroll.TemplateName_pt, 'Cruzada do Templo de Marte');
  assert.equal(scroll.TemplateName_en, 'Mars Temple Crusade');
  assert.equal(scroll.Description_pt,
    'Item para aumentar as tentativas de recompensa do Templo de Marte em 1');

  // The requirement advances once the campaign is in completedCampaignIds.
  const cleared = { userId: 23, grade: 80, gameState: { completedCampaignIds: [5902, 4401] } };
  const obj971 = objectiveForCondition(cleared, 971, cond971);
  assert.equal(obj971.current, 1);
  assert.equal(obj971.target, 1);
  assert.equal(obj971.complete, true);
  const obj972 = objectiveForCondition(cleared, 972, cond972);
  assert.equal(obj972.current, 1);
  assert.equal(obj972.complete, true);

  const uncleared = { userId: 23, grade: 80, gameState: { completedCampaignIds: [] } };
  assert.equal(objectiveForCondition(uncleared, 971, cond971).current, 0);
  assert.equal(objectiveForCondition(uncleared, 972, cond972).current, 0);
});
