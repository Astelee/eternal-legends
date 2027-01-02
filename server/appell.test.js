'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useBagItemForAccount } = require('./bag-item-use');
const {
  appellListPayload,
  exchangeAppell,
  equippedAppellSkillIds,
  unlockAppellFromItem,
} = require('./appell');
const { applyPassiveSkillStatBonuses, passiveSkillStatBonuses } = require('./skill-combat');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const itemRows = loadTable('t_s_itemtemplate');
const itemTemplates = new Map(itemRows.map((row) => [Number(row.TemplateId), row]));
const appellTemplates = loadTable('t_s_appell');
const skillTemplates = new Map(loadTable('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));
const skillPropertyRows = loadTable('t_s_skillpropertytemplate');
const playerGradeExp = new Map(loadTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 3)
  .map((row) => [Number(row.Grades), Number(row.Data)]));

function accountHolding(templateId, { grade = 30, count = 1, gameState = {} } = {}) {
  return {
    userId: 7,
    grade,
    job: 1,
    gameState: {
      inventory: [{ id: 1, templateId, count, bagType: 1, objectId: 0, pos: 24 }],
      ...gameState,
    },
  };
}

function useTitleCard(account) {
  return useBagItemForAccount(account, { bagType: 1, pos: 24, count: 1 },
    itemTemplates, playerGradeExp, 5000, { appellTemplates });
}

test('First Recharge title card unlocks once and consumes exactly one card', () => {
  const account = accountHolding(2124026, { count: 2 });
  const result = useTitleCard(account);
  assert.equal(result.ok, true);
  assert.equal(result.resource, 'appell');
  assert.equal(result.appellId, 1364);
  assert.equal(result.consumed, 1);
  assert.deepEqual(account.gameState.ownedAppellIds, [1364]);
  assert.equal(account.gameState.appellId, 1364, 'using the card activates the title at once');
  assert.equal(account.gameState.inventory[0].count, 1);

  const beforeDuplicate = structuredClone(account.gameState);
  const duplicate = useTitleCard(account);
  assert.equal(duplicate.reason, 'appell-already-owned');
  assert.deepEqual(account.gameState, beforeDuplicate, 'duplicate title card remains in the bag');
});

test('Ilumine o Mundo title card unlocks and activates the title at once', () => {
  // Official 4.2.1.0 row for the Light Up Wartune reward card (2124070):
  // MasterType 2, SonType 221, Property1 218 ("Ilumine o Mundo").
  const lightWorldCard = {
    TemplateId: 2124070, MasterType: 2, SonType: 221, Property1: 218, NeedGrades: 10,
  };
  const account = accountHolding(2124070, { grade: 160, count: 2 });
  const result = unlockAppellFromItem(account, { bagType: 1, pos: 24, count: 1 },
    lightWorldCard, appellTemplates);
  assert.equal(result.ok, true);
  assert.equal(result.resource, 'appell');
  assert.equal(result.appellId, 218);
  assert.equal(result.equipped, true);
  assert.equal(result.consumed, 1);
  assert.deepEqual(account.gameState.ownedAppellIds, [218]);
  assert.equal(account.gameState.appellId, 218, 'using the card activates the title');
  assert.equal(account.gameState.inventory[0].count, 1);

  const beforeDuplicate = structuredClone(account.gameState);
  const duplicate = unlockAppellFromItem(account, { bagType: 1, pos: 24, count: 1 },
    lightWorldCard, appellTemplates);
  assert.equal(duplicate.reason, 'appell-already-owned');
  assert.deepEqual(account.gameState, beforeDuplicate, 'duplicate title card remains in the bag');
});

test('title-card level requirement is enforced without consumption', () => {
  const account = accountHolding(2124026, { grade: 9 });
  const before = structuredClone(account.gameState);
  assert.equal(useTitleCard(account).reason, 'character-level-too-low');
  assert.deepEqual(account.gameState, before);
});

test('title list returns only release-defined owned titles and exchange validates ownership', () => {
  const account = accountHolding(0, { gameState: { ownedAppellIds: [1364, 1364, 999999] } });
  assert.deepEqual(appellListPayload(account, appellTemplates), {
    appells: [{ appellId: 1364, isGet: true, value: '', validDate: '' }],
  });
  assert.equal(exchangeAppell(account, { appellId: 999999, look: false }, appellTemplates).reason,
    'appell-not-owned');

  const equipped = exchangeAppell(account, { appellId: 1364, look: false }, appellTemplates);
  assert.equal(equipped.ok, true);
  assert.equal(account.gameState.appellId, 1364);
  assert.deepEqual(equippedAppellSkillIds(account, appellTemplates), [8108]);

  const removed = exchangeAppell(account, { appellId: 0, look: false }, appellTemplates);
  assert.equal(removed.ok, true);
  assert.equal(account.gameState.appellId, 0);
  assert.deepEqual(equippedAppellSkillIds(account, appellTemplates), []);
});

test('equipped title passive skill contributes its release-defined stats', () => {
  const account = accountHolding(0, { gameState: { ownedAppellIds: [1364], appellId: 1364 } });
  const skillIds = equippedAppellSkillIds(account, appellTemplates);
  const bonuses = passiveSkillStatBonuses(skillIds, skillTemplates, skillPropertyRows);
  assert.equal(Number(bonuses.flatStats && bonuses.flatStats.Attack), 50);
  assert.equal(Number(bonuses.flatStats && bonuses.flatStats.MagicAttack), 50);
  const applied = applyPassiveSkillStatBonuses({ Attack: 100, MagicAttack: 200 }, bonuses);
  assert.equal(applied.Attack, 50);
  assert.equal(applied.MagicAttack, 50);
});

test('unknown title cards are not consumed', () => {
  const fakeCard = { TemplateId: 999, MasterType: 2, SonType: 221, Property1: 999999 };
  const account = accountHolding(999, { count: 2 });
  const before = structuredClone(account.gameState);
  assert.equal(unlockAppellFromItem(account, { bagType: 1, pos: 24, count: 1 },
    fakeCard, appellTemplates).reason, 'appell-template-missing');
  assert.deepEqual(account.gameState, before);
});
