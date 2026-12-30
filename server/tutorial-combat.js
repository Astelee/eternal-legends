'use strict';

const MAX_TUTORIAL_RAGE = 100;
const { isLabyrinthCampaign } = require('./labyrinth-drops');
// The bundled battle protocol identifies the single playable hero by its
// battle-local hero ID. This is independent of the SQLite account/user ID.
const LOCAL_BATTLE_PLAYER_HERO_ID = 1;

function isLocalBattlePlayerHeroOrder(battle, request) {
  const expectedHeroId = Number(battle && battle.playerHeroId)
    || LOCAL_BATTLE_PLAYER_HERO_ID;
  return Number(request && request.heroId) === expectedHeroId;
}

function updateTutorialRage(currentValue, skill, maxValue = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxValue) || 0));
  const current = Math.min(max, Math.max(0, Math.floor(Number(currentValue) || 0)));
  const cost = Number(skill && skill.Cost) || 0;
  const description = String(skill && (skill.Description_en || skill.Description) || '');
  const actionBonus = /gains an additional 2 Rage when taking action/i.test(description) ? 2 : 0;
  const desired = current + cost + actionBonus;
  const rage = Math.min(max, Math.max(0, desired));
  return {
    rage,
    spAdded: rage - current,
    cost,
    actionBonus,
    canUse: cost >= 0 || current >= Math.abs(cost),
  };
}

// Critical hits, blocks, resistances and penetrations live in the central
// core (server/combat-mechanics.js) — one implementation shared by every
// combat path. The crit helpers are re-exported here so existing imports
// keep working.
//
// The old crit pity timer (resolveTutorialBattleCrit / heroCritDrought,
// commit 16008c4) is REMOVED: it was an artificial guarantee added by us
// after four straight non-crit hero attacks, and no original data supports
// it — t_s_config has no pity row, the 4.2 client never references one,
// and the skill/buffer tables describe only attribute-based modifiers.
// Crit now depends only on the attacker's ForceHit, the defender's
// CriticalResistance and skill modifiers, exactly as the core computes.
const {
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
} = require('./combat-mechanics');

function queueTutorialHeroSkill(battle, requestedSkillId) {
  const skillId = Math.floor(Number(requestedSkillId) || 0);
  if (!battle || skillId <= 0) return false;
  battle.queuedHeroSkillId = skillId;
  if (battle.awaitingBlessingSkillInput) battle.queuedBlessingSkillId = skillId;
  return true;
}

function takeQueuedTutorialHeroSkill(battle) {
  if (!battle) return 0;
  const skillId = Math.floor(Number(battle.queuedBlessingSkillId)
    || Number(battle.queuedHeroSkillId) || 0);
  battle.queuedHeroSkillId = 0;
  battle.queuedBlessingSkillId = 0;
  if (skillId && battle.awaitingBlessingSkillInput) battle.awaitingBlessingSkillInput = false;
  return skillId;
}

// Rage left over from the previous battle, persisted in gameState.heroRage.
// Clamped to [0, maxRage]; a missing or corrupt value reads as 0.
// It is only written back by battles where rage accumulates (see
// rageAccumulatesInBattle below); other battles clear it.
function persistedHeroRage(gameState, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(gameState && gameState.heroRage) || 0)));
}

// Max rage (the bar's cap) for a hero: the base 100 plus the initial-rage
// bonus. The fashion "Initial Rage +N" (AttackType 23, e.g. +110 at
// fashion grade 200) raises BOTH the starting rage and the cap, so a
// maxed fashion starts at 110/210 instead of looking full at 100/100.
// Diego's rule (2026-12-30, corrected): the fashion initial rage is
// correct and must apply; only the carry-over between fights is
// restricted. `initialRage` is the hero's initial-rage bonus — the
// highest value across its sources (today only the fashion grants one
// server-side; if another source is added it feeds the same max here).
function heroMaxRage(initialRage) {
  return MAX_TUTORIAL_RAGE + Math.max(0, Math.floor(Number(initialRage) || 0));
}

// Starting rage for a battle: the hero's initial rage (fashion etc.) in
// every battle — or, where rage accumulates, the rage carried over from
// the previous battle, whichever is higher. Clamped to the hero's max
// rage. A new character with no fashion starts at 0.
function startingHeroRage(gameState, initialRage, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.min(max, Math.max(
    Math.floor(Number(initialRage) || 0),
    persistedHeroRage(gameState, max),
  ));
}

// Rage to persist when a battle ends (victory or defeat).
function clampHeroRage(value, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

// Guard rage (Diego's Forest report, 2026-12-30, problem 2): the guard's
// rage bar zeroed at the start of EVERY fight, even inside one
// multiplayer run, because the payload hard-coded sp: 0 and nothing ever
// persisted it. The guard has no initial-rage source (no fashion), so its
// starting rage is only what was carried over:
//   - inside one multiplayer run (same session.localReleaseCampaign) the
//     rage persists across the run's fights — that is the run-persisted
//     value, kept on the session, not in the account, so it resets when
//     the run ends;
//   - in accumulating battles (World Boss, Battlefield, Labyrinth,
//     tutorial — the same rule as the hero, see rageAccumulatesInBattle)
//     it persists in gameState.guardRage, mirroring heroRage.
function persistedGuardRage(gameState, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(gameState && gameState.guardRage) || 0)));
}

function clampGuardRage(value, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

function startingGuardRage({ gameState, runGuardRage, accumulates = false, maxRage = MAX_TUTORIAL_RAGE } = {}) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  const run = Math.max(0, Math.min(max, Math.floor(Number(runGuardRage) || 0)));
  const stored = accumulates ? persistedGuardRage(gameState, max) : 0;
  return Math.max(run, stored);
}

// Guard EX meter (Diego's Forest report, 2026-12-30, problem 2): the
// guard's awakening (EX) meter — awaken, 0–100, +10 per guard action — is
// a DIFFERENT meter from its rage (sp). The 7894a32 fix persisted only sp,
// so the EX meter always started at 0: guardBattlePayloadFor hard-codes
// upaniValue: 0 and guardActorStateFromPayload reads awaken from it. The
// EX button (E 0/100) therefore never held the fury built in the previous
// fight. The meter persists exactly like the rage: across the fights of
// one multiplayer run (session.localReleaseCampaign.guardAwaken) and, in
// accumulating battles, in gameState.guardAwaken. It caps at the same 100
// as the rage (MAX_GUARD_AWAKEN).
function persistedGuardAwaken(gameState, maxAwaken = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxAwaken) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(gameState && gameState.guardAwaken) || 0)));
}

function clampGuardAwaken(value, maxAwaken = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxAwaken) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

function startingGuardAwaken({ gameState, runGuardAwaken, accumulates = false, maxAwaken = MAX_TUTORIAL_RAGE } = {}) {
  const max = Math.max(0, Math.floor(Number(maxAwaken) || 0));
  const run = Math.max(0, Math.min(max, Math.floor(Number(runGuardAwaken) || 0)));
  const stored = accumulates ? persistedGuardAwaken(gameState, max) : 0;
  return Math.max(run, stored);
}

// Pet (Sylph) rage (Diego's report, 2026-12-30, ~17:49): the pet's fury
// never accumulated from one fight to the next inside one multiplayer
// run. Unlike the guard, the pet had NO persistence at all —
// tutorialBattlePayload never put an `sp` on the pet entry, so
// sylphActor.sp read `Number(pet.sp) || 0` = 0 at the start of EVERY
// fight, and finishTutorialBattle never saved it anywhere. The pet's
// rage persists exactly like the guard's rage: across the fights of one
// multiplayer run (session.localReleaseCampaign.sylphRage) and, in
// accumulating battles, in gameState.sylphRage. Cap is the same 100 as
// the guard's (the pet's rage updates clamp to MAX_TUTORIAL_RAGE in
// tutorialBattleAttack). There is no initial-rage source for the pet,
// so without a carried value it starts at 0.
function persistedSylphRage(gameState, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(gameState && gameState.sylphRage) || 0)));
}

function clampSylphRage(value, maxRage = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

function startingSylphRage({ gameState, runSylphRage, accumulates = false, maxRage = MAX_TUTORIAL_RAGE } = {}) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  const run = Math.max(0, Math.min(max, Math.floor(Number(runSylphRage) || 0)));
  const stored = accumulates ? persistedSylphRage(gameState, max) : 0;
  return Math.max(run, stored);
}

// Rage (fury / Awakening energy) accumulation policy — Diego's rule
// (2026-12-30, corrected): the hero starts every battle at its initial
// rage (the fashion "Initial Rage +N", or the highest value across its
// sources — today only the fashion grants one server-side), and the bar's
// cap rises with it: base 100 + initial rage, so a maxed fashion
// (grade 200, +110) starts at 110/210 instead of looking full at
// 100/100. Only the CARRY-OVER between fights is restricted: rage
// persists (accumulates) only in THREE places — the World Boss
// (campaignType 'world-boss'), the Battlefield (campaignType 'warfield')
// and the Labyrinth (a release campaign whose id is in
// LABYRINTH_CAMPAIGN_IDS: 8001 Forgotten Catacombs, 8101 Tormented
// Necropolis, 8301 Purgatory Crypt). Anywhere else the leftover rage is
// discarded at the end of the fight, so rage built in a campaign, Wilds
// or Sylph fight cannot leak into the next fight — not even into a World
// Boss entry.
//
// The tutorial keeps carry-over too, even though it is not one of the
// three: its scripted fights bank rage in one fight to afford the area
// skill (30811 Chuva de Fogo, cost 16) on the first turn of the next —
// the phase-1 Bear's first tap and the Tauren's first turn — verified by
// the 26/26 tutorial playthrough. A new character enters the tutorial at
// 0 anyway (no fashion, no stored rage), so the carry-over only moves
// rage the player earned inside the tutorial itself; it never makes a
// maxed character start a fight with a full bar.
//
// Why the bar looked full before: the cap stayed at the base 100 while
// the initial rage was 110, so 110 clamped to 100 and the bar showed
// 100/100. The a409b66 fix zeroed the starting rage outright — Diego
// corrected that (2026-12-30): the fashion initial rage is correct and
// must apply; the cap is what has to rise (100 + 110 = 210).
const RAGE_ACCUMULATING_CAMPAIGN_TYPES = new Set(['world-boss', 'warfield', 'tutorial']);
function isRageAccumulatingCampaignType(campaignType) {
  return RAGE_ACCUMULATING_CAMPAIGN_TYPES.has(String(campaignType || ''));
}
function rageAccumulatesInBattle(campaignType, campaignId) {
  return isRageAccumulatingCampaignType(campaignType) || isLabyrinthCampaign(campaignId);
}

// Max-rage bonus (AttackType 71, "Max Rage +N") from an actor's
// UseWay-2 skills: suite skills 242-246 carry +10..+30. The number is
// folded into the payload cap at build time (the seeded AT71 status is
// only a marker/buff-bar icon); reading the skill list here keeps the
// fold and the seeding on the same source. `skillFor` maps a skill id
// to its t_s_skilltemplate row; `bufferFor` maps a buffer id to its
// t_s_skillbuffertemplate row.
function rageCapBonusFromSkills(skillIds, { skillFor, bufferFor } = {}) {
  let sum = 0;
  for (const rawSkillId of Array.isArray(skillIds) ? skillIds : []) {
    const skill = typeof skillFor === 'function' ? skillFor(Number(rawSkillId)) : null;
    if (!skill || Number(skill.UseWay) !== 2) continue;
    for (const rawBufferId of String(skill.BufferIds || '').split(/[|,;]/)) {
      const bufferId = Number(rawBufferId);
      if (!Number.isInteger(bufferId) || bufferId <= 0) continue;
      const buffer = typeof bufferFor === 'function' ? bufferFor(bufferId) : null;
      if (!buffer || Number(buffer.AttackType) !== 71) continue;
      sum += Math.max(0, Number(buffer.AttackValue) || 0);
    }
  }
  return sum;
}

module.exports = {
  MAX_TUTORIAL_RAGE,
  LOCAL_BATTLE_PLAYER_HERO_ID,
  isLocalBattlePlayerHeroOrder,
  updateTutorialRage,
  queueTutorialHeroSkill,
  takeQueuedTutorialHeroSkill,
  persistedHeroRage,
  heroMaxRage,
  rageCapBonusFromSkills,
  startingHeroRage,
  clampHeroRage,
  persistedGuardRage,
  clampGuardRage,
  startingGuardRage,
  persistedGuardAwaken,
  clampGuardAwaken,
  startingGuardAwaken,
  persistedSylphRage,
  clampSylphRage,
  startingSylphRage,
  isRageAccumulatingCampaignType,
  rageAccumulatesInBattle,
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
};
