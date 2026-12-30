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
//   strongest players on the server defend the tower. Every floor's fight
//   is against the whole trio at once — one of each class (Archer, Mage,
//   Warrior) — not one defender per floor.
// - Rewards are the difficulty DropIds in t_s_dropitem: 2131002 (Easy),
//   2131003 (Normal), 2131004 (Hard), 2131005 (Hero) — each guaranteed
//   (AppearType 1, Random 100) and each containing Shadow Souls
//   (templateId 2131001, "Alma Sombria"): 3 / 5 / 7 / 10 per floor clear.
//   The floor reward is granted straight to the bag at battle end (one
//   reward per floor per difficulty per UTC day) — no chest on the ground.
// - One rewarded entry per difficulty per UTC day (the client's
//   maxKingCount = 1). The 4900 enterCount is the REMAINING attempts, not
//   the entries made: the client treats it as kingCount and shows the
//   "used up your attempts, still wish to enter?" trial dialog at 0. A
//   fresh entry made after the attempt is used starts a "sem ganhos"
//   (no-gains) run: floors still clear and unlock the next difficulty,
//   but no floor reward rolls at all.
// - After a floor the character returns to the room entrance (the MasterType
//   40 node of the shared scene, MapFileId 8201: 1169,1051) instead of
//   staying on top of the NPC, so the next fight never starts by itself.
//   The boss NPC itself stands AT the room entrance too (the shipped boss
//   nodes sit at 1589,669, ~570 units from where the player spawns, so after
//   a floor the player respawned at the entrance with no NPC in sight):
//   the server presents the boss nodes at the entrance, so the node list,
//   the arrival radius and the respawn all agree on one spot.
// - The trio's battle formation is 1 in front-center and 2 behind, one at
//   each end: front-center is board position 4, back-top 3, back-bottom 9
//   (enemy side: front column 1/4/7, back column 3/6/9 per the client's
//   rolePointByPos). The Warrior (Job 1, the tank — also the strongest bot
//   in every trio) takes the front-center slot; the Archer and the Mage
//   take the back ends. The shipped default (bossPositions [5, 6, 2])
//   clusters all three in the middle column instead.
// - No tower fight starts on arrival: reaching the NPC shows the challenge
//   confirmation ("Aventureiro destemido! Bem-vindo à Torre dos Reis. Já
//   cuidou de todos os preparativos?", Cancelar/Confirmar) and the battle
//   only starts after the player confirms (CampaignConfirmMsg type 0,
//   answered by U_C_CAMPAIGN_CONFIRM / 5033). Arrival, auto-path and
//   mob-chase (C_NODE_LOCKSTATE) paths all route through the dialog, so a
//   re-trigger after a battle can never chain the next floor by itself.
//   A decline is remembered for a few seconds so the dialog does not pop
//   up again while the player is still standing at the NPC; a dialog left
//   unanswered for a minute is stale and may be shown again.
// - The confirmation applies to whoever talks to the NPC. After it, the
//   fight starts and every other player standing in the same tower room
//   is pulled into the fight together (each fights the same trio with
//   their own hero; the engine has no shared-battle instance).
// - The client reads U_C_KING_INFO = 4900 (KingTowerInfoMsg: enterCount,
//   currentIndex, maxIndex, campaignId, currentStep, rewardCount) and shows
//   the clear toast "You have cleared Tower of Kings ({0}) Level {1} — You
//   obtained Shadow Soul x{2}" when rewardCount > 0.
//
// This module is pure (no index.js dependencies): predicates, defender
// selection, the room entrance, and the per-account daily King Tower state
// kept in gameState.kingTower (entries, rewarded floors, max floor and the
// no-gains flag per campaign, rolled over on the UTC day boundary).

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
// One rewarded entry per difficulty per UTC day (the client's maxKingCount).
const KING_TOWER_MAX_REWARD_ATTEMPTS_PER_DAY = 1;
// The room entrance: the MasterType 40 entry node of the shared tower scene
// (all four tower maps share MapFileId 8201; every difficulty's own entry
// node is at 1169,1051). The boss NPC is presented here too.
const KING_TOWER_ROOM_ENTRY = Object.freeze({ x: 1169, y: 1051 });
// Trio battle formation (enemy side, board positions): front-center 4,
// back-top 3, back-bottom 9.
const KING_TOWER_FORMATION_POSITIONS = Object.freeze([4, 3, 9]);
// The challenge confirmation shown when the player reaches the NPC. The
// text is the original game's tower greeting (Diego's reference print).
const KING_TOWER_CONFIRM_TITLE = 'Torre dos Reis';
const KING_TOWER_CONFIRM_BODY = 'Aventureiro destemido! Bem-vindo à Torre dos Reis. Já cuidou de todos os preparativos?';
// After declining, the dialog does not pop up again for this long.
const KING_TOWER_CONFIRM_DECLINE_COOLDOWN_MS = 5000;
// Right after a floor the client re-reports its arrival at the NPC; the
// dialog stays quiet for this long after a respawn so the victory does not
// immediately open the next challenge — the player taps the NPC when ready.
const KING_TOWER_CONFIRM_RESPAWN_QUIET_MS = 3000;
// A confirmation left unanswered for this long is stale and may be shown again.
const KING_TOWER_CONFIRM_PENDING_TTL_MS = 60000;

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

// Every floor's fight is the whole trio at once (one of each class), so
// there is no per-floor defender selection anymore.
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

// Reorder a resolved trio into battle-formation order: [front-center,
// back-top, back-bottom], matching KING_TOWER_FORMATION_POSITIONS
// ([4, 3, 9]). The front-center slot is the tank: the Warrior (Job 1)
// when the trio has one — in every bot trio the Warrior is also the
// strongest — otherwise the strongest defender. The back ends are the
// other two in Job order (Archer 2 before Mage 3), strongest first on a
// tie. Returns a new array; the input is not mutated.
function kingTowerFormationOrder(defenders) {
  const trio = (Array.isArray(defenders) ? defenders : []).filter(Boolean).slice(0, 3);
  if (trio.length < 2) return trio;
  const strengthOf = (defender) => Number(defender && defender.strength) || 0;
  const frontIndex = trio.findIndex((defender) => Number(defender && defender.job) === 1);
  const front = frontIndex >= 0
    ? trio[frontIndex]
    : trio.reduce((best, defender) => (strengthOf(defender) > strengthOf(best) ? defender : best), trio[0]);
  const rest = trio.filter((defender) => defender !== front)
    .sort((left, right) => Number(left.job || 0) - Number(right.job || 0)
      || strengthOf(right) - strengthOf(left));
  return [front, ...rest];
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
    // Cosmos (Astral) stars: StarDefaultSkill / StarTemplateId / StarGrade
    // are parallel '|' lists. Each entry is one equipped star with the
    // DefaultSkill it grants in battle (80502 Vontade Destrutiva, 81102
    // Bênção da Deusa, 81402 Determinação) and the grade that scales it.
    // kingTowerBotDefender used to drop these entirely, so the defenders
    // fought without any of their Cosmos — the same family of bug as the
    // guard passives (Dec 30). See kingTowerBotStarDefaultSkills below.
    starSkills: zipStarSkills(row),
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

// Zip the three parallel Cosmos lists of a t_s_kingtowerboss row into
// [{ skillId, templateId, grade }] — one entry per equipped star whose
// DefaultSkill is set. Entries with no DefaultSkill (0) carry no combat
// effect and are dropped, but their template/grade slots still occupy a
// position in the parallel lists, so the zip is by index, not by filter.
function zipStarSkills(row) {
  const skills = String(row && row.StarDefaultSkill || '').split('|')
    .map((value) => Number(value));
  const templates = String(row && row.StarTemplateId || '').split('|')
    .map((value) => Number(value));
  const grades = String(row && row.StarGrade || '').split('|')
    .map((value) => Number(value));
  return skills
    .map((skillId, index) => ({
      skillId: Number(skillId) || 0,
      templateId: Number(templates[index]) || 0,
      grade: Math.max(0, Number(grades[index]) || 0),
    }))
    .filter((entry) => entry.skillId > 0);
}

// AttackTypes of Cosmos DefaultSkill buffers that are combat effects
// (mirrors STAR_DEFAULT_SKILL_COMBAT_ATTACK_TYPES in star-system.js).
const KING_TOWER_STAR_COMBAT_ATTACK_TYPES = new Set([15, 16, 17, 20, 31, 32, 33, 43]);

// Cosmos DefaultSkills of one bot defender, with the level the battle code
// must scale the buffer by — the same rule as equippedStarDefaultSkills
// (server/star-system.js): the client displays the buffer value x
// min(grade, DefaultSkillLimit), so the server scales by the same factor.
// `templateFor` maps a star template id to its t_s_startemplate row (or
// null); a star whose template cannot be found still counts at the
// default limit of 10, like the player-side helper. Only skills whose
// buffer is a combat effect (AttackTypes 15/16/17/20/31/32/33/43) are
// returned; `bufferFor` maps a buffer id to its t_s_skillbuffertemplate
// row (or null). Returns [{ skillId, level, trigger }] (trigger is always
// null for tower bots — none of their stars is an event-trigger skill).
function kingTowerBotStarDefaultSkills(defender, { templateFor, bufferFor } = {}) {
  const skills = [];
  for (const star of (defender && Array.isArray(defender.starSkills) ? defender.starSkills : [])) {
    const skillId = Number(star && star.skillId) || 0;
    if (!skillId) continue;
    const buffer = typeof bufferFor === 'function' ? bufferFor(skillId) : null;
    if (!buffer || !KING_TOWER_STAR_COMBAT_ATTACK_TYPES.has(Number(buffer.AttackType))) continue;
    // The owning star template is the row whose DefaultSkill lists this
    // skill; its DefaultSkillLimit caps the level. Fall back to 10.
    let limit = 10;
    if (typeof templateFor === 'function' && Number(star.templateId) > 0) {
      const own = templateFor(Number(star.templateId));
      if (own && Number(own.DefaultSkillLimit) > 0) limit = Math.floor(Number(own.DefaultSkillLimit));
    }
    const grade = Math.max(0, Math.floor(Number(star.grade) || 0));
    if (!grade) continue;
    skills.push({ skillId, level: Math.min(grade, Math.max(1, limit)), trigger: null });
  }
  return skills;
}

// Rage-economy statuses of one bot defender's SuiteSkills that the
// passive seeder cannot express: battlePassiveSkillEffects only handles
// AttackTypes 14-17/20/31-34/38/39/43-49, so the rage trio is dropped
// there — and without it the suite's rage effects would be visible
// nowhere. These statuses ride in battle.activeSkillBuffers next to the
// seeded ones and are consumed by the enemy rage path
// (server/enemy-skill-pick.js):
//  - AttackType 23 (Initial Rage, e.g. 71310 "+10" from SuiteSkill 4010):
//    the enemy starts the fight with that much rage instead of 0.
//  - AttackType 6 (Rage per turn, e.g. 1094/1084 "+10" — "Restores 10
//    Rage per turn"): +AttackValue rage on each of the enemy's own
//    actions (one action per round, so per-action IS per-turn here).
//  - AttackType 11 (Next skill's Rage Consumption -50%, e.g. 1142):
//    the next rage-consuming skill costs half (rounded up); one trigger.
// `skillFor` maps a skill id to its t_s_skilltemplate row; `bufferFor`
// maps a buffer id to its t_s_skillbuffertemplate row. Returns statuses
// shaped like battlePassiveSkillEffects' own (templateId, sourceId,
// targetId, attackType, valueAdd/valuePercent, expiresRound, permanent).
// The flat damage suite skills (1092/1082, AttackType 20 with
// AttackValue 1000/500 and ValuePercent 0) are NOT covered here: the
// engine has no flat-damage-bonus consumption anywhere (the damage path
// sums valuePercent for AttackType 20), so +1000 flat is unmodelled for
// every actor, hero included — a known engine limitation, not a tower
// gap. The percent part of those skills still seeds normally.
function kingTowerBotRageStatuses(defender, { skillFor, bufferFor, sourceId } = {}) {
  const statuses = [];
  const source = Math.max(0, Number(sourceId) || 0);
  for (const skillId of (defender && Array.isArray(defender.suiteSkills) ? defender.suiteSkills : [])) {
    const skill = typeof skillFor === 'function' ? skillFor(Number(skillId)) : null;
    if (!skill) continue;
    for (const rawBufferId of String(skill.BufferIds || '').split(/[|,;]/)) {
      const bufferId = Number(rawBufferId);
      if (!Number.isInteger(bufferId) || bufferId <= 0) continue;
      const buffer = typeof bufferFor === 'function' ? bufferFor(bufferId) : null;
      if (!buffer) continue;
      const attackType = Number(buffer.AttackType) || 0;
      if (attackType === 23) {
        statuses.push({
          templateId: bufferId,
          sourceId: source,
          targetId: source,
          attackType: 23,
          valueAdd: Number(buffer.AttackValue) || 0,
          expiresRound: Number.MAX_SAFE_INTEGER,
          permanent: true,
        });
      } else if (attackType === 6) {
        statuses.push({
          templateId: bufferId,
          sourceId: source,
          targetId: source,
          attackType: 6,
          valueAdd: Number(buffer.AttackValue) || 0,
          expiresRound: Number.MAX_SAFE_INTEGER,
          permanent: true,
        });
      } else if (attackType === 11) {
        statuses.push({
          templateId: bufferId,
          sourceId: source,
          targetId: source,
          attackType: 11,
          valuePercent: Number(buffer.ValuePercent) || 0,
          remainingTriggers: 1,
          expiresRound: Number.MAX_SAFE_INTEGER,
          permanent: true,
        });
      }
    }
  }
  return statuses;
}

function utcDayString(date = new Date()) {
  return String(date.toISOString().slice(0, 10));
}

// The room entrance: the MasterType 40 entry node of the shared tower scene
// (all four tower maps share MapFileId 8201, so the scene's own entry node
// is campaign 8201's, at 1169,1051 — NOT the tower campaigns' own entry
// nodes, which sit on top of the boss NPC at 1589,669). After a floor the
// character respawns here and walks back to the NPC when ready. Returns
// null when the scene entry cannot be found in the data.
function kingTowerRoomEntryPosition(mapRows, nodeRows, campaignId) {
  const maps = Array.isArray(mapRows) ? mapRows : [];
  const nodes = Array.isArray(nodeRows) ? nodeRows : [];
  const map = maps.find((row) => Number(row.Id) === Number(campaignId));
  const sceneId = Number(map && map.MapFileId) || Number(campaignId);
  const entry = nodes.find((node) => Number(node.MasterType) === 40
    && Number(node.CampaignId) === sceneId)
    || nodes.find((node) => Number(node.MasterType) === 40
      && Number(node.CampaignId) === Number(campaignId));
  if (!entry) return null;
  return {
    mapId: Number(campaignId),
    x: Number(entry.FixX) || 0,
    y: Number(entry.FixY) || 0,
  };
}

function kingTowerState(gameState, now = new Date()) {
  const raw = gameState && typeof gameState === 'object' ? gameState.kingTower : null;
  const day = utcDayString(now);
  if (!raw || typeof raw !== 'object' || raw.day !== day) {
    return { day, entries: {}, rewarded: {}, maxFloor: {}, noGains: {} };
  }
  return {
    day,
    entries: { ...(raw.entries || {}) },
    rewarded: { ...(raw.rewarded || {}) },
    maxFloor: { ...(raw.maxFloor || {}) },
    // noGains[campaignId] is true when the current run in that difficulty
    // started after today's reward attempt was used ("sem ganhos").
    noGains: { ...(raw.noGains || {}) },
  };
}

function kingTowerWithState(gameState, state) {
  return { ...(gameState || {}), kingTower: state };
}

function kingTowerRecordEntry(gameState, campaignId, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  const entriesBefore = Math.max(0, Number(state.entries[key]) || 0);
  state.entries[key] = entriesBefore + 1;
  // One rewarded entry per difficulty per UTC day. A fresh entry made after
  // that difficulty's attempt is used starts a "sem ganhos" (no-gains) run:
  // floors still clear and unlock the next difficulty, but no floor reward
  // rolls. A relog resume does not call this, so a rewarded run keeps its
  // flag (and its rewards) across a reconnect.
  state.noGains[key] = entriesBefore >= KING_TOWER_MAX_REWARD_ATTEMPTS_PER_DAY;
  return {
    gameState: kingTowerWithState(gameState, state),
    entriesToday: state.entries[key],
    noGains: state.noGains[key],
  };
}

function kingTowerRemainingRewardAttempts(gameState, campaignId, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  return Math.max(0, KING_TOWER_MAX_REWARD_ATTEMPTS_PER_DAY
    - Math.max(0, Number(state.entries[key]) || 0));
}

function kingTowerIsNoGainsRun(gameState, campaignId, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  return state.noGains[key] === true;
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
// the highest floor cleared in this difficulty. enterCount is the REMAINING
// reward attempts for this difficulty today (the client's kingCount, with
// maxKingCount = 1): 1 before the day's rewarded entry, 0 after it — the
// client shows the "attempts used up, still wish to enter?" trial dialog
// at 0. It used to be the entries made, which is the inverted semantics
// (kingCount only grows, so the dialog could never appear).
function kingTowerInfoForClient(gameState, campaignId, overrides = {}, now = new Date()) {
  const state = kingTowerState(gameState, now);
  const key = String(Number(campaignId) || 0);
  const maxIndex = Number(state.maxFloor[key]) || 0;
  return {
    enterCount: kingTowerRemainingRewardAttempts(gameState, campaignId, now),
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
  KING_TOWER_MAX_REWARD_ATTEMPTS_PER_DAY,
  KING_TOWER_ROOM_ENTRY,
  KING_TOWER_FORMATION_POSITIONS,
  KING_TOWER_CONFIRM_TITLE,
  KING_TOWER_CONFIRM_BODY,
  KING_TOWER_CONFIRM_DECLINE_COOLDOWN_MS,
  KING_TOWER_CONFIRM_RESPAWN_QUIET_MS,
  KING_TOWER_CONFIRM_PENDING_TTL_MS,
  isKingTowerCampaign,
  kingTowerDifficulty,
  kingTowerPreviousCampaign,
  kingTowerDifficultyName,
  kingTowerRewardDropId,
  isKingTowerBossNode,
  kingTowerFloor,
  kingTowerBossNodes,
  kingTowerBotTrioForDifficulty,
  kingTowerTrioFromCandidates,
  kingTowerFormationOrder,
  kingTowerBotDefender,
  kingTowerBotStarDefaultSkills,
  kingTowerBotRageStatuses,
  kingTowerRoomEntryPosition,
  utcDayString,
  kingTowerState,
  kingTowerWithState,
  kingTowerRecordEntry,
  kingTowerRemainingRewardAttempts,
  kingTowerIsNoGainsRun,
  kingTowerRecordFloorClear,
  kingTowerRewardKey,
  kingTowerIsFloorRewarded,
  kingTowerRecordFloorReward,
  kingTowerInfoForClient,
};
