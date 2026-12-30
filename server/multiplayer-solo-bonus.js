'use strict';

// Solo bonus + multiplayer formation rules for release-campaign battles
// (Diego, 2026-12-30):
//
// C1 — Solo multiplayer bonus: "quando se vai fazer uma multiplayer que
// precisa mais de 1 e você entra sozinho, você ganha um bônus de 50% em
// ataque e vida, esses atributos upam apenas dentro da MP, quando sair ele
// some, a ACC não deve ganhar poder visível, mas dentro da MP esses
// atributos tem que fazer a diferença, para ninguém dormir dentro de uma
// MP só para pegar rank maior".
//
//   - The bonus is +50% attack (physical + magical) and +50% HP, applied
//     ONLY to the hero role of the BattlePrepare payload of a multiplayer
//     release-campaign fight entered ALONE (no other player in the same
//     campaign room at battle start). It is a combat-scope modifier: it
//     lives and dies with that one fight's payload. It is never written
//     to the account, never touches the sheet (fightCapacity / battle
//     power), defence, or any other attribute, and it does not survive
//     the fight — leaving the MP drops it.
//   - AFK / rank: the bonus cannot inflate rank or visible power because
//     rank and power are read from the account (playerBattlePower), which
//     the bonus never touches; rewards (GP, loot, attempts) are computed
//     from cleared nodes, never from the bonus. Sleeping AFK inside an
//     MP gains nothing from it — the bonus only makes the fight itself
//     winnable solo, it pays no rank, no power and no extra reward.
//   - "Multiplayer that needs more than 1" is read from the official
//     data: t_s_campaign Capacity > 1 (Hall of Heroes, Infernal Forest
//     and every other Capacity-3 release campaign). A Capacity-1
//     campaign is solo by design and gets no bonus.
//   - World Boss deliberately gets NO solo bonus: it pays 1 gold per
//     100 damage, so +50% attack would mint gold, and it is entered
//     alone by design — "solo" means nothing there.
//
// C2 — No troops in multiplayer: the same Capacity > 1 rule decides
// whether a release-campaign battle fields troops. Hall of Heroes
// already excluded them; non-Hall multiplayer campaigns (Infernal
// Forest 9213, Abandoned Ring, Demon Dragon Lair, ...) did not — the
// player's Demon Knights fought alongside the hero in the Elemental
// Forest (print 4657_32_wmyz.jpg, server 22:09). MP is players + guard
// only: hero + pet (Silfo) + guardião, no troops. Solo campaigns keep
// their troops.

const SOLO_MULTIPLAYER_BONUS_PERCENT = 50;
const SOLO_MULTIPLAYER_BONUS_MULTIPLIER = 1 + SOLO_MULTIPLAYER_BONUS_PERCENT / 100;
const MAX_BATTLE_STAT = 2147483647;

// A release campaign "needs more than 1" when the official data says so:
// t_s_campaign Capacity > 1. Capacity 1 is a solo campaign.
function isMultiplayerCampaignCapacity(capacity) {
  return Math.floor(Number(capacity) || 0) > 1;
}

// Alone in the room: no other live player in the same campaign+map at
// battle start. The count includes the player themself, so solo is <= 1.
function isSoloMultiplayerRoom(roomPlayerCount) {
  return Math.max(0, Math.floor(Number(roomPlayerCount) || 0)) <= 1;
}

function soloMultiplayerBonusApplies({ campaignCapacity, roomPlayerCount } = {}) {
  return isMultiplayerCampaignCapacity(campaignCapacity)
    && isSoloMultiplayerRoom(roomPlayerCount);
}

// Apply the solo bonus to one battle hero role, in place. Only attack
// (physical + magical) and HP (max/init/current) move — defence, rage,
// skills and fightCapacity (the visible power) are deliberately
// untouched, so the account gains no visible power from the bonus.
function applySoloMultiplayerBonusToHero(hero) {
  if (!hero || typeof hero !== 'object') return hero;
  const scale = (value, minimum = 0) => Math.min(MAX_BATTLE_STAT,
    Math.max(minimum, Math.floor((Number(value) || 0) * SOLO_MULTIPLAYER_BONUS_MULTIPLIER)));
  for (const field of ['maxHp', 'initHp', 'hp']) hero[field] = scale(hero[field], 1);
  for (const field of ['phyAttack', 'magAttack']) hero[field] = scale(hero[field], 0);
  return hero;
}

module.exports = {
  SOLO_MULTIPLAYER_BONUS_PERCENT,
  SOLO_MULTIPLAYER_BONUS_MULTIPLIER,
  MAX_BATTLE_STAT,
  isMultiplayerCampaignCapacity,
  isSoloMultiplayerRoom,
  soloMultiplayerBonusApplies,
  applySoloMultiplayerBonusToHero,
};
