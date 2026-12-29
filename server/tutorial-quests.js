'use strict';

// The tutorial is ONE quest, not a chain. The official Wartune Ultra
// tutorial (confirmed by Diego's reference video, part 2) starts with
// "Taurens Estúpidos" (45) at level 1 and keeps that same quest through
// every fight — Hunteras, Bears, Tauren — until the player reaches the
// city, where it changes to "Melhorar a Prefeitura" (51). The earlier
// chain [10, 20, 30, 40, 45, 50, 60] split the same arc into several
// quests (10 "Passagem Enna", 30 "O Resgate", 40 "Chega de Ursos"),
// which the client treats as a duplicated mission: when the quest
// switched at the phase-2 boundary, the area skill unlocked in phase 1
// (via Dinah's blessing) was lost, because it was tied to the phase-1
// quest's state. Quests 10/20/30/40 carry no rewards at all (only 45
// pays 10,000 gold + 6,000 GP), so nothing is lost by skipping them.
// Quest 50 ("Recuperando a Cidade") stays as the claim step: it becomes
// active when 45 completes (after the Tauren) and the Dinah arrival
// claims it, which finishes the tutorial and hands off to the city.
const TUTORIAL_QUEST_IDS = [45, 50];

// The old split quests (10 "Passagem Enna", 20 empty, 30 "O Resgate",
// 40 "Chega de Ursos") are no longer the tutorial sequence, but the
// bundled client still requests them by id on load (its IsAuto list).
// A request for one of them is a stale reference to the single tutorial
// quest and must be redirected to it, not passed through and then
// rejected by the tutorial-quest gate.
const LEGACY_TUTORIAL_QUEST_IDS = [10, 20, 30, 40];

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
  if (!nextId) return requestedId;
  if (TUTORIAL_QUEST_IDS.includes(requestedId) || LEGACY_TUTORIAL_QUEST_IDS.includes(requestedId)) {
    return nextId;
  }
  return requestedId;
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
  LEGACY_TUTORIAL_QUEST_IDS,
  nextTutorialQuestId,
  normalizeTutorialQuestRequestId,
  advanceTutorialQuestProgress,
  clearActiveQuestQueue,
  shouldSendTutorialQuestFinishAck,
};
