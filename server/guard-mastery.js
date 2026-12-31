'use strict';

const GUARD_FRAGMENT_ID = 209101;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function parseCosts(value) {
  const costs = [];
  for (const part of String(value || '').split('|')) {
    if (!part) continue;
    const [rawId, rawCount, ...extra] = part.split(',');
    const templateId = Number(rawId);
    const count = Number(rawCount);
    if (extra.length || !Number.isInteger(templateId) || templateId <= 0
      || !Number.isInteger(count) || count < 1) return null;
    costs.push({ templateId, count });
  }
  return costs;
}

function storedGuards(account) {
  const values = account && account.gameState && account.gameState.guardMasteryGuards;
  return Array.isArray(values) ? values : [];
}

function findGuard(account, guardId) {
  return storedGuards(account).find((guard) => int(guard && guard.guardId) === int(guardId)) || null;
}

function parseAttributePairs(value) {
  const pairs = new Map();
  for (const part of String(value || '').split('|')) {
    if (!part) continue;
    const [rawType, rawValue, ...extra] = part.split(',');
    const type = Number(rawType);
    const amount = Number(rawValue);
    if (extra.length || !Number.isInteger(type) || !Number.isFinite(amount)) continue;
    pairs.set(type, (pairs.get(type) || 0) + amount);
  }
  return pairs;
}

function playerAttributeValue(type, player = {}, otherProperties = {}) {
  const other = Number(otherProperties && otherProperties[type]) || 0;
  if (type === 6 || type === 8) {
    // The official Guard calculator uses the higher of the player's PATK and
    // MATK for both resonance rows, then applies its Rare Weapon correction.
    return Math.max(0, Math.max(Number(player.totalPhyAttack) || 0,
      Number(player.totalMagicAttack) || 0) + other);
  }
  const values = {
    1: player.totalPower,
    2: player.totalAgility,
    3: player.totalIntellect,
    4: player.totalPhysique,
    5: player.totalPhysique,
    6: player.totalPhyAttack,
    7: player.totalPhyDefence,
    8: player.totalMagicAttack,
    9: player.totalMagicDefence,
    10: player.totalLive,
    11: player.totalConatArmy,
    12: player.totalForceHit,
    13: player.totalParry,
    14: player.fireResi,
    15: player.waterResi,
    16: player.windResi,
    17: player.electResi,
    18: player.darkResi,
    19: player.lightResi,
    20: player.reduceResi,
  };
  return Math.max(0, (Number(values[type]) || 0) + other);
}

function guardComputedProperties(guard, config = {}) {
  const player = config.playerProperties || {};
  const guardId = int(guard && guard.guardId);
  const star = int(guard && guard.guardStar);
  const starRow = (config.starRows || []).find((row) => int(row.GuardId) === guardId
    && int(row.StarLevel) === star);
  const resonance = Math.max(0, int(starRow && starRow.Resonance));
  const propsFromResonance = (value, multiplier = 1) => [...parseAttributePairs(value)]
    .map(([type, amount]) => {
      const coefficient = resonance * amount * multiplier;
      return {
        type,
        value: Math.floor((coefficient * playerAttributeValue(
          type, player, config.playerOtherAddProperties,
        )) / 100000000),
        Pct: Math.floor(100 * coefficient / 100000000),
      };
    });
  const attackProps = propsFromResonance(starRow && starRow.AttrResonance)
    .filter((entry) => entry.type >= 6 && entry.type <= 13);
  const resiProps = propsFromResonance(starRow && starRow.ElementResonance)
    .filter((entry) => entry.type >= 14 && entry.type <= 20);

  const equipProperties = new Map();
  for (const equip of Array.isArray(guard && guard.equipInfos) ? guard.equipInfos : []) {
    const row = (config.equipRows || []).find((candidate) => int(candidate.TemplateId) === int(equip.equipId));
    if (!row) continue;
    const base = parseAttributePairs(row.EquipAttr);
    const perLevel = parseAttributePairs(row.EquipLvAttr);
    for (const type of new Set([...base.keys(), ...perLevel.keys()])) {
      equipProperties.set(type, (equipProperties.get(type) || 0) + (base.get(type) || 0)
        + (perLevel.get(type) || 0) * Math.max(0, int(equip.equipLv)));
    }
  }

  const activeTalentRows = (config.talentRows || []).filter((row) => int(row.GuardId) === guardId
    && int(row.TalentLevel) <= int(guard && guard.talentLv));
  const expertiseAttributes = new Map();
  for (const row of activeTalentRows) {
    for (const [type, value] of parseAttributePairs(row.TalentAttr)) {
      expertiseAttributes.set(type, (expertiseAttributes.get(type) || 0) + value);
    }
  }
  const talentBuffs = new Map();
  for (const row of activeTalentRows) {
    const skillId = int(row.Talentskill);
    const buff = (config.skillBuffRows || []).find((candidate) => int(candidate.Id) === skillId);
    if (!buff) continue;
    let type = int(buff.AttackType);
    if (type === 50) type = 5;
    talentBuffs.set(type, (talentBuffs.get(type) || 0) + (Number(buff.ValuePercent) || 0));
  }

  let fighting = 0;
  const resonantAttack = new Map(attackProps.map((entry) => [entry.type, entry.value]));
  for (let type = 6; type <= 13; type += 1) {
    if (!resonantAttack.has(type)) continue;
    let value = resonantAttack.get(type) + (equipProperties.get(type) || 0)
      + (expertiseAttributes.get(type) || 0);
    value += Math.trunc(value * (talentBuffs.get(type) || 0) / 100);
    if (type === 10) value = Math.floor(value / 5);
    fighting += value;
  }
  for (const prop of resiProps) fighting += (prop.type === 20 ? 3 : 2) * prop.value;
  const weaponCapacity = Math.max(0, int(
    config.rareWeaponCapacities && config.rareWeaponCapacities[String(guardId)],
  ));
  fighting += weaponCapacity;

  return {
    attackProps,
    resiProps,
    fighting: Math.max(0, Math.floor(fighting)),
    weaponCapacity,
    weaponInfo: Array.isArray(config.rareWeaponInfo) ? config.rareWeaponInfo : [],
  };
}

function buildGuardInfo(guard, templates = [], qualityRows = [], equipRows = [], op = 0, computed = null) {
  const template = templates.find((row) => int(row.TemplateId) === int(guard && guard.guardId));
  if (!template) return null;
  const quality = qualityRows.find((row) => int(row.GuardId) === int(guard.guardId)
    && int(row.Profile) === int(guard.guardStage));
  const existing = Array.isArray(guard.equipInfos) ? guard.equipInfos : [];
  const initialIds = String(quality && quality.InitialEquip || '').split(',')
    .map((value) => int(value)).filter((value) => value > 0);
  const equipInfos = initialIds.map((equipId) => {
    const previous = existing.find((item) => int(item.equipType) === int(
      (equipRows.find((row) => int(row.TemplateId) === equipId) || {}).EquipType,
    ));
    const equip = equipRows.find((row) => int(row.TemplateId) === equipId);
    return {
      equipId,
      equipLv: Math.max(0, int(previous && previous.equipLv)),
      equipType: Math.max(0, int(equip && equip.EquipType)),
    };
  });
  // The fighting power is a derived value: it needs the star rows, the
  // hero's attributes (playerProperties), the talent rows and the
  // socketed mighty weapon capacity from the full config. Computing it
  // from an empty config yields 0 for every guard, and the stored
  // guard.fighting is never written back (it stays 0 from activation),
  // so a missing `computed` makes the single-guard packet (4918) carry
  // fighting 0 — the client then overwrites the roster's correct value
  // and the panel header shows power 0 until the next full roster.
  // Every caller that answers a client op must pass
  // guardComputedProperties(guard, config) here.
  const properties = computed || guardComputedProperties(guard, {});
  return {
    guardId: int(guard.guardId),
    guardName: String(guard.guardName || template.TemplateName_en || ''),
    guardStar: Math.max(0, int(guard.guardStar)),
    guardStage: Math.max(0, int(guard.guardStage)),
    skills: String(guard.skills || template.InitialSkill || ''),
    equipInfos,
    firstKey: String(guard.firstKey ?? template.DefaultSkills ?? ''),
    isActiveSecond: Boolean(guard.isActiveSecond),
    skillIndex: Math.max(0, int(guard.skillIndex)),
    secondKey: String(guard.secondKey || ''),
    illustrationStar: Math.max(0, int(guard.illustrationStar)),
    fighting: Math.max(0, int(properties.fighting, int(guard.fighting))),
    isFight: Boolean(guard.isFight),
    op: int(op),
    attackProps: properties.attackProps,
    resiProps: properties.resiProps,
    talentLv: Math.max(0, int(guard.talentLv)),
    illustrationStage: Math.max(0, int(guard.illustrationStage)),
    illustrationTalentLv: Math.max(0, int(guard.illustrationTalentLv)),
    weaponInfo: { info: (properties.weaponInfo || []) },
    isFollowing: Boolean(guard.isFollowing),
  };
}

function createActivatedGuardRecord(guardId, config = {}) {
  const templates = Array.isArray(config.templates) ? config.templates : [];
  const qualityRows = Array.isArray(config.qualityRows) ? config.qualityRows : [];
  const equipRows = Array.isArray(config.equipRows) ? config.equipRows : [];
  const template = templates.find((row) => int(row.TemplateId) === int(guardId));
  if (!template) return { ok: false, reason: 'guard-not-found' };

  const guard = {
    guardId: int(guardId),
    guardName: String(template.TemplateName_en || ''),
    guardStar: 0,
    guardStage: 0,
    skills: String(template.InitialSkill || ''),
    firstKey: String(template.DefaultSkills || ''),
    isActiveSecond: false,
    skillIndex: 0,
    secondKey: '',
    illustrationStar: 0,
    fighting: 0,
    isFight: false,
    talentLv: 0,
    illustrationStage: 0,
    illustrationTalentLv: 0,
    isFollowing: false,
    equipInfos: [],
  };
  const info = buildGuardInfo(guard, templates, qualityRows, equipRows, 1, guardComputedProperties(guard, config));
  if (!info || info.equipInfos.length !== 8) {
    return { ok: false, reason: 'invalid-guard-equipment-config' };
  }
  guard.equipInfos = info.equipInfos;
  return { ok: true, guard };
}

function guardMasterySnapshot(account, config = {}) {
  const guards = storedGuards(account)
    .map((guard) => buildGuardInfo(
      guard,
      config.templates || [],
      config.qualityRows || [],
      config.equipRows || [],
      0,
      guardComputedProperties(guard, config),
    ))
    .filter(Boolean);
  return { guards };
}

function guardChallengeSnapshot(account) {
  const state = account && account.gameState || {};
  return {
    userId: int(account && account.userId),
    chaPos: String(state.guardChallengePos || '-1,-1,-1,-1,-1,-1'),
    fightIndex: String(state.guardFightIndex || '-1,-1,-1'),
  };
}

function consumeRequirements(account, itemCosts, goldCost = 0) {
  const currentState = account.gameState || {};
  const inventory = (Array.isArray(currentState.inventory) ? currentState.inventory : [])
    .map((item) => ({ ...item }));
  const gold = Math.max(0, int(currentState.gold));
  const cost = Math.max(0, int(goldCost));
  if (gold < cost) return { ok: false, reason: 'not-enough-gold', goldCost: cost, currentGold: gold };

  const consolidated = new Map();
  for (const requirement of itemCosts) {
    consolidated.set(requirement.templateId,
      (consolidated.get(requirement.templateId) || 0) + requirement.count);
  }
  const requirements = [...consolidated].map(([templateId, count]) => ({ templateId, count }));
  for (const requirement of requirements) {
    const available = inventory.filter((item) => Number(item.bagType ?? 1) === 1
      && Number(item.objectId || 0) === 0 && int(item.templateId) === requirement.templateId)
      .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
    if (available < requirement.count) {
      return {
        ok: false,
        reason: 'missing-materials',
        templateId: requirement.templateId,
        count: requirement.count,
        available,
      };
    }
  }

  for (const requirement of requirements) {
    let remaining = requirement.count;
    for (const item of inventory) {
      if (remaining < 1) break;
      if (Number(item.bagType ?? 1) !== 1 || Number(item.objectId || 0) !== 0
        || int(item.templateId) !== requirement.templateId) continue;
      const consumed = Math.min(remaining, Math.max(0, int(item.count)));
      item.count = int(item.count) - consumed;
      remaining -= consumed;
    }
  }
  for (let index = inventory.length - 1; index >= 0; index -= 1) {
    if (int(inventory[index].count) <= 0) inventory.splice(index, 1);
  }
  return { ok: true, inventory, gold: gold - cost, goldSpent: cost };
}

function parseConditions(value) {
  const conditions = [];
  for (const part of String(value || '').split('|')) {
    if (!part) continue;
    const [rawType, rawValue, ...extra] = part.split(',');
    const type = Number(rawType);
    const amount = Number(rawValue);
    if (extra.length || !Number.isInteger(type) || !Number.isInteger(amount)) return null;
    conditions.push({ type, amount });
  }
  return conditions;
}

function guardSkillSonType(skillId, config = {}) {
  const id = int(skillId);
  if (id <= 0) return 0;
  const row = config.skillTemplates && typeof config.skillTemplates.get === 'function'
    ? config.skillTemplates.get(id)
    : (config.skillTemplates || []).find((candidate) => int(candidate.TemplateId) === id);
  const sonType = int(row && row.SonType);
  return sonType > 0 ? sonType : 0;
}

function replaceSelectedSkill(value, oldSkillId, newSkillId = 0, config = {}) {
  if (!oldSkillId) return String(value || '');
  const oldSonType = guardSkillSonType(oldSkillId, config);
  const replacement = newSkillId > 0
    ? (guardSkillSonType(newSkillId, config) || newSkillId) : 0;
  return String(value || '').split(/([,|;])/).map((part) => (
    /^\d+$/.test(part.trim())
      && (int(part) === oldSkillId || (oldSonType > 0 && int(part) === oldSonType))
      ? (replacement > 0 ? String(replacement) : '-1')
      : part
  )).join('');
}

function meetsConditions(guard, value) {
  const conditions = parseConditions(value);
  if (!conditions) return false;
  for (const condition of conditions) {
    if (condition.type === 1) {
      const equipInfos = Array.isArray(guard.equipInfos) ? guard.equipInfos : [];
      if (equipInfos.length < 8) return false;
      const averageEquipLevel = Math.max(1, Math.floor(
        equipInfos.reduce((total, item) => total + Math.max(0, int(item && item.equipLv)), 0)
          / equipInfos.length,
      ));
      if (averageEquipLevel < condition.amount) return false;
    } else if (condition.type === 2 && int(guard.guardStar) < condition.amount) return false;
    else if (condition.type === 3 && int(guard.guardStage) < condition.amount) return false;
  }
  return true;
}

function parseFormation(value, count, ownedIds) {
  const raw = String(value == null ? '' : value).trim();
  const values = raw ? raw.split(',').map((entry) => entry.trim()) : [];
  if (values.length !== count) return null;
  const ids = values.map((entry) => {
    if (!/^-?\d+$/.test(entry)) return null;
    const id = int(entry, -2);
    if (id <= 0) return -1;
    return ownedIds.has(id) ? id : null;
  });
  if (ids.some((id) => id === null)) return null;
  const placed = ids.filter((id) => id > 0);
  if (new Set(placed).size !== placed.length) return null;
  return ids.join(',');
}

function scaleCosts(costs, multiplier) {
  const times = Math.max(1, int(multiplier));
  return (costs || []).map((cost) => ({
    templateId: cost.templateId,
    count: cost.count * times,
  }));
}

function performGuardMasteryOperation(account, request, config = {}) {
  if (!account) return { ok: false, reason: 'account-not-found', changed: false };
  const op = int(request && request.op, -1);
  const guardId = int(request && request.guardId);
  const guards = storedGuards(account).map((guard) => ({
    ...guard,
    equipInfos: Array.isArray(guard.equipInfos) ? guard.equipInfos.map((item) => ({ ...item })) : [],
  }));

  if (op === 0) return { ok: true, changed: false, op, guards };

  if (op === 11) {
    const ownedIds = new Set(guards.map((guard) => int(guard.guardId)));
    const challengePos = parseFormation(request && request.challengePos, 6, ownedIds);
    const fightIndex = parseFormation(request && request.fightIndex, 3, ownedIds);
    if (!challengePos || !fightIndex) {
      return { ok: false, reason: 'invalid-guard-formation', changed: false, guards };
    }
    account.gameState = {
      ...(account.gameState || {}),
      guardChallengePos: challengePos,
      guardFightIndex: fightIndex,
      guardMasteryGuards: guards,
    };
    return { ok: true, changed: true, op, guards, challengePos, fightIndex };
  }

  if (op === 13) return { ok: true, changed: false, op, targetId: int(request && request.targetId), guards };

  if (op === 16) {
    const template = (config.templates || []).find((row) => int(row.TemplateId) === guardId);
    const count = int(request && request.equipType);
    if (!template || count < 1 || count > 100000) {
      return { ok: false, reason: 'invalid-guard-resolve', changed: false, guards };
    }
    const costs = parseCosts(template.BasicItem);
    const rewards = parseCosts(template.ChangeItem);
    if (!costs || costs.length === 0 || !rewards || rewards.length === 0) {
      return { ok: false, reason: 'invalid-guard-resolve-config', changed: false, guards };
    }
    const payment = consumeRequirements(account, scaleCosts(costs, count), 0);
    if (!payment.ok) return { ...payment, changed: false, guards };
    let inventory = payment.inventory;
    for (const reward of scaleCosts(rewards, count)) {
      const next = typeof config.addItems === 'function'
        ? config.addItems(inventory, reward.templateId, reward.count)
        : null;
      if (!next) return { ok: false, reason: 'guard-resolve-bag-full', changed: false, guards };
      inventory = next;
    }
    account.gameState = { ...(account.gameState || {}), inventory };
    return { ok: true, changed: true, op, guardId, guards, materialsSpent: scaleCosts(costs, count), rewards };
  }

  if (op === 1) {
    const template = (config.templates || []).find((row) => int(row.TemplateId) === guardId);
    if (!template) return { ok: false, reason: 'guard-not-found', changed: false, guards };
    if (guards.some((guard) => int(guard.guardId) === guardId)) {
      return { ok: false, reason: 'guard-already-active', changed: false, guards };
    }
    const requirements = parseCosts(template.ActivateItem);
    if (!requirements || requirements.length === 0) {
      return { ok: false, reason: 'invalid-guard-cost', changed: false, guards };
    }
    const payment = consumeRequirements(account, requirements, 0);
    if (!payment.ok) return { ...payment, changed: false, guards };
    const activation = createActivatedGuardRecord(guardId, config);
    if (!activation.ok) return { ...activation, changed: false, guards };
    guards.push(activation.guard);
    account.gameState = { ...(account.gameState || {}), inventory: payment.inventory, gold: payment.gold,
      guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(activation.guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(activation.guard, config)), guards,
      materialsSpent: requirements, goldSpent: 0 };
  }

  const guard = guards.find((row) => int(row.guardId) === guardId);
  if (!guard) return { ok: false, reason: 'guard-not-unlocked', changed: false, guards };
  const template = (config.templates || []).find((row) => int(row.TemplateId) === guardId);
  if (!template) return { ok: false, reason: 'guard-not-found', changed: false, guards };

  if (op === 12) {
    const isFight = Boolean(request && request.isFight);
    if (isFight) {
      for (const owned of guards) owned.isFight = int(owned.guardId) === guardId;
    } else guard.isFight = false;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 5) {
    const oldSkillId = Math.max(0, int(request && request.oldSkillId));
    const newSkillId = Math.max(0, int(request && request.newSkillId));
    const learned = String(guard.skills || '').split(',').map((value) => int(value)).filter((value) => value > 0);
    if (oldSkillId && !learned.includes(oldSkillId)) {
      return { ok: false, reason: 'guard-skill-not-learned', changed: false, guards };
    }
    let payment = null;
    let skillToReplace = oldSkillId;
    if (newSkillId) {
      // The template lists only each skill line's rank-1 ID. The released skill
      // table contains the later ranks as separate IDs ending in 02..10.
      // Validate the requested rank against the template's skill families,
      // then use the release row for the exact cost and star requirement.
      const allowedFamilies = new Set(String(template.Skill || '').split(',')
        .map((value) => int(value)).filter((value) => value > 0)
        .map((skillId) => Math.floor(skillId / 100)));
      const row = (config.skillRows || []).find((candidate) => int(candidate.SkillId) === newSkillId);
      const family = Math.floor(newSkillId / 100);
      if (!allowedFamilies.has(family) || !row) {
        return { ok: false, reason: 'guard-skill-unavailable', changed: false, guards };
      }
      if (int(guard.guardStar) < int(row.GuardStarLimit)) return { ok: false, reason: 'guard-skill-star-locked', changed: false, guards };
      if (!learned.includes(newSkillId)) {
        const rank = newSkillId % 100;
        const currentFamilySkill = learned.find((skillId) => Math.floor(skillId / 100) === family);
        if (rank > 1) {
          const previousRankSkillId = newSkillId - 1;
          if (!learned.includes(previousRankSkillId)
            || (oldSkillId && oldSkillId !== previousRankSkillId)) {
            return { ok: false, reason: 'guard-skill-rank-order', changed: false, guards };
          }
          // Rank-up replaces the previous rank even if the client omits
          // oldSkillId. This keeps one learned entry per skill line.
          skillToReplace = previousRankSkillId;
        } else if (currentFamilySkill && currentFamilySkill !== newSkillId) {
          // A skill line cannot be downgraded by re-learning its first rank.
          return { ok: false, reason: 'guard-skill-rank-order', changed: false, guards };
        }
        const requirements = parseCosts(row.Item);
        if (!requirements) return { ok: false, reason: 'invalid-guard-skill-cost', changed: false, guards };
        payment = consumeRequirements(account, requirements, row.Consume);
        if (!payment.ok) return { ...payment, changed: false, guards };
      }
      if (skillToReplace && learned.includes(skillToReplace)) learned.splice(learned.indexOf(skillToReplace), 1);
      if (!learned.includes(newSkillId)) learned.push(newSkillId);
    } else if (oldSkillId) learned.splice(learned.indexOf(oldSkillId), 1);
    if (skillToReplace && skillToReplace !== newSkillId) {
      guard.firstKey = replaceSelectedSkill(
        guard.firstKey ?? template.DefaultSkills,
        skillToReplace,
        newSkillId,
        config,
      );
      guard.secondKey = replaceSelectedSkill(guard.secondKey, skillToReplace, newSkillId, config);
    }
    guard.skills = learned.join(',');
    account.gameState = {
      ...(account.gameState || {}),
      ...(payment && payment.ok ? { inventory: payment.inventory, gold: payment.gold } : {}),
      guardMasteryGuards: guards,
    };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 6) {
    if (guard.isActiveSecond) return { ok: false, reason: 'guard-second-skill-already-open', changed: false, guards };
    const cost = Math.max(0, int(config.secondSkillCost, 200));
    const gameState = account.gameState || {};
    const boundBalens = Math.max(0, int(gameState.boundBalens ?? gameState.giftToken));
    if (boundBalens < cost) return { ok: false, reason: 'not-enough-bound-balens', changed: false, guards,
      currentGold: boundBalens, goldCost: cost };
    guard.isActiveSecond = true;
    guard.secondKey = guard.firstKey || String(template.DefaultSkills || '');
    account.gameState = { ...gameState, boundBalens: boundBalens - cost, guardMasteryGuards: guards };
    if (gameState.giftToken !== undefined) account.gameState.giftToken = boundBalens - cost;
    return { ok: true, changed: true, op, guardId, goldSpent: 0, boundBalensSpent: cost,
      guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 7) {
    const skillIndex = int(request && request.skillIndex, -1);
    if (![0, 1].includes(skillIndex) || (skillIndex === 1 && !guard.isActiveSecond)) {
      return { ok: false, reason: 'guard-skill-choice-unavailable', changed: false, guards };
    }
    guard.skillIndex = skillIndex;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 8) {
    const sonTypes = String(request && request.sonTypes || '').split(',')
      .map((value) => value.trim()).filter(Boolean);
    const learned = String(guard.skills || '').split(',').map((value) => int(value)).filter((value) => value > 0);
    const defaultSkills = String(template.DefaultSkills || '').split(',')
      .map((value) => int(value)).filter((value) => value > 0);
    // The client stores Guard hotbar entries as skill SonTypes, while the
    // learned list and Guard templates contain rank-specific TemplateIds.
    // Validate against the mapped, currently learned combat-skill SonTypes.
    const allowedSkills = new Set(learned
      .map((skillId) => guardSkillSonType(skillId, config))
      .filter((sonType) => sonType > 0));
    for (const skillId of defaultSkills) {
      const sonType = guardSkillSonType(skillId, config);
      if (sonType > 0) allowedSkills.add(sonType);
    }
    const selectedIds = sonTypes.map((value) => /^-?\d+$/.test(value) ? int(value) : null);
    const selectedPositive = selectedIds.filter((value) => value > 0);
    if (sonTypes.length > 6 || selectedIds.some((value) => value === null)
      || selectedPositive.some((value) => !allowedSkills.has(value))
      || new Set(selectedPositive).size !== selectedPositive.length) {
      return { ok: false, reason: 'invalid-guard-fast-skills', changed: false, guards };
    }
    const key = sonTypes.join(',');
    if (int(guard.skillIndex) === 1 && guard.isActiveSecond) guard.secondKey = key;
    else guard.firstKey = key;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 9) {
    const name = String(request && request.name || '').trim();
    if (!name || name.length > 24 || /[\u0000-\u001f]/.test(name)) {
      return { ok: false, reason: 'invalid-guard-name', changed: false, guards };
    }
    guard.guardName = name;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 10) {
    const type = int(request && request.type, -1);
    const counters = { 1: 'illustrationStar', 2: 'illustrationStage', 3: 'illustrationTalentLv' };
    const counter = counters[type];
    if (!counter) return { ok: false, reason: 'invalid-guard-book-type', changed: false, guards };
    const current = int(guard[counter]);
    const bookRow = (config.handbookRows || []).find((row) => int(row.GuardId) === guardId
      && int(row.Type) === type && int(row.TypeLv) === current + 1);
    if (!bookRow) return { ok: false, reason: 'maximum-guard-book-level', changed: false, guards };
    const progress = type === 1 ? int(guard.guardStar)
      : type === 2 ? int(guard.guardStage) : int(guard.talentLv);
    if (progress < int(bookRow.Condition)) {
      return { ok: false, reason: 'guard-book-entry-locked', changed: false, guards,
        required: int(bookRow.Condition), progress };
    }
    guard[counter] = current + 1;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 15) {
    guard.isFollowing = !guard.isFollowing;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 3) {
    const nextStage = int(guard.guardStage) + 1;
    const currentQuality = (config.qualityRows || []).find((row) => int(row.GuardId) === guardId
      && int(row.Profile) === int(guard.guardStage));
    const nextQuality = (config.qualityRows || []).find((row) => int(row.GuardId) === guardId
      && int(row.Profile) === nextStage);
    if (!nextQuality) return { ok: false, reason: 'maximum-guard-stage', changed: false, guards };
    if (!currentQuality || !meetsConditions(guard, currentQuality.Condition)) {
      return { ok: false, reason: 'guard-stage-condition-not-met', changed: false, guards,
        condition: currentQuality && currentQuality.Condition };
    }
    const ids = String(nextQuality.InitialEquip || '').split(',').map((value) => int(value));
    const newEquips = ids.map((equipId) => {
      const equip = (config.equipRows || []).find((row) => int(row.TemplateId) === equipId);
      return equip && { equipId, equipType: int(equip.EquipType), equipLv: 0 };
    }).filter(Boolean);
    if (newEquips.length !== 8) return { ok: false, reason: 'invalid-guard-equipment-config', changed: false, guards };
    guard.guardStage = nextStage;
    guard.equipInfos = newEquips;
    account.gameState = { ...(account.gameState || {}), guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards };
  }

  if (op === 2) {
    const currentStar = Math.max(0, int(guard.guardStar));
    const row = (config.starRows || []).find((candidate) => int(candidate.GuardId) === guardId
      && int(candidate.StarLevel) === currentStar);
    if (!row || !String(row.Item || '').trim()) {
      return { ok: false, reason: 'maximum-guard-star', changed: false, guards };
    }
    const requirements = parseCosts(row.Item);
    if (!requirements || requirements.length === 0) {
      return { ok: false, reason: 'invalid-guard-star-cost', changed: false, guards };
    }
    const payment = consumeRequirements(account, requirements, row.Consume);
    if (!payment.ok) return { ...payment, changed: false, guards };
    guard.guardStar = currentStar + 1;
    account.gameState = { ...(account.gameState || {}), inventory: payment.inventory,
      gold: payment.gold, guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId,
      guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards,
      materialsSpent: requirements, goldSpent: payment.goldSpent };
  }

  if (op === 4) {
    const equipType = int(request && request.equipType, -1);
    const equipInfo = guard.equipInfos.find((item) => int(item.equipType) === equipType);
    if (!Number.isInteger(equipType) || equipType < 1 || equipType > 8 || !equipInfo) {
      return { ok: false, reason: 'invalid-guard-equipment-slot', changed: false, guards };
    }
    const equipTemplate = (config.equipRows || []).find((row) => int(row.TemplateId) === int(equipInfo.equipId));
    if (!equipTemplate) return { ok: false, reason: 'invalid-guard-equipment-config', changed: false, guards };
    const currentLevel = Math.max(0, int(equipInfo.equipLv));
    if (currentLevel >= int(equipTemplate.LimitLv, Number.MAX_SAFE_INTEGER)) {
      return { ok: false, reason: 'maximum-guard-equipment', changed: false, guards };
    }
    const row = (config.equipStrengthenRows || []).find((candidate) =>
      int(candidate.EquipProfile) === int(equipTemplate.EquipProfile)
      && int(candidate.EquipLv) === currentLevel);
    if (!row || !String(row.Item || '').trim() || row.Consume === '') {
      return { ok: false, reason: 'maximum-guard-equipment', changed: false, guards };
    }
    const requirements = parseCosts(row.Item);
    if (!requirements || requirements.length === 0 || !Number.isFinite(Number(row.Consume))) {
      return { ok: false, reason: 'invalid-guard-upgrade-cost', changed: false, guards };
    }
    const payment = consumeRequirements(account, requirements, row.Consume);
    if (!payment.ok) return { ...payment, changed: false, guards };
    equipInfo.equipLv = currentLevel + 1;
    account.gameState = { ...(account.gameState || {}), inventory: payment.inventory,
      gold: payment.gold, guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId,
      guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards,
      materialsSpent: requirements, goldSpent: payment.goldSpent };
  }

  if (op === 14) {
    const nextLevel = int(guard.talentLv) + 1;
    const row = (config.talentRows || []).find((candidate) => int(candidate.GuardId) === guardId
      && int(candidate.TalentLevel) === nextLevel);
    if (!row) return { ok: false, reason: 'maximum-guard-talent', changed: false, guards };
    if (!meetsConditions(guard, row.TalentCondition)) {
      return { ok: false, reason: 'guard-talent-condition-not-met', changed: false, guards,
        condition: row.TalentCondition };
    }
    const requirements = parseCosts(row.Item);
    if (!requirements) return { ok: false, reason: 'invalid-guard-talent-cost', changed: false, guards };
    const payment = consumeRequirements(account, requirements, row.Consume);
    if (!payment.ok) return { ...payment, changed: false, guards };
    guard.talentLv = nextLevel;
    account.gameState = { ...(account.gameState || {}), inventory: payment.inventory,
      gold: payment.gold, guardMasteryGuards: guards };
    return { ok: true, changed: true, op, guardId, guard: buildGuardInfo(guard, config.templates, config.qualityRows, config.equipRows, op, guardComputedProperties(guard, config)), guards,
      materialsSpent: requirements, goldSpent: payment.goldSpent };
  }

  return { ok: false, reason: 'unsupported-guard-operation', changed: false, guards };
}

module.exports = {
  GUARD_FRAGMENT_ID,
  buildGuardInfo,
  createActivatedGuardRecord,
  guardChallengeSnapshot,
  guardComputedProperties,
  guardMasterySnapshot,
  meetsConditions,
  parseConditions,
  parseCosts,
  performGuardMasteryOperation,
};
