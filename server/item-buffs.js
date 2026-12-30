'use strict';

// Temporary item buffs (SonType 201 consumables). The template carries the
// effect in Property1, the duration in minutes in Property2 and the grade
// (a percent, or a flat amount for the core-stat potions) in Property3.
//
// Description-vs-implementation audit (t_s_itemtemplate, 81 SonType 201
// rows, Dec 2026):
//
// Implemented — the effect has a local loop that really applies it:
//   2005 Population Expansion Scroll: max population +grade% for 24 h.
//        The troop-recruitment cap (server/troops.js maximumPopulation)
//        and the CastleYieldMsg maxPopulation (server/currencies.js) both
//        read it.
//   2008 Gold Expansion Scroll: maximum Gold storage +grade% for 24 h.
//        The Treasury cap the client sees (CastleYieldMsg goldMax,
//        server/currencies.js) is raised. There is no server-side
//        gold-collection cap to raise — gold itself is only capped at
//        INT32_MAX — so the raised cap is what the client enforces.
//   2030 EXP scrolls: EXP from instances +grade% (campaigns and MP
//        dungeons, via campaignExperienceWithVip).
//   2037 Student's Oatmeal: "armor rating" +grade%. Armor is the
//        Agility attribute on the hero sheet, so this scales Agility
//        (and through it the Agility-derived PDEF/MDEF).
//   2041 PATK +grade%, 2042 MATK +grade%, 2043 PDEF +grade%,
//   2044 MDEF +grade%, 2045 HP +grade%, 2046 Troop Count +grade%,
//   2047 Crit (ForceHit) +grade%: applied to the hero sheet totals in
//        heroInfoPayload, so they reach the character sheet, Battle
//        Rating and combat (battleHeroCombatStats reads the sheet).
//   2048 Double Honor Scroll: Battleground honor +grade%. The local
//        Battleground is the Warfield: its settlement pays Insignia
//        (208001, 160 on a win / 60 on a loss), and the scroll doubles
//        that Insignia grant (server/warfield.js). The old refusal
//        ("no local Battleground reward loop") was wrong — the loop
//        exists in finishWarfieldBattle.
//   2135 Strength (Power) +grade, 2137 Armor (Agility) +grade,
//   2138 Intellect +grade, 2139 Charisma (Captain) +grade,
//   2140 Endurance (Physique) +grade: flat core-stat potions, added
//        to the hero sheet like Intellect already was.
//   60 Pumpkin: a legacy effect code (Property1 60, not in the 20xx
//        series) whose description is "Raise HP by 10% in 30 minutes"
//        — treated as HP +grade% like 2045.
//
// Refused — activating would be a fake effect, so the item stays
// unusable until the loop exists:
//   2000 Morph cards: TransformId is 0 on every morph card and there
//        is no client morph packet for items, so there is nothing to
//        transform into. Appearance-only, no combat effect.
//   2141 All Stat Potion: the name says all stats, every language's
//        description says "Endurance +200, lasts 1 hour", and the data
//        says grade 50/40/30 for 10080 minutes (7 days). Description
//        and data disagree, so no honest value can be applied.
//   2144 Honor Protection Scroll: no honor loss on a battlefield
//        defeat exists locally — a Warfield loss still pays Insignia —
//        so there is nothing to protect.
//   2125001-2125010 (Xin/Nian/Kuai/Le, Christmas Socks, Gong/Hei/
//        Xin/Xi, Sticky Rice Dumpling): event set-collection items,
//        not buffs. Their Property1 values duplicate potion codes
//        (2125003/2125008 carry 2138), so without the exclusion they
//        would be consumed as Intellect potions and the event set
//        would be destroyed for +20 Intellect.
const ITEM_BUFF_TYPES = new Set([
  60, 2005, 2008, 2030, 2037, 2041, 2042, 2043, 2044, 2045, 2046, 2047, 2048,
  2135, 2137, 2138, 2139, 2140,
]);

// Event set-collection items (SonType 201 rows whose description is a
// collection objective, not a timed bonus). Never a buff, even though
// their Property1 duplicates a potion code.
const EVENT_COLLECTION_ITEM_IDS = new Set([
  2125001, 2125002, 2125003, 2125004, 2125005,
  2125006, 2125007, 2125008, 2125009, 2125010,
]);

// Flat core-stat potions: Property1 -> hero sheet field. Kept as a map
// so the caller adds the right field; Intellect keeps its own helper
// for the existing call sites.
const FLAT_CORE_STAT_BUFFS = Object.freeze({
  2135: 'Power',
  2137: 'Agility',
  2138: 'Intellect',
  2139: 'Captain',
  2140: 'Physique',
});

// Percent buffs: Property1 -> key of the percent-bonus map returned by
// itemBuffPercentBonuses. The keys are the hero sheet's derived stats
// (attack/magicAttack/defence/magicDefence/live/conat/forceHit) plus
// agility for the Armor-rating food.
const PERCENT_BUFF_TYPES = Object.freeze({
  60: 'live',
  2037: 'agility',
  2041: 'attack',
  2042: 'magicAttack',
  2043: 'defence',
  2044: 'magicDefence',
  2045: 'live',
  2046: 'conat',
  2047: 'forceHit',
});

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
  if (EVENT_COLLECTION_ITEM_IDS.has(Number(template.TemplateId))) {
    return { ok: false, reason: 'event-collection-item' };
  }
  const useCount = Math.floor(Number(count));
  const propertyType = Math.floor(Number(template.Property1));
  const durationMinutes = Math.floor(Number(template.Property2));
  const grade = Math.floor(Number(template.Property3));
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  if (useCount !== 1) return { ok: false, reason: 'item-use-count-invalid' };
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

function itemBuffFlatStatBonus(gameState = {}, propertyType, nowMs = Date.now()) {
  if (!Object.prototype.hasOwnProperty.call(FLAT_CORE_STAT_BUFFS, Number(propertyType))) return 0;
  const buff = activeItemBuffsFor(gameState, nowMs)
    .find((entry) => Number(entry.propertyType) === Number(propertyType));
  return Math.max(0, Math.floor(Number(buff && buff.grade) || 0));
}

function itemBuffIntellectBonus(gameState = {}, nowMs = Date.now()) {
  return itemBuffFlatStatBonus(gameState, 2138, nowMs);
}

// Active percent buffs, summed per derived stat when two different
// effects raise the same stat (e.g. Pumpkin 60 and the HP Scroll 2045).
function itemBuffPercentBonuses(gameState = {}, nowMs = Date.now()) {
  const result = {};
  for (const buff of activeItemBuffsFor(gameState, nowMs)) {
    const key = PERCENT_BUFF_TYPES[Number(buff.propertyType)];
    if (!key) continue;
    result[key] = (result[key] || 0) + Math.max(0, Number(buff.grade) || 0);
  }
  return result;
}

// Battleground honor bonus, in percent: the Double Honor Scroll (2048)
// carries grade 100, i.e. +100% — double Insignia from the Warfield
// settlement.
function itemBuffHonorBonusPercent(gameState = {}, nowMs = Date.now()) {
  const buff = activeItemBuffsFor(gameState, nowMs)
    .find((entry) => Number(entry.propertyType) === 2048);
  return Math.max(0, Math.floor(Number(buff && buff.grade) || 0));
}

function itemBuffPopulationBonusPercent(gameState = {}, nowMs = Date.now()) {
  const buff = activeItemBuffsFor(gameState, nowMs)
    .find((entry) => Number(entry.propertyType) === 2005);
  return Math.max(0, Math.floor(Number(buff && buff.grade) || 0));
}

function itemBuffGoldStorageBonusPercent(gameState = {}, nowMs = Date.now()) {
  const buff = activeItemBuffsFor(gameState, nowMs)
    .find((entry) => Number(entry.propertyType) === 2008);
  return Math.max(0, Math.floor(Number(buff && buff.grade) || 0));
}

// Chat notice shown when a temporary buff is used: one honest sentence
// per effect, using the wording of the shipped pt-BR descriptions. The
// old handler here only knew 2138 and fell back to the EXP sentence for
// every other buff, so a Double Honor Scroll told the player their
// dungeon EXP had doubled while their honor had.
const ITEM_BUFF_ACTIVATION_TEXTS = {
  60: (grade) => `PV aumentado em ${grade}%`,
  2005: (grade) => `População máxima aumentada em ${grade}%`,
  2008: (grade) => `Armazenamento máximo de Ouro aumentado em ${grade}%`,
  2030: (grade) => `EXP de masmorra aumentada em ${grade}%`,
  2037: (grade) => `Classificação de armadura aumentada em ${grade}%`,
  2041: (grade) => `ATQ aumentado em ${grade}%`,
  2042: (grade) => `ATQM aumentado em ${grade}%`,
  2043: (grade) => `DEF aumentada em ${grade}%`,
  2044: (grade) => `DEFM aumentada em ${grade}%`,
  2045: (grade) => `PV aumentado em ${grade}%`,
  2046: (grade) => `Volume de Tropas aumentado em ${grade}%`,
  2047: (grade) => `Crít. aumentado em ${grade}%`,
  2048: (grade) => `Honra no Campo de Batalha aumentada em ${grade}%`,
  2135: (grade) => `Força aumentada em ${grade}`,
  2137: (grade) => `Armadura aumentada em ${grade}`,
  2138: (grade) => `Intelecto aumentado em ${grade}`,
  2139: (grade) => `Carisma aumentado em ${grade}`,
  2140: (grade) => `Resistência aumentada em ${grade}`,
};

function itemBuffActivationMessage(buff, nowMs = Date.now()) {
  const propertyType = Number(buff && buff.propertyType);
  const grade = Math.max(0, Math.floor(Number(buff && buff.grade) || 0));
  const durationMinutes = Math.max(0, Math.floor(
    (Number(buff && buff.expiresAt) - Number(nowMs)) / 60_000,
  ));
  const describe = ITEM_BUFF_ACTIVATION_TEXTS[propertyType];
  const durationText = durationMinutes >= 60 && durationMinutes % 60 === 0
    ? `${durationMinutes / 60} ${durationMinutes / 60 === 1 ? 'hora' : 'horas'}`
    : `${durationMinutes} ${durationMinutes === 1 ? 'minuto' : 'minutos'}`;
  return describe
    ? `${describe(grade)} por ${durationText}.`
    : `Efeito temporário ativado por ${durationText}.`;
}

module.exports = {
  activeItemBuffsFor,
  activateItemBuff,
  itemBuffActivationMessage,
  itemBuffExperienceBonus,
  itemBuffFlatStatBonus,
  itemBuffIntellectBonus,
  itemBuffPercentBonuses,
  itemBuffHonorBonusPercent,
  itemBuffPopulationBonusPercent,
  itemBuffGoldStorageBonusPercent,
  FLAT_CORE_STAT_BUFFS,
  PERCENT_BUFF_TYPES,
};
