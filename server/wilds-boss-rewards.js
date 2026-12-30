'use strict';

// Wilds boss / elite / common-monster kill rewards (MapBoss panel, "Mina de
// Tesouro").
//
// Root cause of the "killed a boss and got nothing" report: a Wilds victory
// used to send BattleReportMsg with baseItem: [] and goldBonus: 0, and the
// only post-battle settlement was the gold-mine occupation. The release data
// DOES define what each monster drops: every Type 4 (boss), Type 5 (elite)
// and Type 6 (common) row of t_s_mapphysicposition carries its loot table in
// Property1, as a DropId of t_s_dropitem (for example the Nv. 160
// [CHEFÃO]Besta do Vento Quimera, row 419, drops DropId 107382: 24x Pedra
// Misteriosa + 500.000 gold guaranteed, plus weighted/chance rows). Nothing
// ever read that field. This module resolves the tier, the drop table and the
// daily reward-attempt ledger; server/index.js wires it into the Wilds
// battle finish, reusing the existing drop roller (selectDropItemsById) and
// the existing bag-or-mail grant (grantEmbattleDrops), so no drop table or
// item value is changed here.
//
// Reward attempts mirror the maxima the bundled client shows in the MapBoss
// panel ("Tentativas de Recompensas: Comum 0/5, Elite 0/3, CHEFÃO 0/1"):
// 5 common, 3 elite and 1 boss reward per day. The client renders
// used/max; the server used to always report 0 used. The MapBossMsg counts
// follow the bosslist `type` field (1 = boss, 2 = elite, 3 = common), so
// count1 is the boss count, count2 the elite count and count3 the common
// count.

const { selectDropItemsById } = require('./campaign-drops');

const WILDS_BOSS_REWARD_ATTEMPT_LIMITS = Object.freeze({
  boss: 1,
  elite: 3,
  common: 5,
});

// MapBossMsg type (row.Type - 3) -> tier, in the same order the boss list is
// served: Type 4 is the boss, Type 5 the elite, Type 6 the common monster.
const WILDS_BOSS_TIER_BY_TYPE = Object.freeze({
  4: 'boss',
  5: 'elite',
  6: 'common',
});

const WILDS_BOSS_TIER_BY_MAP_BOSS_TYPE = Object.freeze({
  1: 'boss',
  2: 'elite',
  3: 'common',
});

// Nameplate prefixes exactly as the client renders them on the world map
// ("[CHEFÃO]Besta do Vento Quimera Nv. 160",
// "[Monstro de Elite]Rei Lagarto Sangrento Nv. 30").
const WILDS_BOSS_TIER_NAME_PREFIX = Object.freeze({
  boss: '[CHEFÃO]',
  elite: '[Monstro de Elite]',
  common: '',
});

function wildsBossTierForRow(row) {
  if (!row) return null;
  return WILDS_BOSS_TIER_BY_TYPE[Math.floor(Number(row.Type) || 0)] || null;
}

function wildsBossTierForMapBossType(mapBossType) {
  return WILDS_BOSS_TIER_BY_MAP_BOSS_TYPE[Math.floor(Number(mapBossType) || 0)] || null;
}

function wildsBossDropIdForRow(row) {
  const dropId = Math.floor(Number(row && row.Property1) || 0);
  return dropId > 0 ? dropId : 0;
}

function wildsBossDisplayName(row) {
  const tier = wildsBossTierForRow(row);
  const name = String((row && (row.Name_pt || row.Name_en || row.Name)) || '').trim()
    || 'Wilds monster';
  const grade = Math.max(1, Math.floor(Number(row && row.Grade) || 1));
  return {
    tier,
    name,
    grade,
    prefix: tier ? WILDS_BOSS_TIER_NAME_PREFIX[tier] : '',
    fullName: tier && WILDS_BOSS_TIER_NAME_PREFIX[tier]
      ? `${WILDS_BOSS_TIER_NAME_PREFIX[tier]} ${name}`
      : name,
  };
}

// Roll the monster's release loot table (t_s_dropitem DropId from the row's
// Property1) with the existing drop roller: AppearType 1 rows are
// guaranteed, type 4 rows are one weighted pick, type 3 rows are
// independent Random / 100.000 chances. Returns [] when the row has no
// configured table, never null.
function selectWildsBossDrops(row, dropItems, random = Math.random, selectionOptions = {}) {
  const dropId = wildsBossDropIdForRow(row);
  if (!dropId) return [];
  const selected = selectDropItemsById(dropId, dropItems, random, selectionOptions);
  return Array.isArray(selected) ? selected : [];
}

function wildsBossRewardAttemptDayKey(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return new Date(timestamp).toISOString().slice(0, 10);
}

function wildsBossRewardAttemptState(gameState = {}, nowMs = Date.now()) {
  const day = wildsBossRewardAttemptDayKey(nowMs);
  const stored = gameState && gameState.wildsBossRewardAttempts;
  const used = stored && stored.day === day ? stored : null;
  const count = (tier) => Math.max(0, Math.min(
    WILDS_BOSS_REWARD_ATTEMPT_LIMITS[tier],
    Math.floor(Number(used && used[tier]) || 0),
  ));
  return {
    day,
    boss: count('boss'),
    elite: count('elite'),
    common: count('common'),
  };
}

// MapBossMsg counts, in bosslist `type` order: count1 = boss, count2 =
// elite, count3 = common. These are the "used" half of the panel's
// used/max display (Comum 0/5, Elite 0/3, CHEFÃO 0/1).
function wildsBossRewardAttemptCounts(gameState = {}, nowMs = Date.now()) {
  const state = wildsBossRewardAttemptState(gameState, nowMs);
  return { count1: state.boss, count2: state.elite, count3: state.common };
}

function wildsBossRewardAttemptsRemaining(gameState = {}, tier, nowMs = Date.now()) {
  const limit = WILDS_BOSS_REWARD_ATTEMPT_LIMITS[tier];
  if (!limit) return 0;
  const state = wildsBossRewardAttemptState(gameState, nowMs);
  return Math.max(0, limit - Number(state[tier] || 0));
}

function consumeWildsBossRewardAttempt(gameState = {}, tier, nowMs = Date.now()) {
  const limit = WILDS_BOSS_REWARD_ATTEMPT_LIMITS[tier];
  const attempts = wildsBossRewardAttemptState(gameState, nowMs);
  if (!limit) return { ok: false, reason: 'not-a-boss-tier', attempts };
  if (Number(attempts[tier] || 0) >= limit) {
    return { ok: false, reason: 'no-reward-attempts', attempts };
  }
  const next = { ...attempts, [tier]: Number(attempts[tier] || 0) + 1 };
  return {
    ok: true,
    attempts: next,
    gameState: {
      ...(gameState || {}),
      wildsBossRewardAttempts: {
        day: next.day,
        boss: next.boss,
        elite: next.elite,
        common: next.common,
      },
    },
  };
}

// Global (world-channel) kill announcement, in the client's pt-BR. Only
// bosses and elites are announced: common monsters respawn a hundred at a
// time and would flood the world chat. Returns null for anything that must
// not be announced (common monsters, unknown rows).
function wildsBossKillAnnouncementText(killerName, row) {
  const display = wildsBossDisplayName(row);
  if (!display.tier || display.tier === 'common') return null;
  const killer = String(killerName || '').trim();
  if (!killer) return null;
  return `${killer} derrotou ${display.fullName} Nv. ${display.grade}!`;
}

module.exports = {
  WILDS_BOSS_REWARD_ATTEMPT_LIMITS,
  wildsBossTierForRow,
  wildsBossTierForMapBossType,
  wildsBossDropIdForRow,
  wildsBossDisplayName,
  selectWildsBossDrops,
  wildsBossRewardAttemptDayKey,
  wildsBossRewardAttemptState,
  wildsBossRewardAttemptCounts,
  wildsBossRewardAttemptsRemaining,
  consumeWildsBossRewardAttempt,
  wildsBossKillAnnouncementText,
};
