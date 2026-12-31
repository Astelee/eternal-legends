'use strict';

// Audit Fase 6, §9: the 4-piece Origin Relic suit skills in combat.
// The skills are already wired into the hero's combat skill list
// (heroCombatSkillIdsForAccount, via originRelicSuitBonuses activeSets
// with pieces >= 4), but their buffers had no executor — the marker
// attack types (6600021/6600121) are not in battlePassiveSkillEffects'
// supportedAttackTypes, so the skills were dropped at seeding.
//
//   Saintbone 660002 "Nether Saintbone II": "Gain 1 stack of
//     [Saintbone] on action. After 3 stacks, reduce Rage cost and
//     cooldown of the next skill by 40%." Buffer 6600021 (AT 6600021,
//     ValidCount -1) -> talent effect 6600021 EffBufferIds [6600022] ->
//     stack marker 6600022 (AT 0, ValidCount 3, PressCount 3). The
//     payoff buffers 6600023/6600024 (ValidCount 2) carry the -40%:
//     talent effect 6600023 EffSpPercent -40 (rage cost), 6600024
//     EffCdPercent -40 (cooldown).
//   Thornblood 660012 "Torment Thornblood II": "Gain 1 stack of
//     [Thornblood] each time you act. After 3 stacks of [Thornblood],
//     restore 5% of your Max HP and remove 2 debuffs from yourself."
//     Buffer 6600121 (AT 6600121, ValidCount -1) -> talent effect
//     6600121 EffBufferIds [6600122] -> stack marker 6600122 (AT 20,
//     ValidCount 3, PressCount 3 — the marker carries no damage value,
//     it is only the stack counter).
//
// Mechanics (from the official buffers, not the descriptions):
//   - One stack per hero action (basic attack or skill cast), added
//     AFTER the strike resolves — the triggering action does not
//     benefit, like the Sylph on-act passives.
//   - At 3 stacks the stacks reset and the payoff fires:
//     Saintbone sets a battle-scoped discount (rage -40%, cooldown
//     -40%) consumed by the NEXT non-basic skill cast; it expires if
//     not used within the payoff buffers' ValidCount (2 rounds).
//     Thornblood heals 5% of max HP and dispels 2 debuffs at once.
//   - The discount is a battle object field, not a status: the
//     AT11/AT22 rage-discount statuses are one-shot triggers consumed
//     by applyEnemyRage, and the talent-effect totals only know the
//     cast skill's own rows — neither can carry a "next skill" discount
//     granted by an earlier action.
const { originRelicSuitBonuses } = require('./origin-relic');

const RELIC_SAINTBONE_SKILL_ID = 660002;
const RELIC_THORNBLOOD_SKILL_ID = 660012;

// Stack marker buffer id + payoff data per suit skill, from the
// official 4.2 buffer / talent-effect rows.
const RELIC_BATTLE_SKILLS = new Map([
  [RELIC_SAINTBONE_SKILL_ID, {
    markerBufferId: 6600022,
    stackCap: 3,
    stackDurationRounds: 3,
    payoff: {
      kind: 'saintbone',
      ragePercent: -40,
      cooldownPercent: -40,
      durationRounds: 2,
      payoffBufferIds: [6600023, 6600024],
    },
  }],
  [RELIC_THORNBLOOD_SKILL_ID, {
    markerBufferId: 6600122,
    stackCap: 3,
    stackDurationRounds: 3,
    payoff: {
      kind: 'thornblood',
      healPercent: 5,
      dispelCount: 2,
    },
  }],
]);

// The 4-piece suit skills the account has equipped (effectId of each
// active set with >= 4 pieces), limited to the two battle skills.
function equippedRelicBattleSkillIds(account, originRelicTables) {
  if (!account) return [];
  const activeSets = originRelicSuitBonuses(
    account.gameState || {}, originRelicTables || {},
  ).activeSets || [];
  return activeSets
    .filter((entry) => Number(entry.pieces) >= 4)
    .map((entry) => Number(entry.effectId) || 0)
    .filter((skillId) => RELIC_BATTLE_SKILLS.has(skillId));
}

// The live Saintbone discount on the battle, or null. An expired
// discount (past its payoff ValidCount of 2 rounds) is cleared.
function liveRelicSaintboneDiscount(battle) {
  if (!battle || typeof battle !== 'object') return null;
  const discount = battle.relicSaintboneDiscount;
  if (!discount || typeof discount !== 'object') return null;
  const round = Math.max(0, Number(battle.round) || 0);
  if (round > Number(discount.expiresRound)) {
    battle.relicSaintboneDiscount = null;
    return null;
  }
  return discount;
}

// Applies one stack of each equipped relic suit skill after the hero
// has acted. Returns { clientBuffers, payoffs }: the client-buffer
// entries for this action's AttackOrderMsg (pressedNum = stack count
// after applying; at the payoff the Saintbone payoff buffers ride
// instead) and the payoffs to execute (Saintbone sets the discount
// itself; Thornblood returns { kind: 'thornblood' } for the caller to
// heal + dispel, because the heal/dispel helpers live in index.js).
function applyRelicOnActStacks(battle, skillIds) {
  const clientBuffers = [];
  const payoffs = [];
  if (!battle || typeof battle !== 'object') return { clientBuffers, payoffs };
  const round = Math.max(0, Number(battle.round) || 0);
  battle.relicStacks = (battle.relicStacks && typeof battle.relicStacks === 'object')
    ? battle.relicStacks : {};
  for (const skillId of skillIds || []) {
    const config = RELIC_BATTLE_SKILLS.get(Number(skillId) || 0);
    if (!config) continue;
    const stacks = Math.min(config.stackCap,
      (Number(battle.relicStacks[skillId]) || 0) + 1);
    if (stacks < config.stackCap) {
      battle.relicStacks[skillId] = stacks;
      clientBuffers.push({
        bufferId: config.markerBufferId,
        templateId: config.markerBufferId,
        sourceId: 1,
        targetId: 1,
        curTurn: config.stackDurationRounds,
        execFrame: 0,
        seeType: 0,
        exeWay: 1,
        pressedNum: stacks,
        damage: [],
        maxTurn: config.stackDurationRounds,
        unSkillIds: [],
        isPermanent: false,
        curRound: 2,
        maxRound: 2,
        level: 1,
      });
      continue;
    }
    // 3 stacks: reset and fire the payoff.
    battle.relicStacks[skillId] = 0;
    if (config.payoff.kind === 'saintbone') {
      battle.relicSaintboneDiscount = {
        ragePercent: config.payoff.ragePercent,
        cooldownPercent: config.payoff.cooldownPercent,
        expiresRound: round + config.payoff.durationRounds - 1,
        grantedRound: round,
      };
      for (const payoffBufferId of config.payoff.payoffBufferIds) {
        clientBuffers.push({
          bufferId: payoffBufferId,
          templateId: payoffBufferId,
          sourceId: 1,
          targetId: 1,
          curTurn: config.payoff.durationRounds,
          execFrame: 0,
          seeType: 0,
          exeWay: 1,
          pressedNum: 1,
          damage: [],
          maxTurn: config.payoff.durationRounds,
          unSkillIds: [],
          isPermanent: false,
          curRound: 2,
          maxRound: 2,
          level: 1,
        });
      }
    } else if (config.payoff.kind === 'thornblood') {
      clientBuffers.push({
        bufferId: config.markerBufferId,
        templateId: config.markerBufferId,
        sourceId: 1,
        targetId: 1,
        curTurn: config.stackDurationRounds,
        execFrame: 0,
        seeType: 0,
        exeWay: 1,
        pressedNum: config.stackCap,
        damage: [],
        maxTurn: config.stackDurationRounds,
        unSkillIds: [],
        isPermanent: false,
        curRound: 2,
        maxRound: 2,
        level: 1,
      });
      payoffs.push({ kind: 'thornblood', skillId });
    }
  }
  return { clientBuffers, payoffs };
}

module.exports = {
  RELIC_SAINTBONE_SKILL_ID,
  RELIC_THORNBLOOD_SKILL_ID,
  RELIC_BATTLE_SKILLS,
  applyRelicOnActStacks,
  equippedRelicBattleSkillIds,
  liveRelicSaintboneDiscount,
};
