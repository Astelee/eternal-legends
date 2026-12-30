'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorgBattleState, resolveCampaignEnemyTemplate } = require('./worg-battle');

test('Worg battle state combines troop and boss hero enemies in protocol order', () => {
  const lancer = { livingId: 2, tempId: 10101, side: 1, pos: 2, hp: 3230, maxHp: 3230 };
  const bear = { livingId: 3, tempId: 77, side: 2, pos: 1, hp: 120, maxHp: 120 };
  const wulfgar = { livingId: 4, tempId: 1011, side: 2, pos: 2, hp: 750, maxHp: 750 };
  const payload = {
    soldiers: [lancer, bear],
    heros: [
      { livingId: 1, tempId: 1, side: 1, hp: 270, maxHp: 270 },
      wulfgar,
    ],
    allyArmyCounts: [10],
    enemyTemplateKinds: ['pawn', 'hero'],
    enemyArmyCounts: [2, 1],
  };
  const state = createWorgBattleState({
    battleId: 'worg-test',
    node: { Id: 102109, HeroGP: 240 },
    payload,
  });

  assert.equal(state.campaignType, 'worg');
  assert.equal(state.battleId, 'worg-test');
  assert.deepEqual(state.allyLivingIds, [2]);
  assert.deepEqual(state.allyTemplateIds, [10101]);
  assert.deepEqual(state.allyPositions, [2]);
  assert.deepEqual(state.allyArmyCounts, [10]);
  assert.deepEqual(state.allyHp, [3230]);
  assert.deepEqual(state.enemyLivingIds, [3, 4]);
  assert.deepEqual(state.enemyTemplateIds, [77, 1011]);
  assert.deepEqual(state.enemyPositions, [1, 2]);
  assert.deepEqual(state.enemyTemplateKinds, ['pawn', 'hero']);
  assert.deepEqual(state.enemyArmyCounts, [2, 1]);
  assert.equal(state.heroHp, 270);
  assert.equal(state.heroGp, 240);

  const pawnTemplates = new Map([[77, { TemplateId: 77, PawnName_en: 'Gold Mountain Bear' }]]);
  const playerTemplates = [{ TemplateId: 1011, NickName_en: 'Wulfgar' }];
  assert.equal(resolveCampaignEnemyTemplate(state, 0, pawnTemplates, playerTemplates).TemplateId, 77);
  assert.equal(resolveCampaignEnemyTemplate(state, 1, pawnTemplates, playerTemplates).TemplateId, 1011);
});

test('Worg battle builder rejects empty or malformed encounter payloads', () => {
  assert.equal(createWorgBattleState({ node: { Id: 102102 }, payload: null }), null);
  assert.equal(createWorgBattleState({
    node: { Id: 102102 },
    payload: { soldiers: [], heros: [{ livingId: 1, side: 1 }] },
  }), null);
  assert.equal(resolveCampaignEnemyTemplate({ enemyTemplateIds: [0] }, 0, new Map(), []), null);
});

test('Worg battle state carries the pet rage and guard rage / EX meter from the payload (Diego report 2026-12-30 ~17:49)', () => {
  // The multiplayer path builds its battle from the payload via
  // createWorgBattleState, which copies the pet's sp and the guard's
  // sp/upaniValue verbatim: the run-persisted values seeded into the
  // payload by startReleaseCampaignBattle must reach the live battle
  // actors, or the second fight of a run starts both meters at 0 even
  // though finishTutorialBattle saved them.
  const payload = {
    soldiers: [{ livingId: 3, tempId: 77, side: 2, pos: 1, hp: 120, maxHp: 120 }],
    heros: [{ livingId: 1, tempId: 1, side: 1, hp: 270, maxHp: 270 }],
    pets: [{
      heroId: 1, livingId: 0x10000001, tempId: 101101, side: 1, pos: 4,
      hp: 5000, maxHp: 5000, sp: 60, ragePerAction: 5, skillId: [701000],
    }],
    guards: [{
      heroId: 4, livingId: 0x20000004, tempId: 4, side: 1, pos: 5,
      hp: 9000, maxHp: 9000, sp: 40, spMax: 100, ragePerAction: 5,
      upaniValue: 70, awakenPerAction: 10, awakeningSkillId: 901,
      skillId: [801001, 901],
    }],
    allyArmyCounts: [],
    enemyTemplateKinds: ['pawn'],
    enemyArmyCounts: [1],
  };
  const state = createWorgBattleState({
    battleId: 'worg-rage-test',
    node: { Id: 102109, HeroGP: 240 },
    payload,
  });
  assert.equal(state.sylphActor.sp, 60, 'pet rage carried from the payload, not zeroed');
  assert.equal(state.sylphActor.ragePerAction, 5, 'pet per-action rage gain carried from the payload');
  assert.equal(state.guardActor.sp, 40, 'guard rage carried from the payload, not zeroed');
  assert.equal(state.guardActor.awaken, 70, 'guard EX meter carried from the payload, not zeroed');
  assert.equal(state.guardActor.spMax, 100);
  assert.equal(state.guardActor.awakenPerAction, 10);

  const fresh = createWorgBattleState({
    battleId: 'worg-rage-fresh',
    node: { Id: 102109, HeroGP: 240 },
    payload: {
      soldiers: [{ livingId: 3, tempId: 77, side: 2, pos: 1, hp: 120, maxHp: 120 }],
      heros: [{ livingId: 1, tempId: 1, side: 1, hp: 270, maxHp: 270 }],
      pets: [{ heroId: 1, livingId: 0x10000001, tempId: 101101, side: 1, pos: 4, hp: 5000, maxHp: 5000, skillId: [701000] }],
      guards: [{ heroId: 4, livingId: 0x20000004, tempId: 4, side: 1, pos: 5, hp: 9000, maxHp: 9000, skillId: [801001] }],
      allyArmyCounts: [],
      enemyTemplateKinds: ['pawn'],
      enemyArmyCounts: [1],
    },
  });
  assert.equal(fresh.sylphActor.sp, 0, 'no carried pet rage: starts at 0');
  assert.equal(fresh.guardActor.sp, 0, 'no carried guard rage: starts at 0');
  assert.equal(fresh.guardActor.awaken, 0, 'no carried EX meter: starts at 0');
});

test('Worg battle state seeds passive skill statuses (Cosmos included) into the live battle', () => {
  const payload = {
    soldiers: [{ livingId: 3, tempId: 77, side: 2, pos: 1, hp: 120, maxHp: 120 }],
    heros: [{ livingId: 1, tempId: 1, side: 1, hp: 270, maxHp: 270 }],
    allyArmyCounts: [],
    enemyTemplateKinds: ['pawn'],
    enemyArmyCounts: [1],
  };
  Object.defineProperty(payload, '_passiveSkillStatuses', {
    value: [
      { templateId: 80702, sourceId: 1, targetId: 1, attackType: 16, valueAdd: 20, valuePercent: 0 },
      { templateId: 80603, sourceId: 1, targetId: 1, attackType: 33, valuePercent: 10, healTrigger: 'afterAttack' },
    ],
    enumerable: false,
  });
  const state = createWorgBattleState({
    battleId: 'worg-star-test',
    node: { Id: 102109, HeroGP: 240 },
    payload,
  });
  assert.equal(state.activeSkillBuffers.length, 2);
  assert.equal(state.activeSkillBuffers[0].templateId, 80702);
  assert.equal(state.activeSkillBuffers[1].healTrigger, 'afterAttack');
  // The copy is detached: mutating battle state must not rewrite the payload.
  state.activeSkillBuffers[0].valueAdd = 0;
  assert.equal(payload._passiveSkillStatuses[0].valueAdd, 20);
});
