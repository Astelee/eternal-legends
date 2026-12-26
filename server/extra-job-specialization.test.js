'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  extraJobEquipStatBonuses,
  performExtraJobEquipOperation,
  performExtraJobOperation,
} = require('./extra-jobs');

function configTable(prefix) {
  const directory = path.join(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(directory).find((name) => name.startsWith(`${prefix}-`));
  assert.ok(file, `missing release table ${prefix}`);
  const document = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
  return Object.values(document[prefix] || {});
}

const codexRows = configTable('t_s_extrajob');
const equipRows = configTable('t_s_extrajobequip');
const strengthenRows = configTable('t_s_extrajobequipstrengthen');
const itemTemplates = new Map(configTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const options = {
  rows: codexRows,
  activeThresholds: [0, 15, 30],
  equipRows,
  strengthenRows,
  gemOpenLevels: [2, 3, 4, 5],
  itemTemplates,
  bagCapacity: 100,
};

function makeAccount({ grade = 80, job = 4, inventory = [] } = {}) {
  return {
    userId: 1,
    grade,
    job,
    gameState: {
      gold: 100_000_000,
      extraJobs: [],
      extraJobEquips: [],
      inventory: inventory.map((item) => ({ ...item })),
    },
  };
}

test('Codex class aliases match the shipped six client job IDs', () => {
  const result = performExtraJobOperation(makeAccount({ job: 4 }), { op: 1, jobType: 42 }, options);
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries.map((entry) => entry.jobType), [42]);
});

test('Amulet activation, upgrade, strengthening, socketing and removal are transactional', () => {
  const account = makeAccount({ inventory: [
    { id: 1, templateId: 208076, count: 50, bagType: 1, objectId: 0, pos: 0 },
    { id: 2, templateId: 208073, count: 10, bagType: 1, objectId: 0, pos: 1 },
    { id: 3, templateId: 2050101, count: 2, bagType: 1, objectId: 0, pos: 2 },
  ] });

  let result = performExtraJobEquipOperation(account, { op: 1, equipType: 1 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.equipLevel, 1);
  account.gameState = result.gameState;

  result = performExtraJobEquipOperation(account, { op: 2, equipType: 1 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.equipLevel, 2);
  assert.equal(result.costGold, 7_500_000);
  account.gameState = result.gameState;

  result = performExtraJobEquipOperation(account, { op: 3, equipType: 1 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.strengthenLevel, 1);
  assert.equal(result.costGold, 1_000_000);
  account.gameState = result.gameState;

  result = performExtraJobEquipOperation(account, {
    op: 4, equipType: 1, bagType: 1, bagPos: 2, pos: 1,
  }, options);
  assert.equal(result.ok, true);
  assert.equal(result.equips[0].join1, 2050101);
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2050101).count, 1);
  account.gameState = result.gameState;

  const bonuses = extraJobEquipStatBonuses(account.gameState, options);
  assert.equal(bonuses.Attack, 106); // 70 + 7% strengthening + the socketed gem.
  assert.equal(bonuses.MagicAttack, 74);

  result = performExtraJobEquipOperation(account, { op: 5, equipType: 1, pos: 1 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.equips[0].join1, 0);
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2050101).count, 2);
});

test('Amulet level and gem slot gates leave all costs and equipment unchanged', () => {
  const lowLevel = makeAccount({ grade: 54 });
  const rejectedUnlock = performExtraJobEquipOperation(lowLevel, { op: 1, equipType: 1 }, options);
  assert.equal(rejectedUnlock.reason, 'character-level-required');
  assert.equal(lowLevel.gameState.extraJobEquips.length, 0);

  const account = makeAccount();
  let result = performExtraJobEquipOperation(account, { op: 1, equipType: 1 }, options);
  account.gameState = result.gameState;
  result = performExtraJobEquipOperation(account, {
    op: 4, equipType: 1, bagType: 1, bagPos: 0, pos: 1,
  }, options);
  assert.equal(result.reason, 'gem-slot-locked');
  assert.equal(result.requiredEquipLevel, 2);
  assert.equal(account.gameState.extraJobEquips[0].equipLevel, 1);
});
