'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  adminGuardSummary,
  adminMaxAllGuards,
  maxEquipLevel,
  maxGuardData,
  maxHandbookLevels,
  maxSkillIds,
  maxStageProfile,
  maxStarLevel,
  maxTalentLevel,
} = require('./admin-guards');
const {
  guardMasterySnapshot,
  performGuardMasteryOperation,
} = require('./guard-mastery');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

function configMap() {
  const filename = fs.readdirSync(DATA_DIR)
    .find((entry) => entry.startsWith('release-config-map-') && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
}

function table(name) {
  const map = configMap();
  const mapped = map[`res/release/config/${name}.json`];
  const filename = mapped ? path.basename(mapped)
    : fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

const templates = table('t_s_guardtemplate');
const qualityRows = table('t_s_guardquailty');
const equipRows = table('t_s_guardequiptemplate');
const equipStrengthenRows = table('t_s_guardequipstrengthen');
const starRows = table('t_s_guardstar');
const talentRows = table('t_s_guardtalent');
const skillRows = table('t_s_guardskill');
const handbookRows = table('t_s_guardhandbook');
const skillTemplates = new Map(table('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));
const itemTemplates = new Map(table('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));

// Dex-like hero attributes: the guard star resonance is a percentage of
// these, so the computed fighting is a large real number (like the
// 13,299,688 the live Mage shows), not 0.
const playerProperties = {
  totalPower: 120000,
  totalAgility: 150000,
  totalIntellect: 90000,
  totalPhysique: 110000,
  totalPhyAttack: 316583,
  totalMagicAttack: 210000,
  totalPhyDefence: 148931,
  totalMagicDefence: 132000,
  totalLive: 2500000,
  totalConatArmy: 50000,
  totalForceHit: 80000,
  totalParry: 60000,
  fireResi: 12000,
  waterResi: 12000,
  windResi: 12000,
  electResi: 12000,
  darkResi: 12000,
  lightResi: 12000,
  reduceResi: 5000,
};

function options(overrides = {}) {
  return {
    templates,
    qualityRows,
    equipRows,
    equipStrengthenRows,
    starRows,
    talentRows,
    skillRows,
    handbookRows,
    skillTemplates,
    skillBuffRows: [],
    playerProperties,
    rareWeaponCapacities: {},
    playerOtherAddProperties: {},
    secondSkillCost: 200,
    itemTemplates,
    ...overrides,
  };
}

const USER_ID = 7003;

function guardEntry(guardId, overrides = {}) {
  return {
    guardId,
    guardName: overrides.guardName || '',
    guardStar: overrides.guardStar ?? 0,
    guardStage: overrides.guardStage ?? 0,
    skills: overrides.skills || '',
    firstKey: overrides.firstKey ?? '',
    isActiveSecond: overrides.isActiveSecond ?? false,
    skillIndex: overrides.skillIndex ?? 0,
    secondKey: overrides.secondKey || '',
    illustrationStar: overrides.illustrationStar ?? 0,
    fighting: 0,
    isFight: overrides.isFight ?? false,
    talentLv: overrides.talentLv ?? 0,
    illustrationStage: overrides.illustrationStage ?? 0,
    illustrationTalentLv: overrides.illustrationTalentLv ?? 0,
    isFollowing: overrides.isFollowing ?? false,
    equipInfos: overrides.equipInfos || [],
  };
}

function equipInfo(equipId, equipLv, equipType) {
  return { equipId, equipLv, equipType };
}

// Dex-like account: the Mage (guard 4, renamed MagaDex, equipped in
// battle) is part-way maxed; the Knight (guard 1) is barely started;
// the other five guards are not activated yet.
function dexLikeAccount() {
  return {
    userId: USER_ID,
    grade: 160,
    job: 2,
    gameState: {
      gold: 1878000000,
      guardMasteryGuards: [
        guardEntry(4, {
          guardName: 'MagaDex',
          guardStar: 5,
          guardStage: 2,
          skills: '10040101,10040201',
          firstKey: '10040100',
          isActiveSecond: true,
          secondKey: '10040100',
          talentLv: 15,
          illustrationStar: 2,
          illustrationStage: 1,
          illustrationTalentLv: 2,
          isFight: true,
          isFollowing: true,
          equipInfos: [30601, 30602, 30603, 30604, 30605, 30606, 30607, 30608]
            .map((id, index) => equipInfo(id, 10 + index, [7, 5, 3, 1, 8, 6, 4, 2][index])),
        }),
        guardEntry(1, {
          guardStar: 3,
          guardStage: 1,
          skills: '10010101',
          firstKey: '10010100',
          talentLv: 5,
          illustrationStar: 1,
          equipInfos: [10301, 10302, 10303, 10304, 10305, 10306, 10307, 10308]
            .map((id, index) => equipInfo(id, 5, [7, 5, 3, 1, 8, 6, 4, 2][index])),
        }),
      ],
    },
  };
}

test('real data: every guard maxes at star 5, stage 4, talent 30, handbook 6/4/6', () => {
  for (let guardId = 1; guardId <= 7; guardId += 1) {
    assert.equal(maxStarLevel(guardId, options()), 5, `guard ${guardId} star`);
    assert.equal(maxStageProfile(guardId, options()), 4, `guard ${guardId} stage`);
    assert.equal(maxTalentLevel(guardId, options()), 30, `guard ${guardId} talent`);
    assert.deepEqual(maxHandbookLevels(guardId, options()), { 1: 6, 2: 4, 3: 6 },
      `guard ${guardId} handbook`);
    const skills = maxSkillIds(guardId, options());
    assert.equal(skills.length, 11, `guard ${guardId} skill families`);
    // Families 01-06 at rank 10, families 07-11 at rank 1.
    assert.deepEqual(skills.map((skillId) => skillId % 100),
      [10, 10, 10, 10, 10, 10, 1, 1, 1, 1, 1], `guard ${guardId} skill ranks`);
    assert.ok(skills.every((skillId) => Math.floor(skillId / 10000) % 10 === guardId),
      `guard ${guardId} skill ids`);
  }
  const data = maxGuardData(options());
  assert.equal(data.size, 7);
  // Profile-4 equipment is EquipProfile 6, LimitLv 80, and the
  // strengthen table reaches 80 for that profile.
  for (let guardId = 1; guardId <= 7; guardId += 1) {
    const equips = data.get(guardId).equips;
    assert.equal(equips.length, 8, `guard ${guardId} equips`);
    assert.ok(equips.every((equip) => equip.equipLv === 80), `guard ${guardId} equip levels`);
    assert.deepEqual(equips.map((equip) => equip.equipType).sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6, 7, 8], `guard ${guardId} equip types`);
  }
  assert.equal(maxEquipLevel({ LimitLv: 80, EquipProfile: 6 }, options()), 80);
});

test('summary reports the Dex-like state: 2 activated, 0 maxed, Mage fighting > 0', () => {
  const summary = adminGuardSummary(dexLikeAccount(), options());
  assert.equal(summary.totalGuards, 7);
  assert.equal(summary.activatedGuards, 2);
  assert.equal(summary.maxedGuards, 0);
  // The summary lists all 7 guard templates, not just the activated
  // ones — the five not yet activated show up as unmaxed stubs.
  assert.equal(summary.guards.length, 7);
  assert.deepEqual(summary.guards.map((guard) => guard.guardId), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(summary.guards[1].guardName, '');
  assert.equal(summary.guards[1].isMaxed, false);
  assert.equal(summary.guards[1].fighting, 0);
  assert.equal(summary.starMax, 5);
  assert.equal(summary.stageMax, 4);
  assert.equal(summary.talentMax, 30);
  assert.deepEqual(summary.handbookMax, { 1: 6, 2: 4, 3: 6 });
  const mage = summary.guards.find((guard) => guard.guardId === 4);
  assert.equal(mage.guardName, 'MagaDex');
  assert.equal(mage.isFight, true);
  assert.equal(mage.guardStar, 5);
  assert.equal(mage.guardStage, 2);
  assert.equal(mage.talentLv, 15);
  assert.equal(mage.skills.length, 2);
  assert.ok(mage.fighting > 1000000, `mage fighting ${mage.fighting}`);
  const knight = summary.guards.find((guard) => guard.guardId === 1);
  assert.equal(knight.guardStar, 3);
  assert.equal(knight.isMaxed, false);
});

test('max-all: all 7 guards reach star 5, stage 4, talent 30, 11 max skills, equips 80', () => {
  const account = dexLikeAccount();
  const result = adminMaxAllGuards(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.totalGuards, 7);
  assert.equal(result.maxedGuards, 7);
  assert.deepEqual(result.activated, [2, 3, 5, 6, 7]);
  assert.equal(result.changed.length, 7);
  assert.equal(result.alreadyMax.length, 0);
  for (const guard of result.guards) {
    assert.equal(guard.guardStar, 5, `guard ${guard.guardId} star`);
    assert.equal(guard.guardStage, 4, `guard ${guard.guardId} stage`);
    assert.equal(guard.talentLv, 30, `guard ${guard.guardId} talent`);
    assert.equal(guard.skills.length, 11, `guard ${guard.guardId} skills`);
    assert.deepEqual(guard.skills.map((skillId) => skillId % 100),
      [10, 10, 10, 10, 10, 10, 1, 1, 1, 1, 1], `guard ${guard.guardId} ranks`);
    assert.equal(guard.equipInfos.length, 8, `guard ${guard.guardId} equips`);
    assert.ok(guard.equipInfos.every((equip) => equip.equipLv === 80),
      `guard ${guard.guardId} equip levels`);
    assert.equal(guard.illustrationStar, 6, `guard ${guard.guardId} book star`);
    assert.equal(guard.illustrationStage, 4, `guard ${guard.guardId} book stage`);
    assert.equal(guard.illustrationTalentLv, 6, `guard ${guard.guardId} book talent`);
    assert.equal(guard.isActiveSecond, true, `guard ${guard.guardId} second skill`);
    assert.equal(guard.isMaxed, true, `guard ${guard.guardId} maxed`);
    assert.ok(guard.fighting > 0, `guard ${guard.guardId} fighting`);
  }
  // The Mage keeps its name, its equipped flag, its follow flag and its
  // hotbar keys; the Knight keeps its hotbar key too.
  const mage = result.guards.find((guard) => guard.guardId === 4);
  assert.equal(mage.guardName, 'MagaDex');
  assert.equal(mage.isFight, true);
  assert.equal(mage.isFollowing, true);
  const storedMage = account.gameState.guardMasteryGuards
    .find((guard) => guard.guardId === 4);
  assert.equal(storedMage.firstKey, '10040100');
  assert.equal(storedMage.secondKey, '10040100');
  assert.equal(storedMage.skillIndex, 0);
  const storedKnight = account.gameState.guardMasteryGuards
    .find((guard) => guard.guardId === 1);
  assert.equal(storedKnight.firstKey, '10010100');
  // A newly activated guard gets the second skill slot opened with the
  // second key copied from the first (the in-game op-6 behaviour).
  const hunter = account.gameState.guardMasteryGuards
    .find((guard) => guard.guardId === 2);
  assert.equal(hunter.isActiveSecond, true);
  assert.equal(hunter.secondKey, hunter.firstKey);
  assert.ok(hunter.firstKey.length > 0);
  // Nothing consumed.
  assert.equal(account.gameState.gold, 1878000000);
  // The Mage's fighting grew with the maxed stage, equips and talents.
  const before = adminGuardSummary(dexLikeAccount(), options())
    .guards.find((guard) => guard.guardId === 4).fighting;
  assert.ok(mage.fighting > before, `mage fighting ${before} -> ${mage.fighting}`);
});

test('max-all is idempotent: a second call changes nothing', () => {
  const account = dexLikeAccount();
  adminMaxAllGuards(account, options());
  const before = JSON.stringify(account.gameState);
  const result = adminMaxAllGuards(account, options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.changed, []);
  assert.deepEqual(result.activated, []);
  assert.equal(result.alreadyMax.length, 7);
  assert.equal(JSON.stringify(account.gameState), before);
});

test('max-all fails without changing anything when a guard table is missing', () => {
  const account = dexLikeAccount();
  const result = adminMaxAllGuards(account, { ...options(), starRows: [] });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'guard-max-config-unavailable');
  assert.equal(account.gameState.guardMasteryGuards.length, 2);
  assert.equal(account.gameState.guardMasteryGuards[0].guardStage, 2);
});

test('guard op returns carry the real computed fighting, not 0 (power-0 fix)', () => {
  const account = dexLikeAccount();
  const config = options();
  const snapshotBefore = guardMasterySnapshot(account, config).guards
    .find((guard) => guard.guardId === 4);
  assert.ok(snapshotBefore.fighting > 1000000, 'snapshot fighting is real');
  // Op 12 (set the Mage in battle) returns the single-guard info the
  // server sends as packet 4918. Before the fix it carried fighting 0
  // because buildGuardInfo fell back to an empty config.
  const result = performGuardMasteryOperation(account, { op: 12, guardId: 4, isFight: true }, config);
  assert.equal(result.ok, true);
  assert.equal(result.guard.fighting, snapshotBefore.fighting,
    'op return fighting matches the roster snapshot');
  assert.ok(result.guard.fighting > 0, 'op return fighting is not 0');
  // A failed op also returns the snapshot guard with the real fighting.
  const failed = performGuardMasteryOperation(account, { op: 2, guardId: 4 }, config);
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'maximum-guard-star');
  const snapshotAfter = guardMasterySnapshot(account, config).guards
    .find((guard) => guard.guardId === 4);
  assert.equal(snapshotAfter.fighting, snapshotBefore.fighting);
});
