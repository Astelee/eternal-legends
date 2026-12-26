'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  activateSylphFromSeal,
  applyPetEquipmentResolve,
  applyPetEquipmentStrengthen,
  applyPetEquipmentSuccinct,
  applyPetOperation,
  playerPetPayload,
} = require('./sylphs');
const { movePlayerBagItem, buildBagUpdate } = require('./inventory');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');

function table(name) {
  const filename = fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

function mapTable(name) {
  return new Map(table(name).map((row) => [Number(row.TemplateId), row]));
}

const itemTemplates = mapTable('t_s_itemtemplate');
const petTemplates = mapTable('t_s_pettemplate');
const skillTemplates = mapTable('t_s_skilltemplate');
const petEquipConfig = table('t_s_config');
const options = {
  itemTemplates,
  petTemplates,
  skillTemplates,
  composeRows: table('t_s_compose'),
  petEquipAddRows: table('t_s_petequipadd'),
  petEquipAttrRows: table('t_s_petequipattr'),
  petEquipQualityRows: table('t_s_petequipquality'),
  petEquipStrengthenRows: table('t_s_petequipstrengthen'),
  petEquipSuitRows: table('t_s_petequipsuit'),
  petEquipDropRows: table('t_s_dropitem'),
  petEquipRefreshCost: petEquipConfig.find((row) => row.ConfigName === 'pet_equip_refresh').ConfigValue,
  petEquipPromotionCostId: Number(petEquipConfig.find((row) => row.ConfigName === 'PetEquipChangeCost').ConfigValue),
  petEquipEntryChangeCost: petEquipConfig.find((row) => row.ConfigName === 'PetEquipChangeEntryCost').ConfigValue,
  playerBagCapacity: 100,
  random: () => 0.25,
};

function accountWithSylph() {
  const account = {
    userId: 1,
    grade: 160,
    gameState: {
      gold: 2_000_000,
      petEquipStrengNum: 0,
      sylphs: [],
      inventory: [{ id: 1, templateId: 3061001, pos: 0, bagType: 1, objectId: 0, count: 1 }],
    },
  };
  const activated = activateSylphFromSeal(account, { bagType: 1, pos: 0, count: 1 }, options);
  assert.equal(activated.ok, true);
  return account;
}

function petGearMove(account, request) {
  return movePlayerBagItem(account.gameState.inventory, request, () => 99, {
    petBagCapacity: 100,
    petExists: (petId) => account.gameState.sylphs.some((pet) => pet.petId === petId),
    petTemplateForPet: (petId) => {
      const pet = account.gameState.sylphs.find((entry) => entry.petId === petId);
      return pet && petTemplates.get(pet.templateId);
    },
    templateFor: (templateId) => itemTemplates.get(Number(templateId)),
  });
}

test('seal activation, potential crystals, and selected skill scrolls persist on the Sylph', () => {
  const account = accountWithSylph();
  const petId = account.gameState.sylphs[0].petId;
  account.gameState.inventory.push(
    { id: 2, templateId: 208068, pos: 1, bagType: 1, objectId: 0, count: 1 },
    { id: 3, templateId: 208061, pos: 2, bagType: 1, objectId: 0, count: 12 },
  );

  const potential = applyPetOperation(account, {
    petId, opType: 17, itemPos: 208068, value: 1,
  }, options);
  assert.equal(potential.ok, true);
  assert.equal(account.gameState.sylphs[0].atkpotential, 5);
  assert.equal(account.gameState.inventory.some((item) => item.templateId === 208068), false);

  const learned = applyPetOperation(account, {
    petId, opType: 5, skillId: 705101, itemPos: 2, value: 1, payType: 0,
  }, options);
  assert.equal(learned.ok, true);
  assert.ok(account.gameState.sylphs[0].changeSkills.split(',').includes('705101'));
  assert.equal(account.gameState.inventory.some((item) => item.templateId === 208061), false);
});

test('resolving a duplicate Sylph includes a client tombstone so its duplicate prompt stays closed', () => {
  const account = accountWithSylph();
  const retained = account.gameState.sylphs[0];
  const removedPetId = retained.petId + 1;
  account.gameState.sylphs.push({ ...retained, petId: removedPetId, isFight: false });

  const resolved = applyPetOperation(account, { opType: 16, petIds: [removedPetId] }, options);
  assert.equal(resolved.ok, true);
  assert.deepEqual(resolved.petIds, [removedPetId]);
  assert.deepEqual(account.gameState.sylphs.map((pet) => pet.petId), [retained.petId]);

  const payload = playerPetPayload(account, { ...options, removedPetIds: resolved.petIds });
  assert.equal(payload.op, 0);
  assert.deepEqual(payload.petInfo.filter((pet) => pet.isDel).map((pet) => pet.petId), [removedPetId]);
  assert.deepEqual(payload.petInfo.filter((pet) => !pet.isDel).map((pet) => pet.petId), [retained.petId]);
});

test('all six Sylph gear slots move, strengthen, refine, and return soul crystals on resolve', () => {
  const account = accountWithSylph();
  const petId = account.gameState.sylphs[0].petId;
  const gearTemplateIds = [5010103, 5020103, 5030103, 5040103, 5050103, 5060103];
  account.gameState.inventory.push(...gearTemplateIds.map((templateId, index) => ({
    id: index + 2, templateId, pos: index + 1, bagType: 1, objectId: 0, count: 1,
  })));
  account.gameState.inventory.push(
    { id: 10, templateId: 2127105, pos: 10, bagType: 1, objectId: 0, count: 10 },
    { id: 11, templateId: -910, pos: 11, bagType: 1, objectId: 0, count: 100 },
  );
  for (let slot = 0; slot < 6; slot += 1) {
    const moved = petGearMove(account, {
      beginPos: slot + 1, endPos: slot, beginBagType: 1, endBagType: 28,
      beginObjId: 0, endObjId: petId, count: 1,
    });
    assert.equal(moved.ok, true, `gear type ${slot + 501} fits its Sylph slot`);
    account.gameState.inventory = moved.inventory;
  }
  account.gameState.inventory = gearTemplateIds.map((templateId, slot) => ({
    id: slot + 2, templateId: slot === 0 ? 5010105 : templateId, pos: slot, bagType: 28, objectId: petId, count: 1,
  })).concat(account.gameState.inventory.filter((item) => item.templateId === 2127105 || item.templateId === -910));

  const strengthen = applyPetEquipmentStrengthen(account, {
    petId, bagType: 28, pos: 0, isContinue: false,
  }, options);
  assert.equal(strengthen.ok, true);
  assert.equal(strengthen.strengthenGrade, 1);
  assert.equal(account.gameState.inventory.find((item) => item.pos === 0 && item.bagType === 28).strengthenGrade, 1);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === -910)?.count || 0, 0);

  const refinementPreview = applyPetEquipmentSuccinct(account, {
    petId, bagType: 28, pos: 0, op: 0,
  }, options);
  assert.equal(refinementPreview.ok, true);
  assert.match(refinementPreview.response.masterAttr, /^\d+:\d+:\d+$/);
  assert.match(refinementPreview.response.sonAttr, /^\d+:\d+:\d+(;\d+:\d+:\d+){0,3}$/);
  const stone = account.gameState.inventory.find((item) => item.templateId === 2127105);
  assert.equal(stone.count, 5);

  const refinementCommit = applyPetEquipmentSuccinct(account, {
    petId, bagType: 28, pos: 0, op: 1,
  }, options);
  assert.equal(refinementCommit.ok, true);
  assert.equal(account.gameState.inventory.find((item) => item.pos === 0 && item.bagType === 28).masterAttr,
    refinementPreview.response.masterAttr);

  const removed = petGearMove(account, {
    beginPos: 0, endPos: 0, beginBagType: 28, endBagType: 27,
    beginObjId: petId, endObjId: 0, count: 1,
  });
  assert.equal(removed.ok, true);
  account.gameState.inventory = removed.inventory;
  const resolved = applyPetEquipmentResolve(account, { pos: '0' }, options);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.soulCrystalAdded, 200);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === -910).count, 200);
  const bagUpdate = buildBagUpdate(account.gameState.inventory, [], { templateFor: (id) => itemTemplates.get(Number(id)) });
  assert.equal(bagUpdate.payload.moved.some((entry) => entry.item.templateId === -910), true);
});

test('EX equipment promotion consumes configured materials and updates its template and affix', () => {
  const account = accountWithSylph();
  const petId = account.gameState.sylphs[0].petId;
  account.gameState.inventory = [
    { id: 1, templateId: 5010105, pos: 0, bagType: 28, objectId: petId, count: 1, strengthenGrade: 50 },
    { id: 2, templateId: 2127201, pos: 1, bagType: 1, objectId: 0, count: 10 },
    { id: 3, templateId: -910, pos: 2, bagType: 1, objectId: 0, count: 3000 },
    { id: 4, templateId: 2127299, pos: 3, bagType: 1, objectId: 0, count: 1 },
  ];

  const promoted = applyPetEquipmentSuccinct(account, {
    petId, bagType: 28, pos: 0, op: 3, attrPos: 1001, type: 0,
  }, options);
  assert.equal(promoted.ok, true);
  assert.equal(account.gameState.inventory.find((item) => item.id === 1).templateId, 5010106);
  assert.equal(account.gameState.inventory.find((item) => item.id === 1).entryId, 1001);
  assert.equal(account.gameState.gold, 1_000_000);

  const changed = applyPetEquipmentSuccinct(account, {
    petId, bagType: 28, pos: 0, op: 4, attrPos: 1002,
  }, options);
  assert.equal(changed.ok, true);
  assert.equal(account.gameState.inventory.find((item) => item.id === 1).entryId, 1002);
  assert.equal(account.gameState.inventory.some((item) => item.templateId === 2127299), false);
});
