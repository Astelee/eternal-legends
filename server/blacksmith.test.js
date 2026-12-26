'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  tryEnchant,
  tryMould,
  tryDisassemble,
  mouldGoldCost,
  mouldStatAddition,
  mouldEquipmentBonuses,
  tryDrillSocket,
  tryInlayGem,
  tryRemoveGem,
  tryCompose,
  tryTransform,
  tryRefreshRandom,
  randomAttributesForEquipment,
  initializeRefinementStats,
} = require('./blacksmith');

const templates = new Map([
  [1001, { TemplateId: 1001, MasterType: 1, NeedGrades: 1, Profile: 3, StrengthenMax: 6, Attack: 100, Property1: 1, RandomSkillCount: 3 }],
  [2001, { TemplateId: 2001, MasterType: 2, SonType: 204, Property1: 10, MaxCount: 999 }],
  [2002, { TemplateId: 2002, MasterType: 2, SonType: 205, Attack: 20, Property3: 50, MaxCount: 999 }],
  [2003, { TemplateId: 2003, MasterType: 2, SonType: 205, Attack: 30, Property3: 75, MaxCount: 999 }],
  [3001, { TemplateId: 3001, MasterType: 2, MaxCount: 99 }],
  [3002, { TemplateId: 3002, MasterType: 2, MaxCount: 99 }],
  [4001, { TemplateId: 4001, MasterType: 1, NeedGrades: 1, MaxCount: 1 }],
  [4002, { TemplateId: 4002, MasterType: 1, NeedGrades: 1, MaxCount: 1 }],
  [8001, { TemplateId: 8001, MasterType: 1, NeedGrades: 80, Profile: 5, StrengthenMax: 80, Property6: 0, SonType: 101, Attack: 100 }],
  [8002, { TemplateId: 8002, MasterType: 1, NeedGrades: 80, Profile: 5, StrengthenMax: 80, Property6: 1, SonType: 101, Attack: 100 }],
]);
const templateFor = (id) => templates.get(Number(id));

test('enchant spends the configured local gold and consumes staged luck material', () => {
  const account = {
    userId: 7,
    grade: 10,
    gameState: {
      gold: 10000,
      inventory: [
        { id: 1, templateId: 1001, count: 1, bagType: 0, objectId: 0, pos: 0,
          strengthenGrade: 0, forgeOriginBagType: 4, forgeOriginObjectId: 7, forgeOriginPos: 0 },
        { id: 2, templateId: 2001, count: 2, bagType: 0, objectId: 0, pos: 1 },
      ],
    },
  };
  const result = tryEnchant(account, { templateFor, random: () => 0 });
  assert.equal(result.ok, true);
  assert.equal(result.succeeded, true);
  assert.equal(result.strengthenGrade, 1);
  assert.equal(result.gameState.gold, 10000 - result.goldCost);
  assert.equal(result.inventory.find((item) => item.id === 2).count, 1);
  assert.equal(account.gameState.inventory[0].strengthenGrade, 0, 'operation does not mutate the live account before commit');
});

test('enchant rejects staged equipment unless it came from the character equipment slots', () => {
  const result = tryEnchant({
    userId: 7,
    grade: 10,
    gameState: { gold: 10000, inventory: [
      { id: 1, templateId: 1001, count: 1, bagType: 0, objectId: 0, pos: 0 },
    ] },
  }, { templateFor, random: () => 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'only-equipped-gear-may-be-enchanted');
});

test('Mould charges configured gold and materials, succeeds, and resets blessing', () => {
  const account = { userId: 7, grade: 80, gameState: { gold: 1000000, inventory: [
    { id: 1, templateId: 8001, count: 1, bagType: 0, pos: 0, mouldGrade: 0, blessValue: 100 },
    { id: 2, templateId: 2120100, count: 5, bagType: 1, pos: 1 },
    { id: 3, templateId: 2120101, count: 15, bagType: 1, pos: 2 },
  ] } };
  const result = tryMould(account, { templateFor, random: () => 0.99 });
  assert.equal(result.ok, true);
  assert.equal(result.succeeded, true);
  assert.equal(result.successRate, 100);
  assert.equal(result.mouldGrade, 1);
  assert.equal(result.blessValue, 0);
  assert.equal(result.gameState.gold, 635500);
  assert.equal(result.inventory.some((item) => item.id === 2 || item.id === 3), false);
  assert.equal(account.gameState.inventory[0].mouldGrade, 0, 'the live account changes only when the caller commits the result');
});

test('failed Mould adds five blessing points, and the next successful cast clears them', () => {
  const account = { userId: 7, grade: 80, gameState: { gold: 1000000, inventory: [
    { id: 1, templateId: 8001, count: 1, bagType: 0, pos: 0, mouldGrade: 0, blessValue: 0 },
    { id: 2, templateId: 2120100, count: 10, bagType: 1, pos: 1 },
    { id: 3, templateId: 2120101, count: 30, bagType: 1, pos: 2 },
  ] } };
  const failed = tryMould(account, { templateFor, random: () => 0.51 });
  assert.equal(failed.ok, true);
  assert.equal(failed.succeeded, false);
  assert.equal(failed.successRate, 50);
  assert.equal(failed.mouldGrade, 0);
  assert.equal(failed.blessValue, 5);
  const succeeded = tryMould({ ...account, gameState: failed.gameState }, {
    templateFor, random: () => 0.54,
  });
  assert.equal(succeeded.successRate, 55);
  assert.equal(succeeded.succeeded, true);
  assert.equal(succeeded.mouldGrade, 1);
  assert.equal(succeeded.blessValue, 0);
});

test('advanced Mould reads the release row and computes its equipment bonus from shipped attributes', () => {
  const account = { userId: 7, grade: 80, gameState: { gold: 2000000, inventory: [
    { id: 1, templateId: 8002, count: 1, bagType: 0, pos: 0, mouldGrade: 80, blessValue: 100 },
    { id: 2, templateId: 2120102, count: 5, bagType: 1, pos: 1 },
    { id: 3, templateId: 2120103, count: 15, bagType: 1, pos: 2 },
  ] } };
  const result = tryMould(account, {
    templateFor,
    mouldUpperLimit: '80,160',
    godforgeRows: [{ Level: 81, Type: 1, Gold: 729000, Rate: 50, Item: '2120102,5|2120103,15' }],
    random: () => 0.99,
  });
  assert.equal(result.ok, true);
  assert.equal(result.mouldGrade, 81);
  assert.equal(result.gameState.gold, 1271000);
  assert.deepEqual(mouldEquipmentBonuses(templateFor(8002), 81, [
    { TemplateId: 8002, GodforgeValue: '6,22|10,100' },
  ]), { Attack: 1782, Live: 8100 });
});

test('Mould stat curve and cost follow the client grade and star boundaries', () => {
  assert.equal(mouldGoldCost(0), 364500);
  assert.equal(mouldGoldCost(1), 500000);
  assert.equal(mouldGoldCost(10), 364500);
  assert.equal(mouldStatAddition(100, 80), 2400);
  assert.equal(mouldStatAddition(100, 81), 2440);
  assert.equal(mouldStatAddition(100, 161), 5625);
});

test('disassembly removes staged equipment, preserves staged materials, and flags former equipment slots', () => {
  const account = {
    userId: 7,
    grade: 10,
    gameState: { inventory: [
      { id: 1, templateId: 1001, count: 1, bagType: 0, objectId: 0, pos: 0,
        forgeOriginBagType: 4, forgeOriginObjectId: 7, forgeOriginPos: 0 },
      { id: 2, templateId: 2001, count: 2, bagType: 0, objectId: 0, pos: 1 },
      { id: 3, templateId: 4001, count: 1, bagType: 1, objectId: 0, pos: 4 },
    ] },
  };
  const result = tryDisassemble(account, { templateFor });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.equipmentChanged, true);
  assert.deepEqual(result.resolvedItems, [{ templateId: 1001, count: 1 }]);
  assert.deepEqual(result.inventory.map((item) => item.id), [2, 3]);
  assert.equal(account.gameState.inventory.length, 3, 'the operation returns a copy until its caller commits it');
});

test('disassembly rejects empty or malformed staged equipment without changing inventory', () => {
  const account = { userId: 7, gameState: { inventory: [
    { id: 1, templateId: 2001, count: 1, bagType: 0, objectId: 0, pos: 0 },
    { id: 2, templateId: 1001, count: 2, bagType: 0, objectId: 0, pos: 1 },
  ] } };
  const result = tryDisassemble(account, { templateFor });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'equipment-stack-invalid');
  assert.deepEqual(result.inventory, account.gameState.inventory);
  assert.equal(tryDisassemble({ gameState: { inventory: [] } }, { templateFor }).reason, 'no-staged-equipment');
});

test('socket operations obey the level gate and inlay replaces an open hole with a consumed gem', () => {
  const account = {
    grade: 14,
    gameState: { gold: 100, inventory: [
      { id: 1, templateId: 1001, count: 1, bagType: 0, pos: 0, socketCount: 1 },
      { id: 2, templateId: 2002, count: 1, bagType: 1, pos: 4 },
    ] },
  };
  assert.equal(tryDrillSocket(account, { operate: true }, { templateFor }).reason, 'socket-level-locked');
  account.grade = 15;
  const inlaid = tryInlayGem(account, { mountPos: 4, bagType: 1, bagPos: 4 }, { templateFor });
  assert.equal(inlaid.ok, true);
  assert.equal(inlaid.inventory.find((item) => item.id === 1).join_4, 2002);
  assert.equal(inlaid.inventory.some((item) => item.id === 2), false);
});

test('Divine Judgment I accepts an HP gem in either of its two open client sockets', () => {
  const divineJudgment = { TemplateId: 1080215, MasterType: 1, Property1: 2 };
  const hpGem = { TemplateId: 2050601, MasterType: 2, SonType: 205, Property1: 6 };
  const divineTemplates = new Map([[1080215, divineJudgment], [2050601, hpGem]]);
  const divineTemplateFor = (id) => divineTemplates.get(Number(id));
  const account = {
    grade: 30,
    gameState: { inventory: [
      { id: 49, templateId: 1080215, count: 1, bagType: 0, pos: 0 },
      { id: 77, templateId: 2050601, count: 1, bagType: 1, pos: 40 },
    ] },
  };

  assert.equal(tryInlayGem(account, { mountPos: 1, bagType: 1, bagPos: 40 }, {
    templateFor: divineTemplateFor,
  }).reason, 'socket-not-open');
  const inlaid = tryInlayGem(account, { mountPos: 3, bagType: 1, bagPos: 40 }, {
    templateFor: divineTemplateFor,
  });
  assert.equal(inlaid.ok, true);
  assert.equal(inlaid.inventory.find((item) => item.id === 49).join_3, 2050601);
  assert.equal(inlaid.inventory.some((item) => item.id === 77), false);
});

test('socket removal uses the client one-based hole position, returns the gem, and charges its removal gold', () => {
  const account = { grade: 30, gameState: { gold: 500, inventory: [
    { id: 49, templateId: 1001, count: 1, bagType: 0, pos: 0, join_1: 2002, joinBind_1: true },
    { id: 50, templateId: 2003, count: 1, bagType: 0, pos: 1 },
  ] } };
  const result = tryRemoveGem(account, { holePos: 1 }, { templateFor });
  assert.equal(result.ok, true);
  assert.equal(result.gameState.gold, 450);
  assert.equal(result.inventory.find((item) => item.id === 49).join_1, 0);
  assert.equal(result.inventory.find((item) => item.id === 49).join_2, undefined);
  assert.deepEqual(result.inventory.find((item) => item.templateId === 2002), {
    id: 51, templateId: 2002, count: 1, bagType: 1, objectId: 0, pos: 0, bind: true,
  });
  assert.equal(account.gameState.gold, 500, 'the caller commits the returned result atomically');
});

test('the one-click unload request removes all installed gems and charges both configured costs', () => {
  const account = { grade: 30, gameState: { gold: 500, inventory: [
    { id: 49, templateId: 1001, count: 1, bagType: 0, pos: 0, join_1: 2002, join_2: 2003 },
  ] } };
  const result = tryRemoveGem(account, { holePos: -1 }, { templateFor });
  assert.equal(result.ok, true);
  assert.equal(result.gameState.gold, 375);
  assert.equal(result.inventory.find((item) => item.id === 49).join_1, 0);
  assert.equal(result.inventory.find((item) => item.id === 49).join_2, 0);
  assert.equal(result.inventory.filter((item) => [2002, 2003].includes(item.templateId)).length, 2);
});

test('socket removal refuses unaffordable removal and mails the gem when the bag has no room', () => {
  const base = { grade: 30, gameState: { gold: 49, inventory: [
    { id: 49, templateId: 1001, count: 1, bagType: 0, pos: 0, join_1: 2002 },
  ] } };
  assert.equal(tryRemoveGem(base, { holePos: 1 }, { templateFor }).reason, 'not-enough-gold');

  const fullInventory = [{ id: 49, templateId: 1001, count: 1, bagType: 0, pos: 0, join_1: 2002 },
    ...Array.from({ length: 100 }, (_, index) => ({
      id: index + 100, templateId: 3001, count: 1, bagType: 1, objectId: 0, pos: index,
    }))];
  const mails = [];
  const result = tryRemoveGem({ grade: 30, gameState: { gold: 100, inventory: fullInventory } },
    { holePos: 1 }, {
      templateFor,
      bagCapacity: 100,
      createDeliveryMail(draft, item) {
        const mail = { id: mails.length + 1, attachments: [{ templateId: item.itemId, count: item.count }] };
        draft.gameState.mailbox = [...(draft.gameState.mailbox || []), mail];
        mails.push(mail);
        return { ok: true, mail };
      },
    });
  assert.equal(result.ok, true);
  assert.equal(result.itemDelivery, 'mail');
  assert.equal(result.mail.attachments[0].templateId, 2002);
  assert.equal(result.inventory.find((item) => item.id === 49).join_1, 0);
  assert.equal(result.gameState.gold, 50);
});

test('legacy socket drill counts are normalized to the client locked-socket layout', () => {
  const divineTemplateFor = (id) => new Map([
    [1080215, { TemplateId: 1080215, MasterType: 1, Property1: 2 }],
    [2050601, { TemplateId: 2050601, MasterType: 2, SonType: 205, Property1: 6 }],
  ]).get(Number(id));
  const account = { grade: 30, gameState: { inventory: [
    { id: 49, templateId: 1080215, count: 1, bagType: 0, pos: 0, socketCount: 3 },
    { id: 77, templateId: 2050601, count: 1, bagType: 1, pos: 40 },
  ] } };

  const inlaid = tryInlayGem(account, { mountPos: 2, bagType: 1, bagPos: 40 }, {
    templateFor: divineTemplateFor,
  });
  assert.equal(inlaid.ok, true, 'a prior drill had opened this slot despite the legacy counter');
  assert.equal(inlaid.inventory.find((item) => item.id === 49).join_2, 2050601);
});

test('drilling unlocks a locked socket and exposes it to inlay without closing the other open sockets', () => {
  const account = {
    grade: 30,
    gameState: { inventory: [
      { id: 1, templateId: 1001, count: 1, bagType: 0, pos: 0 },
      { id: 2, templateId: 208004, count: 1, bagType: 1, pos: 9 },
      { id: 3, templateId: 2002, count: 1, bagType: 1, pos: 4 },
    ] },
  };
  const drilled = tryDrillSocket(account, { operate: true }, { templateFor });
  assert.equal(drilled.ok, true);
  assert.equal(drilled.unlockedIndex, 1);
  assert.equal(drilled.inventory.find((item) => item.id === 1).join_1, 0);
  assert.equal(drilled.inventory.find((item) => item.id === 1).socketCount, 0);
  const inlaid = tryInlayGem({ ...account, gameState: drilled.gameState }, {
    mountPos: 1, bagType: 1, bagPos: 4,
  }, { templateFor });
  assert.equal(inlaid.ok, true);
  assert.equal(inlaid.inventory.find((item) => item.id === 1).join_1, 2002);
});

test('synthesis consumes exact configured ingredients, charges gold, and returns its output', () => {
  const account = {
    grade: 10,
    gameState: { gold: 500, inventory: [
      { id: 1, templateId: 2001, count: 2, bagType: 1, pos: 0 },
    ] },
  };
  const result = tryCompose(account, { composeId: 202, composeNum: 1, autoBuy: false }, {
    templateFor,
    recipes: [{ Id: 202, Types: 2, NeedMinLevel: 10, NeedGold: 200, Material1: 2001, Count1: 2, Counts: 1, NewMaterial: 3001 }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.gameState.gold, 300);
  assert.equal(result.inventory.some((item) => item.templateId === 2001), false);
  assert.equal(result.inventory.find((item) => item.templateId === 3001).count, 1);
});

test('synthesis spends release-defined Lords Score currency and rejects missing currency', () => {
  const account = {
    grade: 80,
    gameState: {
      gold: 500,
      lordsScore: 9,
      inventory: [{ id: 1, templateId: 2001, count: 2, bagType: 1, objectId: 0, pos: 0 }],
    },
  };
  const recipe = {
    Id: 9101, Types: 14, NeedMinLevel: 80, NeedGold: 200,
    Material1: 2001, Count1: 2, Material2: -910, Count2: 10,
    NewMaterial: 3001, Counts: 1,
  };
  const rejected = tryCompose(account, { composeId: recipe.Id, composeNum: 1 }, {
    templateFor, recipes: [recipe],
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'not-enough-lordsScore');
  assert.equal(account.gameState.gold, 500);
  assert.equal(account.gameState.lordsScore, 9);

  account.gameState.lordsScore = 10;
  const composed = tryCompose(account, { composeId: recipe.Id, composeNum: 1 }, {
    templateFor, recipes: [recipe],
  });
  assert.equal(composed.ok, true);
  assert.equal(composed.gameState.gold, 300);
  assert.equal(composed.gameState.lordsScore, 0);
  assert.equal(composed.inventory.find((item) => item.templateId === 3001).count, 1);
});

test('ordinary synthesis cannot consume a material from the equipment staging slot', () => {
  const account = {
    grade: 10,
    gameState: { gold: 500, inventory: [
      { id: 1, templateId: 2001, count: 2, bagType: 0, objectId: 0, pos: 0 },
    ] },
  };
  const result = tryCompose(account, { composeId: 202, composeNum: 1 }, {
    templateFor,
    recipes: [{ Id: 202, Types: 3, NeedMinLevel: 10, NeedGold: 200,
      Material1: 2001, Count1: 2, Counts: 1, NewMaterial: 3001 }],
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing-materials');
  assert.equal(result.inventory[0].bagType, 0);
  assert.equal(account.gameState.inventory[0].count, 2);
});

test('item conversion only allows templates in the same shipped conversion group', () => {
  const account = { grade: 10, gameState: { gold: 20000, inventory: [
    { id: 1, templateId: 2002, count: 2, bagType: 1, pos: 4 },
  ] } };
  const rows = [{ TransformId: 1, CostGold: 10000, Material1: 2002, Material2: 2003 }];
  const converted = tryTransform(account, { srcItemid: 2002, desItemid: 2003, count: 2 }, {
    templateFor,
    transformRows: rows,
  });
  assert.equal(converted.ok, true);
  assert.equal(converted.inventory[0].id, 1);
  assert.equal(converted.inventory[0].templateId, 2003);
  assert.equal(converted.gameState.gold, 0);
  const rejected = tryTransform(account, { srcItemid: 2002, desItemid: 4001, count: 1 }, {
    templateFor,
    transformRows: rows,
  });
  assert.equal(rejected.ok, false);
  assert.equal(account.gameState.gold, 20000);
});

test('refinement candidates are read from local equipment refresh rows and absent rows stay unavailable', () => {
  const skillTemplates = new Map([
    [301071, { TemplateId: 301071, MasterType: 0, ActionId: 0, SonType: 1, Grades: 71, TemplateName_en: 'Strength +71' }],
    [302072, { TemplateId: 302072, MasterType: 0, ActionId: 0, SonType: 2, Grades: 72, TemplateName_en: 'Armor +72' }],
  ]);
  const equipment = { NeedGrades: 71, SonType: 101 };
  assert.deepEqual(randomAttributesForEquipment(equipment, {
    refreshRows: [{ Level: 71, Type: 1, RangeDown: 71, RangeUp: 72, Random: '' }],
    skillTemplates,
  }), [301071, 302072]);
  assert.deepEqual(randomAttributesForEquipment({ NeedGrades: 10 }, {
    refreshRows: [{ Level: 10, Type: 1, Random: '' }],
  }), []);
});

test('refinement fills all slots when the exact equipment-level seed has too few stat families', () => {
  const equipment = { NeedGrades: 80, SonType: 101, RandomSkillCount: 3 };
  const skillTemplates = new Map([
    [301080, { TemplateId: 301080, MasterType: 0, ActionId: 0, SonType: 1, Grades: 80, TemplateName_en: 'Strength +80' }],
    [302081, { TemplateId: 302081, MasterType: 0, ActionId: 0, SonType: 2, Grades: 81, TemplateName_en: 'Armor +81' }],
    [310082, { TemplateId: 310082, MasterType: 0, ActionId: 0, SonType: 10, Grades: 82, TemplateName_en: 'Crit +82' }],
  ]);
  const result = initializeRefinementStats({}, equipment, {
    refreshRows: [{ Level: 80, Type: 1, RangeDown: 80, RangeUp: 82, Random: '' }],
    skillTemplates,
    random: () => 0,
  });

  assert.equal(result.ok, true);
  assert.ok(result.randomSkill.slice(0, 3).every((id) => id > 0));
  assert.equal(new Set(result.randomSkill.slice(0, 3)).size, 3,
    'the fallback pool supplies unique stats when the exact-level pool has only one family');
});

test('refinement rerolls may reuse unlocked stat families while preserving locked families', () => {
  const equipment = {
    TemplateId: 4000,
    MasterType: 1,
    NeedGrades: 1,
    SonType: 101,
    RandomSkillCount: 5,
    Refresh: 9000,
  };
  const skillTemplates = new Map([
    [301001, { TemplateId: 301001, MasterType: 0, ActionId: 0, SonType: 1, Grades: 1, TemplateName_en: 'Strength +1' }],
    [302001, { TemplateId: 302001, MasterType: 0, ActionId: 0, SonType: 2, Grades: 1, TemplateName_en: 'Armor +1' }],
    [303001, { TemplateId: 303001, MasterType: 0, ActionId: 0, SonType: 3, Grades: 1, TemplateName_en: 'Intellect +1' }],
    [304001, { TemplateId: 304001, MasterType: 0, ActionId: 0, SonType: 4, Grades: 1, TemplateName_en: 'Endurance +1' }],
    [305001, { TemplateId: 305001, MasterType: 0, ActionId: 0, SonType: 5, Grades: 1, TemplateName_en: 'Crit +1' }],
  ]);
  const account = {
    userId: 1,
    gameState: {
      gold: 1000,
      boundBalens: 100,
      balens: 200,
      inventory: [
        { id: 1, templateId: 4000, count: 1, bagType: 0, objectId: 0, pos: 0,
          randomSkill_1: 301001, randomSkill_2: 302001, randomSkill_3: 303001,
          randomSkill_4: 304001, randomSkill_5: 305001 },
        { id: 2, templateId: 9000, count: 18, bagType: 0, objectId: 0, pos: 1 },
        { id: 3, templateId: 208027, count: 1, bagType: 1, objectId: 0, pos: 0 },
      ],
    },
  };
  const result = tryRefreshRandom(account, {
    lock: [true, true, false, false, false],
    bindType: 0,
    payType: 0,
  }, {
    templateFor: (templateId) => Number(templateId) === equipment.TemplateId
      ? equipment : templateFor(templateId),
    refreshRows: [{ Level: 1, Type: 1, RangeDown: 1, RangeUp: 1, Random: '' }],
    skillTemplates,
    stoneCount: 18,
    lockPrice: 15,
    random: () => 0,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.randomSkill.slice(0, 2), [301001, 302001],
    'selected locked attributes remain in their original slots');
  assert.equal(new Set(result.randomSkill.slice(0, 5).map((id) => {
    const name = skillTemplates.get(id).TemplateName_en;
    return name.replace(/\s*\+\d+$/, '');
  })).size, 5, 'the new unlocked slots have unique stat families');
  assert.equal(result.gameState.boundBalens, 85,
    'missing locks are charged from the selected bound-Balen balance');
  assert.equal(result.gameState.balens, 200);
});
