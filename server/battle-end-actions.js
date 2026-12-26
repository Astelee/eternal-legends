'use strict';

function buildBattleEndActions(battle, calcType) {
  if (!battle || typeof battle !== 'object') return [];
  const actionType = Math.floor(Number(calcType) || 0);
  if (actionType <= 0) return [];

  const actions = [];
  const heroRoleIds = new Set();
  const heroCandidates = [];
  const aliveByLivingId = new Map();
  const allyIds = Array.isArray(battle.allyLivingIds) ? battle.allyLivingIds : [];
  const allyHp = Array.isArray(battle.allyHp) ? battle.allyHp : [];
  allyIds.forEach((livingId, index) => {
    aliveByLivingId.set(Number(livingId) || 0, Number(allyHp[index]) > 0);
  });
  const add = (livingId, sp = 0) => {
    const id = Math.floor(Number(livingId) || 0);
    if (id <= 0 || actions.some((entry) => entry.livingId === id)) return;
    actions.push({
      calcType: actionType,
      livingId: id,
      sp: Math.max(0, Math.floor(Number(sp) || 0)),
    });
  };
  const addHeroRole = (livingId, hp, sp = 0) => {
    const id = Math.floor(Number(livingId) || 0);
    if (id <= 0) return;
    heroRoleIds.add(id);
    heroCandidates.push({ livingId: id, sp: Math.max(0, Math.floor(Number(sp) || 0)) });
    if (actionType === 3 && Number(hp) <= 0) return;
    add(id, sp);
  };

  // The client's PrepareOver handler revives dead Hero-role actors by fanning
  // the Victory cue out to Hero roles missing from prepareOverLivings. Leave
  // dead characters and Guards out of that list on wins so this native path
  // runs. Failed actions have no equivalent fan-out, so keep all participants
  // explicitly listed on losses.
  if (battle.playerHeroActorPresent !== false) {
    addHeroRole(battle.playerHeroLivingId || 1, battle.heroHp, battle.heroSp);
  }
  const petHeroActors = [
    ...(Array.isArray(battle.sylphArenaAllyActors) ? battle.sylphArenaAllyActors : []),
    ...(Array.isArray(battle.sylphExpeditionBattlePets)
      ? battle.sylphExpeditionBattlePets.filter((entry) => Number(entry && entry.side) === 1) : []),
  ];
  // These modes instantiate each combat Sylph as a Hero-role actor. They use
  // the same native dead-Hero Victory fan-out as characters and Guards.
  for (const actor of petHeroActors) {
    addHeroRole(actor && actor.livingId, actor && actor.hp, actor && actor.sp);
  }
  // In ordinary character battles, the active Sylph is a separate Pet role,
  // not a Hero role, so it needs an explicit end action even when defeated.
  if (battle.sylphActor) {
    add(battle.sylphActor.livingId, battle.sylphActor.sp);
  }

  const guardActors = Array.isArray(battle.guardActors)
    ? battle.guardActors : battle.guardActor ? [battle.guardActor] : [];
  for (const actor of guardActors) {
    const hp = aliveByLivingId.has(Number(actor && actor.livingId))
      ? aliveByLivingId.get(Number(actor.livingId)) : Number(actor && actor.hp) > 0;
    addHeroRole(actor && actor.livingId, hp ? 1 : 0, actor && actor.sp);
  }

  const guardIds = new Set(guardActors.map((actor) => Number(actor && actor.livingId) || 0));
  for (let index = 0; index < allyIds.length; index += 1) {
    const livingId = Number(allyIds[index]) || 0;
    if (guardIds.has(livingId) || heroRoleIds.has(livingId)) continue;
    // Pawns and other non-Hero participants have no automatic dead-victory
    // fan-out in the client. Keep their explicit ending action.
    add(livingId, 0);
  }

  if (actionType === 3 && !actions.length) {
    // A simultaneous wipe can still be a win if the last enemy also died.
    // Provide a Hero-role cue so the client's native fan-out can revive and
    // animate the defeated Hero lineup.
    const seed = heroCandidates[0] || (guardActors[0] && {
      livingId: guardActors[0].livingId,
      sp: guardActors[0].sp,
    });
    if (seed) add(seed.livingId, seed.sp);
  }
  return actions;
}

module.exports = { buildBattleEndActions };
