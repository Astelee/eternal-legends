'use strict';

const REALM_DRILL_TEMPLATE_ID = 4010001;
const PLAYER_BAG_TYPE = 1;
const RUNE_EQUIPMENT_BAG_TYPE = 26;
const RUNE_HOLE_SLOT_COUNT = 5;
const RUNE_HOLE_STAT_KEYS = [
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'ForceHit', 'Parry',
];
const RUNE_SKILL_CLASS_BY_JOB = new Map([[1, 'warrior'], [2, 'hunter'], [3, 'wizard']]);

function parseIntegerList(value) {
  if (Array.isArray(value)) return value.map((entry) => Number(entry) || 0);
  return String(value == null ? '' : value).split(',').map((entry) => Number(entry.trim()) || 0);
}

function runeHoleOpenLevels(options = {}) {
  return parseIntegerList(options.openLevels).filter((value) => value > 0);
}

function normalizeRunePositions(value) {
  const source = Array.isArray(value)
    ? value
    : String(value == null ? '' : value).split(',');
  return Array.from({ length: RUNE_HOLE_SLOT_COUNT }, (_, index) => {
    const parsed = Number(source[index]);
    return Number.isInteger(parsed) && parsed >= -1 ? parsed : 0;
  });
}

function normalizedStoredHoles(gameState) {
  const raw = gameState && gameState.runeHoles;
  const values = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
  const result = new Map();
  for (const entry of values) {
    const holeId = Math.floor(Number(entry && entry.holeId) || 0);
    if (holeId < 1 || holeId > 10) continue;
    result.set(holeId, {
      id: Math.max(0, Math.floor(Number(entry.id) || holeId)),
      holeId,
      exp: Math.max(0, Math.floor(Number(entry.exp) || 0)),
      grade: Math.max(0, Math.floor(Number(entry.grade) || 0)),
      skill: Math.max(0, Math.floor(Number(entry.skill) || 0)),
      pos: normalizeRunePositions(entry.pos),
      tempSkillId: Math.max(0, Math.floor(Number(entry.tempSkillId) || 0)),
    });
  }
  return result;
}

function runeHoleInfoSnapshot(gameState, playerGrade, options = {}) {
  const levels = runeHoleOpenLevels(options);
  const stored = normalizedStoredHoles(gameState);
  const level = Math.max(0, Math.floor(Number(playerGrade) || 0));
  const info = [];
  for (let index = 0; index < levels.length; index += 1) {
    if (levels[index] > level) continue;
    const holeId = index + 1;
    const hole = stored.get(holeId) || {
      id: holeId, holeId, exp: 0, grade: 0, skill: 0,
      pos: Array(RUNE_HOLE_SLOT_COUNT).fill(0), tempSkillId: 0,
    };
    info.push({
      id: hole.id,
      holeId,
      exp: hole.exp,
      grade: hole.grade,
      skill: hole.skill,
      pos: hole.pos.join(','),
      tempSkillId: hole.tempSkillId,
    });
  }
  return { info };
}

function playerBagItemCount(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : []).reduce((total, item) => {
    const bagType = Number(item && item.bagType != null ? item.bagType : PLAYER_BAG_TYPE);
    const objectId = Number(item && item.objectId) || 0;
    if (bagType !== PLAYER_BAG_TYPE || objectId !== 0
      || Number(item && item.templateId) !== Number(templateId)) return total;
    return total + Math.max(0, Math.floor(Number(item && item.count) || 0));
  }, 0);
}

function consumePlayerBagItem(inventory, templateId, count) {
  const items = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const needed = Math.max(0, Math.floor(Number(count) || 0));
  let remaining = needed;
  for (let index = 0; index < items.length && remaining > 0; index += 1) {
    const item = items[index];
    if (Number(item && item.bagType != null ? item.bagType : PLAYER_BAG_TYPE) !== PLAYER_BAG_TYPE
      || Number(item && item.objectId) !== 0
      || Number(item && item.templateId) !== Number(templateId)) continue;
    const available = Math.max(0, Math.floor(Number(item.count) || 0));
    const consumed = Math.min(available, remaining);
    item.count = available - consumed;
    remaining -= consumed;
  }
  if (remaining > 0) return { ok: false, inventory: items };
  return {
    ok: true,
    inventory: items.filter((item) => {
      const bagType = Number(item && item.bagType != null ? item.bagType : PLAYER_BAG_TYPE);
      const objectId = Number(item && item.objectId) || 0;
      const isConsumedStack = bagType === PLAYER_BAG_TYPE && objectId === 0
        && Number(item && item.templateId) === Number(templateId);
      return !isConsumedStack || Math.max(0, Math.floor(Number(item.count) || 0)) > 0;
    }),
  };
}

function upgradeForGrade(grade, upgradeRows) {
  return (Array.isArray(upgradeRows) ? upgradeRows : [])
    .find((row) => Number(row && row.Grades) === Number(grade)) || null;
}

function runeHoleActivationMap(rows) {
  return new Map((Array.isArray(rows) ? rows : [])
    .map((row) => [Number(row && row.SKillId), row])
    .filter(([skillId]) => Number.isInteger(skillId) && skillId > 0));
}

function runeHoleSkillMatchesClass(skillId, job, options = {}) {
  const expectedClass = RUNE_SKILL_CLASS_BY_JOB.get(Math.floor(Number(job) || 0));
  if (!expectedClass) return !job;
  const template = options.skillTemplates && options.skillTemplates.get(Number(skillId));
  const icon = String(template && template.Icons || '').toLowerCase();
  const iconClass = icon.includes('skill_warrior_') ? 'warrior'
    : icon.includes('skill_hunter_') || icon.includes('skill_pawn_') ? 'hunter'
      : icon.includes('skill_wizard_') ? 'wizard' : '';
  if (iconClass) return iconClass === expectedClass;
  const idClass = String(Math.floor(Number(skillId) || 0)).slice(0, 2);
  return idClass === ({ warrior: '91', hunter: '92', wizard: '93' })[expectedClass];
}

function validRuneHoleSkills(options = {}, job = 0) {
  const configured = options.activationRows;
  const rows = Array.isArray(configured) && configured.length
    ? configured
    : (options.skillIds || []).map((skillId) => ({ SKillId: Number(skillId) }));
  return [...new Set(rows.map((row) => Math.floor(Number(row && row.SKillId) || 0)))]
    .filter((skillId) => skillId > 0 && runeHoleSkillMatchesClass(skillId, job, options));
}

function repairPendingRuneHoleEffects(account, options = {}) {
  if (!account || !account.gameState) return { changed: false, repaired: [] };
  const holes = normalizedStoredHoles(account.gameState);
  const candidates = validRuneHoleSkills(options, account.job);
  if (!candidates.length) return { changed: false, repaired: [] };
  const repaired = [];
  for (const hole of holes.values()) {
    if (!hole.tempSkillId || candidates.includes(hole.tempSkillId)) continue;
    const randomValue = Number((options.random || Math.random)());
    const index = Math.min(candidates.length - 1,
      Math.max(0, Math.floor((Number.isFinite(randomValue) ? randomValue : 0) * candidates.length)));
    const previousSkillId = hole.tempSkillId;
    hole.tempSkillId = candidates[index];
    repaired.push({ holeId: hole.holeId, previousSkillId, tempSkillId: hole.tempSkillId });
  }
  if (repaired.length) {
    account.gameState = {
      ...account.gameState,
      runeHoles: [...holes.values()].sort((a, b) => a.holeId - b.holeId),
    };
  }
  return { changed: repaired.length > 0, repaired };
}

function performRuneHoleOperation(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState;
  const level = Math.max(0, Math.floor(Number(account.grade) || 0));
  const openLevels = runeHoleOpenLevels(options);
  const holeId = Math.floor(Number(request && request.holeId) || 0);
  const op = Math.floor(Number(request && request.op) || 0);
  const opPos = Math.floor(Number(request && request.opPos) || 0);
  if (!Number.isInteger(holeId) || holeId < 1 || holeId > openLevels.length
    || openLevels[holeId - 1] > level) {
    return { ok: false, reason: 'rune-hole-locked', holeId };
  }

  const holes = normalizedStoredHoles(gameState);
  const hole = holes.get(holeId) || {
    id: holeId, holeId, exp: 0, grade: 0, skill: 0,
    pos: Array(RUNE_HOLE_SLOT_COUNT).fill(0), tempSkillId: 0,
  };
  const allPositionsOpen = hole.pos.every((position) => position !== 0);
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  let drillCost = 0;
  let nextHole = { ...hole, pos: [...hole.pos] };
  let operationResult = {};

  if (op === 3) {
    if (opPos < 1 || opPos > RUNE_HOLE_SLOT_COUNT) {
      return { ok: false, reason: 'invalid-rune-position', holeId, opPos };
    }
    if (hole.pos[opPos - 1] !== 0) {
      return { ok: false, reason: 'rune-position-already-open', holeId, opPos };
    }
    if (opPos > 1 && hole.pos[opPos - 2] === 0) {
      return { ok: false, reason: 'previous-rune-position-locked', holeId, opPos };
    }
    const costs = parseIntegerList(options.openCosts);
    if (costs.length < opPos || costs[opPos - 1] < 0) {
      return { ok: false, reason: 'invalid-rune-open-cost', holeId, opPos };
    }
    drillCost = costs[opPos - 1];
    nextHole.pos[opPos - 1] = -1;
  } else if (op === 2) {
    if (!allPositionsOpen) return { ok: false, reason: 'rune-positions-incomplete', holeId };
    const upgrade = upgradeForGrade(hole.grade + 1, options.upgradeRows);
    if (!upgrade || Number(upgrade.Data) < 0) {
      return { ok: false, reason: 'rune-hole-upgrade-maxed', holeId, grade: hole.grade };
    }
    drillCost = Math.floor(Number(upgrade.Data) || 0);
    nextHole.grade += 1;
    operationResult.grade = nextHole.grade;
  } else if (op === 1) {
    if (!allPositionsOpen) return { ok: false, reason: 'rune-positions-incomplete', holeId };
    drillCost = Math.max(0, Math.floor(Number(options.effectEngravingCost) || 0));
    const candidates = validRuneHoleSkills(options, account.job);
    if (!candidates.length) return { ok: false, reason: 'rune-skill-config-unavailable', holeId };
    const randomValue = Number((options.random || Math.random)());
    const index = Math.min(candidates.length - 1,
      Math.max(0, Math.floor((Number.isFinite(randomValue) ? randomValue : 0) * candidates.length)));
    nextHole.tempSkillId = candidates[index];
    operationResult.tempSkillId = nextHole.tempSkillId;
  } else if (op === 4) {
    if (!allPositionsOpen) return { ok: false, reason: 'rune-positions-incomplete', holeId };
    const candidateSet = new Set(validRuneHoleSkills(options, account.job));
    if (!nextHole.tempSkillId || !candidateSet.has(nextHole.tempSkillId)) {
      const reason = nextHole.tempSkillId
        && !runeHoleSkillMatchesClass(nextHole.tempSkillId, account.job, options)
        ? 'rune-effect-class-mismatch' : 'rune-effect-not-pending';
      return { ok: false, reason, holeId, tempSkillId: nextHole.tempSkillId };
    }
    nextHole.skill = nextHole.tempSkillId;
    nextHole.tempSkillId = 0;
    operationResult.skill = nextHole.skill;
  } else {
    return { ok: false, reason: 'unsupported-rune-hole-operation', holeId, op };
  }

  const currentDrills = playerBagItemCount(inventory, REALM_DRILL_TEMPLATE_ID);
  if (currentDrills < drillCost) {
    return {
      ok: false,
      reason: 'insufficient-realm-drills',
      holeId,
      requiredCount: drillCost,
      currentCount: currentDrills,
    };
  }

  let nextInventory = inventory.map((entry) => ({ ...entry }));
  if (drillCost > 0) {
    const consumed = consumePlayerBagItem(nextInventory, REALM_DRILL_TEMPLATE_ID, drillCost);
    if (!consumed.ok) return { ok: false, reason: 'insufficient-realm-drills', holeId, requiredCount: drillCost, currentCount: currentDrills };
    nextInventory = consumed.inventory;
  }
  holes.set(holeId, nextHole);
  account.gameState = {
    ...gameState,
    runeHoles: [...holes.values()].sort((a, b) => a.holeId - b.holeId),
    inventory: nextInventory,
  };
  return {
    ok: true,
    changed: true,
    hole: nextHole,
    drillCost,
    bagChanged: drillCost > 0,
    operation: op,
    ...operationResult,
  };
}

function runeGemProperties(item, itemTemplate, runeGemRows) {
  if (!itemTemplate) return {};
  const strengthenGrade = Math.max(0, Math.floor(Number(item && item.strengthenGrade) || 0));
  const property = strengthenGrade > 0
    ? (Array.isArray(runeGemRows) ? runeGemRows : []).find((row) => (
      Number(row && row.Types) === Number(itemTemplate.SonType)
      && Number(row && row.Grades) === strengthenGrade
      && Number(row && row.RuneGemTypes) === Number(itemTemplate.Property1)
    ))
    : itemTemplate;
  if (!property) return {};
  return Object.fromEntries(RUNE_HOLE_STAT_KEYS.map((key) => [
    key, Math.max(0, Number(property[key]) || 0),
  ]));
}

function runeHoleBonuses(account, options = {}) {
  const gameState = account && account.gameState || {};
  const snapshot = runeHoleInfoSnapshot(gameState, account && account.grade, options);
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const equippedRunes = new Map(inventory
    .filter((item) => Number(item && item.bagType) === RUNE_EQUIPMENT_BAG_TYPE)
    .map((item) => [Number(item && item.id), item]));
  const bonus = {};
  for (const holeInfo of snapshot.info) {
    const hole = normalizedStoredHoles(gameState).get(Number(holeInfo.holeId));
    const upgrade = upgradeForGrade(hole && hole.grade, options.upgradeRows);
    const rate = Math.max(0, Number(upgrade && upgrade.TemplateId) || 0) / 100;
    const positions = normalizeRunePositions(holeInfo.pos);
    for (const objectId of positions) {
      if (objectId <= 0) continue;
      const item = equippedRunes.get(objectId);
      const template = item && options.itemTemplates
        && options.itemTemplates.get(Number(item.templateId));
      const properties = runeGemProperties(item, template, options.runeGemRows);
      for (const key of RUNE_HOLE_STAT_KEYS) {
        const value = Math.floor((Number(properties[key]) || 0) * (1 + rate));
        if (value) bonus[key] = (Number(bonus[key]) || 0) + value;
      }
    }
  }
  return bonus;
}

function activeRuneHoleSkillIds(account, options = {}) {
  const gameState = account && account.gameState || {};
  const snapshot = runeHoleInfoSnapshot(gameState, account && account.grade, options);
  const activations = runeHoleActivationMap(options.activationRows);
  const bonusesByHole = new Map();
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const equippedRunes = new Map(inventory
    .filter((item) => Number(item && item.bagType) === RUNE_EQUIPMENT_BAG_TYPE)
    .map((item) => [Number(item && item.id), item]));
  const active = [];

  for (const info of snapshot.info) {
    const holeId = Number(info.holeId);
    const hole = normalizedStoredHoles(gameState).get(holeId);
    const skillId = Math.floor(Number(hole && hole.skill) || 0);
    const activation = activations.get(skillId);
    if (!skillId || !activation
      || !runeHoleSkillMatchesClass(skillId, account && account.job, options)) continue;
    const upgrade = upgradeForGrade(hole.grade, options.upgradeRows);
    const rate = Math.max(0, Number(upgrade && upgrade.TemplateId) || 0) / 100;
    const totals = bonusesByHole.get(holeId) || {};
    if (!bonusesByHole.has(holeId)) {
      for (const objectId of normalizeRunePositions(info.pos)) {
        if (objectId <= 0) continue;
        const item = equippedRunes.get(objectId);
        const template = item && options.itemTemplates
          && options.itemTemplates.get(Number(item.templateId));
        const properties = runeGemProperties(item, template, options.runeGemRows);
        for (const key of RUNE_HOLE_STAT_KEYS) {
          totals[key] = (Number(totals[key]) || 0)
            + Math.floor((Number(properties[key]) || 0) * (1 + rate));
        }
      }
      bonusesByHole.set(holeId, totals);
    }
    const meetsRequirements = RUNE_HOLE_STAT_KEYS.every((key) => (
      Math.floor(Number(totals[key]) || 0) >= Math.max(0, Number(activation[key]) || 0)
    ));
    if (meetsRequirements) active.push(skillId);
  }
  return [...new Set(active)];
}

module.exports = {
  REALM_DRILL_TEMPLATE_ID,
  RUNE_HOLE_SLOT_COUNT,
  RUNE_HOLE_STAT_KEYS,
  activeRuneHoleSkillIds,
  normalizeRunePositions,
  parseIntegerList,
  performRuneHoleOperation,
  playerBagItemCount,
  repairPendingRuneHoleEffects,
  runeGemProperties,
  runeHoleActivationMap,
  runeHoleBonuses,
  runeHoleInfoSnapshot,
  validRuneHoleSkills,
};
