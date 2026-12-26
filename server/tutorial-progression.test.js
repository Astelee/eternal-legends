'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyPlayerExperience,
  applyTutorialQuestRewards,
  equipClaimedQuestRewardItems,
  tutorialQuestRewardUpdatePlan,
} = require('./tutorial-progression');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  assert.ok(file, `bundled ${name} table is present`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}

const playerGradeExp = new Map(loadTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 3)
  .map((row) => [Number(row.Grades), Number(row.Data)]));
const campaignNodes = new Map(loadTable('t_s_campaigndata')
  .map((row) => [Number(row.Id), row]));
const questTemplates = loadTable('t_s_questtemplate');
const quest45 = loadTable('t_s_questtemplate').find((row) => Number(row.TemplateId) === 45);
const quest51 = loadTable('t_s_questtemplate').find((row) => Number(row.TemplateId) === 51);
const quest765 = loadTable('t_s_questtemplate').find((row) => Number(row.TemplateId) === 765);
const questGoods = loadTable('t_s_questgood');
const itemTemplates = new Map(loadTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));

test('the bundled opening campaign and quest 45 rewards take a new character through level 5', () => {
  const account = { grade: 1, job: 1, gameState: { gp: 0, gold: 0 } };
  const openingNodeIds = [1000103, 1000104, 1000106, 1000203, 1000205];
  const openingNodeRewards = openingNodeIds.map((nodeId) => {
    const node = campaignNodes.get(nodeId);
    assert.ok(node, `bundled opening campaign node ${nodeId} is present`);
    return Number(node.HeroGP) || 0;
  });
  assert.deepEqual(openingNodeRewards, [2500, 2500, 3500, 3500, 3500]);
  for (const battleExperience of openingNodeRewards) {
    applyPlayerExperience(account, battleExperience, playerGradeExp);
  }
  assert.equal(account.grade, 4);
  assert.equal(account.gameState.gp, 3500);

  const reward = applyTutorialQuestRewards(account, quest45, playerGradeExp, questGoods);
  assert.deepEqual(reward, {
    gold: 10000,
    crystals: 0,
    experience: 6000,
    repute: 0,
    consortiaOffer: 0,
    strategy: 0,
    equippedItems: [],
    items: [
      { templateId: 1011002, count: 1 },
      { templateId: 1030002, count: 1 },
      { templateId: 1041002, count: 1 },
      { templateId: 1060002, count: 1 },
    ],
  });
  assert.equal(account.grade, 5);
  assert.equal(account.gameState.gp, 3500);
  assert.equal(account.gameState.gold, 10000);
  assert.equal(account.gameState.inventory.length, 4);
  assert.deepEqual(tutorialQuestRewardUpdatePlan(reward), {
    playerInfo: true,
    castleYield: true,
    bag: true,
    heroInfo: false,
  });
});

test('the bundled Town Hall quest awards EXP and Gold as quest rewards', () => {
  const account = { grade: 5, job: 1, gameState: { gp: 0, gold: 0 } };
  const reward = applyTutorialQuestRewards(account, quest51, playerGradeExp, questGoods, 0, itemTemplates);

  assert.equal(reward.experience, 3000);
  assert.equal(reward.gold, 2000);
  assert.deepEqual(reward.items, []);
  assert.equal(account.grade, 5);
  assert.equal(account.gameState.gp, 3000);
  assert.equal(account.gameState.gold, 2000);
});

test('quest rewards apply only fixed goods for the character class and merge existing stacks', () => {
  const account = { grade: 1, job: 1, gameState: { gp: 0, inventory: [{ templateId: 1011002, count: 2 }] } };
  const reward = applyTutorialQuestRewards(account, quest45, playerGradeExp, questGoods);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 1011002).count, 3);
  assert.equal(account.gameState.inventory.some((item) => item.templateId === 1012002), false);
  assert.equal(reward.items.length, 4);
});

test('the Tauren quest equips its four class-eligible starter items in native hero slots', () => {
  const account = { userId: 77, grade: 4, job: 1, sex: 1, gameState: { gp: 3500, gold: 0 } };
  const reward = applyTutorialQuestRewards(account, quest45, playerGradeExp, questGoods, 0, itemTemplates);
  assert.deepEqual(reward.equippedItems, [
    { templateId: 1011002, count: 1 },
    { templateId: 1030002, count: 1 },
    { templateId: 1041002, count: 1 },
    { templateId: 1060002, count: 1 },
  ]);
  assert.deepEqual(account.gameState.inventory.map(({ templateId, bagType, objectId, pos }) => ({
    templateId, bagType, objectId, pos,
  })), [
    { templateId: 1011002, bagType: 4, objectId: 77, pos: 0 },
    { templateId: 1030002, bagType: 4, objectId: 77, pos: 1 },
    { templateId: 1041002, bagType: 4, objectId: 77, pos: 2 },
    { templateId: 1060002, bagType: 4, objectId: 77, pos: 3 },
  ]);
  assert.equal(tutorialQuestRewardUpdatePlan(reward).heroInfo, true);
});

test('player and guild offer quest rewards persist to their native PlayerMsg fields', () => {
  const account = {
    grade: 50,
    job: 1,
    gameState: { repute: 10, consortiaOffer: 5, consortiaTotaloffer: 12 },
  };
  const reward = applyTutorialQuestRewards(account, quest765, playerGradeExp, questGoods, 0, itemTemplates);
  assert.equal(reward.repute, Number(quest765.RewardPlayerOffer));
  assert.equal(reward.consortiaOffer, Number(quest765.RewardConsortiaOffer));
  assert.equal(account.gameState.repute, 50);
  assert.equal(account.gameState.consortiaOffer, 45);
  assert.equal(account.gameState.consortiaTotaloffer, 52);
  assert.equal(tutorialQuestRewardUpdatePlan(reward).playerInfo, true);
});

test('a full inventory blocks an item quest reward without partially granting its currency or EXP', () => {
  const inventory = Array.from({ length: 100 }, (_, pos) => ({
    templateId: 1011002, count: 1, bagType: 1, objectId: 0, pos,
  }));
  inventory.push(
    { templateId: 1011002, count: 1, bagType: 4, objectId: 77, pos: 0 },
    { templateId: 1030002, count: 1, bagType: 4, objectId: 77, pos: 1 },
    { templateId: 1041002, count: 1, bagType: 4, objectId: 77, pos: 2 },
    { templateId: 1060002, count: 1, bagType: 4, objectId: 77, pos: 3 },
  );
  const account = {
    userId: 77,
    grade: 4,
    job: 1,
    sex: 1,
    gameState: { gp: 3500, gold: 100, inventory },
  };
  const result = applyTutorialQuestRewards(account, quest45, playerGradeExp, questGoods, 0, itemTemplates);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'reward-bag-full');
  assert.equal(account.grade, 4);
  assert.equal(account.gameState.gp, 3500);
  assert.equal(account.gameState.gold, 100);
  assert.equal(account.gameState.inventory.length, 104);
});

test('every positive reward field and item in the bundled quest release has a local grant path', () => {
  const unsupportedFields = ['RewardMoney', 'RewardHeroGP', 'RewardDower'];
  assert.deepEqual(questTemplates.filter((row) => unsupportedFields.some((field) => Number(row[field]) > 0))
    .map((row) => Number(row.TemplateId)), []);
  assert.equal(questGoods.every((row) => itemTemplates.has(Number(row.RewardItemID))), true);
  assert.equal(questGoods.some((row) => Number(row.IsSelect) === 1), false);
});

test('a completed Tauren quest moves eligible reward gear from the bag into empty slots once', () => {
  const account = {
    userId: 77,
    grade: 5,
    job: 1,
    sex: 1,
    gameState: {
      inventory: [
        { templateId: 1011002, count: 1, bagType: 1, objectId: 0, pos: 2 },
        { templateId: 1030002, count: 1, bagType: 1, objectId: 0, pos: 3 },
        { templateId: 1041002, count: 1, bagType: 1, objectId: 0, pos: 4 },
        { templateId: 1060002, count: 1, bagType: 1, objectId: 0, pos: 5 },
      ],
    },
  };
  const result = equipClaimedQuestRewardItems(account, itemTemplates, questGoods, 45);
  assert.equal(result.changed, true);
  assert.equal(result.equippedItems.length, 4);
  assert.equal(account.gameState.inventory.every((item) => Number(item.bagType) === 4), true);
  assert.equal(equipClaimedQuestRewardItems(account, itemTemplates, questGoods, 45).changed, false);
});
