'use strict';

// Daily Target ("Meta de hoje") — the main-screen panel that was empty
// in Eternal Legends while the original Wartune fills it with the
// day's goals and their progress (Lar, Catacumbas Esquecidas, Arena
// Solo, Masmorra MJ, Torre dos Reis, O Pináculo, Missão de Recompensa).
//
// Root cause: the client only renders what the server pushes. It
// listens for opcode 4883 (U_C_DAILY_TARGET_LIST) and decodes a
// DailyTargetList { list: [{ systemId, value, maxValue }] }; the
// server never sent that packet, so the model stayed empty and the
// panel showed only its header. Nothing on the client side is broken
// — the panel, the DailyTargetItem renderer and the t_s_dailytarget
// config (19 SystemID -> TemplateID rows) are all in the bundle.
//
// value is the number DONE today, maxValue the daily total. The
// client displays the remainder as "Tentativas (maxValue - value /
// maxValue)" and sorts unfinished goals first, so value must be the
// used count, not the remaining one.
//
// Every resolver below is read-only and reads the same state the game
// itself uses for that system — no value is invented. A system whose
// daily progress the server does not track is left out of the list
// (the client only renders what it receives) and is reported in
// `unmapped` so the gap is visible instead of filled with a guess.
// Systems the player has not unlocked yet (grade < ShowGrades in
// t_s_systemopen) are also left out, matching the original: at Lv. 46
// only the seven goals whose ShowGrades is <= 46 appear.
//
// Mapped systems (value = done today / maxValue = daily total):
//   127 Lar — home-tree waterings today / 3 (HOME_TREE_DAILY_WATER_LIMIT)
//   152 Arena Solo — solo-arena challenges today / 50 (SOLO_ARENA_DAILY_ATTEMPTS)
//   153 Arena de Silfo — sylph-arena attempts used today / daily + bought
//   154 Missão de Recompensa — bounty missions completed today / 20
//   151 Masmorra MJ — multiplayer reward attempts used today / daily pool
//   15101 Torre dos Reis — spire trials used today / daily trials
//
// Not mapped (no server-side daily counter to read — see the report):
//   131 Catacumbas Esquecidas, 132 Necrópole, 156 Domínio,
//   15102 O Pináculo, 149 Trilha do Céu, 165 Aventura de Navegação,
//   167 Torre da Confusão, 159 Expedição de Guardas,
//   160 Recrutamento de Guarda, 161 Arena de Guardas,
//   182 Patrulha da Guarda, 123 Astrologia, 155 Missão.

const {
  multiplayerCampaignAttemptState,
} = require('./multiplayer-campaign-attempts');
const {
  spireRewardAttemptPlayerFields,
} = require('./spire-reward-attempts');
const {
  bountyDailyCount,
  MAX_BOUNTY_COMPLETIONS_PER_DAY,
} = require('./offer-rewards');
const {
  HOME_TREE_DAILY_WATER_LIMIT,
} = require('./farm-trees');

const SOLO_ARENA_DAILY_ATTEMPTS = 50;
const SYLPH_ARENA_RESET_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function nonNegativeInt(value, fallback = 0) {
  const number = Math.floor(Number(value));
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function utcDateKey(value = Date.now()) {
  return new Date(Number(value)).toISOString().slice(0, 10);
}

// Same day key as soloArenaDayKey in server/index.js (server-local
// calendar date).
function soloArenaDayKey(timestamp = Date.now()) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Same day key as sylphArenaDayKey in server/index.js (05:00 reset in
// the server timezone).
function sylphArenaDayKey(timestamp = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: SYLPH_ARENA_RESET_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
  const localMidnight = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const resetDate = new Date(localMidnight - (Number(parts.hour) < 5 ? 86_400_000 : 0));
  return resetDate.toISOString().slice(0, 10);
}

function gameStateOf(account) {
  return (account && account.gameState && typeof account.gameState === 'object')
    ? account.gameState : {};
}

function resolveHome(account, nowMs) {
  const home = gameStateOf(account).homeTree;
  const isToday = home && typeof home === 'object'
    && String(home.dateKey || '') === utcDateKey(nowMs);
  return {
    value: isToday ? nonNegativeInt(home.waterCount, 0, HOME_TREE_DAILY_WATER_LIMIT) : 0,
    maxValue: HOME_TREE_DAILY_WATER_LIMIT,
  };
}

function resolveSoloArena(account, nowMs) {
  const arena = gameStateOf(account).soloArena;
  const isToday = arena && typeof arena === 'object'
    && String(arena.dayKey || '') === soloArenaDayKey(nowMs);
  return {
    value: isToday ? nonNegativeInt(arena.challengeCount) : 0,
    maxValue: SOLO_ARENA_DAILY_ATTEMPTS,
  };
}

function resolveSylphArena(account, nowMs, options = {}) {
  const state = gameStateOf(account).petChallenge;
  const dailyAttempts = Math.max(0, nonNegativeInt(options.sylphArenaDailyAttempts, 10));
  if (!state || typeof state !== 'object') return { value: 0, maxValue: dailyAttempts };
  const isToday = String(state.dailyDate || '') === sylphArenaDayKey(nowMs)
    || (!state.dailyDate
      && (nonNegativeInt(state.attemptsUsed) > 0 || nonNegativeInt(state.extraAttempts) > 0));
  return {
    value: isToday ? nonNegativeInt(state.attemptsUsed) : 0,
    maxValue: dailyAttempts + (isToday ? nonNegativeInt(state.extraAttempts) : 0),
  };
}

function resolveBounty(account, nowMs) {
  return {
    value: bountyDailyCount(gameStateOf(account), nowMs),
    maxValue: MAX_BOUNTY_COMPLETIONS_PER_DAY,
  };
}

function resolveMultiplayer(account, nowMs) {
  const attempts = multiplayerCampaignAttemptState(gameStateOf(account), nowMs);
  return {
    value: Math.max(0, nonNegativeInt(attempts.campaignMaxcount) - nonNegativeInt(attempts.campaignCount)),
    maxValue: Math.max(0, nonNegativeInt(attempts.campaignMaxcount)),
  };
}

function resolveSpire(account, nowMs) {
  const fields = spireRewardAttemptPlayerFields(gameStateOf(account), nowMs);
  return {
    value: Math.max(0, nonNegativeInt(fields.trialCount)),
    maxValue: Math.max(0, nonNegativeInt(fields.trialMaxCount)),
  };
}

const RESOLVERS = Object.freeze({
  127: resolveHome,
  151: resolveMultiplayer,
  152: resolveSoloArena,
  153: resolveSylphArena,
  154: resolveBounty,
  15101: resolveSpire,
});

function dailyTargetList(account, options = {}, nowMs = Date.now()) {
  const rows = Array.isArray(options.dailyTargetRows) ? options.dailyTargetRows : [];
  const systemOpen = new Map((Array.isArray(options.systemOpenRows) ? options.systemOpenRows : [])
    .map((row) => [nonNegativeInt(row.SystemID), row]));
  const grade = Math.max(1, nonNegativeInt(account && account.grade, 1));
  const list = [];
  const unmapped = [];
  for (const row of rows) {
    const systemId = nonNegativeInt(row.SystemID);
    if (!systemId) continue;
    const open = systemOpen.get(systemId);
    const showGrades = open ? nonNegativeInt(open.ShowGrades, 1) : 1;
    if (grade < showGrades) continue;
    const resolver = RESOLVERS[systemId];
    if (!resolver) {
      unmapped.push({
        systemId,
        name: (open && (open.IconName_pt || open.IconName_en)) || `Sistema ${systemId}`,
        templateId: nonNegativeInt(row.TemplateID),
      });
      continue;
    }
    const resolved = resolver(account, nowMs, options);
    const value = Math.max(0, nonNegativeInt(resolved.value));
    const maxValue = Math.max(0, nonNegativeInt(resolved.maxValue));
    if (maxValue <= 0) continue;
    list.push({
      systemId,
      value: Math.min(value, maxValue),
      maxValue,
      templateId: nonNegativeInt(row.TemplateID),
      name: (open && (open.IconName_pt || open.IconName_en)) || `Sistema ${systemId}`,
    });
  }
  list.sort((a, b) => a.templateId - b.templateId);
  return { list, unmapped };
}

module.exports = {
  DAILY_TARGET_LIST_OPCODE: 4883,
  SOLO_ARENA_DAILY_ATTEMPTS,
  dailyTargetList,
  resolveHome,
  resolveSoloArena,
  resolveSylphArena,
  resolveBounty,
  resolveMultiplayer,
  resolveSpire,
};
