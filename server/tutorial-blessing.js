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
  // The blessing unlocks the second (area) skill and must fire on the first
  // attack of the next-scene Bear fight — hero or enemy. The bears die in
  // three hits (hero 28 + two Lancers at 64), so an enemy-only trigger
  // never fires: the enemy never gets a turn and the skill is never
  // granted. Battle start itself must not grant it (the trigger is an
  // attack, so the skill appears mid-fight, not before the encounter).
  return Number(nodeId) === 1000203
    && (attackerType === 'enemy' || attackerType === 'hero')
    && completed.has(1000106)
    && !blessingGranted;
}

module.exports = { shouldGrantDinahBlessing };
