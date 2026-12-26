'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useBagItemForAccount } = require('./bag-item-use');
const { activeItemBuffsFor, itemBuffExperienceBonus } = require('./item-buffs');
const { OFFER_REWARD_LIST_SIZE, refreshStandardBountyOffers } = require('./offer-rewards');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');

function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const itemRows = loadTable('t_s_itemtemplate');
const itemTemplates = new Map(itemRows.map((row) => [Number(row.TemplateId), row]));
const dropRows = loadTable('t_s_dropitem');
const mountTemplates = loadTable('t_s_mounttemplate');
const rewardTemplateRows = loadTable('t_s_rewardtemplate');
const playerGradeExp = new Map(loadTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 3)
  .map((row) => [Number(row.Grades), Number(row.Data)]));

function accountHolding(templateId, count = 1, grade = 30, gameState = {}) {
  return {
    userId: 1,
    grade,
    job: 1,
    sex: 1,
    gameState: {
      inventory: [{ id: 1, templateId, count, bagType: 1, objectId: 0, pos: 0 }],
      ...gameState,
    },
  };
}

function use(account, templateId, request, options = {}) {
  const item = itemTemplates.get(templateId);
  return useBagItemForAccount(account, request, itemTemplates, playerGradeExp, 5000, {
    dropItemRows: dropRows,
    mountTemplates,
    rewardTemplateRows,
    bagCapacity: 100,
    nowMs: Date.parse('2026-10-28T12:00:00.000Z'),
    ...options,
  });
}

test('every random box family currently in Zergling’s bag opens from its shipped drop table', () => {
  const templates = [
    2060010, 2060020, 2060407, 2125061, 2125062,
    2125066, 2125067, 2125073, 2125090, 2275101, 2275102,
  ];
  for (const templateId of templates) {
    const template = itemTemplates.get(templateId);
    assert.ok(template, `bag item ${templateId} exists in the release`);
    assert.ok(dropRows.some((row) => Number(row.DropId) === Number(template.Property1)),
      `${template.TemplateName_en} has shipped drop rows`);
    const account = accountHolding(templateId, 2, Math.max(30, Number(template.NeedGrades) || 0));
    const result = use(account, templateId, { bagType: 1, pos: 0, count: 1 }, { random: () => 0 });
    assert.equal(result.ok, true, `${template.TemplateName_en} opens`);
    assert.equal(result.consumed, 1);
    assert.ok(result.rewardItems.length > 0);
    assert.equal(account.gameState.inventory.find((entry) => entry.templateId === templateId).count, 1,
      'only the requested container is consumed');
  }
});

test('selection chests grant the client-selected release row and preserve stacks on invalid selection', () => {
  for (const templateId of [2131099, 2131102, 2273002, 2273006, 2300302, 2300306]) {
    const template = itemTemplates.get(templateId);
    const row = dropRows.find((candidate) => Number(candidate.DropId) === Number(template.Property1)
      && Number(candidate.ItemId) > 0);
    assert.ok(row, `${template.TemplateName_en} has selectable reward rows`);

    const account = accountHolding(templateId, 2, Number(template.NeedGrades));
    const result = use(account, templateId, {
      bagType: 1,
      pos: 0,
      count: 1,
      selectItemInfos: [{ pos: Number(row.Id), count: 1 }],
    });
    assert.equal(result.ok, true, `${template.TemplateName_en} accepts a listed choice`);
    assert.deepEqual(result.rewardItems, [{ itemId: Number(row.ItemId), count: Number(row.Data) }]);
    assert.equal(account.gameState.inventory.find((entry) => entry.templateId === templateId).count, 1);

    const invalidAccount = accountHolding(templateId, 1, Number(template.NeedGrades));
    const before = structuredClone(invalidAccount.gameState);
    const invalid = use(invalidAccount, templateId, {
      bagType: 1,
      pos: 0,
      count: 1,
      selectItemInfos: [{ pos: 999999999, count: 1 }],
    });
    assert.equal(invalid.reason, 'invalid-reward-selection');
    assert.deepEqual(invalidAccount.gameState, before, 'an invalid row does not consume the chest');
  }
});

test('high-level selection chests keep their shipped level restrictions', () => {
  for (const templateId of [2273002, 2273006, 2300302, 2300306]) {
    const account = accountHolding(templateId, 1, 30);
    const before = structuredClone(account.gameState);
    const result = use(account, templateId, {
      bagType: 1,
      pos: 0,
      count: 1,
      selectItemInfos: [{ pos: Number(dropRows.find((row) => Number(row.DropId) === templateId).Id), count: 1 }],
    });
    assert.equal(result.reason, 'character-level-too-low');
    assert.deepEqual(account.gameState, before);
  }
});

test('all mount cards in the current bag unlock their matching permanent mount once', () => {
  const cards = [2183015, 2183058, 2183114, 2183169, 2183284, 2183311, 2180016];
  for (const templateId of cards) {
    const template = itemTemplates.get(templateId);
    const mount = mountTemplates.find((entry) => Number(entry.TemplateId) === Number(template.Property1));
    assert.ok(mount, `${template.TemplateName_en} maps to a shipped mount`);
    assert.equal(Number(mount.NeedItemId), templateId);

    const account = accountHolding(templateId, 2, 30);
    const result = use(account, templateId, { bagType: 1, pos: 0, count: 1 });
    assert.equal(result.ok, true, `${template.TemplateName_en} unlocks`);
    assert.equal(result.mountTemplateId, Number(mount.TemplateId));
    assert.equal(account.gameState.mountAvatars.length, 1);
    assert.equal(account.gameState.mountAvatars[0].isExist, true);
    assert.equal(account.gameState.mountAvatars[0].expairDate, '2000-01-01 00:00:00');
    assert.equal(account.gameState.inventory[0].count, 1);

    const beforeDuplicate = structuredClone(account.gameState);
    const duplicate = use(account, templateId, { bagType: 1, pos: 0, count: 1 });
    assert.equal(duplicate.reason, 'mount-already-owned');
    assert.deepEqual(account.gameState, beforeDuplicate, 'a duplicate card remains in the bag');
  }
});

test('mount cards retain their level gate and cannot be used below level 25', () => {
  const account = accountHolding(2183015, 1, 24);
  const before = structuredClone(account.gameState);
  const result = use(account, 2183015, { bagType: 1, pos: 0, count: 1 });
  assert.equal(result.reason, 'character-level-too-low');
  assert.deepEqual(account.gameState, before);
});

test('EXP scrolls persist timed bonuses used by live campaign and Blitz EXP awards', () => {
  const nowMs = Date.parse('2026-10-28T12:00:00.000Z');
  for (const [templateId, percent] of [[2013002, 100], [2013003, 200]]) {
    const account = accountHolding(templateId, 2, 30);
    const result = use(account, templateId, { bagType: 1, pos: 0, count: 1 }, { nowMs });
    assert.equal(result.ok, true);
    assert.equal(result.itemBuff.grade, percent);
    assert.equal(result.itemBuff.expiresAt, nowMs + 60 * 60_000);
    assert.equal(account.gameState.inventory[0].count, 1);
    assert.equal(itemBuffExperienceBonus(1000, account.gameState, nowMs), percent * 10);
    assert.equal(itemBuffExperienceBonus(1000, account.gameState, nowMs + 60 * 60_000), 0,
      'the effect expires at its stored deadline');
  }
});

test('Rune Gem energy items use their release values and consume only the selected count', () => {
  for (const [templateId, energy] of [[4020002, 1], [4020003, 50]]) {
    const account = accountHolding(templateId, 2, 35, { runePowerPoint: 10 });
    const result = use(account, templateId, { bagType: 1, pos: 0, count: 1 });
    assert.equal(result.ok, true, `${itemTemplates.get(templateId).TemplateName_en} is usable`);
    assert.equal(result.amountAdded, energy);
    assert.equal(account.gameState.runePowerPoint, 10 + energy);
    assert.equal(account.gameState.inventory[0].count, 1);
  }
});

test('a weaker EXP scroll cannot replace a stronger active effect or consume itself', () => {
  const nowMs = Date.parse('2026-10-28T12:00:00.000Z');
  const account = accountHolding(2013002, 1, 30, {
    itemBuffs: [{
      templateId: 2013003,
      propertyType: 2030,
      grade: 200,
      startedAt: nowMs - 1000,
      expiresAt: nowMs + 30 * 60_000,
    }],
  });
  const before = structuredClone(account.gameState);
  const result = use(account, 2013002, { bagType: 1, pos: 0, count: 1 }, { nowMs });
  assert.equal(result.reason, 'stronger-item-buff-active');
  assert.deepEqual(account.gameState, before);
  assert.equal(activeItemBuffsFor(account.gameState, nowMs).length, 1);
  assert.equal(itemBuffExperienceBonus(1000, account.gameState, nowMs), 2000);
});

test('the Battleground-only Double Honor Scroll keeps its level gate and is not consumed without Battleground', () => {
  const nowMs = Date.parse('2026-10-28T12:00:00.000Z');
  const lowLevel = accountHolding(2014801, 1, 29);
  const before = structuredClone(lowLevel.gameState);
  assert.equal(use(lowLevel, 2014801, { bagType: 1, pos: 0, count: 1 }, { nowMs }).reason,
    'character-level-too-low');
  assert.deepEqual(lowLevel.gameState, before);

  const account = accountHolding(2014801, 2, 30);
  const beforeUse = structuredClone(account.gameState);
  const result = use(account, 2014801, { bagType: 1, pos: 0, count: 1 }, { nowMs });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unsupported-battleground-effect');
  assert.deepEqual(account.gameState, beforeUse, 'the scroll remains available for a real Battleground mode');
});

test('Enhanced Bounty Scroll generates a level-valid orange offer and consumes exactly one scroll', () => {
  const account = accountHolding(2130005, 2, 30);
  const result = use(account, 2130005, { bagType: 1, pos: 0, count: 1 }, { random: () => 0 });
  assert.equal(result.ok, true);
  assert.equal(result.resource, 'offer-reward-scroll');
  assert.equal(result.consumed, 1);
  assert.equal(result.offerRewardPayload.templateId.length, OFFER_REWARD_LIST_SIZE);
  assert.equal(result.offerRewardPayload.qualitys.length, OFFER_REWARD_LIST_SIZE);
  assert.equal(result.offerRewardPayload.isIsValid.length, OFFER_REWARD_LIST_SIZE);
  assert.ok(result.offerRewardPayload.additionalReward.quality > 4);
  const selected = [
    ...result.offerRewardPayload.templateId,
    result.offerRewardPayload.additionalReward.id,
  ];
  assert.equal(new Set(selected).size, selected.length, 'offer slots contain unique bounty tasks');
  for (const templateId of selected) {
    const row = rewardTemplateRows.find((candidate) => Number(candidate.TemplateId) === templateId);
    assert.ok(row, `bounty task ${templateId} exists in release data`);
    assert.ok(Number(row.NeedMinLevel) <= 30 && Number(row.NeedMaxLevel) >= 30,
      `bounty task ${templateId} is valid at level 30`);
  }
  assert.equal(account.gameState.inventory[0].count, 1);
  assert.deepEqual(account.gameState.offerRewardOffers, result.offerRewardPayload);
});

test('Enhanced Bounty Scroll keeps its level requirement and is not consumed without a valid orange offer', () => {
  const lowLevel = accountHolding(2130005, 1, 16);
  const lowLevelBefore = structuredClone(lowLevel.gameState);
  assert.equal(use(lowLevel, 2130005, { bagType: 1, pos: 0, count: 1 }).reason,
    'character-level-too-low');
  assert.deepEqual(lowLevel.gameState, lowLevelBefore);

  const noOffers = accountHolding(2130005, 1, 30);
  const noOffersBefore = structuredClone(noOffers.gameState);
  assert.equal(use(noOffers, 2130005, { bagType: 1, pos: 0, count: 1 }, {
    rewardTemplateRows: [],
  }).reason, 'orange-bounty-unavailable');
  assert.deepEqual(noOffers.gameState, noOffersBefore);
});

test('bounty panel loads a stable list, grants two free refreshes, then charges atomically', () => {
  const nowMs = Date.parse('2026-10-28T12:00:00.000Z');
  const account = accountHolding(2130005, 1, 30, { balens: 0, boundBalens: 0 });
  const first = refreshStandardBountyOffers(account, { isButton: false, payType: 0 },
    rewardTemplateRows, 3, { nowMs, random: () => 0 });
  assert.equal(first.ok, true);
  assert.equal(first.offerRewardPayload.templateId.length, OFFER_REWARD_LIST_SIZE);
  assert.equal(first.freeRefreshCount, 0, 'opening the panel is not counted as a refresh');
  const initialOffers = first.offerRewardPayload.templateId;

  const reopen = refreshStandardBountyOffers(account, { isButton: false, payType: 0 },
    rewardTemplateRows, 3, { nowMs, random: () => 0.99 });
  assert.deepEqual(reopen.offerRewardPayload.templateId, initialOffers,
    'reopening the panel does not reroll or bypass the refresh cost');

  const freeOne = refreshStandardBountyOffers(account, { isButton: true, payType: 0 },
    rewardTemplateRows, 3, { nowMs, random: () => 0.2 });
  const freeTwo = refreshStandardBountyOffers(account, { isButton: true, payType: 0 },
    rewardTemplateRows, 3, { nowMs, random: () => 0.4 });
  assert.equal(freeOne.freeRefreshCount, 1);
  assert.equal(freeTwo.freeRefreshCount, 2);
  const beforePaidFailure = structuredClone(account.gameState);
  const insufficient = refreshStandardBountyOffers(account, { isButton: true, payType: 0 },
    rewardTemplateRows, 3, { nowMs, random: () => 0.6 });
  assert.equal(insufficient.reason, 'insufficient-balens');
  assert.deepEqual(account.gameState, beforePaidFailure,
    'a rejected paid refresh does not reroll the offers or spend either balance');

  account.gameState.boundBalens = 2;
  account.gameState.balens = 1;
  const paid = refreshStandardBountyOffers(account, { isButton: true, payType: 0 },
    rewardTemplateRows, 3, { nowMs, random: () => 0.6 });
  assert.equal(paid.ok, true);
  assert.equal(paid.paidWithBound, 2);
  assert.equal(paid.paidWithBalens, 1);
  assert.equal(account.gameState.boundBalens, 0);
  assert.equal(account.gameState.balens, 0);
  assert.equal(paid.offerRewardPayload.freeTimes, 2,
    'paid rerolls leave the daily free-refresh count at two');
});

