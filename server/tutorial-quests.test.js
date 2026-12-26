'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TUTORIAL_QUEST_IDS,
  advanceTutorialQuestProgress,
  clearActiveQuestQueue,
  nextTutorialQuestId,
  normalizeTutorialQuestRequestId,
  shouldSendTutorialQuestFinishAck,
} = require('./tutorial-quests');

test('tutorial quests advance in the shipped Wiki opening order, one story task at a time', () => {
  assert.deepEqual(TUTORIAL_QUEST_IDS, [10, 20, 30, 40, 45, 50, 60]);
  let progress = {
    active: [{ templateId: 45 }, { templateId: 20 }, { templateId: 52 }],
    completed: [],
  };

  for (let index = 0; index < TUTORIAL_QUEST_IDS.length; index += 1) {
    const templateId = TUTORIAL_QUEST_IDS[index];
    const result = advanceTutorialQuestProgress(progress, templateId, '2026-10-26 00:00:00');
    const expectedNext = TUTORIAL_QUEST_IDS[index + 1] || null;
    assert.equal(result.changed, true);
    assert.equal(result.nextTemplateId, expectedNext);
    assert.equal(result.progress.active.filter((entry) => TUTORIAL_QUEST_IDS.includes(
      Number(entry.templateId),
    )).length, expectedNext ? 1 : 0);
    assert.equal(nextTutorialQuestId(result.progress.completed), expectedNext);
    assert.equal(result.progress.active.some((entry) => Number(entry.templateId) === 52), true);
    progress = result.progress;
  }
});

test('stale client requests for any tutorial task select only the next incomplete task', () => {
  assert.equal(normalizeTutorialQuestRequestId(45, []), 10);
  assert.equal(normalizeTutorialQuestRequestId(45, [10]), 20);
  assert.equal(normalizeTutorialQuestRequestId(20, [10, 20]), 30);
  assert.equal(normalizeTutorialQuestRequestId(52, [10]), 52);
  assert.equal(normalizeTutorialQuestRequestId(45, TUTORIAL_QUEST_IDS), 45);
});

test('sends one finish acknowledgement for each valid quest per session', () => {
  const session = {};
  assert.equal(shouldSendTutorialQuestFinishAck(session, 50), true);
  assert.equal(shouldSendTutorialQuestFinishAck(session, 50), false);
  assert.equal(shouldSendTutorialQuestFinishAck(session, 51), true);
  assert.equal(shouldSendTutorialQuestFinishAck(session, 60), true);
  assert.equal(shouldSendTutorialQuestFinishAck(session, 0), false);
  assert.deepEqual([...session.tutorialQuestFinishAcks], [50, 51, 60]);
});

test('automatic quest reward can clear active queue while preserving completed quest history', () => {
  const result = clearActiveQuestQueue({
    active: [{ templateId: 60 }, { templateId: 52 }],
    completed: [10, 45, 50, 51, 51, 0],
  });
  assert.deepEqual(result, { active: [], completed: [10, 45, 50, 51] });
});
