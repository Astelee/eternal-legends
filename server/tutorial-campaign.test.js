'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  shouldEnterSecondTutorialMap,
  shouldEnterSecondTutorialMapAtPortal,
  shouldClaimReclaimCityQuest,
  shouldClaimReclaimCityFromTaskArrival,
  isTutorialCampaignReadyToFinish,
  shouldFinishTutorialCampaign,
  isTutorialCampaignFinished,
} = require('./tutorial-campaign');

test('enters the second Enna Pass map only after the shipped Bear callback and victory', () => {
  assert.equal(shouldEnterSecondTutorialMap({
    mapId: 10001,
    nodeId: 1000106,
    command: 2,
    activeMapId: 10001,
    completedNodeIds: new Set([1000106]),
  }), true);
});

test('the city handoff requires the Tauren victory and claimed Reclaim the City quest', () => {
  const ready = {
    activeMapId: 10002,
    completedNodeIds: new Set([1000205]),
    completedQuestIds: new Set([50]),
  };
  assert.equal(isTutorialCampaignReadyToFinish(ready), true);
  assert.equal(shouldFinishTutorialCampaign({ ...ready, parameter: -1 }), true,
    'the bundled explicit finish command remains accepted as an idempotent path');
  assert.equal(shouldFinishTutorialCampaign({ ...ready, parameter: 0 }), false,
    'invalid explicit finish parameters remain rejected');
  assert.equal(isTutorialCampaignReadyToFinish({
    ...ready,
    activeMapId: 10002,
    completedNodeIds: new Set([1000203]),
  }), false);
  assert.equal(isTutorialCampaignReadyToFinish({
    ...ready,
    activeMapId: 10001,
  }), false);
  assert.equal(isTutorialCampaignReadyToFinish({
    ...ready,
    completedQuestIds: new Set(),
  }), false);
});

test('a client novice marker does not finish the campaign before Reclaim the City', () => {
  assert.equal(isTutorialCampaignFinished({
    gameState: { newNoviceProcess: '10_20_50_70_90_110_140_150' },
  }), false);
  assert.equal(isTutorialCampaignFinished({
    gameState: { newNoviceProcess: '10_20_50_70_90_110_140_150', tutorialCompletedAt: 0 },
  }), false);
  assert.equal(isTutorialCampaignFinished({
    gameState: { newNoviceProcess: '10_20_50_70_90_110_140_150', tutorialCompletedAt: 12345 },
  }), true);
});

test('the Reclaim the City reward can be claimed only on map two after the Tauren boss win', () => {
  const request = {
    activeMapId: 10002,
    questId: 50,
    completedNodeIds: new Set([1000205]),
  };
  assert.equal(shouldClaimReclaimCityQuest(request), true);
  assert.equal(shouldClaimReclaimCityQuest({
    ...request,
    completedNodeIds: new Set([1000203]),
  }), false);
  assert.equal(shouldClaimReclaimCityQuest({ ...request, activeMapId: 10001 }), false);
  assert.equal(shouldClaimReclaimCityQuest({ ...request, questId: 51 }), false);
});

test('clicking Reclaim the City resolves the bundled stale Dinah arrival as the claim', () => {
  const request = {
    activeMapId: 10002,
    nodeId: 1000107,
    completedNodeIds: new Set([1000205]),
    activeQuestIds: new Set([50]),
  };
  assert.equal(shouldClaimReclaimCityFromTaskArrival(request), true);
  assert.equal(shouldClaimReclaimCityFromTaskArrival({
    ...request,
    completedNodeIds: new Set([1000203]),
  }), false);
  assert.equal(shouldClaimReclaimCityFromTaskArrival({ ...request, activeQuestIds: new Set([51]) }), false);
  assert.equal(shouldClaimReclaimCityFromTaskArrival({ ...request, activeMapId: 10001 }), false);
  assert.equal(shouldClaimReclaimCityFromTaskArrival({ ...request, nodeId: 1000201 }), false);
});

test('rejects wrong callbacks, incomplete Bears, and stale-map callbacks', () => {
  const base = {
    mapId: 10001,
    nodeId: 1000106,
    command: 2,
    activeMapId: 10001,
    completedNodeIds: new Set(),
  };
  assert.equal(shouldEnterSecondTutorialMap(base), false);
  assert.equal(shouldEnterSecondTutorialMap({ ...base, completedNodeIds: new Set([1000106]), command: 1 }), false);
  assert.equal(shouldEnterSecondTutorialMap({ ...base, completedNodeIds: new Set([1000106]), activeMapId: 10002 }), false);
  assert.equal(shouldEnterSecondTutorialMap({ ...base, completedNodeIds: new Set([1000106]), nodeId: 1000104 }), false);
});

test('the gate portal opens the next scene after the Bear is defeated', () => {
  const request = {
    mapId: 10001,
    nodeId: 1000108,
    activeMapId: 10001,
    completedNodeIds: new Set([1000106]),
  };

  assert.equal(shouldEnterSecondTutorialMapAtPortal(request), true);
  assert.equal(shouldEnterSecondTutorialMapAtPortal({
    ...request,
    completedNodeIds: new Set(),
  }), false);
  assert.equal(shouldEnterSecondTutorialMapAtPortal({ ...request, nodeId: 1000107 }), false);
});
