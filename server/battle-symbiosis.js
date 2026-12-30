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

// Decide the revives for one attack. `deaths` is the list of livingIds
// that died in the attack (in order); `isAlive(livingId)` reports
// whether that livingId is alive AFTER the attack. `carriers` is the
// Map from symbiosisCarriersFromRoles, or the plain array of carrier
// records stored on the battle state. Returns [{ livingId, reviveHp }]
// in death order.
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
    // A partner carrier on the same side must be alive after the
    // attack. Carriers that died in the same attack are not alive, so
    // a same-turn double kill revives nobody.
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

module.exports = {
  SYMBIOSIS_SKILL_ID,
  SYMBIOSIS_REVIVE_HP_FRACTION,
  symbiosisCarriersFromRoles,
  resolveSymbiosisRevives,
};
