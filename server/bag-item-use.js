'use strict';

const { bagItemResourceType, usePlayerBagItem } = require('./inventory');
const { applyPlayerExperience } = require('./tutorial-progression');
const { clampCurrency, nonNegativeInt } = require('./currencies');
const { MAX_STORED_STAMINA, NORMAL_STAMINA_CAP } = require('./player-stamina');
const { activateAvatarFrameItem, activateAvatarItem } = require('./cosmetics');
const {
  grantCampaignDrops,
  selectDropItemsById,
  selectExplicitDropItemByRowId,
} = require('./campaign-drops');
const { activateItemBuff } = require('./item-buffs');
const { unlockAppellFromItem } = require('./appell');
const { useEnhancedBountyScroll } = require('./offer-rewards');
const { RUNE_GEM_SHARD_ITEM_ID, useRuneGemEnergy } = require('./rune-gems');
const {
  honorDayKey,
  honorEarnedToday,
  DEFAULT_HONOR_DAILY_LIMIT,
  honorUpperLimitForGrade,
} = require('./honor');
const { activateMountCard } = require('./mounts');
const { activateSylphFromSeal } = require('./sylphs');
const { createActivatedGuardRecord } = require('./guard-mastery');
const {
  ARENA_TOKEN_ID,
  useArenaChallengeOrder,
  useExpeditionOrder,
} = require('./guard-activities');
const {
  EMPIRE_CRUSADE_ITEM_ID,
  grantMultiplayerCampaignAttempts,
} = require('./multiplayer-campaign-attempts');
const { grantOriginRelicTemplate } = require('./origin-relic');
const {
  campaignRewardAttemptCampaignIdForItem,
  grantCampaignRewardAttempts,
} = require('./campaign-reward-attempts');

const NAVIGATION_CURRENCY_BOX_ITEM_ID = 24000101;
const MAX_NAVIGATION_CURRENCY = 0x7fffffff;
const SYLPH_CAMPAIGN_CRUSADE_ITEM_ID = 208058;
const ORIGIN_RELIC_SET_CHOICE_ITEMS = new Map([
  [1210009, 1], // Nether Saintbone: one random relic from SuitEffect 1.
  [1210019, 2], // Torment Thornblood: one random relic from SuitEffect 2.
]);
const ORIGIN_RELIC_SELECT_ITEMS = new Map([
  [1210007, 1], // Nether Saintbone Source I: select one relic from SuitEffect 1.
  [1210017, 2], // Torment Thornblood Source I: select one relic from SuitEffect 2.
]);
const MAX_UI_PLAY_SWEEP_BONUS = 0x7fffffff;

function resourceBalanceFor(gameState, resource) {
  if (resource === 'gold') return nonNegativeInt(gameState.gold);
  if (resource === 'balens') return nonNegativeInt(gameState.balens ?? gameState.point);
  if (resource === 'boundBalens') return nonNegativeInt(gameState.boundBalens ?? gameState.giftToken);
  if (resource === 'experience') return nonNegativeInt(gameState.gp);
  if (resource === 'honor') return nonNegativeInt(gameState.geste ?? gameState.honor);
  return 0;
}

function consumeBagStack(inventory, position, bagType, count) {
  const next = inventory.map((entry) => ({ ...entry }));
  const index = next.findIndex((entry) => Number(entry.pos) === Number(position)
    && Number(entry.bagType ?? 1) === Number(bagType)
    && (Number(entry.objectId) || 0) === 0);
  if (index < 0 || Number(next[index].count) < count) return null;
  next[index].count = Math.max(0, Number(next[index].count) - count);
  if (next[index].count === 0) next.splice(index, 1);
  return next;
}

function useNavigationCurrencyBox(account, request, template) {
  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const count = Math.floor(Number(request && request.count) || 1);
  const item = inventory.find((entry) => Number(entry.pos) === Number(request && request.pos)
    && Number(entry.bagType ?? 1) === bagType);
  const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
  if (bagType !== 1 || !Number.isInteger(count) || count < 1 || count > available) {
    return { ok: false, reason: 'insufficient-count' };
  }

  const coinsPerBox = Math.floor(Number(template && template.Property2) || 0);
  const requestedCoins = coinsPerBox * count;
  if (!Number.isSafeInteger(requestedCoins) || requestedCoins < 1) {
    return { ok: false, reason: 'invalid-navigation-currency-box' };
  }

  const navigation = gameState.navigation && typeof gameState.navigation === 'object'
    ? gameState.navigation : {};
  const currentCoins = Math.max(0, Math.floor(Number(navigation.currency) || 0));
  if (currentCoins + requestedCoins > MAX_NAVIGATION_CURRENCY) {
    return { ok: false, reason: 'navigation-currency-cap' };
  }

  const nextInventory = consumeBagStack(inventory, request.pos, bagType, count);
  if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
  account.gameState = {
    ...gameState,
    inventory: nextInventory,
    navigation: { ...navigation, currency: currentCoins + requestedCoins },
  };
  return {
    ok: true,
    resource: 'navigation-currency',
    consumed: count,
    amountAdded: requestedCoins,
    currencyAdded: requestedCoins,
    gradeBefore: Number(account.grade) || 1,
    gradeAfter: Number(account.grade) || 1,
  };
}

function useGuardActivationCard(account, item, request, template, options = {}) {
  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const count = Math.floor(Number(request && request.count) || 1);
  const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
  const guardId = Math.floor(Number(template.Property1) || 0);
  const shardTemplateId = Math.floor(Number(template.Property2) || 0);
  const shardsPerDuplicate = Math.floor(Number(template.Property3) || 0);
  const config = options.guardMasteryConfig || {};
  const guardTemplates = Array.isArray(config.templates) ? config.templates : [];
  const guards = Array.isArray(gameState.guardMasteryGuards)
    ? gameState.guardMasteryGuards.map((guard) => ({
      ...guard,
      equipInfos: Array.isArray(guard.equipInfos)
        ? guard.equipInfos.map((equip) => ({ ...equip })) : [],
    })) : [];

  if (!Number.isInteger(count) || count < 1 || count > available) {
    return { ok: false, reason: 'insufficient-count' };
  }
  if (!guardId || !shardTemplateId || shardsPerDuplicate < 1
    || !guardTemplates.some((entry) => Number(entry.TemplateId) === guardId)) {
    return { ok: false, reason: 'invalid-guard-card-config' };
  }

  const alreadyOwned = guards.some((guard) => Number(guard.guardId) === guardId);
  const willActivate = !alreadyOwned;
  let activationRecord = null;
  if (willActivate) {
    const created = createActivatedGuardRecord(guardId, config);
    if (!created.ok) return { ...created, changed: false };
    activationRecord = created.guard;
  }

  const nextInventory = consumeBagStack(inventory, request.pos, 1, count);
  if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
  const duplicateCount = count - (willActivate ? 1 : 0);
  const shardsGranted = duplicateCount * shardsPerDuplicate;
  let rewardInventory = nextInventory;
  if (shardsGranted > 0) {
    const addItems = config.addItems;
    if (typeof addItems !== 'function') {
      return { ok: false, reason: 'guard-card-reward-config-missing' };
    }
    rewardInventory = addItems(nextInventory, shardTemplateId, shardsGranted);
    if (!rewardInventory) return { ok: false, reason: 'bag-full' };
  }

  if (activationRecord) guards.push(activationRecord);
  account.gameState = {
    ...gameState,
    inventory: rewardInventory,
    ...(activationRecord ? { guardMasteryGuards: guards } : {}),
  };
  return {
    ok: true,
    resource: 'guard-card',
    consumed: count,
    activatedGuardId: activationRecord ? guardId : 0,
    convertedCards: duplicateCount,
    shardTemplateId,
    shardsGranted,
    gradeBefore: Number(account.grade) || 1,
    gradeAfter: Number(account.grade) || 1,
  };
}

function openItemDrops(account, item, request, template, itemTemplates, options, selectReward) {
  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const requestedCount = Math.floor(Number(request && request.count) || 1);
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
  if (bagType !== 1 || !Number.isInteger(requestedCount) || requestedCount < 1
    || requestedCount > available) return { ok: false, reason: 'insufficient-count' };

  const dropId = Math.floor(Number(template.Property1) || Number(template.TemplateId));
  const dropRows = Array.isArray(options.dropItemRows) ? options.dropItemRows : [];
  let drops;
  if (selectReward) {
    const selections = Array.isArray(request && request.selectItemInfos) ? request.selectItemInfos : [];
    if (selections.length !== 1 || Math.floor(Number(selections[0] && selections[0].count)) !== requestedCount) {
      return { ok: false, reason: 'selection-required' };
    }
    const selected = selectExplicitDropItemByRowId(dropId, dropRows, selections[0].pos);
    if (!selected) return { ok: false, reason: 'invalid-reward-selection' };
    drops = [{ ...selected, count: selected.count * requestedCount }];
  } else {
    drops = [];
    const random = typeof options.random === 'function' ? options.random : Math.random;
    for (let index = 0; index < requestedCount; index += 1) {
      const selected = selectDropItemsById(dropId, dropRows, random);
      if (!selected || selected.length === 0) return { ok: false, reason: 'item-drop-table-missing' };
      drops.push(...selected);
    }
  }

  const originRelicSet = ORIGIN_RELIC_SELECT_ITEMS.get(Number(template.TemplateId));
  if (selectReward && originRelicSet) {
    const tables = options.originRelicTables;
    if (!tables || !Array.isArray(tables.equipRows) || !tables.equipRows.length) {
      return { ok: false, reason: 'origin-relic-config-unavailable' };
    }
    const selectedTemplateId = Number(drops[0] && drops[0].itemId) || 0;
    const selectedTemplate = tables.equipRows.find((row) => Number(row.TemplateId) === selectedTemplateId
      && Number(row.SuitEffect) === originRelicSet);
    if (!selectedTemplate || drops.length !== 1) {
      return { ok: false, reason: 'invalid-reward-selection' };
    }
    let relicState = gameState.originRelic ? { originRelic: gameState.originRelic } : {};
    const changedEquip = [];
    for (let index = 0; index < requestedCount; index += 1) {
      const granted = grantOriginRelicTemplate(relicState, selectedTemplateId, tables,
        typeof options.random === 'function' ? options.random : Math.random);
      if (!granted.ok) return { ok: false, reason: granted.reason || 'origin-relic-grant-failed' };
      relicState = { originRelic: granted.state };
      changedEquip.push(granted.entry);
    }
    const nextInventory = consumeBagStack(inventory, request.pos, bagType, requestedCount);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = {
      ...gameState,
      inventory: nextInventory,
      originRelic: relicState.originRelic,
    };
    return {
      ok: true,
      resource: 'origin-relic-choice',
      consumed: requestedCount,
      changedEquip,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }

  const granted = grantCampaignDrops(
    account,
    drops,
    itemTemplates,
    options.bagCapacity,
    [{ itemId: Number(template.TemplateId), count: requestedCount }],
  );
  if (!granted.ok) return granted;
  const grade = Number(account.grade) || 1;
  const runeShardsAdded = drops.reduce((total, drop) => (
    Number(drop && drop.itemId) === RUNE_GEM_SHARD_ITEM_ID
      ? total + Math.max(0, Math.floor(Number(drop.count) || 0)) : total
  ), 0);
  return {
    ok: true,
    resource: 'item',
    consumed: requestedCount,
    rewardItems: granted.rewards,
    runeShardsAdded,
    gradeBefore: grade,
    gradeAfter: grade,
  };
}

function giftRose(account, item, request, template, options) {
  const count = Math.floor(Number(request && request.count) || 1);
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
  const recipientId = Math.floor(Number(request && request.friendId) || 0);
  const recipient = typeof options.findAccountById === 'function'
    ? options.findAccountById(recipientId) : null;
  if (bagType !== 1 || !Number.isInteger(count) || count < 1 || count > available) {
    return { ok: false, reason: 'insufficient-count' };
  }
  if (!recipient || recipient.hasCharacter === false || recipientId === Number(account.userId)) {
    return { ok: false, reason: 'relationship-target-not-found' };
  }

  const charmAdded = Math.max(0, Math.floor(Number(template.Property1) || 0)) * count;
  const friendlinessAdded = Math.max(0, Math.floor(Number(template.Property2) || 0)) * count;
  const senderState = account.gameState || {};
  const recipientState = recipient.gameState || {};
  const senderRelations = { ...(senderState.socialFriendship || {}) };
  const recipientRelations = { ...(recipientState.socialFriendship || {}) };
  const senderKey = String(recipientId);
  const recipientKey = String(account.userId);
  const currentPoints = Math.max(
    0,
    Math.floor(Number(senderRelations[senderKey]) || 0),
    Math.floor(Number(recipientRelations[recipientKey]) || 0),
  );
  const nextPoints = currentPoints + friendlinessAdded;
  senderRelations[senderKey] = nextPoints;
  recipientRelations[recipientKey] = nextPoints;

  const nextInventory = consumeBagStack(inventory, request.pos, bagType, count);
  if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
  account.gameState = { ...senderState, inventory: nextInventory, socialFriendship: senderRelations };
  recipient.gameState = {
    ...recipientState,
    socialFriendship: recipientRelations,
    socialCharm: Math.max(0, Math.floor(Number(recipientState.socialCharm) || 0)) + charmAdded,
  };
  return {
    ok: true,
    resource: 'relationship-rose',
    consumed: count,
    charmAdded,
    friendlinessAdded,
    friendshipTotal: nextPoints,
    recipientAccount: recipient,
    gradeBefore: Number(account.grade) || 1,
    gradeAfter: Number(account.grade) || 1,
  };
}

function useBagItemForAccount(
  account, request, itemTemplates, playerGradeExp, maxStamina = MAX_STORED_STAMINA, options = {},
) {
  if (!account) return { ok: false, reason: 'account-not-found' };

  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const requestedBagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const requestedPosition = Number(request && request.pos);
  // Bag type 0 is the Blacksmith staging area. Reject it before slot lookup so
  // a staged item cannot alias and consume a different main-bag item at the
  // same position.
  if (!Number.isInteger(requestedBagType) || requestedBagType !== 1) {
    return { ok: false, reason: 'unsupported-bag-type' };
  }
  const item = inventory.find((entry) => Number(entry.pos) === requestedPosition
    && Number(entry.bagType ?? 1) === requestedBagType);
  const template = item && itemTemplates && itemTemplates.get(Number(item.templateId));
  const requiredGrade = Math.max(0, Math.floor(Number(template && template.NeedGrades) || 0));
  if (template && (Number(account.grade) || 1) < requiredGrade) {
    return { ok: false, reason: 'character-level-too-low' };
  }
  if (template && Number(template.TemplateId) === 208088) {
    if (!options.guardExpeditionConfig) {
      return { ok: false, reason: 'expedition-config-unavailable' };
    }
    return useExpeditionOrder(account, request, options.guardExpeditionConfig, options.nowMs);
  }
  if (template && Number(template.TemplateId) === ARENA_TOKEN_ID) {
    if (!options.guardArenaConfig) {
      return { ok: false, reason: 'arena-config-unavailable' };
    }
    return useArenaChallengeOrder(account, request, options.guardArenaConfig, options.nowMs);
  }
  if (template && Number(template.TemplateId) === NAVIGATION_CURRENCY_BOX_ITEM_ID) {
    return useNavigationCurrencyBox(account, request, template);
  }
  if (template && Number(template.MasterType) === 4 && Number(template.SonType) === 306) {
    return activateSylphFromSeal(account, request, {
      itemTemplates,
      petTemplates: options.petTemplates,
    });
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 223) {
    const result = activateAvatarFrameItem(
      inventory,
      request,
      template,
      gameState.ownedAvatarFrames,
    );
    if (!result.ok) return result;
    const grade = Number(account.grade) || 1;
    account.gameState = {
      ...gameState,
      inventory: result.inventory,
      ownedAvatarFrames: result.ownedAvatarFrames,
    };
    return {
      ...result,
      gradeBefore: grade,
      gradeAfter: grade,
    };
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 228) {
    return activateAvatarItem(account, request, template, options.avatarRows);
  }
  if (template && ORIGIN_RELIC_SET_CHOICE_ITEMS.has(Number(template.TemplateId))) {
    const tables = options.originRelicTables;
    if (!tables || !Array.isArray(tables.equipRows) || !tables.equipRows.length) {
      return { ok: false, reason: 'origin-relic-config-unavailable' };
    }
    const count = Math.floor(Number(request && request.count) || 1);
    const bagType = request && request.bagType !== undefined && request.bagType !== null
      ? Number(request.bagType) : 1;
    const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
    if (bagType !== 1 || !Number.isInteger(count) || count < 1 || count > available) {
      return { ok: false, reason: 'insufficient-count' };
    }
    const suitId = ORIGIN_RELIC_SET_CHOICE_ITEMS.get(Number(template.TemplateId));
    const choices = tables.equipRows.filter((row) => Number(row.SuitEffect) === suitId);
    if (!choices.length) return { ok: false, reason: 'origin-relic-set-unavailable' };
    const random = typeof options.random === 'function' ? options.random : Math.random;
    let relicGameState = { ...gameState };
    let relicState = relicGameState.originRelic ? { originRelic: relicGameState.originRelic } : {};
    const changedEquip = [];
    for (let index = 0; index < count; index += 1) {
      const sample = Math.max(0, Math.min(0.999999999999, Number(random()) || 0));
      const selected = choices[Math.floor(sample * choices.length)];
      const granted = grantOriginRelicTemplate(relicState, selected.TemplateId, tables, random);
      if (!granted.ok) return { ok: false, reason: granted.reason || 'origin-relic-grant-failed' };
      relicState = { originRelic: granted.state };
      changedEquip.push(granted.entry);
    }
    const nextInventory = consumeBagStack(inventory, requestedPosition, requestedBagType, count);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = {
      ...gameState,
      inventory: nextInventory,
      originRelic: relicState.originRelic,
    };
    return {
      ok: true,
      resource: 'origin-relic-choice',
      consumed: count,
      changedEquip,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }
  if (template && Number(template.MasterType) === 2
    && [1101, 1102].includes(Number(template.SonType))) {
    return useGuardActivationCard(account, item, request, template, options);
  }
  if (template && Number(template.MasterType) === 2 && [221, 224].includes(Number(template.SonType))) {
    return unlockAppellFromItem(account, request, template, options.appellTemplates, options.nowMs);
  }
  // Both release random-box families use the same weighted drop-table flow.
  // SonType 207 includes the Cosmos Deluxe and Supreme chests; leaving it out
  // made the HUD reject them as unsupported before the chest was consumed.
  if (template && Number(template.MasterType) === 2 && [206, 207].includes(Number(template.SonType))) {
    return openItemDrops(account, item, request, template, itemTemplates, options, false);
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 416) {
    return openItemDrops(account, item, request, template, itemTemplates, options, true);
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 218) {
    return activateMountCard(account, request, template, options.mountTemplates,
      options.nowMs, options.mountExpRows);
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 217) {
    return giftRose(account, item, request, template, options);
  }
  if (template && Number(template.TemplateId) === SYLPH_CAMPAIGN_CRUSADE_ITEM_ID) {
    const count = Math.floor(Number(request && request.count) || 1);
    const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
    if (!Number.isInteger(count) || count < 1 || count > available) {
      return { ok: false, reason: 'insufficient-count' };
    }
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const today = new Date(Math.max(0, nowMs - 5 * 60 * 60 * 1000)).toISOString().slice(0, 10);
    const progress = gameState.uiPlayProgress && typeof gameState.uiPlayProgress === 'object'
      ? gameState.uiPlayProgress : {};
    const sameDay = String(progress.dailyDate || '') === today;
    const dailySweepCount = sameDay
      ? Math.max(0, Math.floor(Number(progress.dailySweepCount) || 0)) : 0;
    const dailySweepBonusCount = sameDay
      ? Math.max(0, Math.floor(Number(progress.dailySweepBonusCount) || 0)) : 0;
    if (dailySweepBonusCount + count > MAX_UI_PLAY_SWEEP_BONUS) {
      return { ok: false, reason: 'attempt-limit' };
    }
    const nextInventory = consumeBagStack(inventory, requestedPosition, requestedBagType, count);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = {
      ...gameState,
      inventory: nextInventory,
      uiPlayProgress: {
        ...progress,
        dailyDate: today,
        dailySweepCount,
        dailySweepBonusCount: dailySweepBonusCount + count,
        plays: { ...(progress.plays || {}) },
      },
    };
    return {
      ok: true,
      resource: 'ui-play-reward-attempt',
      consumed: count,
      attemptsAdded: count,
      dailySweepCount,
      dailySweepBonusCount: dailySweepBonusCount + count,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }
  const rewardAttemptCampaignId = campaignRewardAttemptCampaignIdForItem(template);
  if (rewardAttemptCampaignId) {
    const count = Math.floor(Number(request && request.count) || 1);
    const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
    if (!Number.isInteger(count) || count < 1 || count > available) {
      return { ok: false, reason: 'insufficient-count' };
    }
    const granted = grantCampaignRewardAttempts(
      gameState, rewardAttemptCampaignId, count, options.nowMs,
    );
    if (!granted.ok) return granted;
    const nextInventory = consumeBagStack(inventory, requestedPosition, requestedBagType, count);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = { ...granted.gameState, inventory: nextInventory };
    return {
      ok: true,
      resource: 'campaign-reward-attempt',
      campaignId: rewardAttemptCampaignId,
      consumed: count,
      attemptsAdded: count,
      campaignCount: granted.attempts.campaignCount,
      campaignMaxcount: granted.attempts.campaignMaxcount,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }
  if (template && Number(template.TemplateId) === EMPIRE_CRUSADE_ITEM_ID) {
    const count = Math.floor(Number(request && request.count) || 1);
    const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
    if (!Number.isInteger(count) || count < 1 || count > available) {
      return { ok: false, reason: 'insufficient-count' };
    }
    const granted = grantMultiplayerCampaignAttempts(gameState, count, options.nowMs);
    if (!granted.ok) return granted;
    const nextInventory = consumeBagStack(inventory, requestedPosition, requestedBagType, count);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = { ...granted.gameState, inventory: nextInventory };
    return {
      ok: true,
      resource: 'dungeon-reward-attempt',
      consumed: count,
      attemptsAdded: count,
      campaignCount: granted.attempts.campaignCount,
      campaignMaxcount: granted.attempts.campaignMaxcount,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }
  if (template && Number(template.TemplateId) === 2131055) {
    const count = Math.floor(Number(request && request.count) || 1);
    const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
    if (count !== 1 || available < 1) return { ok: false, reason: 'insufficient-count' };
    const nextInventory = consumeBagStack(inventory, requestedPosition, requestedBagType, 1);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = { ...gameState, inventory: nextInventory };
    return {
      ok: true,
      resource: 'wilds-fog',
      consumed: 1,
      durationSeconds: 20,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 201) {
    const count = Math.floor(Number(request && request.count) || 1);
    const available = Math.max(0, Math.floor(Number(item && item.count) || 0));
    if (requestedBagType !== 1 || count !== 1 || available < count) {
      return { ok: false, reason: 'insufficient-count' };
    }
    const activated = activateItemBuff(gameState, template, count, options.nowMs);
    if (!activated.ok) return activated;
    const nextInventory = consumeBagStack(inventory, requestedPosition, requestedBagType, count);
    if (!nextInventory) return { ok: false, reason: 'insufficient-count' };
    account.gameState = { ...gameState, inventory: nextInventory, itemBuffs: activated.itemBuffs };
    return {
      ok: true,
      resource: 'item-buff',
      consumed: count,
      itemBuff: activated.buff,
      gradeBefore: Number(account.grade) || 1,
      gradeAfter: Number(account.grade) || 1,
    };
  }
  if (template && Number(template.MasterType) === 2 && Number(template.SonType) === 402
    && [4020002, 4020003].includes(Number(template.TemplateId))) {
    return useRuneGemEnergy(account, request, template, {
      ...(options.runeEnergy || {}),
      nowMs: options.nowMs,
    });
  }
  if (template && Number(template.TemplateId) === 2130005) {
    return useEnhancedBountyScroll(
      account,
      request,
      template,
      options.rewardTemplateRows,
      options,
    );
  }
  const resource = bagItemResourceType(template);
  const storedStamina = gameState.weary;
  const stamina = storedStamina === null || storedStamina === undefined
    || !Number.isFinite(Number(storedStamina))
    ? NORMAL_STAMINA_CAP
    : Math.max(0, Math.min(maxStamina, Math.floor(Number(storedStamina))));
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const today = honorDayKey(nowMs);
  const honorDay = honorEarnedToday(gameState, nowMs);
  const honorUpperLimit = Number.isFinite(Number(options.honorUpperLimit))
    ? Math.max(0, Math.floor(Number(options.honorUpperLimit)))
    : honorUpperLimitForGrade(account.grade, options.honorUpperLimitConfig);
  const honorDailyLimit = Number.isFinite(Number(options.honorDailyLimit))
    ? Math.max(0, Math.floor(Number(options.honorDailyLimit)))
    : DEFAULT_HONOR_DAILY_LIMIT;

  const result = usePlayerBagItem(inventory, request, template, {
    stamina,
    maxStamina,
    resourceBalance: resourceBalanceFor(gameState, resource),
    honorUpperLimit,
    honorDailyLimit,
    honorEarnedToday: honorDay,
  });
  if (!result.ok) return result;

  const nextState = { ...gameState, inventory: result.inventory };
  // Clamp item-granted currencies to the safe cap (never over INT32_MAX).
  if (result.goldAdded) nextState.gold = clampCurrency(resourceBalanceFor(gameState, 'gold') + result.goldAdded);
  if (result.balensAdded) nextState.balens = clampCurrency(resourceBalanceFor(gameState, 'balens') + result.balensAdded);
  if (result.boundBalensAdded) {
    nextState.boundBalens = clampCurrency(resourceBalanceFor(gameState, 'boundBalens') + result.boundBalensAdded);
  }
  if (result.honorAdded) {
    nextState.geste = resourceBalanceFor(gameState, 'honor') + result.honorAdded;
    nextState.gesteDay = honorDay + result.honorAdded;
    nextState.gesteDayKey = today;
  }
  if (result.resource === 'stamina') nextState.weary = result.stamina;

  const gradeBefore = Number(account.grade) || 1;
  account.gameState = nextState;
  if (result.experienceAdded) {
    applyPlayerExperience(account, result.experienceAdded, playerGradeExp);
  }

  return {
    ...result,
    gradeBefore,
    gradeAfter: Number(account.grade) || gradeBefore,
    honorDay: result.honorAdded ? honorDay + result.honorAdded : honorDay,
  };
}

module.exports = { useBagItemForAccount };
