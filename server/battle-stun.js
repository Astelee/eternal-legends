'use strict';

// Stun (AttackType 19, audit Fase 1): "Stunned" — the actor cannot take
// action for ValidCount turns (e.g. Thunder Shock 50032: 60% chance, 2
// turns; skill 617005 "Stun": 100% chance, 3 turns).
//
// The stun is consumed at the START of the stunned actor's turn, in
// tutorialBattleAttack: the actor loses the turn and the battle advances
// through advanceBattleToNextTurn, exactly as if it had acted. Consuming
// here (rather than at end-of-action) is what makes the duration count
// lost turns: a 2-turn stun skips the next 2 turns of that actor, then
// the status is pruned and the actor acts again.
//
// consumeStunTurn decrements the status's remainingTurns and returns
// true when the stun expired (remainingTurns reached 0) so the caller
// can prune it from battle.activeSkillBuffers. A status with no
// remainingTurns reads as expired — the seeders always set it from
// ValidCount, so a missing count means a malformed status, never a
// permanent stun.
function consumeStunTurn(status) {
  if (!status || typeof status !== 'object') return false;
  const remaining = Math.max(0, (Number(status.remainingTurns) || 0) - 1);
  status.remainingTurns = remaining;
  return remaining <= 0;
}

module.exports = {
  consumeStunTurn,
};
