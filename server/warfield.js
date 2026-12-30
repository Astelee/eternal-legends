'use strict';

// Local Warfield (Campo de Batalha) — the single-realm Battlefield, fought
// against bot opponents.
//
// Why this exists: the client has the full Battlefield UI (the Arena card
// "Campo de Batalha", the RvrBattleWnd window, the PvP select flow), but the
// server answered every Warfield opcode with an "unavailable in the local
// realm" stub — C_CHECK_WARFIELD_COUNT (8599) always said "no free attempts",
// C_ENTER_WARFIELD (8332) was refused, and PlayerMsg never carried
// `warFieldCount`, so the client always showed 0 battles done. The result
// was that there was effectively no Battlefield at all ("não tem campo de
// batalha"), even for a max-grade character.
//
// This module implements the local version: one free attempt per day
// (WarField_MaxCount = 1, from t_s_config), matched against a bot opponent
// from the player's level bracket (t_s_battlefieldtemplate), fought through
// the existing local battle engine (the same BattlePrepareMsg /
// finishTutorialBattle machinery as the Guild Battle PvP), and settled with
// the configured honor rewards (Battlefield_VictorySettlementRewards /
// Battlefield_FailSettlementRewards). There is no cross-realm opponent on a
// single local realm, so the opponent is a bot scaled to the player's own
// battle power — the same approach the Sylph Arena uses for its training
// opponents.
//
// Two deliberate deviations from the official data, so the mode is actually
// playable on this private realm:
// 1. The client gates the Battlefield card at level 30 (ar.RVR = 30 in the
//    bundle). The warfield-client-patch lowers that gate to 1, so a new
//    character can enter. The bracket lookup below still works for any
//    grade: below 30 it uses the first bracket (30-39) and the bot is
//    generated at the player's own grade, so the fight is fair.
// 2. The official Battlefield only opens 13:00-23:20 in 20-minute windows
//    (t_s_campaign Types 5, campaigns 4001-4011). The client only uses the
//    schedule to display which session is nearest — the enter flow itself
//    only checks the attempt count — so the local Warfield accepts entries
//    at any hour. No schedule push is needed.
//
// State lives in `account.gameState.warfield`, the same pattern as the
// leftover rage (`heroRage`) and the Sylph Arena (`petChallenge`):
// { dailyDate, attemptsUsed, wins, losses, honor }.

const WARFIELD_DAILY_ATTEMPTS_DEFAULT = 1;

// Bot names for the local Battlefield (pt-BR). The pick is deterministic
// per (userId, attemptsUsed) so the opponent varies across attempts.
const WARFIELD_BOT_NAMES = [
  'Guerreiro da Arena',
  'Arqueira da Arena',
  'Mago da Arena',
  'Campeão da Arena',
  'Desafiante da Arena',
  'Lutador da Arena',
  'Guardião da Arena',
  'Veterano da Arena',
];

const WARFIELD_BOT_JOBS = [1, 2, 3];

function warfieldDayKey(timestamp = Date.now()) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function warfieldLimits(releaseConfigGet) {
  const get = typeof releaseConfigGet === 'function'
    ? releaseConfigGet
    : (key) => (releaseConfigGet && typeof releaseConfigGet.get === 'function'
      ? releaseConfigGet.get(key) : undefined);
  const dailyAttempts = Math.max(0, Math.floor(Number(get('WarField_MaxCount')) || WARFIELD_DAILY_ATTEMPTS_DEFAULT));
  return { dailyAttempts };
}

function nonNegativeInt(value) {
  const n = Math.floor(Number(value) || 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function warfieldState(account, timestamp = Date.now()) {
  const existing = account && account.gameState && account.gameState.warfield
    && typeof account.gameState.warfield === 'object' ? account.gameState.warfield : {};
  const today = warfieldDayKey(timestamp);
  const isToday = String(existing.dailyDate || '') === today;
  return {
    ...existing,
    dailyDate: today,
    attemptsUsed: isToday ? nonNegativeInt(existing.attemptsUsed) : 0,
    wins: nonNegativeInt(existing.wins),
    losses: nonNegativeInt(existing.losses),
    honor: nonNegativeInt(existing.honor),
  };
}

function warfieldRemaining(state, limits) {
  const max = Math.max(0, Math.floor(Number(limits && limits.dailyAttempts) || 0));
  return Math.max(0, max - nonNegativeInt(state && state.attemptsUsed));
}

function warfieldBracketForGrade(grade, templates) {
  const rows = Array.isArray(templates) ? templates : [];
  const g = Math.max(1, Math.floor(Number(grade) || 1));
  const match = rows.find((row) => g >= Math.floor(Number(row.LevelLowerLimit) || 0)
    && g <= Math.floor(Number(row.LevelUpperLimit) || 0));
  if (match) return match;
  // Below the first bracket (or above the last): use the closest bracket so
  // a low-level character still gets a fight; the bot itself is generated
  // at the player's own grade, so the bracket only picks the battlefield id.
  const sorted = [...rows].sort((a, b) => Number(a.LevelLowerLimit) - Number(b.LevelLowerLimit));
  if (!sorted.length) return null;
  if (g < Number(sorted[0].LevelLowerLimit)) return sorted[0];
  return sorted[sorted.length - 1];
}

function parseWarfieldRewardList(value) {
  return String(value || '').split('|').map((part) => {
    const [itemId, count] = String(part || '').split(',').map((piece) => Math.floor(Number(piece) || 0));
    return { itemId, count };
  }).filter((entry) => entry.itemId > 0 && entry.count > 0);
}

function warfieldSettlementRewards(won, releaseConfigGet) {
  const get = typeof releaseConfigGet === 'function'
    ? releaseConfigGet
    : (key) => (releaseConfigGet && typeof releaseConfigGet.get === 'function'
      ? releaseConfigGet.get(key) : undefined);
  const key = won ? 'Battlefield_VictorySettlementRewards' : 'Battlefield_FailSettlementRewards';
  return parseWarfieldRewardList(get(key));
}

// Insignia (208001) is the Battleground honor reward: 160 on a win,
// 60 on a loss (Battlefield_Victory/FailSettlementRewards). The Double
// Honor Scroll (item buff 2048, grade 100 = +100%) doubles that Insignia
// grant; the other settlement items are not honor and are untouched.
const WARFIELD_HONOR_ITEM_ID = 208001;

function applyWarfieldHonorBonus(rewards, honorBonusPercent) {
  const bonus = Math.max(0, Math.floor(Number(honorBonusPercent) || 0));
  const list = (Array.isArray(rewards) ? rewards : []).map((reward) => ({ ...reward }));
  if (!bonus) return list;
  return list.map((reward) => (Number(reward.itemId) === WARFIELD_HONOR_ITEM_ID
    ? { ...reward, count: Math.floor(Number(reward.count) * (100 + bonus) / 100) }
    : reward));
}

function warfieldBotPick(userId, grade, attemptIndex) {
  const seed = Math.max(0, Math.floor(Number(userId) || 0))
    + Math.max(0, Math.floor(Number(attemptIndex) || 0)) * 7
    + Math.max(1, Math.floor(Number(grade) || 1)) * 13;
  return {
    job: WARFIELD_BOT_JOBS[seed % WARFIELD_BOT_JOBS.length],
    name: WARFIELD_BOT_NAMES[seed % WARFIELD_BOT_NAMES.length],
  };
}

module.exports = {
  WARFIELD_DAILY_ATTEMPTS_DEFAULT,
  WARFIELD_BOT_NAMES,
  WARFIELD_BOT_JOBS,
  warfieldDayKey,
  warfieldLimits,
  warfieldState,
  warfieldRemaining,
  warfieldBracketForGrade,
  parseWarfieldRewardList,
  warfieldSettlementRewards,
  WARFIELD_HONOR_ITEM_ID,
  applyWarfieldHonorBonus,
  warfieldBotPick,
};
