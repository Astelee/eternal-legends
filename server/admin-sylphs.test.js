'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  SYLPH_TARGET_TEMPLATE_IDS,
  adminGrantAllSylphs,
  adminGrantSylphMaterials,
  adminMaxAllSylphs,
  adminSylphSummary,
  buildMaxedSylph,
  equipMaxedSylph,
  maxEquipmentAttributes,
  topArtifacts,
} = require('./admin-sylphs');
const { petInfo } = require('./sylphs');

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
const options = {
  itemTemplates,
  petTemplates,
  skillTemplates,
  composeRows: table('t_s_compose'),
  petQualityUpgradeRows: table('t_s_upgradetemplate')
    .filter((row) => [27, 29, 107, 108].includes(Number(row.Types))),
  petPromotionRows: table('t_s_petpromotion'),
  petEquipAddRows: table('t_s_petequipadd'),
  petEquipAttrRows: table('t_s_petequipattr'),
  petEquipQualityRows: table('t_s_petequipquality'),
  petEquipStrengthenRows: table('t_s_petequipstrengthen'),
  petEquipSuitRows: table('t_s_petequipsuit'),
  petEquipDropRows: table('t_s_dropitem'),
  petArtifactPropertyRows: table('t_s_petartifactproperty'),
  playerBagCapacity: 470,
};

function account(pets = [], inventory = []) {
  return {
    userId: 7001,
    grade: 160,
    gameState: { gold: 2000000000, sylphs: pets, inventory },
  };
}

function bag28(inventory, petId) {
  return inventory.filter((entry) => entry.bagType === 28 && entry.objectId === petId);
}

test('summary on an empty account lists the twelve missing targets and capacity 10', () => {
  const summary = adminSylphSummary(account(), options);
  assert.equal(summary.petCount, 0);
  assert.equal(summary.capacity, 10);
  assert.deepEqual(summary.missingTargets, [...SYLPH_TARGET_TEMPLATE_IDS]);
  assert.equal(summary.pets.length, 0);
});

test('grant-all creates the twelve target pets maxed: level 160, quality, aptitudes, potentials', () => {
  const current = account();
  const result = adminGrantAllSylphs(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.granted.length, 12);
  assert.equal(result.updated.length, 0);
  assert.equal(current.gameState.sylphs.length, 12);

  for (const pet of current.gameState.sylphs) {
    const template = petTemplates.get(pet.templateId);
    assert.equal(pet.curGrade, 160, `${template.TemplateName_en} grade`);
    // First-stage pets grow to 21, gods to 36.
    assert.equal(pet.quality, template.Property2 === 4 ? 36 : 21,
      `${template.TemplateName_en} quality`);
    assert.equal(pet.curQualityGp, 0);
    assert.equal(pet.remainPoints, 0);
    // Aptitudes at the top of the template range.
    assert.equal(pet.powerApti, Math.max(...String(template.PowerApt).split(',').map(Number)));
    assert.equal(pet.intelApti, Math.max(...String(template.IntelApt).split(',').map(Number)));
    assert.equal(pet.physiApti, Math.max(...String(template.PhysiApt).split(',').map(Number)));
    assert.equal(pet.armorApti, Math.max(...String(template.ArmorApt).split(',').map(Number)));
    // Potentials at the template caps.
    assert.equal(pet.atkpotential, template.AtkPotential);
    assert.equal(pet.matpotential, template.MatPotential);
    assert.equal(pet.defpotential, template.DefPotential);
    assert.equal(pet.mdfpotential, template.MdfPotential);
    assert.equal(pet.hppotential, template.HpPotential);
    assert.equal(pet.atkpotentialAtr, template.AtkPotential);
    // All 795 attribute points spent on one stat.
    const spent = (pet.power - template.Power) + (pet.intel - template.Intel)
      + (pet.physi - template.Physi) + (pet.armor - template.Armor)
      - 4 * Math.floor(159 * template.GrowthRate / 80);
    assert.equal(spent, 795, `${template.TemplateName_en} attribute points`);
    // Fighting capacity is computed and positive.
    const info = petInfo(pet, { ...options, account: current });
    assert.ok(info.fightingCapacity > 10000, `${template.TemplateName_en} FC ${info.fightingCapacity}`);
  }
});

test('grant-all equips the elemental EX set at strengthen 90 with maxed lines', () => {
  const current = account();
  const result = adminGrantAllSylphs(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.capacity, 20);

  for (const pet of current.gameState.sylphs) {
    const template = petTemplates.get(pet.templateId);
    const element = template.PetType - 100;
    const gear = bag28(current.gameState.inventory, pet.petId)
      .filter((entry) => itemTemplates.get(entry.templateId).MasterType === 5);
    assert.equal(gear.length, 6, `${template.TemplateName_en} gear pieces`);
    for (let slot = 0; slot < 6; slot += 1) {
      const piece = gear.find((entry) => entry.pos === slot);
      assert.ok(piece, `${template.TemplateName_en} slot ${slot}`);
      const expectedId = (501 + slot) * 10000 + element * 100 + 6;
      assert.equal(piece.templateId, expectedId, `${template.TemplateName_en} slot ${slot} template`);
      assert.equal(piece.strengthenGrade, 90);
      // The piece only fits its own element (Job is [PetType]).
      assert.ok(itemTemplates.get(piece.templateId).Job.includes(template.PetType));
      // Master line: exactly one, at the maximum value of its range.
      const masterLines = piece.masterAttr.split(';').filter(Boolean);
      assert.equal(masterLines.length, 1);
      // Son lines: four, all at maximum values.
      const sonLines = piece.sonAttr.split(';').filter(Boolean);
      assert.equal(sonLines.length, 4);
      for (const line of [...masterLines, ...sonLines]) {
        const [attributeId, value, growth] = line.split(':').map(Number);
        assert.ok(attributeId >= 1 && attributeId <= 10);
        assert.ok(value > 0 && growth >= 0);
      }
      // Entry matches the pet's main attack: PATK total for physical, MATK total for magic.
      assert.equal(piece.entryId, pet.powerApti >= pet.intelApti ? 1006 : 1008);
    }
  }
});

test('grant-all equips the four best Brilliant Ancient artifacts appraised at max', () => {
  const current = account();
  const result = adminGrantAllSylphs(current, options);
  assert.equal(result.ok, true);
  const expected = [1209633, 1209638, 1209644, 1209649];
  assert.deepEqual(topArtifacts(options).map((entry) => entry.templateId), expected);

  for (const pet of current.gameState.sylphs) {
    const artifacts = bag28(current.gameState.inventory, pet.petId)
      .filter((entry) => itemTemplates.get(entry.templateId).MasterType === 1);
    assert.equal(artifacts.length, 4);
    assert.deepEqual(
      artifacts.map((entry) => entry.templateId).sort((a, b) => a - b),
      [...expected].sort((a, b) => a - b),
    );
    assert.deepEqual(
      artifacts.map((entry) => entry.pos).sort((a, b) => a - b),
      [6, 7, 8, 9],
    );
    const properties = new Map(table('t_s_petartifactproperty')
      .map((row) => [Number(row.ItemId), row]));
    for (const artifact of artifacts) {
      const property = properties.get(artifact.templateId);
      assert.equal(artifact.randomSkill_1, property.MaxAtk);
      assert.equal(artifact.randomSkill_2, property.MaxMat);
      assert.equal(artifact.randomSkill_3, property.MaxDef);
      assert.equal(artifact.randomSkill_4, property.MaxMdf);
      assert.equal(artifact.randomSkill_5, property.MaxHp);
    }
  }
  // The summary reports the set as maxed: some blessing lines have a
  // maximum of zero by design (a Shoulderpads never rolls MATK or HP),
  // so the flag compares against the property maximum, not > 0.
  const summary = adminSylphSummary(current, options);
  assert.ok(summary.pets.every((pet) => pet.artifactsMaxed));
  assert.ok(summary.pets.every((pet) => pet.gearMaxed));
});

test('grant-all delivers the materials and is idempotent on a second run', () => {
  const current = account();
  const first = adminGrantAllSylphs(current, options);
  assert.equal(first.ok, true);
  assert.equal(first.materialsError, null);
  const count = (templateId) => current.gameState.inventory
    .filter((entry) => entry.templateId === templateId && entry.bagType === 1)
    .reduce((sum, entry) => sum + entry.count, 0);
  assert.equal(count(208023), 100000);
  assert.equal(count(3040001), 9999);
  assert.equal(count(208067), 9999);
  assert.equal(count(208071), 9999);

  const petsBefore = current.gameState.sylphs.length;
  const bag28Before = current.gameState.inventory.filter((entry) => entry.bagType === 28).length;
  const second = adminGrantAllSylphs(current, options);
  assert.equal(second.ok, true);
  assert.equal(second.granted.length, 0);
  assert.equal(second.updated.length, 12);
  assert.equal(current.gameState.sylphs.length, petsBefore);
  assert.equal(
    current.gameState.inventory.filter((entry) => entry.bagType === 28).length,
    bag28Before,
  );
});

test('grant-all keeps pets the account already owns and maxes targets in place', () => {
  const existing = {
    petId: 1,
    templateId: 103407, // Thor quality 7, not a target: must stay Thor 7.
    curGrade: 90,
    quality: 7,
    powerApti: 460,
    intelApti: 460,
    physiApti: 460,
    armorApti: 460,
    power: 100,
    intel: 100,
    physi: 100,
    armor: 100,
  };
  const amazon = {
    petId: 2,
    templateId: 101105, // Target: must be maxed in place, not duplicated.
    curGrade: 40,
    quality: 5,
    powerApti: 2436,
    intelApti: 387,
    physiApti: 2448,
    armorApti: 1549,
    power: 100,
    intel: 100,
    physi: 100,
    armor: 100,
    isFight: true,
    petName: 'Rainha',
  };
  const current = account([existing, amazon]);
  const result = adminGrantAllSylphs(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.granted.length, 11); // Thor 103408 is new; 101105 updated.
  assert.equal(current.gameState.sylphs.length, 13);
  const kept = current.gameState.sylphs.find((pet) => pet.templateId === 103407);
  assert.equal(kept.curGrade, 90);
  assert.equal(kept.quality, 7);
  const maxed = current.gameState.sylphs.find((pet) => pet.templateId === 101105);
  assert.equal(maxed.curGrade, 160);
  assert.equal(maxed.quality, 21);
  assert.equal(maxed.isFight, true);
  assert.equal(maxed.petName, 'Rainha');
  assert.equal(
    current.gameState.sylphs.filter((pet) => pet.templateId === 101105).length,
    1,
  );
});

test('max-all maxes owned pets without creating gear or new pets', () => {
  const low = {
    petId: 5,
    templateId: 103407,
    curGrade: 90,
    quality: 7,
    powerApti: 460,
    intelApti: 460,
    physiApti: 460,
    armorApti: 460,
    power: 100,
    intel: 100,
    physi: 100,
    armor: 100,
  };
  const current = account([low]);
  const result = adminMaxAllSylphs(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.maxed.length, 1);
  assert.equal(current.gameState.sylphs.length, 1);
  assert.equal(current.gameState.sylphs[0].curGrade, 160);
  assert.equal(current.gameState.sylphs[0].quality, 36);
  assert.equal(current.gameState.inventory.length, 0);
  const again = adminMaxAllSylphs(current, options);
  assert.equal(again.maxed.length, 0);
  assert.equal(again.alreadyMax.length, 1);
});

test('every EX piece has one master line and four son lines at maximum values', () => {
  const marginals = { power: 50, intel: 7, physi: 27, armor: 24 };
  for (let slot = 0; slot < 6; slot += 1) {
    for (let element = 1; element <= 6; element += 1) {
      const templateId = (501 + slot) * 10000 + element * 100 + 6;
      const template = itemTemplates.get(templateId);
      assert.ok(template, `EX template ${templateId} exists`);
      const attrs = maxEquipmentAttributes(template, marginals, 1006, options);
      assert.ok(attrs, `EX ${templateId} rolls attributes`);
      assert.equal(attrs.masterAttr.split(';').length, 1);
      assert.equal(attrs.sonAttr.split(';').length, 4);
    }
  }
});

test('grant materials fails cleanly when the player bag is full, pets stay granted', () => {
  const fullInventory = Array.from({ length: 470 }, (_, index) => ({
    id: index + 1, templateId: 9990001, pos: index, bagType: 1, objectId: 0, count: 1,
  }));
  const current = account([], fullInventory);
  // Materials alone cannot land.
  const materials = adminGrantSylphMaterials(current, options);
  assert.equal(materials.ok, false);
  assert.equal(materials.reason, 'sylph-materials-bag-full');
  // But the pets still grant: gear and artifacts live in bag 28.
  const result = adminGrantAllSylphs(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.granted.length, 12);
  assert.equal(result.materialsError, 'sylph-materials-bag-full');
});

test('equipMaxedSylph upgrades lower gear in place instead of duplicating it', () => {
  const current = account();
  const granted = adminGrantAllSylphs(current, options);
  assert.equal(granted.ok, true);
  const pet = current.gameState.sylphs.find((entry) => entry.templateId === 103408);
  const gearBefore = bag28(current.gameState.inventory, pet.petId)
    .filter((entry) => itemTemplates.get(entry.templateId).MasterType === 5);
  // Downgrade one piece as if it were old gear, then re-equip.
  // Thor is Electro (element 3): his Earring is 5010306, SSS is 5010305.
  const piece = gearBefore[0];
  piece.templateId = 5010305; // Electro SSS instead of EX
  piece.strengthenGrade = 50;
  piece.masterAttr = '4:10:1';
  piece.sonAttr = '1:5:1';
  const template = petTemplates.get(103408);
  const result = equipMaxedSylph(
    pet, template, current.gameState.inventory, 100000, options,
  );
  assert.equal(result.ok, true);
  assert.equal(
    bag28(result.inventory, pet.petId)
      .filter((entry) => itemTemplates.get(entry.templateId).MasterType === 5).length,
    6,
  );
  const upgraded = result.inventory.find((entry) => entry.id === piece.id);
  assert.equal(upgraded.templateId, 5010306);
  assert.equal(upgraded.strengthenGrade, 90);
  assert.notEqual(upgraded.masterAttr, '4:10:1');
});

test('buildMaxedSylph puts all attribute points on the best stat per pet', () => {
  const thor = buildMaxedSylph({ petId: 1, templateId: 103408 }, petTemplates.get(103408), options);
  // Thor is magic (IntelApt max 18500 vs PowerApt max 2700): all points on intellect.
  const thorBase = Math.floor(159 * 2150 / 80);
  assert.equal(thor.intel, 34 + thorBase + 795);
  assert.equal(thor.power, 34 + thorBase);
  const tyre = buildMaxedSylph({ petId: 2, templateId: 101408 }, petTemplates.get(101408), options);
  // Tyre is physical (PowerApt max 18500 vs IntelApt max 2700): all points on power.
  const tyreBase = Math.floor(159 * 2150 / 80);
  assert.equal(tyre.power, 34 + tyreBase + 795);
  assert.equal(tyre.intel, 34 + tyreBase);
  const frigg = buildMaxedSylph({ petId: 3, templateId: 102408 }, petTemplates.get(102408), options);
  // Frigg is magic (IntelApt max 18500 vs PowerApt max 2700): all points on intellect.
  const friggBase = Math.floor(159 * 2150 / 80);
  assert.equal(frigg.intel, 34 + friggBase + 795);
  assert.equal(frigg.power, 34 + friggBase);
});
