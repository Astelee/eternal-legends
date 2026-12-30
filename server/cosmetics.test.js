'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ownedFashionTemplateIds,
  markFashionBookSeen,
  fashionBookPayload,
  fashionInfoPayload,
  fashionAppraisalSkillIds,
  tryIdentifyFashion,
  validateFashionAppearance,
  validateFashionAppearanceOwnership,
  tryEngulfFashionItem,
  tryEngulfAllFashions,
  fashionEngulfEffects,
} = require('./cosmetics');
const { passiveSkillStatBonuses } = require('./skill-combat');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');

function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const itemTemplates = new Map([
  [1098057, { TemplateId: 1098057, MasterType: 1, SonType: 109, NeedGrades: 1, Avata: '/wing' }],
  [1108057, { TemplateId: 1108057, MasterType: 1, SonType: 110, NeedGrades: 1, Avata: '/hair' }],
  [1098058, { TemplateId: 1098058, MasterType: 1, SonType: 109, NeedGrades: 1, Avata: '/locked-wing' }],
  [1118057, { TemplateId: 1118057, MasterType: 1, SonType: 111, NeedGrades: 18, Avata: '/arms' }],
  [1128057, { TemplateId: 1128057, MasterType: 1, SonType: 112, NeedGrades: 1, Avata: '/robe' }],
  [208020, { TemplateId: 208020, MasterType: 2, SonType: 208 }],
]);
const fashionUpgradeRows = loadTable('t_s_upgradetemplate').filter((row) => Number(row.Types) === 113);
const fashionSkillPropertyRows = loadTable('t_s_skillpropertytemplate');
const fashionSkillBufferRows = loadTable('t_s_skillbuffertemplate');
const releaseFashionItems = new Map(loadTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const releaseFashionSkills = new Map(loadTable('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));

test('release clothing Engulf levels are shared and use their shipped stat and starting-rage rows', () => {
  const levelEight = fashionEngulfEffects(
    { gameState: { fashionGrade: 8 } },
    fashionUpgradeRows,
    fashionSkillPropertyRows,
    fashionSkillBufferRows,
  );
  assert.equal(levelEight.grade, 8);
  assert.equal(levelEight.initialRage, 8);
  assert.equal(levelEight.percentStats.Attack, 3);
  assert.equal(levelEight.percentStats.MagicAttack, 3);
  assert.equal(levelEight.percentStats.Defence, 3);
  assert.equal(levelEight.percentStats.Live, 2);
  assert.equal(levelEight.flatStats.Attack, 360);
  assert.equal(levelEight.flatStats.Defence, 360);
  assert.equal(levelEight.flatStats.Live, 3600);

  const levelOne = fashionEngulfEffects(
    { gameState: { fashionGrade: 1 } },
    fashionUpgradeRows,
    fashionSkillPropertyRows,
    fashionSkillBufferRows,
  );
  assert.equal(levelOne.initialRage, 0);
  assert.deepEqual(levelOne.percentStats, {});
  assert.deepEqual(levelOne.flatStats, {});

  // Grade 200 (maxed fashion): the "Initial Rage +110" buffer
  // (40801200, AttackType 23) is the initial rage, and only an
  // AttackType 23 buffer counts — the grade's other template
  // (40802200, flat stats) must not leak into it.
  const levelTwoHundred = fashionEngulfEffects(
    { gameState: { fashionGrade: 200 } },
    fashionUpgradeRows,
    fashionSkillPropertyRows,
    fashionSkillBufferRows,
  );
  assert.equal(levelTwoHundred.grade, 200);
  assert.equal(levelTwoHundred.initialRage, 110);
});

test('fashion collection is a full catalog: owned first, then the styles not owned yet', () => {
  const account = { grade: 22, gameState: { inventory: [
    { templateId: 1098057, count: 1, bagType: 1 },
    { templateId: 1108057, count: 1, bagType: 0 },
    { templateId: 1118057, count: 1, bagType: 7 },
    { templateId: 1128057, count: 1, bagType: 4 },
  ] } };

  assert.deepEqual(ownedFashionTemplateIds(account, itemTemplates), [1098057, 1108057, 1118057, 1128057]);
  // `info` lists ONLY the styles actually unlocked by engulfing. The four
  // pieces here sit in the bag, so none are in `info`: the client builds
  // bookList from `info` and stamps a style in bookList "Ativado" in the
  // bag, so a bag-only style must not appear there. `fashionIds` is the
  // full display list, owned first, then the one style in the mock data
  // he does not own (1098058) — the client renders those in black and
  // white. None are marked seen, so the unlocked ones show as new.
  const book = fashionBookPayload(account, itemTemplates);
  assert.deepEqual(book.info.map((entry) => Number(entry.tempId)), []);
  assert.deepEqual(book.fashionIds, [1098057, 1108057, 1118057, 1128057, 1098058]);

  account.gameState.unlockedFashionIds = [1098057, 1098057, 999999];
  const unlockedBook = fashionBookPayload(account, itemTemplates);
  assert.deepEqual(unlockedBook.info.map((entry) => Number(entry.tempId)), [1098057]);
  assert.deepEqual(unlockedBook.fashionIds, [1098057, 1108057, 1118057, 1128057, 1098058], 'the collection lists unique valid unlocked appearances in info, and the full catalog in fashionIds');
});

test('wearing clothing preserves the item but does not activate collection entry', () => {
  const account = { grade: 22, gameState: { inventory: [
    { id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 },
    { id: 2, templateId: 1108057, count: 2, bagType: 1, pos: 3 },
    { id: 3, templateId: 1118057, count: 1, bagType: 7, pos: 1 },
    { id: 4, templateId: 1128057, count: 1, bagType: 0, pos: 0 },
  ] } };
  const appearance = {
    wingAvata: 1098057,
    hatAvata: 1108057,
    armAvata: 1118057,
    clothAvata: 1128057,
  };

  assert.equal(validateFashionAppearance(account, appearance, itemTemplates).ok, true);
  const firstWear = validateFashionAppearanceOwnership(account, appearance, itemTemplates);
  assert.equal(firstWear.ok, true);
  assert.deepEqual(firstWear.newlyUnlockedTemplateIds, []);
  assert.deepEqual(firstWear.unlockedFashionIds, []);
  assert.deepEqual(firstWear.inventory.map((item) => [item.templateId, item.count]), [
    [1098057, 1], [1108057, 2], [1118057, 1], [1128057, 1],
  ]);

  account.gameState = {
    inventory: firstWear.inventory,
    unlockedFashionIds: firstWear.unlockedFashionIds,
    fashionAppearance: appearance,
  };
  const secondWear = validateFashionAppearanceOwnership(account, appearance, itemTemplates);
  assert.equal(secondWear.ok, true);
  assert.deepEqual(secondWear.newlyUnlockedTemplateIds, []);
  assert.deepEqual(secondWear.inventory.map((item) => item.count), [1, 2, 1, 1]);
  // Wearing alone does not unlock anything, so `info` stays empty even
  // though the pieces are owned; the bag must not stamp them "Ativado".
  assert.deepEqual(fashionBookPayload(account, itemTemplates).info.map((entry) => Number(entry.tempId)), []);
  assert.deepEqual(fashionBookPayload(account, itemTemplates).fashionIds, [1098057, 1108057, 1118057, 1128057, 1098058]);
  assert.equal(fashionInfoPayload(account, itemTemplates).clothAvata, 1128057);
  assert.equal(fashionInfoPayload(account, itemTemplates).wingAvata, 1098057);
});

test('engulfing consumes only the selected fashion core stack and advances fashion level independently of player EXP', () => {
  const templateCore = { TemplateId: 208020, MasterType: 2, SonType: 208 };
  const templates = new Map([...itemTemplates, [208020, templateCore]]);
  const account = { grade: 22, gameState: {
    gp: 9876,
    fashionGrade: 1,
    fashionGp: 0,
    inventory: [
      { id: 1, templateId: 208020, count: 4, bagType: 1, pos: 17 },
      { id: 2, templateId: 1098057, count: 1, bagType: 1, pos: 18 },
    ],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfFashionItem(
    account,
    { bagType: 1, bagPos: 17, composeId: 208020, count: 2 },
    templates,
    rows,
    new Map([['Fashion_Soul', '200']]),
  );
  assert.equal(result.ok, true);
  assert.equal(result.consumed, 2);
  assert.equal(result.experienceAdded, 400);
  assert.equal(result.fashionGrade, 2);
  assert.equal(result.fashionGp, 100);
  assert.equal(account.grade, 22);
  assert.equal(account.gameState.gp, 9876);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 208020).count, 2);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 1098057).count, 1);
  assert.equal(fashionInfoPayload(account, templates).grades, 2);
  assert.equal(fashionInfoPayload(account, templates).gp, 100);
});

test('engulfing a new fashion piece consumes it and activates its style in the collection', () => {
  const account = { grade: 22, gameState: {
    inventory: [{ id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 }],
  } };
  const result = tryEngulfFashionItem(
    account,
    { bagType: 1, bagPos: 2, composeId: 1098057, count: 1 },
    itemTemplates,
    [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }],
    new Map([['Fashion_Wing', '1600']]),
  );
  assert.equal(result.ok, true);
  assert.equal(result.consumed, 1);
  assert.equal(result.collectionUnlocked, true);
  assert.deepEqual(result.newlyUnlockedTemplateIds, [1098057]);
  assert.deepEqual(result.unlockedFashionIds, [1098057]);
  assert.equal(result.experienceAdded, 1600);
  assert.deepEqual(account.gameState.inventory, []);
  assert.deepEqual(ownedFashionTemplateIds(account, itemTemplates), [1098057]);
  const book = fashionBookPayload(account, itemTemplates);
  // `info` holds only the owned (engulfed) style; `fashionIds` is the
  // full catalog, with the owned style first.
  assert.deepEqual(book.info.map((entry) => Number(entry.tempId)), [1098057]);
  assert.deepEqual(book.fashionIds, [1098057, 1098058, 1108057, 1118057, 1128057]);
  assert.equal(book.info[0].isSwitch, false, 'a newly engulfed style stays marked as new until opened');
  const marked = markFashionBookSeen(account, 1098057, itemTemplates);
  assert.equal(marked.ok, true);
  assert.equal(marked.changed, true);
  assert.deepEqual(account.gameState.fashionBookSeenIds, [1098057]);
  assert.equal(fashionBookPayload(account, itemTemplates).info[0].isSwitch, true);
  assert.equal(markFashionBookSeen(account, 1098057, itemTemplates).changed, false,
    'reading a collection entry is idempotent');
  assert.equal(markFashionBookSeen(account, 1108057, itemTemplates).ok, false,
    'a style that was not engulfed cannot be marked as collected');
});

test('engulfing a duplicate collection piece consumes it and grants EXP without adding another entry', () => {
  const account = { grade: 22, gameState: {
    unlockedFashionIds: [1098057],
    inventory: [{ id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 }],
  } };
  const result = tryEngulfFashionItem(
    account,
    { bagType: 1, bagPos: 2, composeId: 1098057, count: 1 },
    itemTemplates,
    [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }],
    new Map([['Fashion_Wing', '1600']]),
  );
  assert.equal(result.ok, true);
  assert.equal(result.consumed, 1);
  assert.equal(result.collectionUnlocked, false);
  assert.deepEqual(result.newlyUnlockedTemplateIds, []);
  assert.equal(result.experienceAdded, 1600);
  assert.deepEqual(result.unlockedFashionIds, [1098057]);
  assert.deepEqual(account.gameState.inventory, []);
  // The catalog still lists every fashion, but the engulfed style appears
  // only once (owned, first) — the duplicate engulf added no new entry.
  assert.deepEqual(fashionBookPayload(account, itemTemplates).fashionIds, [1098057, 1098058, 1108057, 1118057, 1128057]);
  assert.equal(fashionBookPayload(account, itemTemplates).fashionIds.filter((id) => id === 1098057).length, 1);
});

test('engulf rejects invalid counts and unrelated items without consuming anything', () => {
  const account = { grade: 22, gameState: {
    fashionGrade: 3,
    unlockedFashionIds: [1098057],
    inventory: [{ id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 }],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const invalid = tryEngulfFashionItem(account, { bagType: 1, bagPos: 2, composeId: 1098057, count: 2 }, itemTemplates, rows);
  assert.equal(invalid.ok, false);
  assert.equal(account.gameState.inventory[0].count, 1);
});

test('engulfing an already-unlocked piece at max level consumes it for no EXP instead of erroring', () => {
  const account = { grade: 22, gameState: {
    fashionGrade: 3,
    unlockedFashionIds: [1098057],
    inventory: [{ id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 }],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfFashionItem(account, { bagType: 1, bagPos: 2, composeId: 1098057, count: 1 }, itemTemplates, rows, new Map([['Fashion_Wing', '1600']]));
  assert.equal(result.ok, true);
  assert.equal(result.collectionUnlocked, false);
  assert.equal(result.experienceAdded, 0);
  assert.equal(result.fashionGrade, 3);
  assert.deepEqual(account.gameState.inventory, []);
  assert.deepEqual(account.gameState.unlockedFashionIds, [1098057]);
});

test('a maxed fashion grade still unlocks a new style instead of blocking it', () => {
  const account = { grade: 22, gameState: {
    fashionGrade: 3,
    unlockedFashionIds: [],
    inventory: [{ id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 }],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfFashionItem(account, { bagType: 1, bagPos: 2, composeId: 1098057, count: 1 }, itemTemplates, rows, new Map([['Fashion_Wing', '1600']]));
  assert.equal(result.ok, true);
  assert.equal(result.collectionUnlocked, true);
  assert.deepEqual(result.newlyUnlockedTemplateIds, [1098057]);
  assert.equal(result.experienceAdded, 0);
  assert.equal(result.fashionGrade, 3);
  assert.deepEqual(account.gameState.inventory, []);
  assert.deepEqual(account.gameState.unlockedFashionIds, [1098057]);
});

test('a maxed fashion grade still rejects fashion cores, which unlock nothing', () => {
  const account = { grade: 22, gameState: {
    fashionGrade: 3,
    inventory: [{ id: 1, templateId: 208020, count: 5, bagType: 1, pos: 2 }],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfFashionItem(account, { bagType: 1, bagPos: 2, composeId: 208020, count: 5 }, itemTemplates, rows, new Map([['Fashion_Soul', '200']]));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'fashion-level-maxed');
  assert.equal(account.gameState.inventory[0].count, 5);
});

test('fashion level restrictions still apply before the item is consumed', () => {
  const account = { grade: 17, gameState: { inventory: [
    { templateId: 1118057, count: 1, bagType: 1 },
  ] } };
  const result = validateFashionAppearance(account, { armAvata: 1118057 }, itemTemplates);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'character-level-too-low');
  assert.equal(result.requiredGrade, 18);
  assert.equal(account.gameState.inventory[0].count, 1);
});

test('fashion identification follows release level, Gold/Core costs, chance, persistence, and max-grade rules', () => {
  const fashionId = 1090201; // shipped wing style: Property2=4, TransformId=4
  const item = releaseFashionItems.get(fashionId);
  assert.ok(item);
  assert.equal(Number(item.Property2), 4);
  assert.equal(Number(item.TransformId), 4);
  const account = { grade: 27, gameState: {
    gold: 1_000_000,
    unlockedFashionIds: [fashionId],
    inventory: [{ id: 1, templateId: 208020, count: 12, bagType: 1, pos: 4 }],
  } };

  const first = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0);
  assert.equal(first.ok, true);
  assert.equal(first.succeeded, true);
  assert.equal(first.goldCost, 400_000, 'initial identification costs 200,000 × (6 - Property2) Gold');
  assert.equal(first.soulCost, 0);
  assert.equal(account.gameState.gold, 600_000);
  const firstSkill = releaseFashionSkills.get(first.appraisalSkill);
  assert.equal(Number(firstSkill.MasterType), 10 * Number(item.SonType));
  assert.equal(Number(firstSkill.SonType), Number(item.Property2));
  assert.equal(Number(firstSkill.Grades), 1);
  assert.equal(fashionBookPayload(account, releaseFashionItems, releaseFashionSkills)
    .info.find((entry) => Number(entry.tempId) === fashionId).appraisalSkill, first.appraisalSkill);
  assert.deepEqual(fashionAppraisalSkillIds(account, releaseFashionItems, releaseFashionSkills), [first.appraisalSkill]);

  const firstProperty = fashionSkillPropertyRows.find((row) => Number(row.TemplateId) === first.appraisalSkill);
  assert.ok(firstProperty, 'the identified skill has release-defined stat values');
  const firstStatBonuses = passiveSkillStatBonuses([first.appraisalSkill], releaseFashionSkills,
    fashionSkillPropertyRows);
  for (const key of ['Power', 'Agility', 'Intellect', 'Physique']) {
    assert.equal(Number(firstStatBonuses.flatStats && firstStatBonuses.flatStats[key]) || 0,
      Number(firstProperty[key]) || 0, `appraisal applies its shipped ${key} passive`);
  }
  const second = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0);
  assert.equal(second.succeeded, true);
  assert.equal(second.goldCost, 0);
  assert.equal(second.soulCost, 2, 'refresh consumes 6 - Property2 Fashion Cores');
  assert.equal(Number(releaseFashionSkills.get(second.appraisalSkill).Grades), 2);
  assert.equal(account.gameState.inventory[0].count, 10);

  const failedRefresh = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0.99);
  assert.equal(failedRefresh.ok, true);
  assert.equal(failedRefresh.succeeded, false, 'a roll outside the shipped 50% chance fails');
  assert.equal(failedRefresh.appraisalSkill, second.appraisalSkill,
    'a failed refresh retains the previous appraisal grade');
  assert.equal(account.gameState.inventory[0].count, 8,
    'a failed refresh consumes the Fashion Cores as the client does');

  let latest = failedRefresh;
  for (let expectedGrade = 3; expectedGrade <= 5; expectedGrade += 1) {
    latest = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
      fashionSkillPropertyRows, () => 0);
    assert.equal(latest.succeeded, true);
    assert.equal(Number(releaseFashionSkills.get(latest.appraisalSkill).Grades), expectedGrade);
  }
  assert.equal(account.gameState.inventory[0].count, 2);
  const maxed = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0);
  assert.equal(maxed.ok, false);
  assert.equal(maxed.reason, 'fashion-appraisal-maxed');
  assert.equal(account.gameState.inventory[0].count, 2, 'maxed styles do not consume more cores');

  const belowGate = { grade: 26, gameState: {
    gold: 1_000_000,
    unlockedFashionIds: [fashionId],
    inventory: [{ templateId: 208020, count: 5, bagType: 1 }],
  } };
  const gated = tryIdentifyFashion(belowGate, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0);
  assert.equal(gated.reason, 'fashion-appraisal-level-too-low');
  assert.equal(belowGate.gameState.gold, 1_000_000);
  assert.equal(belowGate.gameState.inventory[0].count, 5);

  const failedInitial = { grade: 27, gameState: { gold: 400_000, unlockedFashionIds: [fashionId] } };
  const initialFailure = tryIdentifyFashion(failedInitial, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0.99);
  assert.equal(initialFailure.ok, true);
  assert.equal(initialFailure.succeeded, false);
  assert.equal(failedInitial.gameState.gold, 0, 'initial identification consumes its Gold on failure');
  assert.equal(failedInitial.gameState.fashionAppraisals[fashionId], undefined);
});

test('fashion identification works for a style carried in the bag before it is engulfed', () => {
  const fashionId = 1090201; // shipped wing style: Property2=4, TransformId=4
  // The style is in the bag but not yet activated in the collection.
  const account = { grade: 27, gameState: {
    gold: 1_000_000,
    unlockedFashionIds: [],
    inventory: [{ id: 1, templateId: fashionId, count: 1, bagType: 1, pos: 2 }],
  } };
  const result = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0);
  assert.equal(result.ok, true);
  assert.equal(result.succeeded, true);
  assert.equal(result.goldCost, 400_000, 'initial identification costs 200,000 × (6 - Property2) Gold');
  assert.equal(account.gameState.gold, 600_000);
  assert.ok(account.gameState.fashionAppraisals[fashionId], 'the appraisal is stored for the style');
});

test('fashion identification still requires owning the style at all', () => {
  const fashionId = 1090201;
  // Neither in the bag nor in the collection: nothing to identify.
  const account = { grade: 27, gameState: { gold: 1_000_000, unlockedFashionIds: [], inventory: [] } };
  const result = tryIdentifyFashion(account, fashionId, releaseFashionItems, releaseFashionSkills,
    fashionSkillPropertyRows, () => 0);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'fashion-not-unlocked');
  assert.equal(account.gameState.gold, 1_000_000);
});

test('engulfing a new fashion piece auto-equips it in its appearance slot', () => {
  const account = { grade: 22, gameState: {
    fashionAppearance: { wingAvata: 0, hatAvata: 1108057, armAvata: 0, clothAvata: 0 },
    inventory: [
      { id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 },
      { id: 2, templateId: 1108057, count: 1, bagType: 1, pos: 3 },
    ],
  } };
  const result = tryEngulfFashionItem(
    account,
    { bagType: 1, bagPos: 2, composeId: 1098057, count: 1 },
    itemTemplates,
    [{ Types: 113, Grades: 2, Data: 300 }],
    new Map([['Fashion_Wing', '1600']]),
  );
  assert.equal(result.ok, true);
  assert.equal(result.collectionUnlocked, true);
  // The new wing is equipped; the hat the player already wore is kept.
  assert.equal(result.fashionAppearance.wingAvata, 1098057);
  assert.equal(result.fashionAppearance.hatAvata, 1108057);
  assert.equal(account.gameState.fashionAppearance.wingAvata, 1098057);
  assert.equal(account.gameState.fashionAppearance.hatAvata, 1108057);
  assert.equal(fashionInfoPayload(account, itemTemplates).wingAvata, 1098057);
  assert.equal(fashionInfoPayload(account, itemTemplates).hatAvata, 1108057);
});

test('engulfing a duplicate or a material does not change the outfit', () => {
  const duplicate = { grade: 22, gameState: {
    unlockedFashionIds: [1098057],
    fashionAppearance: { wingAvata: 1098057, hatAvata: 0, armAvata: 0, clothAvata: 0 },
    inventory: [{ id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 }],
  } };
  const dupResult = tryEngulfFashionItem(
    duplicate,
    { bagType: 1, bagPos: 2, composeId: 1098057, count: 1 },
    itemTemplates,
    [{ Types: 113, Grades: 2, Data: 300 }],
    new Map([['Fashion_Wing', '1600']]),
  );
  assert.equal(dupResult.ok, true);
  assert.equal(dupResult.collectionUnlocked, false);
  assert.equal(dupResult.fashionAppearance, null);
  assert.deepEqual(duplicate.gameState.fashionAppearance,
    { wingAvata: 1098057, hatAvata: 0, armAvata: 0, clothAvata: 0 });

  const material = { grade: 22, gameState: {
    fashionAppearance: { wingAvata: 1098057, hatAvata: 0, armAvata: 0, clothAvata: 0 },
    inventory: [{ id: 1, templateId: 208020, count: 2, bagType: 1, pos: 3 }],
  } };
  const matResult = tryEngulfFashionItem(
    material,
    { bagType: 1, bagPos: 3, composeId: 208020, count: 2 },
    itemTemplates,
    [{ Types: 113, Grades: 2, Data: 300 }],
    new Map([['Fashion_Soul', '200']]),
  );
  assert.equal(matResult.ok, true);
  assert.equal(matResult.fashionAppearance, null);
  assert.deepEqual(material.gameState.fashionAppearance,
    { wingAvata: 1098057, hatAvata: 0, armAvata: 0, clothAvata: 0 });
});

test('a bag-only fashion is not listed as activated in the collection book', () => {
  // The exact "Ativado" stamp scenario: the player holds two wing pieces
  // in the bag and has engulfed neither. Neither may appear in `info`,
  // or the client puts them in bookList and stamps them activated.
  const account = { grade: 22, gameState: {
    unlockedFashionIds: [],
    inventory: [
      { templateId: 1098057, count: 1, bagType: 1, pos: 0 },
      { templateId: 1098058, count: 1, bagType: 1, pos: 1 },
    ],
  } };
  const book = fashionBookPayload(account, itemTemplates);
  assert.deepEqual(book.info, []);
  assert.deepEqual(book.fashionIds, [1098057, 1098058, 1108057, 1118057, 1128057]);
  // After engulfing one, only that one is activated in `info`.
  const result = tryEngulfFashionItem(
    account,
    { bagType: 1, bagPos: 0, composeId: 1098057, count: 1 },
    itemTemplates,
    [{ Types: 113, Grades: 2, Data: 300 }],
    new Map([['Fashion_Wing', '1600']]),
  );
  assert.equal(result.ok, true);
  const after = fashionBookPayload(account, itemTemplates);
  assert.deepEqual(after.info.map((entry) => Number(entry.tempId)), [1098057]);
  assert.deepEqual(after.fashionIds, [1098057, 1098058, 1108057, 1118057, 1128057]);
});

test('bulk engulf consumes every bag and mailed fashion piece, unlocks new styles, and grants EXP', () => {
  // The "Engolir Todas" flow: three pieces in the bag, two more as
  // unclaimed mail attachments, plus a Fashion Core stack, a non-fashion
  // item, and a non-fashion mail attachment that must all be left alone.
  const templates = new Map([...itemTemplates,
    [2030706, { TemplateId: 2030706, MasterType: 2, SonType: 1 }]]);
  const account = { grade: 22, gameState: {
    fashionGrade: 1,
    fashionGp: 0,
    unlockedFashionIds: [],
    inventory: [
      { id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 },
      { id: 2, templateId: 1108057, count: 1, bagType: 1, pos: 3 },
      { id: 3, templateId: 1128057, count: 1, bagType: 1, pos: 4 },
      { id: 4, templateId: 208020, count: 5, bagType: 1, pos: 5 },
      { id: 5, templateId: 2030706, count: 2, bagType: 1, pos: 6 },
    ],
    mailbox: [
      { id: 1, mailType: 2, sendId: 0, title: 'Modas', attachments: [
        { templateId: 1118057, count: 1, claimed: false },
        { templateId: 1098058, count: 1, claimed: false },
        { templateId: 2030706, count: 1, claimed: false },
      ] },
      { id: 2, mailType: 2, sendId: 0, title: 'Ja coletada', attachments: [
        { templateId: 1098057, count: 1, claimed: true },
      ] },
    ],
  } };
  const rows = [
    { Types: 113, Grades: 2, Data: 1000 },
    { Types: 113, Grades: 3, Data: 2000 },
    { Types: 113, Grades: 4, Data: 3000 },
  ];
  const result = tryEngulfAllFashions(account, templates, rows,
    new Map([['Fashion_Wing', '1600'], ['Fashion_Other', '300']]), new Map());
  assert.equal(result.ok, true);
  assert.equal(result.engulfedCount, 5, 'three bag pieces plus two mailed pieces');
  assert.deepEqual(result.newlyUnlockedTemplateIds, [1098057, 1098058, 1108057, 1118057, 1128057]);
  // Wings 1600 x 2 (1098057 bag + 1098058 mail) + others 300 x 3 = 4100 EXP.
  assert.equal(result.experienceAdded, 4100);
  // Grade 1 -> 2 (1000) -> 3 (2000), leaving 1100/3000 toward grade 4.
  assert.equal(result.fashionGrade, 3);
  assert.equal(result.fashionGp, 1100);
  assert.deepEqual(result.unlockedFashionIds, [1098057, 1098058, 1108057, 1118057, 1128057]);
  // Only the Fashion Core and the non-fashion item survive in the bag.
  assert.deepEqual(account.gameState.inventory.map((item) => [item.templateId, item.count]), [
    [208020, 5], [2030706, 2],
  ]);
  // The mailed fashion attachments are marked claimed; the mail stays, and
  // the non-fashion attachment is still unclaimed.
  const mail = account.gameState.mailbox[0];
  assert.deepEqual(mail.attachments.map((attachment) => [attachment.templateId, attachment.claimed]), [
    [1118057, true], [1098058, true], [2030706, false],
  ]);
  assert.equal(account.gameState.mailbox[1].attachments[0].claimed, true, 'an already-claimed attachment is untouched');
  assert.equal(account.gameState.mailbox.length, 2, 'no mail is deleted');
  // Every slot was empty, so one newly unlocked style per slot is equipped.
  assert.deepEqual(account.gameState.fashionAppearance, {
    wingAvata: 1098057, hatAvata: 1108057, armAvata: 1118057, clothAvata: 1128057,
  });
  assert.deepEqual(result.fashionAppearance, {
    wingAvata: 1098057, hatAvata: 1108057, armAvata: 1118057, clothAvata: 1128057,
  });
  // Idempotent: a second run finds nothing left to engulf.
  const second = tryEngulfAllFashions(account, templates, rows,
    new Map([['Fashion_Wing', '1600'], ['Fashion_Other', '300']]), new Map());
  assert.equal(second.ok, true);
  assert.equal(second.engulfedCount, 0);
  assert.deepEqual(second.newlyUnlockedTemplateIds, []);
  assert.equal(second.experienceAdded, 0);
  assert.equal(second.fashionGrade, 3);
  assert.equal(second.fashionGp, 1100);
  assert.deepEqual(account.gameState.inventory.map((item) => [item.templateId, item.count]), [
    [208020, 5], [2030706, 2],
  ]);
});

test('bulk engulf at max grade consumes duplicates for no EXP and still unlocks new styles', () => {
  const account = { grade: 22, gameState: {
    fashionGrade: 3,
    fashionGp: 0,
    unlockedFashionIds: [1098057],
    inventory: [
      { id: 1, templateId: 1098057, count: 1, bagType: 1, pos: 2 },
      { id: 2, templateId: 1108057, count: 1, bagType: 1, pos: 3 },
    ],
    mailbox: [
      { id: 1, mailType: 2, sendId: 0, title: 'Modas', attachments: [
        { templateId: 1098057, count: 1, claimed: false },
      ] },
    ],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfAllFashions(account, itemTemplates, rows,
    new Map([['Fashion_Wing', '1600'], ['Fashion_Other', '300']]), new Map());
  assert.equal(result.ok, true);
  assert.equal(result.engulfedCount, 3, 'bag duplicate + bag new style + mailed duplicate');
  assert.deepEqual(result.newlyUnlockedTemplateIds, [1108057]);
  assert.equal(result.experienceAdded, 0, 'maxed grade grants no EXP, like the single engulf');
  assert.equal(result.fashionGrade, 3);
  assert.equal(result.fashionGp, 0);
  assert.deepEqual(result.unlockedFashionIds, [1098057, 1108057]);
  assert.deepEqual(account.gameState.inventory, []);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, true);
});

test('bulk engulf leaves Fashion Cores and non-fashion items and mail alone when nothing is engulfable', () => {
  const templates = new Map([...itemTemplates,
    [2030706, { TemplateId: 2030706, MasterType: 2, SonType: 1 }]]);
  const account = { grade: 22, gameState: {
    fashionGrade: 2,
    fashionGp: 50,
    unlockedFashionIds: [],
    inventory: [
      { id: 1, templateId: 208020, count: 5, bagType: 1, pos: 2 },
      { id: 2, templateId: 2030706, count: 2, bagType: 1, pos: 3 },
    ],
    mailbox: [
      { id: 1, mailType: 2, sendId: 0, title: 'Materiais', attachments: [
        { templateId: 2030706, count: 1, claimed: false },
      ] },
    ],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfAllFashions(account, templates, rows,
    new Map([['Fashion_Wing', '1600'], ['Fashion_Other', '300']]), new Map());
  assert.equal(result.ok, true);
  assert.equal(result.engulfedCount, 0);
  assert.deepEqual(result.newlyUnlockedTemplateIds, []);
  assert.equal(result.experienceAdded, 0);
  assert.equal(result.fashionGrade, 2);
  assert.equal(result.fashionGp, 50);
  assert.deepEqual(account.gameState.inventory.map((item) => [item.templateId, item.count]), [
    [208020, 5], [2030706, 2],
  ]);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, false);
  assert.equal(result.fashionAppearance, null, 'no new style, so the outfit is unchanged');
});

test('bulk engulf equips a new style only in slots that are still empty', () => {
  const account = { grade: 22, gameState: {
    fashionGrade: 1,
    fashionGp: 0,
    unlockedFashionIds: [1098057],
    fashionAppearance: { wingAvata: 1098057 },
    inventory: [
      { id: 1, templateId: 1098058, count: 1, bagType: 1, pos: 2 },
      { id: 2, templateId: 1108057, count: 1, bagType: 1, pos: 3 },
    ],
  } };
  const rows = [{ Types: 113, Grades: 2, Data: 300 }, { Types: 113, Grades: 3, Data: 400 }];
  const result = tryEngulfAllFashions(account, itemTemplates, rows,
    new Map([['Fashion_Wing', '1600'], ['Fashion_Other', '300']]), new Map());
  assert.equal(result.ok, true);
  assert.equal(result.engulfedCount, 2);
  assert.deepEqual(result.newlyUnlockedTemplateIds, [1098058, 1108057]);
  // The wing slot already shows 1098057, so it is not overridden by the
  // newly unlocked 1098058; the empty hat slot gets 1108057.
  assert.deepEqual(account.gameState.fashionAppearance, {
    wingAvata: 1098057, hatAvata: 1108057,
  });
});
