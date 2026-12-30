'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  LOCAL_MAINLINE_QUEST_IDS,
  evaluateQuestObjectives,
  nextLocalMainlineQuest,
  isWildsCityQuestUnlocked,
  WILDS_CITY_QUEST_IDS,
  WILDS_CITY_QUEST_PREREQUISITE_ID,
  recordQuestActionProgress,
  recordCloudCityNpcQuestProgress,
  recordFormationQuestProgress,
  recordQuestBattleProgress,
} = require('./quest-system');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}

const questTemplates = new Map(loadTable('t_s_questtemplate').map((row) => [Number(row.TemplateId), row]));
const questConditions = loadTable('t_s_questcondiction');
const buildingTemplates = loadTable('t_s_buildingtemplate');
const pawnTemplates = new Map(loadTable('t_s_pawntemplate').map((row) => [Number(row.TemplateId), row]));
const itemTemplates = new Map(loadTable('t_s_itemtemplate').map((row) => [Number(row.TemplateId), row]));
const campaignNodes = loadTable('t_s_campaigndata');
const heroRuneTemplates = new Map(loadTable('t_s_runetemplate')
  .map((row) => [Number(row.TemplateId), row]));
const mountPropertyExpRows = loadTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 18);
const cloudCityNodes = loadTable('t_s_mapnode').filter((row) => Number(row.MapId) === 10000);

test('after the tutorial the mainline is city, Preparação, then Worgs — never Hostil', () => {
  // The video reference (Teste90): Taurens Estúpidos → Melhorar a
  // Prefeitura (51) → Preparação (52, recruit 200 Lancers) → Eliminação
  // de Worgs (70, the first campaign). Quest 100 "Pilhar uma Cidade
  // Hostil" never appears anywhere in this flow.
  assert.deepEqual(LOCAL_MAINLINE_QUEST_IDS.slice(0, 3), [51, 52, 70]);
  assert.equal(LOCAL_MAINLINE_QUEST_IDS.includes(100), false);
  assert.equal(LOCAL_MAINLINE_QUEST_IDS.includes(411), false);
  let progress = { active: [], completed: [45, 50] };
  for (const expected of [51, 52, 70]) {
    const next = nextLocalMainlineQuest(questTemplates, progress);
    assert.equal(Number(next && next.TemplateId), expected);
    progress = { active: [], completed: [...progress.completed, expected] };
  }
});

test('local mainline advances by shipped prerequisite IDs through the supported city chain', () => {
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, {
    active: [], completed: [45, 51],
  }).TemplateId), 52);
  let progress = { active: [], completed: [45, 51, 52] };
  for (const expected of [70, 80, 81, 82, 101]) {
    const next = nextLocalMainlineQuest(questTemplates, progress);
    assert.equal(Number(next && next.TemplateId), expected);
    progress = {
      active: [],
      completed: [...progress.completed, expected],
    };
  }
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, progress).TemplateId), 120);
  assert.equal(nextLocalMainlineQuest(questTemplates, {
    active: [{ templateId: 80 }], completed: [45, 51, 52, 70],
  }), null);
});

test('local mainline follows the shipped troop-upgrade prerequisite into Baylon quests', () => {
  let progress = { active: [], completed: [45, 51, 52, 70, 80, 81, 82] };
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, progress).TemplateId), 101);
  progress = { active: [], completed: [...progress.completed, 101] };
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, progress).TemplateId), 120);
  progress = { active: [], completed: [...progress.completed, 120] };
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, progress).TemplateId), 130);
  progress = { active: [], completed: [...progress.completed, 130] };
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, progress).TemplateId), 944);
  progress = { active: [], completed: [...progress.completed, 944] };
  assert.equal(Number(nextLocalMainlineQuest(questTemplates, progress).TemplateId), 121);
});

test('extended mainline continues past 130 so the story does not stall', () => {
  // The mainline used to end at 130, so a player who finished it had no
  // next quest and the client showed "all tasks completed". The chain now
  // runs through the shipped prerequisites to 623.
  const fullChain = [51, 52, 70, 80, 81, 82, 101, 120, 130, 944, 121, 160,
    181, 182, 225, 265, 264, 210, 190, 312, 230, 240, 250, 351, 281, 270,
    188, 391, 280, 412, 300, 310, 441, 471, 360, 945, 461, 769, 946, 472,
    764, 350, 380, 400, 410, 420, 502, 551, 6, 430, 440, 581, 460, 470,
    480, 621, 3, 623];
  let progress = { active: [], completed: [45] };
  for (const expected of fullChain) {
    const next = nextLocalMainlineQuest(questTemplates, progress);
    assert.equal(Number(next && next.TemplateId), expected,
      `expected mainline quest ${expected} after completing ${progress.completed.join(',')}`);
    progress = { active: [], completed: [...progress.completed, expected] };
  }
  assert.equal(nextLocalMainlineQuest(questTemplates, progress), null);
});

test('quest clearance reflects live building, recruit, and troop-upgrade requirements', () => {
  const hallGrades = new Map(buildingTemplates.filter((row) => Number(row.SonType) === 901)
    .map((row) => [Number(row.BuildingGrade), Number(row.TemplateId)]));
  const account = {
    grade: 8,
    gameState: {
      buildings: [{ templateId: hallGrades.get(4) }],
      questProgress: { active: [{ templateId: 52, conditions: [199, 0, 0, 0] }], completed: [] },
      troopLevels: {},
    },
  };
  const opts = { buildingTemplates, pawnTemplates, itemTemplates };
  let result = evaluateQuestObjectives(account, 51, questConditions, opts);
  assert.equal(result.complete, false);
  assert.equal(result.conditions[0], 4);

  account.gameState.buildings[0].templateId = hallGrades.get(5);
  result = evaluateQuestObjectives(account, 51, questConditions, opts);
  assert.equal(result.complete, true);

  result = evaluateQuestObjectives(account, 52, questConditions, opts);
  assert.equal(result.complete, false);
  assert.equal(result.conditions[0], 199);
  account.gameState.questProgress.active[0].conditions[0] = 200;
  assert.equal(evaluateQuestObjectives(account, 52, questConditions, opts).complete, true);

  const lancerLevel3 = [...pawnTemplates.values()].find((row) => Number(row.MasterType) === 1
    && Number(row.Level) === 3);
  account.gameState.troopLevels[String(Number(lancerLevel3.SonType))] = Number(lancerLevel3.TemplateId);
  assert.equal(evaluateQuestObjectives(account, 101, questConditions, opts).complete, true);
});

test('Equipment Enchantment quest completes when any owned gear reaches its required strengthen grade', () => {
  const account = {
    userId: 7,
    grade: 10,
    gameState: {
      questProgress: { active: [{ templateId: 121, conditions: [0, 0, 0, 0] }], completed: [944] },
      inventory: [
        { id: 1, templateId: 1011103, count: 1, bagType: 4, objectId: 7, strengthenGrade: 2 },
        { id: 2, templateId: 1011104, count: 1, bagType: 0, objectId: 0, strengthenGrade: 2 },
        { id: 3, templateId: 1011105, count: 1, bagType: 1, objectId: 0, strengthenGrade: 1 },
      ],
    },
  };
  const objective = (state) => evaluateQuestObjectives(state, 121, questConditions, { itemTemplates });

  let result = objective(account);
  assert.equal(result.complete, false);
  assert.equal(result.conditions[0], 0);

  account.gameState.inventory[1].strengthenGrade = 3;
  result = objective(account);
  assert.equal(result.complete, true);
  assert.equal(result.conditions[0], 1);

  account.gameState.inventory[1].objectId = 999;
  result = objective(account);
  assert.equal(result.complete, false, 'staged gear owned by another character does not count');
});

test('battle and formation objectives record only completed local actions', () => {
  const account = {
    userId: 1,
    gameState: {
      questProgress: { active: [{ templateId: 80, conditions: [0, 0, 0, 0] }], completed: [] },
    },
  };
  const battle = {
    campaignType: 'worg',
    nodeId: 102109,
    enemyTemplateIds: [1011],
    enemyTemplateKinds: ['hero'],
    enemyArmyCounts: [1],
    enemyHp: [0],
  };
  assert.equal(recordQuestBattleProgress(account, battle, questConditions, [
    { Id: 102109, CampaignId: 1021 },
  ]), true);
  assert.equal(evaluateQuestObjectives(account, 80, questConditions).complete, true);

  account.gameState.questProgress.active.push({ templateId: 160, conditions: [0, 0, 0, 0] });
  account.gameState.armyPawns = [{ site: 0, templateId: 1, count: 1 }];
  assert.equal(recordFormationQuestProgress(account, questConditions), true);
  assert.equal(evaluateQuestObjectives(account, 160, questConditions).complete, true);
});

test('learned hero runes and rune levels complete their configured objectives from live state', () => {
  const account = {
    userId: 7,
    grade: 80,
    gameState: {
      questProgress: { active: [{ templateId: 906 }, { templateId: 907 }, { templateId: 910 }], completed: [] },
      heroRunes: [{ runeId: 210, runeType: 2, runeGp: 100000 }],
    },
  };
  const options = { heroRuneTemplates };
  assert.equal(evaluateQuestObjectives(account, 906, questConditions, options).complete, true,
    'the learned RuneType 2 marks Brutality Rune complete after reload');
  assert.equal(evaluateQuestObjectives(account, 907, questConditions, options).complete, false,
    'learning a different rune type cannot complete Rage Rune');
  account.gameState.heroRunes[0] = { runeId: 103, runeType: 1, runeGp: 5000 };
  assert.equal(evaluateQuestObjectives(account, 910, questConditions, options).complete, true,
    'rune level objectives read the current RuneGrade, not a stale action counter');
});

test('the next-day login objective becomes claimable after the next login and full day', () => {
  const acceptedAt = Date.UTC(2026, 0, 1, 12);
  const account = {
    lastLoginAt: acceptedAt + 24 * 60 * 60 * 1000 - 1,
    gameState: {
      questProgress: {
        active: [{ templateId: 5, addDate: '2026-01-01 12:00:00', conditions: [0, 0, 0, 0] }],
        completed: [],
      },
    },
  };
  let result = evaluateQuestObjectives(account, 5, questConditions);
  assert.equal(result.objectives[0].supported, true);
  assert.equal(result.complete, false);

  account.lastLoginAt = acceptedAt + 24 * 60 * 60 * 1000;
  result = evaluateQuestObjectives(account, 5, questConditions);
  assert.equal(result.conditions[0], 1);
  assert.equal(result.complete, true);
});

test('rune cleanse progress uses the configured rune type and current rune GP', () => {
  const account = {
    gameState: {
      questProgress: { active: [{ templateId: 911 }], completed: [] },
      heroRunes: [{ runeId: 510, runeType: 5, runeGp: 149 }],
    },
  };
  let result = evaluateQuestObjectives(account, 911, questConditions, { heroRuneTemplates });
  assert.equal(result.complete, false);
  assert.equal(result.conditions[0], 149);
  account.gameState.heroRunes[0].runeGp = 150;
  result = evaluateQuestObjectives(account, 911, questConditions, { heroRuneTemplates });
  assert.equal(result.complete, true);
});

test('Soul Engraving and mount-rank quests reflect their persisted progression', () => {
  const account = {
    userId: 7,
    grade: 80,
    gameState: { questProgress: { active: [{ templateId: 858 }, { templateId: 1902 }], completed: [] } },
  };
  assert.equal(evaluateQuestObjectives(account, 858, questConditions).complete, false);
  account.gameState.storeGp = 1;
  assert.equal(evaluateQuestObjectives(account, 858, questConditions).complete, true);

  const rankFive = mountPropertyExpRows.find((row) => Number(row.Grades) === 5);
  assert.ok(rankFive, 'release data contains the mount rank 5 threshold');
  account.gameState.mountTraining = { totalGp: Number(rankFive.Data) };
  assert.equal(evaluateQuestObjectives(account, 1902, questConditions, { mountPropertyExpRows }).complete, true);
});

test('Cloud City NPC dialogue objectives progress only at their matching reached NPC', () => {
  const account = {
    userId: 7,
    grade: 80,
    gameState: {
      questProgress: { active: [{ templateId: 229 }], completed: [] },
      questCounters: {},
    },
  };
  const node = (id) => cloudCityNodes.find((row) => Number(row.Id) === id);
  assert.equal(evaluateQuestObjectives(account, 229, questConditions).complete, false,
    'a finish request alone cannot satisfy the Asima dialogue objective');
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node(16)), false,
    'interacting with Lilith does not count as talking to Asima');
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node(17)), true);
  assert.equal(evaluateQuestObjectives(account, 229, questConditions).complete, true);
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, {
    ...node(17), MapId: 10001,
  }), false, 'a matching node in a different map cannot complete the quest');
});

test('Stargazing quests accept only their explicitly recorded successful operation type', () => {
  const account = {
    gameState: {
      questProgress: { active: [{ templateId: 959 }, { templateId: 960 }, { templateId: 961 }], completed: [] },
      questCounters: {},
    },
  };
  assert.equal(recordQuestActionProgress(account, questConditions, [98], { amount: 1 }), true);
  assert.equal(evaluateQuestObjectives(account, 959, questConditions).complete, true);
  assert.equal(evaluateQuestObjectives(account, 960, questConditions).complete, false);
  assert.equal(recordQuestActionProgress(account, questConditions, [99]), true);
  assert.equal(recordQuestActionProgress(account, questConditions, [100]), true);
  assert.equal(evaluateQuestObjectives(account, 960, questConditions).complete, true);
  assert.equal(evaluateQuestObjectives(account, 961, questConditions).complete, true);
});

test('successful socket, mount-training, and farm actions advance their active quests', () => {
  const account = {
    gameState: {
      questProgress: { active: [
        { templateId: 281, conditions: [0, 0, 0, 0] },
        { templateId: 753, conditions: [0, 0, 0, 0] },
        { templateId: 860, conditions: [0, 0, 0, 0] },
        { templateId: 862, conditions: [0, 0, 0, 0] },
        { templateId: 955, conditions: [0, 0, 0, 0] },
      ], completed: [] },
    },
  };
  assert.equal(recordQuestActionProgress(account, questConditions, [18]), true);
  assert.equal(evaluateQuestObjectives(account, 281, questConditions).complete, true);
  assert.equal(recordQuestActionProgress(account, questConditions, [71]), true);
  assert.equal(evaluateQuestObjectives(account, 753, questConditions).complete, true);
  const ownFarmHarvest = (row) => /^harvest in your own farm\b/i.test(row.CondictionTitle_en);
  assert.equal(recordQuestActionProgress(account, questConditions, [60], { predicate: ownFarmHarvest }), true);
  assert.equal(evaluateQuestObjectives(account, 860, questConditions).complete, false,
    'the own-farm harvest objective requires its configured two harvests');
  assert.equal(recordQuestActionProgress(account, questConditions, [60], { predicate: ownFarmHarvest }), true);
  assert.equal(evaluateQuestObjectives(account, 860, questConditions).complete, true);
  const pestObjective = (row) => /^kill pests twice\b/i.test(row.CondictionTitle_en);
  assert.equal(recordQuestActionProgress(account, questConditions, [61], { predicate: pestObjective }), true);
  assert.equal(evaluateQuestObjectives(account, 862, questConditions).complete, false);
  assert.equal(recordQuestActionProgress(account, questConditions, [61], { predicate: pestObjective }), true);
  assert.equal(evaluateQuestObjectives(account, 862, questConditions).complete, true);
  assert.equal(evaluateQuestObjectives(account, 955, questConditions).complete, false,
    'unrelated external-service objectives are not advanced by these local actions');
});

test('Cloud City map-node IDs advance the matching blank-title NPC quests', () => {
  const account = {
    userId: 7,
    grade: 80,
    gameState: {
      questProgress: { active: [{ templateId: 963 }], completed: [] },
      questCounters: {},
    },
  };
  const node = (id) => cloudCityNodes.find((row) => Number(row.Id) === id);

  assert.equal(evaluateQuestObjectives(account, 963, questConditions).supported, true);
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node(26)), false,
    'Brad cannot satisfy the guard recruitment dialogue objective');
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node(22)), true,
    'Al Guard Recruitment matches the configured Cloud City node ID');
  assert.equal(evaluateQuestObjectives(account, 963, questConditions).complete, true);

  account.gameState.questProgress.active = [{ templateId: 966 }];
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node(22)), false,
    'the guard interaction cannot satisfy the class advancement dialogue objective');
  assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node(26)), true,
    'Brad Class Advancement matches the configured Cloud City node ID');
  assert.equal(evaluateQuestObjectives(account, 966, questConditions).complete, true);
});

test('every configured Cloud City NPC dialogue objective is connected to its configured node', () => {
  const cloudNpcObjectives = questConditions.filter((row) => Number(row.CondictionType) === 85
    && String(row.Para4 || '').startsWith('10000,'));
  assert.ok(cloudNpcObjectives.length > 0);

  for (const condition of cloudNpcObjectives) {
    const nodeId = Number(String(condition.Para4).split(',')[1]);
    const node = cloudCityNodes.find((entry) => Number(entry.Id) === nodeId);
    assert.ok(node, `Cloud City quest ${condition.TemplateId} references existing NPC node ${nodeId}`);
    const account = {
      userId: 7,
      gameState: {
        questProgress: { active: [{ templateId: Number(condition.TemplateId) }], completed: [] },
        questCounters: {},
      },
    };
    assert.equal(recordCloudCityNpcQuestProgress(account, questConditions, node), true,
      `Cloud City quest ${condition.TemplateId}:${condition.CondictionID} advances at ${node.NodeName_en}`);
    assert.ok(evaluateQuestObjectives(account, condition.TemplateId, questConditions)
      .objectives.some((objective) => objective.conditionId === Number(condition.CondictionID)
        && objective.current > 0));
  }
});

test('consuming the configured Runestones advances and completes type-77 quests', () => {
  const account = {
    gameState: {
      questProgress: { active: [{ templateId: 186 }, { templateId: 908 }, { templateId: 909 }], completed: [] },
      questCounters: {},
    },
  };

  assert.equal(recordQuestActionProgress(account, questConditions, [77], {
    amount: 5,
    predicate: (row) => Number(row.Para1) === 3020010,
  }), true);
  assert.equal(evaluateQuestObjectives(account, 186, questConditions).complete, true);
  assert.equal(evaluateQuestObjectives(account, 908, questConditions).complete, false,
    'consuming one specific Runestone does not satisfy the generic ten-rune quest');

  assert.equal(recordQuestActionProgress(account, questConditions, [77], { amount: 10 }), true);
  assert.equal(evaluateQuestObjectives(account, 908, questConditions).complete, true);
  assert.equal(recordQuestActionProgress(account, questConditions, [77], {
    amount: 20,
    predicate: (row) => Number(row.Para1) === 3020004,
  }), true);
  assert.equal(evaluateQuestObjectives(account, 909, questConditions).complete, true);
});

test('event-backed objectives expose recorded progress for every locally wired condition type', () => {
  const eventTypes = [
    12, 15, 16, 18, 19, 20, 30, 31, 35, 36, 38, 40, 41, 42, 45, 46, 47, 53, 54,
    59, 60, 61, 71, 77, 91, 98, 99, 100, 102, 103,
  ];
  for (const type of eventTypes) {
    const row = questConditions.find((condition) => Number(condition.CondictionType) === type);
    assert.ok(row, `release data contains event-backed condition type ${type}`);
    const questId = Number(row.TemplateId);
    const account = {
      gameState: {
        questProgress: { active: [{ templateId: questId }], completed: [] },
        questCounters: {},
      },
    };
    assert.equal(recordQuestActionProgress(account, questConditions, [type]), true,
      `condition type ${type} should record its local action`);
    const objective = evaluateQuestObjectives(account, questId, questConditions).objectives
      .find((entry) => entry.conditionId === Number(row.CondictionID));
    assert.ok(objective && objective.supported && objective.current > 0,
      `condition type ${type} should display the stored action progress`);
  }
});

test('every shipped main and side objective type is evaluated or explicitly unavailable locally', () => {
  const locallyUnavailableTypes = new Set([
    1, 7, 33, 37, 44, 48, 50, 52, 56, 57,
    63, 64, 65, 66, 74, 79, 80, 86, 87, 89, 90, 93, 216,
  ]);
  const options = {
    buildingTemplates,
    campaignNodes,
    heroRuneTemplates,
    itemTemplates,
    mountPropertyExpRows,
    pawnTemplates,
    guildMembershipForUser: () => false,
    guildLevelForUser: () => 0,
  };
  const unavailable = new Set();
  for (const template of questTemplates.values()) {
    if (![0, 6].includes(Number(template.TemplateType))) continue;
    const result = evaluateQuestObjectives({
      userId: 1,
      grade: 1000,
      gameState: {},
    }, template.TemplateId, questConditions, options);
    for (const type of result.unsupportedConditionTypes) unavailable.add(type);
  }

  assert.deepEqual([...unavailable].sort((a, b) => a - b),
    [...locallyUnavailableTypes].sort((a, b) => a - b));
  for (const row of questConditions.filter((condition) => Number(condition.CondictionType) === 85)) {
    const isCloudCityNpc = String(row.Para4 || '').startsWith('10000,');
    if (!isCloudCityNpc) continue;
    assert.equal(evaluateQuestObjectives({ gameState: {} }, row.TemplateId, questConditions, options)
      .unsupportedConditionTypes.includes(85), false,
    `Cloud City NPC objective ${row.TemplateId}:${row.CondictionID} should be supported`);
  }
});

test('successful tree energizing and Town Hall levy advance only matching active quests', () => {
  const account = {
    gameState: {
      questProgress: { active: [
        { templateId: 22, conditions: [0, 0, 0, 0] },
        { templateId: 260, conditions: [0, 0, 0, 0] },
        { templateId: 763, conditions: [0, 0, 0, 0] },
      ], completed: [] },
    },
  };
  const friendTree = (row) => /energize.*friends' tree of ancients/i.test(row.CondictionTitle_en);
  assert.equal(recordQuestActionProgress(account, questConditions, [20], { predicate: friendTree }), true);
  assert.equal(evaluateQuestObjectives(account, 22, questConditions).complete, false);
  assert.equal(evaluateQuestObjectives(account, 260, questConditions).conditions[0], 0,
    'a friend-tree action does not count as an own-tree energize');
  assert.equal(recordQuestActionProgress(account, questConditions, [42]), true);
  assert.equal(evaluateQuestObjectives(account, 763, questConditions).complete, true);
});

test('Orc Bones collection counts defeated shipped Tauren templates on Orc Plains maps', () => {
  const account = {
    grade: 15,
    gameState: {
      inventory: [],
      questProgress: { active: [{ templateId: 270, conditions: [0, 0, 0, 0] }], completed: [281] },
    },
  };
  const objectiveOptions = { pawnTemplates, itemTemplates };
  const firstBattle = {
    campaignType: 'orc-plains',
    nodeId: 108102,
    enemyTemplateIds: [2052, 2051, 2051],
    enemyArmyCounts: [5, 3, 9],
    enemyHp: [0, 0, 0],
  };
  assert.equal(pawnTemplates.has(2052), true);
  assert.equal(itemTemplates.has(2052), false);
  assert.equal(recordQuestBattleProgress(account, firstBattle, questConditions, campaignNodes, objectiveOptions), true);
  let result = evaluateQuestObjectives(account, 270, questConditions, objectiveOptions);
  assert.equal(result.conditions[0], 5);
  assert.equal(result.complete, false);

  const secondBattle = {
    campaignType: 'orc-plains',
    nodeId: 108203,
    enemyTemplateIds: [2052, 2053, 2052],
    enemyArmyCounts: [2, 6, 8],
    enemyHp: [0, 0, 0],
  };
  assert.equal(recordQuestBattleProgress(account, secondBattle, questConditions, campaignNodes, objectiveOptions), true);
  result = evaluateQuestObjectives(account, 270, questConditions, objectiveOptions);
  assert.equal(result.conditions[0], 10, 'the shipped objective target caps at ten Tauren kills');
  assert.equal(result.complete, true);

  const otherCampaignBattle = {
    ...firstBattle,
    campaignType: 'tribal-plateau',
    nodeId: 109102,
  };
  const freshAccount = {
    grade: 15,
    gameState: {
      inventory: [],
      questProgress: { active: [{ templateId: 270, conditions: [0, 0, 0, 0] }], completed: [281] },
    },
  };
  assert.equal(recordQuestBattleProgress(freshAccount, otherCampaignBattle, questConditions, campaignNodes, objectiveOptions), false);
  assert.equal(evaluateQuestObjectives(freshAccount, 270, questConditions, objectiveOptions).conditions[0], 0,
    'matching enemies in Tribal Plateau do not count toward the Orc Plains quest');
});

test('unimplemented online objectives remain incomplete and cannot be claimed', () => {
  const result = evaluateQuestObjectives({ grade: 20, gameState: {} }, 60, questConditions);
  assert.equal(result.supported, false);
  assert.equal(result.complete, false);
  assert.deepEqual(result.unsupportedConditionTypes, [7]);
});

test('Baylon quest conditions clear only after its local campaign completion marker', () => {
  const account = {
    grade: 9,
    gameState: { completedCampaignIds: [] },
  };
  assert.equal(evaluateQuestObjectives(account, 120, questConditions).complete, false);
  account.gameState.completedCampaignIds.push(1002);
  assert.equal(evaluateQuestObjectives(account, 120, questConditions).complete, true);
  assert.equal(evaluateQuestObjectives(account, 130, questConditions).complete, true);
});

test('Wilds city quests unlock only after Preparação (recruit the Lancers)', () => {
  assert.deepEqual([...WILDS_CITY_QUEST_IDS], [100, 411]);
  assert.equal(WILDS_CITY_QUEST_PREREQUISITE_ID, 52);
  // Fresh out of the tutorial: city quest done, Lancers not yet recruited.
  assert.equal(isWildsCityQuestUnlocked({ active: [], completed: [45, 50, 51] }), false);
  assert.equal(isWildsCityQuestUnlocked({ active: [{ templateId: 52 }], completed: [45, 50, 51] }), false);
  // Preparação completed: the city attacks open.
  assert.equal(isWildsCityQuestUnlocked({ active: [], completed: [45, 50, 51, 52] }), true);
});

test('a Wilds city win records quest type 8: quest 100 completes, 411 advances to 1/2', () => {
  // The battle finish handler records condition type 8 on a Wilds win
  // with battleType 4 — a Type 1 city attack, which is what attacking a
  // bot player-city starts. One such win must complete quest 100
  // ("Pilhar uma cidade", Para2 1) and leave its sequel 411 ("Pilhar
  // cidades próximas duas vezes", Para2 2) at 1/2, so the second bot city
  // finishes it.
  const account = {
    userId: 23,
    grade: 160,
    gameState: {
      questProgress: {
        active: [
          { templateId: 100, conditions: [0, 0, 0, 0] },
          { templateId: 411, conditions: [0, 0, 0, 0] },
        ],
        completed: [45, 51, 52],
      },
      questCounters: {},
    },
  };
  assert.equal(evaluateQuestObjectives(account, 100, questConditions).complete, false);
  assert.equal(recordQuestActionProgress(account, questConditions, [8]), true);
  assert.equal(account.gameState.questCounters['100:1'], 1);
  assert.equal(evaluateQuestObjectives(account, 100, questConditions).complete, true,
    'one city win completes quest 100');
  const afterFirstWin = evaluateQuestObjectives(account, 411, questConditions);
  assert.equal(afterFirstWin.complete, false);
  assert.equal(afterFirstWin.conditions[0], 1, 'quest 411 sits at 1/2 after one city win');
  assert.equal(recordQuestActionProgress(account, questConditions, [8]), true);
  assert.equal(evaluateQuestObjectives(account, 411, questConditions).complete, true,
    'a second city win completes quest 411');
});
