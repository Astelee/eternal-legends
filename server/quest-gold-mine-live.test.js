'use strict';

// Quest 100 "Ocupe uma Mina de Ouro" did NOT complete when Diego occupied a
// gold mine (2026-12-30 ~01:45 -03, print: tracker "Ocupar 1 Mina de Ouro
// (0/1)" after occupying). The quest-system unit tests use a MOCKED mine
// template ({ ResourcesId: -100 }), so they cannot catch a break in the
// real data path. This test drives the same functions with the REAL
// release tables (t_s_mapmine + t_s_mapphysicposition through
// expandWildsMineSites, copies = 0, the live setting) and a REAL gold-mine
// occupation, and pins down the 52-gate: when quest 52 "Preparação" is not
// completed, the city-tracker cleanup drops quest 100 from the active
// list, and recordWildsGoldMineQuestProgress (which only iterates active
// quests) can never record the occupation.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  evaluateQuestObjectives,
  recordWildsGoldMineQuestProgress,
  isWildsCityQuestUnlocked,
  WILDS_CITY_QUEST_IDS,
} = require('./quest-system');
const { expandWildsMineSites } = require('./wilds');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}
const questConditions = loadTable('t_s_questcondiction');
const positionRows = loadTable('t_s_mapphysicposition');
const mapMineRows = loadTable('t_s_mapmine');

// The server's exact resolver (server/index.js wildsMineTemplate) over the
// expanded rows, with the live copies = 0 setting.
const expanded = expandWildsMineSites(positionRows, mapMineRows);
const wildsMineTemplate = (positionId, nodeId) => expanded.mapMineRows
  .find((row) => Number(row.Positionid) === Number(positionId)
    && Number(row.ID) === Number(nodeId)) || null;

function realGoldMineSite() {
  const site = expanded.positionRows.find((row) => Number(row.Type) === 3
    && expanded.mapMineRows.some((mine) => Number(mine.Positionid) === Number(row.ID)));
  assert.ok(site, 'a Type 3 mine site exists in the release data');
  const tiers = expanded.mapMineRows
    .filter((mine) => Number(mine.Positionid) === Number(site.ID))
    .sort((a, b) => Number(a.Grade) - Number(b.Grade));
  assert.ok(tiers.length > 0, 'the site has mine tiers');
  return { site, tier: tiers[0], tiers };
}

function accountWithOccupation(questId, mineCount, completed = [51, 52]) {
  const { site, tier } = realGoldMineSite();
  const occupations = [];
  for (let index = 0; index < mineCount; index += 1) {
    occupations.push({
      mapId: 5,
      positionId: Number(site.ID),
      nodeId: Number(tier.ID),
      sonNodeId: 1 + index,
    });
  }
  return {
    grade: 160,
    gameState: {
      wildsMineOccupations: occupations,
      questProgress: {
        active: [{ templateId: questId, conditions: [0, 0, 0, 0] }],
        completed: [...completed],
      },
      questCounters: {},
    },
  };
}

test('real gold-mine occupation completes quest 100 (live data, live resolver)', () => {
  const { site, tier, tiers } = realGoldMineSite();
  assert.equal(Number(tier.ResourcesId), -100, 'gold-mine tier carries ResourcesId -100');
  assert.ok(tiers.every((row) => Number(row.ResourcesId) === -100));
  const account = accountWithOccupation(100, 1);
  const options = { wildsMineTemplate };
  assert.equal(
    evaluateQuestObjectives(account, 100, questConditions, options).complete,
    true,
  );
  assert.deepEqual(
    evaluateQuestObjectives(account, 100, questConditions, options).conditions,
    [1, 0, 0, 0],
  );
  assert.equal(recordWildsGoldMineQuestProgress(account, questConditions, options), true);
  assert.equal(account.gameState.questCounters['100:1'], 1);
});

test('real gold-mine occupations: 1 mine leaves 411 at 1/2, 2 mines complete it', () => {
  const one = accountWithOccupation(411, 1);
  assert.equal(recordWildsGoldMineQuestProgress(one, questConditions, { wildsMineTemplate }), true);
  assert.equal(one.gameState.questCounters['411:1'], 1);
  assert.equal(
    evaluateQuestObjectives(one, 411, questConditions, { wildsMineTemplate }).complete,
    false,
  );
  const two = accountWithOccupation(411, 2);
  assert.equal(recordWildsGoldMineQuestProgress(two, questConditions, { wildsMineTemplate }), true);
  assert.equal(two.gameState.questCounters['411:1'], 2);
  assert.equal(
    evaluateQuestObjectives(two, 411, questConditions, { wildsMineTemplate }).complete,
    true,
  );
});

test('the 52-gate: without quest 52 completed, quest 100 is dropped from active and the occupation is never recorded', () => {
  // The gate itself.
  assert.equal(WILDS_CITY_QUEST_IDS.includes(100), true);
  assert.equal(isWildsCityQuestUnlocked({ completed: [51, 52] }), true);
  assert.equal(isWildsCityQuestUnlocked({ completed: [51] }), false);
  assert.equal(isWildsCityQuestUnlocked({ completed: [] }), false);

  // The city-tracker cleanup (questUpdatePayload) drops quest 100 when the
  // gate is closed. Reproduce its first filter here: a quest in
  // WILDS_CITY_QUEST_IDS is removed when isWildsCityQuestUnlocked is false.
  const account = accountWithOccupation(100, 1, [51]);
  const kept = account.gameState.questProgress.active.filter((entry) => {
    const id = Number(entry && entry.templateId);
    if (WILDS_CITY_QUEST_IDS.includes(id)
      && !isWildsCityQuestUnlocked(account.gameState.questProgress)) return false;
    return true;
  });
  assert.deepEqual(kept, [], 'quest 100 is dropped from active while 52 is not completed');

  // With quest 100 out of the active list, the occupation records nothing:
  // recordWildsGoldMineQuestProgress only iterates active quests.
  const dropped = {
    ...account,
    gameState: {
      ...account.gameState,
      questProgress: { ...account.gameState.questProgress, active: kept },
    },
  };
  assert.equal(
    recordWildsGoldMineQuestProgress(dropped, questConditions, { wildsMineTemplate }),
    false,
  );
  assert.equal(dropped.gameState.questCounters['100:1'], undefined);
});
