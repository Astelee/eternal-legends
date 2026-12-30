'use strict';

// Guard skills never showed their name banner (Diego's Forest report,
// 2026-12-30, problem 4): the server already made the guard use real
// UseWay-1 skills (6.1–6.4M damage per Forest fight, proven by 7894a32)
// and the AttackOrderMsg carries the skill id — but the client only fires
// the SHOW_SKILL_NAME notification when the attacker is the player's own
// hero and the skill is not the default attack:
//
//   (isAllPetPKBattle && t.side == selfHero.side && !isDefaultSkill()
//     || !isDefaultSkill() && t == selfHero && !isAllPetPKBattle())
//
// A guard action has t == the guard role (isGuardFake), never selfHero,
// so the banner never fired — the guard looked idle even while it was
// casting. This patch adds one disjunct so the ally guard's non-default
// skills fire the banner too, exactly like the hero's:
//
//   || !isDefaultSkill() && t.isGuardFake && t.side == selfHero.side
//
// The side check keeps the ENEMY guard's skills silent in PvP (the enemy
// sees their own guard's banner on their side). The guard's basic attack
// (skillIds 1–4) still breaks out of the switch before the gate, so only
// real skills get a banner.

const GUARD_SKILL_NAME_GATE = String.raw`(this.battleModel.isAllPetPKBattle()&&t.side==this.selfHero.side&&!this.isDefaultSkill()||!this.isDefaultSkill()&&t==this.selfHero&&!this.battleModel.isAllPetPKBattle())`;
const GUARD_SKILL_NAME_GATE_PATCHED = String.raw`(this.battleModel.isAllPetPKBattle()&&t.side==this.selfHero.side&&!this.isDefaultSkill()||!this.isDefaultSkill()&&t==this.selfHero&&!this.battleModel.isAllPetPKBattle()||!this.isDefaultSkill()&&t.isGuardFake&&t.side==this.selfHero.side)`;

function patchGuardSkillNameClientBundle(source) {
  let contents = String(source);
  if (contents.includes(GUARD_SKILL_NAME_GATE_PATCHED)) return contents;
  const occurrences = contents.split(GUARD_SKILL_NAME_GATE).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one skill-name notification gate, found ${occurrences}`);
  }
  return contents.replace(GUARD_SKILL_NAME_GATE, GUARD_SKILL_NAME_GATE_PATCHED);
}

module.exports = { patchGuardSkillNameClientBundle };
