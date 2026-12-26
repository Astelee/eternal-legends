'use strict';

// EXP bonuses affect dungeon rewards, and Intellect potions affect the shared
// hero-stat payload used by the character sheet and local battles. Battleground
// honor (2048) remains unavailable because there is no local Battleground
// reward loop to apply it to.
const ITEM_BUFF_TYPES = new Set([2030, 2138]);

function activeItemBuffsFor(gameState, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return (Array.isArray(gameState && gameState.itemBuffs) ? gameState.itemBuffs : [])
    .filter((buff) => Number(buff && buff.expiresAt) > now && ITEM_BUFF_TYPES.has(Number(buff && buff.propertyType)))
    .map((buff) => ({ ...buff }));
}

function activateItemBuff(gameState, template, count = 1, nowMs = Date.now()) {
  if (!template || Number(template.MasterType) !== 2 || Number(template.SonType) !== 201) {
    return { ok: false, reason: 'unsupported-item-effect' };
  }
  const useCount = Math.floor(Number(count));
  const propertyType = Math.floor(Number(template.Property1));
  const durationMinutes = Math.floor(Number(template.Property2));
  const grade = Math.floor(Number(template.Property3));
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  if (useCount !== 1) return { ok: false, reason: 'item-use-count-invalid' };
  if (propertyType === 2048) {
    return { ok: false, reason: 'unsupported-battleground-effect' };
  }
  if (!ITEM_BUFF_TYPES.has(propertyType) || durationMinutes <= 0 || grade <= 0) {
    return { ok: false, reason: 'unsupported-item-effect' };
  }

  const active = activeItemBuffsFor(gameState, now);
  const existing = active.find((buff) => Number(buff.propertyType) === propertyType);
  if (existing && Number(existing.grade) > grade) {
    return { ok: false, reason: 'stronger-item-buff-active' };
  }
  const buff = {
    templateId: Number(template.TemplateId),
    propertyType,
    grade,
    startedAt: now,
    expiresAt: now + durationMinutes * 60_000,
  };
  return {
    ok: true,
    itemBuffs: [...active.filter((entry) => Number(entry.propertyType) !== propertyType), buff],
    buff,
  };
}

function itemBuffExperienceBonus(baseExperience, gameState = {}, nowMs = Date.now()) {
  const base = Math.max(0, Math.floor(Number(baseExperience) || 0));
  const buff = activeItemBuffsFor(gameState, nowMs)
    .find((entry) => Number(entry.propertyType) === 2030);
  if (!buff || base === 0) return 0;
  return Math.floor(base * Math.max(0, Number(buff.grade) || 0) / 100);
}

function itemBuffIntellectBonus(gameState = {}, nowMs = Date.now()) {
  const buff = activeItemBuffsFor(gameState, nowMs)
    .find((entry) => Number(entry.propertyType) === 2138);
  return Math.max(0, Math.floor(Number(buff && buff.grade) || 0));
}

module.exports = {
  activeItemBuffsFor,
  activateItemBuff,
  itemBuffExperienceBonus,
  itemBuffIntellectBonus,
};
