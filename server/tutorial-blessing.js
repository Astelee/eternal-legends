'use strict';

// Dinah's blessing unlocks the second (area) skill (30811 Chuva de Fogo).
//
// The bundled client already prompts the player to use the area skill in the
// LAST phase-1 fight (Bear 1000106): Dinah does the animation asking for
// skill 2 there. The blessing must therefore be granted for that fight —
// not one fight later (1000203) as it used to be. When the grant came only
// in the phase-2 Bear fight, three things went wrong at once:
//   1. the phase-1 tap on skill 2 did nothing (the skill was not in the
//      hero's available list, so the attack silently fell back to a basic
//      attack);
//   2. the skill vanished from the bar at the start of the phase-2 Bear
//      fight and only appeared mid-fight;
//   3. the grant story (dialogue 16) played in the phase-2 fight, after
//      the client had already played its own version of it in phase 1,
//      so the story looked duplicated — and on the Tauren the skill just
//      "reappeared" with no animation at all, because it had been granted
//      in the previous fight.
// Granting it for the phase-1 Bear (at battle start, and on the first
// attack as a fallback) puts the skill, its dialogue and its reveal in the
// fight where the client first asks for it. The phase-2 Bear keeps its
// mid-fight trigger only as a fallback for characters that reached it
// without the grant (e.g. a tutorial started before this fix).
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
  // attack of the phase-1 Bear fight — hero or enemy. The bears die in
  // three hits (hero 28 + two Lancers at 64), so an enemy-only trigger
  // never fires: the enemy never gets a turn and the skill is never
  // granted. Battle start itself must not grant it (the trigger is an
  // attack, so the skill appears mid-fight, not before the encounter) —
  // except through shouldGrantDinahBlessingAtBattleStart below, which is
  // the deliberate battle-start grant for the same fights.
  const isPhase1Bear = Number(nodeId) === 1000106;
  const isPhase2Bear = Number(nodeId) === 1000203 && completed.has(1000106);
  return (isPhase1Bear || isPhase2Bear)
    && (attackerType === 'enemy' || attackerType === 'hero')
    && !blessingGranted;
}

// Battle-start grant for the same fights: the skill must already be in the
// hero's battle payload when the phase-1 Bear fight opens, so the player's
// FIRST tap on skill 2 (prompted by the client's own animation) actually
// fires Chuva de Fogo instead of being silently swapped for a basic attack
// while the grant waits for the first attack to resolve. The mid-fight
// trigger above stays as the fallback when a battle starts without this
// grant (a resumed fight, or a character that reached the phase-2 Bear
// before this fix).
function shouldGrantDinahBlessingAtBattleStart({ nodeId, completedNodeIds, blessingGranted }) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  const isPhase1Bear = Number(nodeId) === 1000106;
  const isPhase2Bear = Number(nodeId) === 1000203 && completed.has(1000106);
  return (isPhase1Bear || isPhase2Bear) && !blessingGranted;
}

module.exports = { shouldGrantDinahBlessing, shouldGrantDinahBlessingAtBattleStart };
