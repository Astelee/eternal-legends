'use strict';

// Quest 921 "Despertar do Silfo" (Sylph Awakening) did NOT complete when Diego
// won the challenge against The Stranger several times (2026-12-30 ~02:55 -03,
// video: 499K crit one-shot, "Vitória", tracker still "Vencer o desafio
// (Incompleto)").
//
// Root cause: the objective is "Win the challenge" (condition type 85,
// Para4 20001,2000149 = map 20001, node 2000149 The Stranger), but the
// battle-end handler in server/index.js only recorded the win when the
// player had ALSO used the Sylph Awaken morph during the fight
// (battle.sylphAwakeningChallengeUsed). The challenge forces attackModel 0,
// so auto-battle never morphs, and a strong hero one-shots the Nv. 40
// Stranger (35,000 HP) with a normal skill before the morph button can be
// used. Every auto-battle win was silently discarded.
//
// Diego's hypothesis (the quest delivers a pet after the fight and it fails
// because he already has all pets) is NOT the cause: the quest rewards are
// Mahra x5 + Sylph Sepulcrum x5 + 20,000 EXP — no pet is delivered anywhere
// in this flow (the challenge is not a reward battle and grants no Atoll
// drops). The fix removes the morph gate so the victory itself completes
// the quest; morphing stays available but no longer gates it.
//
// These tests drive the real quest-system and reward functions with the
// REAL release tables (t_s_questcondiction, t_s_campaigndata,
// t_s_questtemplate, t_s_questgood, t_s_itemtemplate) and pin down:
//   - the challenge node is the one the quest condition points at;
//   - a win at that node records 921:1 and the quest evaluates complete;
//   - a win at any other Atoll node does not touch quest 921;
//   - the claim rewards apply for Dex's actual bag state (Mahra stack full
//     at 9,999, 400/470 slots used) — the claim must not fail with
//     'reward-bag-full'.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  evaluateQuestObjectives,
  recordCampaignNpcQuestProgress,
  isCampaignNpcQuestNode,
} = require('./quest-system');
const { applyTutorialQuestRewards } = require('./tutorial-progression');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}
const questConditions = loadTable('t_s_questcondiction');
const campaignNodes = loadTable('t_s_campaigndata');
const questTemplates = loadTable('t_s_questtemplate');
const questGoods = loadTable('t_s_questgood');
const itemTemplates = new Map(loadTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));

const challengeNode = campaignNodes
  .find((row) => Number(row.Id) === 2000149);
const quest921Condition = questConditions
  .find((row) => Number(row.TemplateId) === 921);

function accountWithQuest921(counterValue = null) {
  const account = {
    userId: 23,
    grade: 160,
    job: 2,
    gameState: {
      questCounters: counterValue === null ? {} : { '921:1': counterValue },
      questProgress: {
        active: [{ templateId: 921, conditions: [0, 0, 0, 0] }],
        completed: [920],
      },
      inventory: [],
    },
  };
  return account;
}

test('quest 921 points at The Stranger challenge node (map 20001, node 2000149)', () => {
  assert.ok(quest921Condition, 'quest 921 has a condition row in the release data');
  assert.equal(Number(quest921Condition.CondictionType), 85);
  assert.equal(String(quest921Condition.Para4), '20001,2000149');
  assert.equal(Number(quest921Condition.Para2), 1);
  assert.ok(challengeNode, 'node 2000149 exists in the release campaign data');
  assert.equal(Number(challengeNode.CampaignId), 20001);
  assert.equal(Number(challengeNode.MasterType), 61);
  assert.ok(String(challengeNode.Heros || '').trim(), 'the node has a hero to fight');
  assert.equal(String(challengeNode.NodeName_en), 'The Stranger');
  assert.ok(
    isCampaignNpcQuestNode(questConditions, challengeNode),
    'the quest condition matches the challenge node',
  );
  const template = questTemplates.find((row) => Number(row.TemplateId) === 921);
  assert.ok(template, 'quest 921 exists in the release quest template');
  assert.equal(String(template.Title_pt), 'Despertar do Silfo');
  assert.equal(String(template.PreQuestId), '920');
});

test('a win at the challenge node records 921:1 and the quest evaluates complete', () => {
  const account = accountWithQuest921();
  const changed = recordCampaignNpcQuestProgress(account, questConditions, challengeNode);
  assert.equal(changed, true, 'the win records progress');
  assert.equal(Number(account.gameState.questCounters['921:1']), 1);
  const evaluated = evaluateQuestObjectives(account, 921, questConditions, {});
  assert.equal(evaluated.complete, true, 'the objective is complete at 1/1');
  assert.equal(evaluated.supported, true);
  assert.deepEqual(evaluated.conditions, [1, 0, 0, 0]);
});

test('a win at another Atoll node does not touch quest 921', () => {
  const account = accountWithQuest921();
  const otherNode = campaignNodes.find((row) => Number(row.CampaignId) === 20001
    && Number(row.Id) !== 2000149 && Number(row.MasterType) === 91
    && String(row.Heros || '').trim());
  assert.ok(otherNode, 'another combat node exists on map 20001');
  const changed = recordCampaignNpcQuestProgress(account, questConditions, otherNode);
  assert.equal(changed, false, 'no progress is recorded for other nodes');
  assert.equal(account.gameState.questCounters['921:1'], undefined);
  const evaluated = evaluateQuestObjectives(account, 921, questConditions, {});
  assert.equal(evaluated.complete, false, 'the quest stays incomplete');
});

test('quest 921 rewards are Mahra and Sylph Sepulcrum, not a pet', () => {
  const goods = questGoods.filter((row) => Number(row.TemplateId) === 921);
  assert.deepEqual(
    goods.map((row) => [Number(row.RewardItemID), Number(row.RewardItemCount)]).sort(),
    [[208023, 5], [3040001, 5]],
    'the only item rewards are Mahra x5 and Sylph Sepulcrum x5',
  );
  const template = questTemplates.find((row) => Number(row.TemplateId) === 921);
  assert.equal(Number(template.RewardPlayGP), 20000);
  assert.equal(Number(template.RewardMoney), 0, 'no balens reward');
  assert.equal(Number(template.RewardGold), 0, 'no gold reward');
});

test('claiming quest 921 succeeds for Dex-like bag state (Mahra stack full, 400/470 slots)', () => {
  const template = questTemplates.find((row) => Number(row.TemplateId) === 921);
  const account = accountWithQuest921(1);
  // Dex's real bag: 400/470 slots used, the only Mahra stack full at 9,999
  // (MaxCount 9,999), Sepulcrum at 9,999 + 18. The 5 Mahra must land in a
  // new slot (400) and the 5 Sepulcrum stack onto the 18.
  const inventory = [];
  for (let pos = 0; pos < 400; pos += 1) {
    if (pos === 65) inventory.push({ id: pos + 1, templateId: 208023, count: 9999, bagType: 1, objectId: 0, pos });
    else if (pos === 31) inventory.push({ id: pos + 1, templateId: 3040001, count: 9999, bagType: 1, objectId: 0, pos });
    else if (pos === 32) inventory.push({ id: pos + 1, templateId: 3040001, count: 18, bagType: 1, objectId: 0, pos });
    else inventory.push({ id: pos + 1, templateId: 2060014, count: 1, bagType: 1, objectId: 0, pos });
  }
  account.gameState.inventory = inventory;
  const rewards = applyTutorialQuestRewards(
    account,
    template,
    new Map(),
    questGoods,
    0,
    itemTemplates,
    470,
  );
  assert.notEqual(rewards.ok, false, `the claim must not fail: ${rewards.reason || ''}`);
  assert.equal(rewards.experience, 20000);
  assert.deepEqual(
    rewards.items.map((item) => [item.templateId, item.count]).sort(),
    [[208023, 5], [3040001, 5]],
  );
  const mahra = account.gameState.inventory
    .filter((item) => Number(item.templateId) === 208023);
  assert.equal(
    mahra.reduce((total, item) => total + Number(item.count), 0),
    9999 + 5,
    'the 5 Mahra land in a new stack because the old one is full',
  );
  const sepulcrum = account.gameState.inventory
    .filter((item) => Number(item.templateId) === 3040001);
  assert.equal(
    sepulcrum.reduce((total, item) => total + Number(item.count), 0),
    9999 + 18 + 5,
    'the 5 Sepulcrum stack onto the partial stack',
  );
});
