'use strict';

const {
  selectCampaignNodeDrops,
  selectCampaignBattleDrops,
  campaignBattleClientVisibleDrops,
  selectCampaignNodeParamReward,
} = require('./campaign-drops');
const { isHallOfHeroesCampaign } = require('./multiplayer-campaign-attempts');

function isVisibleItem(itemId, itemTemplates) {
  const id = Math.floor(Number(itemId));
  const template = itemTemplates instanceof Map ? itemTemplates.get(id) : null;
  return id > 0 && Boolean(template && String(template.Icon || '').trim());
}

// One draw from a campaign's release catalog (`t_s_campaign` Item):
// a single visible item x1, bound. This is the last step of the Hall
// chest fallback below, and the battle loot of a final boss with no
// drop lines of its own (the Chaotic Gate, 227107/228107/234107) —
// including in Inferno (9213), which sits outside isHallOfHeroesCampaign
// and so never reaches the fallback. Kept separate so both paths draw
// from the same catalog with the same rules.
function selectHallOfHeroesCatalogDrop(campaignItems, itemTemplates, random = Math.random) {
  const visible = (itemId) => isVisibleItem(itemId, itemTemplates);
  const catalogItems = Array.isArray(campaignItems) ? campaignItems : [];
  const visibleCatalogItems = [...new Set(catalogItems.map(Number).filter(visible))];
  if (!visibleCatalogItems.length) return [];
  const index = Math.min(visibleCatalogItems.length - 1,
    Math.floor(Math.max(0, Number(random()) || 0) * visibleCatalogItems.length));
  return [{ itemId: visibleCatalogItems[index], count: 1, isBind: true }];
}

function selectHallOfHeroesBattleDrops(nodeId, dropConditions, dropItems, itemTemplates,
  random = Math.random) {
  const visible = (itemId) => isVisibleItem(itemId, itemTemplates);
  const drops = selectCampaignBattleDrops(nodeId, dropConditions, dropItems, random, {
    ensureAtLeastOne: true,
    ensureAtLeastOneVisible: true,
    isVisibleItem: visible,
  });
  return campaignBattleClientVisibleDrops(drops, itemTemplates);
}

// HoH maps include chest nodes whose release tables can resolve to Gold-only
// results. The client renders those as an empty Items popup. Keep the reward
// policy here, and only use this campaign's own configured chest/catalog data.
function selectHallOfHeroesChestDrops(context, preferredNode = null, mapId = 0, {
  dropConditions,
  dropItems,
  itemTemplates,
  random = Math.random,
} = {}) {
  if (!context || !isHallOfHeroesCampaign(context.campaignId)) return [];
  const visible = (itemId) => isVisibleItem(itemId, itemTemplates);
  const preferredId = Number(preferredNode && preferredNode.Id) || 0;
  const preferredMapId = Number(mapId || preferredNode && preferredNode.CampaignId) || 0;
  const chestNodes = (Array.isArray(context.nodes) ? context.nodes : [])
    .filter((row) => Number(row.MasterType) === 61
      && !/vip/i.test(String(row.NodeName_en || row.NodeName || '')));
  chestNodes.sort((left, right) => {
    const rank = (row) => (Number(row.Id) === preferredId ? 0
      : Number(row.CampaignId) === preferredMapId ? 1 : 2);
    return rank(left) - rank(right) || Number(left.Id) - Number(right.Id);
  });

  // When opening an actual chest, its own table/inline reward is authoritative.
  // Do not silently borrow another chest's specific reward if that node has no
  // visible item; use the campaign's release catalog fallback instead. A battle
  // reward fallback may use a chest from the same map as its source.
  const preferredIsChest = Number(preferredNode && preferredNode.MasterType) === 61;
  const candidates = preferredIsChest
    ? chestNodes.filter((row) => Number(row.Id) === preferredId)
    : chestNodes.filter((row) => Number(row.CampaignId) === preferredMapId);

  for (const chest of candidates) {
    const configured = selectCampaignNodeDrops(
      chest.Id, dropConditions, dropItems, random,
      { ensureAtLeastOne: true, ensureAtLeastOneVisible: true, isVisibleItem: visible },
    );
    const renderable = campaignBattleClientVisibleDrops(configured, itemTemplates);
    if (renderable.length) return renderable;

    const inline = selectCampaignNodeParamReward(chest, random);
    if (inline && visible(inline.itemId)) {
      return [{ itemId: Number(inline.itemId), count: Number(inline.count), isBind: Boolean(inline.isBind) }];
    }
  }

  const catalogItems = Array.isArray(context.campaign && context.campaign.Item)
    ? context.campaign.Item : [];
  return selectHallOfHeroesCatalogDrop(catalogItems, itemTemplates, random);
}

module.exports = {
  isVisibleItem,
  selectHallOfHeroesBattleDrops,
  selectHallOfHeroesChestDrops,
  selectHallOfHeroesCatalogDrop,
};
