'use strict';

const { symbiosisCarriersFromRoles } = require('./battle-symbiosis');

function createWorgBattleState({ battleId, node, payload } = {}) {
  if (!node || !payload || !Array.isArray(payload.soldiers) || !Array.isArray(payload.heros)) {
    return null;
  }
  const allies = payload.soldiers.filter((entry) => Number(entry.side) === 1);
  const enemyPawns = payload.soldiers.filter((entry) => Number(entry.side) === 2);
  const enemyHeroes = payload.heros.filter((entry) => Number(entry.side) === 2);
  const localGuard = (Array.isArray(payload.guards) ? payload.guards : [])
    .find((entry) => Number(entry.side) === 1) || null;
  const localSylph = (Array.isArray(payload.pets) ? payload.pets : [])
    .find((entry) => Number(entry.side) === 1) || null;
  const guardAwakeningSkillId = Math.max(0, Number(localGuard && localGuard.awakeningSkillId) || 0);
  const enemies = [...enemyPawns, ...enemyHeroes];
  if (!enemies.length) return null;

  const allyArmyCounts = Array.isArray(payload.allyArmyCounts)
    && payload.allyArmyCounts.length === allies.length
    ? payload.allyArmyCounts.map((count) => Math.max(1, Number(count) || 1))
    : allies.map(() => 1);

  const enemyArmyCounts = Array.isArray(payload.enemyArmyCounts)
    && payload.enemyArmyCounts.length === enemies.length
    ? payload.enemyArmyCounts.map((count) => Math.max(1, Number(count) || 1))
    : enemies.map(() => 1);
  const enemyTemplateKinds = Array.isArray(payload.enemyTemplateKinds)
    && payload.enemyTemplateKinds.length === enemies.length
    ? payload.enemyTemplateKinds.map((kind) => kind === 'hero' ? 'hero' : 'pawn')
    : [...enemyPawns.map(() => 'pawn'), ...enemyHeroes.map(() => 'hero')];

  return {
    campaignType: 'worg',
    battleId: String(battleId || ''),
    nodeId: Number(node.Id),
    state: 'loading',
    allyLivingIds: allies.map((entry) => Number(entry.livingId)),
    allyTemplateIds: allies.map((entry) => Number(entry.tempId)),
    allyPositions: allies.map((entry) => Number(entry.pos) || 0),
    allyHp: allies.map((entry) => Number(entry.hp) || 1),
    allyMaxHp: allies.map((entry) => Number(entry.maxHp) || 1),
    allyArmyCounts,
    enemyLivingIds: enemies.map((entry) => Number(entry.livingId)),
    enemyHp: enemies.map((entry) => Number(entry.hp) || 1),
    enemyMaxHp: enemies.map((entry) => Number(entry.maxHp) || 1),
    enemyTemplateIds: enemies.map((entry) => Number(entry.tempId)),
    enemyPositions: enemies.map((entry) => Number(entry.pos) || 0),
    enemyTemplateKinds,
    enemyArmyCounts,
    heroHp: Number(payload.heros[0] && payload.heros[0].hp) || 1,
    heroMaxHp: Number(payload.heros[0] && payload.heros[0].maxHp) || 1,
    heroPosition: Number(payload.heros.find((entry) => Number(entry.side) === 1)?.pos) || 5,
    heroSp: Math.max(0, Number(payload.heros[0] && payload.heros[0].sp) || 0),
    awaken: Math.max(0, Number(payload.heros[0] && payload.heros[0].awake) || 0),
    isSylphAwakened: false,
    sylphSkillIds: [...new Set((payload.heros[0].changeSkillId
      || (payload.pets && payload.pets[0] && payload.pets[0].changeSkillId) || [])
      .map(Number).filter((id) => id > 0))],
    sylphPetId: Number(payload.pets && payload.pets[0] && payload.pets[0].heroId) || 0,
    sylphLivingId: Number(payload.pets && payload.pets[0] && payload.pets[0].livingId) || 0,
    sylphPhysicalAttack: Number(payload.pets && payload.pets[0] && payload.pets[0].phyAttack) || 0,
    sylphMagicAttack: Number(payload.pets && payload.pets[0] && payload.pets[0].magAttack) || 0,
    sylphActor: localSylph ? {
      heroId: Number(localSylph.heroId) || 0,
      livingId: Number(localSylph.livingId) || 0,
      tempId: Number(localSylph.tempId) || 0,
      nickName: String(localSylph.nickName || 'Sylph'),
      hp: Math.max(0, Number(localSylph.hp) || 0),
      maxHp: Math.max(1, Number(localSylph.maxHp) || Number(localSylph.hp) || 1),
      pos: Number(localSylph.pos) || 0,
      phyAttack: Number(localSylph.phyAttack) || 0,
      magAttack: Number(localSylph.magAttack) || 0,
      sp: Math.max(0, Number(localSylph.sp) || 0),
      ragePerAction: Math.max(0, Number(localSylph.ragePerAction) || 0),
      skillIds: Array.isArray(localSylph.skillId) ? [...localSylph.skillId] : [],
      activeSkillIds: Array.isArray(localSylph.skillId) ? [...localSylph.skillId] : [],
      learnedSkillIds: Array.isArray(localSylph.changeSkillId) ? [...localSylph.changeSkillId] : [],
      passiveSkillIds: String(localSylph.changeSkills || '').split(/[|,;]/)
        .map(Number).filter((id) => id > 0),
      skillCursor: 0,
    } : null,
    sylphPassiveStats: payload.sylphPassiveStats || {},
    heroRuneSkills: Array.isArray(payload._heroRuneSkills) ? payload._heroRuneSkills : [],
    heroRuneUseCounts: {},
    guardActor: localGuard ? {
      heroId: Number(localGuard.heroId) || 0,
      livingId: Number(localGuard.livingId) || 0,
      tempId: Number(localGuard.tempId) || 0,
      nickName: String(localGuard.nickName || 'Guard'),
      phyAttack: Number(localGuard.phyAttack) || 0,
      magAttack: Number(localGuard.magAttack) || 0,
      // Defence / resistance, carried from the guard payload like the
      // other combat stats (Diego's Forest report, 2026-12-30, problem
      // 1b/6): without them the guard took full unmitigated damage and
      // its ReduceResi / elemental resistance never applied. Tenacity is
      // deliberately NOT carried — the payload's `tenacity` field is the
      // ReduceResi value under a historical mislabel.
      phyDefence: Number(localGuard.phyDefence) || 0,
      magDefence: Number(localGuard.magDefence) || 0,
      reduceResi: Number(localGuard.reduceResi) || 0,
      fireResi: Number(localGuard.fireResi) || 0,
      waterResi: Number(localGuard.waterResi) || 0,
      windResi: Number(localGuard.windResi) || 0,
      electResi: Number(localGuard.electResi) || 0,
      darkResi: Number(localGuard.darkResi) || 0,
      lightResi: Number(localGuard.lightResi) || 0,
      hp: Math.max(1, Number(localGuard.hp) || 1),
      maxHp: Math.max(1, Number(localGuard.maxHp) || Number(localGuard.hp) || 1),
      pos: Number(localGuard.pos) || 0,
      sp: Math.max(0, Number(localGuard.sp) || 0),
      spMax: Math.max(0, Number(localGuard.spMax) || 0),
      ragePerAction: Math.max(0, Number(localGuard.ragePerAction) || 0),
      awaken: Math.max(0, Number(localGuard.upaniValue) || 0),
      awakenPerAction: Math.max(0, Number(localGuard.awakenPerAction) || 0),
      // Learned UseWay-2 passives, carried from the payload for the
      // talent-effect hook in tutorialBattleAttack (the worg battle
      // builds its guard actor inline, not via guardActorStateFromPayload).
      passiveSkillIds: Array.isArray(localGuard.passiveSkillIds)
        ? [...localGuard.passiveSkillIds] : [],
    } : null,
    guardSkillIds: localGuard && Array.isArray(localGuard.skillId)
      ? [...new Set(localGuard.skillId.map(Number)
        .filter((id) => id > 0 && id !== guardAwakeningSkillId))] : [],
    guardPassiveSkillIds: localGuard && Array.isArray(localGuard.passiveSkillIds)
      ? [...new Set(localGuard.passiveSkillIds.map(Number).filter((id) => id > 0))] : [],
    guardAwakeningSkillId,
    guardSkillCursor: 0,
    queuedGuardAwakeningSkillId: 0,
    guardAwakeningResumeAttacker: '',
    guardFollowupPending: false,
    activeSkillBuffers: Array.isArray(payload._passiveSkillStatuses)
      ? payload._passiveSkillStatuses.map((status) => ({ ...status })) : [],
    // Symbiosis (P10, skill 65998): carriers computed from the payload
    // roles (prepare heros) — the paired bosses revive each other while
    // a partner lives. Stored as a plain array (the battle state is
    // JSON-safe); empty for every fight without a carrier. This is the
    // builder release-campaign battles use (startReleaseCampaignBattle);
    // startTutorialBattle seeds the same field for tutorial battles.
    symbiosisCarriers: [...symbiosisCarriersFromRoles(payload.heros || []).values()],
    activeSkillShields: Array.isArray(payload._passiveSkillShields)
      ? payload._passiveSkillShields.map((shield) => ({ ...shield })) : [],
    procPassives: Array.isArray(payload._passiveSkillProcs)
      ? payload._passiveSkillProcs.map((proc) => ({ ...proc })) : [],
    sylphOnActPassives: Array.isArray(payload._sylphOnActPassives)
      ? payload._sylphOnActPassives.map((trigger) => ({ ...trigger })) : [],
    heroGp: Number(node.HeroGP) || 0,
    actionPending: false,
    awaitingBlessingSkillInput: false,
    awaitingPlayerAction: false,
    queuedHeroSkillId: 0,
    queuedBlessingSkillId: 0,
    turnTimer: null,
    nextAttacker: 'hero',
    turn: 0,
    round: 0,
    enemyTurnQueue: [],
    allyTurnQueue: [],
  };
}

function resolveCampaignEnemyTemplate(battle, enemyIndex, pawnTemplates, playerTemplates) {
  if (!battle || !Array.isArray(battle.enemyTemplateIds)) return null;
  const templateId = Number(battle.enemyTemplateIds[enemyIndex]);
  if (!(templateId > 0)) return null;
  if (battle.enemyTemplateKinds && battle.enemyTemplateKinds[enemyIndex] === 'hero') {
    return (playerTemplates || []).find((template) => Number(template.TemplateId) === templateId) || null;
  }
  return pawnTemplates && pawnTemplates.get(templateId) || null;
}

module.exports = { createWorgBattleState, resolveCampaignEnemyTemplate };
