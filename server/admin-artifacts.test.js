'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  ARTIFACT_TARGET_TEMPLATE_IDS,
  adminArtifactsSummary,
  adminGrantMaxedArtifacts,
  blessingLineCount,
  isMaxedArtifact,
  maxArtifactBlessing,
} = require('./admin-artifacts');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');

function table(name) {
  const filename = fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

function mapTable(name) {
  return new Map(table(name).map((row) => [Number(row.TemplateId), row]));
}

const itemTemplates = mapTable('t_s_itemtemplate');
const propertyRows = table('t_s_petartifactproperty');
const propertyById = new Map(propertyRows.map((row) => [Number(row.ItemId), row]));
const options = {
  itemTemplates,
  petArtifactPropertyRows: propertyRows,
  playerBagCapacity: 470,
};

function account(inventory = []) {
  return {
    userId: 7001,
    grade: 160,
    gameState: { gold: 2000000000, inventory },
  };
}

test('the six targets are the Level 9 four-attribute pet artifacts', () => {
  assert.deepEqual([...ARTIFACT_TARGET_TEMPLATE_IDS], [
    1209044, 1209049, 1209344, 1209349, 1209644, 1209649,
  ]);
  for (const templateId of ARTIFACT_TARGET_TEMPLATE_IDS) {
    const property = propertyById.get(templateId);
    assert.ok(property, `property row for ${templateId}`);
    assert.equal(Number(property.Level), 9, `${templateId} level`);
    assert.equal(blessingLineCount(property), 4, `${templateId} attribute lines`);
  }
  // No other Level 9 pet artifact has four lines.
  const others = propertyRows.filter((row) => Number(row.Level) === 9
    && blessingLineCount(row) === 4
    && !ARTIFACT_TARGET_TEMPLATE_IDS.includes(Number(row.ItemId)));
  assert.deepEqual(others, []);
});

test('summary on an empty account lists all six as missing', () => {
  const summary = adminArtifactsSummary(account(), options);
  assert.deepEqual(summary.missingTargets, [...ARTIFACT_TARGET_TEMPLATE_IDS]);
  assert.equal(summary.maxedCopies, 0);
  assert.equal(summary.totalCopies, 0);
  for (const target of summary.targets) {
    assert.equal(target.level, 9);
    assert.equal(target.attributeCount, 4);
    assert.deepEqual(target.copies, []);
  }
});

test('grant-maxed creates the six artifacts with every blessing at its maximum', () => {
  const current = account();
  const result = adminGrantMaxedArtifacts(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.granted.length, 6);
  assert.equal(result.appraised.length, 0);
  assert.equal(result.alreadyMaxed.length, 0);
  const inventory = current.gameState.inventory;
  assert.equal(inventory.length, 6);
  for (const templateId of ARTIFACT_TARGET_TEMPLATE_IDS) {
    const property = propertyById.get(templateId);
    const entry = inventory.find((item) => item.templateId === templateId);
    assert.ok(entry, `created ${templateId}`);
    assert.equal(entry.bagType, 1);
    assert.equal(entry.objectId, 0);
    assert.equal(entry.count, 1);
    assert.ok(isMaxedArtifact(entry, property), `${templateId} maxed`);
    assert.equal(entry.randomSkill_1, Number(property.MaxAtk));
    assert.equal(entry.randomSkill_2, Number(property.MaxMat));
    assert.equal(entry.randomSkill_3, Number(property.MaxDef));
    assert.equal(entry.randomSkill_4, Number(property.MaxMdf));
    assert.equal(entry.randomSkill_5, Number(property.MaxHp));
    // A Fist Weapon never rolls MATK; a Scepter never rolls ATK.
    const expectedZeros = templateId % 10 === 4 ? ['randomSkill_2'] : ['randomSkill_1'];
    for (const field of expectedZeros) assert.equal(entry[field], 0);
  }
  const summary = adminArtifactsSummary(current, options);
  assert.deepEqual(summary.missingTargets, []);
  assert.equal(summary.maxedCopies, 6);
  assert.equal(summary.totalCopies, 6);
});

test('grant-maxed appraises existing unappraised copies in place and never duplicates', () => {
  const unappraised = {
    id: 11, templateId: 1209644, pos: 41, bagType: 1, objectId: 0,
    count: 1, bind: false, used: false, strengthenGrade: 0,
    randomSkill_1: 0, randomSkill_2: 0, randomSkill_3: 0,
    randomSkill_4: 0, randomSkill_5: 0,
  };
  const duplicate = {
    id: 12, templateId: 1209644, pos: 42, bagType: 1, objectId: 0,
    count: 1, bind: false, used: false, strengthenGrade: 0,
    randomSkill_1: 100, randomSkill_2: 0, randomSkill_3: 100,
    randomSkill_4: 100, randomSkill_5: 100,
  };
  const current = account([unappraised, duplicate]);
  const result = adminGrantMaxedArtifacts(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.granted.length, 5);
  assert.equal(result.appraised.length, 2);
  assert.equal(result.alreadyMaxed.length, 0);
  const inventory = current.gameState.inventory;
  assert.equal(inventory.filter((item) => item.templateId === 1209644).length, 2);
  for (const entry of inventory.filter((item) => item.templateId === 1209644)) {
    assert.ok(isMaxedArtifact(entry, propertyById.get(1209644)));
  }
  // The appraised copies kept their ids and positions.
  assert.deepEqual(
    inventory.filter((item) => item.templateId === 1209644)
      .map((item) => [item.id, item.pos]).sort(),
    [[11, 41], [12, 42]],
  );
});

test('grant-maxed is idempotent: a second call changes nothing', () => {
  const current = account();
  const first = adminGrantMaxedArtifacts(current, options);
  assert.equal(first.ok, true);
  const snapshot = JSON.stringify(current.gameState.inventory);
  const second = adminGrantMaxedArtifacts(current, options);
  assert.equal(second.ok, true);
  assert.equal(second.granted.length, 0);
  assert.equal(second.appraised.length, 0);
  assert.equal(second.alreadyMaxed.length, 6);
  assert.equal(JSON.stringify(current.gameState.inventory), snapshot);
});

test('grant-maxed fails cleanly on a full bag without touching anything', () => {
  const full = Array.from({ length: 470 }, (_, index) => ({
    id: index + 1, templateId: 2000000 + index, pos: index,
    bagType: 1, objectId: 0, count: 1,
  }));
  const current = account(full);
  const before = JSON.stringify(current.gameState.inventory);
  const result = adminGrantMaxedArtifacts(current, options);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'artifact-bag-full');
  assert.equal(JSON.stringify(current.gameState.inventory), before);
});

test('maxArtifactBlessing returns the property maxima, zeros included', () => {
  const blessing = maxArtifactBlessing(propertyById.get(1209044));
  assert.deepEqual(blessing, {
    randomSkill_1: 500,
    randomSkill_2: 0,
    randomSkill_3: 500,
    randomSkill_4: 500,
    randomSkill_5: 500,
  });
  const scepter = maxArtifactBlessing(propertyById.get(1209649));
  assert.deepEqual(scepter, {
    randomSkill_1: 0,
    randomSkill_2: 500,
    randomSkill_3: 500,
    randomSkill_4: 500,
    randomSkill_5: 500,
  });
});
