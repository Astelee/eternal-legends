'use strict';

function shouldGrantDinahBlessing({
  nodeId,
  attackerType,
  completedNodeIds,
  blessingGranted,
}) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  return Number(nodeId) === 1000203
    && attackerType === 'enemy'
    && completed.has(1000106)
    && !blessingGranted;
}

module.exports = { shouldGrantDinahBlessing };
