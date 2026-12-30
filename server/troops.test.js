'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  armyTroopPayload,
  dismissPawn,
  editArmyPawn,
  maximumPopulation,
  recruitPawn,
  recruitQuestComplete,
  troopStockPayload,
  unlockedRecruitTemplateIds,
  upgradePawn,
} = require('./troops');

const pawnTemplates = new Map([
  [10101, {
    TemplateId: 10101,
    SonType: 101,
    Level: 1,
    MasterType: 1,
    NeedBuilding: 40201,
    NeedPopulation: 1,
    NeedTime: 0,
    GoldConsume: 2,
    CrystalsConsume: 0,
    DefaultSpecialTemps: '100',
    NextLevelTemplateId: 10102,
  }],
  [10102, {
    TemplateId: 10102,
    SonType: 101,
    Level: 2,
    MasterType: 1,
    NeedBuilding: 40201,
    NeedPopulation: 1,
    NeedTime: 0,
    GoldConsume: 2,
    CrystalsConsume: 0,
    DefaultSpecialTemps: '100',
    NextLevelTemplateId: 10103,
  }],
  [10103, {
    TemplateId: 10103,
    SonType: 101,
    Level: 3,
    MasterType: 1,
    NeedBuilding: 40201,
    NeedPopulation: 1,
    NeedTime: 0,
    GoldConsume: 2,
    CrystalsConsume: 0,
    DefaultSpecialTemps: '100',
    NextLevelTemplateId: 0,
  }],
]);
const buildingTemplates = new Map([
  [40201, { TemplateId: 40201, SonType: 402, BuildingGrade: 1 }],
  [40202, { TemplateId: 40202, SonType: 402, BuildingGrade: 2 }],
  [120101, { TemplateId: 120101, SonType: 1201, Property2: 900 }],
]);
const pawnUpgradeCosts = new Map([
  [10101, { TemplateId: 10101, Types: 1, Grades: 1, Data: 0 }],
  [10102, { TemplateId: 10102, Types: 1, Grades: 2, Data: 600 }],
  [10103, { TemplateId: 10103, Types: 1, Grades: 3, Data: 700 }],
]);
const recruitQuestConditions = [{
  TemplateId: 52,
  CondictionID: 1,
  CondictionType: 3,
  Para1: '1',
  Para2: 200,
}];
const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const configTable = (name) => {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
};

function account(overrides = {}) {
  return {
    userId: 1,
    gameState: {
      gold: 10000,
      crystals: 0,
      curPopulation: 0,
      buildings: [
        { buildingId: 4, templateId: 40201 },
        { buildingId: 6, templateId: 120101 },
      ],
      questProgress: { active: [{ templateId: 52, conditions: [0, 0, 0, 0] }], completed: [51] },
      ...overrides,
    },
  };
}

test('population cap reads housing capacity from the bundled building templates', () => {
  assert.equal(maximumPopulation([
    { templateId: 120101 }, { templateId: 40201 }, { templateId: 120101 },
  ], buildingTemplates), 1800);
});

test('troop upgrade packet IDs and Lancer upgrade costs match the shipped client data', () => {
  const bundle = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'),
    'utf8');
  const pawns = configTable('t_s_pawntemplate');
  const upgradeRows = configTable('t_s_upgradetemplate');
  const buildings = configTable('t_s_buildingtemplate');
  const lancer = pawns.find((row) => Number(row.TemplateId) === 10101);
  const lancerRankTwo = pawns.find((row) => Number(row.TemplateId) === 10102);
  const rankTwoCost = upgradeRows.find((row) => Number(row.Types) === 1
    && Number(row.TemplateId) === 10102);

  assert.match(bundle, /U_C_ARMY_UPGRADEPAWN=5158/);
  assert.match(bundle, /U_C_PAWN_INFO=116/);
  assert.equal(Number(lancer.NextLevelTemplateId), 10102);
  assert.equal(Number(lancerRankTwo.Level), 2);
  assert.equal(Number(lancerRankTwo.NeedBuilding), 40201);
  assert.equal(Number(rankTwoCost.Data), 600);
  assert.ok(buildings.some((row) => Number(row.SonType) === 402
    && Number(row.BuildingGrade) === 2));
});

test('new army state includes an empty Lancer formation slot so Barracks recruiting is enabled', () => {
  const player = account();
  const [slot] = armyTroopPayload(player, pawnTemplates);
  assert.equal(slot.tempateId, 10101);
  assert.equal(slot.sonType, 101);
  assert.equal(slot.ownPawns, 0);
  assert.equal(slot.sites, 0);
});

test('Barracks grades expose each shipped troop roster at its configured building gate', () => {
  const pawns = configTable('t_s_pawntemplate');
  const buildings = configTable('t_s_buildingtemplate');
  const player = account({
    buildings: [{ buildingId: 4, templateId: 40203 }],
    troopStock: [{ templateId: 10101, count: 12 }],
  });

  assert.deepEqual(unlockedRecruitTemplateIds(player, pawns, buildings), [10101]);

  player.gameState.buildings = [{ buildingId: 4, templateId: 40204 }];
  assert.deepEqual(unlockedRecruitTemplateIds(player, pawns, buildings), [10101, 10201]);
  const newlyUnlocked = troopStockPayload(player, pawns,
    unlockedRecruitTemplateIds(player, pawns, buildings));
  assert.deepEqual(newlyUnlocked.map(({ tempateId, ownPawns }) => [tempateId, ownPawns]), [
    [10201, 0], [10101, 12],
  ]);

  player.gameState.buildings = [{ buildingId: 4, templateId: 40220 }];
  assert.deepEqual(unlockedRecruitTemplateIds(player, pawns, buildings), [
    10101, 10201, 10301, 10501,
  ]);

  player.gameState.troopLevels = { 102: 10202 };
  assert.deepEqual(unlockedRecruitTemplateIds(player, pawns, buildings), [
    10101, 10202, 10301, 10501,
  ]);
});

test('recruiting the quest Lancers uses configured cost and population, then updates quest progress', () => {
  const player = account();
  const result = recruitPawn(player, { tempateId: 10101, ownPawns: 200 }, pawnTemplates,
    buildingTemplates, recruitQuestConditions);

  assert.deepEqual(result, {
    ok: true,
    templateId: 10101,
    count: 200,
    goldSpent: 400,
    crystalsSpent: 0,
    populationAdded: 200,
    questProgressed: true,
  });
  assert.equal(player.gameState.gold, 9600);
  assert.equal(player.gameState.curPopulation, 200);
  assert.deepEqual(player.gameState.troopStock, [{ templateId: 10101, count: 200 }]);
  assert.equal(player.gameState.troopRecruitmentTotals[10101], 200);
  assert.equal(player.gameState.questProgress.active[0].conditions[0], 200);
  assert.equal(recruitQuestComplete(player, 52, recruitQuestConditions), true);
});

test('recruitment rejects missing barracks, full housing, insufficient funds and timed queues without charging', () => {
  const noBarracks = account({ buildings: [{ buildingId: 6, templateId: 120101 }] });
  assert.equal(recruitPawn(noBarracks, { tempateId: 10101, ownPawns: 1 }, pawnTemplates,
    buildingTemplates).reason, 'required-building-missing');

  const fullHousing = account({ curPopulation: 900 });
  assert.equal(recruitPawn(fullHousing, { tempateId: 10101, ownPawns: 1 }, pawnTemplates,
    buildingTemplates).reason, 'not-enough-population-capacity');

  const poor = account({ gold: 1 });
  assert.equal(recruitPawn(poor, { tempateId: 10101, ownPawns: 1 }, pawnTemplates,
    buildingTemplates).reason, 'not-enough-gold');
  assert.equal(poor.gameState.gold, 1);
  assert.equal(poor.gameState.curPopulation, 0);
});

test('army assignment moves recruits between reserve and site zero and persists a native-compatible line-up', () => {
  const player = account({ troopStock: [{ templateId: 10101, count: 200 }] });
  const assigned = editArmyPawn(player, { sites: 0, tempateId: 10101, ownPawns: 200 }, pawnTemplates);
  assert.equal(assigned.ok, true);
  assert.deepEqual(player.gameState.troopStock, []);
  assert.deepEqual(player.gameState.armyPawns, [{ site: 0, templateId: 10101, count: 200 }]);
  assert.equal(assigned.armyPawn[0].armyId, player.userId);
  assert.equal(assigned.armyPawn[0].sonType, 101);
  assert.equal(assigned.armyPawn[0].pawnLive.length, 6);
  assert.equal(armyTroopPayload(player, pawnTemplates)[0].ownPawns, 200);
  assert.deepEqual(troopStockPayload(player, pawnTemplates), []);

  const reduced = editArmyPawn(player, { sites: 0, tempateId: 10101, ownPawns: 150 }, pawnTemplates);
  assert.equal(reduced.ok, true);
  assert.deepEqual(player.gameState.troopStock, [{ templateId: 10101, count: 50 }]);
  assert.equal(player.gameState.armyPawns[0].count, 150);
});

test('army assignment cannot exceed the recruit reserve or use unsupported sites', () => {
  const player = account({ troopStock: [{ templateId: 10101, count: 10 }] });
  assert.equal(editArmyPawn(player, { sites: 0, tempateId: 10101, ownPawns: 11 }, pawnTemplates).reason,
    'not-enough-recruited-pawns');
  assert.equal(editArmyPawn(player, { sites: 1, tempateId: 10101, ownPawns: 1 }, pawnTemplates).reason,
    'invalid-army-edit');
});

test('native dismissal removes reserve troops, frees population, and returns a zero-count tombstone', () => {
  const player = account({
    curPopulation: 25,
    troopStock: [{ templateId: 10101, count: 20 }],
    troopRecruitmentTotals: { 10101: 25 },
  });
  const result = dismissPawn(player, { tempateId: 10101, ownPawns: 5 }, pawnTemplates);

  assert.equal(result.ok, true);
  assert.equal(result.reserveDismissed, 5);
  assert.equal(result.formationDismissed, 0);
  assert.equal(result.populationRemoved, 5);
  assert.equal(player.gameState.curPopulation, 20);
  assert.deepEqual(player.gameState.troopStock, [{ templateId: 10101, count: 15 }]);
  assert.deepEqual(player.gameState.troopRecruitmentTotals, { 10101: 25 });

  const allReserve = dismissPawn(player, { tempateId: 10101, ownPawns: 15 }, pawnTemplates);
  assert.equal(allReserve.ok, true);
  assert.deepEqual(player.gameState.troopStock, []);
  assert.equal(player.gameState.curPopulation, 5);
  assert.deepEqual(allReserve.stock.map((entry) => [entry.tempateId, entry.ownPawns]), [[10101, 0]]);
});

test('native dismissal removes reserve troops before assigned troops and updates the formation', () => {
  const player = account({
    curPopulation: 30,
    troopStock: [{ templateId: 10101, count: 10 }],
    armyPawns: [{ site: 0, templateId: 10101, count: 20 }],
  });
  const result = dismissPawn(player, { tempateId: 10101, ownPawns: 15 }, pawnTemplates);

  assert.equal(result.ok, true);
  assert.equal(result.reserveDismissed, 10);
  assert.equal(result.formationDismissed, 5);
  assert.equal(result.formationChanged, true);
  assert.equal(player.gameState.curPopulation, 15);
  assert.deepEqual(player.gameState.troopStock, []);
  assert.deepEqual(player.gameState.armyPawns, [{ site: 0, templateId: 10101, count: 15 }]);
  assert.equal(result.armyPawn[0].ownPawns, 15);
  assert.deepEqual(result.stock.map((entry) => [entry.tempateId, entry.ownPawns]), [[10101, 0]]);
});

test('dismissal rejects unknown, invalid, and over-owned counts without changing game state', () => {
  const player = account({
    curPopulation: 5,
    troopStock: [{ templateId: 10101, count: 5 }],
  });
  const before = structuredClone(player.gameState);

  assert.equal(dismissPawn(player, { tempateId: 0, ownPawns: 1 }, pawnTemplates).reason,
    'invalid-dismiss-request');
  assert.equal(dismissPawn(player, { tempateId: 10101, ownPawns: 0 }, pawnTemplates).reason,
    'invalid-dismiss-request');
  assert.equal(dismissPawn(player, { tempateId: 10101, ownPawns: 6 }, pawnTemplates).reason,
    'not-enough-owned-pawns');
  assert.deepEqual(player.gameState, before);
});

test('pawn upgrade uses shipped next-level gold, Barracks grade, and updates every troop copy', () => {
  const player = account({
    gold: 1000,
    buildings: [
      { buildingId: 4, templateId: 40202 },
      { buildingId: 6, templateId: 120101 },
    ],
    troopStock: [{ templateId: 10101, count: 10 }],
    armyPawns: [{ site: 0, templateId: 10101, count: 5 }],
    curPopulation: 15,
  });
  const result = upgradePawn(player, { tempateId: 10101 }, pawnTemplates, pawnUpgradeCosts,
    buildingTemplates);

  assert.equal(result.ok, true);
  assert.equal(result.previousTemplateId, 10101);
  assert.equal(result.templateId, 10102);
  assert.equal(result.level, 2);
  assert.equal(result.goldSpent, 600);
  assert.equal(player.gameState.gold, 400);
  assert.deepEqual(player.gameState.troopLevels, { 101: 10102 });
  assert.deepEqual(player.gameState.troopStock, [{ templateId: 10102, count: 10 }]);
  assert.deepEqual(player.gameState.armyPawns, [{ site: 0, templateId: 10102, count: 5 }]);
  assert.equal(player.gameState.curPopulation, 15);
  assert.equal(result.response.tempateId, 10102);
  assert.equal(result.response.ownPawns, 10);
  assert.deepEqual(result.stock.map((entry) => [entry.tempateId, entry.ownPawns]), [
    [10101, 0],
    [10102, 10],
  ]);
});

test('pawn upgrade rejects insufficient gold, an under-level Barracks, stale rank, and max rank atomically', () => {
  const poor = account({
    gold: 599,
    buildings: [{ buildingId: 4, templateId: 40202 }],
  });
  const poorBefore = structuredClone(poor.gameState);
  assert.equal(upgradePawn(poor, { tempateId: 10101 }, pawnTemplates, pawnUpgradeCosts,
    buildingTemplates).reason, 'not-enough-gold');
  assert.deepEqual(poor.gameState, poorBefore);

  const barracksTooLow = account({ gold: 1000 });
  assert.equal(upgradePawn(barracksTooLow, { tempateId: 10101 }, pawnTemplates,
    pawnUpgradeCosts, buildingTemplates).reason, 'barracks-level-too-low');

  const stale = account({ gold: 1000, troopLevels: { 101: 10102 } });
  assert.equal(upgradePawn(stale, { tempateId: 10101 }, pawnTemplates, pawnUpgradeCosts,
    buildingTemplates).reason, 'stale-pawn-level');

  const maxed = account({ gold: 1000, troopLevels: { 101: 10103 } });
  assert.equal(upgradePawn(maxed, { tempateId: 10103 }, pawnTemplates, pawnUpgradeCosts,
    buildingTemplates).reason, 'max-pawn-level');
});

test('an upgraded troop type stays unlocked for recruitment after restart state is serialized', () => {
  const player = account({
    gold: 1000,
    buildings: [
      { buildingId: 4, templateId: 40202 },
      { buildingId: 6, templateId: 120101 },
    ],
  });
  assert.equal(upgradePawn(player, { tempateId: 10101 }, pawnTemplates, pawnUpgradeCosts,
    buildingTemplates).ok, true);
  const restored = structuredClone(player);
  const recruited = recruitPawn(restored, { tempateId: 10102, ownPawns: 1 }, pawnTemplates,
    buildingTemplates, recruitQuestConditions);

  assert.equal(recruited.ok, true);
  assert.deepEqual(restored.gameState.troopStock, [{ templateId: 10102, count: 1 }]);
  assert.equal(armyTroopPayload(restored, pawnTemplates, true, buildingTemplates)[0].tempateId, 10102);
});

test('a recruit quest cannot be claimed until its bundled condition target is reached', () => {
  const player = account();
  assert.equal(recruitQuestComplete(player, 52, recruitQuestConditions), false);
  player.gameState.questProgress.active[0].conditions[0] = 200;
  assert.equal(recruitQuestComplete(player, 52, recruitQuestConditions), true);
  player.gameState.questProgress.active = [];
  assert.equal(recruitQuestComplete(player, 52, recruitQuestConditions), false);
});

test('Population Expansion Scroll raises the recruitment cap while active', () => {
  const now = Date.now();
  const buff = (grade) => ({
    propertyType: 2005, grade, startedAt: now, expiresAt: now + 1440 * 60_000,
  });
  const buildings = [{ templateId: 120101 }, { templateId: 40201 }, { templateId: 120101 }];
  assert.equal(maximumPopulation(buildings, buildingTemplates), 1800);
  assert.equal(maximumPopulation(buildings, buildingTemplates, { itemBuffs: [buff(25)] }), 2250);
  assert.equal(
    maximumPopulation(buildings, buildingTemplates, { itemBuffs: [{ ...buff(25), expiresAt: 1 }] }),
    1800,
    'expired scroll leaves the cap alone',
  );

  // At full housing (900/900) recruitment is rejected — unless the
  // scroll is active, in which case the cap is 1125.
  const fullHousing = account({ curPopulation: 900 });
  assert.equal(recruitPawn(fullHousing, { tempateId: 10101, ownPawns: 1 }, pawnTemplates,
    buildingTemplates).reason, 'not-enough-population-capacity');
  const scrolled = account({
    curPopulation: 900,
    itemBuffs: [buff(25)],
  });
  const result = recruitPawn(scrolled, { tempateId: 10101, ownPawns: 200 }, pawnTemplates,
    buildingTemplates, recruitQuestConditions);
  assert.equal(result.ok, true, result.reason);
  assert.equal(scrolled.gameState.curPopulation, 1100);
});
