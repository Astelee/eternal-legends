'use strict';

// 50001 is the introductory Number Game map. 50002–50009 are the eight
// release-configured numbered stages (the last is Number Game 8).
const NUMBER_GAME_CAMPAIGN_IDS = Object.freeze([50001, 50002, 50003, 50004, 50005, 50006, 50007, 50008, 50009]);
const NUMBER_GAME_START_VALUE = 10;
const NUMBER_GAME_MAX_VALUE = 2_000_000_000;

function isNumberGameCampaign(campaignId) {
  return NUMBER_GAME_CAMPAIGN_IDS.includes(Number(campaignId));
}

function readNumberGameState(gameState, campaignId) {
  const games = gameState && gameState.numberGames && typeof gameState.numberGames === 'object'
    ? gameState.numberGames : {};
  const saved = games[String(Number(campaignId))];
  if (!saved || typeof saved !== 'object') return null;
  return {
    campaignId: Number(campaignId),
    number: Number.isSafeInteger(Number(saved.number)) ? Number(saved.number) : NUMBER_GAME_START_VALUE,
    status: ['active', 'failed', 'completed'].includes(saved.status) ? saved.status : 'active',
    processedNodeIds: [...new Set((Array.isArray(saved.processedNodeIds)
      ? saved.processedNodeIds : []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))],
  };
}

function writeNumberGameState(gameState, campaignId, state) {
  const games = { ...((gameState && gameState.numberGames) || {}) };
  games[String(Number(campaignId))] = {
    campaignId: Number(campaignId),
    number: Number(state.number),
    status: String(state.status || 'active'),
    processedNodeIds: [...new Set((state.processedNodeIds || []).map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0))],
  };
  return { ...(gameState || {}), numberGames: games };
}

function beginNumberGame(gameState, campaignId) {
  const state = {
    campaignId: Number(campaignId),
    number: NUMBER_GAME_START_VALUE,
    status: 'active',
    processedNodeIds: [],
  };
  return { state, gameState: writeNumberGameState(gameState, campaignId, state) };
}

function resolveNumberGameNode(current, node) {
  const state = current && typeof current === 'object' ? current : null;
  const nodeId = Number(node && node.Id);
  const masterType = Number(node && node.MasterType);
  const param1 = Number(node && node.Param1);
  const param2 = Number(node && node.Param2);
  if (!state || state.status !== 'active') return { ok: false, reason: 'run-not-active' };
  if (!Number.isSafeInteger(nodeId) || nodeId <= 0 || !Number.isFinite(param2) || param2 <= 0) {
    return { ok: false, reason: 'invalid-node-data' };
  }
  if (state.processedNodeIds.includes(nodeId)) return { ok: false, reason: 'node-already-used' };

  let nextNumber;
  let op;
  let completed = false;
  let status = 'active';
  if (masterType === 61) {
    if (param1 === 1) nextNumber = state.number + param2;
    else if (param1 === 3) nextNumber = state.number * param2;
    else return { ok: false, reason: 'unsupported-item-operation' };
    op = 2;
  } else if (masterType === 41 || masterType === 42) {
    if (state.number < param2) {
      return {
        ok: false,
        reason: 'hero-number-too-low',
      };
    }
    nextNumber = state.number + param2;
    op = 1;
    completed = masterType === 41;
    if (completed) status = 'completed';
  } else {
    return { ok: false, reason: 'unsupported-node-type' };
  }
  if (!Number.isSafeInteger(nextNumber) || nextNumber <= 0 || nextNumber > NUMBER_GAME_MAX_VALUE) {
    return { ok: false, reason: 'number-out-of-range' };
  }
  return {
    ok: true,
    failed: false,
    completed,
    status,
    number: nextNumber,
    op,
    nodeId,
    processedNodeIds: [...state.processedNodeIds, nodeId],
  };
}

module.exports = {
  NUMBER_GAME_CAMPAIGN_IDS,
  NUMBER_GAME_START_VALUE,
  isNumberGameCampaign,
  readNumberGameState,
  writeNumberGameState,
  beginNumberGame,
  resolveNumberGameNode,
};
