'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  adminMaxoutSummary,
  adminMaxoutApply,
  guardianCaps,
  relicMaxGrade,
} = require('./admin-maxout');

const REPO_ROOT = path.join(__dirname, '..');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

// Resolve through the 4.2.1.0 release-config map — the map the live
// server loads for the active client — so the test reads exactly the
// tables the live server loads (guardians to level 400 / star 6, not
// the older 4.1 limits). Mapped paths are repo-relative (under
// res/release/config/ or artifacts/), so they resolve from the repo
// root; the fallback covers tables with no map entry.
function table(name) {
  const map = JSON.parse(fs.readFileSync(
    path.join(DATA_DIR, 'release-config-map-4.2.1.0.json'), 'utf8',
  ));
  const mapped = map[`res/release/config/${name}.json`];
  let filename = mapped ? path.join(REPO_ROOT, mapped) : null;
  if (!filename || !fs.existsSync(filename)) {
    const found = fs.readdirSync(CONFIG_DIR)
      .find((entry) => entry === `${name}.json`
        || (entry.startsWith(`${name}-`) && entry.endsWith('.json')));
    filename = found ? path.join(CONFIG_DIR, found) : null;
  }
  if (!filename) throw new Error(`Missing bundled release config table: ${name}`);
  const data = JSON.parse(fs.readFileSync(filename, 'utf8'));
  return data[name];
}

const templates = table('t_s_combatguardiantemplate');
const upgradeRows = table('t_s_combatguardianupgrade');
const starRows = table('t_s_combatguardianstar');
const attributeRows = table('t_s_attribute');
const equipRows = table('t_s_originrelic_equip');
const upRows = table('t_s_originrelic_up');
const growthRows = table('t_s_originrelic_attr');
const codexRows = table('t_s_originrelic_codex');
const subAttrRows = table('t_s_originrelic_subattr');
const subRandomRows = table('t_s_originrelic_subrandom');
const suitRows = table('t_s_originrelic_suit');

const originRelicTables = {
  equipRows, upRows, growthRows, codexRows, subAttrRows, subRandomRows, suitRows,
  attributeRows,
};

const options = {
  templates, upgradeRows, starRows, attributeRows, originRelicTables,
};

const USER_ID = 7002;

// Dex's shape on Jan 2: all seven guardians at level 25, star 0; six
// relics equipped (the Codex 1 set), grades below the max; one spare
// Codex 2 relic sitting in the bag (not equipped).
function account() {
  return {
    userId: USER_ID,
    userName: 'Dex',
    grade: 160,
    gameState: {
      gold: 979732000,
      combatGuardians: [1, 2, 3, 4, 5, 6, 7].map((templateId) => ({ templateId, level: 25, star: 0 })),
      originRelic: {
        equip: [
          ...[1210001, 1210002, 1210003, 1210004, 1210005, 1210006].map((templateId, index) => ({
            id: index + 1,
            templateId,
            pos: index + 1,
            equipPos: index + 1,
            codexPos: 0,
            codexType: 1,
            grade: index,
            subAttr: [],
            isLocked: false,
            isExist: true,
          })),
          {
            id: 7, templateId: 1210011, pos: 7, equipPos: 0, codexPos: 0,
            codexType: 2, grade: 3, subAttr: [], isLocked: false, isExist: true,
          },
        ],
        buyBagCount: 0,
      },
    },
  };
}

test('guardian maxima come from the loaded 4.2 tables: level 400, star 6', () => {
  for (const template of templates) {
    const caps = guardianCaps(Number(template.TemplateId), templates, upgradeRows, starRows);
    assert.equal(caps.maxLevel, 400, `guardian ${template.TemplateId} max level`);
    assert.equal(caps.maxStar, 6, `guardian ${template.TemplateId} max star`);
  }
  // The upgrade table's level-26 row for Chama Abrasadora matches the
  // Jan 2 screenshot exactly (RES +40 -> 43, RES Fogo +801 -> 854,
  // 50 Elemental Remnants + 50 Origin Fire + 635,000 gold).
  const row = upgradeRows.find((entry) => Number(entry.GuardianID) === 1
    && Number(entry.Level) === 26 && Number(entry.StarLevel) === 0);
  assert.ok(row, 'level-26 upgrade row exists');
  assert.equal(row.Attribute, '20,43|14,854');
  assert.equal(row.Consume, '2300001,50|2300101,50|-100,635000');
});

test('relic maximum grade is 20 (UpType 1, every row Rate 100)', () => {
  for (const template of equipRows) {
    assert.equal(relicMaxGrade(template, upRows), 20, `relic ${template.TemplateId} max grade`);
  }
  assert.ok(upRows.length > 0);
  assert.ok(upRows.every((row) => Number(row.Rate) === 100));
});

test('summary reports the current state and the would-be real cost', () => {
  const summary = adminMaxoutSummary(account(), options);
  assert.equal(summary.guardianCount, 7);
  assert.equal(summary.guardianMaxedCount, 0);
  assert.equal(summary.relicCount, 6);
  assert.equal(summary.relicMaxedCount, 0);
  assert.equal(summary.bagRelicCount, 1);
  assert.equal(summary.bagRelicMaxedCount, 0);
  assert.equal(summary.isMaxed, false);
  // Guardian at 25/0 is not maxed; the real upgrade path costs gold
  // (levels 26-400 + stars 1-6) and materials.
  const flame = summary.guardians.find((guardian) => guardian.templateId === 1);
  assert.equal(flame.name, 'Chama Abrasadora');
  assert.equal(flame.level, 25);
  assert.equal(flame.star, 0);
  assert.equal(flame.maxLevel, 400);
  assert.equal(flame.maxStar, 6);
  assert.ok(flame.realCost.gold > 0);
  assert.ok(flame.realCost.materials[2300001] > 0);
  // The full guardian bill (all seven, 25/0 -> 400/6) exceeds the
  // 2,147,383,647 SAFE currency cap, which is why the endpoint sets
  // the state directly instead of paying it.
  assert.ok(summary.guardianRealCost.gold > 2147383647);
  const earring = summary.relics.find((relic) => relic.templateId === 1210001);
  assert.equal(earring.name, 'Restos Sagrados do Submundo - Brincos');
  assert.equal(earring.grade, 0);
  assert.equal(earring.maxGrade, 20);
  assert.ok(earring.realCost.gold > 0);
});

test('apply maxes every guardian to 400/6 and every equipped relic to grade 20', () => {
  const target = account();
  const goldBefore = target.gameState.gold;
  const result = adminMaxoutApply(target, options);
  assert.equal(result.ok, true);
  assert.equal(result.guardians.maxed.length, 7);
  assert.equal(result.guardians.alreadyMax.length, 0);
  assert.equal(result.relics.maxed.length, 6);
  assert.equal(result.relics.alreadyMax.length, 0);
  assert.equal(result.bagRelics.maxed.length, 1);
  assert.equal(result.bagRelics.alreadyMax.length, 0);
  assert.equal(result.isMaxed, true);
  // State is set directly: nothing is consumed.
  assert.equal(target.gameState.gold, goldBefore);
  assert.deepEqual(
    target.gameState.combatGuardians.map((guardian) => [guardian.templateId, guardian.level, guardian.star]),
    [[1, 400, 6], [2, 400, 6], [3, 400, 6], [4, 400, 6], [5, 400, 6], [6, 400, 6], [7, 400, 6]],
  );
  for (const entry of target.gameState.originRelic.equip) {
    assert.equal(entry.grade, 20, `relic ${entry.templateId} grade`);
  }
  const equipped = target.gameState.originRelic.equip.filter((entry) => entry.equipPos > 0);
  assert.equal(equipped.length, 6, 'six relics stay equipped');
  const bagged = target.gameState.originRelic.equip.filter((entry) => entry.equipPos <= 0);
  assert.equal(bagged.length, 1, 'the spare relic stays in the bag');
  assert.equal(bagged[0].templateId, 1210011);
  // A second apply changes nothing.
  const again = adminMaxoutApply(target, options);
  assert.equal(again.ok, true);
  assert.equal(again.guardians.maxed.length, 0);
  assert.equal(again.guardians.alreadyMax.length, 7);
  assert.equal(again.relics.maxed.length, 0);
  assert.equal(again.relics.alreadyMax.length, 6);
  assert.equal(again.bagRelics.maxed.length, 0);
  assert.equal(again.bagRelics.alreadyMax.length, 1);
  const summary = adminMaxoutSummary(target, options);
  assert.equal(summary.isMaxed, true);
  assert.equal(summary.guardianMaxedCount, 7);
  assert.equal(summary.relicMaxedCount, 6);
  assert.equal(summary.bagRelicMaxedCount, 1);
});

test('summary flags the Codex 1 set when the account owns no relic', () => {
  const bare = account();
  bare.gameState.originRelic = { equip: [], buyBagCount: 0 };
  const summary = adminMaxoutSummary(bare, options);
  assert.equal(summary.relicCount, 0);
  assert.equal(summary.bagRelicCount, 0);
  assert.deepEqual(
    summary.wouldGrantRelicSet.map((relic) => relic.templateId),
    [1210001, 1210002, 1210003, 1210004, 1210005, 1210006],
  );
  assert.equal(summary.wouldGrantRelicSet[0].name, 'Restos Sagrados do Submundo - Brincos');
});

test('apply grants, equips and maxes the Codex 1 set when the account has no relic', () => {
  const bare = account();
  bare.gameState.originRelic = { equip: [], buyBagCount: 0 };
  const result = adminMaxoutApply(bare, options);
  assert.equal(result.ok, true);
  assert.equal(result.relics.granted.length, 6);
  assert.equal(result.relics.maxed.length, 6);
  assert.equal(result.relics.alreadyMax.length, 0);
  assert.equal(result.guardians.maxed.length, 7);
  assert.equal(result.isMaxed, true);
  const equipped = bare.gameState.originRelic.equip;
  assert.equal(equipped.length, 6);
  for (const entry of equipped) {
    assert.equal(entry.grade, 20, `relic ${entry.templateId} grade`);
    assert.ok(entry.equipPos >= 1 && entry.equipPos <= 6, 'equipped');
    assert.equal(entry.templateId, 1210000 + entry.equipPos, 'one template per part');
    assert.ok(entry.subAttr.length > 0, 'sub-attributes rolled');
  }
  const summary = adminMaxoutSummary(bare, options);
  assert.equal(summary.relicCount, 6);
  assert.equal(summary.relicMaxedCount, 6);
  assert.equal(summary.wouldGrantRelicSet.length, 0);
});

test('apply keeps relic sub-attributes, locks and codex positions', () => {
  const target = account();
  target.gameState.originRelic.equip[0].subAttr = [101, 202];
  target.gameState.originRelic.equip[0].isLocked = true;
  target.gameState.originRelic.equip[0].codexPos = 3;
  const result = adminMaxoutApply(target, options);
  assert.equal(result.ok, true);
  const kept = target.gameState.originRelic.equip[0];
  assert.deepEqual(kept.subAttr, [101, 202]);
  assert.equal(kept.isLocked, true);
  assert.equal(kept.codexPos, 3);
  assert.equal(kept.grade, 20);
});
