'use strict';

// Item buffs (SonType 201): description-vs-implementation audit.
// Every implemented effect is proven here against the shipped template
// rows, and every refused effect is proven to stay refused — activating
// a scroll must never be a fake effect.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  activeItemBuffsFor,
  activateItemBuff,
  itemBuffActivationMessage,
  itemBuffExperienceBonus,
  itemBuffFlatStatBonus,
  itemBuffIntellectBonus,
  itemBuffPercentBonuses,
  itemBuffHonorBonusPercent,
  itemBuffPopulationBonusPercent,
  itemBuffGoldStorageBonusPercent,
} = require('./item-buffs');

const configDir = path.resolve(__dirname, '../res/release/config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `release table ${name} exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const itemRows = loadTable('t_s_itemtemplate');
const itemTemplates = new Map(itemRows.map((row) => [Number(row.TemplateId), row]));
const template = (id) => itemTemplates.get(id);

const NOW = 1_800_000_000_000;

function activate(templateId, nowMs = NOW) {
  return activateItemBuff({}, template(templateId), 1, nowMs);
}

test('EXP scrolls and the Intellect potion keep their implemented effects', () => {
  const exp = activate(2013001);
  assert.equal(exp.ok, true, exp.reason);
  assert.equal(exp.buff.propertyType, 2030);
  assert.equal(exp.buff.grade, 50);
  assert.equal(exp.buff.expiresAt - exp.buff.startedAt, 60 * 60_000);
  assert.equal(itemBuffExperienceBonus(1000, { itemBuffs: exp.itemBuffs }, NOW), 500);

  const advExp = activate(2013002);
  assert.equal(advExp.buff.grade, 100);
  assert.equal(itemBuffExperienceBonus(1000, { itemBuffs: advExp.itemBuffs }, NOW), 1000);

  const intellect = activate(2013806);
  assert.equal(intellect.ok, true, intellect.reason);
  assert.equal(intellect.buff.propertyType, 2138);
  assert.equal(itemBuffIntellectBonus({ itemBuffs: intellect.itemBuffs }, NOW), 200);
  assert.equal(itemBuffFlatStatBonus({ itemBuffs: intellect.itemBuffs }, 2138, NOW), 200);
  assert.equal(itemBuffFlatStatBonus({ itemBuffs: intellect.itemBuffs }, 2135, NOW), 0);
});

test('flat core-stat potions activate with the grade from their template row', () => {
  // Lv. 6 Strength +200, Lv. 3 Armor +70, Lv. 4 Charisma +50, Lv. 5 Endurance +140.
  const cases = [
    [2013506, 2135, 200],
    [2013703, 2137, 70],
    [2013904, 2139, 50],
    [2014005, 2140, 140],
  ];
  for (const [templateId, propertyType, grade] of cases) {
    const result = activate(templateId);
    assert.equal(result.ok, true, `${templateId}: ${result.reason}`);
    assert.equal(result.buff.propertyType, propertyType);
    assert.equal(result.buff.grade, grade);
    assert.equal(
      itemBuffFlatStatBonus({ itemBuffs: result.itemBuffs }, propertyType, NOW), grade,
    );
  }
});

test('percent scrolls activate and report their derived-stat bonus', () => {
  // PATK/MATK/PDEF/MDEF/HP/Troop/Crit scrolls: +5% for 30 minutes.
  const cases = [
    [2014101, 'attack', 5],
    [2014201, 'magicAttack', 5],
    [2014301, 'defence', 5],
    [2014401, 'magicDefence', 5],
    [2014501, 'live', 5],
    [2014601, 'conat', 5],
    [2014701, 'forceHit', 5],
  ];
  for (const [templateId, key, grade] of cases) {
    const result = activate(templateId);
    assert.equal(result.ok, true, `${templateId}: ${result.reason}`);
    assert.equal(result.buff.expiresAt - result.buff.startedAt, 30 * 60_000);
    assert.equal(itemBuffPercentBonuses({ itemBuffs: result.itemBuffs }, NOW)[key], grade);
  }
  // Milk teas are the same effects at +10%: they share the percent keys.
  const tea = activate(2011601);
  assert.equal(tea.ok, true, tea.reason);
  assert.equal(itemBuffPercentBonuses({ itemBuffs: tea.itemBuffs }, NOW).attack, 10);
  // The two HP effects stack additively on the same key.
  const pumpkin = activate(2125034);
  assert.equal(pumpkin.ok, true, pumpkin.reason);
  assert.equal(pumpkin.buff.propertyType, 60);
  const both = activateItemBuff(
    { itemBuffs: activate(2014501).itemBuffs }, template(2125034), 1, NOW,
  );
  assert.equal(both.ok, true, both.reason);
  assert.equal(itemBuffPercentBonuses({ itemBuffs: both.itemBuffs }, NOW).live, 15);
});

test("Student's Oatmeal raises the Armor rating (Agility) by 5%", () => {
  const result = activate(2125016);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.buff.propertyType, 2037);
  assert.equal(itemBuffPercentBonuses({ itemBuffs: result.itemBuffs }, NOW).agility, 5);
});

test('Double Honor Scroll activates and doubles Battleground honor', () => {
  const result = activate(2014801);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.buff.propertyType, 2048);
  assert.equal(result.buff.grade, 100);
  assert.equal(itemBuffHonorBonusPercent({ itemBuffs: result.itemBuffs }, NOW), 100);
  assert.equal(itemBuffHonorBonusPercent({}, NOW), 0);
});

test('activation notices name the real effect, not the EXP fallback', () => {
  const at = (propertyType, grade, minutes) => itemBuffActivationMessage({
    propertyType, grade, startedAt: NOW, expiresAt: NOW + minutes * 60_000,
  }, NOW);
  assert.equal(at(2048, 100, 30), 'Honra no Campo de Batalha aumentada em 100% por 30 minutos.');
  assert.equal(at(2030, 100, 60), 'EXP de masmorra aumentada em 100% por 1 hora.');
  assert.equal(at(2138, 200, 60), 'Intelecto aumentado em 200 por 1 hora.');
  assert.equal(at(2041, 5, 30), 'ATQ aumentado em 5% por 30 minutos.');
  assert.equal(at(2045, 5, 30), 'PV aumentado em 5% por 30 minutos.');
  assert.equal(at(2140, 140, 60), 'Resistência aumentada em 140 por 1 hora.');
  assert.equal(at(2005, 25, 1440), 'População máxima aumentada em 25% por 24 horas.');
});

test('capacity scrolls activate with a 24-hour duration', () => {
  const population = activate(2010801);
  assert.equal(population.ok, true, population.reason);
  assert.equal(population.buff.propertyType, 2005);
  assert.equal(population.buff.grade, 25);
  assert.equal(population.buff.expiresAt - population.buff.startedAt, 1440 * 60_000);
  assert.equal(itemBuffPopulationBonusPercent({ itemBuffs: population.itemBuffs }, NOW), 25);

  const gold = activate(2010501);
  assert.equal(gold.ok, true, gold.reason);
  assert.equal(gold.buff.propertyType, 2008);
  assert.equal(itemBuffGoldStorageBonusPercent({ itemBuffs: gold.itemBuffs }, NOW), 25);
});

test('a stronger active buff of the same type blocks a weaker one; expiry clears it', () => {
  const strong = activate(2013003); // Super EXP Scroll, +200%.
  assert.equal(strong.ok, true, strong.reason);
  const weak = activateItemBuff(
    { itemBuffs: strong.itemBuffs }, template(2013001), 1, NOW,
  );
  assert.equal(weak.ok, false);
  assert.equal(weak.reason, 'stronger-item-buff-active');
  const expired = activateItemBuff(
    { itemBuffs: strong.itemBuffs }, template(2013001), 1, NOW + 61 * 60_000,
  );
  assert.equal(expired.ok, true, expired.reason);
  assert.equal(activeItemBuffsFor({ itemBuffs: strong.itemBuffs }, NOW + 61 * 60_000).length, 0);
});

test('effects with no local loop stay refused instead of faking a bonus', () => {
  // Morph cards: TransformId 0 on every card, no client morph packet.
  assert.equal(activate(2012001).reason, 'unsupported-item-effect');
  assert.equal(activate(2012017).reason, 'unsupported-item-effect');
  // All Stat Potion: name says all stats, description says Endurance
  // +200 for 1 hour, data says grade 50/40/30 for 10080 minutes.
  for (const id of [2015101, 2015102, 2015103]) {
    assert.equal(activate(id).reason, 'unsupported-item-effect');
  }
  // Honor Protection Scroll: no honor loss on battlefield defeat exists.
  assert.equal(activate(2014802).reason, 'unsupported-item-effect');
});

test('event set-collection items are not consumed as potions', () => {
  // Xin/Nian/Kuai/Le and the other 212500x rows describe collecting a
  // set, not a timed bonus — but 2125003/2125008 carry Property1 2138,
  // which used to activate them as Intellect potions.
  for (const id of [2125001, 2125002, 2125003, 2125004, 2125005,
    2125006, 2125007, 2125008, 2125009, 2125010]) {
    const result = activate(id);
    assert.equal(result.ok, false, `${id} must not activate`);
    assert.equal(result.reason, 'event-collection-item');
  }
});

test('activation still rejects non-buff items and multi-use requests', () => {
  assert.equal(activateItemBuff({}, template(208001), 1, NOW).reason, 'unsupported-item-effect');
  assert.equal(activateItemBuff({}, template(2013001), 2, NOW).reason, 'item-use-count-invalid');
});
