'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  SKILL_POINT_RESET_REQUEST_CODE,
  SKILL_POINT_UPGRADE_REQUEST_CODE,
  SKILL_POINT_UPGRADE_RESPONSE_CODE,
  SKILL_POINT_RESET_RESPONSE_CODE,
  skillPointResetCost,
  totalSkillPointsAtGrade,
  totalSkillPointsAtGradeV2,
  totalSkillPointsForAccount,
  remainingSkillPoints,
  mergeHeroSkillIds,
  defaultSkillFastKey,
  sanitizeSkillFastKey,
  skillFastKeyForLoadout,
  saveSkillFastKeyForLoadout,
  skillUpgradePacketSequence,
  skillPointResetPacketSequence,
  skillPointResetResponse,
  resetSkillTree,
  skillUpgradeResult,
} = require('./skill-points');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const armyProto = globalThis.com.road.yishi.proto.army;
const playerProto = globalThis.com.road.yishi.proto.player;

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const skillFile = fs.readdirSync(configDir)
  .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
const skillRows = JSON.parse(fs.readFileSync(path.join(configDir, skillFile), 'utf8')).t_s_skilltemplate;
const skillTemplates = new Map(skillRows.map((row) => [Number(row.TemplateId), row]));
const heroFile = fs.readdirSync(configDir)
  .find((filename) => filename.startsWith('t_s_herotemplate-') && filename.endsWith('.json'));
const heroRows = JSON.parse(fs.readFileSync(path.join(configDir, heroFile), 'utf8')).t_s_herotemplate;
const { tutorialHeroSkillIds } = require('./tutorial-skills');

function knightAccount(grade = 6, gameState = {}) {
  return { job: 1, grade, gameState };
}

test('skill-point totals stop at the release class-tree capacity', () => {
  assert.equal(totalSkillPointsAtGrade(1), 0);
  assert.equal(totalSkillPointsAtGrade(6), 6);
  assert.equal(totalSkillPointsAtGrade(80), 80);
  assert.equal(totalSkillPointsAtGrade(85), 82);
  assert.equal(totalSkillPointsAtGrade(140), 104);
  assert.equal(totalSkillPointsAtGrade(145), 105);
  assert.equal(totalSkillPointsAtGrade(159), 105);
  assert.equal(totalSkillPointsAtGrade(160), 105);
});

test('a maxed playable class tree has no leftover skill points', () => {
  for (const job of [1, 2, 3]) {
    const maxByIndex = new Map();
    for (const row of skillRows.filter((entry) => Number(entry.MasterType) === job)) {
      const index = Number(row.Index);
      const existing = maxByIndex.get(index);
      if (!existing || Number(row.Grades) > Number(existing.Grades)) maxByIndex.set(index, row);
    }
    const maxSkills = [...maxByIndex.entries()];
    const maxedRanks = maxSkills.reduce((total, [, row]) => total + Number(row.Grades || 1), 0);
    assert.equal(maxedRanks, 105, `job ${job} skill tree capacity`);
    const account = {
      job,
      grade: 160,
      gameState: {
        skillTree: Object.fromEntries(maxSkills.map(([index, row]) => [String(index), Number(row.TemplateId)])),
        skillPointsSpent: maxedRanks,
      },
    };
    assert.equal(remainingSkillPoints(account, skillTemplates), 0, `job ${job} leftover points`);
  }
});

test('passive skills stay learned but cannot be assigned to combat hotkeys', () => {
  const learned = [10111, 10711, 10811, 10411];
  assert.deepEqual(mergeHeroSkillIds([], knightAccount(6, {
    skillTree: { 6: 10711, 7: 10811, 19: 10411, 2: 10111 },
  }), skillTemplates), learned);
  assert.equal(defaultSkillFastKey(learned, skillTemplates), '107,108,-1,-1,-1,-1');
  assert.equal(sanitizeSkillFastKey('104,107,108,104,101', learned, skillTemplates),
    '-1,107,108,-1,-1,-1');
});

test('active skills persist independently for both unlocked skill bars', () => {
  const learned = [10711, 10811, 11011, 10911, 10311, 11111];
  const account = knightAccount(80, { skillTree: Object.fromEntries(
    learned.map((id, index) => [String(index), id]),
  ) });
  const firstBar = '107,108,110,-1,-1,-1';
  const secondBar = '109,103,111,-1,-1,-1';

  assert.equal(saveSkillFastKeyForLoadout(account, 0, firstBar, learned, skillTemplates), firstBar);
  account.gameState.skillIndex = 1;
  assert.equal(skillFastKeyForLoadout(account, 1, learned, skillTemplates),
    defaultSkillFastKey(learned, skillTemplates));
  assert.equal(saveSkillFastKeyForLoadout(account, 1, secondBar, learned, skillTemplates), secondBar);
  assert.equal(account.gameState.skillFastKeys['0'], firstBar);
  assert.equal(account.gameState.skillFastKeys['1'], secondBar);

  const afterRefresh = {
    ...account,
    gameState: JSON.parse(JSON.stringify(account.gameState)),
  };
  afterRefresh.gameState.skillIndex = 0;
  assert.equal(skillFastKeyForLoadout(afterRefresh, 0, learned, skillTemplates), firstBar);
  afterRefresh.gameState.skillIndex = 1;
  assert.equal(skillFastKeyForLoadout(afterRefresh, 1, learned, skillTemplates), secondBar);
});

test('legacy active-skill bars are associated with the skill index that was active when saved', () => {
  const learned = [10711, 10811, 11011];
  const oldState = knightAccount(80, {
    skillIndex: 1,
    skillFastKey: '110,108,-1,-1,-1,-1',
  });
  assert.equal(skillFastKeyForLoadout(oldState, 1, learned, skillTemplates),
    '110,108,-1,-1,-1,-1');
  assert.equal(skillFastKeyForLoadout(oldState, 0, learned, skillTemplates),
    defaultSkillFastKey(learned, skillTemplates));
});

test('new skill-tree activations spend a point and enforce class, level, and prerequisites', () => {
  const account = knightAccount();
  const request = { skillTempId: 10111, type: 0, subType: 0 };

  assert.equal(skillUpgradeResult(account, request, skillTemplates, []).reason,
    'skill-prerequisite-not-learned');
  const upgraded = skillUpgradeResult(account, request, skillTemplates, [10711]);
  assert.deepEqual(upgraded, {
    ok: true,
    response: { templateId: 10111, index: 2, resetResult: false, type: 0 },
    pointsBefore: 6,
    pointsAfter: 5,
  });
  assert.deepEqual(account.gameState.skillTree, { 2: 10111 });
  assert.equal(remainingSkillPoints(account, skillTemplates), 5);
  assert.equal(skillUpgradeResult(account, request, skillTemplates, [10711]).reason,
    'skill-rank-not-next');

  const tooLow = knightAccount(5);
  assert.equal(skillUpgradeResult(tooLow, request, skillTemplates, [10711]).reason,
    'character-level-too-low');
  const wrongClass = knightAccount(6);
  assert.equal(skillUpgradeResult(wrongClass, { skillTempId: 20111 }, skillTemplates, [10711]).reason,
    'skill-not-in-character-class');
});

test('the saved level-6 Knight can activate its first point-gated skill', () => {
  const knight = heroRows.find((row) => Number(row.Job) === 1
    && Number(row.Sexs) === 1 && Number(row.Grades) === 1);
  assert.ok(knight, 'bundled male Knight template is present');
  const tutorialSkills = tutorialHeroSkillIds(knight, new Set(), skillTemplates, true);
  const account = knightAccount(6);
  const result = skillUpgradeResult(account, {
    skillTempId: 10111,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);

  assert.deepEqual(tutorialSkills, [10711, 10811]);
  assert.deepEqual(result, {
    ok: true,
    response: { templateId: 10111, index: 2, resetResult: false, type: 0 },
    pointsBefore: 6,
    pointsAfter: 5,
  });
  assert.equal(remainingSkillPoints(account, skillTemplates), 5);
});

test('a level-6 Knight can activate newly available skills after the tutorial blessing', () => {
  const knight = heroRows.find((row) => Number(row.Job) === 1
    && Number(row.Sexs) === 1 && Number(row.Grades) === 1);
  const tutorialSkills = tutorialHeroSkillIds(knight, new Set(), skillTemplates, true);

  for (const skillTempId of [10111, 11011, 11311]) {
    const account = knightAccount(6, { tutorialBlessingGranted: true });
    const result = skillUpgradeResult(account, {
      skillTempId,
      type: 0,
      subType: 0,
    }, skillTemplates, tutorialSkills);

    assert.equal(result.ok, true, `Knight skill ${skillTempId} should be learnable`);
    assert.equal(result.pointsBefore, 6);
    assert.equal(result.pointsAfter, 5);
  }
});

test('a level-6 Knight can spend points on a new skill after resetting another skill', () => {
  const knight = heroRows.find((row) => Number(row.Job) === 1
    && Number(row.Sexs) === 1 && Number(row.Grades) === 1);
  const tutorialSkills = tutorialHeroSkillIds(knight, new Set(), skillTemplates, true);
  const account = knightAccount(6, {
    tutorialBlessingGranted: true,
    skillTree: { 2: 10111 },
    skillPointsSpent: 1,
  });

  assert.equal(remainingSkillPoints(account, skillTemplates), 5);
  const newSkill = skillUpgradeResult(account, {
    skillTempId: 11311,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(newSkill.ok, true);
  assert.equal(newSkill.pointsAfter, 4);

  const secondNewSkill = skillUpgradeResult(account, {
    skillTempId: 11011,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(secondNewSkill.ok, true);
  assert.equal(secondNewSkill.pointsAfter, 3);
});

test('skill upgrades continue from tutorial-granted ranks once their level gate opens', () => {
  const account = knightAccount(10);
  const result = skillUpgradeResult(account, {
    skillTempId: 10721, // Slasher rank 2; rank 1 is a free tutorial skill.
    type: 0,
    subType: 0,
  }, skillTemplates, [10711, 10811]);

  assert.deepEqual(result, {
    ok: true,
    response: { templateId: 10721, index: 6, resetResult: false, type: 0 },
    pointsBefore: 10,
    pointsAfter: 9,
  });
  assert.deepEqual(account.gameState.skillTree, { 6: 10721 });
});

test('upgraded skill tree appears in hero skill script without replacing the tutorial skill', () => {
  const account = knightAccount(6, { skillTree: { 2: 10111 } });
  assert.deepEqual(mergeHeroSkillIds([10711, 10811], account, skillTemplates), [
    10711, 10811, 10111,
  ]);
  const upgradedFirstSkill = knightAccount(10, { skillTree: { 6: 10721 } });
  assert.deepEqual(mergeHeroSkillIds([10711, 10811], upgradedFirstSkill, skillTemplates), [
    10721, 10811,
  ]);
});

test('free reset clears allocated ranks and refunds all earned skill points', () => {
  const account = knightAccount(6, {
    tutorialBlessingGranted: true,
    skillTree: { 2: 10111 },
    gold: 123,
  });
  assert.equal(remainingSkillPoints(account, skillTemplates), 5);
  const response = skillPointResetResponse(account, { payType: 0 });
  assert.deepEqual(response, { templateId: 0, index: 0, resetResult: true, type: 0 });
  assert.equal(resetSkillTree(account), true);
  assert.deepEqual(account.gameState, {
    tutorialBlessingGranted: true,
    skillTree: {},
    skillPointsSpent: 0,
    skillResetApplied: true,
    skillFastKey: '-1,-1,-1,-1,-1,-1',
    skillFastKeyIndex: 0,
    skillFastKeys: {
      '0': '-1,-1,-1,-1,-1,-1',
      '1': '-1,-1,-1,-1,-1,-1',
    },
    gold: 123,
  });
  assert.equal(remainingSkillPoints(account, skillTemplates), 6);
  assert.equal(skillPointResetResponse(knightAccount(25), { payType: 0 }).resetResult, false);
  assert.equal(skillPointResetResponse(knightAccount(6), { payType: 1 }).resetResult, false);
});

test('an empty skill tree still acknowledges a free reset', () => {
  const account = knightAccount(6, {
    tutorialBlessingGranted: true,
    skillTree: {},
  });

  assert.deepEqual(skillPointResetResponse(account, { payType: 0 }), {
    templateId: 0,
    index: 0,
    resetResult: true,
    type: 0,
  });
  assert.equal(remainingSkillPoints(account, skillTemplates), 6);
});

test('paid skill reset uses the bundled level-scaled gold cost', () => {
  const account = knightAccount(25, { gold: 250000, skillTree: { 2: 10111 } });
  const cost = skillPointResetCost(account.grade, 10000);
  assert.equal(cost, 250000);
  assert.equal(skillPointResetResponse(account, { payType: 1, type: 0 }, 10000).resetResult, true);
  assert.equal(skillPointResetResponse(knightAccount(25, { gold: 249999 }), {
    payType: 1,
    type: 0,
  }, 10000).resetResult, false);
  assert.equal(resetSkillTree(account, cost), true);
  assert.deepEqual(account.gameState.skillTree, {});
  assert.equal(account.gameState.gold, 0);
  assert.equal(remainingSkillPoints(account, skillTemplates), totalSkillPointsAtGrade(25));
});

test('a native free reset clears every skill and allows the player to rebuild the tree', () => {
  const knight = heroRows.find((row) => Number(row.Job) === 1
    && Number(row.Sexs) === 1 && Number(row.Grades) === 1);
  const account = knightAccount(6, {
    tutorialBlessingGranted: true,
    skillTree: { 2: 10111, 8: 11011, 14: 11311 },
    gold: 123,
  });
  assert.equal(remainingSkillPoints(account, skillTemplates), 3);

  // Exercise the exact client request schema: the normal skill-tree reset is
  // PayTypeMsg, acknowledged with UpdatedSkillMsg, followed by fresh hero info.
  const resetRequest = playerProto.PayTypeMsg.decode(
    playerProto.PayTypeMsg.encode({ payType: 0, type: 0 }).finish(),
  );
  const resetResponse = skillPointResetResponse(account, resetRequest);
  assert.equal(resetResponse.resetResult, true);
  assert.equal(resetSkillTree(account), true);
  assert.deepEqual(account.gameState.skillTree, {});

  const tutorialSkills = tutorialHeroSkillIds(knight, new Set(), skillTemplates, true, true);
  assert.deepEqual(tutorialSkills, []);

  const resetHeroInfo = armyProto.SimpleHeroInfoMsg.decode(armyProto.SimpleHeroInfoMsg.encode({
    skillPoint: remainingSkillPoints(account, skillTemplates),
    skillScript: mergeHeroSkillIds(tutorialSkills, account, skillTemplates).join(','),
    fastKey: account.gameState.skillFastKey,
  }).finish());
  assert.equal(resetHeroInfo.skillPoint, 6);
  assert.equal(resetHeroInfo.skillScript, '');
  assert.equal(resetHeroInfo.fastKey, '-1,-1,-1,-1,-1,-1');
  assert.equal(armyProto.UpdatedSkillMsg.decode(armyProto.UpdatedSkillMsg.encode({
    templateId: 0,
    index: 0,
    resetResult: true,
    type: 0,
  }).finish()).resetResult, true);
  // Rebuild from level 0: activate the no-prerequisite base action first,
  // then a dependent action and a passive node with the refunded points.
  const activation = skillUpgradeResult(account, {
    skillTempId: 10711,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(activation.ok, true);
  assert.equal(activation.pointsBefore, 6);
  assert.equal(activation.pointsAfter, 5);
  assert.deepEqual(account.gameState.skillTree, { 6: 10711 });
  const learnedResponse = armyProto.UpdatedSkillMsg.decode(
    armyProto.UpdatedSkillMsg.encode(activation.response).finish(),
  );
  assert.equal(learnedResponse.templateId, 10711);
  assert.equal(remainingSkillPoints(account, skillTemplates), 5);

  const nextActivation = skillUpgradeResult(account, {
    skillTempId: 10811,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(nextActivation.ok, true);
  assert.equal(nextActivation.pointsBefore, 5);
  assert.equal(nextActivation.pointsAfter, 4);

  const finalActivation = skillUpgradeResult(account, {
    skillTempId: 10411,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(finalActivation.ok, true);
  assert.equal(finalActivation.pointsBefore, 4);
  assert.equal(finalActivation.pointsAfter, 3);
});

test('native skill node updates before authoritative point refresh', () => {
  const upgrade = { templateId: 10111, index: 2, resetResult: false, type: 0 };
  assert.deepEqual(skillUpgradePacketSequence(upgrade), [
    { kind: 'skill-upgrade', payload: upgrade },
    { kind: 'hero-info' },
  ]);

  const reset = { templateId: 0, index: 0, resetResult: true, type: 0 };
  assert.deepEqual(skillPointResetPacketSequence(reset), [
    { kind: 'skill-reset', payload: reset },
    { kind: 'hero-info' },
  ]);
  assert.deepEqual(skillPointResetPacketSequence({ ...reset, resetResult: false }), [
    { kind: 'skill-reset', payload: { ...reset, resetResult: false } },
    { kind: 'hero-info' },
  ]);
});

test('each learned rank consumes one point, including upgrades of free tutorial skills', () => {
  const account = knightAccount(10);
  const tutorialSkills = [10711, 10811];

  const rankTwo = skillUpgradeResult(account, {
    skillTempId: 10721,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(rankTwo.ok, true);
  assert.equal(rankTwo.pointsAfter, 9);

  const newSkill = skillUpgradeResult(account, {
    skillTempId: 10111,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(newSkill.ok, true);
  assert.equal(newSkill.pointsBefore, 9);
  assert.equal(newSkill.pointsAfter, 8);
});

test('skill-point spend and refund survive the SQLite game-state JSON round trip', () => {
  const account = knightAccount(6, {
    tutorialBlessingGranted: true,
    skillTree: { 2: 10111, 8: 11011, 14: 11311 },
  });
  assert.equal(remainingSkillPoints(account, skillTemplates), 3);

  assert.equal(resetSkillTree(account), true);
  account.gameState = JSON.parse(JSON.stringify(account.gameState));
  assert.equal(remainingSkillPoints(account, skillTemplates), 6);
  assert.equal(account.gameState.skillResetApplied, true);
  assert.equal(account.gameState.skillFastKey, '-1,-1,-1,-1,-1,-1');

  const tutorialSkills = tutorialHeroSkillIds(
    heroRows.find((row) => Number(row.Job) === 1 && Number(row.Sexs) === 1 && Number(row.Grades) === 1),
    new Set(), skillTemplates, true, account.gameState.skillResetApplied,
  );
  const activation = skillUpgradeResult(account, {
    skillTempId: 10711,
    type: 0,
    subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(activation.ok, true);
  account.gameState = JSON.parse(JSON.stringify(account.gameState));
  assert.equal(remainingSkillPoints(account, skillTemplates), 5);
});

test('skill request and update packets match the bundled protobuf wire schemas', () => {
  const request = { skillTempId: 10111, type: 0, subType: 0 };
  const requestBytes = armyProto.HeroAddPointReqMsg.encode(request).finish();
  const decodedRequest = armyProto.HeroAddPointReqMsg.decode(requestBytes);
  assert.equal(decodedRequest.skillTempId, request.skillTempId);
  assert.equal(decodedRequest.type, request.type);
  assert.equal(decodedRequest.subType, request.subType);

  const response = { templateId: 10111, index: 2, resetResult: false, type: 0 };
  const responseBytes = armyProto.UpdatedSkillMsg.encode(response).finish();
  const decodedResponse = armyProto.UpdatedSkillMsg.decode(responseBytes);
  assert.deepEqual({
    templateId: decodedResponse.templateId,
    index: decodedResponse.index,
    resetResult: decodedResponse.resetResult,
    type: decodedResponse.type,
  }, response);
  assert.equal(SKILL_POINT_UPGRADE_REQUEST_CODE, 5185);
  assert.equal(SKILL_POINT_UPGRADE_RESPONSE_CODE, 60);
  assert.equal(SKILL_POINT_RESET_REQUEST_CODE, 5184);
  assert.equal(SKILL_POINT_RESET_RESPONSE_CODE, 61);

  const resetRequest = armyProto.HeroSkillResetMsg.decode(
    armyProto.HeroSkillResetMsg.encode({ payType: 0, type: 0 }).finish(),
  );
  assert.equal(resetRequest.payType, 0);
  const resetResponse = armyProto.UpdatedSkillMsg.decode(
    armyProto.UpdatedSkillMsg.encode({ templateId: 0, index: 0, resetResult: true, type: 0 }).finish(),
  );
  assert.equal(resetResponse.resetResult, true);

  const account = knightAccount(6, { tutorialBlessingGranted: true });
  const heroInfo = armyProto.SimpleHeroInfoMsg.decode(armyProto.SimpleHeroInfoMsg.encode({
    skillPoint: remainingSkillPoints(account, skillTemplates),
    skillScript: mergeHeroSkillIds([10711, 10811], account, skillTemplates).join(','),
  }).finish());
  assert.equal(heroInfo.skillPoint, 6);
  assert.equal(heroInfo.skillScript, '10711,10811');
});

test('new accounts use the live client award: one point per award grade, no cap', () => {
  // Mirrors the live 4.2.1.0 calcSkillPoint (1 per award): grades 2,4,...,80
  // (40 awards) then 85,90,...,155 (15 awards) — 55 points at grade 160.
  assert.equal(totalSkillPointsAtGradeV2(1), 0);
  assert.equal(totalSkillPointsAtGradeV2(6), 3);
  assert.equal(totalSkillPointsAtGradeV2(80), 40);
  assert.equal(totalSkillPointsAtGradeV2(85), 41);
  assert.equal(totalSkillPointsAtGradeV2(155), 55);
  assert.equal(totalSkillPointsAtGradeV2(160), 55);
  // The legacy schedule is unchanged for accounts created before the fix.
  assert.equal(totalSkillPointsAtGrade(6), 6);
  assert.equal(totalSkillPointsAtGrade(160), 105);
});

test('a new character arrives at the city with exactly one skill point left', () => {
  // Grade 6, both tutorial ranks charged (Raio at creation, Chuva at the
  // blessing): total 3 - spent 2 = 1. This is the original Wartune rule
  // Diego reported (photos: "Pontos de Habilidade: 1/3" then "0/3").
  const fresh = knightAccount(6, {
    skillPointsV2: true, skillPointsSpent: 2, tutorialBlessingGranted: true,
  });
  assert.equal(totalSkillPointsForAccount(fresh), 3);
  assert.equal(remainingSkillPoints(fresh, skillTemplates), 1);
  // Before the blessing (grade 6, only Raio charged): 3 - 1 = 2.
  const beforeBlessing = knightAccount(6, { skillPointsV2: true, skillPointsSpent: 1 });
  assert.equal(remainingSkillPoints(beforeBlessing, skillTemplates), 2);
  // At grade 1 a new character has no points yet (total 0, Raio charged).
  const newborn = knightAccount(1, { skillPointsV2: true, skillPointsSpent: 1 });
  assert.equal(remainingSkillPoints(newborn, skillTemplates), 0);
});

test('existing accounts keep the legacy award and lose no points', () => {
  // Dex-style: grade 160, no skillPointsV2 flag, empty tree, no ledger.
  const veteran = { job: 1, grade: 160, gameState: {} };
  assert.equal(totalSkillPointsForAccount(veteran), 105);
  assert.equal(remainingSkillPoints(veteran, skillTemplates), 105);
  // Teste5-style: grade 6, legacy award, 4 points already spent.
  const tester = knightAccount(6, { skillPointsSpent: 4, tutorialBlessingGranted: true });
  assert.equal(totalSkillPointsForAccount(tester), 6);
  assert.equal(remainingSkillPoints(tester, skillTemplates), 2);
});

test('a new Mage can upgrade Chuva de Fogo to rank 2 once its level gate opens', () => {
  const mage = { job: 3, grade: 10, gameState: { skillPointsV2: true, skillPointsSpent: 2, tutorialBlessingGranted: true } };
  const tutorialSkills = [30711, 30811];
  // Grade 10: total 5 - spent 2 = 3 points. Chuva de Fogo rank 2 (30821)
  // needs grade 10 and the rank-1 tutorial skill as its prerequisite.
  assert.equal(remainingSkillPoints(mage, skillTemplates), 3);
  const upgrade = skillUpgradeResult(mage, {
    skillTempId: 30821, type: 0, subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(upgrade.ok, true);
  assert.equal(upgrade.pointsBefore, 3);
  assert.equal(upgrade.pointsAfter, 2);
  assert.equal(upgrade.response.templateId, 30821);
  assert.equal(upgrade.response.index, 7);
  // And the rank-1 "learn" click the stale panel used to send is still
  // rejected as skill-rank-not-next — the panel sync (code 60) is what
  // makes the button say "Melhorar" instead.
  const staleLearn = skillUpgradeResult(mage, {
    skillTempId: 30811, type: 0, subType: 0,
  }, skillTemplates, tutorialSkills);
  assert.equal(staleLearn.ok, false);
  assert.equal(staleLearn.reason, 'skill-rank-not-next');
});
