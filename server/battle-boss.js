'use strict';

// Boss detection for the rune boss-exclusion (audit Fase 6, §10).
//
// The official Chaos / Amnesia / Blood / Mire rune descriptions all say
// "(ineffective on BOSS)", but the engine had no boss detector (Fase 1
// pendency #1) and let the runes land on bosses. The engine already
// knows which enemies are bosses: campaign hero enemies (Wilds bosses,
// World Boss, campaign bosses) are built from encounterBosses() with
// payload type 3 and recorded as 'hero' in battle.enemyTemplateKinds,
// while pawns are 'pawn' and guards are 'guard' (see
// worgEnemyHeroEntries / tutorialBattlePayload). A World Boss battle is
// boss-only by construction, so its campaignType counts too.
//
// HeroType does NOT distinguish bosses (HeroType 3 covers 1,520
// templates including Dinah, Karfa, Bloodfang, Chimera and Baroque),
// so the kind recorded at battle build time is the only signal.
const BOSS_IMMUNE_RUNE_SON_TYPES = new Set([9006, 9007, 9008, 9010]);

function isBossEnemyTarget(battle, targetLivingId) {
  if (!battle || typeof battle !== 'object') return false;
  if (String(battle.campaignType || '') === 'world-boss') return true;
  const livingIds = Array.isArray(battle.enemyLivingIds) ? battle.enemyLivingIds : [];
  const index = livingIds.findIndex((id) => Number(id) === Number(targetLivingId));
  if (index < 0) return false;
  return String((battle.enemyTemplateKinds || [])[index] || '') === 'hero';
}

module.exports = { BOSS_IMMUNE_RUNE_SON_TYPES, isBossEnemyTarget };
