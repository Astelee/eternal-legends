'use strict';

// Admin max-out for the two systems Diego asked to leave at maximum
// (2 Jan 2027):
//   1. Battle Protection guardian ITEMS — the seven elements in the
//      Inventory "Proteção de Batalha" tab (Chama Abrasadora, Água
//      Gélida, Vento da Restauração, Trovão Estrondoso, Escuridão
//      Profunda, Luz Resplandecente, Vontade do Vazio). These are the
//      combat guardians (server/combat-guardians.js), NOT the crystal
//      grids (server/admin-battle-protection.js, which was already
//      maxed on Dec 30). Each guardian has a level and a star.
//   2. Primordial Relic (Relíquia Primordial / Origin Relic) — the
//      relics equipped in the Inventory "Relíquia Primordial" menu
//      (equipPos 1-6), each graded 0-20 (server/origin-relic.js).
//
// Maxima come from the loaded 4.2 release tables, never invented:
//   - Guardian level: max Level in t_s_combatguardianupgrade for the
//     guardian (StarLevel 0). The active 4.2 release extends it from
//     300 to 400. Star: max StarLevel in t_s_combatguardianstar —
//     6 (the 4.2 release adds a sixth star).
//   - Relic grade: max UpLevel in t_s_originrelic_up for the relic's
//     UpType (all equipped templates are UpType 1) — 20. Every upgrade
//     row has Rate 100, so a real upgrade never fails on chance.
//
// Both are set directly to their maxima, exactly like the crystal
// max-all (server/admin-battle-protection.js): nothing is consumed.
// A real upgrade path would cost, for Dex (guardians at 25/0, from
// the Jan 2 screenshot), about 5,281,850,000 gold for the guardians
// alone (levels 26-400 plus stars 1-6 for all seven) and 200,000,000
// gold + 4,000 Essência Primordial (208122) per relic from grade 0
// to 20 — far beyond the 2,147,383,647 SAFE currency cap — so a
// direct state set is the only way to reach the true maximum. The
// summary reports that would-be cost (realCost) so the difference is
// visible instead of hidden.
//
// Everything here is pure with respect to the server process: no DB,
// no sockets, no globals. The HTTP route in index.js owns
// authentication, persistence (saveAccount) and pushing the snapshot
// to a live session.

const {
  combatGuardianSnapshot,
  combatGuardianStatBonuses,
} = require('./combat-guardians');
const {
  grantOriginRelicTemplate,
  normalizeOriginRelicState,
  originRelicStatBonuses,
} = require('./origin-relic');

// The full Primordial Relic set granted when the account owns no
// relic at all (Dex's case on Jan 2): the Codex 1 set, "Restos
// Sagrados do Submundo" (Nether Saintbone), the first of the two
// official codex sets in t_s_originrelic_equip — one template per
// part (Brincos, Anel, Cinto, Colar, Pulseira, Emblema). The second
// set, Codex 2 "Sangue de Espinhos do Tormento" (1210011-1210016),
// is left for Diego to pick if he prefers it.
const DEFAULT_RELIC_SET = [1210001, 1210002, 1210003, 1210004, 1210005, 1210006];

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function positive(value, fallback = 0) {
  return Math.max(0, integer(value, fallback));
}

// Same cap rule as guardianRowsForAccount in server/combat-guardians.js:
// the cap comes from the same release rows the upgrades use, so
// persisted values and operation results cannot be clamped back to
// the older 4.1 limits (level 300, star 5).
function guardianCaps(templateId, templates, upgradeRows, starRows) {
  const template = (templates || []).find((row) => integer(row.TemplateId) === templateId) || {};
  const maxLevel = (upgradeRows || []).reduce((maximum, row) => (
    integer(row.GuardianID) === templateId && integer(row.StarLevel) === 0
      ? Math.max(maximum, integer(row.Level)) : maximum
  ), Math.max(0, integer(template.MaxLevel, 0)));
  const maxStar = (starRows || []).reduce((maximum, row) => (
    integer(row.GuardianID) === templateId
      ? Math.max(maximum, integer(row.StarLevel)) : maximum
  ), Math.max(0, integer(template.MaxStar, 0)));
  return { maxLevel, maxStar };
}

function guardianName(templateId, templates) {
  const template = (templates || []).find((row) => integer(row.TemplateId) === templateId);
  return template ? (template.GuardianName_pt || template.GuardianName_en || `Guardião ${templateId}`) : `Guardião ${templateId}`;
}

function parseConsume(value) {
  const entries = [];
  for (const part of String(value || '').split('|')) {
    if (!part) continue;
    const [rawId, rawCount] = part.split(',');
    const templateId = Number(rawId);
    const count = Number(rawCount);
    if (!Number.isInteger(templateId) || !Number.isInteger(count) || count < 0) return null;
    if (count > 0) entries.push({ templateId, count });
  }
  return entries;
}

function addCost(totals, templateId, count) {
  if (templateId === -100) {
    totals.gold += count;
    return;
  }
  totals.materials[templateId] = (totals.materials[templateId] || 0) + count;
}

function guardianRealCost(guardian, templates, upgradeRows, starRows) {
  const totals = { gold: 0, materials: {} };
  const { maxLevel, maxStar } = guardianCaps(guardian.templateId, templates, upgradeRows, starRows);
  for (let level = guardian.level + 1; level <= maxLevel; level += 1) {
    const row = (upgradeRows || []).find((entry) => integer(entry.GuardianID) === guardian.templateId
      && integer(entry.Level) === level && integer(entry.StarLevel) === 0);
    if (!row) break;
    for (const cost of parseConsume(row.Consume) || []) addCost(totals, cost.templateId, cost.count);
  }
  for (let star = guardian.star + 1; star <= maxStar; star += 1) {
    const row = (starRows || []).find((entry) => integer(entry.GuardianID) === guardian.templateId
      && integer(entry.StarLevel) === star);
    if (!row) break;
    for (const cost of parseConsume(row.Consume) || []) addCost(totals, cost.templateId, cost.count);
  }
  return totals;
}

function describeGuardian(guardian, options = {}) {
  const templates = options.templates || [];
  const { maxLevel, maxStar } = guardianCaps(
    guardian.templateId, templates, options.upgradeRows, options.starRows,
  );
  return {
    templateId: guardian.templateId,
    name: guardianName(guardian.templateId, templates),
    level: guardian.level,
    star: guardian.star,
    maxLevel,
    maxStar,
    isMaxed: guardian.level >= maxLevel && guardian.star >= maxStar,
    realCost: guardianRealCost(guardian, templates, options.upgradeRows, options.starRows),
  };
}

function relicUpType(template) {
  return integer(String(template && template.Type || '').split(',')[1], 1);
}

function relicMaxGrade(template, upRows) {
  const upType = relicUpType(template);
  return (upRows || []).reduce((maximum, row) => (
    integer(row.UpType) === upType ? Math.max(maximum, integer(row.UpLevel)) : maximum
  ), 0);
}

function relicName(templateId, equipRows) {
  const template = (equipRows || []).find((row) => integer(row.TemplateId) === templateId);
  return template ? (template.Name_pt || template.Name_en || `Relíquia ${templateId}`) : `Relíquia ${templateId}`;
}

function relicRealCost(entry, template, upRows) {
  const totals = { gold: 0, materials: {} };
  const maxGrade = relicMaxGrade(template, upRows);
  for (let grade = entry.grade + 1; grade <= maxGrade; grade += 1) {
    const row = (upRows || []).find((entry2) => integer(entry2.UpType) === relicUpType(template)
      && integer(entry2.UpLevel) === grade);
    if (!row) break;
    totals.gold += positive(row.UpGold);
    for (const cost of parseConsume(row.UpItem) || []) addCost(totals, cost.templateId, cost.count);
  }
  return totals;
}

function describeRelic(entry, options = {}) {
  const tables = originRelicTables(options);
  const equipRows = tables.equipRows || [];
  const template = equipRows.find((row) => integer(row.TemplateId) === entry.templateId) || null;
  const maxGrade = relicMaxGrade(template, tables.upRows);
  return {
    id: entry.id,
    templateId: entry.templateId,
    name: relicName(entry.templateId, equipRows),
    part: positive(entry.equipPos),
    codexType: positive(entry.codexType),
    grade: positive(entry.grade),
    maxGrade,
    isMaxed: positive(entry.grade) >= maxGrade,
    realCost: relicRealCost(entry, template, tables.upRows),
  };
}

function originRelicTables(options = {}) {
  return options.originRelicTables || {};
}

function allRelics(account, options = {}) {
  const state = normalizeOriginRelicState(
    (account && account.gameState) || {}, originRelicTables(options),
  );
  return state.equip.filter((entry) => entry.isExist);
}

function equippedRelics(account, options = {}) {
  return allRelics(account, options)
    .filter((entry) => entry.equipPos >= 1 && entry.equipPos <= 6);
}

function bagRelics(account, options = {}) {
  return allRelics(account, options)
    .filter((entry) => entry.equipPos <= 0 && entry.codexPos <= 0);
}

function sumCosts(costs) {
  const totals = { gold: 0, materials: {} };
  for (const cost of costs) {
    totals.gold += positive(cost.gold);
    for (const [templateId, count] of Object.entries(cost.materials || {})) {
      totals.materials[templateId] = (totals.materials[templateId] || 0) + positive(count);
    }
  }
  return totals;
}

function adminMaxoutSummary(account, options = {}) {
  const snapshot = combatGuardianSnapshot(account, {
    templates: options.templates || [],
    upgradeRows: options.upgradeRows || [],
    starRows: options.starRows || [],
    attributeRows: options.attributeRows || [],
  });
  const guardians = snapshot.guardians.map((guardian) => describeGuardian(guardian, options));
  const relics = equippedRelics(account, options).map((entry) => describeRelic(entry, options));
  // Relics sitting in the bag (not equipped, not in the codex) are
  // reported separately: the apply step maxes their grade too, so a
  // relic Dex equips later is already at the top.
  const bag = bagRelics(account, options).map((entry) => describeRelic(entry, options));
  const guardianBonuses = combatGuardianStatBonuses(
    snapshot.guardians, options.upgradeRows || [], options.starRows || [], options.attributeRows || [],
  );
  const relicBonuses = originRelicStatBonuses(
    (account && account.gameState) || {}, originRelicTables(options),
  );
  return {
    guardians,
    guardianCount: guardians.length,
    guardianMaxedCount: guardians.filter((guardian) => guardian.isMaxed).length,
    guardianRealCost: sumCosts(guardians.map((guardian) => guardian.realCost)),
    guardianStatBonuses: guardianBonuses.statBonuses || {},
    relics,
    relicCount: relics.length,
    relicMaxedCount: relics.filter((relic) => relic.isMaxed).length,
    relicRealCost: sumCosts(relics.map((relic) => relic.realCost)),
    bagRelics: bag,
    bagRelicCount: bag.length,
    bagRelicMaxedCount: bag.filter((relic) => relic.isMaxed).length,
    bagRelicRealCost: sumCosts(bag.map((relic) => relic.realCost)),
    // When the account owns no relic at all, a max-all first grants
    // the Codex 1 set (see DEFAULT_RELIC_SET) so there is a relic to
    // max. Nothing is granted when the account already owns relics.
    wouldGrantRelicSet: relics.length + bag.length === 0
      ? DEFAULT_RELIC_SET.map((templateId) => ({
        templateId,
        name: relicName(templateId, (originRelicTables(options).equipRows || [])),
      }))
      : [],
    relicStatBonuses: relicBonuses || {},
    isMaxed: guardians.every((guardian) => guardian.isMaxed)
      && relics.every((relic) => relic.isMaxed)
      && bag.every((relic) => relic.isMaxed),
  };
}

// Set every unlocked combat guardian to its max level and max star,
// and every equipped Primordial Relic to its max grade. A second call
// changes nothing. Nothing is consumed: no gold, no materials — the
// state is set directly, exactly like a player who upgraded every
// guardian and every relic to the top of the official tables.
function adminMaxoutApply(account, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const before = adminMaxoutSummary(account, options);
  const state = (account && account.gameState) || {};

  const maxedGuardians = [];
  const alreadyMaxGuardians = [];
  const nextGuardians = before.guardians.map((guardian) => {
    const next = {
      templateId: guardian.templateId,
      level: guardian.maxLevel,
      star: guardian.maxStar,
    };
    if (guardian.isMaxed) alreadyMaxGuardians.push(guardian);
    else maxedGuardians.push({ ...guardian, levelBefore: guardian.level, starBefore: guardian.star });
    return next;
  });

  // When the account owns no relic at all, grant the Codex 1 set
  // first (official templates, sub-attributes rolled the official
  // way) and equip it, so there is a Primordial Relic to max. This
  // is what "leave the Primordial Relic at the maximum" means for an
  // account like Dex, which had none on Jan 2.
  const grantedRelics = [];
  const savedRelic = state.originRelic && typeof state.originRelic === 'object' ? state.originRelic : {};
  const savedEquip = Array.isArray(savedRelic.equip) ? savedRelic.equip : [];
  if (before.relics.length + before.bagRelics.length === 0) {
    const tables = originRelicTables(options);
    const equipRows = tables.equipRows || [];
    for (const templateId of DEFAULT_RELIC_SET) {
      const granted = grantOriginRelicTemplate(
        { originRelic: { equip: savedEquip, buyBagCount: savedRelic.buyBagCount || 0 } },
        templateId, tables,
      );
      if (!granted.ok || !granted.entry) continue;
      const template = equipRows.find((row) => integer(row.TemplateId) === templateId) || {};
      const part = integer(template.Part, 0);
      // Equip it in its own part (same as opType 1 in
      // applyOriginRelicOperation); a fresh set has no conflicts.
      if (part >= 1 && part <= 6) granted.entry.equipPos = part;
      savedEquip.push(granted.entry);
      grantedRelics.push(describeRelic(granted.entry, options));
    }
  }

  // Update relic grades in place on the saved entries (by id), so
  // every other field (sub-attributes, lock, codex position) is kept.
  const fresh = adminMaxoutSummary(
    { gameState: { ...state, originRelic: { ...savedRelic, equip: savedEquip } } }, options,
  );
  const relicsToMax = [...fresh.relics, ...fresh.bagRelics];
  const maxedRelics = [];
  const alreadyMaxRelics = [];
  const maxedBagRelics = [];
  const alreadyMaxBagRelics = [];
  for (const relic of relicsToMax) {
    const saved = savedEquip.find((entry) => integer(entry && entry.id) === relic.id);
    if (!saved) continue;
    const target = relic.part > 0 ? maxedRelics : maxedBagRelics;
    const already = relic.part > 0 ? alreadyMaxRelics : alreadyMaxBagRelics;
    if (relic.isMaxed) {
      already.push(relic);
      continue;
    }
    saved.grade = relic.maxGrade;
    target.push({ ...relic, gradeBefore: relic.grade });
  }

  account.gameState = {
    ...state,
    combatGuardians: nextGuardians,
    originRelic: { ...savedRelic, equip: savedEquip },
  };
  const after = adminMaxoutSummary(account, options);
  return {
    ok: true,
    guardians: {
      maxed: maxedGuardians,
      alreadyMax: alreadyMaxGuardians,
      before: before.guardians,
      after: after.guardians,
      realCost: before.guardianRealCost,
    },
    relics: {
      granted: grantedRelics,
      maxed: maxedRelics,
      alreadyMax: alreadyMaxRelics,
      before: before.relics,
      after: after.relics,
      realCost: before.relicRealCost,
    },
    bagRelics: {
      maxed: maxedBagRelics,
      alreadyMax: alreadyMaxBagRelics,
      before: before.bagRelics,
      after: after.bagRelics,
      realCost: before.bagRelicRealCost,
    },
    guardianStatBonusesBefore: before.guardianStatBonuses,
    guardianStatBonusesAfter: after.guardianStatBonuses,
    relicStatBonusesBefore: before.relicStatBonuses,
    relicStatBonusesAfter: after.relicStatBonuses,
    isMaxed: after.isMaxed,
  };
}

module.exports = {
  adminMaxoutSummary,
  adminMaxoutApply,
  guardianCaps,
  relicMaxGrade,
};
