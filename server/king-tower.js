'use strict';

// King Tower (Torre dos Reis) — campaigns 8200 (Easy), 8202 (Normal),
// 8203 (Hard) and 8204 (Hero).
//
// How the shipped data models the tower:
// - Each difficulty is one single-map release campaign (MapFileId 8201) with
//   6 nodes: an entry (MasterType 40) and 5 boss floors (MasterType 61 for
//   floors 1-4, MasterType 42 for floor 5), ALL at the same coordinates
//   (1589,669), AI CNKingTowerBossAi, Param1 = 1, Param2 = floor (1-5).
// - The boss nodes ship with EMPTY Heros/Soldiers: the defender is not a
//   monster template. It lives in t_s_kingtowerboss (12 rows, all nicknamed
//   "Shadow-King's Soul"): OrderId 1-12, grades 70-79, FightCapacity
//   112,838-145,678, Jobs 1/2/3 (4 each), full stats, a SuiteSkill list and
//   an Avata appearance string.
// - The defender roster is 4 difficulties x 3 defenders: Hero gets the 3
//   strongest bots (OrderId 1-3), Hard 4-6, Normal 7-9, Easy 10-12 (weakest).
//   That matches Diego's description: bots on day 1, and later the 3
//   strongest players on the server defend the tower.
// - Rewards are the difficulty DropIds in t_s_dropitem: 2131002 (Easy),
//   2131003 (Normal), 2131004 (Hard), 2131005 (Hero) — each guaranteed
//   (AppearType 1, Random 100) and each containing Shadow Souls
//   (templateId 2131001, "Alma Sombria"): 3 / 5 / 7 / 10 per floor clear.
// - The client reads U_C_KING_INFO = 4900 (KingTowerInfoMsg: enterCount,
//   currentIndex, maxIndex, campaignId, currentStep, rewardCount) and shows
//   the clear toast "You have cleared Tower of Kings ({0}) Level {1} — You
//   obtained Shadow Soul x{2}" when rewardCount > 0.
//
// This module is pure (no index.js dependencies): predicates, defender
// selection, and the per-account daily King Tower state kept in
// gameState.kingTower (entries, rewarded floors and max floor per campaign,
// rolled over on the UTC day boundary).

const KING_TOWER_CAMPAIGN_IDS = Object.freeze([8200, 8202, 8203, 8204]);
const KING_TOWER_DIFFICULTY_BY_CAMPAIGN = Object.freeze({
  8200: 1, 8202: 2, 8203: 3, 8204: 4,
});
const KING_TOWER_PREVIOUS_CAMPAIGN = Object.freeze({
  8202: 8200, 8203: 8202, 8204: 8203,
});
const KING_TOWER_DIFFICULTY_NAMES = Object.freeze({
  1: 'Easy', 2: 'Normal', 3: 'Hard', 4: 'Hero',
});
const KING_TOWER_REWARD_DROP_ID_BY_DIFFICULTY = Object.freeze({
  1: 2131002, 2: 2131003, 3: 2131004, 4: 2131005,
});
const KING_TOWER_SHADOW_SOUL_TEMPLATE_ID = 2131001;
const KING_TOWER_BOSS_AI = 'CNKingTowerBossAi';
const KING_TOWER_DEFENDER_MIN_GRADE = 70;
const KING_TOWER_FLOORS = 5;
const KING_TOWER_BATTLE_TYPE = 290;

function isKingTowerCampaign(campaignId) {
  return KING_TOWER_CAMPAIGN_IDS.includes(Number(campaignId));
}

function kingTowerDifficulty(campaignId) {
  return Number(KING_TOWER_DIFFICULTY_BY_CAMPAIGN[Number(campaignId)] || 0);
}

function kingTowerPreviousCampaign(campaignId) {
  return Number(KING_TOWER_PREVIOUS_CAMPAIGN[Number(campaignId)] || 0);
}

function kingTowerDifficultyName(difficulty) {
  return String(KING_TOWER_DIFFICULTY_NAMES[Number(difficulty)] || 'Easy');
}

function kingTowerRewardDropId(difficulty) {
  return Number(KING_TOWER_REWARD_DROP_ID_BY_DIFFICULTY[Number(difficulty)] || 0);
}

function isKingTowerBossNode(node) {
  if (!node || !isKingTowerCampaign(node.CampaignId)) return false;
  if (!/CNKingTowerBossAi$/.test(String(node.AI || ''))) return false;
  const floor = Number(node.Param2) || 0;
  return floor >= 1 && floor <= KING_TOWER_FLOORS;
}

function kingTowerFloor(node) {
  if (!isKingTowerBossNode(node)) return 0;
  return Number(node.Param2) || 0;
}

function kingTowerBossNodes(nodes, campaignId) {
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(campaignId)
      && isKingTowerBossNode(node))
    .sort((left, right) => kingTowerFloor(left) - kingTowerFloor(right)
      || Number(left.Id) - Number(right.Id));
}

// The 12 bot rows are one roster: 4 difficulties x 3 defenders. OrderId 1 is
// the strongest bot (FightCapacity 145,678); OrderId 12 the weakest (112,838).
// Hero (difficulty 4) gets OrderIds 1-3, Hard 4-6, Normal 7-9, Easy 10-12.
function kingTowerBotTrioForDifficulty(bossRows, difficulty) {
  const rows = (Array.isArray(bossRows) ? bossRows : [])
    .filter((row) => Number(row && row.OrderId) >= 1 && Number(row.OrderId) <= 12
      && [1, 2, 3].includes(Number(row.Job))
      && Number(row.FightCapacity) > 0)
    .sort((left, right) => Number(left.OrderId) - Number(right.OrderId));
  const start = (4 - Math.max(1, Math.min(4, Number(difficulty) || 1))) * 3;
  return rows.slice(start, start + 3)
    .map((row) => kingTowerBotDefender(row))
    .sort((left, right) => left.strength - right.strength);
}

// Floors 1-2 face the weakest defender of the trio, floors 3-4 the middle
// one, floor 5 the strongest.
function kingTowerDefenderForFloor(trio, floor) {
  const defenders = Array.isArray(trio) ? trio : [];
  if (!defenders.length) return null;
  const index = Math.max(0, Math.min(defenders.length - 1,
    Math.floor(((Number(floor) || 1) - 1) * defenders.length / KING_TOWER_FLOORS)));
  return defenders[index];
}

// Merge real-player defenders (already sorted by strength, strongest last)
// with the bot trio: real players keep their earned slots, bots fill the
// remaining ones, and the trio stays sorted weakest first.
function kingTowerTrioFromCandidates(realDefenders, botTrio) {
  const real = (Array.isArray(realDefenders) ? realDefenders : [])
    .filter((defender) => defender && Number(defender.strength) > 0)
    .sort((left, right) => left.strength - right.strength)
    .slice(0, 3);
  const bots = (Array.isArray(botTrio) ? botTrio : [])
    .sort((left, right) => left.strength - right.strength);
  const trio = [...real];
  for (const bot of bots) {
    if (trio.length >= 3) break;
    trio.push(bot);
  }
  return trio.sort((left, right) => left.strength - right.strength);
}

// Normalize one t_s_kingtowerboss row into a defender the battle builder can
// use. Stats are the row's totals (Live, TotalPhyAttack, ...); the appearance
// comes from the Avata string:
//   arms|hair|body|0|0|0|0|0|hat|weapon|cloth|wing
function kingTowerBotDefender(row) {
  const parts = String(row && row.Avata || '').split('|');
  const at = (index) => {
    const value = String(parts[index] || '').trim();
    return value && value !== '0' ? value : '';
  };
  return {
    kind: 'bot',
    name: String(row && (row.NickName_en || row.NickName) || "Shadow-King's Soul"),
    userId: Number(row && row.UserId) || 0,
    job: Number(row && row.Job) || 0,
    grade: Number(row && row.Grades) || 0,
    strength: Number(row && row.FightCapacity) || 0,
    live: Number(row && row.Live) || 0,
    phyAttack: Number(row && row.TotalPhyAttack) || 0,
    magAttack: Number(row && row.TotalMagicAttack) || 0,
    phyDefence: Number(row && row.TotalPhyDefence) || 0,
    magDefence: Number(row && row.TotalMagicDefence) || 0,
    parry: Number(row && row.Parry) || 0,
    forceHit: Number(row && row.TotalForceHit) || 0,
    suiteSkills: String(row && row.SuiteSkill || '').split('|')
      .map((value) => Number(value)).filter((id) => id > 0),
    avatar: {
      slotAvata: at(0),
      hairPath: at(1),
      clothAvate: at(2),
      hatAvata: at(8),
      fashionArmAvata: at(9),
      fashionClothAvata: at(10),
      wingAvata: at(11),
    },
  };
}

function utcDayString(date = new Date()) {
  return String(date.toISOString().slice(0, 10));
}

function kingTowerState(gameState, now = new Date()) {
  const raw = gameState && typeof gameState === 'object' ? gameState.kingTower : null;
  const day = utcDayString(now);
  if (!raw || typeof raw !== 'object' || raw.day !== day) {
    return { day, entries: {}, rewarded: {}, maxFloor: {} };
  }
  return {
    day,
    entries: { ...(raw.entries || {}) },
    rewarded: { ...(raw.rewarded || {}) },
    maxFloor: { ...(raw.maxFloor || {}) },
  };
}

function kingTowerWithState(gameState, state) {
  return { ...(gameState || {}), kingTower: state };
}

function kingTowerRecordEntry(gameState, campaignId, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  state.entries[key] = Math.max(0, Number(state.entries[key]) || 0) + 1;
  return { gameState: kingTowerWithState(gameState, state), entriesToday: state.entries[key] };
}

function kingTowerRecordFloorClear(gameState, campaignId, floor, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  state.maxFloor[key] = Math.max(
    Number(state.maxFloor[key]) || 0, Math.max(1, Math.min(KING_TOWER_FLOORS, Number(floor) || 1)),
  );
  return { gameState: kingTowerWithState(gameState, state), maxFloor: state.maxFloor[key] };
}

function kingTowerRewardKey(campaignId, floor) {
  return `${Number(campaignId) || 0}:${Number(floor) || 0}`;
}

function kingTowerIsFloorRewarded(gameState, campaignId, floor, now = new Date()) {
  const state = kingTowerState(gameState, now);
  return Number(state.rewarded[kingTowerRewardKey(campaignId, floor)] || 0) > 0;
}

function kingTowerRecordFloorReward(gameState, campaignId, floor, souls, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = kingTowerRewardKey(campaignId, floor);
  const alreadyRewarded = Number(state.rewarded[key] || 0) > 0;
  if (!alreadyRewarded) state.rewarded[key] = Math.max(0, Number(souls) || 0);
  return {
    gameState: kingTowerWithState(gameState, state),
    alreadyRewarded,
    souls: Number(state.rewarded[key] || 0),
  };
}

// KingTowerInfoMsg (U_C_KING_INFO = 4900) as the client expects it. The
// currentIndex is the floor just cleared when sent after a clear, otherwise
// the highest floor cleared in this difficulty.
function kingTowerInfoForClient(gameState, campaignId, overrides = {}, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  const maxIndex = Number(state.maxFloor[key]) || 0;
  return {
    enterCount: Number(state.entries[key]) || 0,
    currentIndex: Number(overrides.currentIndex ?? maxIndex) || 0,
    maxIndex,
    campaignId: Number(campaignId) || 0,
    currentStep: kingTowerDifficulty(campaignId),
    rewardCount: Number(overrides.rewardCount) || 0,
  };
}

module.exports = {
  KING_TOWER_CAMPAIGN_IDS,
  KING_TOWER_DIFFICULTY_BY_CAMPAIGN,
  KING_TOWER_PREVIOUS_CAMPAIGN,
  KING_TOWER_DIFFICULTY_NAMES,
  KING_TOWER_REWARD_DROP_ID_BY_DIFFICULTY,
  KING_TOWER_SHADOW_SOUL_TEMPLATE_ID,
  KING_TOWER_BOSS_AI,
  KING_TOWER_DEFENDER_MIN_GRADE,
  KING_TOWER_FLOORS,
  KING_TOWER_BATTLE_TYPE,
  isKingTowerCampaign,
  kingTowerDifficulty,
  kingTowerPreviousCampaign,
  kingTowerDifficultyName,
  kingTowerRewardDropId,
  isKingTowerBossNode,
  kingTowerFloor,
  kingTowerBossNodes,
  kingTowerBotTrioForDifficulty,
  kingTowerDefenderForFloor,
  kingTowerTrioFromCandidates,
  kingTowerBotDefender,
  utcDayString,
  kingTowerState,
  kingTowerWithState,
  kingTowerRecordEntry,
  kingTowerRecordFloorClear,
  kingTowerRewardKey,
  kingTowerIsFloorRewarded,
  kingTowerRecordFloorReward,
  kingTowerInfoForClient,
};
