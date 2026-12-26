'use strict';

const TUTORIAL_QUEST_IDS = [10, 20, 30, 40, 45, 50, 60];

function nextTutorialQuestId(completedQuestIds) {
  const completed = new Set((Array.isArray(completedQuestIds) ? completedQuestIds : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0));
  return TUTORIAL_QUEST_IDS.find((id) => !completed.has(id)) || null;
}

function normalizeTutorialQuestRequestId(templateId, completedQuestIds) {
  const requestedId = Number(templateId);
  const nextId = nextTutorialQuestId(completedQuestIds);
  return nextId && TUTORIAL_QUEST_IDS.includes(requestedId) ? nextId : requestedId;
}

function advanceTutorialQuestProgress(progress, templateId, addDate = new Date().toISOString().replace('T', ' ').slice(0, 19)) {
  const active = Array.isArray(progress && progress.active)
    ? progress.active.filter((entry) => entry && Number.isInteger(Number(entry.templateId)))
    : [];
  const completed = Array.isArray(progress && progress.completed)
    ? [...new Set(progress.completed.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  const expectedId = nextTutorialQuestId(completed);
  const id = Number(templateId);
  if (!id || id !== expectedId) return { changed: false, progress: { active, completed }, nextTemplateId: expectedId };

  completed.push(id);
  const nextTemplateId = nextTutorialQuestId(completed);
  const nextActive = active.filter((entry) => !TUTORIAL_QUEST_IDS.includes(Number(entry.templateId))
    && !completed.includes(Number(entry.templateId)));
  if (nextTemplateId) {
    nextActive.unshift({
      templateId: nextTemplateId,
      conditions: [0, 0, 0, 0],
      addDate,
    });
  }
  return {
    changed: true,
    progress: { active: nextActive, completed: completed.sort((a, b) => a - b) },
    completedTemplateId: id,
    nextTemplateId,
  };
}

function shouldSendTutorialQuestFinishAck(session, templateId) {
  const id = Number(templateId);
  if (!session || !Number.isInteger(id) || id <= 0) return false;
  if (!(session.tutorialQuestFinishAcks instanceof Set)) session.tutorialQuestFinishAcks = new Set();
  if (session.tutorialQuestFinishAcks.has(id)) return false;
  session.tutorialQuestFinishAcks.add(id);
  return true;
}

function clearActiveQuestQueue(progress) {
  const completed = Array.isArray(progress && progress.completed)
    ? [...new Set(progress.completed.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  return { active: [], completed };
}

module.exports = {
  TUTORIAL_QUEST_IDS,
  nextTutorialQuestId,
  normalizeTutorialQuestRequestId,
  advanceTutorialQuestProgress,
  clearActiveQuestQueue,
  shouldSendTutorialQuestFinishAck,
};
