'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  CAMPAIGN_GOLD_ITEM_ID,
  selectCampaignNodeDrop,
  selectCampaignNodeDrops,
  selectCampaignBattleDrops,
  selectCampaignCompletionDrops,
  hasCampaignBattleDropCondition,
  campaignBattleDropPosition,
  selectCampaignNodeParamReward,
  grantCampaignDrop,
  grantCampaignDrops,
} = require('./campaign-drops');
const { selectHallOfHeroesCatalogDrop } = require('./hall-of-heroes-drops');

function loadRows(name) {
  const directory = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(directory)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'))[name];
}

test('Worg Bronze Treasure Chest selects weighted Gold directly from the shipped drop tables', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const amounts = new Set();

  for (let index = 0; index < 5; index += 1) {
    const drop = selectCampaignNodeDrop(102104, dropConditions, dropItems, () => index / 5);
    assert.ok(drop);
    assert.equal(drop.dropId, 22000);
    assert.equal(drop.itemId, CAMPAIGN_GOLD_ITEM_ID);
    assert.equal(drop.weight, 50);
    amounts.add(drop.count);
  }

  assert.deepEqual([...amounts].sort((left, right) => left - right), [10000, 20000, 30000, 40000, 50000]);
  assert.equal(selectCampaignNodeDrop(102102, dropConditions, dropItems, () => 0), null,
    'the Worg mob is not wired to the chest drop condition');
});

test('campaign battles select their configured bound item drops using release appearance rates', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const worgDrops = selectCampaignBattleDrops(102102, dropConditions, dropItems, () => 0);
  assert.deepEqual(worgDrops, [
    { itemId: 2040101, count: 1, isBind: true },
    { itemId: 2040102, count: 1, isBind: true },
    { itemId: 2170001, count: 1, isBind: true },
    { itemId: 2127001, count: 1, isBind: true },
  ]);
  assert.deepEqual(selectCampaignBattleDrops(102102, dropConditions, dropItems, () => 0.999), [],
    'the shipped Worg drop chances do not guarantee items');
  assert.deepEqual(selectCampaignBattleDrops(102104, dropConditions, dropItems), [],
    'a campaign treasure node does not use the battle-mob drop condition');

  const mixedDrop = selectCampaignBattleDrops(7001, [
    { CondictionType: 4, DropId: 900, Para2: [7001] },
  ], [
    { DropId: 900, ItemId: 100, Data: 2, AppearType: 1, Random: 0, IsBind: 0 },
    { DropId: 900, ItemId: 101, Data: 1, AppearType: 3, Random: 5000, IsBind: 1 },
    { DropId: 900, ItemId: 102, Data: 3, AppearType: 4, Random: 500, IsBind: 1 },
  ], (() => {
    const rolls = [0.5, 0.49];
    return () => rolls.shift() ?? 0.999;
  })());
  assert.deepEqual(mixedDrop, [
    { itemId: 100, count: 2, isBind: false },
    { itemId: 102, count: 3, isBind: true },
  ], 'guaranteed, type-3, and type-4 rows use their shipped probability bases');
  assert.deepEqual(campaignBattleDropPosition([], { FixX: 120, FixY: 240 }), {},
    'no rolled loot means the client receives no map-chest location');
  assert.deepEqual(campaignBattleDropPosition([{ itemId: 2040101, count: 1 }], {
    FixX: 120, FixY: 240,
  }), { posX: 120, posY: 240 }, 'real loot retains its chest location');

});

test('every shipped campaign enemy drop can produce visible loot without an empty battle chest', () => {
  const campaignNodes = loadRows('t_s_campaigndata');
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const itemTemplates = new Map(loadRows('t_s_itemtemplate')
    .map((row) => [Number(row.TemplateId), row]));
  const linkedNodeIds = new Set();

  for (const condition of dropConditions.filter((row) => Number(row.CondictionType) === 4)) {
    for (const nodeId of String(condition.Para2 || '').split(',').map(Number)) {
      const node = campaignNodes.find((row) => Number(row.Id) === nodeId);
      if (!node) continue;
      linkedNodeIds.add(nodeId);

      const configuredRows = dropItems.filter((row) => Number(row.DropId) === Number(condition.DropId)
        && Number(row.Data) > 0
        && [1, 3, 4].includes(Number(row.AppearType)));
      assert.ok(configuredRows.length > 0,
        `campaign enemy ${nodeId} on map ${node.CampaignId} has configured battle loot`);
      assert.ok(configuredRows.some((row) => Number(row.ItemId) === CAMPAIGN_GOLD_ITEM_ID
        || (Number(row.ItemId) > 0
          && String((itemTemplates.get(Number(row.ItemId)) || {}).Icon || '').trim())),
      `campaign enemy ${nodeId} has at least one visible item or direct Gold reward`);

      const deterministicDrops = selectCampaignBattleDrops(
        nodeId, dropConditions, dropItems, () => 0,
      );
      assert.ok(deterministicDrops.length > 0,
        `campaign enemy ${nodeId} yields a reward on the deterministic success roll`);
      assert.ok(deterministicDrops.every((drop) => Number(drop.count) > 0
        && (Number(drop.itemId) === CAMPAIGN_GOLD_ITEM_ID
          || String((itemTemplates.get(Number(drop.itemId)) || {}).Icon || '').trim())),
      `campaign enemy ${nodeId} cannot roll an unresolved or empty chest item`);
    }
  }

  assert.equal(linkedNodeIds.size, 293,
    'the release-wide regression should cover every campaign battle-drop node');
});

test('drop-table AppearType 3 rows roll independently using the shipped 100,000 denominator', () => {
  const rows = [
    { DropId: 990, ItemId: 100, Data: 1, AppearType: 1, Random: 100, IsBind: 0 },
    { DropId: 990, ItemId: 101, Data: 1, AppearType: 4, Random: 100, IsBind: 1 },
    { DropId: 990, ItemId: 102, Data: 2, AppearType: 3, Random: 50000, IsBind: 1 },
  ];
  const successRolls = [0, 0.49999];
  assert.deepEqual(selectCampaignNodeDrops(7001, [
    { CondictionType: 22, DropId: 990, Para2: [7001] },
  ], rows, () => successRolls.shift()), [
    { itemId: 100, count: 1, weight: 100, isBind: false },
    { itemId: 101, count: 1, weight: 100, isBind: true },
    { itemId: 102, count: 2, weight: 50000, isBind: true },
  ]);

  const missRolls = [0, 0.5];
  assert.deepEqual(selectCampaignNodeDrops(7001, [
    { CondictionType: 22, DropId: 990, Para2: [7001] },
  ], rows, () => missRolls.shift()), [
    { itemId: 100, count: 1, weight: 100, isBind: false },
    { itemId: 101, count: 1, weight: 100, isBind: true },
  ], 'a type-3 miss keeps guaranteed and weighted drops claimable');
});

test('release campaign Mystery Boxes with type-3 bonus drops always produce claimable loot', () => {
  const campaignNodes = loadRows('t_s_campaigndata');
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const mysteryBoxes = campaignNodes.filter((node) => Number(node.MasterType) === 61
    && String(node.NodeName_en || node.NodeName || '').toLowerCase().includes('mystery box'));
  assert.ok(mysteryBoxes.length > 0);

  for (const node of mysteryBoxes) {
    const drops = selectCampaignNodeDrops(node.Id, dropConditions, dropItems, () => 0.999);
    assert.ok(Array.isArray(drops) && drops.length > 0,
      `Mystery Box ${node.Id} on map ${node.CampaignId} should return claimable rewards`);
    assert.ok(drops.every((drop) => Number(drop.count) > 0
      && (Number(drop.itemId) === CAMPAIGN_GOLD_ITEM_ID || Number(drop.itemId) > 0)),
    `Mystery Box ${node.Id} must not encode an empty reward`);
  }
});

test('Inner Temple Silver Treasure Chest uses its shipped weighted Gold and item rewards', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const itemTemplates = loadRows('t_s_itemtemplate');
  const choices = new Set();
  for (let index = 0; index < 5; index += 1) {
    const drop = selectCampaignNodeDrop(106110, dropConditions, dropItems, () => index / 5);
    assert.ok(drop);
    assert.equal(drop.dropId, 22101);
    assert.equal(drop.weight, 50);
    assert.equal(drop.isBind, true, 'the item and Gold drop rows are marked bound in release data');
    choices.add(`${drop.itemId}:${drop.count}`);
  }
  assert.deepEqual([...choices].sort(), [
    '-100:50000', '2040103:1', '2040104:1', '2040105:1', '208005:1',
  ]);

  const stone = itemTemplates.find((row) => Number(row.TemplateId) === 2040103);
  const account = { gameState: { gold: 0, inventory: [] } };
  const granted = grantCampaignDrop(account, {
    itemId: 2040103, count: 1, isBind: true,
  }, new Map([[Number(stone.TemplateId), stone]]));
  assert.equal(granted.ok, true);
  assert.deepEqual(account.gameState.inventory.map((item) => ({
    templateId: item.templateId, count: item.count, pos: item.pos, bind: item.bind,
  })), [{ templateId: 2040103, count: 1, pos: 0, bind: true }]);

  const fullAccount = { gameState: { gold: 12, inventory: [{
    id: 1, templateId: 100, count: 1, bagType: 1, objectId: 0, pos: 0,
  }] } };
  const rejected = grantCampaignDrop(fullAccount, {
    itemId: 2040103, count: 1, isBind: true,
  }, new Map([[Number(stone.TemplateId), stone]]), 1);
  assert.equal(rejected.reason, 'bag-full');
  assert.equal(fullAccount.gameState.gold, 12);
  assert.deepEqual(fullAccount.gameState.inventory, [{
    id: 1, templateId: 100, count: 1, bagType: 1, objectId: 0, pos: 0,
  }], 'an unplaceable item leaves the save unchanged');

  const unboundStack = { gameState: { inventory: [{
    id: 1, templateId: 2040103, count: 1, bagType: 1, objectId: 0, pos: 0, bind: false,
  }] } };
  const boundStackRejected = grantCampaignDrop(unboundStack, {
    itemId: 2040103, count: 1, isBind: true,
  }, new Map([[Number(stone.TemplateId), stone]]), 1);
  assert.equal(boundStackRejected.reason, 'bag-full');
  assert.equal(unboundStack.gameState.inventory[0].count, 1,
    'a bound campaign reward never changes the binding state of an existing unbound stack');
});

test('Inner Temple Mystery Box consumes a key and grants its fixed crystaloid plus one weighted stone', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const itemTemplates = new Map(loadRows('t_s_itemtemplate')
    .filter((row) => [208005, 2129001, 2040106, 2040107].includes(Number(row.TemplateId)))
    .map((row) => [Number(row.TemplateId), row]));
  const lowerRoll = selectCampaignNodeDrops(106112, dropConditions, dropItems, () => 0);
  const upperRoll = selectCampaignNodeDrops(106112, dropConditions, dropItems, () => 0.999);
  assert.deepEqual(lowerRoll.map((drop) => drop.itemId).sort((a, b) => a - b), [2040106, 2129001]);
  assert.deepEqual(upperRoll.map((drop) => drop.itemId).sort((a, b) => a - b), [2040107, 2129001]);
  assert.ok([...lowerRoll, ...upperRoll].every((drop) => drop.isBind));

  const account = { gameState: { inventory: [{
    id: 1, templateId: 208005, count: 1, bagType: 1, objectId: 0, pos: 0, bind: true,
  }] } };
  const opened = grantCampaignDrops(account, lowerRoll, itemTemplates, 3, [
    { itemId: 208005, count: 1 },
  ]);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.rewards.map((reward) => reward.itemId), [2129001, 2040106]);
  assert.deepEqual(account.gameState.inventory.map((item) => item.templateId).sort(), [2040106, 2129001]);
  assert.ok(account.gameState.inventory.every((item) => item.bind === true));

  const noKey = { gameState: { inventory: [] } };
  const rejected = grantCampaignDrops(noKey, lowerRoll, itemTemplates, 3, [
    { itemId: 208005, count: 1 },
  ]);
  assert.equal(rejected.reason, 'required-item-missing');
  assert.deepEqual(noKey.gameState.inventory, [], 'missing keys cannot grant rewards or mutate inventory');

  const noRoom = { gameState: { inventory: [
    { id: 1, templateId: 208005, count: 1, bagType: 1, objectId: 0, pos: 0, bind: true },
    { id: 2, templateId: 999, count: 1, bagType: 1, objectId: 0, pos: 1, bind: false },
  ] } };
  const fullBag = grantCampaignDrops(noRoom, lowerRoll, itemTemplates, 2, [
    { itemId: 208005, count: 1 },
  ]);
  assert.equal(fullBag.reason, 'bag-full');
  assert.equal(noRoom.gameState.inventory[0].templateId, 208005,
    'a failed opening leaves the required key unconsumed');
});

test('campaign drop costs cannot consume a same-slot material staged at the Blacksmith', () => {
  const itemTemplates = new Map(loadRows('t_s_itemtemplate')
    .filter((row) => [208005, 2129001, 2040106].includes(Number(row.TemplateId)))
    .map((row) => [Number(row.TemplateId), row]));
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const drops = selectCampaignNodeDrops(106112, dropConditions, dropItems, () => 0);
  const account = { gameState: { inventory: [
    { id: 1, templateId: 208005, count: 1, bagType: 0, objectId: 0, pos: 0, bind: true },
  ] } };
  const before = structuredClone(account.gameState);
  const result = grantCampaignDrops(account, drops, itemTemplates, 100, [
    { itemId: 208005, count: 1 },
  ]);
  assert.equal(result.reason, 'required-item-missing');
  assert.deepEqual(account.gameState, before,
    'a Blacksmith staging material cannot pay a campaign cost or be consumed');
});

test('Jewel Shard Lucky Bag rewards credit the Realm balance without creating a phantom bag item', () => {
  const account = { gameState: {
    runeNum: 490,
    inventory: [{ id: 1, templateId: 2126219, count: 1, bagType: 1, objectId: 0, pos: 0 }],
  } };
  const opened = grantCampaignDrops(account, [
    { itemId: -1000, count: 300, isBind: true },
  ], new Map(), 100, [{ itemId: 2126219, count: 1 }]);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.rewards, [{ itemId: -1000, count: 300 }]);
  assert.equal(account.gameState.runeNum, 790);
  assert.deepEqual(account.gameState.inventory, [], 'shards are currency, not an inventory item');

  const fullBalance = { gameState: {
    runeNum: 0x7fffffff - 50,
    inventory: [{ id: 2, templateId: 2126219, count: 1, bagType: 1, objectId: 0, pos: 0 }],
  } };
  const before = structuredClone(fullBalance.gameState);
  const rejected = grantCampaignDrops(fullBalance, [
    { itemId: -1000, count: 300, isBind: true },
  ], new Map(), 100, [{ itemId: 2126219, count: 1 }]);
  assert.equal(rejected.reason, 'rune-shard-limit');
  assert.deepEqual(fullBalance.gameState, before, 'a balance overflow cannot consume the pouch');
});

test('Outer Temple Mystery Box uses the shipped rewards and consumes one Skeleton Key atomically', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  const itemTemplates = new Map(loadRows('t_s_itemtemplate')
    .filter((row) => [208005, 2129001, 2040106, 2040107].includes(Number(row.TemplateId)))
    .map((row) => [Number(row.TemplateId), row]));
  const lowerRoll = selectCampaignNodeDrops(103108, dropConditions, dropItems, () => 0);
  const upperRoll = selectCampaignNodeDrops(103108, dropConditions, dropItems, () => 0.999);
  assert.deepEqual(lowerRoll.map((drop) => drop.itemId), [2129001, 2040106]);
  assert.deepEqual(upperRoll.map((drop) => drop.itemId), [2129001, 2040107]);

  const account = { gameState: { inventory: [{
    id: 1, templateId: 208005, count: 2, bagType: 1, objectId: 0, pos: 0, bind: true,
  }] } };
  const opened = grantCampaignDrops(account, lowerRoll, itemTemplates, 3, [
    { itemId: 208005, count: 1 },
  ]);
  assert.equal(opened.ok, true);
  assert.deepEqual(account.gameState.inventory.map((item) => item.templateId).sort((a, b) => a - b),
    [208005, 2040106, 2129001]);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 208005).count, 1);

  const fullBag = { gameState: { inventory: [
    { id: 1, templateId: 208005, count: 1, bagType: 1, objectId: 0, pos: 0, bind: true },
    { id: 2, templateId: 999, count: 1, bagType: 1, objectId: 0, pos: 1, bind: false },
  ] } };
  const rejected = grantCampaignDrops(fullBag, lowerRoll, itemTemplates, 2, [
    { itemId: 208005, count: 1 },
  ]);
  assert.equal(rejected.reason, 'bag-full');
  assert.deepEqual(fullBag.gameState.inventory.map((item) => [item.templateId, item.count]),
    [[208005, 1], [999, 1]], 'a failed reward claim does not consume the key');
});

test('inline campaign rewards never return an empty chest outcome', () => {
  const campaignNodes = loadRows('t_s_campaigndata');
  const cache = campaignNodes.find((row) => Number(row.Id) === 108103);
  const tomb = campaignNodes.find((row) => Number(row.Id) === 108206);
  assert.deepEqual(selectCampaignNodeParamReward(cache, () => 0), {
    itemId: 2040103, count: 1, isBind: false, weight: 50,
  });
  assert.deepEqual(selectCampaignNodeParamReward(cache, () => 0.5), {
    itemId: CAMPAIGN_GOLD_ITEM_ID, count: 10000, isBind: false, weight: 50,
  });
  assert.deepEqual(selectCampaignNodeParamReward(tomb, () => 0), {
    itemId: CAMPAIGN_GOLD_ITEM_ID, count: 5000, isBind: false, weight: 50,
  });
  assert.deepEqual(selectCampaignNodeParamReward(tomb, () => 0.5), {
    itemId: CAMPAIGN_GOLD_ITEM_ID, count: 5000, isBind: false, weight: 50,
  }, 'an empty release outcome rerolls into the configured reward pool');
  assert.equal(selectCampaignNodeParamReward({ Param5: '0' }), null);
  assert.equal(selectCampaignNodeParamReward({ Param5: '-300,not-an-item,1,50' }), null,
    'malformed release data is ignored rather than granting an invented drop');
});

test('all shipped campaign treasure chests with an empty outcome still award loot', () => {
  const campaignNodes = loadRows('t_s_campaigndata');
  const chests = campaignNodes.filter((row) => Number(row.MasterType) === 61
    && String(row.Param5 || '').split('|').some((entry) => entry.startsWith('-500,')));
  assert.ok(chests.length > 0);

  for (const chest of chests) {
    for (const roll of [0, 0.25, 0.5, 0.75, 0.999999]) {
      const reward = selectCampaignNodeParamReward(chest, () => roll);
      assert.ok(reward && reward.itemId !== 0 && reward.count > 0,
        `chest ${chest.Id} should not show an empty reward for roll ${roll}`);
    }
  }
});

test('Elemental Forest road mobs have no configured battle drop (Diego, 2026-12-30)', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  // Easy (2271), nightmare (2281) and hell (2341): the four road mobs of
  // each map ship with NO type-4/51 battle-drop condition, so their roll
  // is always empty. The Cylon mini-boss next to them DOES have one
  // (DropId 49013, Pure Energy x20), and the Chaotic Gate does not — its
  // loot is the chest fallback, which the small-mob fix must not touch.
  for (const nodeId of [227102, 227103, 227105, 227106,
    228102, 228103, 228105, 228106, 234102, 234103, 234105, 234106]) {
    assert.equal(hasCampaignBattleDropCondition(nodeId, dropConditions), false,
      `Forest road mob ${nodeId} must have no configured battle drop`);
  }
  assert.equal(hasCampaignBattleDropCondition(227104, dropConditions), true,
    'the Cylon (227104) has a configured battle drop');
  assert.equal(hasCampaignBattleDropCondition(227107, dropConditions), false,
    'the Chaotic Gate (227107) has no configured battle drop of its own');
  // The rule is Forest-scoped, not a blanket small-mob rule: most other
  // Hall small mobs DO have a configured drop and keep their loot.
  assert.equal(hasCampaignBattleDropCondition(102102, dropConditions), true,
    'a Worg small mob (102102) keeps its configured battle drop');
  assert.equal(hasCampaignBattleDropCondition(0, dropConditions), false);
  assert.equal(hasCampaignBattleDropCondition(227102, []), false);
});

test('Cylon boss loot: official guaranteed drops per difficulty, direct to bag (Diego, 2026-12-30)', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  // Type 4, AppearType 1 = guaranteed, all IsBind=1. The deterministic
  // roll (random () => 0) takes every guaranteed row.
  assert.deepEqual(selectCampaignBattleDrops(227104, dropConditions, dropItems, () => 0), [
    { itemId: 2129813, count: 20, isBind: true },
  ], 'Cylon Normal (DropId 49013): Pure Energy x20');
  assert.deepEqual(selectCampaignBattleDrops(228104, dropConditions, dropItems, () => 0), [
    { itemId: 2129816, count: 20, isBind: true },
    { itemId: 2129813, count: 20, isBind: true },
    { itemId: 2129811, count: 10, isBind: true },
    { itemId: 2129812, count: 10, isBind: true },
  ], 'Cylon Hero (DropId 49113): Divine Energy x20, Pure Energy x20, Ice Spirit Fragment x10, Soul Fragment x10');
  assert.deepEqual(selectCampaignBattleDrops(234104, dropConditions, dropItems, () => 0), [
    { itemId: 2129814, count: 10, isBind: true },
    { itemId: 2129815, count: 10, isBind: true },
    { itemId: 2129816, count: 20, isBind: true },
  ], 'Cylon Inferno (DropId 49213): Ice Spirit Core x10, Soul Core x10, Divine Energy x20');
  // The Chaotic Gate has no drop lines of its own in any difficulty —
  // its battle loot is the catalog draw below, not a type-4 roll.
  for (const gateNodeId of [227107, 228107, 234107]) {
    assert.deepEqual(selectCampaignBattleDrops(gateNodeId, dropConditions, dropItems, () => 0), [],
      `the Chaotic Gate (${gateNodeId}) has no configured battle drop`);
  }
});

test('Chaotic Gate Inferno: completion pays Titan Heart Shard x30/40/50 (type 3, DropId 39213)', () => {
  const dropConditions = loadRows('t_s_dropcondition');
  const dropItems = loadRows('t_s_dropitem');
  // One weighted draw from the three rows (weights 50/30/20 over 100):
  // random 0.0 -> 30, 0.6 -> 40, 0.9 -> 50. Bound (IsBind=1).
  const counts = [0, 0.6, 0.9].map((roll) => {
    const drops = selectCampaignCompletionDrops(9213, dropConditions, dropItems, () => roll);
    assert.equal(drops.length, 1, `one completion item must be drawn (roll ${roll})`);
    assert.equal(drops[0].itemId, 2129819, 'the Inferno completion item is the Titan Heart Shard');
    assert.equal(drops[0].isBind, true, 'the completion item is bound');
    return drops[0].count;
  });
  assert.deepEqual(counts, [30, 40, 50]);
  // Normal/Hero completion draws their own shards, not the Titan Heart.
  assert.deepEqual(
    selectCampaignCompletionDrops(9013, dropConditions, dropItems, () => 0).map((d) => d.itemId),
    [2129811], 'Normal completion (39013) draws an Ice Spirit Fragment');
  assert.deepEqual(
    selectCampaignCompletionDrops(9113, dropConditions, dropItems, () => 0).map((d) => d.itemId),
    [2129814], 'Hero completion (39113) draws an Ice Spirit Core');
});

test('Hall catalog draw: one visible item x1 bound from the campaign Item array', () => {
  const itemTemplates = new Map(loadRows('t_s_itemtemplate')
    .map((row) => [Number(row.TemplateId), row]));
  // The 4 "Drops Possíveis" panel icons (campaign 9213 `Item` array).
  const catalog = [2129819, 2129814, 2129815, 2129816];
  for (const [roll, expected] of [[0, 2129819], [0.25, 2129814], [0.5, 2129815], [0.75, 2129816]]) {
    assert.deepEqual(
      selectHallOfHeroesCatalogDrop(catalog, itemTemplates, () => roll),
      [{ itemId: expected, count: 1, isBind: true }],
      `catalog draw (roll ${roll}) must be ${expected} x1 bound`);
  }
  // Invisible items (no Icon) are never drawn; an empty catalog pays nothing.
  assert.deepEqual(selectHallOfHeroesCatalogDrop([999999999], itemTemplates, () => 0), [],
    'an item with no template/icon is not a visible catalog draw');
  assert.deepEqual(selectHallOfHeroesCatalogDrop([], itemTemplates, () => 0), [],
    'an empty catalog pays nothing');
});
