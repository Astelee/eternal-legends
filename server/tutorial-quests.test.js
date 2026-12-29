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

// The tutorial is ONE quest (45 "Taurens Estúpidos") from the start to the
// city — the official flow (Diego's reference video, part 2). Quest 50
// ("Recuperando a Cidade") is the claim step that finishes the tutorial.
// The old chain [10, 20, 30, 40, 45, 50, 60] split the same arc into
// several quests, which the client treated as a duplicated mission and
// lost the phase-1 blessing skill at the phase-2 boundary.
test('tutorial is a single quest (45) plus the city claim (50)', () => {
  assert.deepEqual(TUTORIAL_QUEST_IDS, [45, 50]);
  let progress = {
    active: [{ templateId: 45 }, { templateId: 52 }],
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
  assert.equal(normalizeTutorialQuestRequestId(45, []), 45);
  assert.equal(normalizeTutorialQuestRequestId(45, [45]), 50);
  assert.equal(normalizeTutorialQuestRequestId(52, [45]), 52);
  assert.equal(normalizeTutorialQuestRequestId(45, TUTORIAL_QUEST_IDS), 45);
  // A request for one of the old split quests (10/30/40) is a stale
  // reference to the single tutorial quest, so it is redirected to it.
  assert.equal(normalizeTutorialQuestRequestId(10, []), 45);
  assert.equal(normalizeTutorialQuestRequestId(30, [45]), 50);
  assert.equal(normalizeTutorialQuestRequestId(40, [45]), 50);
});

test('the old split quests never advance the single tutorial quest', () => {
  // Completing an old split quest (10 "Passagem Enna", 30 "O Resgate",
  // 40 "Chega de Ursos") is a no-op: the tutorial quest is 45 and it
  // stays active until the Tauren completes it.
  const progress = { active: [{ templateId: 45 }], completed: [] };
  for (const oldId of [10, 20, 30, 40]) {
    const result = advanceTutorialQuestProgress(progress, oldId, '2026-10-26 00:00:00');
    assert.equal(result.changed, false, `quest ${oldId} must not advance the tutorial`);
    assert.equal(result.nextTemplateId, 45);
  }
  // The Tauren completes 45 and starts the city claim (50).
  const done = advanceTutorialQuestProgress(progress, 45, '2026-10-26 00:00:00');
  assert.equal(done.changed, true);
  assert.equal(done.nextTemplateId, 50);
  assert.deepEqual(done.progress.completed, [45]);
  assert.equal(done.progress.active.some((entry) => Number(entry.templateId) === 50), true);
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
