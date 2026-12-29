'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  shouldEnterSecondTutorialMap,
  shouldEnterSecondTutorialMapAtPortal,
  advanceTutorialRoutePastReachedNodes,
  shouldClaimReclaimCityQuest,
  shouldClaimReclaimCityFromTaskArrival,
  shouldClaimReclaimCityAfterBattle,
  shouldRefreshTutorialPortalNodeList,
  isDinahWrongDirectionMove,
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

test('the city handoff also claims Reclaim the City on the first map sync after the Tauren', () => {
  const request = {
    activeMapId: 10002,
    activeQuestIds: new Set([50]),
    completedNodeIds: new Set([1000205]),
  };
  assert.equal(shouldClaimReclaimCityAfterBattle(request), true);
  assert.equal(shouldClaimReclaimCityAfterBattle({
    ...request,
    completedNodeIds: new Set([1000203]),
  }), false);
  assert.equal(shouldClaimReclaimCityAfterBattle({ ...request, activeQuestIds: new Set([45]) }), false);
  assert.equal(shouldClaimReclaimCityAfterBattle({ ...request, activeMapId: 10001 }), false);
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

test('a player standing at Dinah advances the route to the portal instead of stalling', () => {
  // Ana's exact deadlock: quests 10/20/30 done, standing at Dinah (1330, 310)
  // on map 10001. Dinah is non-combat, so standing at her counts as reached;
  // the next target must be the portal (1000108), not Dinah again.
  const nodePositions = new Map([
    [1000103, { x: 911, y: 1170, isCombat: true }],
    [1000104, { x: 1190, y: 970, isCombat: true }],
    [1000106, { x: 1410, y: 370, isCombat: true }],
    [1000107, { x: 1330, y: 310, isCombat: false }],
    [1000108, { x: 1251, y: 210, isCombat: false }],
  ]);
  const result = advanceTutorialRoutePastReachedNodes({
    route: [1000103, 1000104, 1000106, 1000107, 1000108],
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    visitedNodeIds: new Set(),
    position: { mapId: 10001, x: 1330, y: 310 },
    mapId: 10001,
    nodePositions,
    arrivalRadius: 80,
  });
  assert.deepEqual(result.reachedNodeIds, [1000107]);
  assert.equal(result.nextNodeId, 1000108);
});

test('a player standing at the portal advances past it with no next node on map one', () => {
  const nodePositions = new Map([
    [1000107, { x: 1330, y: 310, isCombat: false }],
    [1000108, { x: 1251, y: 210, isCombat: false }],
  ]);
  const result = advanceTutorialRoutePastReachedNodes({
    route: [1000107, 1000108],
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    visitedNodeIds: new Set([1000107]),
    position: { mapId: 10001, x: 1251, y: 210 },
    mapId: 10001,
    nodePositions,
    arrivalRadius: 80,
  });
  assert.deepEqual(result.reachedNodeIds, [1000108]);
  assert.equal(result.nextNodeId, null);
});

test('standing on a combat node never skips the fight', () => {
  // The Bear (1000106) is a combat node: even standing exactly on it, the
  // route must still target it so the fight happens.
  const nodePositions = new Map([
    [1000106, { x: 1410, y: 370, isCombat: true }],
    [1000107, { x: 1330, y: 310, isCombat: false }],
  ]);
  const result = advanceTutorialRoutePastReachedNodes({
    route: [1000106, 1000107],
    completedNodeIds: new Set([1000103, 1000104]),
    visitedNodeIds: new Set(),
    position: { mapId: 10001, x: 1410, y: 370 },
    mapId: 10001,
    nodePositions,
    arrivalRadius: 80,
  });
  assert.deepEqual(result.reachedNodeIds, []);
  assert.equal(result.nextNodeId, 1000106);
});

test('a player far from every route node keeps the first pending node as target', () => {
  const nodePositions = new Map([
    [1000107, { x: 1330, y: 310, isCombat: false }],
    [1000108, { x: 1251, y: 210, isCombat: false }],
  ]);
  const result = advanceTutorialRoutePastReachedNodes({
    route: [1000107, 1000108],
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    visitedNodeIds: new Set(),
    position: { mapId: 10001, x: 900, y: 1100 },
    mapId: 10001,
    nodePositions,
    arrivalRadius: 80,
  });
  assert.deepEqual(result.reachedNodeIds, []);
  assert.equal(result.nextNodeId, 1000107);
});

test('a position on another map never counts as reaching a node', () => {
  const nodePositions = new Map([
    [1000107, { x: 1330, y: 310, isCombat: false }],
  ]);
  const result = advanceTutorialRoutePastReachedNodes({
    route: [1000107, 1000108],
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    visitedNodeIds: new Set(),
    position: { mapId: 10002, x: 1330, y: 310 },
    mapId: 10001,
    nodePositions,
    arrivalRadius: 80,
  });
  assert.deepEqual(result.reachedNodeIds, []);
  assert.equal(result.nextNodeId, 1000107);
});

test('the portal node list refreshes once the phase-1 Bear is dead', () => {
  assert.equal(shouldRefreshTutorialPortalNodeList({
    activeMapId: 10001,
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    refreshSent: false,
  }), true);
  assert.equal(shouldRefreshTutorialPortalNodeList({
    activeMapId: 10001,
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    refreshSent: true,
  }), false);
  assert.equal(shouldRefreshTutorialPortalNodeList({
    activeMapId: 10001,
    completedNodeIds: new Set([1000103, 1000104]),
    refreshSent: false,
  }), false);
  assert.equal(shouldRefreshTutorialPortalNodeList({
    activeMapId: 10002,
    completedNodeIds: new Set([1000106]),
    refreshSent: false,
  }), false);
});

test('walking away from the portal after the Bear is the wrong direction', () => {
  const base = {
    activeMapId: 10001,
    completedNodeIds: new Set([1000103, 1000104, 1000106]),
    targetNodeId: 1000108,
    previousPosition: { x: 1410, y: 370 },
    position: { x: 1400, y: 900 },
    targetPosition: { x: 1251, y: 210 },
  };
  assert.equal(isDinahWrongDirectionMove(base), true);
  // Walking away from Dinah (the target right after the Bear) also counts:
  // the way forward is Dinah first, then the portal.
  assert.equal(isDinahWrongDirectionMove({
    ...base,
    targetNodeId: 1000107,
    targetPosition: { x: 1330, y: 310 },
  }), true);
  // Walking toward the portal (Dinah, then the portal itself) is fine.
  assert.equal(isDinahWrongDirectionMove({
    ...base,
    previousPosition: { x: 1410, y: 370 },
    position: { x: 1330, y: 310 },
  }), false);
  // A small step away (under 100 px) is not a wrong-direction walk.
  assert.equal(isDinahWrongDirectionMove({
    ...base,
    previousPosition: { x: 1300, y: 300 },
    position: { x: 1330, y: 310 },
  }), false);
  // Before the Bear dies the portal is not the objective yet.
  assert.equal(isDinahWrongDirectionMove({
    ...base,
    completedNodeIds: new Set([1000103, 1000104]),
  }), false);
  // On the second map the Mystic Gate line does not apply.
  assert.equal(isDinahWrongDirectionMove({ ...base, activeMapId: 10002 }), false);
});
