'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildGuardInfo,
  guardComputedProperties,
  guardMasterySnapshot,
  meetsConditions,
  parseCosts,
  performGuardMasteryOperation,
} = require('./guard-mastery');

const templates = [{
  TemplateId: 1,
  TemplateName_en: 'Sacred Knight',
  ActivateItem: '209101,50',
  DefaultSkills: '10010100',
  InitialSkill: '',
}];
const qualityRows = [
  { GuardId: 1, Profile: 0, InitialEquip: '10201,10202,10203,10204,10205,10206,10207,10208', Condition: '1,20|2,0' },
  { GuardId: 1, Profile: 1, InitialEquip: '10301,10302,10303,10304,10305,10306,10307,10308', Condition: '1,40|2,0' },
];
const equipRows = Array.from({ length: 16 }, (_, index) => ({
  TemplateId: index < 8 ? 10201 + index : 10301 + index - 8,
  EquipType: index % 8 + 1,
  EquipProfile: index < 8 ? 2 : 3,
  LimitLv: index < 8 ? 20 : 40,
}));
const talentRows = [
  { GuardId: 1, TalentLevel: 1, TalentCondition: '', Item: '2272011,100', Consume: 1000000 },
  { GuardId: 1, TalentLevel: 2, TalentCondition: '', Item: '2272011,135', Consume: 1500000 },
  { GuardId: 1, TalentLevel: 3, TalentCondition: '3,1', Item: '2272011,330', Consume: 2000000 },
];
const starRows = [
  { GuardId: 1, StarLevel: 0, Item: '209101,50', Consume: 1000000 },
  { GuardId: 1, StarLevel: 1, Item: '209101,100', Consume: 2000000 },
  { GuardId: 1, StarLevel: 5, Item: '', Consume: 0 },
];
const equipStrengthenRows = [
  { EquipProfile: 2, EquipLv: 0, Item: '2271001,5', Consume: 80000 },
  { EquipProfile: 2, EquipLv: 1, Item: '2271001,6', Consume: 81600 },
  { EquipProfile: 2, EquipLv: 20, Item: '', Consume: '' },
];
const config = {
  templates, qualityRows, equipRows, talentRows, starRows, equipStrengthenRows,
  skillTemplates: new Map([
    [10010101, { TemplateId: 10010101, SonType: 100101, UseWay: 1 }],
    [10010102, { TemplateId: 10010102, SonType: 100101, UseWay: 1 }],
    [10010103, { TemplateId: 10010103, SonType: 100101, UseWay: 1 }],
    [10010201, { TemplateId: 10010201, SonType: 100102, UseWay: 1 }],
  ]),
};

function accountWith(inventory, gold = 0, grade = 30) {
  return { userId: 1, grade, gameState: { inventory, gold } };
}

test('guard unlock and Dust of Battle expertise use exact configured materials and gold', () => {
  const account = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
    { id: 2, templateId: 2272011, count: 150, bagType: 1, objectId: 0, pos: 1 },
  ], 2500000);

  const unlocked = performGuardMasteryOperation(account, { op: 1, guardId: 1 }, config);
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.changed, true);
  assert.equal(unlocked.guard.equipInfos.length, 8);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 209101), undefined);
  assert.equal(guardMasterySnapshot(account, config).guards.length, 1);

  const activated = performGuardMasteryOperation(account, { op: 12, guardId: 1, isFight: true }, config);
  assert.equal(activated.ok, true);
  assert.equal(activated.guard.isFight, true);

  const talent = performGuardMasteryOperation(account, { op: 14, guardId: 1 }, config);
  assert.equal(talent.ok, true);
  assert.equal(talent.guard.talentLv, 1);
  assert.equal(talent.goldSpent, 1000000);
  assert.equal(account.gameState.gold, 1500000);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 2272011).count, 50);

  const beforeRejected = structuredClone(account.gameState);
  const rejected = performGuardMasteryOperation(account, { op: 14, guardId: 1 }, config);
  assert.equal(rejected.reason, 'missing-materials');
  assert.deepEqual(account.gameState, beforeRejected, 'rejected training spends neither Dust nor Gold');
});

test('Guard equipment conditions use the client average level and preserve state on failure', () => {
  const account = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
    { id: 2, templateId: 2272011, count: 500, bagType: 1, objectId: 0, pos: 1 },
  ], 5000000);
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, config).ok, true);
  account.gameState.guardMasteryGuards[0].talentLv = 2;
  const before = structuredClone(account.gameState);
  const rejected = performGuardMasteryOperation(account, { op: 14, guardId: 1 }, config);
  assert.equal(rejected.reason, 'guard-talent-condition-not-met');
  assert.deepEqual(account.gameState, before);

  const guard = { guardStage: 1, guardStar: 0, equipInfos: Array.from({ length: 8 }, (_, index) => ({ equipLv: index ? 40 : 39 })) };
  assert.equal(meetsConditions(guard, '1,40|2,0'), false);
  guard.equipInfos[0].equipLv = 40;
  assert.equal(meetsConditions(guard, '1,40|2,0'), true);
  guard.equipInfos[0].equipLv = 0;
  for (const equip of guard.equipInfos.slice(1)) equip.equipLv = 50;
  assert.equal(meetsConditions(guard, '1,40|2,0'), true,
    'the client compares the average equipment level, not every individual piece');
});

test('Guard awakening follows the shipped equipment-level and star conditions', () => {
  const account = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
  ]);
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, config).ok, true);
  account.gameState.guardMasteryGuards[0].equipInfos = account.gameState.guardMasteryGuards[0]
    .equipInfos.map((equip) => ({ ...equip, equipLv: 20 }));
  const awakened = performGuardMasteryOperation(account, { op: 3, guardId: 1 }, config);
  assert.equal(awakened.ok, true);
  assert.equal(awakened.guard.guardStage, 1);
  assert.ok(awakened.guard.equipInfos.every((equip) => equip.equipLv === 0),
    'the new tier starts at level zero instead of carrying the old tier levels');

  const blockedAccount = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
  ]);
  assert.equal(performGuardMasteryOperation(blockedAccount, { op: 1, guardId: 1 }, config).ok, true);
  blockedAccount.gameState.guardMasteryGuards[0].equipInfos[0].equipLv = 19;
  const blocked = performGuardMasteryOperation(blockedAccount, { op: 3, guardId: 1 }, config);
  assert.equal(blocked.reason, 'guard-stage-condition-not-met');
  assert.equal(blockedAccount.gameState.guardMasteryGuards[0].guardStage, 0);
});

test('Guard star-up and equipment strengthening consume configured items and Gold', () => {
  const account = accountWith([
    { id: 1, templateId: 209101, count: 200, bagType: 1, objectId: 0, pos: 0 },
    { id: 2, templateId: 2271001, count: 11, bagType: 1, objectId: 0, pos: 1 },
  ], 2500000);
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, config).ok, true);

  const starred = performGuardMasteryOperation(account, { op: 2, guardId: 1 }, config);
  assert.equal(starred.ok, true);
  assert.equal(starred.guard.guardStar, 1);
  assert.equal(starred.goldSpent, 1000000);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 209101).count, 100);

  const strengthened = performGuardMasteryOperation(account, { op: 4, guardId: 1, equipType: 7 }, config);
  assert.equal(strengthened.ok, true);
  assert.equal(strengthened.guard.equipInfos.find((item) => item.equipType === 7).equipLv, 1);
  assert.equal(strengthened.goldSpent, 80000);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 2271001).count, 6);
  assert.equal(account.gameState.gold, 1420000);
});

test('Guard upgrade failures do not mutate inventory, Gold, or Guard state', () => {
  const account = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
    { id: 2, templateId: 2271001, count: 5, bagType: 1, objectId: 0, pos: 1 },
  ], 79999);
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, config).ok, true);
  const before = structuredClone(account.gameState);
  assert.equal(performGuardMasteryOperation(account, { op: 4, guardId: 1, equipType: 7 }, config).reason,
    'not-enough-gold');
  assert.deepEqual(account.gameState, before);
  performGuardMasteryOperation(account, { op: 12, guardId: 1, isFight: true }, config);
  const beforeUpgrade = structuredClone(account.gameState);
  assert.equal(performGuardMasteryOperation(account, { op: 4, guardId: 1, equipType: 7 }, config).reason, 'not-enough-gold');
  assert.deepEqual(account.gameState, beforeUpgrade);
  assert.equal(performGuardMasteryOperation(account, { op: 4, guardId: 1, equipType: 99 }, config).reason,
    'invalid-guard-equipment-slot');
  assert.deepEqual(account.gameState, beforeUpgrade);
});

test('Guard battle and challenge formations persist separately and reject duplicate placements', () => {
  const account = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
  ]);
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, config).ok, true);
  const saved = performGuardMasteryOperation(account, {
    op: 11,
    challengePos: '1,-1,-1,-1,-1,-1',
    fightIndex: '-1,1,-1',
  }, config);
  assert.equal(saved.ok, true);
  assert.equal(account.gameState.guardChallengePos, '1,-1,-1,-1,-1,-1');
  assert.equal(account.gameState.guardFightIndex, '-1,1,-1');

  const beforeRejected = structuredClone(account.gameState);
  const duplicate = performGuardMasteryOperation(account, {
    op: 11,
    challengePos: '1,1,-1,-1,-1,-1',
    fightIndex: '-1,1,-1',
  }, config);
  assert.equal(duplicate.reason, 'invalid-guard-formation');
  assert.deepEqual(account.gameState, beforeRejected);
});

test('Guard fragment resolution uses configured input/output quantities and is atomic on bag failure', () => {
  const conversionConfig = {
    ...config,
    templates: [{ ...templates[0], BasicItem: '209101,1', ChangeItem: '208099,150' }],
    addItems(inventory, templateId, count) {
      return [...inventory, { id: 2, templateId, count, bagType: 1, objectId: 0, pos: 1 }];
    },
  };
  const account = accountWith([
    { id: 1, templateId: 209101, count: 3, bagType: 1, objectId: 0, pos: 0 },
  ]);
  const resolved = performGuardMasteryOperation(account, { op: 16, guardId: 1, equipType: 2 }, conversionConfig);
  assert.equal(resolved.ok, true);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 209101).count, 1);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 208099).count, 300);

  const failureAccount = accountWith([
    { id: 1, templateId: 209101, count: 3, bagType: 1, objectId: 0, pos: 0 },
  ]);
  const beforeFailure = structuredClone(failureAccount.gameState);
  const failed = performGuardMasteryOperation(failureAccount, { op: 16, guardId: 1, equipType: 2 }, {
    ...conversionConfig,
    addItems: () => null,
  });
  assert.equal(failed.reason, 'guard-resolve-bag-full');
  assert.deepEqual(failureAccount.gameState, beforeFailure);
});

test('Guard collection claims are category-specific and respect their shipped progression condition', () => {
  const handbookConfig = {
    ...config,
    handbookRows: [
      { GuardId: 1, Type: 1, TypeLv: 1, Condition: 1, ActivateAttr: '6,100' },
      { GuardId: 1, Type: 2, TypeLv: 1, Condition: 1, ActivateAttr: '7,200' },
      { GuardId: 1, Type: 3, TypeLv: 1, Condition: 1, ActivateAttr: '8,300' },
    ],
  };
  const account = accountWith([
    { id: 1, templateId: 209101, count: 100, bagType: 1, objectId: 0, pos: 0 },
  ], 3000000);
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, handbookConfig).ok, true);
  assert.equal(performGuardMasteryOperation(account, { op: 10, guardId: 1, type: 1 }, handbookConfig).reason,
    'guard-book-entry-locked');
  assert.equal(performGuardMasteryOperation(account, { op: 2, guardId: 1 }, handbookConfig).ok, true);
  assert.equal(performGuardMasteryOperation(account, { op: 10, guardId: 1, type: 1 }, handbookConfig).ok, true);
  assert.equal(account.gameState.guardMasteryGuards[0].illustrationStar, 1);
  assert.equal(account.gameState.guardMasteryGuards[0].illustrationStage, 0);
  assert.equal(performGuardMasteryOperation(account, { op: 10, guardId: 1, type: 1 }, handbookConfig).reason,
    'maximum-guard-book-level');
});

test('Guard skill learn, slot unlock, loadouts, rename, follow, and skill selection persist', () => {
  const skillConfig = {
    ...config,
    templates: [{ ...templates[0], Skill: '10010101' }],
    skillRows: [{ SkillId: 10010101, GuardStarLimit: 0, Item: '2269002,5', Consume: 500000 }],
  };
  const account = accountWith([
    { id: 1, templateId: 209101, count: 50, bagType: 1, objectId: 0, pos: 0 },
    { id: 2, templateId: 2269002, count: 5, bagType: 1, objectId: 0, pos: 1 },
  ], 1000000);
  account.gameState.boundBalens = 200;
  assert.equal(performGuardMasteryOperation(account, { op: 1, guardId: 1 }, skillConfig).ok, true);
  assert.equal(performGuardMasteryOperation(account, { op: 5, guardId: 1, newSkillId: 10010101 }, skillConfig).ok, true);
  assert.equal(account.gameState.guardMasteryGuards[0].skills, '10010101');
  assert.equal(performGuardMasteryOperation(account, { op: 8, guardId: 1, sonTypes: '100101,-1' }, skillConfig).ok, true);
  assert.equal(account.gameState.guardMasteryGuards[0].firstKey, '100101,-1');
  assert.equal(performGuardMasteryOperation(account, { op: 6, guardId: 1 }, skillConfig).ok, true);
  assert.equal(account.gameState.boundBalens, 0);
  assert.equal(performGuardMasteryOperation(account, { op: 7, guardId: 1, skillIndex: 1 }, skillConfig).ok, true);
  assert.equal(performGuardMasteryOperation(account, { op: 9, guardId: 1, name: 'Ranger' }, skillConfig).ok, true);
  assert.equal(performGuardMasteryOperation(account, { op: 15, guardId: 1 }, skillConfig).ok, true);
  const guard = guardMasterySnapshot(account, skillConfig).guards[0];
  assert.equal(guard.skillIndex, 1);
  assert.equal(guard.secondKey, '100101,-1');
  assert.equal(guard.guardName, 'Ranger');
  assert.equal(guard.isFollowing, true);
});

test('Guard skill ranks upgrade in sequence within their shipped skill family', () => {
  const skillConfig = {
    ...config,
    templates: [{ ...templates[0], Skill: '10010101,10010201' }],
    skillTemplates: new Map([
      [10010101, { TemplateId: 10010101, SonType: 100101, UseWay: 1 }],
      [10010102, { TemplateId: 10010102, SonType: 100101, UseWay: 1 }],
      [10010103, { TemplateId: 10010103, SonType: 100101, UseWay: 1 }],
      [10010104, { TemplateId: 10010104, SonType: 100101, UseWay: 1 }],
      [10010201, { TemplateId: 10010201, SonType: 100102, UseWay: 1 }],
      [10020101, { TemplateId: 10020101, SonType: 100201, UseWay: 1 }],
    ]),
    skillRows: [
      { SkillId: 10010101, TemplateId: 1, GuardStarLimit: 0, Item: '2269002,5', Consume: 500000 },
      { SkillId: 10010102, TemplateId: 1, GuardStarLimit: 0, Item: '2269002,7', Consume: 700000 },
      { SkillId: 10010103, TemplateId: 1, GuardStarLimit: 0, Item: '2269002,9', Consume: 900000 },
      { SkillId: 10010104, TemplateId: 1, GuardStarLimit: 0, Item: '2269002,11', Consume: 1100000 },
      { SkillId: 10010201, TemplateId: 1, GuardStarLimit: 0, Item: '2269002,8', Consume: 800000 },
      { SkillId: 10020101, TemplateId: 2, GuardStarLimit: 0, Item: '2269002,5', Consume: 500000 },
    ],
  };
  const account = accountWith([
    { id: 1, templateId: 2269002, count: 40, bagType: 1, objectId: 0, pos: 0 },
  ], 10000000);
  account.gameState.guardMasteryGuards = [{
    guardId: 1, guardStar: 0, skills: '', firstKey: '100101,-1', secondKey: '', equipInfos: [],
  }];

  assert.equal(performGuardMasteryOperation(account,
    { op: 5, guardId: 1, newSkillId: 10010101 }, skillConfig).ok, true);
  assert.equal(account.gameState.guardMasteryGuards[0].skills, '10010101');
  assert.equal(account.gameState.gold, 9500000);
  assert.equal(account.gameState.inventory[0].count, 35);

  assert.equal(performGuardMasteryOperation(account,
    { op: 5, guardId: 1, oldSkillId: 10010101, newSkillId: 10010102 }, skillConfig).ok, true);
  assert.equal(account.gameState.guardMasteryGuards[0].skills, '10010102');
  assert.equal(account.gameState.guardMasteryGuards[0].firstKey, '100101,-1',
    'a selected skill rank should remain selected after its upgrade');
  assert.equal(account.gameState.gold, 8800000);
  assert.equal(account.gameState.inventory[0].count, 28);

  const beforeSkippedRank = structuredClone(account.gameState);
  assert.equal(performGuardMasteryOperation(account,
    { op: 5, guardId: 1, oldSkillId: 10010102, newSkillId: 10010104 }, skillConfig).reason,
  'guard-skill-rank-order');
  assert.deepEqual(account.gameState, beforeSkippedRank, 'a rejected rank jump spends no Gold or materials');

  assert.equal(performGuardMasteryOperation(account,
    { op: 5, guardId: 1, newSkillId: 10010103 }, skillConfig).ok, true,
  'rank-up may omit oldSkillId; the immediately previous rank is replaced automatically');
  assert.equal(account.gameState.guardMasteryGuards[0].skills, '10010103');
  assert.equal(account.gameState.guardMasteryGuards[0].firstKey, '100101,-1');
  assert.equal(account.gameState.gold, 7900000);
  assert.equal(account.gameState.inventory[0].count, 19);

  const beforeWrongFamily = structuredClone(account.gameState);
  assert.equal(performGuardMasteryOperation(account,
    { op: 5, guardId: 1, oldSkillId: 10010103, newSkillId: 10020101 }, skillConfig).reason,
  'guard-skill-unavailable');
  assert.deepEqual(account.gameState, beforeWrongFamily, 'skills from another Guard are not accepted');

  assert.equal(performGuardMasteryOperation(account,
    { op: 5, guardId: 1, oldSkillId: 10010103, newSkillId: 10010102 }, skillConfig).reason,
  'guard-skill-rank-order', 'a skill line cannot be downgraded by selecting an earlier rank');
});

test('guard costs reject malformed release strings', () => {
  assert.deepEqual(parseCosts('209101,50|2272011,100'), [
    { templateId: 209101, count: 50 },
    { templateId: 2272011, count: 100 },
  ]);
  assert.equal(parseCosts('209101,-1'), null);
  assert.equal(parseCosts('bad,2'), null);
});

// ── ElementResonance / resiProps (audit Fase 3, §5) ─────────────────────

test('guardComputedProperties: star-5 ElementResonance folds the hero resis into resiProps', () => {
  // Mirrors the real Sacred Knight star-5 row (Resonance 9800,
  // ElementResonance 14-20 x 10000): value = floor(0.98 x hero resi).
  // This is the source side of the payload fold — the battle payload
  // must carry these into combatStatsFromGuardPayload (proven by the
  // integration test); here the computation itself is pinned.
  const starRows = [{
    GuardId: 1, StarLevel: 5, Item: '', Consume: 0, Resonance: 9800,
    AttrResonance: '6,10000|7,10000|8,4000|9,10000|10,12000|12,10000|13,10000',
    ElementResonance: '14,10000|15,10000|16,10000|17,10000|18,10000|19,10000|20,10000',
  }];
  const playerProperties = {
    totalPhyAttack: 100000, totalMagicAttack: 80000,
    totalPhyDefence: 50000, totalMagicDefence: 40000, totalLive: 500000,
    totalForceHit: 1000, totalParry: 500,
    fireResi: 1000, waterResi: 2000, windResi: 0, electResi: 500,
    darkResi: 0, lightResi: 0, reduceResi: 100,
  };
  const computed = guardComputedProperties(
    { guardId: 1, guardStar: 5, guardStage: 0, talentLv: 30, equipInfos: [] },
    { starRows, playerProperties, talentRows: [], skillBuffRows: [] },
  );
  const byType = (props) => new Map(props.map((entry) => [entry.type, entry.value]));
  const resi = byType(computed.resiProps);
  assert.equal(resi.size, 7, 'all seven resi types 14-20 must be present');
  assert.equal(resi.get(14), 980, 'fireResi = floor(0.98 x 1000)');
  assert.equal(resi.get(15), 1960, 'waterResi = floor(0.98 x 2000)');
  assert.equal(resi.get(16), 0, 'windResi 0 stays 0');
  assert.equal(resi.get(17), 490, 'electResi = floor(0.98 x 500)');
  assert.equal(resi.get(20), 98, 'reduceResi = floor(0.98 x 100)');
  // The attack side uses the higher of PATK/MATK for types 6 and 8.
  const attack = byType(computed.attackProps);
  assert.equal(attack.get(6), 98000, 'PATK resonance = floor(0.98 x 100000)');
  assert.equal(attack.get(8), 39200, 'MATK resonance = floor(0.98 x 0.4 x max(PATK, MATK)) — type 8 resonates at 4000, not 10000');
  assert.equal(attack.get(10), 588000, 'Max HP resonance = floor(0.98 x 1.2 x 500000)');
  // buildGuardInfo carries both prop sets on the guard object.
  const info = buildGuardInfo(
    { guardId: 1, guardStar: 5, guardStage: 0, talentLv: 30, equipInfos: [] },
    templates, qualityRows, equipRows, 0, computed,
  );
  assert.deepEqual(info.resiProps, computed.resiProps);
  assert.deepEqual(info.attackProps, computed.attackProps);
});

test('guardComputedProperties: star 0 ElementResonance is 65% of the hero resis', () => {
  const starRows = [{
    GuardId: 1, StarLevel: 0, Item: '', Consume: 0, Resonance: 6500,
    AttrResonance: '6,10000|7,10000|8,4000|9,10000|10,12000|12,10000|13,10000',
    ElementResonance: '14,10000|15,10000|16,10000|17,10000|18,10000|19,10000|20,10000',
  }];
  const computed = guardComputedProperties(
    { guardId: 1, guardStar: 0, guardStage: 0, talentLv: 0, equipInfos: [] },
    { starRows, playerProperties: { fireResi: 1000, reduceResi: 100 }, talentRows: [], skillBuffRows: [] },
  );
  const resi = new Map(computed.resiProps.map((entry) => [entry.type, entry.value]));
  assert.equal(resi.get(14), 650, 'fireResi = floor(0.65 x 1000)');
  assert.equal(resi.get(20), 65, 'reduceResi = floor(0.65 x 100)');
});
