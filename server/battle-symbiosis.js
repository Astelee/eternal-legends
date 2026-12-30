'use strict';

// Symbiosis / resurrection (P10 finding 2, skill 65998).
//
// Skill 65998 "Symbiosis" (UseWay 2 passive, no BufferIds) reads:
// "Revives teammates as long as they don't die in the same turn."
// It is carried by the paired bosses of the Elemental Forest and the
// Light/Dark Will map — the Twin of Water (3141/3142), Cylon
// (4131/4132, 221321/221322), Adrian (3155) and Saint (3156) — but no
// implementation existed anywhere: no revive mechanic, no symbiosis
// reference, and AttackOrderMsg.waitRevives was always empty.
//
// The data states no revive amount. The mechanic is implemented at 50%
// of max HP: enough to make the revive real (the fight cannot be won
// by killing one twin alone) while keeping the "kill both in the same
// turn" counterplay the description promises. One line changes the
// fraction if Diego wants full HP instead.
//
// Rules implemented here (pure decision logic; the executor applies
// the HP write and the heal damage result):
// - Only a carrier of 65998 revives.
// - Only when another carrier on the SAME side is alive after the
//   attack. If every carrier on that side died in the same attack,
//   nobody revives — that is the "same turn" clause.
// - The revive happens once per death, at SYMBIOSIS_REVIVE_HP_FRACTION
//   of the carrier's max HP.
//
// Round-deferred resolution (Cylon freeze fix, 2026-12-30): "the same
// turn" is a ROUND (hero + guard + troops + enemies), not one attack.
// The first implementation resolved the revive inside the attack that
// killed the carrier, which made the twins' fight unwinnable: no single
// attack can kill both twins — each is immune to one damage type
// (physical / magical) and every attack deals one type — so at most one
// twin died per attack, its partner always revived it at 50%, and the
// victory check (`enemyHp.every(hp => hp <= 0)`) could never become
// true. The fight looped forever (Diego, 2026-12-30: both twins dead on
// screen, boss bar 0 / 10,000,000, no victory, game frozen solid).
// Deaths now accumulate per round (recordSymbiosisRoundDeaths) and
// resolve at the start of the next round (takeDueSymbiosisRoundDeaths +
// resolveSymbiosisRevives): a carrier that died while its partner still
// lives at the end of the round revives; carriers that both died in the
// same round revive nobody, so the victory check fires in the attack
// that killed the second one. The counterplay is killing both twins in
// the same round — hero (physical) plus guard/sylph (magical), or bleed
// ticks on the twins' own actions.

const SYMBIOSIS_SKILL_ID = 65998;
const SYMBIOSIS_REVIVE_HP_FRACTION = 0.5;

function roleSkillIds(role) {
  const raw = (role && (role.skillId || role.skillIds)) || [];
  const ids = Array.isArray(raw) ? raw : [raw];
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

// Carriers from battle payload roles (prepare heros): livingId, side and
// max HP for every role whose skill list includes 65998. Returns a Map
// keyed by livingId.
function symbiosisCarriersFromRoles(roles) {
  const carriers = new Map();
  for (const role of Array.isArray(roles) ? roles : []) {
    if (!role || !roleSkillIds(role).includes(SYMBIOSIS_SKILL_ID)) continue;
    const livingId = Number(role.livingId) || 0;
    const maxHp = Math.max(0, Math.floor(Number(role.maxHp ?? role.hpLimit ?? role.hp) || 0));
    if (livingId <= 0 || maxHp <= 0) continue;
    carriers.set(livingId, {
      livingId,
      side: Number(role.side) || 0,
      maxHp,
    });
  }
  return carriers;
}

// Decide the revives for one round's deaths. `deaths` is the list of
// livingIds that died during the round (in order); `isAlive(livingId)`
// reports whether that livingId is alive at the decision time — the
// start of the next round. `carriers` is the Map from
// symbiosisCarriersFromRoles, or the plain array of carrier records
// stored on the battle state. Returns [{ livingId, reviveHp }] in death
// order. A carrier whose partner also died during the same round
// revives nobody: both deaths are in `deaths`, so neither partner is
// alive at decision time — that is the "same turn" clause.
function resolveSymbiosisRevives({ carriers, deaths, isAlive }) {
  const byId = carriers instanceof Map
    ? carriers
    : new Map((Array.isArray(carriers) ? carriers : [])
      .map((carrier) => [Number(carrier && carrier.livingId) || 0, carrier])
      .filter(([livingId, carrier]) => livingId > 0 && carrier && typeof carrier === 'object'));
  const revives = [];
  const revived = new Set();
  for (const rawDeath of Array.isArray(deaths) ? deaths : []) {
    const livingId = Number(rawDeath) || 0;
    const carrier = byId.get(livingId);
    if (!carrier || revived.has(livingId)) continue;
    // A partner carrier on the same side must be alive at the decision
    // time (the start of the next round). Carriers that died in the same
    // round are not alive, so a same-round double kill revives nobody.
    let partnerAlive = false;
    for (const other of byId.values()) {
      if (Number(other.livingId) === livingId || Number(other.side) !== Number(carrier.side)) continue;
      if (typeof isAlive === 'function' ? isAlive(Number(other.livingId)) : false) {
        partnerAlive = true;
        break;
      }
    }
    if (!partnerAlive) continue;
    const reviveHp = Math.max(1, Math.floor(Number(carrier.maxHp) * SYMBIOSIS_REVIVE_HP_FRACTION));
    revives.push({ livingId, reviveHp });
    revived.add(livingId);
  }
  return revives;
}

// Per-round death accumulator (plain JSON-safe state kept on the battle
// as `battle.symbiosisRound`: { round, deaths }). Deaths are recorded
// with the round they happened in; a new round resets the list, so one
// round's deaths resolve exactly once.
function createSymbiosisRoundState() {
  return { round: 0, deaths: [] };
}

function recordSymbiosisRoundDeaths(state, round, deaths) {
  if (!state || typeof state !== 'object') return null;
  const roundNumber = Math.max(0, Number(round) || 0);
  if (!Array.isArray(state.deaths) || Number(state.round) !== roundNumber) {
    state.round = roundNumber;
    state.deaths = [];
  }
  for (const raw of Array.isArray(deaths) ? deaths : []) {
    const livingId = Number(raw) || 0;
    if (livingId > 0 && !state.deaths.includes(livingId)) state.deaths.push(livingId);
  }
  return state;
}

// Deaths due for a revive decision: the deaths of a PREVIOUS round, once
// the battle has moved on to a later round. Returns [] when the recorded
// deaths belong to the current round (it is still being fought) or there
// are none. Consumes the state — the returned deaths are cleared and the
// round advanced — so a round's deaths are decided exactly once, at the
// start of the next round.
function takeDueSymbiosisRoundDeaths(state, currentRound) {
  if (!state || typeof state !== 'object' || !Array.isArray(state.deaths)
    || !state.deaths.length) return [];
  const roundNumber = Math.max(0, Number(currentRound) || 0);
  if (Number(state.round) >= roundNumber) return [];
  const deaths = [...state.deaths];
  state.deaths = [];
  state.round = roundNumber;
  return deaths;
}

module.exports = {
  SYMBIOSIS_SKILL_ID,
  SYMBIOSIS_REVIVE_HP_FRACTION,
  symbiosisCarriersFromRoles,
  resolveSymbiosisRevives,
  createSymbiosisRoundState,
  recordSymbiosisRoundDeaths,
  takeDueSymbiosisRoundDeaths,
};
