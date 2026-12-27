'use strict';

const PLAYER_BAG_TYPE = 1;
// The packaged Blacksmith moves selected gear/materials into this client-only
// staging bag before issuing forge packets. It is persisted with the character
// so reconnects and keyed bag updates keep the forge selection authoritative.
const BLACKSMITH_STAGING_BAG_TYPE = 0;
const HERO_EQUIPMENT_BAG_TYPE = 4;
const USER_STORAGE_BAG_TYPE = 7;
const RUNE_GEM_BAG_TYPE = 25;
const EQUIPPED_RUNE_GEM_BAG_TYPE = 26;
const PET_BAG_TYPE = 27;
const PET_EQUIPMENT_BAG_TYPE = 28;
const SYLPH_ARTIFACT_SLOT_START = 6;
const SYLPH_ARTIFACT_SLOT_END = 9;
const MAX_ITEM_RESOURCE = 0x7fffffff;
const { lockedSocketCount } = require('./socket-state');

// t_s_itemtemplate MasterType=2 / SonType=203 Property1 values that have
// complete local state and client update flows. Other item functions still
// depend on online systems or game modes that are not present locally.
const BAG_ITEM_RESOURCE_TYPES = new Map([
  [1, 'gold'],
  [3, 'balens'],
  [4, 'boundBalens'],
  [5, 'stamina'],
  [7, 'experience'],
  [6, 'honor'],
  [16, 'honor'],
]);

function bagItemResourceType(template) {
  if (!template || Number(template.MasterType) !== 2 || Number(template.SonType) !== 203) return null;
  return BAG_ITEM_RESOURCE_TYPES.get(Number(template.Property1)) || null;
}

function bagCapacityForType(bagType, options = {}) {
  if (bagType === BLACKSMITH_STAGING_BAG_TYPE) return Math.max(1, Math.floor(Number(options.blacksmithCapacity) || 16));
  if (bagType === PLAYER_BAG_TYPE) return Math.max(1, Math.floor(Number(options.playerBagCapacity) || 100));
  if (bagType === HERO_EQUIPMENT_BAG_TYPE) return 14;
  if (bagType === USER_STORAGE_BAG_TYPE) return Math.max(1, Math.floor(Number(options.storageCapacity) || 200));
  if (bagType === PET_BAG_TYPE) return Math.max(1, Math.floor(Number(options.petBagCapacity) || 100));
  // Classic Sylph gear uses slots 0–5; artifacts use the four slots 6–9.
  if (bagType === PET_EQUIPMENT_BAG_TYPE) return SYLPH_ARTIFACT_SLOT_END + 1;
  return 0;
}

function nextInventoryItemId(inventory) {
  return inventory.reduce((max, item) => Math.max(max, Number(item && item.id) || 0), 0) + 1;
}

function removeSocketedGemsToPlayerBag(inventory, equipment, maxStackForTemplate = () => 99, playerBagCapacity = 100) {
  const items = Array.isArray(inventory) ? inventory : [];
  const gems = [];
  for (let socket = 1; socket <= 4; socket += 1) {
    const templateId = Number(equipment && equipment[`join_${socket}`]) || 0;
    if (templateId > 0) {
      gems.push({
        templateId,
        bind: Boolean(equipment[`joinBind_${socket}`]),
        socket,
      });
    }
  }
  if (!gems.length) return { ok: true, count: 0 };

  const capacity = Math.max(1, Math.floor(Number(playerBagCapacity) || 100));
  const occupied = new Set(items
    .filter((item) => Number(item && item.bagType) === PLAYER_BAG_TYPE)
    .map((item) => Number(item && item.pos)));
  const existingStacks = new Map();
  for (const item of items) {
    if (Number(item && item.bagType) !== PLAYER_BAG_TYPE
      || (Number(item && item.objectId) || 0) !== 0) continue;
    const key = `${Number(item.templateId)}:${Boolean(item.bind)}`;
    const list = existingStacks.get(key) || [];
    list.push(item);
    existingStacks.set(key, list);
  }

  const stackChanges = [];
  const plannedAdds = new Map();
  const newItems = [];
  let nextId = nextInventoryItemId(items);
  for (const gem of gems) {
    let remaining = 1;
    const maxStack = Math.max(1, Math.floor(Number(maxStackForTemplate(gem.templateId)) || 99));
    const key = `${gem.templateId}:${gem.bind}`;
    const stacks = existingStacks.get(key) || [];
    for (const stack of stacks) {
      const current = Math.max(0, Math.floor(Number(stack.count) || 0))
        + (plannedAdds.get(stack) || 0);
      const amount = Math.min(remaining, Math.max(0, maxStack - current));
      if (amount > 0) {
        stackChanges.push({ item: stack, amount });
        plannedAdds.set(stack, (plannedAdds.get(stack) || 0) + amount);
        remaining -= amount;
      }
      if (remaining <= 0) break;
    }
    while (remaining > 0) {
      let position = -1;
      for (let candidate = 0; candidate < capacity; candidate += 1) {
        if (!occupied.has(candidate)) {
          position = candidate;
          occupied.add(candidate);
          break;
        }
      }
      if (position < 0) return { ok: false, reason: 'destination-full', count: gems.length };
      const amount = Math.min(remaining, maxStack);
      const created = {
        id: nextId++,
        templateId: gem.templateId,
        count: amount,
        bagType: PLAYER_BAG_TYPE,
        objectId: 0,
        pos: position,
        bind: gem.bind,
      };
      newItems.push(created);
      const newStackList = existingStacks.get(key) || [];
      newStackList.push(created);
      existingStacks.set(key, newStackList);
      plannedAdds.set(created, amount);
      remaining -= amount;
    }
  }

  for (const change of stackChanges) change.item.count = Number(change.item.count) + change.amount;
  items.push(...newItems);
  for (const gem of gems) {
    equipment[`join_${gem.socket}`] = 0;
    equipment[`joinBind_${gem.socket}`] = false;
  }
  return { ok: true, count: gems.length };
}

function normalizeInventoryPositions(inventory) {
  const occupied = new Map();
  const nextPositions = new Map();
  return inventory.map((entry) => {
    const item = { ...(entry || {}) };
    const parsedBagType = Number(item.bagType);
    const bagType = Number.isInteger(parsedBagType) ? parsedBagType : PLAYER_BAG_TYPE;
    const objectId = Number(item.objectId) || 0;
    const scope = `${bagType}_${objectId}`;
    const scopeOccupied = occupied.get(scope) || new Set();
    let nextPosition = nextPositions.get(scope) || 0;
    let position = Number(item.pos);
    if (!Number.isInteger(position) || position < 0 || scopeOccupied.has(position)) {
      while (scopeOccupied.has(nextPosition)) nextPosition += 1;
      position = nextPosition;
    }
    scopeOccupied.add(position);
    occupied.set(scope, scopeOccupied);
    nextPositions.set(scope, Math.max(nextPosition, position + 1));
    item.pos = position;
    return item;
  });
}

function findScopedItem(items, bagType, objectId, position, allowAnyObject = false) {
  return items.findIndex((item) => (Number(item.bagType ?? PLAYER_BAG_TYPE)) === bagType
    && Number(item.pos) === position
    && (allowAnyObject || (Number(item.objectId) || 0) === objectId));
}

function equipmentPositionsForTemplate(template) {
  if (!template || Number(template.MasterType) !== 1) return [];
  return ({
    101: [0], // weapon
    103: [1], // headdress
    104: [2], // clothes
    106: [3], // necklace
    107: [4, 5], // rings
    108: [6, 7], // trinkets
    109: [8], // wing
    110: [9], // fashion headdress
    112: [10], // fashion clothes
    111: [11], // fashion weapon
    117: [12], // heraldry
    118: [13], // relic
    1301: [14], // Honor insignia
    1302: [14], // Honor insignia
  })[Number(template.SonType)] || [];
}

function isEquipmentAllowed(template, { job, sex, grade }) {
  if (!template || Number(template.MasterType) !== 1) return false;
  const jobs = Array.isArray(template.Job) ? template.Job.map(Number) : [];
  if (jobs.length && !jobs.includes(0) && !jobs.includes(Number(job))) return false;
  const templateSex = Number(template.Sexs);
  if (Number.isInteger(templateSex) && templateSex !== 2
    && Number.isInteger(Number(sex)) && templateSex !== Number(sex)) return false;
  const neededGrade = Number(template.NeedGrades) || 0;
  if (neededGrade > Number(grade)) return false;
  return equipmentPositionsForTemplate(template).length > 0;
}

function isClassicSylphEquipment(template) {
  return Boolean(template && Number(template.MasterType) === 5
    && Number(template.Profile) >= 1
    && [501, 502, 503, 504, 505, 506].includes(Number(template.SonType)));
}

function isSylphEquipment(template) {
  if (!template || Number(template.Profile) < 1) return false;
  const masterType = Number(template.MasterType);
  const sonType = Number(template.SonType);
  const isClassicGear = isClassicSylphEquipment(template);
  const isArtifact = masterType === 1 && sonType === 120;
  return isClassicGear || isArtifact;
}

function sylphEquipmentSlot(template) {
  if (!isSylphEquipment(template) || Number(template.MasterType) !== 5) return -1;
  return Number(template.SonType) - 501;
}

function isSylphEquipmentPositionAllowed(template, position) {
  if (!isSylphEquipment(template)) return false;
  const slot = Number(position);
  if (Number(template.MasterType) === 1 && Number(template.SonType) === 120) {
    return slot >= SYLPH_ARTIFACT_SLOT_START && slot <= SYLPH_ARTIFACT_SLOT_END;
  }
  return sylphEquipmentSlot(template) === slot;
}

function isSylphEquipmentAllowed(template, petTemplate) {
  if (!isSylphEquipment(template) || !petTemplate) return false;
  const jobs = Array.isArray(template.Job) ? template.Job.map(Number) : [];
  return !jobs.length || jobs.includes(0) || jobs.includes(Number(petTemplate.PetType));
}

function movePlayerBagItem(inventory, request, maxStackForTemplate = () => 99, options = {}) {
  const items = normalizeInventoryPositions(Array.isArray(inventory) ? inventory : []);
  const beginPos = Number(request && request.beginPos);
  const endPos = Number(request && request.endPos);
  const beginBagType = Number(request && request.beginBagType);
  const endBagType = Number(request && request.endBagType);
  const defaultPetId = Math.max(0, Math.floor(Number(options.defaultPetId) || 0));
  const requestedBeginObjId = Number(request && request.beginObjId) || 0;
  const requestedEndObjId = Number(request && request.endObjId) || 0;
  const heroId = Number(options.heroId) || 0;
  const equipmentOwnersAtPosition = (position) => [...new Set(items
    .filter((entry) => Number(entry && entry.bagType) === PET_EQUIPMENT_BAG_TYPE
      && Number(entry && entry.pos) === position)
    .map((entry) => Number(entry && entry.objectId) || 0)
    .filter((petId) => petId > 0))];
  const inferEquippedOwner = (position) => {
    const owners = equipmentOwnersAtPosition(position);
    if (owners.includes(defaultPetId)) return defaultPetId;
    return owners.length === 1 ? owners[0] : 0;
  };
  // Some client move paths omit the equipment owner. Recover the source owner
  // from the equipped slot when possible. When equipping without a target, the
  // active Sylph is preferred; if incompatible, use the sole owned Sylph whose
  // release template accepts the item. Explicit equipment-bag owners win.
  const beginObjId = beginBagType === PET_EQUIPMENT_BAG_TYPE && !requestedBeginObjId
    ? inferEquippedOwner(beginPos) : requestedBeginObjId;
  let endObjId = requestedEndObjId;
  // The bundled ItemReqMsg omits the hero equipment owner on ordinary equip
  // clicks. Resolve that empty owner to this character's hero ID.
  if (endBagType === HERO_EQUIPMENT_BAG_TYPE && !endObjId) endObjId = heroId;
  const supportedBagTypes = [BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, HERO_EQUIPMENT_BAG_TYPE,
    USER_STORAGE_BAG_TYPE, PET_BAG_TYPE, PET_EQUIPMENT_BAG_TYPE];
  if (!supportedBagTypes.includes(beginBagType) || !supportedBagTypes.includes(endBagType)) {
    return { ok: false, reason: 'unsupported-bag-type', inventory: items };
  }
  if (!Number.isInteger(beginPos) || beginPos < 0 || !Number.isInteger(endPos) || endPos < 0) {
    return { ok: false, reason: 'invalid-position', inventory: items };
  }

  if (endBagType === 4 && (!heroId || endObjId !== heroId)) {
    return { ok: false, reason: 'invalid-hero', inventory: items };
  }
  if ([BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE].includes(endBagType) && endObjId !== 0) {
    return { ok: false, reason: 'invalid-bag-owner', inventory: items };
  }
  if ([BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE].includes(beginBagType)
    && request.beginObjId != null && Number(request.beginObjId) !== 0) {
    return { ok: false, reason: 'invalid-bag-owner', inventory: items };
  }
  if ((beginBagType === PET_BAG_TYPE && beginObjId !== 0)
    || (endBagType === PET_BAG_TYPE && endObjId !== 0)) {
    return { ok: false, reason: 'invalid-bag-owner', inventory: items };
  }
  if (beginBagType === PET_EQUIPMENT_BAG_TYPE
    && (!beginObjId || (options.petExists && !options.petExists(beginObjId)))) {
    return { ok: false, reason: 'invalid-pet', inventory: items };
  }
  if ([BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE,
    PET_BAG_TYPE, PET_EQUIPMENT_BAG_TYPE].includes(endBagType)) {
    const capacity = bagCapacityForType(endBagType, options);
    if (endPos >= capacity) return { ok: false, reason: 'destination-out-of-range', inventory: items };
  }
  if ([BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE,
    PET_BAG_TYPE, PET_EQUIPMENT_BAG_TYPE].includes(beginBagType)
    && beginPos >= bagCapacityForType(beginBagType, options)) {
    return { ok: false, reason: 'source-out-of-range', inventory: items };
  }

  const lookupObjectId = beginBagType === HERO_EQUIPMENT_BAG_TYPE && beginObjId === 0 ? heroId : beginObjId;
  const sourceIndex = findScopedItem(items, beginBagType, lookupObjectId, beginPos,
    !request.beginObjId && beginBagType === PLAYER_BAG_TYPE);
  if (sourceIndex < 0) return { ok: false, reason: 'source-not-found', inventory: items };
  const source = items[sourceIndex];
  const sourceTemplate = options.templateFor && options.templateFor(Number(source.templateId));
  if (endBagType === PET_EQUIPMENT_BAG_TYPE && !endObjId) {
    if (beginBagType === PET_EQUIPMENT_BAG_TYPE) {
      endObjId = beginObjId;
    } else {
      const petIds = [...new Set((Array.isArray(options.petIds) ? options.petIds : [])
        .map((petId) => Math.max(0, Math.floor(Number(petId) || 0)))
        .filter((petId) => petId > 0))];
      const compatiblePetIds = petIds.filter((petId) => {
        const petTemplate = options.petTemplateForPet
          ? options.petTemplateForPet(petId) : null;
        return isSylphEquipmentAllowed(sourceTemplate, petTemplate);
      });
      if (compatiblePetIds.includes(defaultPetId)) {
        endObjId = defaultPetId;
      } else if (compatiblePetIds.length === 1) {
        endObjId = compatiblePetIds[0];
      } else if (compatiblePetIds.length > 1) {
        return { ok: false, reason: 'ambiguous-pet-owner', inventory: items };
      } else {
        endObjId = defaultPetId;
      }
    }
  }
  if (endBagType === PET_EQUIPMENT_BAG_TYPE
    && (!endObjId || (options.petExists && !options.petExists(endObjId)))) {
    return { ok: false, reason: 'invalid-pet', inventory: items };
  }
  const sourceCount = Math.max(0, Math.floor(Number(source.count) || 0));
  const requestedCount = Math.floor(Number(request.count) || sourceCount);
  let moveCount = Math.min(sourceCount, requestedCount);
  if (moveCount <= 0) return { ok: false, reason: 'empty-stack', inventory: items };
  // The client uses a count of 1 for its temporary-slot "move back" action,
  // even when a material stack was placed there. Returning the selected slot
  // must clear the whole stack; equipped gear is a single item and follows
  // its separate origin-slot restoration path below.
  if (beginBagType === BLACKSMITH_STAGING_BAG_TYPE && endBagType === PLAYER_BAG_TYPE
    && Number(source.forgeOriginBagType) !== HERO_EQUIPMENT_BAG_TYPE) {
    moveCount = sourceCount;
  }
  if (beginBagType === 4 && (Number(source.objectId) || 0) !== heroId) {
    return { ok: false, reason: 'invalid-hero', inventory: items };
  }
  if ([BLACKSMITH_STAGING_BAG_TYPE, USER_STORAGE_BAG_TYPE, PET_BAG_TYPE].includes(beginBagType)
    && (Number(source.objectId) || 0) !== 0) {
    return { ok: false, reason: 'invalid-bag-owner', inventory: items };
  }

  // The classic Sylph equipment screen only displays items stored in the
  // shared Sylph bag (27). Pet affinity is checked when a piece is equipped
  // into a specific Sylph's equipment bag (28), not while it is in storage.
  if ((beginBagType === PET_BAG_TYPE || endBagType === PET_BAG_TYPE)
    && beginBagType !== PET_EQUIPMENT_BAG_TYPE && endBagType !== PET_EQUIPMENT_BAG_TYPE) {
    const sourceIsClassicGear = isClassicSylphEquipment(sourceTemplate);
    if (!sourceIsClassicGear || sourceCount !== 1 || moveCount !== 1) {
      return { ok: false, reason: 'invalid-sylph-storage-item', inventory: items };
    }
    const targetIndex = findScopedItem(items, endBagType, endObjId, endPos);
    if (targetIndex >= 0 && targetIndex !== sourceIndex) {
      const target = items[targetIndex];
      const targetTemplate = options.templateFor && options.templateFor(Number(target.templateId));
      if (!isClassicSylphEquipment(targetTemplate)) {
        return { ok: false, reason: 'invalid-sylph-storage-swap', inventory: items };
      }
      target.bagType = beginBagType;
      target.objectId = beginObjId;
      target.pos = beginPos;
    }
    source.bagType = endBagType;
    source.objectId = endObjId;
    source.pos = endPos;
    return { ok: true, changed: true, inventory: items, equipmentChanged: false };
  }

  if (beginBagType === PET_EQUIPMENT_BAG_TYPE || endBagType === PET_EQUIPMENT_BAG_TYPE
    || beginBagType === PET_BAG_TYPE || endBagType === PET_BAG_TYPE) {
    const petId = endBagType === PET_EQUIPMENT_BAG_TYPE ? endObjId
      : beginBagType === PET_EQUIPMENT_BAG_TYPE ? beginObjId : 0;
    const petTemplate = petId && options.petTemplateForPet
      ? options.petTemplateForPet(petId) : null;
    const sourceIsPetGear = isSylphEquipment(sourceTemplate);
    const sourceOwnerValid = beginBagType !== PET_EQUIPMENT_BAG_TYPE
      || ((Number(source.objectId) || 0) === petId && Boolean(petTemplate));
    if (!sourceIsPetGear || !sourceOwnerValid
      || ((beginBagType === PET_EQUIPMENT_BAG_TYPE || endBagType === PET_EQUIPMENT_BAG_TYPE)
        && (!petTemplate || !isSylphEquipmentAllowed(sourceTemplate, petTemplate)))
      || sourceCount !== 1 || moveCount !== 1) {
      return { ok: false, reason: 'invalid-sylph-equipment', inventory: items };
    }
    if (endBagType === PET_EQUIPMENT_BAG_TYPE
      && !isSylphEquipmentPositionAllowed(sourceTemplate, endPos)) {
      return { ok: false, reason: 'wrong-sylph-equipment-slot', inventory: items };
    }
    if (beginBagType === PET_EQUIPMENT_BAG_TYPE
      && !isSylphEquipmentPositionAllowed(sourceTemplate, beginPos)) {
      return { ok: false, reason: 'wrong-sylph-equipment-slot', inventory: items };
    }
    const targetIndex = findScopedItem(items, endBagType, endObjId, endPos);
    if (targetIndex >= 0 && targetIndex !== sourceIndex) {
      const target = items[targetIndex];
      const targetTemplate = options.templateFor && options.templateFor(Number(target.templateId));
      if (!isSylphEquipment(targetTemplate)
        || (petTemplate && !isSylphEquipmentAllowed(targetTemplate, petTemplate))
        || (beginBagType === PET_EQUIPMENT_BAG_TYPE
          && !isSylphEquipmentPositionAllowed(targetTemplate, beginPos))
        || (endBagType === PET_EQUIPMENT_BAG_TYPE
          && !isSylphEquipmentPositionAllowed(targetTemplate, endPos))) {
        return { ok: false, reason: 'invalid-sylph-equipment-swap', inventory: items };
      }
      target.bagType = beginBagType;
      target.objectId = beginObjId;
      target.pos = beginPos;
    }
    source.bagType = endBagType;
    source.objectId = endObjId;
    source.pos = endPos;
    return {
      ok: true,
      changed: true,
      inventory: items,
      equipmentChanged: true,
      petEquipmentChanged: true,
      petId,
    };
  }
  if (beginBagType === 1 && endBagType === 4) {
    if (sourceCount !== 1 || moveCount !== 1) {
      return { ok: false, reason: 'equipment-stack-invalid', inventory: items };
    }
    if (!isEquipmentAllowed(sourceTemplate, options)) {
      return { ok: false, reason: 'equipment-requirements-not-met', inventory: items };
    }
    const validPositions = equipmentPositionsForTemplate(sourceTemplate);
    if (!validPositions.includes(endPos)) {
      return { ok: false, reason: 'wrong-equipment-slot', inventory: items };
    }
    const targetIndex = findScopedItem(items, 4, heroId, endPos);
    if (targetIndex >= 0) {
      const target = items[targetIndex];
      const targetTemplate = options.templateFor && options.templateFor(Number(target.templateId));
      if (!isEquipmentAllowed(targetTemplate, options)
        || !equipmentPositionsForTemplate(targetTemplate).includes(endPos)) {
        return { ok: false, reason: 'invalid-equipment-swap', inventory: items };
      }
      const targetBagPosition = beginPos;
      source.bagType = 4;
      source.objectId = heroId;
      source.pos = endPos;
      target.bagType = 1;
      target.objectId = 0;
      target.pos = targetBagPosition;
    } else {
      source.bagType = 4;
      source.objectId = heroId;
      source.pos = endPos;
    }
    return { ok: true, changed: true, inventory: items, equipmentChanged: true };
  }

  if (beginBagType === 4 && endBagType === 1) {
    if (moveCount !== sourceCount) {
      return { ok: false, reason: 'partial-equipment-move', inventory: items };
    }
    const playerBagCapacity = bagCapacityForType(PLAYER_BAG_TYPE, options);
    const gemReturn = removeSocketedGemsToPlayerBag(
      items, source, maxStackForTemplate, playerBagCapacity,
    );
    if (!gemReturn.ok) return { ok: false, reason: gemReturn.reason, inventory: items };
    const targetIndex = findScopedItem(items, 1, endObjId, endPos, true);
    if (targetIndex >= 0 && targetIndex !== sourceIndex) {
      const target = items[targetIndex];
      const targetTemplate = options.templateFor && options.templateFor(Number(target.templateId));
      if (isEquipmentAllowed(targetTemplate, options)
        && equipmentPositionsForTemplate(targetTemplate).includes(beginPos)) {
        target.bagType = 4;
        target.objectId = heroId;
        target.pos = beginPos;
        source.bagType = 1;
        source.objectId = 0;
        source.pos = endPos;
        return {
          ok: true,
          changed: true,
          inventory: items,
          equipmentChanged: true,
          removedSocketedGems: gemReturn.count,
        };
      }
    }

    // Some client releases select a destination slot that appears empty but
    // already contains a server-side hidden item. Preserve it and put
    // unequipped gear in the first free player-bag slot instead.
    const occupiedPlayerBagPositions = new Set(items
      .filter((item) => Number(item && item.bagType) === PLAYER_BAG_TYPE)
      .map((item) => Number(item && item.pos)));
    let destinationPos = endPos;
    if (occupiedPlayerBagPositions.has(destinationPos)) {
      destinationPos = -1;
      for (let position = 0; position < playerBagCapacity; position += 1) {
        if (!occupiedPlayerBagPositions.has(position)) {
          destinationPos = position;
          break;
        }
      }
    }
    if (destinationPos < 0 || destinationPos >= playerBagCapacity) {
      return { ok: false, reason: 'destination-full', inventory: items };
    }
    source.bagType = 1;
    source.objectId = 0;
    source.pos = destinationPos;
    return {
      ok: true,
      changed: true,
      inventory: items,
      equipmentChanged: true,
      resolvedEndPos: destinationPos,
      removedSocketedGems: gemReturn.count,
    };
  }

  if (beginBagType === HERO_EQUIPMENT_BAG_TYPE && endBagType === BLACKSMITH_STAGING_BAG_TYPE) {
    if (moveCount !== 1 || sourceCount !== 1 || !isEquipmentAllowed(sourceTemplate, options)
      || !equipmentPositionsForTemplate(sourceTemplate).includes(beginPos)) {
      return { ok: false, reason: 'only-equipped-gear-can-enter-blacksmith', inventory: items };
    }
    if (findScopedItem(items, BLACKSMITH_STAGING_BAG_TYPE, 0, endPos) >= 0) {
      return { ok: false, reason: 'blacksmith-slot-occupied', inventory: items };
    }
    source.forgeOriginBagType = HERO_EQUIPMENT_BAG_TYPE;
    source.forgeOriginObjectId = heroId;
    source.forgeOriginPos = beginPos;
    source.bagType = BLACKSMITH_STAGING_BAG_TYPE;
    source.objectId = 0;
    source.pos = endPos;
    return { ok: true, changed: true, inventory: items, equipmentChanged: true };
  }

  if (beginBagType === BLACKSMITH_STAGING_BAG_TYPE && endBagType === PLAYER_BAG_TYPE
    && Number(source.forgeOriginBagType) === HERO_EQUIPMENT_BAG_TYPE) {
    const restoreObjectId = Number(source.forgeOriginObjectId) || heroId;
    const restorePos = Number.isInteger(Number(source.forgeOriginPos)) ? Number(source.forgeOriginPos) : -1;
    if (!heroId || restoreObjectId !== heroId || restorePos < 0
      || findScopedItem(items, HERO_EQUIPMENT_BAG_TYPE, heroId, restorePos) >= 0) {
      return { ok: false, reason: 'equipped-slot-no-longer-available', inventory: items };
    }
    source.bagType = HERO_EQUIPMENT_BAG_TYPE;
    source.objectId = heroId;
    source.pos = restorePos;
    delete source.forgeOriginBagType;
    delete source.forgeOriginObjectId;
    delete source.forgeOriginPos;
    return { ok: true, changed: true, inventory: items, equipmentChanged: true };
  }

  if (beginBagType === 4 && endBagType === 4) {
    if (beginPos === endPos) return { ok: true, changed: false, inventory: items };
    if (!isEquipmentAllowed(sourceTemplate, options)
      || !equipmentPositionsForTemplate(sourceTemplate).includes(beginPos)
      || !equipmentPositionsForTemplate(sourceTemplate).includes(endPos)) {
      return { ok: false, reason: 'wrong-equipment-slot', inventory: items };
    }
    const targetIndex = findScopedItem(items, 4, heroId, endPos);
    if (targetIndex >= 0) {
      const targetTemplate = options.templateFor && options.templateFor(Number(items[targetIndex].templateId));
      if (!isEquipmentAllowed(targetTemplate, options)
        || !equipmentPositionsForTemplate(targetTemplate).includes(beginPos)) {
        return { ok: false, reason: 'invalid-equipment-swap', inventory: items };
      }
      items[targetIndex].pos = beginPos;
    }
    source.pos = endPos;
    return { ok: true, changed: true, inventory: items, equipmentChanged: true };
  }

  // Forge staging only exchanges with the player bag. It cannot be used as a
  // shortcut into storage, and the warehouse still requires equipment to be
  // unequipped first.
  const isForgeTransfer = beginBagType === BLACKSMITH_STAGING_BAG_TYPE || endBagType === BLACKSMITH_STAGING_BAG_TYPE;
  if ((isForgeTransfer && ![beginBagType, endBagType].every((type) => (
    [BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE].includes(type)
  ))) || (!isForgeTransfer && ![PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE].includes(beginBagType))
    || (!isForgeTransfer && ![PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE].includes(endBagType))) {
    return { ok: false, reason: 'unsupported-bag-transfer', inventory: items };
  }

  // The client uses a one-item count for its temporary-slot return action,
  // even when the staged entry is a stack. Returning that entry must clear
  // the temporary slot and restore the full stack to the player bag.
  if (endBagType === BLACKSMITH_STAGING_BAG_TYPE && moveCount !== sourceCount) {
    return { ok: false, reason: 'partial-forge-staging-move', inventory: items };
  }

  // Position numbers are local to each bag. Moving slot 0 to slot 0 in a
  // different bag is a real transfer, not a no-op.
  if (beginBagType === endBagType && beginObjId === endObjId && beginPos === endPos) {
    return { ok: true, changed: false, inventory: items };
  }

  let destinationPos = endPos;
  let targetIndex = findScopedItem(items, endBagType, endObjId, destinationPos,
    !request.endObjId && endBagType === 1);
  if (beginBagType === BLACKSMITH_STAGING_BAG_TYPE && endBagType === PLAYER_BAG_TYPE
    && Number(source.forgeOriginBagType) !== HERO_EQUIPMENT_BAG_TYPE && targetIndex >= 0) {
    const target = items[targetIndex];
    const stackLimit = Math.max(1, Math.floor(Number(maxStackForTemplate(Number(source.templateId))) || 99));
    const targetCount = Math.max(0, Math.floor(Number(target.count) || 0));
    const canMergeAtRequestedPosition = Number(target.templateId) === Number(source.templateId)
      && Boolean(target.bind) === Boolean(source.bind)
      && targetCount + moveCount <= stackLimit;
    if (!canMergeAtRequestedPosition) {
      const compatibleStack = items
        .filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
          && (Number(item.objectId) || 0) === 0
          && Number(item.templateId) === Number(source.templateId)
          && Boolean(item.bind) === Boolean(source.bind)
          && Math.max(0, Math.floor(Number(item.count) || 0)) + moveCount <= stackLimit)
        .sort((a, b) => Number(a.pos) - Number(b.pos))[0];
      if (compatibleStack) {
        destinationPos = Number(compatibleStack.pos);
        targetIndex = items.indexOf(compatibleStack);
      } else {
        const occupied = new Set(items.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
          && (Number(item.objectId) || 0) === 0).map((item) => Number(item.pos)));
        destinationPos = -1;
        for (let pos = 0; pos < bagCapacityForType(PLAYER_BAG_TYPE, options); pos += 1) {
          if (!occupied.has(pos)) {
            destinationPos = pos;
            break;
          }
        }
        if (destinationPos < 0) return { ok: false, reason: 'destination-full', inventory: items };
        targetIndex = -1;
      }
    }
  }

  if (targetIndex < 0) {
    if (moveCount === sourceCount) {
      source.bagType = endBagType;
      source.objectId = endObjId;
      source.pos = destinationPos;
    } else {
      const nextItemId = nextInventoryItemId(items);
      items.push({
        ...source,
        id: nextItemId,
        bagType: endBagType,
        objectId: endObjId,
        pos: destinationPos,
        count: moveCount,
      });
      source.count = sourceCount - moveCount;
    }
    return { ok: true, changed: true, inventory: items };
  }

  const target = items[targetIndex];
  const sourceTemplateId = Number(source.templateId);
  const targetTemplateId = Number(target.templateId);
  if (sourceIndex === targetIndex) return { ok: true, changed: false, inventory: items };
  if (sourceTemplateId === targetTemplateId
    && Boolean(source.bind) === Boolean(target.bind)) {
    const stackLimit = Math.max(1, Math.floor(Number(maxStackForTemplate(sourceTemplateId)) || 99));
    const targetCount = Math.max(0, Math.floor(Number(target.count) || 0));
    const transferCount = Math.min(moveCount, Math.max(0, stackLimit - targetCount));
    if (transferCount <= 0) return { ok: false, reason: 'stack-full', inventory: items };
    target.count = targetCount + transferCount;
    source.count = sourceCount - transferCount;
    if (source.count <= 0) items.splice(sourceIndex, 1);
    return { ok: true, changed: true, inventory: items };
  }

  if (moveCount !== sourceCount) {
    return { ok: false, reason: 'partial-swap-not-supported', inventory: items };
  }
  const sourcePosition = source.pos;
  const sourceBagType = Number(source.bagType ?? PLAYER_BAG_TYPE);
  const sourceObjectId = Number(source.objectId) || 0;
  source.pos = target.pos;
  source.bagType = target.bagType;
  source.objectId = Number(target.objectId) || 0;
  target.pos = sourcePosition;
  target.bagType = sourceBagType;
  target.objectId = sourceObjectId;
  return { ok: true, changed: true, inventory: items };
}

function moveBatchPlayerBagItems(inventory, request, maxStackForTemplate = () => 99, options = {}) {
  const original = normalizeInventoryPositions(Array.isArray(inventory) ? inventory : []);
  const beginBagType = Number(request && request.beginBagType);
  const endBagType = Number(request && request.endBagType);
  const moves = request && request.moveItemInfos;
  const supportedBatchTypes = [BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, HERO_EQUIPMENT_BAG_TYPE, USER_STORAGE_BAG_TYPE];
  const isForgeBatch = beginBagType === BLACKSMITH_STAGING_BAG_TYPE || endBagType === BLACKSMITH_STAGING_BAG_TYPE;
  if (!supportedBatchTypes.includes(beginBagType) || !supportedBatchTypes.includes(endBagType)
    || beginBagType === endBagType
    || (isForgeBatch && ![beginBagType, endBagType].every((type) => (
      [BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE].includes(type)
    )) && !(beginBagType === HERO_EQUIPMENT_BAG_TYPE && endBagType === BLACKSMITH_STAGING_BAG_TYPE))
    || (!isForgeBatch && (!([PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE].includes(beginBagType)
      && [PLAYER_BAG_TYPE, USER_STORAGE_BAG_TYPE].includes(endBagType))))) {
    return { ok: false, reason: 'unsupported-bag-transfer', inventory: original };
  }
  if (!Array.isArray(moves) || moves.length === 0 || moves.length > 200) {
    return { ok: false, reason: 'invalid-batch', inventory: original };
  }

  const sourceCapacity = bagCapacityForType(beginBagType, options);
  const destinationCapacity = bagCapacityForType(endBagType, options);
  const working = original.map((item) => ({ ...item }));
  const seenPositions = new Set();
  let nextItemId = nextInventoryItemId(working);
  let movedCount = 0;
  let equipmentChanged = false;

  for (const move of moves) {
    const pos = Number(move && move.pos);
    if (!Number.isInteger(pos) || pos < 0 || pos >= sourceCapacity || seenPositions.has(pos)) {
      return { ok: false, reason: 'invalid-position', inventory: original };
    }
    seenPositions.add(pos);
    const sourceObjectId = beginBagType === HERO_EQUIPMENT_BAG_TYPE ? Math.max(0, Number(options.heroId) || 0) : 0;
    const sourceIndex = findScopedItem(working, beginBagType, sourceObjectId, pos);
    if (sourceIndex < 0) return { ok: false, reason: 'source-not-found', inventory: original };
    const source = working[sourceIndex];
    const sourceCount = Math.max(0, Math.floor(Number(source.count) || 0));
    const requestedCount = Math.floor(Number(move.count) || sourceCount);
    if (requestedCount <= 0 || requestedCount > sourceCount) {
      return { ok: false, reason: 'invalid-count', inventory: original };
    }

    if (beginBagType === HERO_EQUIPMENT_BAG_TYPE && endBagType === BLACKSMITH_STAGING_BAG_TYPE) {
      const template = options.templateFor && options.templateFor(Number(source.templateId));
      const heroId = Math.max(0, Number(options.heroId) || 0);
      const equipSlots = equipmentPositionsForTemplate(template);
      if (!heroId || sourceObjectId !== heroId || sourceCount !== 1 || requestedCount !== 1
        || !isEquipmentAllowed(template, options) || !equipSlots.includes(pos)) {
        return { ok: false, reason: 'only-equipped-gear-can-enter-blacksmith', inventory: original };
      }
      const occupied = new Set(working.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === endBagType
        && Number(item.objectId || 0) === 0).map((item) => Number(item.pos)));
      let destination = 0;
      while (occupied.has(destination) && destination < destinationCapacity) destination += 1;
      if (destination >= destinationCapacity) return { ok: false, reason: 'destination-full', inventory: original };
      source.forgeOriginBagType = HERO_EQUIPMENT_BAG_TYPE;
      source.forgeOriginObjectId = heroId;
      source.forgeOriginPos = pos;
      source.bagType = BLACKSMITH_STAGING_BAG_TYPE;
      source.objectId = 0;
      source.pos = destination;
      movedCount += requestedCount;
      equipmentChanged = true;
      continue;
    }

    if (beginBagType === BLACKSMITH_STAGING_BAG_TYPE && endBagType === PLAYER_BAG_TYPE
      && Number(source.forgeOriginBagType) === HERO_EQUIPMENT_BAG_TYPE) {
      const heroId = Math.max(0, Number(options.heroId) || 0);
      const restoreObjectId = Number(source.forgeOriginObjectId) || 0;
      const restorePosNumber = Number(source.forgeOriginPos);
      const restorePos = Number.isInteger(restorePosNumber) ? restorePosNumber : -1;
      if (!heroId || restoreObjectId !== heroId || restorePos < 0 || requestedCount !== sourceCount
        || findScopedItem(working, HERO_EQUIPMENT_BAG_TYPE, heroId, restorePos) >= 0) {
        return { ok: false, reason: 'equipped-slot-no-longer-available', inventory: original };
      }
      source.bagType = HERO_EQUIPMENT_BAG_TYPE;
      source.objectId = heroId;
      source.pos = restorePos;
      delete source.forgeOriginBagType;
      delete source.forgeOriginObjectId;
      delete source.forgeOriginPos;
      movedCount += requestedCount;
      equipmentChanged = true;
      continue;
    }

    const returnCount = beginBagType === BLACKSMITH_STAGING_BAG_TYPE && endBagType === PLAYER_BAG_TYPE
      ? sourceCount : requestedCount;
    let remaining = returnCount;
    const maxStack = Math.max(1, Math.floor(Number(maxStackForTemplate(Number(source.templateId))) || 99));
    const matchingStacks = working
      .filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === endBagType
        && (Number(item.objectId) || 0) === 0
        && Number(item.templateId) === Number(source.templateId)
        && Boolean(item.bind) === Boolean(source.bind)
        && Math.max(0, Math.floor(Number(item.count) || 0)) < maxStack)
      .sort((a, b) => Number(a.pos) - Number(b.pos));

    for (const target of matchingStacks) {
      if (remaining <= 0) break;
      const targetCount = Math.max(0, Math.floor(Number(target.count) || 0));
      const transfer = Math.min(remaining, maxStack - targetCount);
      target.count = targetCount + transfer;
      remaining -= transfer;
    }

    const occupied = new Set(working
      .filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === endBagType
        && (Number(item.objectId) || 0) === 0)
      .map((item) => Number(item.pos)));
    for (let posInDestination = 0; remaining > 0 && posInDestination < destinationCapacity; posInDestination += 1) {
      if (occupied.has(posInDestination)) continue;
      const transfer = Math.min(remaining, maxStack);
      working.push({
        ...source,
        id: nextItemId,
        bagType: endBagType,
        objectId: 0,
        pos: posInDestination,
        count: transfer,
      });
      nextItemId += 1;
      occupied.add(posInDestination);
      remaining -= transfer;
    }

    if (remaining > 0) return { ok: false, reason: 'destination-full', inventory: original };
    source.count = sourceCount - returnCount;
    if (source.count === 0) working.splice(working.indexOf(source), 1);
    movedCount += returnCount;
  }

  return { ok: true, changed: movedCount > 0, inventory: working, movedCount, movedItems: moves.length, equipmentChanged };
}

function arrangeInventoryItems(inventory, request, options = {}) {
  const items = normalizeInventoryPositions(Array.isArray(inventory) ? inventory : []);
  const bagType = Math.floor(Number(request && request.bagType) || 0);
  const capacity = bagCapacityForType(bagType, options);
  if (!capacity) return { ok: false, reason: 'unsupported-bag-type', inventory: items };

  const moves = request && request.arrangeInfo;
  const bagItems = items.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === bagType
    && (Number(item.objectId) || 0) === 0);
  if (!Array.isArray(moves) || bagItems.length > capacity
    || moves.length > capacity
    || (bagItems.length > 0 && moves.length === 0)) {
    return { ok: false, reason: 'invalid-arrange-count', inventory: items };
  }

  const byPosition = new Map(bagItems.map((item) => [Number(item.pos), item]));
  const oldPositions = new Set();
  const newPositions = new Set();
  const plan = [];
  const ignoredStalePositions = [];
  const staleTargetPositions = [];
  for (const entry of moves) {
    const oldplace = Number(entry && entry.oldplace);
    const newplace = Number(entry && entry.newplace);
    if (!Number.isInteger(oldplace) || !Number.isInteger(newplace)
      || oldplace < 0 || oldplace >= capacity || newplace < 0 || newplace >= capacity
      || oldPositions.has(oldplace) || newPositions.has(newplace)) {
      return { ok: false, reason: 'invalid-arrange-position', inventory: items };
    }
    oldPositions.add(oldplace);
    newPositions.add(newplace);
    const item = byPosition.get(oldplace);
    // A full bag snapshot can arrive while the client still holds the prior
    // item list. Ignore sort entries for positions that have since been sold
    // or removed; the live items are still planned below and the response
    // snapshot reconciles the client without rejecting the whole sort.
    if (!item) {
      ignoredStalePositions.push(oldplace);
      staleTargetPositions.push(newplace);
      continue;
    }
    plan.push({ item, newplace });
  }

  // The client assigns compact target positions from its own item list. If
  // that list still contains a sold item, close the corresponding target gap
  // so the surviving items still finish in a compact sorted order.
  if (staleTargetPositions.length) {
    for (const move of plan) {
      move.newplace -= staleTargetPositions.filter((position) => position < move.newplace).length;
    }
  }

  // Some native bag views send only the changed slot pairs. Keep unmapped
  // items in place unless a requested destination occupies their old slot.
  const plannedPositions = new Map(plan.map(({ item, newplace }) => [item, newplace]));
  const occupiedPositions = new Set(plannedPositions.values());
  for (const item of bagItems) {
    if (plannedPositions.has(item)) continue;
    let position = Number(item.pos);
    if (occupiedPositions.has(position)) {
      position = 0;
      while (occupiedPositions.has(position) && position < capacity) position += 1;
      if (position >= capacity) return { ok: false, reason: 'invalid-arrange-position', inventory: items };
    }
    plannedPositions.set(item, position);
    occupiedPositions.add(position);
  }

  const positionsChanged = bagItems.some((item) => Number(item.pos) !== plannedPositions.get(item));
  let arrangedBagItems = bagItems.map((item) => ({
    ...item,
    pos: plannedPositions.get(item),
  }));
  let stackedCount = 0;
  if (Boolean(request.isStackItem)) {
    // The client sets this flag for its sort-and-stack action; collapse only
    // compatible stacks and respect each template's configured MaxCount.
    const stackable = [];
    const maxStackForTemplate = typeof options.maxStackForTemplate === 'function'
      ? options.maxStackForTemplate : () => 99;
    let nextId = nextInventoryItemId(items);
    for (const item of arrangedBagItems.sort((left, right) => Number(left.pos) - Number(right.pos))) {
      const stackLimit = Math.max(1, Math.floor(Number(maxStackForTemplate(Number(item.templateId))) || 99));
      let remaining = Math.max(0, Math.floor(Number(item.count) || 0));
      const matchingStacks = stackable.filter((candidate) => (
        Number(candidate.templateId) === Number(item.templateId)
        && Boolean(candidate.bind) === Boolean(item.bind)
        && Boolean(candidate.isLocked) === Boolean(item.isLocked)
        && String(candidate.validDate || '') === String(item.validDate || '')
        && String(candidate.beginDate || '') === String(item.beginDate || '')
        && String(candidate.property1 || '') === String(item.property1 || '')
        && Math.max(0, Math.floor(Number(candidate.count) || 0)) < stackLimit
      ));
      for (const target of matchingStacks) {
        if (remaining <= 0) break;
        const targetCount = Math.max(0, Math.floor(Number(target.count) || 0));
        const transfer = Math.min(remaining, stackLimit - targetCount);
        target.count = targetCount + transfer;
        remaining -= transfer;
        stackedCount += transfer;
      }
      while (remaining > 0) {
        const count = Math.min(remaining, stackLimit);
        stackable.push({ ...item, id: remaining === Math.max(0, Math.floor(Number(item.count) || 0))
          ? Number(item.id) || nextId++ : nextId++, count });
        remaining -= count;
      }
    }
    arrangedBagItems = stackable.map((item, index) => ({ ...item, pos: index }));
  }

  const bagItemSet = new Set(bagItems);
  const firstBagIndex = items.findIndex((item) => bagItemSet.has(item));
  const arrangedInventory = items.filter((item) => !bagItemSet.has(item));
  if (firstBagIndex >= 0) {
    const insertAt = items.slice(0, firstBagIndex).filter((item) => !bagItemSet.has(item)).length;
    arrangedInventory.splice(insertAt, 0, ...arrangedBagItems);
  }
  const changed = positionsChanged || stackedCount > 0 || arrangedBagItems.length !== bagItems.length;
  return {
    ok: true,
    changed,
    inventory: arrangedInventory,
    bagType,
    movedItems: plan.length,
    isStackItem: Boolean(request.isStackItem),
    stackedCount,
    ignoredStalePositions,
  };
}

function usePlayerBagItem(inventory, request, template, {
  stamina = 120,
  maxStamina = 5000,
  resourceBalance = 0,
  honorUpperLimit = 0x7fffffff,
  honorDailyLimit = 0x7fffffff,
  honorEarnedToday = 0,
} = {}) {
  const items = normalizeInventoryPositions(Array.isArray(inventory) ? inventory : []);
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : PLAYER_BAG_TYPE;
  const pos = Number(request && request.pos);
  const requestedCount = Math.floor(Number(request && request.count) || 1);
  if (bagType !== 1) return { ok: false, reason: 'unsupported-bag-type', inventory: items };
  if (!Number.isInteger(pos) || pos < 0 || !Number.isInteger(requestedCount) || requestedCount <= 0) {
    return { ok: false, reason: 'invalid-use-request', inventory: items };
  }

  const index = items.findIndex((item) => Number(item.pos) === pos
    && Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE);
  if (index < 0) return { ok: false, reason: 'item-not-found', inventory: items };
  const item = items[index];
  const resource = bagItemResourceType(template);
  if (!resource) {
    return { ok: false, reason: 'unsupported-item-effect', inventory: items };
  }
  if (Number(item.templateId) !== Number(template.TemplateId)) {
    return { ok: false, reason: 'item-template-mismatch', inventory: items };
  }
  // Bulk use spans every stack of the same item, not just the clicked one:
  // the client caps one stack at 9,999, so using e.g. 30,000 certificates
  // otherwise fails with 'insufficient-count' even though the bag holds
  // plenty. Consume from the clicked stack first, then the other stacks
  // of the same template in position order.
  const stackIndexes = items
    .map((entry, entryIndex) => ({ entry, entryIndex }))
    .filter(({ entry }) => Number(entry.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
      && Number(entry.templateId) === Number(template.TemplateId))
    .sort((a, b) => {
      if (a.entryIndex === index) return -1;
      if (b.entryIndex === index) return 1;
      return Number(a.entry.pos) - Number(b.entry.pos);
    })
    .map(({ entryIndex }) => entryIndex);
  const count = stackIndexes.reduce((total, stackIndex) => total
    + Math.max(0, Math.floor(Number(items[stackIndex].count) || 0)), 0);
  if (requestedCount > count) return { ok: false, reason: 'insufficient-count', inventory: items };

  const propertyType = Number(template.Property1);
  const amountPerItem = Math.max(0, Math.floor(Number(template.Property2) || 0));
  if (!resource || amountPerItem <= 0) {
    return { ok: false, reason: 'unsupported-item-effect', inventory: items };
  }

  let amountAdded = amountPerItem * requestedCount;
  // Experience is exempt from the int32 resource cap: the level table
  // legitimately uses values above 0x7fffffff (the next grade needs
  // 2,546,415,498 XP), and applyPlayerExperience converts the gain into
  // levels, so the stored gp stays below the next requirement. Capping
  // it here rejected bulk EXP-book use once gp neared the int32 max.
  if (!Number.isSafeInteger(amountAdded)
    || (amountAdded > MAX_ITEM_RESOURCE && resource !== 'honor' && resource !== 'experience')) {
    return { ok: false, reason: 'item-effect-out-of-range', inventory: items };
  }
  let consumed = requestedCount;
  if (resource === 'stamina') {
    const current = Math.max(0, Math.floor(Number(stamina) || 0));
    const maximum = Math.max(0, Math.floor(Number(maxStamina) || 0));
    const remainingCapacity = Math.max(0, maximum - current);
    const maxUsableCount = Math.floor(remainingCapacity / amountPerItem);
    if (requestedCount > maxUsableCount) {
      return {
        ok: false,
        reason: 'stamina-limit',
        inventory: items,
        stamina: current,
        staminaLimit: maximum,
        maxUsableCount,
      };
    }
    amountAdded = amountPerItem * requestedCount;
  } else {
    const current = Math.max(0, Math.floor(Number(resourceBalance) || 0));
    if (resource !== 'honor' && resource !== 'experience' && current + amountAdded > MAX_ITEM_RESOURCE) {
      return { ok: false, reason: 'resource-limit', inventory: items };
    }
    if (resource === 'honor') {
      const totalRemaining = Math.max(0, Math.floor(Number(honorUpperLimit) || 0) - current);
      const dailyRemaining = Math.max(0,
        Math.floor(Number(honorDailyLimit) || 0) - Math.floor(Number(honorEarnedToday) || 0));
      const wholeItemsAllowed = Math.floor(Math.min(totalRemaining, dailyRemaining) / amountPerItem);
      consumed = Math.min(requestedCount, wholeItemsAllowed);
      if (consumed <= 0) {
        const reason = dailyRemaining < amountPerItem && dailyRemaining <= totalRemaining
          ? 'daily-honor-limit'
          : 'honor-limit';
        return { ok: false, reason, inventory: items };
      }
      amountAdded = amountPerItem * consumed;
    }
  }

  // Consume across the stacks of this item (clicked stack first), removing
  // stacks that are fully used.
  let remaining = consumed;
  const emptied = [];
  for (const stackIndex of stackIndexes) {
    if (remaining <= 0) break;
    const stack = items[stackIndex];
    const stackCount = Math.max(0, Math.floor(Number(stack.count) || 0));
    const take = Math.min(stackCount, remaining);
    stack.count = stackCount - take;
    remaining -= take;
    if (stack.count === 0) emptied.push(stackIndex);
  }
  for (const stackIndex of emptied.sort((a, b) => b - a)) items.splice(stackIndex, 1);
  return {
    ok: true,
    changed: true,
    inventory: items,
    resource,
    propertyType,
    consumed,
    amountAdded,
    staminaAdded: resource === 'stamina' ? amountAdded : 0,
    stamina: resource === 'stamina' ? Math.max(0, Math.floor(Number(stamina) || 0)) + amountAdded : null,
    goldAdded: resource === 'gold' ? amountAdded : 0,
    balensAdded: resource === 'balens' ? amountAdded : 0,
    boundBalensAdded: resource === 'boundBalens' ? amountAdded : 0,
    experienceAdded: resource === 'experience' ? amountAdded : 0,
    honorAdded: resource === 'honor' ? amountAdded : 0,
  };
}

function sellPlayerBagItem(inventory, request, sellGoldForTemplate, currentGold = 0) {
  const items = normalizeInventoryPositions(Array.isArray(inventory) ? inventory : []);
  const pos = Number(request && request.beginPos);
  if (!Number.isInteger(pos) || pos < 0) return { ok: false, reason: 'invalid-position', inventory: items };
  const index = items.findIndex((item) => Number(item.pos) === pos
    && Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE);
  if (index < 0) return { ok: false, reason: 'item-not-found', inventory: items };

  const item = items[index];
  const available = Math.max(0, Math.floor(Number(item.count) || 0));
  const requested = Math.floor(Number(request && request.count) || available);
  if (requested <= 0 || requested > available) return { ok: false, reason: 'invalid-count', inventory: items };
  const configuredPrice = Math.floor(Number(
    typeof sellGoldForTemplate === 'function'
      ? sellGoldForTemplate(Number(item.templateId), item) : 0,
  ) || 0);
  const unitPrice = Math.max(1, configuredPrice);
  const goldAdded = unitPrice * requested;
  const goldBefore = Math.max(0, Math.floor(Number(currentGold) || 0));
  if (!Number.isSafeInteger(goldAdded) || goldBefore + goldAdded > MAX_ITEM_RESOURCE) {
    return { ok: false, reason: 'gold-limit', inventory: items };
  }

  item.count = available - requested;
  if (item.count === 0) items.splice(index, 1);
  return {
    ok: true,
    changed: true,
    inventory: items,
    sold: { templateId: Number(item.templateId), count: requested },
    goldAdded,
  };
}

function sellPlayerBagItems(inventory, request, sellGoldForTemplate, currentGold = 0) {
  const items = normalizeInventoryPositions(Array.isArray(inventory) ? inventory : []);
  const selectedItems = Array.isArray(request && request.selledItemInfos)
    ? request.selledItemInfos
    : [];
  if (selectedItems.length === 0) return { ok: false, reason: 'empty-sell-list', inventory: items };
  if (selectedItems.length > 470) return { ok: false, reason: 'too-many-items', inventory: items };

  const seenPositions = new Set();
  const selected = [];
  let goldAdded = 0;
  for (const selectedItem of selectedItems) {
    const pos = Number(selectedItem && selectedItem.pos);
    if (!Number.isInteger(pos) || pos < 0) {
      return { ok: false, reason: 'invalid-position', inventory: items };
    }
    if (seenPositions.has(pos)) {
      return { ok: false, reason: 'duplicate-position', inventory: items };
    }
    seenPositions.add(pos);

    const item = items.find((entry) => Number(entry.pos) === pos
      && Number(entry.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE);
    if (!item) return { ok: false, reason: 'item-not-found', inventory: items };
    const available = Math.max(0, Math.floor(Number(item.count) || 0));
    const requested = Math.floor(Number(selectedItem.count) || available);
    if (requested <= 0 || requested > available) {
      return { ok: false, reason: 'invalid-count', inventory: items };
    }

    const unitPrice = Math.max(1, Math.floor(Number(
      typeof sellGoldForTemplate === 'function'
        ? sellGoldForTemplate(Number(item.templateId), item) : 0,
    ) || 0));
    const itemGold = unitPrice * requested;
    if (!Number.isSafeInteger(itemGold) || !Number.isSafeInteger(goldAdded + itemGold)) {
      return { ok: false, reason: 'gold-overflow', inventory: items };
    }
    goldAdded += itemGold;
    selected.push({
      pos,
      bagType: PLAYER_BAG_TYPE,
      templateId: Number(item.templateId),
      count: requested,
      unitPrice,
    });
  }

  const goldBefore = Math.max(0, Math.floor(Number(currentGold) || 0));
  if (goldBefore + goldAdded > MAX_ITEM_RESOURCE) {
    return { ok: false, reason: 'gold-limit', inventory: items };
  }
  const remaining = items.map((item) => ({ ...item }));
  for (const sold of selected) {
    const index = remaining.findIndex((item) => Number(item.pos) === sold.pos
      && Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE);
    const item = remaining[index];
    item.count = Math.max(0, Math.floor(Number(item.count) || 0) - sold.count);
    if (item.count === 0) remaining.splice(index, 1);
  }
  return { ok: true, changed: true, inventory: remaining, sold: selected, goldAdded };
}

function buildBagUpdate(inventory, previousSnapshot = [], options = {}) {
  const occupied = new Map();
  const snapshot = [];
  for (const entry of Array.isArray(inventory) ? inventory : []) {
    const templateId = Number(entry && entry.templateId);
    const count = Math.max(0, Math.floor(Number(entry && entry.count) || 0));
    const changeType = Number(entry?.bagType ?? PLAYER_BAG_TYPE);
    const objectId = Number(entry && entry.objectId) || 0;
    if (!Number.isInteger(templateId) || (templateId <= 0 && templateId !== -910) || count <= 0
      || ![BLACKSMITH_STAGING_BAG_TYPE, PLAYER_BAG_TYPE, HERO_EQUIPMENT_BAG_TYPE,
        USER_STORAGE_BAG_TYPE, RUNE_GEM_BAG_TYPE, EQUIPPED_RUNE_GEM_BAG_TYPE,
        PET_BAG_TYPE, PET_EQUIPMENT_BAG_TYPE].includes(changeType)) continue;
    const scope = `${changeType}_${objectId}`;
    const scopeOccupied = occupied.get(scope) || new Set();
    let pos = Number.isInteger(Number(entry.pos)) && Number(entry.pos) >= 0 ? Number(entry.pos) : 0;
    while (scopeOccupied.has(pos)) pos += 1;
    scopeOccupied.add(pos);
    occupied.set(scope, scopeOccupied);
    const item = {
      id: Number(entry.id) || templateId,
      templateId,
      pos,
      exist: true,
      objectId,
      bagType: changeType,
      bind: Boolean(entry.bind),
      used: Boolean(entry.used),
      validDate: Number(entry.validDate) || 0,
      beginDate: String(entry.beginDate || ''),
      count,
      attack: Number(entry.attack ?? (options.templateFor && options.templateFor(templateId)?.Attack)) || 0,
      defence: Number(entry.defence ?? (options.templateFor && options.templateFor(templateId)?.Defence)) || 0,
      agility: Number(entry.agility ?? (options.templateFor && options.templateFor(templateId)?.Agility)) || 0,
      ability: Number(entry.ability) || 0,
      captain: Number(entry.captain ?? (options.templateFor && options.templateFor(templateId)?.Captain)) || 0,
      strengthenGrade: Math.max(0, Math.floor(Number(entry.strengthenGrade) || 0)),
      join_1: forgeSocketValue(entry, options.templateFor && options.templateFor(templateId), 1),
      join_2: forgeSocketValue(entry, options.templateFor && options.templateFor(templateId), 2),
      join_3: forgeSocketValue(entry, options.templateFor && options.templateFor(templateId), 3),
      join_4: forgeSocketValue(entry, options.templateFor && options.templateFor(templateId), 4),
      randomSkill_1: Number(entry.randomSkill_1) || 0,
      randomSkill_2: Number(entry.randomSkill_2) || 0,
      randomSkill_3: Number(entry.randomSkill_3) || 0,
      randomSkill_4: Number(entry.randomSkill_4) || 0,
      randomSkill_5: Number(entry.randomSkill_5) || 0,
      isNew: false,
      userId: Number(entry.userId) || 0,
      property1: String(entry.property1 || ''),
      strength: Number(entry.strength ?? (options.templateFor && options.templateFor(templateId)?.Strength)) || 0,
      tenacity: Number(entry.tenacity ?? (options.templateFor && options.templateFor(templateId)?.Tenacity)) || 0,
      appraisalSkill: Number(entry.appraisalSkill) || 0,
      isLocked: Boolean(entry.isLocked),
      gp: Number(entry.gp) || 0,
      star: Number(entry.star) || 0,
      masterAttr: String(entry.masterAttr || ''),
      sonAttr: String(entry.sonAttr || ''),
      suitId: Number(entry.suitId) || 0,
      mouldGrade: Number(entry.mouldGrade) || 0,
      blessValue: Number(entry.blessValue) || 0,
      medalLv: Number(entry.medalLv) || 0,
      entryId: Number(entry.entryId) || 0,
    };
    snapshot.push({ key: `${pos}_${objectId}_${changeType}`, changeType, changeObjId: objectId, changePos: pos, item });
  }

  const currentKeys = new Set(snapshot.map((entry) => entry.key));
  const removed = (Array.isArray(previousSnapshot) ? previousSnapshot : [])
    .filter((entry) => entry && !currentKeys.has(entry.key))
    .map(({ changeType, changeObjId, changePos }) => ({ changeType, changeObjId, changePos }));
  return {
    snapshot,
    payload: {
      // The bundled client applies these as keyed upserts and deletes. A full
      // current snapshot plus explicit removals also repairs missed deltas.
      moved: [...removed, ...snapshot.map(({ key, ...entry }) => entry)],
    },
  };
}

function forgeSocketValue(entry, template, socketIndex) {
  const key = `join_${socketIndex}`;
  if (entry && entry[key] != null) return Number(entry[key]) || 0;
  return socketIndex <= lockedSocketCount(entry, template) ? -1 : 0;
}

module.exports = {
  movePlayerBagItem,
  moveBatchPlayerBagItems,
  arrangeInventoryItems,
  usePlayerBagItem,
  sellPlayerBagItem,
  sellPlayerBagItems,
  buildBagUpdate,
  equipmentPositionsForTemplate,
  isEquipmentAllowed,
  PLAYER_BAG_TYPE,
  BLACKSMITH_STAGING_BAG_TYPE,
  HERO_EQUIPMENT_BAG_TYPE,
  USER_STORAGE_BAG_TYPE,
  RUNE_GEM_BAG_TYPE,
  EQUIPPED_RUNE_GEM_BAG_TYPE,
  PET_BAG_TYPE,
  PET_EQUIPMENT_BAG_TYPE,
  bagItemResourceType,
};
