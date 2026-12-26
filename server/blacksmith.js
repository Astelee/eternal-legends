'use strict';

const STAGING_BAG_TYPE = 0;
const PLAYER_BAG_TYPE = 1;
const EQUIPMENT_BAG_TYPE = 4;
const SOCKET_ROD_TEMPLATE_ID = 208004;
const REFINEMENT_LOCK_TEMPLATE_ID = 208027;
const PLAYER_BAG_CAPACITY = 100;
const ADVANCED_EQUIPMENT_MIN_GRADE = 81;
const { SOCKET_COUNT, lockedSocketCount, socketValue } = require('./socket-state');

function int(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

function itemAt(inventory, bagType, pos, objectId = 0) {
  return inventory.find((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === bagType
    && Number(item.pos) === pos && Number(item.objectId || 0) === objectId);
}

function equipmentAt(inventory) {
  const item = itemAt(inventory, STAGING_BAG_TYPE, 0);
  return item && item;
}

function removeCount(inventory, templateId, count, bagTypes = [PLAYER_BAG_TYPE, STAGING_BAG_TYPE], exceptId = 0, predicate = () => true) {
  let remaining = count;
  const removed = [];
  for (const item of inventory) {
    if (remaining <= 0) break;
    if (!bagTypes.includes(Number(item.bagType ?? PLAYER_BAG_TYPE))
      || Number(item.templateId) !== templateId || Number(item.id) === exceptId || !predicate(item)) continue;
    const take = Math.min(remaining, Math.max(0, int(item.count)));
    if (!take) continue;
    item.count -= take;
    remaining -= take;
    removed.push({ item, count: take });
  }
  for (let i = inventory.length - 1; i >= 0; i -= 1) {
    if (int(inventory[i].count) <= 0) inventory.splice(i, 1);
  }
  return { ok: remaining === 0, removed, missing: remaining };
}

function consumeOne(item, inventory) {
  if (!item || int(item.count) < 1) return false;
  item.count = int(item.count) - 1;
  if (item.count === 0) inventory.splice(inventory.indexOf(item), 1);
  return true;
}

function freePlayerPosition(inventory, capacity = PLAYER_BAG_CAPACITY) {
  const used = new Set(inventory.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
    && Number(item.objectId || 0) === 0).map((item) => Number(item.pos)));
  for (let pos = 0; pos < capacity; pos += 1) if (!used.has(pos)) return pos;
  return -1;
}

function addItem(inventory, templateId, count, templateFor, capacity = PLAYER_BAG_CAPACITY, bind = false) {
  const template = templateFor(templateId);
  if (!template || count <= 0) return false;
  const max = Math.max(1, int(template.MaxCount, 99));
  for (const item of inventory) {
    if (Number(item.bagType ?? PLAYER_BAG_TYPE) !== PLAYER_BAG_TYPE || Number(item.objectId || 0) !== 0
      || Number(item.templateId) !== templateId || Boolean(item.bind) !== Boolean(bind)) continue;
    const add = Math.min(count, Math.max(0, max - int(item.count)));
    item.count = int(item.count) + add;
    count -= add;
    if (!count) return true;
  }
  while (count > 0) {
    const pos = freePlayerPosition(inventory, capacity);
    if (pos < 0) return false;
    const nextId = inventory.reduce((m, item) => Math.max(m, int(item.id)), 0) + 1;
    const add = Math.min(count, max);
    inventory.push({ id: nextId, templateId, count: add, bagType: PLAYER_BAG_TYPE, objectId: 0, pos, bind: Boolean(bind) });
    count -= add;
  }
  return true;
}

function cloneInventory(gameState) {
  return (Array.isArray(gameState && gameState.inventory) ? gameState.inventory : []).map((item) => ({ ...item }));
}

function fail(reason, inventory) {
  return { ok: false, changed: false, reason, inventory };
}

function finish(account, inventory, {
  gold = Number(account.gameState && account.gameState.gold) || 0,
  state = {},
  ...extra
} = {}) {
  return {
    ok: true,
    changed: true,
    inventory,
    gameState: { ...(account.gameState || {}), ...state, inventory, gold },
    goldSpent: Math.max(0, int(account.gameState && account.gameState.gold) - int(gold)),
    ...extra,
  };
}

function tryEnchant(account, { templateFor, random = Math.random } = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const gear = equipmentAt(inventory);
  const template = gear && templateFor(int(gear.templateId));
  if (!gear || !template || Number(template.MasterType) !== 1) return fail('stage-equipment-in-slot-0', inventory);
  if (Number(gear.forgeOriginBagType) !== EQUIPMENT_BAG_TYPE
    || Number(gear.forgeOriginObjectId) !== Number(account.userId)) {
    return fail('only-equipped-gear-may-be-enchanted', inventory);
  }
  if (int(template.NeedGrades) > int(account.grade)) return fail('equipment-level-locked', inventory);
  const level = Math.max(0, int(gear.strengthenGrade));
  const maxLevel = Math.max(0, int(template.StrengthenMax, 160));
  if (level >= maxLevel) return fail('maximum-strengthen-grade', inventory);
  const needsAdvancedLuckStone = int(template.NeedGrades) >= ADVANCED_EQUIPMENT_MIN_GRADE
    && level >= 80;
  const luck = itemAt(inventory, STAGING_BAG_TYPE, 1);
  const luckTemplate = luck && templateFor(int(luck.templateId));
  const isLuckStone = luckTemplate && Number(luckTemplate.MasterType) === 2
    && Number(luckTemplate.SonType) === 204;
  if (isLuckStone) {
    const isAdvancedLuckStone = int(luckTemplate.NeedGrades) >= ADVANCED_EQUIPMENT_MIN_GRADE;
    if (isAdvancedLuckStone !== needsAdvancedLuckStone) {
      return fail(needsAdvancedLuckStone ? 'advanced-luck-stone-required' : 'regular-luck-stone-required', inventory);
    }
  }
  const profile = Math.max(0, Math.min(4, int(template.Profile)));
  const needGrade = Math.max(0, int(template.NeedGrades));
  const goldCost = Math.floor((1.5 ** (Math.floor(needGrade / 10) + 1))
    * (profile + 1) * ((level + 1) ** 2.2) * 5 + 500);
  const currentGold = Math.max(0, int(account.gameState && account.gameState.gold));
  if (currentGold < goldCost) return fail('not-enough-gold', inventory);

  const luckBonus = isLuckStone ? Math.max(0, int(luckTemplate.Property1)) : 0;
  const successRate = Math.min(100, Math.max(10, 100 - level * 10) + luckBonus);
  const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  const succeeded = roll * 100 < successRate;
  // The game charges each attempt. A staged luck stone is consumed along with
  // the attempt, whether the upgrade succeeds or fails.
  if (luck && luckBonus) consumeOne(luck, inventory);
  if (succeeded) gear.strengthenGrade = level + 1;
  return finish(account, inventory, {
    gold: currentGold - goldCost,
    succeeded,
    strengthenGrade: int(gear.strengthenGrade),
    pos: 0,
    objectId: 0,
    bagType: STAGING_BAG_TYPE,
    successRate,
    goldCost,
  });
}

function mouldSuccessRate(grade, blessValue, baseRate) {
  return Math.min(100, Math.max(0, int(blessValue) + Math.max(0, int(baseRate))));
}

function mouldStatAddition(base, grade) {
  const stat = Math.max(0, Number(base) || 0);
  const level = Math.max(0, int(grade));
  if (!stat || !level) return 0;
  if (level <= 80) return Math.floor(stat * level * 0.3);
  if (level <= 160) {
    return Math.ceil(stat * 80 * 0.3) + Math.ceil(stat * (level - 80) * 0.4);
  }
  return Math.ceil(stat * 80 * 0.3) + Math.ceil(stat * 80 * 0.4)
    + Math.ceil(stat * (level - 160) * 0.25);
}

function mouldEquipmentBonuses(template, grade, equipmentAttributeRows = []) {
  const bonus = {};
  const level = Math.max(0, int(grade));
  if (!template || !level) return bonus;
  if (Number(template.Property6) === 1) {
    const row = equipmentAttributeRows.find((entry) => int(entry.TemplateId) === int(template.TemplateId));
    const statByAttributeId = {
      1: 'Power', 3: 'Intellect', 4: 'Physique', 5: 'Captain', 6: 'Attack',
      7: 'Defence', 8: 'MagicAttack', 9: 'MagicDefence', 10: 'Live',
      11: 'Conat', 12: 'ForceHit', 13: 'Parry',
    };
    for (const pair of String(row && row.GodforgeValue || '').split('|')) {
      const [attributeId, perGrade] = pair.split(',').map(Number);
      const key = statByAttributeId[int(attributeId)];
      if (key) bonus[key] = Math.max(0, int(perGrade)) * level;
    }
    return bonus;
  }
  for (const key of [
    'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'Power', 'Agility',
    'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat',
  ]) {
    bonus[key] = mouldStatAddition(template[key], level);
  }
  return bonus;
}

function mouldGoldCost(grade) {
  const star = int(grade) % 10;
  const step = star === 0 ? 1 : star + 1;
  return 500 * ((8 + step) ** 3);
}

function tryDisassemble(account, { templateFor } = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const stagedEquipment = inventory.filter((item) => (
    Number(item.bagType ?? PLAYER_BAG_TYPE) === STAGING_BAG_TYPE
    && Number(item.objectId || 0) === 0
    && Number(templateFor && templateFor(int(item.templateId))?.MasterType) === 1
  ));
  if (!stagedEquipment.length) return fail('no-staged-equipment', inventory);
  if (stagedEquipment.some((item) => int(item.count) !== 1)) {
    return fail('equipment-stack-invalid', inventory);
  }

  const stagedSet = new Set(stagedEquipment);
  const resolvedItems = stagedEquipment.map((item) => ({ templateId: int(item.templateId), count: 1 }));
  const equipmentChanged = stagedEquipment.some((item) => (
    Number(item.forgeOriginBagType) === EQUIPMENT_BAG_TYPE
    && Number(item.forgeOriginObjectId) === Number(account.userId)
  ));
  const nextInventory = inventory.filter((item) => !stagedSet.has(item));
  const result = finish(account, nextInventory, { resolvedItems, equipmentChanged });
  const pending = account.gameState && account.gameState.blacksmithPendingRandom;
  if (pending && stagedEquipment.some((item) => int(item.id) === int(pending.itemId))) {
    delete result.gameState.blacksmithPendingRandom;
  }
  return result;
}

function parseMouldMaterials(value) {
  return String(value || '').split('|').map((part) => {
    const [templateId, count] = part.split(',').map(Number);
    return { templateId: int(templateId), count: int(count) };
  }).filter((entry) => entry.templateId > 0 && entry.count > 0);
}

function tryMould(account, {
  templateFor,
  godforgeRows = [],
  mouldUpperLimit = '80,160',
  random = Math.random,
} = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const gear = equipmentAt(inventory);
  const template = gear && templateFor(int(gear.templateId));
  if (!gear || !template || Number(template.MasterType) !== 1) {
    return fail('stage-equipment-in-slot-0', inventory);
  }
  if (int(template.StrengthenMax) <= 0 || int(template.Profile) < 5 || int(template.NeedGrades) < 80) {
    return fail('mould-requires-level-80-equipment', inventory);
  }
  if (int(account.grade) < int(template.NeedGrades)) return fail('equipment-level-locked', inventory);

  const limits = String(mouldUpperLimit || '80,160').split(',').map(Number);
  const standardMax = Math.max(1, int(limits[0], 80));
  const jobChangeMax = Math.max(standardMax, int(limits[1], standardMax));
  const jobChange = Number(template.Property6) === 1;
  const maximum = jobChange ? jobChangeMax : standardMax;
  const grade = Math.max(0, int(gear.mouldGrade));
  if (grade >= maximum) return fail('maximum-mould-grade', inventory);

  const nextGrade = grade + 1;
  let baseRate;
  let goldCost;
  let materials;
  if (jobChange && grade >= standardMax) {
    const type = [117, 118].includes(int(template.SonType)) ? 2 : 1;
    const row = godforgeRows.find((entry) => int(entry.Level) === nextGrade && int(entry.Type) === type);
    if (!row) return fail('godforge-level-config-not-found', inventory);
    baseRate = int(row.Rate);
    goldCost = Math.max(0, int(row.Gold));
    materials = parseMouldMaterials(row.Item);
    if (materials.length < 2) return fail('godforge-material-config-invalid', inventory);
  } else {
    const star = (grade % 10) + 1;
    baseRate = star <= 5 ? 50 - 10 * (star - 1) : 5;
    goldCost = mouldGoldCost(grade);
    const rareEquipment = [117, 118].includes(int(template.SonType));
    materials = [
      { templateId: 2120100, count: rareEquipment ? 10 : 5 },
      { templateId: 2120101, count: rareEquipment ? 30 : 15 },
    ];
  }

  const currentGold = Math.max(0, int(account.gameState && account.gameState.gold));
  if (currentGold < goldCost) return fail('not-enough-gold', inventory);
  for (const material of materials) {
    const available = inventory.filter((item) => [PLAYER_BAG_TYPE, STAGING_BAG_TYPE]
      .includes(Number(item.bagType ?? PLAYER_BAG_TYPE))
      && int(item.templateId) === material.templateId)
      .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
    if (available < material.count) return fail('missing-mould-materials', inventory);
  }

  const blessValue = Math.min(100, Math.max(0, int(gear.blessValue)));
  const successRate = mouldSuccessRate(grade, blessValue, baseRate);
  const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  const succeeded = roll * 100 < successRate;
  for (const material of materials) {
    const consumed = removeCount(inventory, material.templateId, material.count,
      [PLAYER_BAG_TYPE, STAGING_BAG_TYPE], int(gear.id));
    if (!consumed.ok) return fail('missing-mould-materials', inventory);
  }

  gear.mouldGrade = succeeded ? nextGrade : grade;
  // The bundled UI adds this stored blessing to the next attempt's base rate;
  // the Wiki describes five points per failed cast and a reset on success.
  gear.blessValue = succeeded ? 0 : Math.min(100, blessValue + 5);
  return finish(account, inventory, {
    gold: currentGold - goldCost,
    succeeded,
    mouldGrade: int(gear.mouldGrade),
    strengthenGrade: int(gear.mouldGrade),
    blessValue: int(gear.blessValue),
    pos: int(gear.pos),
    objectId: int(gear.objectId),
    bagType: int(gear.bagType, STAGING_BAG_TYPE),
    successRate,
    baseRate,
    goldCost,
    materials,
  });
}

function tryDrillSocket(account, request, { templateFor, requiredGrade = 15 } = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const gear = equipmentAt(inventory);
  const template = gear && templateFor(int(gear.templateId));
  if (!gear || !template || Number(template.MasterType) !== 1) return fail('stage-equipment-in-slot-0', inventory);
  if (int(account.grade) < requiredGrade) return fail('socket-level-locked', inventory);
  const lockedPositions = Array.from({ length: SOCKET_COUNT }, (_, index) => index + 1)
    .filter((index) => socketValue(gear, template, index) === -1);
  if (!lockedPositions.length) return fail('all-sockets-open', inventory);
  if (!request.operate) return { ok: true, changed: false, inventory, socketCount: SOCKET_COUNT - lockedPositions.length };
  const rod = inventory.find((item) => [PLAYER_BAG_TYPE, STAGING_BAG_TYPE].includes(Number(item.bagType ?? PLAYER_BAG_TYPE))
    && int(item.templateId) === SOCKET_ROD_TEMPLATE_ID && int(item.count) > 0);
  if (!rod) return fail('socketing-rod-required', inventory);
  if (!consumeOne(rod, inventory)) return fail('socketing-rod-required', inventory);
  // The client renders the first Property1 sockets as locked and the rest as
  // empty. Drill the last locked hole first so the available region expands
  // contiguously in the same order the client scans join_1..join_4.
  const unlockedIndex = lockedPositions[lockedPositions.length - 1];
  gear[`join_${unlockedIndex}`] = 0;
  gear.socketCount = lockedPositions.length - 1;
  gear.socketCountModel = 'locked';
  const opened = SOCKET_COUNT - (lockedPositions.length - 1);
  return finish(account, inventory, {
    socketCount: opened,
    unlockedIndex,
    pos: 0,
    bagType: STAGING_BAG_TYPE,
  });
}

function tryInlayGem(account, request, { templateFor, requiredGrade = 15 } = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const gear = equipmentAt(inventory);
  const equipmentTemplate = gear && templateFor(int(gear.templateId));
  if (!gear || !equipmentTemplate || Number(equipmentTemplate.MasterType) !== 1) {
    return fail('stage-equipment-in-slot-0', inventory);
  }
  if (int(account.grade) < requiredGrade) return fail('socket-level-locked', inventory);
  const sourceBag = int(request.bagType, PLAYER_BAG_TYPE);
  const sourcePos = int(request.bagPos, -1);
  if (![PLAYER_BAG_TYPE, STAGING_BAG_TYPE].includes(sourceBag) || sourcePos < 0) return fail('invalid-gem-slot', inventory);
  const gem = itemAt(inventory, sourceBag, sourcePos);
  const gemTemplate = gem && templateFor(int(gem.templateId));
  if (!gem || !gemTemplate || Number(gemTemplate.MasterType) !== 2 || Number(gemTemplate.SonType) !== 205) {
    return fail('selected-item-is-not-a-gem', inventory);
  }
  const mountPos = int(request.mountPos);
  const index = mountPos >= 1 && mountPos <= 4 ? mountPos : mountPos + 1;
  if (index < 1 || index > SOCKET_COUNT) return fail('invalid-socket', inventory);
  const key = `join_${index}`;
  const currentSocket = socketValue(gear, equipmentTemplate, index);
  if (currentSocket < 0) return fail('socket-not-open', inventory);
  if (currentSocket > 0) return fail('socket-already-filled', inventory);
  if (!consumeOne(gem, inventory)) return fail('gem-not-found', inventory);
  gear[key] = int(gem.templateId);
  gear[`joinBind_${index}`] = Boolean(gem.bind);
  return finish(account, inventory, { mountPos, gemTemplateId: int(gem.templateId), pos: 0, bagType: STAGING_BAG_TYPE });
}

function tryRemoveGem(account, request, {
  templateFor,
  bagCapacity = PLAYER_BAG_CAPACITY,
  createDeliveryMail = null,
  now = Date.now(),
} = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const gear = equipmentAt(inventory);
  const equipmentTemplate = gear && templateFor(int(gear.templateId));
  if (!gear || !equipmentTemplate || Number(equipmentTemplate.MasterType) !== 1) {
    return fail('stage-equipment-in-slot-0', inventory);
  }

  const requestedHole = int(request && request.holePos, -2);
  // The bundled Forge UI assigns each socket its one-based join position and
  // sends that position in StoreReqMsg.holePos. The one-click unload button
  // sends -1 to remove every installed gem.
  if (requestedHole !== -1 && (requestedHole < 1 || requestedHole > SOCKET_COUNT)) {
    return fail('invalid-socket', inventory);
  }
  const indexes = requestedHole === -1
    ? Array.from({ length: SOCKET_COUNT }, (_, index) => index + 1)
      .filter((index) => socketValue(gear, equipmentTemplate, index) > 0)
    : [requestedHole].filter((index) => socketValue(gear, equipmentTemplate, index) > 0);
  if (!indexes.length) return fail('socket-empty', inventory);

  const removals = indexes.map((index) => {
    const gemTemplateId = socketValue(gear, equipmentTemplate, index);
    const template = templateFor(gemTemplateId);
    return { index, gemTemplateId, template, isBind: Boolean(gear[`joinBind_${index}`]) };
  });
  if (removals.some(({ template }) => !template
    || Number(template.MasterType) !== 2 || Number(template.SonType) !== 205)) {
    return fail('socket-does-not-contain-a-gem', inventory);
  }

  const goldCost = removals.reduce((total, entry) => total + Math.max(0, int(entry.template.Property3)), 0);
  const gold = Math.max(0, int(account.gameState && account.gameState.gold));
  if (gold < goldCost) return fail('not-enough-gold', inventory);

  const gameState = { ...(account.gameState || {}) };
  const mails = [];
  let mailedAny = false;
  for (const removal of removals) {
    const key = `join_${removal.index}`;
    gear[key] = 0;
    delete gear[`joinBind_${removal.index}`];
    const beforeAdd = inventory.map((item) => ({ ...item }));
    if (addItem(inventory, removal.gemTemplateId, 1, templateFor, bagCapacity, removal.isBind)) continue;
    // addItem may have filled a partial stack before discovering the bag was
    // full; restore that draft before falling back to system mail.
    inventory.splice(0, inventory.length, ...beforeAdd);
    if (typeof createDeliveryMail !== 'function') return fail('bag-full', inventory);
    gameState.inventory = inventory;
    const draft = { ...account, gameState };
    const mailed = createDeliveryMail(draft, {
      itemId: removal.gemTemplateId,
      count: 1,
      isBind: removal.isBind,
    }, removal.template, now, {
      title: 'Removed gem',
      contents: 'The removed socket gem was sent here for safekeeping.',
    });
    if (!mailed || !mailed.ok) return fail(mailed && mailed.reason || 'gem-mail-delivery-failed', inventory);
    gameState.mailbox = draft.gameState.mailbox;
    mails.push(mailed.mail);
    mailedAny = true;
  }

  return finish(account, inventory, {
    gold: gold - goldCost,
    state: mailedAny ? { mailbox: gameState.mailbox } : {},
    removedGemTemplateId: removals[0].gemTemplateId,
    removedGems: removals.map(({ index, gemTemplateId }) => ({ socketIndex: index, templateId: gemTemplateId })),
    holePos: requestedHole,
    socketIndex: removals[0].index,
    goldCost,
    itemDelivery: mailedAny ? 'mail' : 'bag',
    mail: mails[0] || null,
    mails,
    pos: 0,
    bagType: STAGING_BAG_TYPE,
  });
}

function recipeRequirements(recipe, count) {
  return [1, 2, 3, 4].map((i) => ({
    slot: i,
    templateId: int(recipe[`Material${i}`]),
    count: Math.max(0, int(recipe[`Count${i}`])) * count,
  })).filter((entry) => entry.templateId > 0 && entry.count > 0);
}

const RECIPE_CURRENCY_FIELDS = new Map([
  [-100, 'gold'],
  [-500, 'boundBalens'],
  [-910, 'lordsScore'],
]);

function recipeCurrencyRequirements(recipe, count) {
  const costs = {};
  for (let slot = 1; slot <= 4; slot += 1) {
    const materialId = int(recipe[`Material${slot}`]);
    if (materialId >= 0) continue;
    const field = RECIPE_CURRENCY_FIELDS.get(materialId);
    const amount = int(recipe[`Count${slot}`]);
    if (!field || amount <= 0) return null;
    costs[field] = (costs[field] || 0) + amount * count;
  }
  return costs;
}

function tryCompose(account, request, { recipes = [], templateFor, bagCapacity = PLAYER_BAG_CAPACITY } = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const composeId = int(request.composeId);
  const crafts = Math.max(1, Math.min(99, int(request.composeNum, 1)));
  const recipe = recipes.find((entry) => int(entry.Id) === composeId);
  if (!recipe) return fail('recipe-not-found', inventory);
  if (int(account.grade) < int(recipe.NeedMinLevel)) return fail('recipe-level-locked', inventory);
  const outputTemplateId = int(recipe.NewMaterial);
  if (!outputTemplateId || !templateFor(outputTemplateId)) return fail('output-template-not-found', inventory);
  const outputCount = Math.max(1, int(recipe.Counts, 1)) * crafts;
  const currencyCosts = recipeCurrencyRequirements(recipe, crafts);
  if (!currencyCosts) return fail('unsupported-recipe-currency', inventory);
  const currentCurrencies = {
    gold: Math.max(0, int(account.gameState && account.gameState.gold)),
    boundBalens: Math.max(0, int(account.gameState && account.gameState.boundBalens)),
    lordsScore: Math.max(0, int(account.gameState && account.gameState.lordsScore)),
  };
  const goldCost = Math.max(0, int(recipe.NeedGold)) * crafts + (currencyCosts.gold || 0);
  currencyCosts.gold = goldCost;
  for (const [field, amount] of Object.entries(currencyCosts)) {
    if (currentCurrencies[field] === undefined || currentCurrencies[field] < amount) {
      return fail(`not-enough-${field}`, inventory);
    }
  }

  let upgradedGear = null;
  let consumedEquippedEquipment = false;
  let requirements = recipeRequirements(recipe, crafts);
  const recipeType = int(recipe.Types);
  if ([5, 10].includes(recipeType) && crafts === 1) {
    const sourceTemplateId = int(recipe.Material1);
    const equipped = inventory.find((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === EQUIPMENT_BAG_TYPE
      && Number(item.objectId) === Number(account.userId)
      && int(item.templateId) === sourceTemplateId);
    const staged = equipmentAt(inventory);
    const stagedMatches = staged && int(staged.templateId) === sourceTemplateId;
    // The bundled upgrade UI can select the hero's equipped gear directly.
    // Evolve that same inventory row in-place so it keeps its equipment slot,
    // item ID, gems, refinement lines, locks, and enhancement progress.
    // Staged equipment remains supported for the existing Blacksmith flow.
    upgradedGear = equipped || (stagedMatches ? staged : null);
  }
  if (upgradedGear) {
    const sourceTemplate = templateFor(int(upgradedGear.templateId));
    const outputTemplate = templateFor(outputTemplateId);
    if (!sourceTemplate || !outputTemplate || Number(sourceTemplate.MasterType) !== 1
      || Number(outputTemplate.MasterType) !== 1
      || Number(sourceTemplate.SonType) !== Number(outputTemplate.SonType)) {
      return fail('equipment-evolution-template-mismatch', inventory);
    }
    // The first material is the equipment being evolved. All other recipe
    // slots, including a repeated copy of Material1, remain real costs.
    requirements = requirements.filter((entry) => entry.slot !== 1);
  }
  const requirementSources = new Map();
  for (const requirement of requirements) {
    const materialTemplate = templateFor(requirement.templateId);
    const isEquipmentMaterial = Number(materialTemplate && materialTemplate.MasterType) === 1;
    const userId = Number(account.userId) || 0;
    const eligible = (item) => {
      const bagType = Number(item.bagType ?? PLAYER_BAG_TYPE);
      const objectId = Number(item.objectId) || 0;
      return (bagType === PLAYER_BAG_TYPE && objectId === 0)
        || (isEquipmentMaterial && bagType === EQUIPMENT_BAG_TYPE && objectId === userId);
    };
    const bagTypes = isEquipmentMaterial
      ? [PLAYER_BAG_TYPE, EQUIPMENT_BAG_TYPE] : [PLAYER_BAG_TYPE];
    const available = inventory.filter((item) => eligible(item)
      && int(item.templateId) === requirement.templateId)
      .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
    if (available < requirement.count) return fail('missing-materials', inventory);
    requirementSources.set(requirement.slot, { bagTypes, eligible });
  }

  for (const requirement of requirements) {
    const source = requirementSources.get(requirement.slot) || {
      bagTypes: [PLAYER_BAG_TYPE],
      eligible: (item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
        && (Number(item.objectId) || 0) === 0,
    };
    const removed = removeCount(inventory, requirement.templateId, requirement.count,
      source.bagTypes, 0, source.eligible);
    if (!removed.ok) return fail('missing-materials', inventory);
    if (removed.removed.some(({ item }) => Number(item.bagType) === EQUIPMENT_BAG_TYPE
      && Number(item.objectId) === Number(account.userId))) {
      consumedEquippedEquipment = true;
    }
  }
  if (upgradedGear) {
    upgradedGear.templateId = outputTemplateId;
    upgradedGear.socketCount = Math.max(0, Math.min(SOCKET_COUNT,
      int(templateFor(upgradedGear.templateId)?.Property1)));
    upgradedGear.socketCountModel = 'locked';
  } else if (!addItem(inventory, outputTemplateId, outputCount, templateFor, bagCapacity)) {
    return fail('inventory-full-or-output-invalid', inventory);
  }
  return finish(account, inventory, {
    gold: currentCurrencies.gold - goldCost,
    state: {
      boundBalens: currentCurrencies.boundBalens - (currencyCosts.boundBalens || 0),
      lordsScore: currentCurrencies.lordsScore - (currencyCosts.lordsScore || 0),
    },
    composeResult: true,
    composeTemplateId: outputTemplateId,
    outputCount,
    equipmentChanged: Boolean(consumedEquippedEquipment || (upgradedGear
      && Number(upgradedGear.bagType ?? PLAYER_BAG_TYPE) === EQUIPMENT_BAG_TYPE
      && Number(upgradedGear.objectId) === Number(account.userId))),
    goldCost,
    currencyCosts,
  });
}

function tryTransform(account, request, { transformRows = [], templateFor, bagCapacity = PLAYER_BAG_CAPACITY } = {}) {
  const inventory = cloneInventory(account.gameState || {});
  // The shipped panel sends template IDs for both selections, not inventory object IDs.
  const sourceTemplateId = int(request.srcItemid);
  const destinationTemplateId = int(request.desItemid);
  const count = Math.max(1, Math.min(9999, int(request.count, 1)));
  const sourceTemplate = templateFor(sourceTemplateId);
  const destinationTemplate = templateFor(destinationTemplateId);
  if (!sourceTemplate || !destinationTemplate) return fail('transform-item-not-found', inventory);
  const group = transformRows.find((row) => [1, 2, 3, 4, 5, 6, 7, 8]
    .some((i) => int(row[`Material${i}`]) === sourceTemplateId));
  if (!group || ![1, 2, 3, 4, 5, 6, 7, 8].some((i) => int(group[`Material${i}`]) === destinationTemplateId)) {
    return fail('items-not-in-same-transform-group', inventory);
  }
  const source = inventory.find((item) => [PLAYER_BAG_TYPE, STAGING_BAG_TYPE]
    .includes(Number(item.bagType ?? PLAYER_BAG_TYPE)) && int(item.templateId) === sourceTemplateId
    && int(item.count) >= count);
  if (!source) return fail('source-item-not-found', inventory);
  if (int(source.count) < count) return fail('insufficient-source-count', inventory);
  const cost = Math.max(0, int(group.CostGold)) * count;
  const gold = Math.max(0, int(account.gameState && account.gameState.gold));
  if (gold < cost) return fail('not-enough-gold', inventory);
  if (source.count === count) source.templateId = destinationTemplateId;
  else {
    source.count -= count;
    if (!addItem(inventory, destinationTemplateId, count, templateFor, bagCapacity, Boolean(source.bind))) {
      return fail('inventory-full-or-output-invalid', inventory);
    }
  }
  return finish(account, inventory, { gold: gold - cost, transformResult: true, goldCost: cost });
}

const REFINEMENT_STAT_SON_TYPES = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 21,
]);
const NORMAL_REFINEMENT_TEMPLATE_PREFIXES = new Set([
  '301', '302', '303', '304', '305', '306', '307', '308', '309', '310', '311', '321',
]);
const HERALDRY_REFINEMENT_TEMPLATE_PREFIXES = new Set([
  '501', '502', '503', '504', '505', '506', '507', '508', '509', '510', '511',
]);

function refinementRowForEquipment(equipment, refreshRows = [], levelOverride = null) {
  if (!equipment) return null;
  const level = Math.max(0, int(levelOverride == null ? equipment.NeedGrades : levelOverride));
  const type = [117, 118].includes(int(equipment.SonType)) ? 2 : 1;
  return refreshRows.find((entry) => int(entry.Level) === level && int(entry.Type) === type)
    || refreshRows.find((entry) => int(entry.Level) === level)
    || null;
}

function refinementStatKey(template) {
  const label = String(template && (template.TemplateName_en || template.TemplateName) || '')
    .trim()
    .replace(/[+\-−]?\s*[\d,.]+\s*$/u, '')
    .replace(/[^a-z0-9]+/gi, '')
    .toLowerCase();
  return label || `son:${int(template && template.SonType)}`;
}

function statSkillTemplate(template, refinementType = 1) {
  const templateId = int(template && template.TemplateId);
  const prefix = String(templateId).slice(0, 3);
  const matchesEquipmentFamily = prefix === '712'
    || (int(refinementType) === 2
      ? HERALDRY_REFINEMENT_TEMPLATE_PREFIXES.has(prefix)
      : NORMAL_REFINEMENT_TEMPLATE_PREFIXES.has(prefix));
  return Boolean(template
    && int(template.MasterType) === 0
    && int(template.ActionId) === 0
    && REFINEMENT_STAT_SON_TYPES.has(int(template.SonType))
    && matchesEquipmentFamily
    && int(template.Grades) > 0
    && String(template.TemplateName_en || template.TemplateName || '').trim());
}

function randomAttributesForEquipment(equipment, {
  refreshRows = [], skillTemplates = new Map(), level = null,
} = {}) {
  if (!equipment) return [];
  const row = refinementRowForEquipment(equipment, refreshRows, level);
  if (!row) return [];
  const listedGrades = String(row.Random || '').split('|')
    .map((pair) => int(pair.split(',')[0])).filter((grade) => grade > 0);
  const minGrade = int(row.RangeDown);
  const maxGrade = int(row.RangeUp);
  // The native refine panel displays RangeDown..RangeUp as the possible roll
  // range. Random supplies a fallback only for release rows without a range.
  const grades = minGrade > 0 && maxGrade >= minGrade
    ? new Set(Array.from({ length: maxGrade - minGrade + 1 }, (_, index) => minGrade + index))
    : new Set(listedGrades);
  if (!grades.size) return [];
  const rows = skillTemplates instanceof Map ? [...skillTemplates.values()]
    : Array.isArray(skillTemplates) ? skillTemplates : [];
  return rows.filter((template) => statSkillTemplate(template, row.Type) && grades.has(int(template.Grades)))
    .map((template) => int(template.TemplateId)).filter((id) => id > 0);
}

function refinementStatGroups(candidates, skillRows, refinementType = 1) {
  const groups = new Map();
  for (const id of candidates) {
    const template = skillRows.get(int(id));
    if (!statSkillTemplate(template, refinementType)) continue;
    const key = refinementStatKey(template);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(int(id));
  }
  return groups;
}

function randomIndex(random, length) {
  const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  return Math.floor(roll * length);
}

function currentRandomSkills(item) {
  return [1, 2, 3, 4, 5].map((index) => int(item && item[`randomSkill_${index}`]));
}

function initializeRefinementStats(item, equipment, {
  refreshRows = [], skillTemplates = new Map(), random = Math.random,
} = {}) {
  if (!item || !equipment) return { ok: false, reason: 'refinement-item-not-found' };
  const candidates = randomAttributesForEquipment(equipment, { refreshRows, skillTemplates });
  if (!candidates.length) return { ok: false, reason: 'no-local-refinement-rolls-for-equipment-level' };
  const slots = Math.max(1, Math.min(5, int(equipment.RandomSkillCount, 3)));
  const randomSkill = currentRandomSkills(item);
  const skillRows = skillTemplates instanceof Map ? skillTemplates
    : new Map((Array.isArray(skillTemplates) ? skillTemplates : [])
      .map((template) => [int(template.TemplateId), template]));
  const refreshRow = refinementRowForEquipment(equipment, refreshRows);
  const refinementType = refreshRow && refreshRow.Type;
  const seedCandidates = candidates.filter((id) =>
    int(skillRows.get(id)?.Grades) === int(equipment.NeedGrades));
  const seedGroups = refinementStatGroups(seedCandidates, skillRows, refinementType);
  // Some release rows have no stat set at the equipment's exact level (for
  // example, level 80 gear rolls from levels 81–90). Use exact-level seeds
  // only when they can fill every slot with a distinct stat family.
  const initialCandidates = seedGroups.size >= slots ? seedCandidates : candidates;
  const minGrade = Math.max(1, int(refreshRow && refreshRow.RangeDown,
    Math.min(...candidates.map((id) => int(skillRows.get(id)?.Grades)))));
  const maxGrade = Math.max(minGrade, int(refreshRow && refreshRow.RangeUp,
    Math.max(...candidates.map((id) => int(skillRows.get(id)?.Grades)))));
  const isCurrentGradeAllowed = (template) => {
    const grade = int(template && template.Grades);
    const gradeRow = refinementRowForEquipment(equipment, refreshRows, grade);
    const gradeMin = int(gradeRow && gradeRow.RangeDown);
    const gradeMax = int(gradeRow && gradeRow.RangeUp);
    return gradeMin > 0 && gradeMax >= gradeMin
      ? grade >= gradeMin && grade <= gradeMax
      : grade >= minGrade && grade <= maxGrade;
  };
  const locked = Array.from({ length: slots }, (_, index) => Boolean(item[`randomLock_${index + 1}`]));
  const statGroups = refinementStatGroups(initialCandidates, skillRows, refinementType);
  const lockedKeys = new Set();
  const usedKeys = new Set();

  // Locked attributes take priority. Duplicate stats are allowed only when
  // every repeated copy is locked; invalid or duplicate unlocked lines are
  // initialized again below.
  for (let index = 0; index < slots; index += 1) {
    if (!locked[index]) continue;
    const template = skillRows.get(randomSkill[index]);
    if (template && statSkillTemplate(template, refinementType) && isCurrentGradeAllowed(template)) {
      lockedKeys.add(refinementStatKey(template));
    } else {
      item[`randomLock_${index + 1}`] = false;
      locked[index] = false;
      randomSkill[index] = 0;
    }
  }
  for (let index = 0; index < slots; index += 1) {
    if (locked[index]) continue;
    const template = skillRows.get(randomSkill[index]);
    const key = template && statSkillTemplate(template, refinementType) && isCurrentGradeAllowed(template)
      ? refinementStatKey(template) : '';
    if (!key || lockedKeys.has(key) || usedKeys.has(key)) randomSkill[index] = 0;
    else usedKeys.add(key);
  }
  let changed = false;
  for (let index = 0; index < slots; index += 1) {
    if (randomSkill[index] > 0) continue;
    const availableKeys = [...statGroups.keys()].filter((key) =>
      !lockedKeys.has(key) && !usedKeys.has(key));
    if (!availableKeys.length) {
      return { ok: false, reason: 'no-unique-refinement-stats-for-equipment' };
    }
    const key = availableKeys[randomIndex(random, availableKeys.length)];
    const choices = statGroups.get(key) || [];
    if (!choices.length) return { ok: false, reason: 'no-unique-refinement-stats-for-equipment' };
    randomSkill[index] = choices[randomIndex(random, choices.length)];
    usedKeys.add(key);
    item[`randomSkill_${index + 1}`] = randomSkill[index];
    changed = true;
  }
  return { ok: true, changed, slots, randomSkill };
}

function tryRefreshRandom(account, request, {
  templateFor,
  refreshRows = [],
  stoneCount = 18,
  lockPrice = 15,
  random = Math.random,
  skillTemplates = new Map(),
} = {}) {
  const inventory = cloneInventory(account.gameState || {});
  const gear = equipmentAt(inventory);
  const template = gear && templateFor(int(gear.templateId));
  if (!gear || !template || Number(template.MasterType) !== 1) return fail('stage-equipment-in-slot-0', inventory);
  const candidates = randomAttributesForEquipment(template, { refreshRows, skillTemplates });
  if (!candidates.length) return fail('no-local-refinement-rolls-for-equipment-level', inventory);
  const initialized = initializeRefinementStats(gear, template, { refreshRows, skillTemplates, random });
  if (!initialized.ok) return fail(initialized.reason, inventory);
  const requestedLocks = Array.isArray(request.lock) ? request.lock
    : Array.isArray(request.lockPos) ? request.lockPos : null;
  const locked = Array.from({ length: 5 }, (_, index) => Boolean(
    requestedLocks && index < requestedLocks.length
      ? requestedLocks[index] : gear[`randomLock_${index + 1}`],
  ));
  const skills = initialized.randomSkill;
  const slots = Math.max(1, Math.min(5, int(template.RandomSkillCount, 3)));
  const lockedCount = locked.slice(0, slots).filter(Boolean).length;
  const populatedCount = skills.slice(0, slots).filter((skill) => skill > 0).length;
  if (locked.slice(0, slots).some((isLocked, index) => isLocked && skills[index] <= 0)) {
    return fail('cannot-lock-empty-refinement-slot', inventory);
  }
  if (lockedCount >= populatedCount) return fail('cannot-lock-every-refinement-slot', inventory);
  const refreshItemId = int(template.Refresh);
  if (!refreshItemId) return fail('refinement-material-not-configured', inventory);
  const requiredStones = Math.max(1, int(stoneCount, 18));
  const matchingRefinementStones = inventory.filter((item) => [PLAYER_BAG_TYPE, STAGING_BAG_TYPE]
    .includes(Number(item.bagType ?? PLAYER_BAG_TYPE)) && int(item.templateId) === refreshItemId)
  const bindingMode = Math.max(0, Math.min(2, int(request.bindType)));
  const boundStones = matchingRefinementStones.filter((item) => Boolean(item.bind))
    .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
  const unboundStones = matchingRefinementStones.filter((item) => !Boolean(item.bind))
    .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
  // The client sends 0 by default and uses 1 for its no-extra-prompt bound-item
  // mode; only mode 2 disables bound refinement materials.
  const available = bindingMode === 2 ? unboundStones : boundStones + unboundStones;
  if (available < requiredStones) return fail('not-enough-refinement-material', inventory);
  const gameState = account.gameState || {};
  const ownedLocks = inventory.filter((item) => [PLAYER_BAG_TYPE, STAGING_BAG_TYPE]
    .includes(Number(item.bagType ?? PLAYER_BAG_TYPE)) && int(item.templateId) === REFINEMENT_LOCK_TEMPLATE_ID)
    .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
  const missingLocks = Math.max(0, lockedCount - ownedLocks);
  const totalLockCost = missingLocks * Math.max(0, int(lockPrice));
  const boundBalens = Math.max(0, int(gameState.boundBalens ?? gameState.giftToken));
  const balens = Math.max(0, int(gameState.balens ?? gameState.point));
  const payWithBound = int(request.payType) === 0;
  if ((payWithBound ? boundBalens : balens) < totalLockCost) return fail('not-enough-balens-for-locks', inventory);
  let consumed = { ok: true };
  if (bindingMode === 2) {
    consumed = removeCount(inventory, refreshItemId, requiredStones, [PLAYER_BAG_TYPE, STAGING_BAG_TYPE], 0,
      (item) => !Boolean(item.bind));
  } else {
    const boundToConsume = Math.min(requiredStones, boundStones);
    const unboundToConsume = requiredStones - boundToConsume;
    if (boundToConsume) consumed = removeCount(inventory, refreshItemId, boundToConsume,
      [PLAYER_BAG_TYPE, STAGING_BAG_TYPE], 0, (item) => Boolean(item.bind));
    if (consumed.ok && unboundToConsume) consumed = removeCount(inventory, refreshItemId, unboundToConsume,
      [PLAYER_BAG_TYPE, STAGING_BAG_TYPE], 0, (item) => !Boolean(item.bind));
  }
  if (!consumed.ok) return fail('not-enough-refinement-material', inventory);
  const consumedLocks = removeCount(inventory, REFINEMENT_LOCK_TEMPLATE_ID, Math.min(lockedCount, ownedLocks),
    [PLAYER_BAG_TYPE, STAGING_BAG_TYPE]);
  if (!consumedLocks.ok) return fail('not-enough-refinement-locks', inventory);
  const next = skills.slice();
  const refreshRow = refinementRowForEquipment(template, refreshRows);
  const skillRows = skillTemplates instanceof Map ? skillTemplates
    : new Map((Array.isArray(skillTemplates) ? skillTemplates : [])
      .map((entry) => [int(entry.TemplateId), entry]));
  const unavailableKeys = new Set();
  for (let index = 0; index < slots; index += 1) {
    if (!locked[index]) continue;
    const current = skillRows.get(skills[index]);
    if (current && statSkillTemplate(current, refreshRow && refreshRow.Type)) {
      unavailableKeys.add(refinementStatKey(current));
    }
  }
  for (let index = 0; index < slots; index += 1) {
    if (locked[index]) continue;
    const current = skillRows.get(skills[index]);
    const rollLevel = int(current && current.Grades) || int(template.NeedGrades);
    const slotCandidates = randomAttributesForEquipment(template, {
      refreshRows, skillTemplates, level: rollLevel,
    });
    const statGroups = refinementStatGroups(slotCandidates, skillRows, refreshRow && refreshRow.Type);
    const availableKeys = [...statGroups.keys()].filter((key) => !unavailableKeys.has(key));
    if (!availableKeys.length) return fail('no-unique-refinement-stats-for-equipment', inventory);
    const key = availableKeys[randomIndex(random, availableKeys.length)];
    const choices = statGroups.get(key) || [];
    if (!choices.length) return fail('no-unique-refinement-stats-for-equipment', inventory);
    next[index] = choices[randomIndex(random, choices.length)];
    unavailableKeys.add(key);
  }
  const paidBalanceKey = gameState.balens == null && gameState.point != null ? 'point' : 'balens';
  const boundBalanceKey = gameState.boundBalens == null && gameState.giftToken != null ? 'giftToken' : 'boundBalens';
  const nextGameState = {
    ...gameState,
    ...(payWithBound ? { [boundBalanceKey]: boundBalens - totalLockCost }
      : { [paidBalanceKey]: balens - totalLockCost }),
    blacksmithPendingRandom: { itemId: int(gear.id), randomSkill: next, slots, lock: locked, lockPos: locked },
  };
  return finish(account, inventory, {
    state: nextGameState,
    randomSkill: next,
    lockPos: locked,
    refinementMaterial: refreshItemId,
  });
}

function tryReplaceRandom(account) {
  const inventory = cloneInventory(account.gameState || {});
  const pending = account.gameState && account.gameState.blacksmithPendingRandom;
  const gear = inventory.find((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === STAGING_BAG_TYPE
    && int(item.id) === int(pending && pending.itemId));
  if (!pending || !gear || !Array.isArray(pending.randomSkill)) return fail('no-pending-refinement-roll', inventory);
  const slots = Math.max(1, Math.min(5, int(pending.slots, 3)));
  for (let index = 0; index < slots; index += 1) {
    const isLocked = Boolean(pending.lock && pending.lock[index]);
    if (!isLocked) gear[`randomSkill_${index + 1}`] = int(pending.randomSkill[index]);
    gear[`randomLock_${index + 1}`] = isLocked;
  }
  const state = { ...(account.gameState || {}) };
  delete state.blacksmithPendingRandom;
  const result = finish(account, inventory, { state, replaced: true });
  delete result.gameState.blacksmithPendingRandom;
  return result;
}

module.exports = {
  STAGING_BAG_TYPE,
  tryEnchant,
  tryMould,
  tryDisassemble,
  mouldSuccessRate,
  mouldStatAddition,
  mouldEquipmentBonuses,
  mouldGoldCost,
  tryDrillSocket,
  tryInlayGem,
  tryRemoveGem,
  tryCompose,
  tryTransform,
  tryRefreshRandom,
  tryReplaceRandom,
  randomAttributesForEquipment,
  initializeRefinementStats,
  equipmentAt,
};
