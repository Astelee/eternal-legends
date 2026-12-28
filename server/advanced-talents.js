'use strict';

const ADVANCED_TALENT_REQUEST_CODE = 5192;
const ADVANCED_TALENT_INFO_RESPONSE_CODE = 4434;
const ADVANCED_TALENT_UPGRADE_TYPE = 38;
const ADVANCED_TALENT_MAX_GRADE = 100;
const DEFAULT_ADVANCED_TALENT_RESET_GOLD = 5000;

function integer(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function normalizeSkillIds(value) {
  return [...new Set(String(value || '').split(',')
    .map((part) => integer(part.trim()))
    .filter((id) => id > 0))];
}

function advancedTalentState(account) {
  const gameState = account && account.gameState || {};
  const talentGrade = Math.max(0, Math.min(ADVANCED_TALENT_MAX_GRADE,
    integer(gameState.advancedTalentGrade)));
  const talentPoint = Math.max(0, Math.min(talentGrade,
    integer(gameState.advancedTalentPoint)));
  return {
    talentGrade,
    talentPoint,
    talentSkill: normalizeSkillIds(gameState.advancedTalentSkill).join(','),
  };
}

function advancedTalentInfoPayload(account) {
  return advancedTalentState(account);
}

function storedAdvancedTalentSkillIds(account, skillTemplates) {
  const state = advancedTalentState(account);
  const job = integer(account && account.job);
  const allowedMasterTypes = new Set([300 + job, 300 + job * 10]);
  return normalizeSkillIds(state.talentSkill).filter((id) => {
    const skill = skillTemplates && skillTemplates.get(id);
    return skill && allowedMasterTypes.has(integer(skill.MasterType))
      && integer(skill.UseWay) === 2;
  });
}

function persistAdvancedTalent(account, state) {
  if (!account) return false;
  account.gameState = {
    ...(account.gameState || {}),
    advancedTalentGrade: Math.max(0, Math.min(ADVANCED_TALENT_MAX_GRADE,
      integer(state && state.talentGrade))),
    advancedTalentPoint: Math.max(0, Math.min(ADVANCED_TALENT_MAX_GRADE,
      integer(state && state.talentPoint))),
    advancedTalentSkill: normalizeSkillIds(state && state.talentSkill).join(','),
  };
  return true;
}

function gradeRowsByLevel(rows) {
  const values = rows instanceof Map ? [...rows.values()] : Array.isArray(rows) ? rows : [];
  return new Map(values.map((row) => [integer(row && row.Grades, -1), row])
    .filter(([grade, row]) => grade >= 0 && integer(row && row.Types) === ADVANCED_TALENT_UPGRADE_TYPE));
}

function allowedAdvancedMasterTypes(job) {
  const normalizedJob = integer(job);
  if (normalizedJob < 1 || normalizedJob > 3) return new Set();
  // The shipped client loads MasterType 30{job} and 3{job}0 for the selected class.
  return new Set([300 + normalizedJob, 300 + normalizedJob * 10]);
}

function upgradeAdvancedTalentGrade(account, request, gradeRows) {
  const state = advancedTalentState(account);
  const count = integer(request && request.upGrade, 0);
  if (count < 1 || count > ADVANCED_TALENT_MAX_GRADE) {
    return { ok: false, reason: 'invalid-upgrade-count' };
  }
  const rows = gradeRowsByLevel(gradeRows);
  let goldCost = 0;
  let gpCost = 0;
  for (let offset = 1; offset <= count; offset += 1) {
    const nextGrade = state.talentGrade + offset;
    const row = rows.get(nextGrade);
    if (!row || nextGrade > ADVANCED_TALENT_MAX_GRADE) {
      return { ok: false, reason: 'advanced-talent-grade-cap-reached' };
    }
    const requiredLevel = Math.max(0, integer(row.PlayerLevel));
    if (requiredLevel > integer(account && account.grade)) {
      return { ok: false, reason: 'character-level-too-low', requiredLevel };
    }
    goldCost += Math.max(0, integer(row.TemplateId));
    gpCost += Math.max(0, integer(row.Data));
  }
  const gameState = account.gameState || {};
  const gold = Math.max(0, integer(gameState.gold));
  const gp = Math.max(0, integer(gameState.gp));
  if (gold < goldCost) return { ok: false, reason: 'not-enough-gold', goldCost, gpCost };
  if (gp < gpCost) return { ok: false, reason: 'not-enough-gp', goldCost, gpCost };

  state.talentGrade += count;
  state.talentPoint += count;
  persistAdvancedTalent(account, state);
  account.gameState.gold = gold - goldCost;
  account.gameState.gp = gp - gpCost;
  return { ok: true, operation: 'grade-up', count, goldCost, gpCost, ...advancedTalentState(account) };
}

function resetAdvancedTalentPoints(account, resetGoldPerGrade = DEFAULT_ADVANCED_TALENT_RESET_GOLD) {
  const state = advancedTalentState(account);
  if (state.talentGrade <= state.talentPoint && !state.talentSkill) {
    return { ok: false, reason: 'no-advanced-talent-points-spent' };
  }
  const unitCost = Math.max(0, integer(resetGoldPerGrade, DEFAULT_ADVANCED_TALENT_RESET_GOLD));
  const goldCost = unitCost * state.talentGrade;
  const gold = Math.max(0, integer(account && account.gameState && account.gameState.gold));
  if (gold < goldCost) return { ok: false, reason: 'not-enough-gold', goldCost };
  state.talentPoint = state.talentGrade;
  state.talentSkill = '';
  persistAdvancedTalent(account, state);
  account.gameState.gold = gold - goldCost;
  return { ok: true, operation: 'reset-points', goldCost, ...advancedTalentState(account) };
}

function upgradeAdvancedTalentSkill(account, request, skillTemplates) {
  const state = advancedTalentState(account);
  const skillId = integer(request && request.skillTempId);
  const target = skillTemplates && skillTemplates.get(skillId);
  const allowedTypes = allowedAdvancedMasterTypes(account && account.job);
  if (!target || !allowedTypes.has(integer(target.MasterType)) || integer(target.UseWay) !== 2) {
    return { ok: false, reason: 'advanced-talent-skill-not-in-character-class' };
  }
  const index = integer(target.Index, -1);
  const targetGrade = integer(target.Grades);
  if (index < 0 || targetGrade < 1) return { ok: false, reason: 'invalid-advanced-talent-skill' };
  if (integer(target.NeedPlayerGrade) > state.talentGrade) {
    return {
      ok: false,
      reason: 'advanced-talent-grade-too-low',
      requiredTalentGrade: integer(target.NeedPlayerGrade),
    };
  }
  if (state.talentPoint < 1) return { ok: false, reason: 'no-advanced-talent-points' };

  const chain = [...skillTemplates.values()]
    .filter((row) => integer(row.MasterType) === integer(target.MasterType)
      && integer(row.Index, -1) === index && integer(row.UseWay) === 2)
    .sort((left, right) => integer(left.Grades) - integer(right.Grades));
  const targetAt = chain.findIndex((row) => integer(row.TemplateId) === skillId);
  if (targetAt < 0) return { ok: false, reason: 'advanced-talent-skill-chain-not-found' };

  const storedIds = normalizeSkillIds(state.talentSkill);
  const currentRow = storedIds.map((id) => skillTemplates.get(id))
    .find((row) => row && integer(row.MasterType) === integer(target.MasterType)
      && integer(row.Index, -1) === index);
  const currentAt = currentRow
    ? chain.findIndex((row) => integer(row.TemplateId) === integer(currentRow.TemplateId))
    : -1;
  // The client sends the target N ranks ahead when the stepper is set above
  // 1 (it walks the chain forward that many steps). Accept the whole jump
  // and charge one talent point per rank, instead of rejecting every target
  // that is not the immediate next rank — that rejection is what made the
  // bulk option do nothing at all.
  const ranks = targetAt - currentAt;
  if (ranks < 1) return { ok: false, reason: 'advanced-talent-skill-rank-not-next' };
  for (let step = currentAt + 1; step <= targetAt; step += 1) {
    const stepRow = chain[step];
    const previousRow = step > 0 ? chain[step - 1] : null;
    const expectedGrade = (previousRow ? integer(previousRow.Grades) : 0) + 1;
    if (!stepRow || integer(stepRow.Grades) !== expectedGrade) {
      return { ok: false, reason: 'advanced-talent-skill-chain-not-found' };
    }
    const requiredPredecessor = integer(stepRow.PreTemplateId);
    if (requiredPredecessor && (!previousRow
      || integer(previousRow.TemplateId) !== requiredPredecessor)) {
      return { ok: false, reason: 'advanced-talent-prerequisite-not-learned' };
    }
  }
  if (state.talentPoint < ranks) return { ok: false, reason: 'no-advanced-talent-points' };

  const updatedIds = storedIds.filter((id) => {
    const row = skillTemplates.get(id);
    return !(row && integer(row.MasterType) === integer(target.MasterType)
      && integer(row.Index, -1) === index);
  });
  updatedIds.push(skillId);
  state.talentPoint -= ranks;
  state.talentSkill = updatedIds.join(',');
  persistAdvancedTalent(account, state);
  return { ok: true, operation: 'skill-up', skillTempId: skillId, ranks, ...advancedTalentState(account) };
}

function performAdvancedTalentOperation(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const op = integer(request && request.op, -1);
  if (op === 0) return upgradeAdvancedTalentGrade(account, request, options.gradeRows);
  if (op === 1) return resetAdvancedTalentPoints(account, options.resetGoldPerGrade);
  if (op === 2) return upgradeAdvancedTalentSkill(account, request, options.skillTemplates);
  return { ok: false, reason: 'invalid-operation' };
}

module.exports = {
  ADVANCED_TALENT_INFO_RESPONSE_CODE,
  ADVANCED_TALENT_MAX_GRADE,
  ADVANCED_TALENT_REQUEST_CODE,
  ADVANCED_TALENT_UPGRADE_TYPE,
  DEFAULT_ADVANCED_TALENT_RESET_GOLD,
  advancedTalentInfoPayload,
  advancedTalentState,
  performAdvancedTalentOperation,
  storedAdvancedTalentSkillIds,
};
