'use strict';

const { skillDamageTargetIndexes } = require('./skill-combat');
const { isBattleFormationPosition } = require('./battle-formation');

const PLAYER_HERO_LIVING_ID = 1;

function enemyDefenderRoster(battle) {
  if (!battle) return [];
  const defenders = (battle.allyHp || []).map((hp, index) => ({
    livingId: Number(battle.allyLivingIds?.[index]) || 0,
    index,
    kind: 'ally',
    hp: Math.max(0, Number(hp) || 0),
    maxHp: Math.max(1, Number(battle.allyMaxHp?.[index]) || 1),
    position: Number(battle.allyPositions?.[index]) || 0,
    isEnemy: false,
  })).filter((defender) => defender.livingId > 0 && defender.hp > 0);

  // Guard-only battle modes already put their playable Guards in the ally
  // array and hide the player Hero. In ordinary battles, a Guard is a
  // separate HeroMsg, so it needs its own target entry without becoming a
  // troop turn.
  if (!['guard-expedition', 'guard-arena'].includes(String(battle.campaignType || ''))) {
    const sylph = battle.sylphActor;
    const sylphId = Number(sylph?.livingId) || 0;
    if (sylphId > 0 && Number(sylph.hp) > 0
      && !defenders.some((defender) => defender.livingId === sylphId)) {
      defenders.push({
        livingId: sylphId,
        index: -3,
        kind: 'sylph',
        hp: Math.max(0, Number(sylph.hp) || 0),
        maxHp: Math.max(1, Number(sylph.maxHp) || 1),
        position: Number(sylph.pos) || 0,
        isEnemy: false,
      });
    }
    const guard = battle.guardActor;
    const guardId = Number(guard?.livingId) || 0;
    if (guardId > 0 && Number(guard.hp) > 0
      && !defenders.some((defender) => defender.livingId === guardId)) {
      defenders.push({
        livingId: guardId,
        index: -2,
        kind: 'guard',
        hp: Math.max(0, Number(guard.hp) || 0),
        maxHp: Math.max(1, Number(guard.maxHp) || 1),
        position: Number(guard.pos) || 0,
        isEnemy: false,
      });
    }
    if (Number(battle.heroHp) > 0) {
      const heroPosition = Number(battle.heroPosition);
      defenders.push({
        livingId: PLAYER_HERO_LIVING_ID,
        index: -1,
        kind: 'hero',
        hp: Math.max(0, Number(battle.heroHp) || 0),
        maxHp: Math.max(1, Number(battle.heroMaxHp) || 1),
        position: isBattleFormationPosition(heroPosition) ? heroPosition : 2,
        isEnemy: false,
      });
    }
  }
  return defenders;
}

function enemySkillTargets(skill, battle, roster = enemyDefenderRoster(battle)) {
  if (Number(skill?.AcceptObject) === 17
    && /\bplayer first\b/i.test(String(skill?.Description_en || skill?.Description || ''))) {
    const character = roster.find((defender) => defender.kind === 'hero');
    if (character) return [character];
  }
  return skillDamageTargetIndexes(
    skill,
    roster.map((defender) => defender.hp),
    roster.map((defender) => defender.maxHp),
    roster.map((defender) => defender.position),
  ).map((index) => roster[index]).filter(Boolean);
}

module.exports = { enemyDefenderRoster, enemySkillTargets };
