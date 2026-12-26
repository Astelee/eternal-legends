'use strict';

const { WILDS_UNLOCK_GRADE } = require('./wilds');

const WILDS_MINE_CONDITION_TYPE = 7;

function isWildsMineQuest(templateId, questConditions) {
  const id = Number(templateId) || 0;
  return Boolean(id && (questConditions || []).some((condition) => (
    Number(condition && condition.TemplateId) === id
    && Number(condition && condition.CondictionType) === WILDS_MINE_CONDITION_TYPE
  )));
}

function questMinimumGrade(template, questConditions, wildsUnlockGrade = WILDS_UNLOCK_GRADE) {
  const configured = Number(template && template.NeedMinLevel);
  const configuredMin = Number.isFinite(configured) ? Math.max(1, Math.floor(configured)) : 1;
  return isWildsMineQuest(template && template.TemplateId, questConditions)
    ? Math.max(configuredMin, wildsUnlockGrade)
    : configuredMin;
}

function isQuestLevelEligible(template, gradeValue, questConditions, wildsUnlockGrade = WILDS_UNLOCK_GRADE) {
  if (!template) return false;
  const grade = Math.max(1, Math.floor(Number(gradeValue) || 1));
  const maxGrade = Math.floor(Number(template.NeedMaxLevel) || 0);
  return grade >= questMinimumGrade(template, questConditions, wildsUnlockGrade)
    && (!maxGrade || grade <= maxGrade);
}

function isQuestVisibleAtGrade(templateId, gradeValue, questConditions, wildsUnlockGrade = WILDS_UNLOCK_GRADE) {
  return !isWildsMineQuest(templateId, questConditions)
    || Math.max(1, Math.floor(Number(gradeValue) || 1)) >= wildsUnlockGrade;
}

function filterVisibleQuestEntries(entries, completedIds, gradeValue, questConditions, wildsUnlockGrade = WILDS_UNLOCK_GRADE) {
  const completed = new Set((completedIds || []).map(Number));
  return (entries || []).filter((entry) => {
    const templateId = Number(entry && entry.templateId) || 0;
    return templateId > 0
      && !completed.has(templateId)
      && isQuestVisibleAtGrade(templateId, gradeValue, questConditions, wildsUnlockGrade);
  });
}

module.exports = {
  WILDS_MINE_CONDITION_TYPE,
  isWildsMineQuest,
  questMinimumGrade,
  isQuestLevelEligible,
  isQuestVisibleAtGrade,
  filterVisibleQuestEntries,
};
