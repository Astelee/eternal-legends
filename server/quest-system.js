'use strict';

const LOCAL_MAINLINE_QUEST_IDS = [51, 52, 70, 80, 81, 82, 101, 120, 130,
  944, 121, 160, 181, 182, 225, 265, 264, 210, 190, 312, 230, 240, 250,
  351, 281, 270, 188, 391, 280, 412, 300, 310, 441, 471, 360, 945, 461,
  769, 946, 472, 764, 350, 380, 400, 410, 420, 502, 551, 6, 430, 440,
  581, 460, 470, 480, 621, 3, 623,
  // The story continues past 623 (Dec 30, 2026: Diego finished 623 and the
  // tracker showed "all tasks completed" — no quest lists 623 as its
  // prerequisite, so the follower logic found nothing). The continuation
  // follows the shipped prerequisite graph with no broken links: city
  // building (Prefeitura 25-29, 41, 51, 75, 80) interleaved with the
  // adventure chain (Edena → Banshee → Sakaiya → Desert of Curses →
  // Sylph legend → Krankor → Hemoturno → Prefeitura 80). Verified: every
  // quest's single prerequisite is the previous quest in this list (681's
  // is 3, already completed), templates and conditions match in the loose
  // files, the official 4.2 files and the live config.zip, and every
  // condition type is evaluated by the server (building 2, recruit 3,
  // campaign clear 14, kill 25, boss 26, item 28, NPC/challenge 85).
  // Bosses 1131/1141/1151/1161/1181/1211/1221/1241/1261/1302/1341/1361 all
  // appear in a node of their scope campaign, and every scope campaign has
  // maps with nodes.
  681, 711, 500, 510, 721, 731, 550, 560, 751, 590, 610, 620, 630, 670,
  660, 700, 720, 730, 750, 740, 922, 920, 921, 786, 800, 777, 801, 778,
  802, 779, 803, 804, 805, 780, 781, 806, 807, 782, 827, 793, 828, 794,
  829, 830, 951, 505, 795, 831, 832, 796, 797, 833, 798, 879, 880, 881,
  882, 883, 884, 885, 897, 898, 952, 953];
// Side quests the city-tracker cleanup must never drop, even with no
// progress yet: the Wilds gold-mine quests (100 "Ocupe uma Mina de Ouro"
// and its sequel 411). Dropping them strands the player with no way to
// re-accept them (the bulk gate only accepts the main quest).
// Dec 30, 2026: the same stranding hit the guard chain (964/965), the
// daily cycle quests (186/911) and the Asima circuit quests (934-943,
// 974-975) — none of them is offered by an NPC dialogue, and the bulk
// accept gate only accepts the main quest, so they never entered the
// active list at all. ensureSideQuests (server/index.js) offers them the
// same way ensureWildsCityQuest offers 100/411, and the cleanup must keep
// them once offered. The class-advancement chain (966-972) needs no entry
// here: the cleanup already protects it via FIRST_CLASS_ADVANCEMENT_QUESTS.
const PROTECTED_SIDE_QUEST_IDS = [100, 411,
  964, 965, 186, 911,
  934, 935, 936, 937, 938, 939, 940, 941, 942, 943, 974, 975];
// Guard chain: 964 "Recrutamento de Guardas" (10 guard draws) unlocks the
// Guard icon once completed (the client only shows it when 964 is done),
// then 965 "Guarda em Batalha" (fight with a guard).
const GUARD_QUEST_CHAIN_IDS = [964, 965];
// Class advancement: 966 "Conhecer a Evolução de Classe" (talk to Brad),
// then its five requirements 968-972 plus the 967 completion quest.
const CLASS_ADVANCEMENT_QUEST_IDS = [966, 967, 968, 969, 970, 971, 972];
// Daily cycle quests (IsRepeat=1): 186 "Consume 5 Runestones", 911
// "Cleanse Rune Lv. 3". Both are NeedMinLevel 35 / NeedMaxLevel 170.
const DAILY_CYCLE_QUEST_IDS = [186, 911];
// Asima circuit quests (IsRepeat=1, condition type 96 "Help players to
// clear MP dungeon"): one per level band, 934 (30-34) through 943 (75-80)
// then 974 (81-120) and 975 (121-170). Only the band matching the
// player's grade is ever offered.
const CIRCUIT_QUEST_IDS = [934, 935, 936, 937, 938, 939, 940, 941, 942, 943, 974, 975];
// The Wilds gold-mine quests (100 "Ocupe uma Mina de Ouro" and its
// sequel 411) ship with NO prerequisite and NeedMinLevel 1, so they used
// to appear in the tracker the moment the tutorial ended — next to
// "Melhorar a Prefeitura", before the player even had troops. The correct
// order is city (51), then "Preparação" (52: recruit 200 Lancers), and only
// then the Wilds mine occupations: the player must have a city AND Lancers
// first. Gate them behind quest 52 completed.
const WILDS_CITY_QUEST_IDS = [100, 411];
const WILDS_CITY_QUEST_PREREQUISITE_ID = 52;
function isWildsCityQuestUnlocked(progress) {
  const completed = new Set((Array.isArray(progress && progress.completed)
    ? progress.completed : []).map(Number));
  return completed.has(WILDS_CITY_QUEST_PREREQUISITE_ID);
}

// The next Wilds gold-mine quest to offer: 100 "Ocupe uma Mina de Ouro"
// until it is completed, then its sequel 411 "Ocupe Minas de Ouro II".
// 411 was never offered at all — ensureWildsCityQuest only ever restored
// 100 — so accounts that finished 100 never saw 411 even though the mine
// occupations for it were already recorded (Dex has 4, 411 needs 2).
function wildsCityQuestToOffer(progress) {
  if (!isWildsCityQuestUnlocked(progress)) return 0;
  const completed = new Set((Array.isArray(progress && progress.completed)
    ? progress.completed : []).map(Number));
  const active = new Set((Array.isArray(progress && progress.active)
    ? progress.active : []).map((entry) => Number(entry && entry.templateId)));
  if (!completed.has(100) && !active.has(100)) return 100;
  if (completed.has(100) && !completed.has(411) && !active.has(411)) return 411;
  return 0;
}

// Side quests the server auto-sequences because the client can never ask
// for them on its own: the bulk accept gate (5012) only accepts the main
// quest, and a targeted accept only happens at the end of an NPC dialogue
// — so quests with no NPC dialogue (guard chain, class advancement,
// daily cycle, circuit) never enter the active list. Same pattern as
// wildsCityQuestToOffer, but returns a LIST: several side chains can be
// offered at once (Dex at grade 160 gets 964 + 966-972 + 186 + 911 + 975
// on the same login). Never offers a quest that is already active or
// completed. `questTemplates` is a Map (TemplateId -> template row); a
// quest whose template is missing is skipped.
function sideQuestsToOffer(progress, grade, questTemplates) {
  const completed = new Set((Array.isArray(progress && progress.completed)
    ? progress.completed : []).map(Number));
  const active = new Set((Array.isArray(progress && progress.active)
    ? progress.active : []).map((entry) => Number(entry && entry.templateId)));
  const offered = [];
  const offer = (id) => {
    if (!completed.has(id) && !active.has(id)) offered.push(id);
  };
  const inLevelBand = (id) => {
    const template = questTemplates instanceof Map ? questTemplates.get(Number(id)) : null;
    if (!template) return false;
    const min = Math.max(1, Math.floor(Number(template.NeedMinLevel) || 1));
    const max = Math.floor(Number(template.NeedMaxLevel) || 0);
    const level = Math.max(1, Math.floor(Number(grade) || 1));
    return level >= min && (!max || level <= max);
  };

  // Guard chain: 963 "Conhecer os Guardas" (talk to Al) is already
  // completed by then; 964 "Recrutamento de Guardas" (10 guard draws)
  // unlocks the Guard icon once completed, then 965 "Guarda em Batalha".
  if (completed.has(963)) offer(964);
  if (completed.has(964)) offer(965);
  // Class advancement: 966 "Conhecer a Evolução de Classe" (talk to
  // Brad) at grade 80+, then its five requirements (968-972) and the
  // 967 completion quest once 966 is done. The chain is offered as a
  // group: the client groups these seven quests (TASK_JON_CHANGE_SORT)
  // and the advancement panel reads 968-972 from the task list, so a
  // grade-80 player who has never seen 966 gets all seven at once
  // instead of waiting one login per link. A player with 966 still
  // active (talked to Brad, not finished) waits: the requirements only
  // join once 966 is completed or is being offered in this same call.
  if (Math.max(1, Math.floor(Number(grade) || 1)) >= 80) {
    const offering966 = !completed.has(966) && !active.has(966);
    offer(966);
    if (completed.has(966) || offering966) {
      for (const id of [968, 969, 970, 971, 972, 967]) offer(id);
    }
  }
  // Daily cycle: every IsRepeat quest in this list whose level band
  // contains the player's grade (186 and 911 are both 35-170).
  for (const id of DAILY_CYCLE_QUEST_IDS) {
    if (inLevelBand(id)) offer(id);
  }
  // Circuit: exactly ONE quest — the band matching the player's grade
  // (grade 35 -> 935 "Dando uma Mãozinha II", grade 160 -> 975
  // "Unidos XII"). The other bands are not offered.
  for (const id of CIRCUIT_QUEST_IDS) {
    if (inLevelBand(id)) { offer(id); break; }
  }
  return offered;
}
const QUEST_MAZE_CAMPAIGN_IDS = new Map([[8001, 0], [8101, 1], [8301, 2]]);

function asMap(value) {
  if (value instanceof Map) return value;
  return new Map((Array.isArray(value) ? value : [])
    .map((row) => [Number(row && row.TemplateId), row]));
}

function asInt(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
}

function activeQuestEntry(account, templateId) {
  const active = account && account.gameState && account.gameState.questProgress
    && account.gameState.questProgress.active;
  return (Array.isArray(active) ? active : [])
    .find((entry) => Number(entry && entry.templateId) === Number(templateId)) || null;
}

function nextLocalMainlineQuest(questTemplates, progress, canAccept = () => true) {
  const templates = questTemplates instanceof Map
    ? questTemplates
    : new Map((Array.isArray(questTemplates) ? questTemplates : [])
      .map((row) => [Number(row.TemplateId), row]));
  const completed = new Set((Array.isArray(progress && progress.completed)
    ? progress.completed : []).map(Number));
  const active = new Set((Array.isArray(progress && progress.active)
    ? progress.active : []).map((entry) => Number(entry && entry.templateId)));

  for (const id of LOCAL_MAINLINE_QUEST_IDS) {
    if (completed.has(id)) continue;
    if (active.has(id)) return null;
    const template = templates.get(id);
    if (!template || !canAccept(template)) return null;
    const prerequisites = String(template.PreQuestId || '').split(',')
      .map(Number).filter((value) => value > 0);
    if (!prerequisites.every((requiredId) => completed.has(requiredId))) return null;
    return template;
  }
  return null;
}

function savedQuestCondition(account, templateId, conditionId) {
  const entry = activeQuestEntry(account, templateId);
  return asInt(entry && entry.conditions && entry.conditions[Number(conditionId) - 1]);
}

function itemCount(account, itemIds) {
  const ids = new Set(itemIds.map(Number));
  const inventory = account && account.gameState && account.gameState.inventory;
  return (Array.isArray(inventory) ? inventory : []).reduce((total, item) => {
    if (Number(item?.bagType ?? 1) !== 1 || Number(item && item.objectId) !== 0) return total;
    if (!ids.has(Number(item && item.templateId))) return total;
    return total + asInt(item.count);
  }, 0);
}

function conditionItemIds(condition) {
  return String(condition && condition.Para1 || '')
    .split(',').map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value !== 0);
}

function pawnTemplatesForCondition(condition, options = {}) {
  const pawns = asMap(options.pawnTemplates);
  const heroes = asMap(options.heroTemplates);
  const items = asMap(options.itemTemplates);
  const targets = conditionItemIds(condition);
  const templates = new Set();
  for (const targetId of targets) {
    if (pawns.has(targetId) || heroes.has(targetId) || items.has(targetId)) {
      if (pawns.has(targetId)) templates.add(targetId);
      continue;
    }
    // Some release objectives store a pawn SonType (family ID) in Para1
    // instead of an individual pawn TemplateId. Expand that family to its
    // concrete pawn templates so live fights and Blitz clears count them.
    for (const [templateId, pawn] of pawns) {
      if (Number(pawn && pawn.SonType) === targetId) templates.add(Number(templateId));
    }
  }
  return templates;
}

function conditionCollectsEnemyTemplates(condition, options = {}) {
  const ids = conditionItemIds(condition);
  if (!ids.length) return false;
  const pawns = asMap(options.pawnTemplates);
  const heroes = asMap(options.heroTemplates);
  const items = asMap(options.itemTemplates);
  // Release campaign "collect" objectives can refer to a boss hero template
  // (for example Sycorax 1111) or a pawn family SonType (for example undead
  // 2130), rather than a bag item. Count those as defeated enemies.
  return ids.every((id) => !items.has(id) && (pawns.has(id) || heroes.has(id)
    || [...pawns.values()].some((pawn) => Number(pawn && pawn.SonType) === id)));
}

function campaignScopeMatches(scope, battle, node) {
  const expectedCampaignByType = {
    worg: 1001,
    baylon: 1002,
    temple: 1003,
    'inner-temple': 1004,
    'orc-plains': 1005,
    'tribal-plateau': 1006,
  };
  const campaignId = Number(scope) || 0;
  if (campaignId <= 1) return true;
  // Campaign Blitz addresses the campaign-list ID, while the encounter node
  // belongs to a map ID. Match the explicit campaign ID on the synthetic
  // battle before falling back to the live map/type checks below.
  if (Number(battle && battle.campaignId) === campaignId) return true;
  if (node && Number(node.CampaignId) === campaignId) return true;
  const expected = expectedCampaignByType[String(battle && battle.campaignType || '')];
  return expected === campaignId;
}

function equippedItemCount(account, itemTemplates, minGrade) {
  const inventory = account && account.gameState && account.gameState.inventory;
  return (Array.isArray(inventory) ? inventory : []).filter((item) => {
    if (Number(item?.bagType ?? 1) !== 4
      || Number(item && item.objectId) !== Number(account && account.userId)) return false;
    const template = itemTemplates.get(Number(item.templateId));
    return template && Number(template.NeedGrades) >= minGrade;
  }).length;
}

function equipmentAtStrengthenGrade(account, itemTemplates, minStrengthenGrade) {
  const inventory = account && account.gameState && account.gameState.inventory;
  const templates = asMap(itemTemplates);
  const userId = Number(account && account.userId) || 0;
  return (Array.isArray(inventory) ? inventory : []).filter((item) => {
    const bagType = Number((item && item.bagType) ?? 1);
    const objectId = Number(item && item.objectId) || 0;
    const belongsToPlayer = bagType === 0 || bagType === 1
      ? objectId === 0
      : bagType === 4 && objectId === userId;
    if (!belongsToPlayer) return false;
    const template = templates.get(Number(item && item.templateId));
    if (!template || Number(template.MasterType) !== 1) return false;
    return asInt(item.strengthenGrade) >= minStrengthenGrade;
  }).length;
}

function buildingGrade(account, sonType, buildingTemplates) {
  const state = account && account.gameState || {};
  const buildings = Array.isArray(state.buildings) ? state.buildings : [];
  const templates = asMap(buildingTemplates);
  return buildings.reduce((grade, building) => {
    const template = templates.get(Number(building && building.templateId));
    if (Number(template && template.SonType) !== sonType) return grade;
    return Math.max(grade, asInt(template.BuildingGrade));
  }, 0);
}

function troopLevel(account, masterType, pawnTemplates) {
  const templates = asMap(pawnTemplates);
  const levels = account && account.gameState && account.gameState.troopLevels || {};
  let best = 0;
  for (const template of templates.values()) {
    if (Number(template.MasterType) !== masterType) continue;
    const currentId = Number(levels[String(Number(template.SonType))]);
    if (currentId) {
      const current = templates.get(currentId);
      if (current && Number(current.MasterType) === masterType) {
        best = Math.max(best, asInt(current.Level));
      }
    }
  }
  return best;
}

function runeTemplateMap(value) {
  if (value instanceof Map) return value;
  return new Map((Array.isArray(value) ? value : [])
    .map((row) => [Number(row && row.TemplateId), row]));
}

function learnedHeroRunes(account, options = {}) {
  const state = account && account.gameState || {};
  const templates = runeTemplateMap(options.heroRuneTemplates);
  return (Array.isArray(state.heroRunes) ? state.heroRunes : []).map((entry) => {
    const runeId = Number(entry && entry.runeId) || 0;
    const template = templates.get(runeId);
    return {
      runeType: Number(entry && entry.runeType) || Number(template && template.RuneType) || 0,
      runeGrade: Number(entry && entry.runeGrade) || Number(template && template.RuneGrade) || 0,
      runeGp: asInt(entry && entry.runeGp),
    };
  }).filter((rune) => rune.runeType > 0);
}

function runeRankForCondition(account, condition, options = {}) {
  const runes = learnedHeroRunes(account, options);
  const runeType = asInt(condition && condition.Para1);
  if (runeType > 0) {
    return Math.max(0, ...runes.filter((rune) => rune.runeType === runeType)
      .map((rune) => rune.runeGp));
  }
  return Math.max(0, ...runes.map((rune) => rune.runeGrade));
}

function mountValueRank(account, options = {}) {
  const totalGp = asInt(account && account.gameState && account.gameState.mountTraining
    && account.gameState.mountTraining.totalGp);
  const rows = (Array.isArray(options.mountPropertyExpRows) ? options.mountPropertyExpRows : [])
    .filter((row) => Number(row && row.Types) === 18)
    .sort((left, right) => Number(left.Data) - Number(right.Data));
  if (!rows.length) return 0;
  let grade = 0;
  for (const row of rows) {
    if (Number(row.Data) > totalGp) break;
    grade = Math.max(grade, asInt(row.Grades));
  }
  return grade;
}

function isCampaignNpcCondition(condition) {
  const raw = String(condition && condition.Para4 || '').split(',')
    .map((value) => Number(value.trim()));
  return (Number.isInteger(raw[0]) && raw[0] > 0
    && Number.isInteger(raw[1]) && raw[1] > 0)
    || CLOUD_CITY_NPC_BY_DIALOGUE.has(
      String(condition && condition.CondictionTitle_en || '').trim().toLowerCase(),
    );
}

function isGoldMineOccupationCondition(condition) {
  return Number(condition && condition.CondictionType) === 7
    && Number(condition && condition.Para1) === 2006
    && /gold\s+mines?/i.test(String(condition && condition.CondictionTitle_en || ''));
}

function occupiedWildsGoldMineCount(account, options = {}) {
  const occupations = account && account.gameState
    && account.gameState.wildsMineOccupations;
  const getMineTemplate = options.wildsMineTemplate;
  if (!Array.isArray(occupations) || typeof getMineTemplate !== 'function') return 0;
  return occupations.reduce((count, entry) => {
    const mapId = Number(entry && entry.mapId) || 5;
    const positionId = asInt(entry && entry.positionId);
    const nodeId = asInt(entry && entry.nodeId);
    const sonNodeId = asInt(entry && entry.sonNodeId);
    if (mapId !== 5 || !positionId || !nodeId || !sonNodeId) return count;
    const mine = getMineTemplate(positionId, nodeId);
    return mine && Number(mine.ResourcesId) === -100 ? count + 1 : count;
  }, 0);
}

function objectiveForCondition(account, questId, condition, options = {}) {
  const type = Number(condition && condition.CondictionType);
  const para1 = String(condition && condition.Para1 || '');
  const configuredTarget = asInt(condition && condition.Para2);
  const target = type === 85 || type === 107
    ? Math.max(1, type === 107 ? asInt(para1) : configuredTarget)
    : configuredTarget;
  const id = Number(condition && condition.CondictionID) || 1;
  const title = String(condition && condition.CondictionTitle_en || '').trim();
  const state = account && account.gameState || {};
  let current = 0;
  let supported = true;

  if (type === 1 && /^(reach level|level up)\b/i.test(title)) {
    current = Math.min(target, asInt(account && account.grade));
  } else if (type === 21) {
    const friends = Array.isArray(state.socialFriends) ? state.socialFriends : [];
    current = Math.min(target, new Set(friends.map((entry) => Number(
      entry && typeof entry === 'object' ? entry.userId : entry,
    )).filter((friendId) => friendId > 0 && friendId !== Number(account && account.userId))).size);
  } else if (type === 22) {
    current = options.guildMembershipForUser
      && options.guildMembershipForUser(account) ? target : 0;
  } else if (type === 29) {
    current = Math.min(target, Math.max(0, asInt(state.consortiaTotaloffer)));
  } else if (type === 39) {
    const acceptedAtRaw = String(activeQuestEntry(account, questId)?.addDate || '').trim();
    const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(acceptedAtRaw);
    const acceptedAtText = hasTimezone
      ? acceptedAtRaw
      : `${acceptedAtRaw.replace(' ', 'T')}Z`;
    const acceptedAt = Date.parse(acceptedAtText);
    const lastLoginAt = Number(account && account.lastLoginAt) || 0;
    current = Number.isFinite(acceptedAt) && lastLoginAt >= acceptedAt + 24 * 60 * 60 * 1000
      ? target : 0;
  } else if (type === 38) {
    const mazeIndex = QUEST_MAZE_CAMPAIGN_IDS.get(Number(para1));
    const maze = mazeIndex === undefined ? null
      : state.mazeProgress && state.mazeProgress[String(mazeIndex)];
    // Older local saves already track the highest successfully cleared floor.
    // Use it to recognize Catacombs progress earned before this quest hook existed.
    const clearedFloors = Math.min(target, asInt(maze && maze.maxIndex));
    const recordedChallenges = asInt(state.questCounters
      && state.questCounters[`${Number(questId)}:${id}`]);
    current = Math.min(target, Math.max(clearedFloors, recordedChallenges));
  } else if (type === 51) {
    const guildType = asInt(para1);
    current = Math.min(target, typeof options.guildLevelForUser === 'function'
      ? asInt(options.guildLevelForUser(account, guildType)) : 0);
  } else if (isGoldMineOccupationCondition(condition)) {
    // Gold-mine ownership can only be evaluated when the Wilds release
    // resolver is available. Without it, do not report an online objective
    // as supported with a hard-coded zero that can never advance.
    supported = typeof options.wildsMineTemplate === 'function';
    const recorded = asInt(state.questCounters
      && state.questCounters[`${Number(questId)}:${id}`]);
    current = Math.min(target, Math.max(recorded, supported
      ? occupiedWildsGoldMineCount(account, options) : 0));
  } else if (type === 35 || type === 36 || type === 40 || type === 41
    || type === 46 || type === 47 || type === 53 || type === 12 || type === 15 || type === 16
    || type === 30 || type === 31 || type === 77 || type === 8) {
    current = Math.min(target, asInt(state.questCounters
      && state.questCounters[`${Number(questId)}:${id}`]));
  } else if (type === 85) {
    supported = isCampaignNpcCondition(condition);
    current = Math.min(target, asInt(state.questCounters
      && state.questCounters[`${Number(questId)}:${id}`]));
  } else if (type === 2) {
    current = Math.min(target, buildingGrade(account, Number(para1), options.buildingTemplates));
  } else if (type === 3) {
    current = Math.min(target, savedQuestCondition(account, questId, id));
  } else if (type === 4) {
    current = Math.min(target, equippedItemCount(
      account, asMap(options.itemTemplates), asInt(para1),
    ));
  } else if (type === 17) {
    current = Math.min(target, equipmentAtStrengthenGrade(
      account, options.itemTemplates, asInt(para1),
    ));
  } else if (type === 58) {
    current = state.storeGrade || state.storeGp ? target : 0;
  } else if ([27, 28, 32, 49].includes(type)
    || ((type === 25 || type === 26) && /^collect\b/i.test(title)
      && !conditionCollectsEnemyTemplates(condition, options))) {
    const requiredItemIds = conditionItemIds(condition);
    current = Math.min(target, itemCount(account, requiredItemIds));
  } else if (type === 10) {
    current = Math.min(target, troopLevel(account, Number(para1), options.pawnTemplates));
  } else if (type === 14) {
    const campaignId = Number(para1);
    const completed = new Set((Array.isArray(state.completedCampaignIds)
      ? state.completedCampaignIds : []).map(Number));
    if (campaignId === 1001) current = state.worgLair && state.worgLair.firstClear ? target : 0;
    else current = completed.has(campaignId) ? target : 0;
  } else if (type === 104) {
    const requiredQuestIds = para1.split(',').map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
    const completed = new Set((account && account.gameState && account.gameState.questProgress
      && account.gameState.questProgress.completed || []).map(Number));
    current = Math.min(target, requiredQuestIds.filter((requiredId) => completed.has(requiredId)).length);
  } else if (type === 105) {
    const levelMatch = title.match(/\b(?:level|lv\.?)\s*(\d+)\b/i);
    const minimumGrade = levelMatch ? asInt(levelMatch[1]) : 0;
    const minimumQuality = asInt(para1);
    const inventory = Array.isArray(state.inventory) ? state.inventory : [];
    const userId = Number(account && account.userId) || 0;
    const templates = asMap(options.itemTemplates);
    current = Math.min(target, inventory.filter((item) => {
      if (Number(item && item.bagType) !== 4 || Number(item && item.objectId) !== userId) return false;
      const template = templates.get(Number(item && item.templateId));
      return template && Number(template.MasterType) === 1
        && Number(template.NeedGrades) >= minimumGrade
        && Number(template.Profile) >= minimumQuality;
    }).length);
  } else if (type === 106) {
    const campaignId = Number(para1);
    const completed = new Set((Array.isArray(state.completedCampaignIds)
      ? state.completedCampaignIds : []).map(Number));
    current = completed.has(campaignId) ? target : 0;
  } else if (type === 107) {
    current = Math.min(target, asInt(state.dragonSoulGrade));
  } else if (type === 76) {
    current = learnedHeroRunes(account, options).some((rune) => rune.runeType === asInt(para1))
      ? target : 0;
  } else if (type === 78) {
    current = Math.min(target, runeRankForCondition(account, condition, options));
  } else if (type === 203) {
    current = Math.min(target, mountValueRank(account, options));
  } else if (type === 23) {
    const nodeByQuest = {
      10: 1000103,
      20: 1000104,
      30: 1000106,
      40: 1000203,
      50: 1000205,
    };
    const nodeId = nodeByQuest[Number(questId)];
    const completed = new Set((Array.isArray(state.completedCampaignNodes)
      ? state.completedCampaignNodes : []).map(Number));
    current = nodeId && completed.has(nodeId) ? target : 0;
  } else if ([18, 19, 20, 25, 26, 34, 38, 42, 45, 54, 59, 60, 61, 71, 91,
    96, 98, 99, 100, 102, 103].includes(type)) {
    // Type 96 "Help players to clear MP dungeon" (Asima circuit quests
    // 934-943, 974-975): the counter is recorded by the multiplayer Blitz
    // settle step (server/index.js settleRoomBlitzMember), once per clear
    // while another party member's grade is inside the condition's
    // [Para3, Para4] band. Target is Para2 (1 clear).
    current = Math.min(target, asInt(state.questCounters
      && state.questCounters[`${Number(questId)}:${id}`]));
  } else {
    // An unmodeled objective stays incomplete. The server must not turn a
    // guild, arena, Wilds, or remote-service objective into a reward claim.
    supported = false;
    current = Math.min(target, savedQuestCondition(account, questId, id));
  }

  return {
    conditionId: id,
    index: Math.max(0, Math.min(3, id - 1)),
    current,
    target,
    supported,
    complete: supported && target > 0 && current >= target,
  };
}

function evaluateQuestObjectives(account, questId, conditionRows, options = {}) {
  const rows = (Array.isArray(conditionRows) ? conditionRows : [])
    .filter((row) => Number(row && row.TemplateId) === Number(questId))
    .sort((left, right) => Number(left.CondictionID) - Number(right.CondictionID));
  const conditions = [0, 0, 0, 0];
  const objectives = rows.map((row) => objectiveForCondition(account, questId, row, options));
  for (const objective of objectives) conditions[objective.index] = objective.current;
  return {
    complete: objectives.length > 0 && objectives.every((objective) => objective.complete),
    supported: objectives.length > 0 && objectives.every((objective) => objective.supported),
    conditions,
    objectives,
    unsupportedConditionTypes: [...new Set(rows.filter((row, index) => !objectives[index].supported)
      .map((row) => Number(row.CondictionType)))],
  };
}

function addQuestCounter(account, questId, conditionId, amount, target) {
  const increment = asInt(amount);
  if (!increment) return false;
  const gameState = { ...(account.gameState || {}) };
  const counters = { ...(gameState.questCounters || {}) };
  const key = `${Number(questId)}:${Number(conditionId)}`;
  const previous = asInt(counters[key]);
  const next = Math.min(asInt(target) || Number.MAX_SAFE_INTEGER, previous + increment);
  if (next === previous) return false;
  counters[key] = next;
  account.gameState = { ...gameState, questCounters: counters };
  return true;
}

function recordWildsGoldMineQuestProgress(account, conditionRows, options = {}) {
  if (!account) return false;
  const active = account.gameState && account.gameState.questProgress
    && account.gameState.questProgress.active;
  if (!Array.isArray(active)) return false;
  const occupiedCount = occupiedWildsGoldMineCount(account, options);
  if (!occupiedCount) return false;
  let changed = false;
  for (const entry of active) {
    const questId = Number(entry && entry.templateId);
    for (const row of (Array.isArray(conditionRows) ? conditionRows : [])) {
      if (Number(row && row.TemplateId) !== questId
        || !isGoldMineOccupationCondition(row)) continue;
      const current = asInt(account.gameState && account.gameState.questCounters
        && account.gameState.questCounters[`${questId}:${Number(row.CondictionID) || 1}`]);
      const missing = Math.min(asInt(row.Para2), occupiedCount) - current;
      if (missing > 0) {
        changed = addQuestCounter(account, questId, row.CondictionID, missing, row.Para2) || changed;
      }
    }
  }
  return changed;
}

function recordQuestActionProgress(account, conditionRows, conditionTypes, options = {}) {
  if (!account) return false;
  const active = account.gameState && account.gameState.questProgress
    && account.gameState.questProgress.active;
  if (!Array.isArray(active)) return false;
  const types = new Set((Array.isArray(conditionTypes) ? conditionTypes : [conditionTypes]).map(Number));
  const predicate = typeof options.predicate === 'function' ? options.predicate : () => true;
  const amount = Math.max(1, asInt(options.amount, 1));
  let changed = false;
  for (const entry of active) {
    const questId = Number(entry && entry.templateId);
    for (const row of (Array.isArray(conditionRows) ? conditionRows : [])) {
      if (Number(row && row.TemplateId) !== questId || !types.has(Number(row && row.CondictionType))
        || !predicate(row, entry)) continue;
      changed = addQuestCounter(account, questId, row.CondictionID, amount, row.Para2) || changed;
    }
  }
  return changed;
}

function recordQuestBattleProgress(account, battle, conditionRows, campaignNodes = [], options = {}) {
  if (!account || !battle) return false;
  const gameState = account.gameState || {};
  const progress = gameState.questProgress || {};
  const active = Array.isArray(progress.active) ? progress.active : [];
  const enemyIds = Array.isArray(battle.enemyTemplateIds) ? battle.enemyTemplateIds : [];
  const enemyCounts = Array.isArray(battle.enemyArmyCounts) ? battle.enemyArmyCounts : [];
  const aliveHp = Array.isArray(battle.enemyHp) ? battle.enemyHp : [];
  const node = (Array.isArray(campaignNodes) ? campaignNodes : [])
    .find((row) => Number(row.Id) === Number(battle.nodeId));
  let changed = false;

  for (const entry of active) {
    const questId = Number(entry.templateId);
    const rows = (Array.isArray(conditionRows) ? conditionRows : [])
      .filter((row) => Number(row.TemplateId) === questId
        && [25, 26].includes(Number(row.CondictionType)));
    for (const row of rows) {
      const objective = objectiveForCondition(account, questId, row, options);
      if (!objective.supported || objective.complete) continue;
      const type = Number(row.CondictionType);
      const title = String(row.CondictionTitle_en || '').trim();
      const collectsEnemyTemplates = /^collect\b/i.test(title)
        && conditionCollectsEnemyTemplates(row, options);
      if (/^collect\b/i.test(title) && !collectsEnemyTemplates) continue;
      const campaignScope = Number(row.Para3) || 0;
      if (!campaignScopeMatches(campaignScope, battle, node)) continue;
      const targetIds = new Set(conditionItemIds(row));
      const pawnTargets = pawnTemplatesForCondition(row, options);
      const targets = new Set([...targetIds, ...pawnTargets]);
      let defeated = 0;
      for (let index = 0; index < enemyIds.length; index += 1) {
        if (!targets.has(Number(enemyIds[index])) || asInt(aliveHp[index]) > 0) continue;
        defeated += Math.max(1, asInt(enemyCounts[index]) || 1);
      }
      if (type === 26 && !collectsEnemyTemplates && battle.enemyTemplateKinds
        && !battle.enemyTemplateKinds.some((kind, index) => kind === 'hero'
          && targets.has(Number(enemyIds[index])) && asInt(aliveHp[index]) <= 0)) {
        defeated = 0;
      }
      if (defeated) changed = addQuestCounter(account, questId, row.CondictionID, defeated, objective.target) || changed;
    }
  }
  return changed;
}

function recordFormationQuestProgress(account, conditionRows) {
  const progress = account && account.gameState && account.gameState.questProgress || {};
  const active = Array.isArray(progress.active) ? progress.active : [];
  let changed = false;
  const hasFormation = Array.isArray(account && account.gameState && account.gameState.armyPawns)
    && account.gameState.armyPawns.some((entry) => asInt(entry && entry.count) > 0);
  if (!hasFormation) return false;
  for (const entry of active) {
    const questId = Number(entry.templateId);
    const rows = (Array.isArray(conditionRows) ? conditionRows : [])
      .filter((row) => Number(row.TemplateId) === questId && Number(row.CondictionType) === 34);
    for (const row of rows) {
      changed = addQuestCounter(account, questId, row.CondictionID, 1, row.Para2) || changed;
    }
  }
  return changed;
}

const CLOUD_CITY_NPC_BY_DIALOGUE = new Map([
  ['talk to the priest', 'andrew, priest'],
  ['talk to the guard', 'al, guard recruitment'],
  ['talk to asima', 'asima, circuit quests'],
  ['talk to lilith', 'lilith, amethyst exchange'],
  ['talk to lara', 'lara, mystery shop'],
  ['talk to berdim', 'berdim'],
  ['talk to dinah', 'dinah, hall of heroes'],
  ['talk to azrael', 'azrael, sylph arena'],
  ['learn about marriage', 'andrew, priest'],
  ['learn about guard', 'al, guard recruitment'],
  ['learn about class advancement', 'brad class advancement'],
]);

function campaignNpcConditionMatchesNode(condition, node) {
  if (!condition || !node || Number(condition.CondictionType) !== 85) return false;
  const configured = String(condition.Para4 || '').split(',')
    .map((value) => Number(value.trim()));
  const mapId = Number(node.CampaignId ?? node.MapId) || 0;
  if (Number.isInteger(configured[0]) && configured[0] > 0
    && Number.isInteger(configured[1]) && configured[1] > 0
    && configured[0] === mapId && configured[1] === Number(node.Id)) return true;

  if (mapId !== 10000 || Number(node.MasterType) !== 61) return false;
  const expectedName = CLOUD_CITY_NPC_BY_DIALOGUE.get(
    String(condition.CondictionTitle_en || '').trim().toLowerCase(),
  );
  return Boolean(expectedName)
    && expectedName === String(node.NodeName_en || '').trim().toLowerCase();
}

function isCampaignNpcQuestNode(conditionRows, node) {
  return Boolean(node) && (Array.isArray(conditionRows) ? conditionRows : [])
    .some((condition) => campaignNpcConditionMatchesNode(condition, node));
}

function recordCampaignNpcQuestProgress(account, conditionRows, node) {
  if (!account || !node) return false;
  let changed = false;
  const active = account.gameState && account.gameState.questProgress
    && account.gameState.questProgress.active;
  if (!Array.isArray(active)) return false;
  for (const entry of active) {
    const questId = Number(entry && entry.templateId);
    for (const row of (Array.isArray(conditionRows) ? conditionRows : [])) {
      if (Number(row && row.TemplateId) !== questId
        || !campaignNpcConditionMatchesNode(row, node)) continue;
      changed = addQuestCounter(account, questId, row.CondictionID, 1, row.Para2) || changed;
    }
  }
  return changed;
}

function recordCloudCityNpcQuestProgress(account, conditionRows, node) {
  if (!account || !node || Number(node.MapId) !== 10000) return false;
  return recordCampaignNpcQuestProgress(account, conditionRows, node);
}

module.exports = {
  LOCAL_MAINLINE_QUEST_IDS,
  PROTECTED_SIDE_QUEST_IDS,
  GUARD_QUEST_CHAIN_IDS,
  CLASS_ADVANCEMENT_QUEST_IDS,
  DAILY_CYCLE_QUEST_IDS,
  CIRCUIT_QUEST_IDS,
  WILDS_CITY_QUEST_IDS,
  WILDS_CITY_QUEST_PREREQUISITE_ID,
  isWildsCityQuestUnlocked,
  wildsCityQuestToOffer,
  sideQuestsToOffer,
  objectiveForCondition,
  evaluateQuestObjectives,
  nextLocalMainlineQuest,
  isCampaignNpcQuestNode,
  recordCampaignNpcQuestProgress,
  recordCloudCityNpcQuestProgress,
  recordFormationQuestProgress,
  recordWildsGoldMineQuestProgress,
  recordQuestActionProgress,
  recordQuestBattleProgress,
};
