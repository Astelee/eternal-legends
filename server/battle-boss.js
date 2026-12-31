'use strict';

// Boss detection for the rune boss-exclusion (audit Fase 6, §10).
//
// The official Chaos / Amnesia / Blood / Mire rune descriptions all say
// "(ineffective on BOSS)", but the engine had no boss detector (Fase 1
// pendency #1) and let the runes land on bosses. The engine already
// knows which enemies are hero-template enemies: campaign hero enemies
// (Wilds bosses, World Boss, campaign bosses) are built from
// encounterBosses() with payload type 3 and recorded as 'hero' in
// battle.enemyTemplateKinds, while pawns are 'pawn' and guards are
// 'guard' (see worgEnemyHeroEntries / tutorialBattlePayload). A World
// Boss battle is boss-only by construction, so its campaignType counts
// too.
//
// Kind alone is NOT enough: 'hero' also covers player-shell enemies —
// the King Tower defender trio (bots on the base class templates, plus
// real player snapshots) and arena/guild rivals. Those are player-like
// opponents, not bosses, and the runes must land on them (Fase 7: the
// Amnesia test's cast was refused 'boss-immune' on the tower trio).
// The official t_s_herotemplate table splits cleanly: HeroType 1 is
// exactly the 9 playable class rows (Jobs 1/2/3, TemplateIds 1-9) and
// HeroType 3 is the 1,511 NPC rows (all Job 10: Dinah, Karfa,
// Bloodfang, Chimera, Baroque, ...). No shipped campaign node puts a
// HeroType-1 template in its Heros field, so the only HeroType-1
// 'hero'-kind enemies are the runtime-injected player-like ones. A
// 'hero'-kind enemy is therefore a boss exactly when its template is
// HeroType 3 — resolved through the optional templateFor lookup; when
// no lookup is supplied (or the template is unknown) the old kind-only
// answer is kept so existing callers are unaffected.
const BOSS_IMMUNE_RUNE_SON_TYPES = new Set([9006, 9007, 9008, 9010]);

function isBossEnemyTarget(battle, targetLivingId, templateFor) {
  if (!battle || typeof battle !== 'object') return false;
  if (String(battle.campaignType || '') === 'world-boss') return true;
  const livingIds = Array.isArray(battle.enemyLivingIds) ? battle.enemyLivingIds : [];
  const index = livingIds.findIndex((id) => Number(id) === Number(targetLivingId));
  if (index < 0) return false;
  if (String((battle.enemyTemplateKinds || [])[index] || '') !== 'hero') return false;
  if (typeof templateFor === 'function') {
    const templateId = Number((battle.enemyTemplateIds || [])[index]) || 0;
    const template = templateId > 0 ? templateFor(templateId) : null;
    // A resolved template decides by HeroType: 3 is an NPC/boss row, 1
    // is a playable class shell. An unresolvable template keeps the
    // kind-only answer (boss) — fail closed, like no lookup at all.
    if (template) return Number(template.HeroType) === 3;
  }
  return true;
}

module.exports = { BOSS_IMMUNE_RUNE_SON_TYPES, isBossEnemyTarget };
