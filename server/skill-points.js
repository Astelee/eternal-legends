'use strict';

// These rules mirror the bundled client's SkillPoint calculator and normal
// skill-tree request path. Tutorial-granted skills are kept outside the
// spendable tree so a reset does not take away the opening combat skills.
const FREE_SKILL_RESET_MAX_GRADE = 25;
const DEFAULT_SKILL_RESET_GOLD_PER_GRADE = 10000;
const SKILL_POINT_RESET_REQUEST_CODE = 5184;
const SKILL_POINT_UPGRADE_REQUEST_CODE = 5185;
const SKILL_POINT_UPGRADE_RESPONSE_CODE = 60;
const SKILL_POINT_RESET_RESPONSE_CODE = 61;
const SKILL_FAST_KEY_REQUEST_CODE = 5167;
const SKILL_FAST_KEY_RESPONSE_CODE = 64;
const SKILL_FAST_KEY_SLOT_COUNT = 6;
const SKILL_POINTS_PER_AWARD = 2;
// The three playable class skill trees in release 4.1.12 each have 21 chains
// with five ranks (105 spendable points). The grade-award schedule would
// otherwise reach 110, leaving five points after every class skill is maxed.
const SKILL_POINT_MAX_TOTAL = 105;
// The live 4.2.1.0 client awards ONE point per award grade and has no cap:
// grades 2,4,...,80 then 85,90,...,155 — 55 points at grade 160. The
// legacy 4.1.12.0 bundle awarded two per grade (capped at 105), which is
// what totalSkillPointsAtGrade still mirrors. Accounts created before this
// fix keep the legacy award (their unspent points are never taken away);
// accounts created after it carry `skillPointsV2` and use the live
// client's award, so a new character arrives at the city (grade 6,
// total 3) with exactly 1 point left after the two tutorial ranks
// (1 point each: Raio Elétrico at creation, Chuva de Fogo at the blessing).
const SKILL_POINTS_PER_AWARD_V2 = 1;

function totalSkillPointsAtGrade(value) {
  const grade = Math.max(0, Math.min(160, Math.floor(Number(value) || 0)));
  let points = 0;
  for (let nextGrade = 1; nextGrade <= grade; nextGrade += 1) {
    const interval = nextGrade <= 80 ? 2 : (nextGrade < 160 ? 5 : 0);
    if (interval > 0 && nextGrade % interval === 0 && points < SKILL_POINT_MAX_TOTAL) {
      points += Math.min(SKILL_POINTS_PER_AWARD, SKILL_POINT_MAX_TOTAL - points);
    }
  }
  return Math.min(SKILL_POINT_MAX_TOTAL, points);
}

function totalSkillPointsAtGradeV2(value) {
  const grade = Math.max(0, Math.min(160, Math.floor(Number(value) || 0)));
  let points = 0;
  for (let nextGrade = 1; nextGrade <= grade; nextGrade += 1) {
    const interval = nextGrade <= 80 ? 2 : (nextGrade < 160 ? 5 : 0);
    if (interval > 0 && nextGrade % interval === 0) points += SKILL_POINTS_PER_AWARD_V2;
  }
  return points;
}

function totalSkillPointsForAccount(account) {
  const gameState = account && account.gameState;
  if (gameState && gameState.skillPointsV2) return totalSkillPointsAtGradeV2(account && account.grade);
  return totalSkillPointsAtGrade(account && account.grade);
}

function storedSkillTree(account) {
  const value = account && account.gameState && account.gameState.skillTree;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .map(([index, templateId]) => [String(Number(index)), Number(templateId)])
    .filter(([index, templateId]) => Number.isInteger(Number(index))
      && Number(index) >= 0 && Number.isInteger(templateId) && templateId > 0));
}

function skillPointCost(account, skillTemplates) {
  const gameState = account && account.gameState;
  const trackedSpend = Number(gameState && gameState.skillPointsSpent);
  if (Number.isInteger(trackedSpend) && trackedSpend >= 0) return trackedSpend;

  // Older local saves predate the spend ledger. Their existing tree ranks
  // each represent one point per learned rank.
  return Object.values(storedSkillTree(account)).reduce((total, templateId) => {
    const template = skillTemplates && skillTemplates.get(Number(templateId));
    return total + Math.max(1, Number(template && template.Grades) || 1);
  }, 0);
}

function remainingSkillPoints(account, skillTemplates) {
  return Math.max(0,
    totalSkillPointsForAccount(account) - skillPointCost(account, skillTemplates));
}

function skillTreeSkillIds(account) {
  return Object.entries(storedSkillTree(account))
    .sort(([indexA], [indexB]) => Number(indexA) - Number(indexB))
    .map(([, templateId]) => templateId);
}

function mergeHeroSkillIds(tutorialSkillIds, account, skillTemplates) {
  const result = [];
  const positionsBySonType = new Map();
  for (const skillId of [...(tutorialSkillIds || []), ...skillTreeSkillIds(account)]) {
    const id = Number(skillId);
    const skill = skillTemplates && skillTemplates.get(id);
    if (!skill || !Number.isInteger(id) || id <= 0) continue;
    const sonType = Number(skill.SonType) || id;
    const position = positionsBySonType.get(sonType);
    if (position === undefined) {
      positionsBySonType.set(sonType, result.length);
      result.push(id);
      continue;
    }
    const existing = skillTemplates.get(result[position]);
    if (Number(skill.Grades) > Number(existing && existing.Grades)) result[position] = id;
  }
  return result;
}

function activeSkillSonTypes(skillIds, skillTemplates) {
  const result = [];
  const seen = new Set();
  for (const skillId of skillIds || []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId));
    const sonType = Number(skill && skill.SonType) || 0;
    // The release skill table marks usable combat actions with UseWay=1.
    // Passive effects (UseWay=2) remain learned, but never occupy a hotkey.
    if (!skill || Number(skill.UseWay) !== 1 || !Number.isInteger(sonType)
      || sonType <= 0 || seen.has(sonType)) continue;
    seen.add(sonType);
    result.push(sonType);
  }
  return result;
}

function defaultSkillFastKey(skillIds, skillTemplates, slotCount = SKILL_FAST_KEY_SLOT_COUNT) {
  const count = Math.max(0, Math.floor(Number(slotCount) || 0));
  return [...activeSkillSonTypes(skillIds, skillTemplates), ...Array(count).fill(-1)]
    .slice(0, count)
    .join(',');
}

function sanitizeSkillFastKey(value, learnedSkillIds, skillTemplates, slotCount = SKILL_FAST_KEY_SLOT_COUNT) {
  const count = Math.max(0, Math.floor(Number(slotCount) || 0));
  const allowed = new Set(activeSkillSonTypes(learnedSkillIds, skillTemplates));
  const assigned = new Set();
  const slots = String(value ?? '').split(',').slice(0, count).map((rawValue) => {
    const sonType = Number(rawValue);
    if (!Number.isInteger(sonType) || sonType <= 0 || !allowed.has(sonType) || assigned.has(sonType)) {
      return -1;
    }
    assigned.add(sonType);
    return sonType;
  });
  while (slots.length < count) slots.push(-1);
  return slots.join(',');
}

function skillFastKeyForLoadout(account, index, learnedSkillIds, skillTemplates) {
  const gameState = account && account.gameState || {};
  const requestedIndex = Number(index);
  const skillIndex = Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex <= 2
    ? requestedIndex : 0;
  const storedByIndex = gameState.skillFastKeys && typeof gameState.skillFastKeys === 'object'
    && !Array.isArray(gameState.skillFastKeys) ? gameState.skillFastKeys : {};
  let value = storedByIndex[String(skillIndex)];

  // Before the two skill bars were stored independently, `skillFastKey` held
  // whichever bar was active most recently. Migrate that legacy value to the
  // index that was active when it was saved instead of copying one bar into
  // both slots.
  const legacyIndexValue = Number(gameState.skillFastKeyIndex ?? gameState.skillIndex ?? 0);
  const legacyIndex = Number.isInteger(legacyIndexValue) && legacyIndexValue >= 0 && legacyIndexValue <= 2
    ? legacyIndexValue : 0;
  if (value === undefined && skillIndex === legacyIndex) value = gameState.skillFastKey;
  if (value === undefined || value === null) {
    value = defaultSkillFastKey(learnedSkillIds, skillTemplates);
  }
  return sanitizeSkillFastKey(value, learnedSkillIds, skillTemplates);
}

function saveSkillFastKeyForLoadout(account, index, value, learnedSkillIds, skillTemplates) {
  if (!account) return '';
  const requestedIndex = Number(index);
  const skillIndex = Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex <= 2
    ? requestedIndex : 0;
  const fastKey = sanitizeSkillFastKey(value, learnedSkillIds, skillTemplates);
  const gameState = account.gameState || {};
  const storedByIndex = gameState.skillFastKeys && typeof gameState.skillFastKeys === 'object'
    && !Array.isArray(gameState.skillFastKeys) ? gameState.skillFastKeys : {};
  const skillFastKeys = { ...storedByIndex };

  // Older saves kept only the active bar in `skillFastKey`. Preserve that
  // legacy bar before the first save to the other index overwrites the field.
  const legacyIndexValue = Number(gameState.skillFastKeyIndex ?? gameState.skillIndex ?? 0);
  const legacyIndex = Number.isInteger(legacyIndexValue) && legacyIndexValue >= 0 && legacyIndexValue <= 2
    ? legacyIndexValue : 0;
  if (gameState.skillFastKey !== undefined && gameState.skillFastKey !== null
    && skillFastKeys[String(legacyIndex)] === undefined) {
    skillFastKeys[String(legacyIndex)] = sanitizeSkillFastKey(
      gameState.skillFastKey, learnedSkillIds, skillTemplates,
    );
  }
  skillFastKeys[String(skillIndex)] = fastKey;

  account.gameState = {
    ...gameState,
    skillFastKey: fastKey,
    skillFastKeyIndex: skillIndex,
    skillFastKeys,
  };
  return fastKey;
}

function skillUpgradePacketSequence(update) {
  // Apply the rank to the already-initialized native skill node first. The
  // following hero refresh then updates the learned-skill script and point
  // balance, which also refreshes the newly unlocked skill buttons.
  return [
    { kind: 'skill-upgrade', payload: update },
    { kind: 'hero-info' },
  ];
}

function skillPointResetPacketSequence(response) {
  const steps = [{ kind: 'skill-reset', payload: response }];
  // The native reset response clears the skill tree. A full reset must not
  // replay tutorial starter ranks after that response; hero info carries the
  // empty learned-skill script and refunded point balance.
  steps.push({ kind: 'hero-info' });
  return steps;
}

function skillPointResetCost(gradeValue, goldPerGrade = DEFAULT_SKILL_RESET_GOLD_PER_GRADE) {
  const grade = Math.floor(Number(gradeValue) || 0);
  const unitCost = Math.max(0, Math.floor(Number(goldPerGrade) || 0));
  return grade >= FREE_SKILL_RESET_MAX_GRADE ? grade * unitCost : 0;
}

function skillPointResetResponse(account, request, goldPerGrade = DEFAULT_SKILL_RESET_GOLD_PER_GRADE) {
  const grade = Number(account && account.grade);
  const payType = Number(request && request.payType);
  const type = Number(request && request.type) || 0;
  const cost = skillPointResetCost(grade, goldPerGrade);
  const availableGold = Math.max(0, Number(account && account.gameState && account.gameState.gold) || 0);
  // The bundled client enables reset while free tutorial skills are listed,
  // even when no spendable tree rank has been allocated. A free reset can be
  // acknowledged safely because the protocol handler restores those ranks.
  const hasAllocatedTreeSkills = Object.keys(storedSkillTree(account)).length > 0;
  const freeReset = Number.isInteger(grade)
    && grade >= 1
    && grade < FREE_SKILL_RESET_MAX_GRADE
    && payType === 0;
  const paidReset = Number.isInteger(grade)
    && grade >= FREE_SKILL_RESET_MAX_GRADE
    && payType === 1
    && availableGold >= cost;

  // UpdatedSkillMsg.type 0 is the normal skill tree in the bundled handler.
  return {
    templateId: 0,
    index: 0,
    resetResult: type === 0 && (freeReset || (hasAllocatedTreeSkills && paidReset)),
    type,
  };
}

function resetSkillTree(account, goldCost = 0) {
  if (!account) return false;
  const emptyFastKey = Array(SKILL_FAST_KEY_SLOT_COUNT).fill(-1).join(',');
  const gameState = {
    ...(account.gameState || {}),
    skillTree: {},
    skillPointsSpent: 0,
    skillResetApplied: true,
    skillFastKey: emptyFastKey,
    skillFastKeyIndex: Math.max(0, Math.min(2,
      Math.floor(Number(account.gameState && account.gameState.skillIndex) || 0))),
    skillFastKeys: { '0': emptyFastKey, '1': emptyFastKey, '2': emptyFastKey },
  };
  const cost = Math.max(0, Math.floor(Number(goldCost) || 0));
  if (cost > 0) gameState.gold = Math.max(0, Number(gameState.gold) - cost);
  account.gameState = gameState;
  return true;
}

function skillUpgradeResult(account, request, skillTemplates, knownSkillIds = []) {
  const type = Number(request && request.type) || 0;
  if (type !== 0) return { ok: false, reason: 'unsupported-skill-type' };

  const requestedTemplateId = Number(request && request.skillTempId) || 0;
  const target = skillTemplates && skillTemplates.get(requestedTemplateId);
  const job = Number(account && account.job) || 0;
  if (!target || Number(target.MasterType) !== job) {
    return { ok: false, reason: 'skill-not-in-character-class' };
  }

  const index = Number(target.Index);
  if (!Number.isInteger(index) || index < 0) return { ok: false, reason: 'invalid-skill-index' };
  const tree = storedSkillTree(account);
  // Tutorial-granted skills live in SkillScript but deliberately are not
  // charged to the persisted skill tree. The bundled client still treats
  // those as learned ranks and sends their NextTemplateId when upgrading.
  // Resolve that rank as the current node when there is no spendable tree
  // entry yet; otherwise every attempted upgrade of a free starter skill
  // looks like an invalid first-rank activation.
  const knownRank = [...(knownSkillIds || [])]
    .map((id) => skillTemplates && skillTemplates.get(Number(id)))
    .filter((skill) => skill
      && Number(skill.MasterType) === job
      && Number(skill.Index) === index)
    .sort((a, b) => Number(b.Grades) - Number(a.Grades))[0];
  const currentId = Number(tree[String(index)])
    || Number(knownRank && knownRank.TemplateId)
    || 0;
  const current = currentId
    ? skillTemplates.get(currentId)
    : [...skillTemplates.values()]
      .filter((row) => Number(row.MasterType) === job && Number(row.Index) === index)
      .sort((a, b) => Number(a.Grades) - Number(b.Grades))[0];
  if (!current) return { ok: false, reason: 'skill-chain-not-found' };

  const expectedTemplateId = currentId
    ? Number(current.NextTemplateId) || 0
    : Number(current.TemplateId) || 0;
  if (!expectedTemplateId || requestedTemplateId !== expectedTemplateId) {
    return { ok: false, reason: 'skill-rank-not-next' };
  }
  if (Number(target.NeedPlayerGrade) > Number(account.grade)) {
    return { ok: false, reason: 'character-level-too-low' };
  }

  const known = [...(knownSkillIds || []), ...skillTreeSkillIds(account)]
    .map((id) => skillTemplates.get(Number(id)))
    .filter(Boolean);
  const prerequisites = String(target.PreTemplateId || '').split(',')
    .map(Number).filter((id) => id > 0);
  for (const prerequisiteId of prerequisites) {
    const prerequisite = skillTemplates.get(prerequisiteId);
    const satisfied = prerequisite && known.some((learned) => (
      Number(learned.MasterType) === job
      && Number(learned.SonType) === Number(prerequisite.SonType)
      && Number(learned.Grades) >= Number(prerequisite.Grades)
    ));
    if (!satisfied) return { ok: false, reason: 'skill-prerequisite-not-learned' };
  }

  const pointsBefore = remainingSkillPoints(account, skillTemplates);
  if (pointsBefore < 1) return { ok: false, reason: 'no-skill-points' };

  tree[String(index)] = requestedTemplateId;
  const gameState = { ...(account.gameState || {}), skillTree: tree };
  // A client activation is gated on at least one available point and spends
  // exactly one. Rank numbers are cumulative, but free tutorial ranks must
  // not be charged again when the player buys their next rank.
  gameState.skillPointsSpent = totalSkillPointsForAccount(account) - pointsBefore + 1;
  account.gameState = gameState;
  return {
    ok: true,
    response: { templateId: requestedTemplateId, index, resetResult: false, type: 0 },
    pointsBefore,
    pointsAfter: remainingSkillPoints(account, skillTemplates),
  };
}

module.exports = {
  FREE_SKILL_RESET_MAX_GRADE,
  SKILL_POINT_RESET_REQUEST_CODE,
  SKILL_POINT_UPGRADE_REQUEST_CODE,
  SKILL_POINT_UPGRADE_RESPONSE_CODE,
  SKILL_POINT_RESET_RESPONSE_CODE,
  SKILL_FAST_KEY_REQUEST_CODE,
  SKILL_FAST_KEY_RESPONSE_CODE,
  SKILL_FAST_KEY_SLOT_COUNT,
  SKILL_POINTS_PER_AWARD,
  SKILL_POINT_MAX_TOTAL,
  DEFAULT_SKILL_RESET_GOLD_PER_GRADE,
  totalSkillPointsAtGrade,
  totalSkillPointsAtGradeV2,
  totalSkillPointsForAccount,
  skillPointCost,
  remainingSkillPoints,
  skillTreeSkillIds,
  mergeHeroSkillIds,
  activeSkillSonTypes,
  defaultSkillFastKey,
  sanitizeSkillFastKey,
  skillFastKeyForLoadout,
  saveSkillFastKeyForLoadout,
  skillUpgradePacketSequence,
  skillPointResetPacketSequence,
  skillPointResetCost,
  skillPointResetResponse,
  resetSkillTree,
  skillUpgradeResult,
};
