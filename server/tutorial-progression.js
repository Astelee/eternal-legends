'use strict';

const { equipmentPositionsForTemplate, isEquipmentAllowed } = require('./inventory');
const { clampCurrency } = require('./currencies');

function applyPlayerExperience(account, amount, playerGradeExp) {
  if (!account) return 0;
  const gameState = { ...(account.gameState || {}) };
  let grade = Math.max(1, Number(account.grade) || 1);
  // Guild Tree EXP boosts are applied by the Tree's timed reward handler only;
  // they must not multiply unrelated campaign, quest, or item EXP.
  let gp = Math.max(0, Number(gameState.gp) || 0) + Math.max(0, Number(amount) || 0);
  while (grade < 1000) {
    const nextGradeRequirement = playerGradeExp.get(grade + 1);
    if (!nextGradeRequirement || nextGradeRequirement <= 0 || gp < nextGradeRequirement) break;
    gp -= nextGradeRequirement;
    grade += 1;
  }
  account.grade = grade;
  account.gameState = { ...gameState, gp };
  return grade;
}

function nextInventoryId(inventory) {
  return inventory.reduce((max, item) => Math.max(max, Number(item && item.id) || 0), 0) + 1;
}

function addToBag(inventory, templateId, count, itemTemplates, capacity = 100) {
  let remaining = Math.max(0, Math.floor(Number(count) || 0));
  if (!remaining) return true;
  const template = itemTemplates && itemTemplates.get(Number(templateId));
  const maxCount = Math.max(1, Math.floor(Number(template && template.MaxCount) || 99));
  const bagItems = () => inventory.filter((item) => Number(item.bagType ?? 1) === 1
    && (Number(item.objectId) || 0) === 0);

  for (const existing of bagItems()) {
    if (Number(existing.templateId) !== Number(templateId)) continue;
    const room = Math.max(0, maxCount - Math.max(0, Number(existing.count) || 0));
    const added = Math.min(room, remaining);
    existing.count = (Number(existing.count) || 0) + added;
    remaining -= added;
    if (!remaining) return true;
  }

  const occupied = new Set(bagItems().map((item) => Number(item.pos)));
  for (let pos = 0; pos < capacity && remaining > 0; pos += 1) {
    if (occupied.has(pos)) continue;
    const stack = Math.min(maxCount, remaining);
    inventory.push({ id: nextInventoryId(inventory), templateId: Number(templateId), count: stack, bagType: 1, objectId: 0, pos });
    occupied.add(pos);
    remaining -= stack;
  }
  return remaining === 0;
}

function equipRewardItem(account, inventory, templateId, count, itemTemplates) {
  if (!itemTemplates || count <= 0) return 0;
  const itemTemplate = itemTemplates.get(Number(templateId));
  const options = { job: Number(account.job), sex: Number(account.sex), grade: Number(account.grade) };
  if (!isEquipmentAllowed(itemTemplate, options)) return 0;
  const heroId = Number(account.userId) || 0;
  if (!heroId) return 0;
  const validPositions = equipmentPositionsForTemplate(itemTemplate);
  const occupied = new Set(inventory.filter((item) => Number(item.bagType ?? 1) === 4
    && (Number(item.objectId) || 0) === heroId).map((item) => Number(item.pos)));
  const pos = validPositions.find((candidate) => !occupied.has(candidate));
  if (pos === undefined) return 0;
  inventory.push({
    id: nextInventoryId(inventory),
    templateId: Number(templateId),
    count: 1,
    bagType: 4,
    objectId: heroId,
    pos,
  });
  return 1;
}

function applyTutorialQuestRewards(
  account,
  template,
  playerGradeExp,
  questGoods,
  requestedRewardItemId = 0,
  itemTemplates = null,
  bagCapacity = 100,
) {
  const empty = { gold: 0, crystals: 0, experience: 0, repute: 0, consortiaOffer: 0, strategy: 0, items: [], equippedItems: [] };
  if (!account || !template) return { ...empty, ok: false, reason: 'missing-account-or-quest' };

  const unsupportedRewardFields = [
    'RewardMoney', 'RewardHeroGP', 'RewardDower',
  ].filter((field) => Number(template[field]) > 0);
  if (unsupportedRewardFields.length) {
    return { ...empty, ok: false, reason: 'unsupported-reward-field', unsupportedRewardFields };
  }

  const eligible = (Array.isArray(questGoods) ? questGoods : []).filter((row) => (
    Number(row.TemplateId) === Number(template.TemplateId)
    && (Number(row.ToJob) === 0 || Number(row.ToJob) === Number(account.job))
  ));
  const fixedRewards = eligible.filter((row) => Number(row.IsSelect) !== 1);
  const selectableRewards = eligible.filter((row) => Number(row.IsSelect) === 1);
  const requestedId = Number(requestedRewardItemId) || 0;
  const selectedReward = selectableRewards.find((row) => Number(row.RewardItemID) === requestedId);
  if (selectableRewards.length && !selectedReward) {
    return { ...empty, ok: false, reason: 'reward-selection-required' };
  }
  const rewards = [...fixedRewards, ...(selectedReward ? [selectedReward] : [])];

  // Work on a copy so a full bag or invalid selected reward cannot leave a
  // partial currency/item grant behind while the quest remains unclaimed.
  const working = {
    ...account,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((item) => ({ ...item }))
        : [],
    },
  };
  const gameState = { ...working.gameState };
  const gold = Math.max(0, Math.floor(Number(template.RewardGold) || 0));
  const crystals = Math.max(0, Math.floor(Number(template.RewardCrystal) || 0));
  const experience = Math.max(0, Math.floor(Number(template.RewardPlayGP) || 0));
  const repute = Math.max(0, Math.floor(Number(template.RewardPlayerOffer) || 0));
  const consortiaOffer = Math.max(0, Math.floor(Number(template.RewardConsortiaOffer) || 0));
  const strategy = Math.max(0, Math.floor(Number(template.RewardStrategy) || 0));
  // Clamp the quest-reward gold to the safe currency cap: a maxed account
  // must not gain gold on top of the cap (Neide's gold went 5,000 over it).
  gameState.gold = clampCurrency(Math.max(0, Number(gameState.gold) || 0) + gold);
  gameState.crystals = Math.max(0, Number(gameState.crystals) || 0) + crystals;
  gameState.repute = Math.max(0, Number(gameState.repute ?? gameState.playerOffer) || 0) + repute;
  gameState.consortiaOffer = Math.max(0, Number(gameState.consortiaOffer) || 0) + consortiaOffer;
  gameState.consortiaTotaloffer = Math.max(0, Number(gameState.consortiaTotaloffer) || 0) + consortiaOffer;
  gameState.strategy = Math.max(0, Number(gameState.strategy) || 0) + strategy;
  working.gameState = gameState;
  applyPlayerExperience(working, experience, playerGradeExp);

  const inventory = working.gameState.inventory;
  const items = [];
  const equippedItems = [];
  for (const reward of rewards) {
    const templateId = Number(reward.RewardItemID);
    const count = Math.max(0, Math.floor(Number(reward.RewardItemCount) || 0));
    if (!Number.isInteger(templateId) || templateId === 0 || count <= 0) continue;
    if (itemTemplates && !itemTemplates.has(templateId)) {
      return { ...empty, ok: false, reason: 'reward-item-template-missing', templateId };
    }
    const equippedCount = equipRewardItem(working, inventory, templateId, count, itemTemplates);
    if (equippedCount) equippedItems.push({ templateId, count: equippedCount });
    if (!addToBag(inventory, templateId, count - equippedCount, itemTemplates, bagCapacity)) {
      return { ...empty, ok: false, reason: 'reward-bag-full', templateId };
    }
    items.push({ templateId, count });
  }

  account.grade = working.grade;
  account.gameState = working.gameState;
  return { gold, crystals, experience, repute, consortiaOffer, strategy, items, equippedItems };
}

function equipClaimedQuestRewardItems(account, itemTemplates, questGoods, templateId) {
  if (!account || !itemTemplates) return { changed: false, equippedItems: [] };
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? [...account.gameState.inventory]
    : [];
  const rewards = (Array.isArray(questGoods) ? questGoods : []).filter((row) => (
    Number(row.TemplateId) === Number(templateId)
    && (Number(row.ToJob) === 0 || Number(row.ToJob) === Number(account.job))
  ));
  const equippedItems = [];
  for (const reward of rewards) {
    const templateIdForItem = Number(reward.RewardItemID);
    const itemTemplate = itemTemplates.get(templateIdForItem);
    const options = { job: Number(account.job), sex: Number(account.sex), grade: Number(account.grade) };
    if (!isEquipmentAllowed(itemTemplate, options)) continue;
    const heroId = Number(account.userId) || 0;
    if (!heroId) continue;
    const validPositions = equipmentPositionsForTemplate(itemTemplate);
    const alreadyEquipped = inventory.some((item) => Number(item.templateId) === templateIdForItem
      && Number(item.bagType ?? 1) === 4
      && (Number(item.objectId) || 0) === heroId);
    if (alreadyEquipped) continue;
    const occupied = new Set(inventory.filter((item) => Number(item.bagType ?? 1) === 4
      && (Number(item.objectId) || 0) === heroId).map((item) => Number(item.pos)));
    const pos = validPositions.find((candidate) => !occupied.has(candidate));
    if (pos === undefined) continue;
    const bagIndex = inventory.findIndex((item) => Number(item.templateId) === templateIdForItem
      && Number(item.bagType ?? 1) === 1
      && (Number(item.objectId) || 0) === 0
      && Number(item.count) > 0);
    if (bagIndex < 0) continue;
    const item = inventory[bagIndex];
    if (Number(item.count) === 1) {
      item.bagType = 4;
      item.objectId = heroId;
      item.pos = pos;
    } else {
      item.count = Number(item.count) - 1;
      inventory.push({
        id: nextInventoryId(inventory),
        templateId: templateIdForItem,
        count: 1,
        bagType: 4,
        objectId: heroId,
        pos,
      });
    }
    equippedItems.push({ templateId: templateIdForItem, count: 1 });
  }
  if (equippedItems.length) {
    account.gameState = { ...(account.gameState || {}), inventory };
  }
  return { changed: equippedItems.length > 0, equippedItems };
}

function tutorialQuestRewardUpdatePlan(rewards = {}) {
  const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;
  const items = Array.isArray(rewards.items) ? rewards.items : [];
  const equippedItems = Array.isArray(rewards.equippedItems) ? rewards.equippedItems : [];
  return {
    playerInfo: positive(rewards.experience) || positive(rewards.balens) || positive(rewards.boundBalens)
      || positive(rewards.repute) || positive(rewards.consortiaOffer) || positive(rewards.strategy),
    castleYield: positive(rewards.gold) || positive(rewards.crystals),
    bag: items.some((item) => positive(item && item.templateId) && positive(item && item.count)),
    heroInfo: equippedItems.some((item) => positive(item && item.templateId) && positive(item && item.count)),
  };
}

module.exports = {
  applyPlayerExperience,
  applyTutorialQuestRewards,
  equipClaimedQuestRewardItems,
  tutorialQuestRewardUpdatePlan,
};
