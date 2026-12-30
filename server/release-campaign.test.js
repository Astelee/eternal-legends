'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  RELEASE_CAMPAIGN_STAMINA_COST,
  readRun,
  isReleaseCampaignCombatNode,
  isHallOfHeroesBossNode,
  hallOfHeroesCombatNodeOrder,
  releaseCampaignRoute,
  releaseCampaignEntryNode,
  releaseCampaignExitPortal,
  releaseCampaignNodesForAccount,
  prepareReleaseCampaignChest,
  claimReleaseCampaignChest,
  releaseCampaignUnlockedNodeState,
  startReleaseCampaignRun,
  abandonReleaseCampaignRun,
  consumeReleaseCampaignPortal,
  sealReleaseCampaignPortalPair,
  nextReleaseCampaignTarget,
  transitionReleaseCampaignMap,
  canFightReleaseCampaignNode,
  completeReleaseCampaignNode,
} = require('./release-campaign');
const {
  configureSpireBattlePayload,
  spireDungeonHeroPositions,
  spireDungeonBattleHeroPositions,
  spireDungeonWaveEncounters,
  spireDungeonRoute,
  spireChallengeWaveForNpc,
  canFightSpireDungeonNode,
} = require('./spire-dungeon');
const { campaignTypeHasHeroEnemies, campaignEnemyHeroEntries } = require('./campaign-battle');
const { createWorgBattleState, resolveCampaignEnemyTemplate } = require('./worg-battle');
const { selectCampaignNodeDrops } = require('./campaign-drops');
const { MAZE_VARIANTS } = require('./maze-info');
const { isHallOfHeroesCampaign } = require('./multiplayer-campaign-attempts');

function tribalPlateauData() {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(file, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaign = load('t_s_campaign').find((row) => Number(row.CampaignId) === 1006);
  const map = load('t_s_map').find((row) => Number(row.CampaignId) === 1006);
  const nodes = load('t_s_campaigndata').filter((row) => Number(row.CampaignId) === Number(map.Id));
  return { campaign, map, nodes };
}

function releaseConfigTable(table) {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
  assert.ok(file, `the bundled ${table} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
}

test('Spire battle layout matches the official troop-free formation', () => {
  const payload = configureSpireBattlePayload({
    heros: [{ side: 1, livingId: 1, pos: 2 }, { side: 2, livingId: 12, pos: 5 }],
    pets: [{ side: 1, livingId: 0x10000001, pos: 7 }],
    guards: [{ side: 1, livingId: 0x20000002, pos: 3 }],
    soldiers: [{ side: 1, livingId: 2 }, { side: 2, livingId: 9 }],
    allyArmyCounts: [12],
  });

  assert.deepEqual(payload.soldiers, [{ side: 2, livingId: 9 }]);
  assert.deepEqual(payload.allyArmyCounts, []);
  assert.equal(payload.heros[0].pos, 2, 'preserves the selected Hero position');
  assert.equal(payload.pets[0].livingId, 2);
  assert.equal(payload.pets[0].pos, 0);
  assert.equal(payload.guards[0].livingId, 3);
  assert.equal(payload.guards[0].pos, 3, 'preserves the selected Guard position');
});

test('Spire enemy grades are not mistaken for positions; Treasure Goblin stays behind its boss', () => {
  const nodes = releaseConfigTable('t_s_campaigndata');
  for (const campaignId of [8201, 8205]) {
    const boss = nodes.find((row) => Number(row.CampaignId) === campaignId
      && Number(row.Param1) === 1 && Number(row.Param2) === 1);
    assert.deepEqual(spireDungeonHeroPositions({ ...boss, Heros: '82053,80' }), [5],
      'the position comes from the Spire wave rule, not the hero grade');
    assert.deepEqual(spireDungeonBattleHeroPositions(boss), [5]);
    const helper = nodes.find((row) => Number(row.CampaignId) === campaignId
      && Number(row.Param1) === 2 && Number(row.Param2) === 10);
    assert.deepEqual(spireDungeonHeroPositions({ ...helper, Heros: '82073,80' }), [6],
      'the Goblin remains in the verified companion slot despite a different hero grade');
    assert.deepEqual(spireDungeonBattleHeroPositions(helper), [6],
      'the battle payload preserves the release slot behind the boss at slot 5');

    for (const wave of [2, 15, 21]) {
      const encounters = spireDungeonWaveEncounters(nodes, wave, campaignId);
      assert.equal(encounters.length, 2, `Spire ${campaignId} wave ${wave} includes its Goblin`);
      assert.deepEqual(encounters.map(spireDungeonBattleHeroPositions), [[5], [6]],
        `Spire ${campaignId} wave ${wave} keeps the Goblin behind the boss`);
    }
  }
});

test('Normal and Hard Spire Guard interactions resolve to the first eligible wave', () => {
  const allNodes = releaseConfigTable('t_s_campaigndata');

  for (const campaignId of [8201, 8205]) {
    const nodes = allNodes.filter((row) => Number(row.CampaignId) === campaignId);
    const npc = nodes.find((row) => /(?:^|\.)CNTrialAi$/.test(String(row.AI || '')));
    const route = spireDungeonRoute(nodes, campaignId);
    assert.ok(npc, `Spire ${campaignId} has its release-defined Trial NPC`);
    assert.ok(route.length > 0, `Spire ${campaignId} has release-defined waves`);

    const gameState = { spireDungeonRuns: { [campaignId]: {
      attempts: 1,
      completed: false,
      activeRun: {
        runId: `spire-${campaignId}-npc`,
        attempt: 1,
        status: 'active',
        mapId: campaignId,
        mapIds: [campaignId],
        mapIndex: 0,
        clearedNodeIds: [],
      },
    } } };

    const wave = spireChallengeWaveForNpc(gameState, campaignId, npc, nodes);
    assert.equal(Number(wave && wave.Id), Number(route[0].Id),
      `Spire ${campaignId} starts at its first wave when the guard is reached`);
    assert.equal(canFightSpireDungeonNode(gameState, campaignId, wave, nodes), true);

    const laterWaveState = {
      spireDungeonRuns: {
        [campaignId]: {
          ...gameState.spireDungeonRuns[campaignId],
          activeRun: {
            ...gameState.spireDungeonRuns[campaignId].activeRun,
            clearedNodeIds: [Number(route[0].Id)],
          },
        },
      },
    };
    assert.equal(spireChallengeWaveForNpc(laterWaveState, campaignId, npc, nodes), null,
      `Spire ${campaignId} cannot restart from the guard in the middle of a wave sequence`);
  }
});

test('Hall of Heroes chests use release rewards once and unlock portals with their configured state', () => {
  const nodes = releaseConfigTable('t_s_campaigndata').filter((row) => [2091, 2092]
    .includes(Number(row.CampaignId)));
  const conditions = releaseConfigTable('t_s_dropcondition');
  const dropItems = releaseConfigTable('t_s_dropitem');
  const mysteryDrops = selectCampaignNodeDrops(209106, conditions, dropItems, () => 0);
  const vipDrops = selectCampaignNodeDrops(209109, conditions, dropItems, () => 0);
  const bronzeDrops = selectCampaignNodeDrops(209205, conditions, dropItems, () => 0);
  assert.deepEqual(mysteryDrops.map(({ itemId, count }) => ({ itemId, count })), [
    { itemId: 2129001, count: 1 }, { itemId: 2040106, count: 1 },
  ]);
  assert.deepEqual(vipDrops.map(({ itemId, count }) => ({ itemId, count })), [
    { itemId: 2129001, count: 5 },
  ]);
  assert.equal(bronzeDrops[0].itemId, -100);

  let gameState = { releaseCampaignRuns: { '9000': {
    attempts: 1,
    activeRun: {
      runId: 'hall-chest-test', attempt: 1, status: 'active', mapId: 2091,
      mapIds: [2091, 2092], mapIndex: 0, clearedNodeIds: [],
    },
  } } };
  assert.ok(releaseCampaignNodesForAccount(gameState, 9000, 2091, nodes)
    .some((row) => Number(row.Id) === 209106));
  const opened = prepareReleaseCampaignChest(gameState, 9000, 2091, 209106,
    mysteryDrops, [{ itemId: 208005, count: 1 }]);
  assert.equal(opened.ok, true);
  gameState = { ...gameState, releaseCampaignRuns: { '9000': opened.state } };
  const claimed = claimReleaseCampaignChest(gameState, 9000, 2091, 209106);
  assert.equal(claimed.ok, true);
  gameState = { ...gameState, releaseCampaignRuns: { '9000': claimed.state } };
  assert.equal(claimReleaseCampaignChest(gameState, 9000, 2091, 209106).reason,
    'already-claimed');
  assert.ok(!releaseCampaignNodesForAccount(gameState, 9000, 2091, nodes)
    .some((row) => Number(row.Id) === 209106));

  const portal = nodes.find((row) => Number(row.Id) === 209105);
  assert.equal(Number(portal.NodeState), 16);
  assert.equal(releaseCampaignUnlockedNodeState(portal), 1);
  assert.equal(releaseCampaignUnlockedNodeState({ MasterType: 41, NodeState: 16 }), 1);
});

test('all three solo Maze panels hide exit portals until the boss clears, then route to the active portal', () => {
  const maps = releaseConfigTable('t_s_map');
  const nodes = releaseConfigTable('t_s_campaigndata');

  for (const [campaignId, variant] of MAZE_VARIANTS) {
    const mazeMaps = maps.filter((map) => Number(map.CampaignId) === Number(variant.campaignId))
      .sort((left, right) => Number(left.Id) - Number(right.Id));
    assert.equal(mazeMaps.length, variant.maxFloor, `Maze ${campaignId} has every floor`);

    for (const [mapIndex, map] of mazeMaps.entries()) {
      if (mapIndex >= mazeMaps.length - 1) continue;
      const route = releaseCampaignRoute(nodes, map.Id);
      const boss = route.at(-1);
      const portal = releaseCampaignExitPortal(nodes, map.Id);
      assert.ok(boss && portal, `Maze ${campaignId}/${map.Id} has a boss and exit`);

      const gameState = { releaseCampaignRuns: { [variant.campaignId]: {
        attempts: 1,
        completed: false,
        activeRun: {
          runId: `maze-route-${map.Id}`,
          attempt: 1,
          status: 'active',
          mapId: Number(map.Id),
          mapIds: mazeMaps.slice(mapIndex).map((row) => Number(row.Id)),
          mapIndex: 0,
          clearedNodeIds: [],
        },
      } } };

      assert.equal(nextReleaseCampaignTarget(gameState, variant.campaignId, nodes), Number(boss.Id),
        `Maze ${campaignId}/${map.Id} paths to its boss first`);
      assert.ok(!releaseCampaignNodesForAccount(gameState, variant.campaignId, map.Id, nodes)
        .some((node) => Number(node.Id) === Number(portal.Id)),
      `Maze ${campaignId}/${map.Id} keeps its portal hidden before the clear`);

      const cleared = completeReleaseCampaignNode(gameState, variant.campaignId, boss, nodes,
        { terminalMasterTypes: [41, 42] });
      assert.equal(cleared.ok, true, `Maze ${campaignId}/${map.Id} records the boss clear`);
      assert.ok(cleared.unlockedNodeIds.includes(Number(portal.Id)),
        `Maze ${campaignId}/${map.Id} unlocks its portal`);
      assert.equal(nextReleaseCampaignTarget(cleared.gameState, variant.campaignId, nodes),
        Number(portal.Id), `Maze ${campaignId}/${map.Id} auto-paths to the portal`);
      const visiblePortal = releaseCampaignNodesForAccount(cleared.gameState,
        variant.campaignId, map.Id, nodes)
        .find((node) => Number(node.Id) === Number(portal.Id));
      assert.equal(Number(visiblePortal && visiblePortal.NodeState), 1,
        `Maze ${campaignId}/${map.Id} renders the portal in its active state`);
      assert.equal(transitionReleaseCampaignMap(cleared.gameState, variant.campaignId,
        portal, nodes).ok, true, `Maze ${campaignId}/${map.Id} enters the next floor`);
    }
  }
});

test('Guard War activates its Mystic’s Gate after both mobs, then transitions in release order', () => {
  const campaigns = releaseConfigTable('t_s_campaign');
  const maps = releaseConfigTable('t_s_map');
  const nodes = releaseConfigTable('t_s_campaigndata');
  const campaign = campaigns.find((row) => Number(row.CampaignId) === 5911);
  const floors = maps.filter((row) => Number(row.CampaignId) === 5911)
    .sort((left, right) => Number(left.Id) - Number(right.Id));
  assert.ok(campaign && floors.length >= 2, 'release data includes Guard War floors');

  const started = startReleaseCampaignRun({}, {
    campaign, map: floors[0], maps: floors, grade: 70, stamina: 1000,
    runId: 'guard-war-portal-test', now: 500, previousCampaignCleared: true,
  });
  assert.equal(started.ok, true);
  let gameState = { releaseCampaignRuns: { '5911': started.state } };

  for (const [mapIndex, floor] of floors.entries()) {
    if (mapIndex >= floors.length - 1) break;
    const encounters = releaseCampaignRoute(nodes, floor.Id);
    const portal = releaseCampaignExitPortal(nodes, floor.Id, floors[mapIndex + 1].Id);
    assert.equal(encounters.length, 2, `floor ${floor.Id} has its two Guard encounters`);
    assert.ok(portal, `floor ${floor.Id} recognizes its Mystic’s Gate as the exit`);
    assert.equal(Number(portal.Id), Number(floor.Id) * 100 + 1);

    const firstClear = completeReleaseCampaignNode(gameState, 5911, encounters[0], nodes,
      { terminalMasterTypes: [41, 42] });
    assert.equal(firstClear.ok, true, `first Guard encounter ${encounters[0].Id} clears`);
    gameState = firstClear.gameState;
    assert.equal(canFightReleaseCampaignNode(gameState, 5911, encounters[1], nodes), true,
      `floor ${floor.Id} keeps the second Guardian available`);
    assert.equal(nextReleaseCampaignTarget(gameState, 5911, nodes), Number(encounters[1].Id),
      `floor ${floor.Id} keeps auto-path aimed at the remaining Guardian`);
    assert.ok(!releaseCampaignNodesForAccount(gameState, 5911, floor.Id, nodes)
      .some((node) => Number(node.Id) === Number(portal.Id)),
    `floor ${floor.Id} keeps its portal unavailable after only one Guardian falls`);

    const secondClear = completeReleaseCampaignNode(gameState, 5911, encounters[1], nodes,
      { terminalMasterTypes: [41, 42] });
    assert.equal(secondClear.ok, true, `second Guard encounter ${encounters[1].Id} clears`);
    assert.equal(secondClear.campaignComplete, false,
      `floor ${floor.Id} does not finish Guard War before the final floor`);
    gameState = secondClear.gameState;
    assert.equal(nextReleaseCampaignTarget(gameState, 5911, nodes), Number(portal.Id),
      `floor ${floor.Id} routes to its portal after both Guardian fights`);
    assert.ok(releaseCampaignNodesForAccount(gameState, 5911, floor.Id, nodes)
      .some((node) => Number(node.Id) === Number(portal.Id) && Number(node.NodeState) === 1),
    `floor ${floor.Id} activates its portal after both Guardian fights`);

    const transitioned = transitionReleaseCampaignMap(gameState, 5911, portal, nodes);
    assert.equal(transitioned.ok, true, `portal ${portal.Id} enters the next floor`);
    gameState = transitioned.gameState;
    const run = readRun(gameState, 5911).activeRun;
    assert.equal(run.mapIndex, mapIndex + 1);
    assert.equal(run.mapId, Number(floors[mapIndex + 1].Id));
  }

  const finalFloor = floors.at(-1);
  const finalEncounters = releaseCampaignRoute(nodes, finalFloor.Id);
  assert.equal(finalEncounters.length, 1, 'Guard War has one final-floor combat node');
  assert.equal(Number(finalEncounters[0].MasterType), 42,
    'the release final encounter uses terminal MasterType 42');
  assert.equal(readRun(gameState, 5911).completed, false,
    'entering the final floor does not complete the run');
  const finalClear = completeReleaseCampaignNode(gameState, 5911, finalEncounters[0], nodes);
  assert.equal(finalClear.ok, true);
  assert.equal(finalClear.campaignComplete, true,
    'winning the final encounter completes Guard War');
  assert.equal(finalClear.state.activeRun.status, 'completed');
  assert.equal(finalClear.state.completed, true);
});

test('release-driven campaign fallback gates Tribal Plateau and starts a clean run', () => {
  const { campaign, map } = tribalPlateauData();
  assert.equal(Number(campaign.PreCampaignId), 1005);
  assert.equal(Number(campaign.MinLevel), 15);
  assert.equal(Number(map.Id), 1161);
  assert.equal(startReleaseCampaignRun({}, {
    campaign, map, grade: 15, stamina: 200, previousCampaignCleared: false,
  }).reason, 'previous-campaign-incomplete');
  assert.equal(startReleaseCampaignRun({}, {
    campaign, map, grade: 14, stamina: 200, previousCampaignCleared: true,
  }).reason, 'level-too-low');
  assert.equal(startReleaseCampaignRun({}, {
    campaign, map, grade: 15, stamina: RELEASE_CAMPAIGN_STAMINA_COST - 1,
    previousCampaignCleared: true,
  }).reason, 'not-enough-stamina');

  const started = startReleaseCampaignRun({}, {
    campaign, map, grade: 24, stamina: 200, previousCampaignCleared: true,
    runId: 'tribal-test-1', now: 500,
  });
  assert.equal(started.ok, true);
  assert.equal(started.staminaAfter, 180);
  assert.deepEqual(started.state.activeRun, {
    runId: 'tribal-test-1', attempt: 1, status: 'active', mapId: 1161,
    mapIds: [1161], mapIndex: 0,
    clearedNodeIds: [], consumedPortalNodeIds: [], enteredAt: 500,
  });
});

test('a release campaign exit portal is consumed once and stays hidden for that run', () => {
  const nodes = releaseConfigTable('t_s_campaigndata')
    .filter((row) => Number(row.CampaignId) === 1091);
  const gameState = {
    releaseCampaignRuns: {
      '1001': {
        attempts: 1,
        activeRun: {
          runId: 'portal-one-way', attempt: 1, status: 'active',
          mapId: 1091, mapIds: [1091], mapIndex: 0,
          clearedNodeIds: [], claimedChestNodeIds: [], pendingChestDrops: {},
          consumedPortalNodeIds: [], enteredAt: 500,
        },
      },
    },
  };
  assert.ok(releaseCampaignNodesForAccount(gameState, 1001, 1091, nodes)
    .some((row) => Number(row.Id) === 109104));

  const used = consumeReleaseCampaignPortal(gameState, 1001, 109104);
  assert.equal(used.ok, true);
  assert.deepEqual(readRun(used.gameState, 1001).activeRun.consumedPortalNodeIds, [109104]);
  assert.ok(!releaseCampaignNodesForAccount(used.gameState, 1001, 1091, nodes)
    .some((row) => Number(row.Id) === 109104), 'the old exit is no longer sent after arrival');

  const repeated = consumeReleaseCampaignPortal(used.gameState, 1001, 109104);
  assert.equal(repeated.ok, false);
  assert.equal(repeated.reason, 'portal-already-used');
});

test('a paired portal transition seals both endpoints and cannot bounce back', () => {
  const gameState = {
    releaseCampaignRuns: {
      '1103': {
        attempts: 1,
        activeRun: {
          runId: 'paired-portal-one-way', attempt: 1, status: 'active',
          mapId: 1211, mapIds: [1211], mapIndex: 0,
          clearedNodeIds: [], claimedChestNodeIds: [], pendingChestDrops: {},
          consumedPortalNodeIds: [], enteredAt: 500,
        },
      },
    },
  };

  const transitioned = sealReleaseCampaignPortalPair(gameState, 1103, 121108, 121109);
  assert.equal(transitioned.ok, true);
  assert.deepEqual(transitioned.newlyConsumedNodeIds, [121108, 121109]);
  assert.deepEqual(readRun(transitioned.gameState, 1103).activeRun.consumedPortalNodeIds,
    [121108, 121109]);
  const mapNodes = releaseConfigTable('t_s_campaigndata')
    .filter((row) => Number(row.CampaignId) === 1211);
  assert.ok(!releaseCampaignNodesForAccount(transitioned.gameState, 1103, 1211, mapNodes)
    .some((node) => [121108, 121109].includes(Number(node.Id))),
  'neither endpoint is exposed to the client after the transition');

  const staleOutboundClick = sealReleaseCampaignPortalPair(transitioned.gameState,
    1103, 121108, 121109);
  assert.equal(staleOutboundClick.ok, false);
  assert.equal(staleOutboundClick.reason, 'portal-already-used');

  const legacyArrivalRepair = sealReleaseCampaignPortalPair({
    releaseCampaignRuns: {
      '1103': {
        attempts: 1,
        activeRun: {
          runId: 'legacy-paired-portal', attempt: 1, status: 'active',
          mapId: 1211, mapIds: [1211], mapIndex: 0,
          clearedNodeIds: [], consumedPortalNodeIds: [121108], enteredAt: 500,
        },
      },
    },
  }, 1103, 121108, 121109, { allowAlreadyUsedSource: true });
  assert.equal(legacyArrivalRepair.ok, true);
  assert.deepEqual(readRun(legacyArrivalRepair.gameState, 1103).activeRun.consumedPortalNodeIds,
    [121108, 121109]);
});

test('Tribal Plateau route, hidden nodes, boss completion, and retry use release data', () => {
  const { campaign, map, nodes } = tribalPlateauData();
  assert.deepEqual(releaseCampaignRoute(nodes, map.Id).map((node) => Number(node.Id)),
    [116102, 116105, 116111]);
  let gameState = {};
  const started = startReleaseCampaignRun(gameState, {
    campaign, map, grade: 24, stamina: 100, previousCampaignCleared: true,
    runId: 'tribal-route', now: 1000,
  });
  gameState = { ...gameState, releaseCampaignRuns: { '1006': started.state } };
  assert.equal(nextReleaseCampaignTarget(gameState, 1006, nodes), 116102);
  assert.ok(releaseCampaignNodesForAccount(gameState, 1006, map.Id, nodes)
    .some((node) => Number(node.Id) === 116102));
  assert.ok(!releaseCampaignNodesForAccount(gameState, 1006, map.Id, nodes)
    .some((node) => [116103, 116104].includes(Number(node.Id))));

  let node = nodes.find((row) => Number(row.Id) === 116102);
  assert.equal(canFightReleaseCampaignNode(gameState, 1006, node, nodes), true);
  let result = completeReleaseCampaignNode(gameState, 1006, node, nodes);
  assert.equal(result.ok, true);
  assert.deepEqual(result.unlockedNodeIds.sort(), [116103, 116104]);
  gameState = result.gameState;
  assert.equal(nextReleaseCampaignTarget(gameState, 1006, nodes), 116105);
  assert.ok(releaseCampaignNodesForAccount(gameState, 1006, map.Id, nodes)
    .some((row) => Number(row.Id) === 116103));

  for (const id of [116105, 116111]) {
    node = nodes.find((row) => Number(row.Id) === id);
    result = completeReleaseCampaignNode(gameState, 1006, node, nodes);
    assert.equal(result.ok, true);
    gameState = result.gameState;
  }
  assert.equal(result.campaignComplete, true);
  assert.equal(readRun(gameState, 1006).completed, true);
  assert.equal(readRun(gameState, 1006).activeRun.status, 'completed');
  assert.equal(nextReleaseCampaignTarget(gameState, 1006, nodes), null);

  const abandoned = abandonReleaseCampaignRun({
    releaseCampaignRuns: { '1006': { ...result.state, activeRun: { ...result.state.activeRun, status: 'active' } } },
  }, 1006);
  assert.equal(abandoned.activeRun.status, 'abandoned');
});

test('multi-map chapters advance through shipped exit portals and complete on the final boss', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaign = load('t_s_campaign').find((row) => Number(row.CampaignId) === 1007);
  const maps = load('t_s_map').filter((row) => Number(row.CampaignId) === 1007)
    .sort((a, b) => Number(a.Id) - Number(b.Id));
  const nodes = load('t_s_campaigndata').filter((row) => [1181, 1182].includes(Number(row.CampaignId)));
  let started = startReleaseCampaignRun({}, {
    campaign, map: maps[0], maps, grade: 20, stamina: 100,
    previousCampaignCleared: true, runId: 'calorn-test', now: 1000,
  });
  assert.equal(started.ok, true);
  let gameState = { releaseCampaignRuns: { '1007': started.state } };
  for (const id of [118103, 118104]) {
    const node = nodes.find((row) => Number(row.Id) === id);
    assert.equal(canFightReleaseCampaignNode(gameState, 1007, node, nodes), true);
    const result = completeReleaseCampaignNode(gameState, 1007, node, nodes);
    assert.equal(result.ok, true);
    gameState = result.gameState;
  }
  assert.equal(nextReleaseCampaignTarget(gameState, 1007, nodes), 118105);
  const transition = transitionReleaseCampaignMap(gameState, 1007,
    nodes.find((row) => Number(row.Id) === 118105), nodes);
  assert.equal(transition.ok, true);
  gameState = transition.gameState;
  assert.equal(readRun(gameState, 1007).activeRun.mapId, 1182);
  assert.equal(nextReleaseCampaignTarget(gameState, 1007, nodes), 118202);
  for (const id of [118202, 118204]) {
    const node = nodes.find((row) => Number(row.Id) === id);
    const result = completeReleaseCampaignNode(gameState, 1007, node, nodes);
    assert.equal(result.ok, true);
    gameState = result.gameState;
  }
  assert.equal(readRun(gameState, 1007).completed, true);
  assert.equal(readRun(gameState, 1007).activeRun.status, 'completed');
});

test('campaign maps with missing route links target every visible encounter before the exit', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(file, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaign = load('t_s_campaign').find((row) => Number(row.CampaignId) === 9000);
  const maps = load('t_s_map').filter((row) => Number(row.CampaignId) === 9000)
    .sort((left, right) => Number(left.Id) - Number(right.Id));
  const nodes = load('t_s_campaigndata').filter((row) => [2091, 2092].includes(Number(row.CampaignId)));

  assert.deepEqual(releaseCampaignRoute(nodes, 2091).map((node) => Number(node.Id)),
    [209102, 209103, 209104]);
  assert.deepEqual(releaseCampaignRoute(nodes, 2092).map((node) => Number(node.Id)),
    [209202, 209203, 209204], 'hidden optional fights are not promoted into the required route');

  const started = startReleaseCampaignRun({}, {
    campaign, map: maps[0], maps, grade: 31, stamina: 100,
    previousCampaignCleared: true, runId: 'hall-route-test', now: 1000,
  });
  assert.equal(started.ok, true);
  let gameState = { releaseCampaignRuns: { '9000': started.state } };
  assert.equal(nextReleaseCampaignTarget(gameState, 9000, nodes), 209102);

  // The fight order is the road order — nearest the entry first — not
  // the node's class (Diego's Forest report, 2026-12-30, problem 2):
  // on 2091 the mini-boss 209104 sits between the mobs 209102 and 209103,
  // and on 2092 the final boss 209204 sits nearer the entry than the mob
  // 209203. The class order used to ask the player to walk past an
  // unfightable boss to reach a mob, which pinned the hero.
  for (const id of [209102, 209104, 209103]) {
    const node = nodes.find((row) => Number(row.Id) === id);
    assert.equal(canFightReleaseCampaignNode(gameState, 9000, node, nodes), true,
      `Hall encounter ${id} is eligible for a battle`);
    const cleared = completeReleaseCampaignNode(gameState, 9000, node, nodes);
    assert.equal(cleared.ok, true);
    gameState = cleared.gameState;
  }
  assert.equal(nextReleaseCampaignTarget(gameState, 9000, nodes), 209105,
    'the exit portal is offered only after all visible encounters on the first map clear');
  const transition = transitionReleaseCampaignMap(gameState, 9000,
    nodes.find((row) => Number(row.Id) === 209105), nodes);
  assert.equal(transition.ok, true);
  gameState = transition.gameState;
  assert.equal(nextReleaseCampaignTarget(gameState, 9000, nodes), 209202);

  for (const id of [209202, 209204, 209203]) {
    const node = nodes.find((row) => Number(row.Id) === id);
    assert.equal(canFightReleaseCampaignNode(gameState, 9000, node, nodes), true,
      `Hall encounter ${id} is eligible for a battle`);
    // The route ends on a mob (209203), so the terminal types must cover
    // it — the same [41, 42, 66] the victory path passes for Hall maps.
    const cleared = completeReleaseCampaignNode(gameState, 9000, node, nodes,
      { terminalMasterTypes: [41, 42, 66] });
    assert.equal(cleared.ok, true);
    gameState = cleared.gameState;
  }
  assert.equal(readRun(gameState, 9000).completed, true);
});

test('Elemental Forest Cylon boss (MasterType 66) is directly fightable, and the run finishes on the last encounter (Diego Forest decision 2026-12-30)', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(file, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaign = load('t_s_campaign').find((row) => Number(row.CampaignId) === 9013);
  const maps = load('t_s_map');
  const allNodes = load('t_s_campaigndata');
  const map = maps.find((row) => Number(row.Id) === 2271);
  const cylon = allNodes.find((row) => Number(row.Id) === 227104);
  const finalBoss = allNodes.find((row) => Number(row.Id) === 227107);
  assert.ok(cylon, 'the Cylon node exists in the data');
  assert.equal(Number(cylon.MasterType), 66);
  assert.equal(isReleaseCampaignCombatNode(cylon), true,
    'the Cylon is a combat node (before this fix it matched nothing and could never be fought)');
  assert.equal(isHallOfHeroesBossNode(cylon), true, 'the Cylon is a Hall mini-boss');

  const started = startReleaseCampaignRun({}, {
    campaign, map, maps: [map], grade: Number(campaign.MinLevel) || 1,
    stamina: 100, previousCampaignCleared: true,
    runId: 'forest-cylon-2271', now: 1,
  });
  assert.equal(started.ok, true, 'the Forest run starts');
  let gameState = { releaseCampaignRuns: { 9013: started.state } };

  // No road-order gate any more (Diego's decision, 2026-12-30): every
  // visible, uncleared Hall combat encounter is directly fightable from
  // the start of the run — the Cylon, the Chaotic Gate and the small
  // mobs alike. Nobody has to clear the road to reach the last one.
  assert.equal(canFightReleaseCampaignNode(gameState, 9013, cylon, allNodes), true,
    'the Cylon is fightable without clearing any mob first');
  assert.equal(canFightReleaseCampaignNode(gameState, 9013, finalBoss, allNodes), true,
    'the Chaotic Gate is fightable without clearing any mob first');
  for (const mobId of [227102, 227103, 227105, 227106]) {
    const mob = allNodes.find((node) => Number(node.Id) === mobId);
    assert.equal(canFightReleaseCampaignNode(gameState, 9013, mob, allNodes), true,
      `mob ${mobId} is fightable from the start too`);
  }

  // The next-target HINT still suggests the road order (nearest first).
  assert.equal(nextReleaseCampaignTarget(gameState, 9013, allNodes), 227102,
    'the hint still points at the nearest encounter on the road');

  // Skipping straight to the last encounter and clearing it finishes
  // the run — and only the cleared node pays anything: clearedNodeIds
  // holds just the Gate, so the XP total (summed from cleared nodes
  // downstream) and the battle drops cover only it. The skipped mobs
  // pay no XP and no items.
  const finished = completeReleaseCampaignNode(gameState, 9013, finalBoss, allNodes,
    { terminalMasterTypes: [41, 42, 66] });
  assert.equal(finished.ok, true, 'the Chaotic Gate clears');
  assert.equal(finished.campaignComplete, true,
    'clearing the last encounter finishes the run without the mobs');
  assert.deepEqual(readRun(finished.gameState, 9013).activeRun.clearedNodeIds, [227107],
    'only the Gate was cleared — the skipped mobs pay nothing');
  assert.equal(readRun(finished.gameState, 9013).completed, true);
});

test('Hall of Heroes route order never gates a node: every encounter is directly fightable (Diego Forest decision 2026-12-30)', () => {
  // The road order used to gate fights: a boss waited for every nearer
  // encounter, even mobs beyond it on the map that the player could only
  // reach by walking past the boss itself. That gate is gone — any
  // visible, uncleared Hall combat encounter is directly fightable from
  // the start of the run. The order survives only as the next-target
  // hint (nearest uncleared encounter first) and as the definition of
  // "the last encounter": clearing it finishes the map's route even
  // with earlier encounters skipped.
  const campaigns = releaseConfigTable('t_s_campaign');
  const maps = releaseConfigTable('t_s_map');
  const allNodes = releaseConfigTable('t_s_campaigndata');
  const hallCampaigns = campaigns.filter((row) => isHallOfHeroesCampaign(Number(row.CampaignId)));
  assert.ok(hallCampaigns.length >= 20, 'the Hall series is covered');
  for (const campaign of hallCampaigns) {
    const campaignId = Number(campaign.CampaignId);
    for (const map of maps.filter((row) => Number(row.CampaignId) === campaignId)) {
      const mapId = Number(map.Id);
      const order = hallOfHeroesCombatNodeOrder(
        { status: 'active', mapId, clearedNodeIds: [] }, allNodes, mapId,
      );
      if (!order.length) continue;
      const started = startReleaseCampaignRun({}, {
        campaign, map, maps: [map], grade: 160,
        stamina: 100, previousCampaignCleared: true,
        runId: `hall-order-${campaignId}-${mapId}`, now: 1,
      });
      assert.equal(started.ok, true, `Hall ${campaignId}/${mapId} run starts`);
      let gameState = { releaseCampaignRuns: { [campaignId]: started.state } };
      // Every encounter is fightable before anything is cleared...
      for (const node of order) {
        assert.equal(canFightReleaseCampaignNode(gameState, campaignId, node, allNodes), true,
          `Hall ${campaignId}/${mapId} node ${node.Id} is fightable from the start`);
      }
      // ...the hint still suggests them in road order...
      assert.equal(nextReleaseCampaignTarget(gameState, campaignId, allNodes), Number(order[0].Id),
        `Hall ${campaignId}/${mapId} next target hints the nearest encounter`);
      // ...walking the road in order still finishes the run...
      const walked = [];
      for (const node of order) {
        assert.equal(canFightReleaseCampaignNode(gameState, campaignId, node, allNodes), true,
          `Hall ${campaignId}/${mapId} node ${node.Id} is fightable in route order`);
        assert.equal(nextReleaseCampaignTarget(gameState, campaignId, allNodes), Number(node.Id),
          `Hall ${campaignId}/${mapId} next target is ${node.Id}`);
        walked.push(Number(node.Id));
        const cleared = completeReleaseCampaignNode(gameState, campaignId, node, allNodes,
          { terminalMasterTypes: [41, 42, 66] });
        assert.equal(cleared.ok, true, `Hall ${campaignId}/${mapId} node ${node.Id} clears`);
        gameState = cleared.gameState;
      }
      assert.deepEqual(walked, order.map((node) => Number(node.Id)),
        `Hall ${campaignId}/${mapId} walks its route order`);
      assert.equal(nextReleaseCampaignTarget(gameState, campaignId, allNodes), null,
        `Hall ${campaignId}/${mapId} encounter sequence finishes`);
      // ...and skipping straight to the last encounter on a fresh run
      // finishes it too, clearing only that node.
      const skipped = { releaseCampaignRuns: { [campaignId]: started.state } };
      const lastNode = order[order.length - 1];
      const finished = completeReleaseCampaignNode(skipped, campaignId, lastNode, allNodes,
        { terminalMasterTypes: [41, 42, 66] });
      assert.equal(finished.ok, true,
        `Hall ${campaignId}/${mapId} last node ${lastNode.Id} clears on a fresh run`);
      assert.equal(finished.campaignComplete, true,
        `Hall ${campaignId}/${mapId} clearing only the last encounter finishes the run`);
      assert.deepEqual(readRun(finished.gameState, campaignId).activeRun.clearedNodeIds,
        [Number(lastNode.Id)],
        `Hall ${campaignId}/${mapId} skipping to the last encounter clears only it`);
    }
  }
});

test('Elemental Forest (Hell) follows the Hall no-gate rule: every road encounter is directly fightable (Diego decision 2026-12-30)', () => {
  // Campaign 9213 is outside the Hall series, so its map (2341) routes
  // through the generic fallback — which only listed MasterTypes 41/42
  // and never made the Cylon (234104, MasterType 66) a target. The Hell
  // Cylon could never be fought (Diego's Forest report 2026-12-30,
  // problem 2; fixed by listing 66 in the fallback). The road-order
  // gate stayed: only the next encounter on the route was fightable.
  // Diego's decision (2026-12-30): the Infernal Forest follows the
  // same no-gate rule as the Hall of Heroes — any encounter on the road
  // is directly fightable, so the player may walk straight to the
  // Cylon or the Chaotic Gate and finish without killing the ones
  // before it ("Floresta infernal igual as anteriores").
  const campaigns = releaseConfigTable('t_s_campaign');
  const maps = releaseConfigTable('t_s_map');
  const allNodes = releaseConfigTable('t_s_campaigndata');
  const campaign = campaigns.find((row) => Number(row.CampaignId) === 9213);
  const map = maps.find((row) => Number(row.Id) === 2341);
  const cylon = allNodes.find((row) => Number(row.Id) === 234104);
  const gate = allNodes.find((row) => Number(row.Id) === 234107);
  const tombstone = allNodes.find((row) => Number(row.Id) === 234109);
  assert.ok(campaign && map && cylon && gate, 'the Hell Forest data exists');
  assert.equal(isReleaseCampaignCombatNode(cylon), true, 'the Hell Cylon is a combat node');
  assert.deepEqual(
    releaseCampaignRoute(allNodes, 2341).map((node) => Number(node.Id)),
    [234102, 234103, 234104, 234105, 234106, 234107],
    'the Hell route runs the road: southern mobs, Cylon, northern mobs, Gate',
  );
  const started = startReleaseCampaignRun({}, {
    campaign, map, maps: [map], grade: 160,
    stamina: 100, previousCampaignCleared: true,
    runId: 'forest-cylon-hell-2341', now: 1,
  });
  assert.equal(started.ok, true, 'the Hell run starts');
  let gameState = { releaseCampaignRuns: { 9213: started.state } };
  // No road-order gate any more: every road encounter is fightable
  // from the start, Cylon and Gate included.
  for (const nodeId of [234102, 234103, 234104, 234105, 234106, 234107]) {
    const node = allNodes.find((row) => Number(row.Id) === nodeId);
    assert.equal(canFightReleaseCampaignNode(gameState, 9213, node, allNodes), true,
      `Hell node ${nodeId} is fightable from the start`);
  }
  // The next-target HINT still suggests the road order (nearest first).
  assert.equal(nextReleaseCampaignTarget(gameState, 9213, allNodes), 234102,
    'the hint still points at the nearest encounter on the road');
  // The Haunted Cemetery tombstone (234109, MasterType 61, CNTombStoneAi)
  // is side content, not a road encounter: it stays unfightable through
  // the campaign path, exactly as before.
  assert.equal(canFightReleaseCampaignNode(gameState, 9213, tombstone, allNodes), false,
    'the tombstone is not a road encounter');
  // Skipping straight to the last encounter and clearing it finishes
  // the run — and only the cleared node pays anything: clearedNodeIds
  // holds just the Gate, so the XP total (summed from cleared nodes
  // downstream) and the battle drops cover only it. The skipped mobs
  // pay no XP and no items. The Gate itself pays no GP (HeroGP 0, same
  // as the Hall Gate): the 175,000 GP per encounter lives in the
  // encounters, so skipping them skips their XP too — the run's XP
  // total is the Gate's alone. The campaign completion items
  // (t_s_campaign 9213 Item) still pay on completion with gains.
  const finished = completeReleaseCampaignNode(gameState, 9213, gate, allNodes);
  assert.equal(finished.ok, true, 'the Chaotic Gate clears');
  assert.equal(finished.campaignComplete, true,
    'clearing the last encounter finishes the run without the mobs');
  assert.deepEqual(readRun(finished.gameState, 9213).activeRun.clearedNodeIds, [234107],
    'only the Gate was cleared — the skipped mobs pay nothing');
  const gateOnlyGp = readRun(finished.gameState, 9213).activeRun.clearedNodeIds
    .reduce((total, nodeId) => total + Number(
      allNodes.find((row) => Number(row.Id) === nodeId).HeroGP || 0,
    ), 0);
  assert.equal(gateOnlyGp, 0, 'a Gate-only run totals the Gate GP alone (0)');
  const fullRouteGp = [234102, 234103, 234104, 234105, 234106, 234107]
    .reduce((total, nodeId) => total + Number(
      allNodes.find((row) => Number(row.Id) === nodeId).HeroGP || 0,
    ), 0);
  assert.equal(fullRouteGp, 875000, 'the full road totals 875,000 GP');
  assert.equal(readRun(finished.gameState, 9213).completed, true);
  // Clearing only the Cylon does NOT finish the run: the Gate still
  // waits at the end of the road.
  const cylonOnly = { releaseCampaignRuns: { 9213: started.state } };
  const cylonCleared = completeReleaseCampaignNode(cylonOnly, 9213, cylon, allNodes);
  assert.equal(cylonCleared.ok, true, 'the Cylon clears on its own');
  assert.equal(cylonCleared.campaignComplete, false,
    'clearing only the Cylon does not finish the run');
  assert.equal(readRun(cylonCleared.gameState, 9213).activeRun.status, 'active',
    'the run stays active after the Cylon');
  assert.equal(canFightReleaseCampaignNode(cylonCleared.gameState, 9213, gate, allNodes), true,
    'the Gate stays fightable after the Cylon');
  // ...and walking the road in order still finishes the run.
  let walkedState = { releaseCampaignRuns: { 9213: started.state } };
  const order = [];
  for (let step = 0; step < 10; step += 1) {
    const targetId = nextReleaseCampaignTarget(walkedState, 9213, allNodes);
    if (!targetId) break;
    const targetNode = allNodes.find((node) => Number(node.Id) === Number(targetId));
    assert.equal(canFightReleaseCampaignNode(walkedState, 9213, targetNode, allNodes), true,
      `Hell target ${targetId} is fightable`);
    order.push(Number(targetId));
    const cleared = completeReleaseCampaignNode(walkedState, 9213, targetNode, allNodes);
    assert.equal(cleared.ok, true, `Hell target ${targetId} clears`);
    walkedState = cleared.gameState;
  }
  assert.deepEqual(order, [234102, 234103, 234104, 234105, 234106, 234107],
    'the Hell flow: southern mobs, Cylon, northern mobs, Gate');
  assert.equal(readRun(walkedState, 9213).activeRun.status, 'completed',
    'the Hell map completes on the Chaotic Gate');
});

test('all release event campaign maps route and accept their configured encounters', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(file, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaigns = load('t_s_campaign').filter((row) => Number(row.CampaignId) >= 9000);
  const maps = load('t_s_map');
  const allNodes = load('t_s_campaigndata');
  let mapsChecked = 0;

  for (const campaign of campaigns) {
    const campaignId = Number(campaign.CampaignId);
    const mapIds = String(campaign.MapIds || '').split(/[|,;]/)
      .map(Number).filter((id) => Number.isInteger(id) && id > 0);
    const chapterMaps = (mapIds.length ? mapIds.map((id) => maps.find((row) => Number(row.Id) === id))
      : maps.filter((row) => Number(row.CampaignId) === campaignId))
      .filter(Boolean).sort((left, right) => Number(left.Id) - Number(right.Id));

    for (const map of chapterMaps) {
      const mapNodes = allNodes.filter((row) => Number(row.CampaignId) === Number(map.Id)
        && Number(row.NodeState) !== 8);
      const encounters = mapNodes.filter((node) => [41, 42].includes(Number(node.MasterType))
        && Number(node.NodeState) !== 9 && isReleaseCampaignCombatNode(node));
      if (!encounters.length) continue;
      mapsChecked += 1;

      const route = releaseCampaignRoute(allNodes, map.Id);
      assert.ok(route.length > 0, `${campaignId}/${map.Id} routes at least one encounter`);
      const started = startReleaseCampaignRun({}, {
        campaign, map, maps: [map], grade: Number(campaign.MinLevel) || 1,
        stamina: 100, previousCampaignCleared: true,
        runId: `release-map-audit-${campaignId}-${map.Id}`, now: 1,
      });
      assert.equal(started.ok, true, `${campaignId}/${map.Id} starts`);
      let gameState = { releaseCampaignRuns: { [campaignId]: started.state } };

      if (isHallOfHeroesCampaign(campaignId)) {
        // Hall floors use their own encounter order and unlock rules. Walk the
        // native target selector rather than assuming the generic graph route
        // is their combat order.
        for (let clearedCount = 0; clearedCount < 100; clearedCount += 1) {
          const targetId = nextReleaseCampaignTarget(gameState, campaignId, allNodes);
          if (!targetId) break;
          const targetNode = allNodes.find((node) => Number(node.Id) === Number(targetId));
          assert.ok(targetNode, `${campaignId}/${map.Id} resolves target ${targetId}`);
          assert.equal(canFightReleaseCampaignNode(gameState, campaignId, targetNode, allNodes), true,
            `${campaignId}/${map.Id} allows its Hall-ordered target ${targetId}`);
          const cleared = completeReleaseCampaignNode(gameState, campaignId, targetNode, allNodes,
            { terminalMasterTypes: [41, 42] });
          assert.equal(cleared.ok, true, `${campaignId}/${map.Id} clears Hall target ${targetId}`);
          gameState = cleared.gameState;
        }
        assert.equal(nextReleaseCampaignTarget(gameState, campaignId, allNodes), null,
          `${campaignId}/${map.Id} finishes the Hall encounter sequence`);
        continue;
      }

      for (const node of route) {
        assert.equal(nextReleaseCampaignTarget(gameState, campaignId, allNodes), Number(node.Id),
          `${campaignId}/${map.Id} targets encounter ${node.Id} in route order`);
        assert.equal(canFightReleaseCampaignNode(gameState, campaignId, node, allNodes), true,
          `${campaignId}/${map.Id} allows battle at ${node.Id}`);
        const cleared = completeReleaseCampaignNode(gameState, campaignId, node, allNodes,
          { terminalMasterTypes: [41, 42] });
        assert.equal(cleared.ok, true, `${campaignId}/${map.Id} clears ${node.Id}`);
        gameState = cleared.gameState;
      }
    }
  }

  assert.ok(mapsChecked > 0, 'release event campaign maps were audited');
});

test('all shipped story chapters have usable routes and can complete through their configured maps', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(file, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaigns = load('t_s_campaign')
    .filter((row) => Number(row.CampaignId) >= 1001 && Number(row.CampaignId) < 2000);
  const maps = load('t_s_map');
  const allNodes = load('t_s_campaigndata');
  const bespokeCampaignIds = new Set([1001, 1002, 1003, 1004, 1005]);
  assert.equal(campaigns.length, 45, 'the full shipped story chapter catalog is audited');

  for (const campaign of campaigns) {
    const campaignId = Number(campaign.CampaignId);
    const mapIds = String(campaign.MapIds || '').split(/[|,;]/)
      .map(Number).filter((id) => Number.isInteger(id) && id > 0);
    const chapterMaps = (mapIds.length ? mapIds.map((id) => maps.find((row) => Number(row.Id) === id))
      : maps.filter((row) => Number(row.CampaignId) === campaignId))
      .filter(Boolean).sort((a, b) => Number(a.Id) - Number(b.Id));
    assert.ok(chapterMaps.length > 0, `${campaignId} has map data`);
    const nodes = allNodes.filter((row) => chapterMaps.some((map) => Number(map.Id) === Number(row.CampaignId))
      && Number(row.NodeState) !== 8);
    for (const map of chapterMaps) {
      const mapNodes = nodes.filter((row) => Number(row.CampaignId) === Number(map.Id));
      assert.ok(releaseCampaignEntryNode(mapNodes, map.Id), `${campaignId}/${map.Id} has an entry node`);
      if (!bespokeCampaignIds.has(campaignId) && map !== chapterMaps.at(-1)) {
        assert.ok(releaseCampaignExitPortal(mapNodes, map.Id), `${campaignId}/${map.Id} has a chapter exit`);
      }
      if (!bespokeCampaignIds.has(campaignId) && map === chapterMaps.at(-1)
        && releaseCampaignRoute(mapNodes, map.Id).length) {
        assert.equal(Number(releaseCampaignRoute(mapNodes, map.Id).at(-1).MasterType), 41,
          `${campaignId}/${map.Id} route has a terminal boss`);
      }
    }
    if (bespokeCampaignIds.has(campaignId)) continue;

    const started = startReleaseCampaignRun({}, {
      campaign, map: chapterMaps[0], maps: chapterMaps,
      grade: Number(campaign.MinLevel) || 1, stamina: 100,
      previousCampaignCleared: true,
      runId: `catalog-audit-${campaignId}`, now: 1,
    });
    assert.equal(started.ok, true, `${campaignId} can start`);
    let gameState = { releaseCampaignRuns: { [campaignId]: started.state } };
    let steps = 0;
    while (steps++ < 100) {
      const targetId = nextReleaseCampaignTarget(gameState, campaignId, nodes);
      if (!targetId) break;
      const node = nodes.find((row) => Number(row.Id) === targetId);
      assert.ok(node, `${campaignId} target ${targetId} exists`);
      if (Number(node.MasterType) === 62) {
        const transition = transitionReleaseCampaignMap(gameState, campaignId, node, nodes);
        assert.equal(transition.ok, true, `${campaignId} transitions through portal ${targetId}`);
        gameState = transition.gameState;
        continue;
      }
      assert.equal(canFightReleaseCampaignNode(gameState, campaignId, node, nodes), true,
        `${campaignId} can fight route node ${targetId}`);
      const cleared = completeReleaseCampaignNode(gameState, campaignId, node, nodes);
      assert.equal(cleared.ok, true, `${campaignId} clears route node ${targetId}`);
      gameState = cleared.gameState;
    }
    assert.equal(readRun(gameState, campaignId).completed, true,
      `${campaignId} reaches its terminal clear`);
  }
});

test('all shipped campaign boss heroes are included in release-campaign battles', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const load = (table) => {
    const file = fs.readdirSync(configDir)
      .find((entry) => entry.startsWith(`${table}-`) && entry.endsWith('.json'));
    assert.ok(file, `the bundled ${table} table exists`);
    return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[table];
  };
  const campaigns = load('t_s_campaign');
  const maps = load('t_s_map');
  const nodes = load('t_s_campaigndata');
  const heroTemplates = load('t_s_herotemplate');
  const storyCampaignIds = new Set(campaigns
    .filter((row) => Number(row.CampaignId) >= 1001 && Number(row.CampaignId) < 2000)
    .map((row) => Number(row.CampaignId)));
  const storyMapIds = new Set(maps
    .filter((row) => storyCampaignIds.has(Number(row.CampaignId)))
    .map((row) => Number(row.Id)));
  const storyBosses = nodes.filter((node) => storyMapIds.has(Number(node.CampaignId))
    && Number(node.MasterType) === 41 && String(node.Heros || '').trim());
  const allHeroBosses = nodes.filter((node) => Number(node.MasterType) === 41
    && String(node.Heros || '').trim());

  assert.equal(storyBosses.length, 45, 'all shipped story chapters have a hero-backed boss');
  assert.equal(allHeroBosses.length, 75, 'the full shipped campaign data boss set is audited');
  assert.equal(campaignTypeHasHeroEnemies('release-campaign'), true,
    'the generic release-data battle path includes campaign boss heroes');

  for (const node of allHeroBosses) {
    const entries = campaignEnemyHeroEntries(node, heroTemplates);
    assert.ok(entries.length > 0, `boss node ${node.Id} resolves its configured hero templates`);
    const enemyHeroes = entries.map(({ template, templateId, grade }, index) => ({
      heroId: index + 2,
      livingId: index + 2,
      tempId: templateId,
      grade,
      side: 2,
      pos: index + 1,
      hp: Math.max(1, Number(template.Live) || 1),
      maxHp: Math.max(1, Number(template.Live) || 1),
    }));
    const payload = {
      soldiers: [],
      heros: [{ side: 1, livingId: 1, hp: 100, maxHp: 100 }, ...enemyHeroes],
      enemyTemplateKinds: enemyHeroes.map(() => 'hero'),
    };
    const battle = createWorgBattleState({ battleId: `boss-${node.Id}`, node, payload });
    assert.ok(battle, `boss node ${node.Id} starts with its configured hero enemy`);
    assert.deepEqual(battle.enemyTemplateIds, entries.map((entry) => entry.templateId),
      `boss node ${node.Id} enemy templates reach the battle state`);
    assert.deepEqual(battle.enemyTemplateKinds, entries.map(() => 'hero'));
    for (let index = 0; index < entries.length; index += 1) {
      assert.equal(resolveCampaignEnemyTemplate(battle, index, new Map(), heroTemplates),
        entries[index].template,
        `boss node ${node.Id} resolves its battle actor to the visible hero asset template`);
    }
  }
});
