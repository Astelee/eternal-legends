'use strict';

const { extraJobSkillIds } = require('./extra-jobs');

const CLAIMED_ACHIEVEMENT_IDS = 'claimedAchievementIds';
const CLAIMED_SUMMARY_IDS = 'claimedAchievementSummaryIds';

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function nonNegative(value) {
  return Math.max(0, int(value));
}

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function isSummary(row) {
  return Number(row && row.Type1) === 0 && Number(row && row.Type2) === 0;
}

function validAchievement(row) {
  return row && Number.isInteger(Number(row.Id))
    && Number.isFinite(Number(row.Target)) && Number(row.Target) > 0;
}

function achievementTarget(row) {
  const target = nonNegative(row && row.Target);
  // The release's final troop-type achievement asks for eight types, but the
  // local troop roster only contains six distinct troop templates.
  return Number(row && row.Type3) === 1105 && target > 6 ? 6 : target;
}

function claimedIds(state, key) {
  const value = state && state[key];
  return new Set(Array.isArray(value)
    ? value.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : []);
}

function countEquippedEquipment(state, itemTemplates, predicate) {
  const inventory = rows(state && state.inventory);
  return inventory.filter((entry) => {
    if (Number(entry && entry.bagType) !== 4) return false;
    const template = itemTemplates && itemTemplates.get(Number(entry.templateId));
    return template && Number(template.MasterType) === 1 && predicate(entry, template);
  }).length;
}

function createAchievementMetrics({ account, itemTemplates, skillTemplates, battlePower, state = account && account.gameState } = {}) {
  const grade = nonNegative(account && account.grade);
  const equippedCount = (limit) => countEquippedEquipment(state, itemTemplates,
    (_entry, template) => Number(template.NeedGrades) >= limit);
  const qualityCount = (level, quality) => countEquippedEquipment(state, itemTemplates, (entry, template) => {
    const itemLevel = Number(entry.itemLevel ?? entry.level ?? template.NeedGrades) || 0;
    // Release item templates store equipment rarity in Profile; Quality is
    // present on some ad-hoc inventory records but not in the shipped table.
    const itemQuality = Number(entry.quality ?? entry.Quality ?? template.Quality ?? template.Profile) || 0;
    return itemLevel >= level && itemQuality >= quality;
  });
  const strengthenCount = (limit) => countEquippedEquipment(state, itemTemplates,
    (entry) => Number(entry.strengthenGrade) >= limit);
  const counters = state && state.achievementCounters && typeof state.achievementCounters === 'object'
    ? state.achievementCounters : {};
  const skillTree = state && state.skillTree && typeof state.skillTree === 'object'
    && !Array.isArray(state.skillTree) ? Object.values(state.skillTree) : [];
  const skillAccount = account ? { ...account, gameState: state || {} } : null;
  // Character skill mastery includes learned specialization Codex skills as
  // well as the ordinary skill tree. extraJobSkillIds keeps only each learned
  // skill family’s highest rank, so rank upgrades do not inflate progress.
  const learnedCharacterSkills = new Set([
    ...skillTree.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0),
    ...extraJobSkillIds(skillAccount, skillTemplates),
  ]);
  const sylphs = [];
  const seenSylphIds = new Set();
  for (const pet of rows(state && state.sylphs)) {
    const petId = nonNegative(pet && pet.petId);
    const templateId = nonNegative(pet && pet.templateId);
    if (!petId || !templateId || seenSylphIds.has(petId)) continue;
    seenSylphIds.add(petId);
    sylphs.push(pet);
  }

  return (row) => {
    const targetType = Number(row && row.Type3);
    switch (targetType) {
      case 2:
        return grade;
      case 3:
        return nonNegative(typeof battlePower === 'function' ? battlePower(account) : battlePower);
      case 4:
        return equippedCount(nonNegative(row.Limit));
      case 5: {
        const [level, quality] = String(row.Limit || '').split(',').map(Number);
        if (!Number.isFinite(level) || !Number.isFinite(quality)) return 0;
        return qualityCount(level, quality);
      }
      case 6:
        return strengthenCount(nonNegative(row.Limit));
      case 8:
        return nonNegative(counters.equipmentRefreshes);
      case 10:
        return sylphs.length;
      case 11:
        return sylphs.reduce((highest, pet) => Math.max(highest,
          nonNegative(pet && pet.quality) || nonNegative(pet && pet.initQuality) || 1), 0);
      // Local Personal Growth categories use separate metric IDs. Each metric
      // reads the same persisted state that backs its corresponding feature.
      case 1101: {
        const mounts = rows(state && state.mountAvatars)
          .filter((mount) => mount && mount.isExist !== false && nonNegative(mount.mountTempId) > 0);
        return new Set(mounts.map((mount) => nonNegative(mount.mountTempId))).size;
      }
      case 1102: {
        return learnedCharacterSkills.size;
      }
      case 1103: {
        const runes = rows(state && state.heroRunes)
          .map((rune) => nonNegative(rune && rune.runeId)).filter((runeId) => runeId > 0);
        return new Set(runes).size;
      }
      case 1104: {
        const holes = Array.isArray(state && state.runeHoles) ? state.runeHoles
          : state && state.runeHoles && typeof state.runeHoles === 'object'
            ? Object.values(state.runeHoles) : [];
        return holes.filter((hole) => nonNegative(hole && hole.grade) > 0).length;
      }
      case 1105: {
        const ownedTroops = [
          ...rows(state && state.troopStock),
          ...rows(state && state.armyPawns),
        ].filter((troop) => nonNegative(troop && troop.count) > 0)
          .map((troop) => nonNegative(troop && troop.templateId))
          .filter((templateId) => templateId > 0);
        return new Set(ownedTroops).size;
      }
      case 1106: {
        const stars = rows(state && state.starItems)
          .filter((star) => star && star.exist !== false
            && nonNegative(star.templateId) > 0 && nonNegative(star.id) > 0)
          .map((star) => nonNegative(star.id));
        return new Set(stars).size;
      }
      case 1107:
        return nonNegative(state && state.storeGrade);
      case 1108: {
        const fateGp = state && state.fate && state.fate.gp && typeof state.fate.gp === 'object'
          ? Object.values(state.fate.gp) : [];
        return fateGp.reduce((total, value) => total + nonNegative(value), 0);
      }
      case 1109:
        return nonNegative(state && state.dragonTattoo && state.dragonTattoo.coreStep);
      case 1110:
        return nonNegative(state && state.honorEquipLevel);
      case 1201: {
        const mazeEntries = state && state.mazeProgress && typeof state.mazeProgress === 'object'
          ? Object.values(state.mazeProgress) : [];
        return mazeEntries.reduce((highest, progress) => Math.max(highest,
          nonNegative(progress && progress.maxIndex)), 0);
      }
      case 1202: {
        const expedition = state && state.sylphExpedition && typeof state.sylphExpedition === 'object'
          ? state.sylphExpedition : {};
        const cleared = Array.isArray(expedition.clearedStageIds)
          ? new Set(expedition.clearedStageIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)).size
          : 0;
        return Math.max(cleared, nonNegative(expedition.nowIndex));
      }
      case 1203:
        return nonNegative(counters.sylphIslandBattles);
      case 1204: {
        const outland = state && state.petChallenge && typeof state.petChallenge === 'object'
          ? state.petChallenge : {};
        return Math.max(nonNegative(outland.outlandBattleCount), rows(outland.challengeLog).length);
      }
      default:
        // Unsupported Type3 families stay at zero rather than claiming
        // progress without a release-backed metric.
        return 0;
    }
  };
}

function createAchievementProgress({ state = {}, achievementRows = [], metrics = () => 0 } = {}) {
  const claimed = claimedIds(state, CLAIMED_ACHIEVEMENT_IDS);
  const pointTotal = rows(achievementRows)
    .filter((row) => validAchievement(row) && !isSummary(row) && claimed.has(int(row.Id)))
    .reduce((sum, row) => sum + nonNegative(row.Achievement), 0);
  return (row) => isSummary(row) ? pointTotal : nonNegative(metrics(row));
}

function achievementRowInfo(row, state, progressFor) {
  const summary = isSummary(row);
  const claims = claimedIds(state, summary ? CLAIMED_SUMMARY_IDS : CLAIMED_ACHIEVEMENT_IDS);
  const progress = nonNegative(progressFor(row));
  return {
    id: int(row.Id),
    value: progress,
    status: claims.has(int(row.Id)) ? 2 : progress >= achievementTarget(row) ? 1 : 0,
  };
}

function achievementSummary(state, achievementRows, progressFor) {
  const detailRows = rows(achievementRows).filter((row) => validAchievement(row) && !isSummary(row));
  const claimed = claimedIds(state, CLAIMED_ACHIEVEMENT_IDS);
  const byType = new Map();
  let totalPoint = 0;
  for (const row of detailRows) {
    if (!claimed.has(int(row.Id))) continue;
    const points = nonNegative(row.Achievement);
    const type1 = int(row.Type1);
    totalPoint += points;
    byType.set(type1, (byType.get(type1) || 0) + points);
  }
  const pointTypes = [...new Set(detailRows.map((row) => int(row.Type1)))].sort((a, b) => a - b);
  return {
    totalPoint,
    pointInfo: pointTypes.map((type1) => ({ type1, point: byType.get(type1) || 0 })),
  };
}

function achievementBoardInfo(state, achievementRows, categoryRows, progressFor) {
  const configCategories = rows(categoryRows)
    .filter((row) => Number.isInteger(Number(row.Type1)) && Number.isInteger(Number(row.Type2)));
  const seen = new Set();
  const categories = configCategories.filter((row) => {
    const key = `${int(row.Type1)}:${int(row.Type2)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  categories.unshift({ Type1: 0, Type2: 0 });
  return categories.map((category) => {
    const matching = rows(achievementRows).filter((row) => validAchievement(row)
      && int(row.Type1) === int(category.Type1) && int(row.Type2) === int(category.Type2));
    const infos = matching.map((row) => achievementRowInfo(row, state, progressFor));
    return {
      type1: int(category.Type1),
      type2: int(category.Type2),
      value: infos.filter((info) => info.status !== 0).length,
      showRedPoint: infos.some((info) => info.status === 1),
    };
  });
}

function achievementListInfo(state, achievementRows, type1, type2, progressFor) {
  return rows(achievementRows)
    .filter((row) => validAchievement(row)
      && int(row.Type1) === int(type1) && int(row.Type2) === int(type2))
    .sort((a, b) => int(a.Id) - int(b.Id))
    .map((row) => achievementRowInfo(row, state, progressFor));
}

function achievementPacketSnapshot(state, achievementRows, categoryRows, progressFor) {
  const categories = achievementBoardInfo(state, achievementRows, categoryRows, progressFor);
  const summary = achievementSummary(state, achievementRows, progressFor);
  const summaryList = achievementListInfo(state, achievementRows, 0, 0, progressFor);
  return { categories, summary, summaryList };
}

function parseAchievementAwards(value) {
  const source = String(value || '').trim();
  if (!source) return [];
  const parsed = source.split('|').map((part) => {
    const [itemIdText, countText] = part.split(',');
    const itemId = Number(itemIdText);
    const count = Number(countText);
    if (!Number.isInteger(itemId) || !Number.isInteger(count) || count <= 0) return null;
    return { itemId, count, isBind: true };
  });
  return parsed.some((item) => !item) ? null : parsed;
}

function findAchievementForRequest(request, achievementRows) {
  const type1 = int(request && request.type1);
  const type2 = int(request && request.type2);
  const id = int(request && request.id);
  // Summary target buttons send (row Id, 0, 0); accept the equivalent
  // (0, 0, row Id) shape too for clients that include the id field directly.
  if ((type2 === 0 && id === 0 && type1 > 0) || (type1 === 0 && type2 === 0 && id > 0)) {
    const summaryId = type1 > 0 ? type1 : id;
    return rows(achievementRows).find((row) => isSummary(row) && int(row.Id) === summaryId) || null;
  }
  // Detail task buttons sendReq(2, Type1, Type2, Id), serialized without
  // reordering as { op:2, id:Id, type1:Type1, type2:Type2 }.
  return rows(achievementRows).find((row) => !isSummary(row)
    && int(row.Id) === id && int(row.Type1) === type1 && int(row.Type2) === type2) || null;
}

function claimAchievement({ state = {}, request, achievementRows = [], progressFor, grantRewards } = {}) {
  const row = findAchievementForRequest(request, achievementRows);
  if (!row || !validAchievement(row)) return { ok: false, reason: 'achievement-not-found' };
  const summary = isSummary(row);
  const key = summary ? CLAIMED_SUMMARY_IDS : CLAIMED_ACHIEVEMENT_IDS;
  const claims = claimedIds(state, key);
  if (claims.has(int(row.Id))) return { ok: false, reason: 'already-claimed', row };

  const progress = nonNegative(progressFor(row));
  if (progress < achievementTarget(row)) {
    return { ok: false, reason: 'achievement-not-complete', row, progress };
  }
  const rewards = parseAchievementAwards(row.Award);
  if (rewards === null) return { ok: false, reason: 'invalid-achievement-award', row };
  if (rewards.length && typeof grantRewards !== 'function') {
    return { ok: false, reason: 'reward-delivery-unavailable', row };
  }

  const delivery = rewards.length ? grantRewards(rewards, state) : { ok: true, state };
  if (!delivery || !delivery.ok) {
    return { ok: false, reason: delivery && delivery.reason || 'reward-delivery-failed', row };
  }
  const nextState = { ...state, ...(delivery.state || {}) };
  nextState[key] = [...claims, int(row.Id)];
  return {
    ok: true,
    row,
    progress,
    rewards,
    state: nextState,
    deliveries: Array.isArray(delivery.deliveries) ? delivery.deliveries : [],
  };
}

module.exports = {
  CLAIMED_ACHIEVEMENT_IDS,
  CLAIMED_SUMMARY_IDS,
  achievementBoardInfo,
  achievementListInfo,
  achievementPacketSnapshot,
  achievementSummary,
  claimAchievement,
  createAchievementMetrics,
  createAchievementProgress,
  findAchievementForRequest,
  parseAchievementAwards,
};
