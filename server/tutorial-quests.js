'use strict';

const TUTORIAL_QUEST_IDS = [10, 20, 30, 40, 45, 50, 60];

// A quest is displayable when the client has something to show for it in
// the tracker. The server only sends the templateId, so a quest whose
// template has no title in any language renders as an empty tracker slot.
// Quest 20 is such a row (empty Title/Detail in every language, no
// rewards); skipping it here keeps the tracker on a quest the player can
// actually see. The predicate defaults to "everything is displayable" so
// callers that do not know about templates keep the old behaviour.
function nextTutorialQuestId(completedQuestIds, isQuestDisplayable = () => true) {
  const completed = new Set((Array.isArray(completedQuestIds) ? completedQuestIds : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0));
  return TUTORIAL_QUEST_IDS.find((id) => !completed.has(id) && isQuestDisplayable(id)) || null;
}

function normalizeTutorialQuestRequestId(templateId, completedQuestIds, isQuestDisplayable = () => true) {
  const requestedId = Number(templateId);
  const nextId = nextTutorialQuestId(completedQuestIds, isQuestDisplayable);
  return nextId && TUTORIAL_QUEST_IDS.includes(requestedId) ? nextId : requestedId;
}

function advanceTutorialQuestProgress(progress, templateId, addDate = new Date().toISOString().replace('T', ' ').slice(0, 19), isQuestDisplayable = () => true) {
  const active = Array.isArray(progress && progress.active)
    ? progress.active.filter((entry) => entry && Number.isInteger(Number(entry.templateId)))
    : [];
  const completed = Array.isArray(progress && progress.completed)
    ? [...new Set(progress.completed.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  const expectedId = nextTutorialQuestId(completed, isQuestDisplayable);
  const id = Number(templateId);
  if (!id || id !== expectedId) return { changed: false, progress: { active, completed }, nextTemplateId: expectedId };

  completed.push(id);
  const nextTemplateId = nextTutorialQuestId(completed, isQuestDisplayable);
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
