'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  defaultRareWeaponInfo,
  performRareWeaponOperation,
  performRareWeaponDrawOperation,
  rareWeaponBonuses,
  equippedRareWeaponSkillIds,
  rareWeaponGuardCapacities,
  rareWeaponBattlePropertiesForGuard,
} = require('./rare-weapons');

const configDir = path.resolve(__dirname, '../res/release/config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `release table ${name} exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const templates = loadTable('t_s_rareweapontemplate');
const templateById = new Map(templates.map((row) => [Number(row.TemplateId), row]));
const upgrades = loadTable('t_s_rareweaponupgrade');
const holes = loadTable('t_s_rareweaponhole');
const resonance = loadTable('t_s_rareweaponresonance');
const controls = loadTable('t_s_gachacontrol');
const gachaSets = loadTable('t_s_gachaset');
const itemRows = loadTable('t_s_itemtemplate');
const configRows = loadTable('t_s_config');
const itemTemplates = new Map(itemRows.map((row) => [Number(row.TemplateId), row]));
const releaseConfig = new Map(configRows.map((row) => [String(row.ConfigName), String(row.ConfigValue)]));
const operationConfig = {
  templates, templateById, upgrades, holes,
  recycleRatio: releaseConfig.get('rareweapon_recycle'),
  recyclePay: releaseConfig.get('rareweapon_recycle_pay'),
  itemTemplates, bagCapacity: 100, allowReset: true,
};
const drawConfig = {
  controls, gachaSets, itemTemplates, bagCapacity: 100,
  forgeChestExp: '50,50', forgeChestItem: '2273204,1|2273204,1',
};

function accountWith({ grade = 81, gold = 0, inventory = [], gameState = {} } = {}) {
  return { userId: 10, grade, gameState: { gold, inventory, ...gameState } };
}

function item(id, templateId, count, pos = id - 1) {
  return { id, templateId, count, bagType: 1, objectId: 0, pos, bind: false };
}

function applyOperation(account, result) {
  assert.equal(result.ok, true, result.reason);
  account.gameState = {
    ...account.gameState,
    rareWeaponInfo: result.rareWeaponState,
    inventory: result.inventory,
    gold: result.gold,
  };
}

test('rare weapon release defaults contain one locked entry per configured type', () => {
  const defaults = defaultRareWeaponInfo(templates);
  const types = [...new Set(templates.map((row) => Number(row.Type)))].sort((a, b) => a - b);
  assert.deepEqual(defaults.map((entry) => entry.type), types);
  assert.ok(defaults.every((entry) => entry.level === -1 && entry.index === -1 && entry.holePos === -1));
});

test('activation and upgrade use the shipped item and gold costs without partial spending', () => {
  const account = accountWith({
    gold: 30000,
    inventory: [item(1, 9010004, 50), item(2, 9020001, 5)],
  });
  const before = structuredClone(account.gameState);
  const locked = performRareWeaponOperation({ ...account, grade: 80 }, { op: 1, type: 4 }, operationConfig);
  assert.equal(locked.reason, 'level-locked');
  assert.deepEqual(account.gameState, before);

  const activated = performRareWeaponOperation(account, { op: 1, type: 4 }, operationConfig);
  assert.equal(activated.action, 'activate');
  assert.equal(activated.info.find((entry) => entry.type === 4).level, 0);
  assert.equal(activated.inventory.some((entry) => entry.templateId === 9010004), false);
  applyOperation(account, activated);

  const insufficient = performRareWeaponOperation(account, { op: 2, type: 4 }, operationConfig);
  assert.equal(insufficient.reason, 'not-enough-materials');
  assert.equal(account.gameState.gold, 30000, 'a rejected upgrade spends no Gold');
  assert.equal(account.gameState.inventory.find((entry) => entry.templateId === 9020001).count, 5);

  account.gameState.inventory.push(item(3, 9020001, 10, 2));
  const upgraded = performRareWeaponOperation(account, { op: 2, type: 4 }, operationConfig);
  assert.equal(upgraded.action, 'upgrade');
  assert.equal(upgraded.info.find((entry) => entry.type === 4).level, 1);
  assert.equal(upgraded.gold, 20000);
  assert.equal(upgraded.inventory.find((entry) => entry.templateId === 9020001).count, 5);
});

test('star advancement, equipment, socket resonance, and gem removal use configured state', () => {
  const account = accountWith({
    gold: 8000000,
    inventory: [
      item(1, 9010004, 400), item(2, 9010005, 50), item(3, 9020002, 5000),
      item(4, 9020001, 10),
    ],
  });
  applyOperation(account, performRareWeaponOperation(account, { op: 1, type: 4 }, operationConfig));
  for (let star = 1; star <= 3; star += 1) {
    applyOperation(account, performRareWeaponOperation(account, { op: 1, type: 4 }, operationConfig));
  }
  assert.equal(account.gameState.gold, 1000000);
  assert.equal(account.gameState.rareWeaponInfo.find((entry) => entry.type === 4).tempId, 403);

  applyOperation(account, performRareWeaponOperation(account, { op: 2, type: 4 }, operationConfig));
  applyOperation(account, performRareWeaponOperation(account, { op: 3, type: 4, pos: 0 }, operationConfig));
  const equippedStats = rareWeaponBonuses(account, templates, upgrades, resonance);
  assert.equal(equippedStats.Attack, 6664, 'base star and level-1 configured Attack are applied');

  applyOperation(account, performRareWeaponOperation(account, { op: 1, type: 5 }, operationConfig));
  const beforeSocket = rareWeaponBonuses(account, templates, upgrades, resonance);
  applyOperation(account, performRareWeaponOperation(account, { op: 4, type: 5, pos: 41 }, operationConfig));
  const socketed = account.gameState.rareWeaponInfo.find((entry) => entry.type === 5);
  assert.equal(socketed.holePos, 41);
  const afterSocket = rareWeaponBonuses(account, templates, upgrades, resonance);
  assert.ok(afterSocket.Attack > beforeSocket.Attack, 'the equipped weapon receives the configured resonance share');

  applyOperation(account, performRareWeaponOperation(account, { op: 4, type: 5, pos: -1 }, operationConfig));
  assert.equal(account.gameState.rareWeaponInfo.find((entry) => entry.type === 5).holePos, -1);
  assert.equal(rareWeaponBonuses(account, templates, upgrades, resonance).Attack, beforeSocket.Attack);
});

test('Rare Weapon level and full reset follow release refunds, reset scroll cost, and socket gates', () => {
  const levelOnly = accountWith({ gameState: {
    gold: 0,
    rareWeaponInfo: [{ type: 4, tempId: 400, level: 1, index: 0, holePos: -1 }],
    inventory: [item(1, 9020001, 0), item(2, 208125, 5)],
  } });
  const levelCost = upgrades.find((row) => Number(row.Type) === 4 && Number(row.Level) === 1);
  levelOnly.gameState.inventory = [item(2, 208125, 5)];
  const levelReset = performRareWeaponOperation(levelOnly, { op: 5, type: 4, pos: 0 }, operationConfig);
  assert.equal(levelReset.ok, true, levelReset.reason);
  assert.equal(levelReset.info.find((entry) => entry.type === 4).level, 0);
  assert.equal(levelReset.info.find((entry) => entry.type === 4).tempId, 400,
    'a level-only reset preserves the weapon star');
  assert.equal(levelReset.gold, Math.ceil(Number(levelCost.UpGold) * 0.8));
  assert.equal(levelReset.inventory.find((entry) => entry.templateId === 208125).count, 5,
    'a level-only reset does not consume the full-reset scroll');
  assert.ok(levelReset.inventory.some((entry) => entry.templateId === Number(levelCost.UpItem)
    && entry.count === Number(levelCost.UpItemNum)), 'level-up materials are fully returned');

  const fullReset = accountWith({ gameState: {
    gold: 0,
    rareWeaponInfo: [
      { type: 4, tempId: 403, level: 2, index: 0, holePos: -1 },
      { type: 5, tempId: 501, level: 0, index: -1, holePos: 41 },
    ],
    inventory: [item(1, 208125, 5)],
  } });
  const resetPay = operationConfig.recyclePay.split(',').map(Number);
  const full = performRareWeaponOperation(fullReset, { op: 5, type: 4, pos: 1 }, operationConfig);
  assert.equal(full.ok, true, full.reason);
  assert.equal(full.action, 'reset-full');
  assert.equal(full.info.find((entry) => entry.type === 4).tempId, 400);
  assert.equal(full.info.find((entry) => entry.type === 4).level, 0);
  assert.equal(full.info.find((entry) => entry.type === 5).holePos, -1,
    'the donor is unsocketed when the reset host loses the required star');
  assert.equal(full.inventory.find((entry) => entry.templateId === resetPay[0]), undefined,
    'full reset consumes the configured reset scroll');
  assert.ok(full.inventory.some((entry) => entry.templateId === 9010004 && entry.count > 0),
    'full reset returns the star advancement materials');
  assert.ok(full.gold > 0, 'full reset returns its configured Gold investment');

  const noScroll = accountWith({ gameState: {
    rareWeaponInfo: [{ type: 4, tempId: 403, level: 2, index: -1, holePos: -1 }],
    inventory: [],
  } });
  const before = structuredClone(noScroll.gameState);
  const rejected = performRareWeaponOperation(noScroll, { op: 5, type: 4, pos: 1 }, operationConfig);
  assert.equal(rejected.reason, 'not-enough-reset-scroll');
  assert.deepEqual(noScroll.gameState, before, 'failed full reset is atomic');
});

test('Rare Weapon level reset rounds configured Gold and material refunds up', () => {
  const upgradesWithFractionalRefund = upgrades.map((row) => ({ ...row }));
  const levelOne = upgradesWithFractionalRefund.find((row) => Number(row.Type) === 4
    && Number(row.Level) === 1);
  levelOne.UpGold = 1;
  levelOne.UpItemNum = 1;
  const fractionalConfig = {
    ...operationConfig,
    upgrades: upgradesWithFractionalRefund,
    recycleRatio: '80,80',
  };
  const account = accountWith({ gameState: {
    rareWeaponInfo: [{ type: 4, tempId: 400, level: 1, index: -1, holePos: -1 }],
    inventory: [],
  } });
  const reset = performRareWeaponOperation(account, { op: 5, type: 4, pos: 0 }, fractionalConfig);
  assert.equal(reset.ok, true, reset.reason);
  assert.equal(reset.gold, 1, '0.8 Gold rounds up to one');
  assert.ok(reset.inventory.some((entry) => entry.templateId === Number(levelOne.UpItem)
    && entry.count === 1), '0.8 of one upgrade item rounds up to one');
});

test('4.2 profile-based HoleId resonance preserves equipped rare-weapon stats', () => {
  const version42 = JSON.parse(fs.readFileSync(path.resolve(
    __dirname,
    '../artifacts/official-4.2-2026-11-24/release-config/t_s_rareweaponresonance.json',
  ), 'utf8'));
  const account = accountWith({
    grade: 160,
    gameState: {
      rareWeaponInfo: [
        { tempId: 1005, type: 10, level: 350, index: 0, holePos: -1 },
        { tempId: 605, type: 6, level: 238, index: -1, holePos: 101 },
      ],
    },
  });
  const expected = rareWeaponBonuses(account, templates, upgrades, resonance);
  const actual = rareWeaponBonuses(
    account, templates, upgrades, version42.t_s_rareweaponresonance,
  );
  assert.deepEqual(actual, expected,
    '4.2 HoleId/Profile rows must apply the same configured socket resonance as 4.1 Number rows');
});

test('rare weapon draw follows configured pool odds, pays once, and claims the release reward', () => {
  const account = accountWith({
    inventory: [item(1, 208101, 4000)],
    gameState: { rareWeaponGachaGuarantees: { 4: 0 } },
  });
  const middlePool = performRareWeaponDrawOperation(account, {
    op: 1, tempId: 4, payType: 0, times: 1,
  }, { ...drawConfig, random: () => 0.05 });
  assert.equal(middlePool.ok, true);
  assert.deepEqual(middlePool.info[0].rewards, [{ itemId: 9020002, amount: 15 }]);
  assert.equal(middlePool.inventory[0].count, 2000);
  assert.equal(middlePool.rareWeaponDrawPoint, 1);

  account.gameState = {
    ...account.gameState,
    rareWeaponDraws: middlePool.info,
    rareWeaponDrawPoint: middlePool.rareWeaponDrawPoint,
    rareWeaponGachaGuarantees: middlePool.rareWeaponGachaGuarantees,
    inventory: middlePool.inventory,
  };
  const claimed = performRareWeaponDrawOperation(account, { op: 3, tempId: 4 }, drawConfig);
  assert.equal(claimed.ok, true);
  assert.equal(claimed.info[0].get, true);
  assert.deepEqual(claimed.showRewards, [{ itemId: 9020002, amount: 15 }]);
  assert.equal(claimed.inventory.reduce((sum, stack) => sum + (stack.templateId === 9020002 ? stack.count : 0), 0), 15);

  account.gameState.rareWeaponDraws = claimed.info;
  account.gameState.rareWeaponGachaGuarantees[4] = 59;
  account.gameState.inventory = [item(1, 208101, 2000)];
  const pity = performRareWeaponDrawOperation(account, {
    op: 1, tempId: 4, payType: 0, times: 1,
  }, { ...drawConfig, random: () => 0.99 });
  assert.equal(pity.ok, true);
  assert.equal(pity.info[0].rewards[0].itemId, 9010010, 'the configured rare pool is guaranteed on draw 60');
});

test('draw rejects unavailable operations without cost and exchanges configured Forge Value', () => {
  const account = accountWith({ inventory: [item(1, 208106, 5000)] });
  const before = structuredClone(account.gameState);
  assert.equal(performRareWeaponDrawOperation(account, { op: 1, tempId: 10, payType: 0, times: 1 }, drawConfig).reason,
    'draw-unavailable');
  assert.equal(performRareWeaponDrawOperation(account, { op: 1, tempId: 4, payType: 1, times: 1 }, drawConfig).reason,
    'unsupported-payment-mode');
  assert.equal(performRareWeaponDrawOperation(account, { op: 4, tempId: 4 }, drawConfig).reason,
    'point-reward-pool-invalid');
  assert.deepEqual(account.gameState, before);

  const forgeValue = accountWith({ gameState: { rareWeaponDrawPoint: 125 } });
  const exchanged = performRareWeaponDrawOperation(forgeValue, { op: 4, tempId: 0, payType: 0 }, drawConfig);
  assert.equal(exchanged.ok, true);
  assert.deepEqual(exchanged.showRewards, [{ itemId: 2273204, amount: 2 }]);
  assert.equal(exchanged.rareWeaponDrawPoint, 25, 'unspent Forge Value carries over');
  assert.ok(exchanged.inventory.some((entry) => entry.templateId === 2273204 && entry.count === 2));

  const specialValue = accountWith({ gameState: { rareWeaponSpecialDrawPoint: 100 } });
  const specialExchange = performRareWeaponDrawOperation(specialValue,
    { op: 4, tempId: 10, payType: 1 }, drawConfig);
  assert.equal(specialExchange.ok, true);
  assert.deepEqual(specialExchange.showRewards, [{ itemId: 2273204, amount: 2 }]);
  assert.equal(specialExchange.rareWeaponSpecialDrawPoint, 0);

  const ready = accountWith({ gameState: { rareWeaponDraws: [{
    tempId: 4, finishTime: 0, finish: true, get: false, guaranteedVal: 0, rewards: [],
  }] } });
  assert.equal(performRareWeaponDrawOperation(ready, { op: 2, tempId: 4 }, drawConfig).reason,
    'draw-already-finished');
  const timed = accountWith({ gameState: { rareWeaponDraws: [{
    tempId: 4, finishTime: 9999999999, finish: false, get: false, guaranteedVal: 0, rewards: [],
  }] } });
  assert.equal(performRareWeaponDrawOperation(timed, { op: 2, tempId: 4 }, drawConfig).reason,
    'draw-speed-unconfigured');
});

// Dex's live state (Dec 30, 2026): all four weapons 5-star / level 350,
// Moer Attack (type 5) on the player, Geiboruga (4) on guard 3,
// Geiboriga (6) on guard 1, Geigarig (10) on guard 4, none socketed.
function dexAccount(overrides = {}) {
  return accountWith({
    grade: 160,
    gameState: {
      rareWeaponInfo: [
        { tempId: 405, type: 4, level: 350, index: 3, holePos: -1 },
        { tempId: 505, type: 5, level: 350, index: 0, holePos: -1 },
        { tempId: 605, type: 6, level: 350, index: 1, holePos: -1 },
        { tempId: 1005, type: 10, level: 350, index: 4, holePos: -1 },
      ],
      ...overrides,
    },
  });
}

test('Dex maxed weapons: only the player-equipped weapon feeds the hero sheet', () => {
  const bonuses = rareWeaponBonuses(dexAccount(), templates, upgrades, resonance);
  // Level-350 upgrade rows plus the star-5 Starpro, for the type-5 weapon.
  assert.deepEqual(bonuses, {
    Attack: 18928,
    MagicAttack: 18928,
    Defence: 15143,
    MagicDefence: 15143,
    Live: 378575,
    DefensePenetration: 7571,
  });
});

test('Dex maxed weapons: each guard-equipped weapon pays its Battle Rating capacity', () => {
  const capacities = rareWeaponGuardCapacities(dexAccount(), templates, upgrades, resonance);
  // Attack + MagicAttack + Defence + MagicDefence + Live/5 + 2 x DefensePenetration.
  assert.deepEqual(capacities, { 1: 158999, 3: 158999, 4: 158999 });
});

test('Dex maxed weapons: guard battle properties carry the weapon into the fight', () => {
  // Before this fix the capacity above was the whole story: the guard's
  // payload never saw the weapon's Attack/Defence/HP, so a maxed weapon
  // on a guard changed the panel number and nothing in combat.
  for (const guardId of [1, 3, 4]) {
    const properties = rareWeaponBattlePropertiesForGuard(
      dexAccount(), guardId, templates, upgrades, resonance,
    );
    assert.deepEqual([...properties.entries()], [
      [6, 18928], [8, 18928], [7, 15143], [9, 15143], [10, 378575], [23, 7571],
    ]);
  }
  assert.deepEqual(
    [...rareWeaponBattlePropertiesForGuard(dexAccount(), 2, templates, upgrades, resonance)],
    [],
    'guard 2 has no weapon equipped',
  );
  assert.deepEqual(
    [...rareWeaponBattlePropertiesForGuard(dexAccount(), 0, templates, upgrades, resonance)],
    [],
    'the player weapon (index 0) is not a guard weapon',
  );
});

test('rare weapon bonuses respect the level-81 gate and the equip slot', () => {
  // SystemID 134 (Mighty Weapon) opens at ShowGrades 81 in t_s_systemopen.
  assert.deepEqual(rareWeaponBonuses(dexAccount(), templates, upgrades, resonance).Attack, 18928);
  assert.deepEqual(rareWeaponBonuses({ ...dexAccount(), grade: 80 }, templates, upgrades, resonance), {});
  assert.deepEqual(rareWeaponGuardCapacities({ ...dexAccount(), grade: 80 }, templates, upgrades, resonance), {});
  assert.deepEqual(
    [...rareWeaponBattlePropertiesForGuard({ ...dexAccount(), grade: 80 }, 3, templates, upgrades, resonance)],
    [],
  );

  // Unequipped weapons pay nothing anywhere.
  const unequipped = dexAccount({
    rareWeaponInfo: [
      { tempId: 505, type: 5, level: 350, index: -1, holePos: -1 },
      { tempId: 605, type: 6, level: 350, index: -1, holePos: -1 },
    ],
  });
  assert.deepEqual(rareWeaponBonuses(unequipped, templates, upgrades, resonance), {});
  assert.deepEqual(rareWeaponGuardCapacities(unequipped, templates, upgrades, resonance), {});
  // A locked (never activated) weapon pays nothing even when "equipped".
  const locked = dexAccount({
    rareWeaponInfo: [{ tempId: 505, type: 5, level: -1, index: 0, holePos: -1 }],
  });
  assert.deepEqual(rareWeaponBonuses(locked, templates, upgrades, resonance), {});
});

test('socketed donor weapons resonate into the host at the configured 25% (slot 1 only)', () => {
  const donor = dexAccount({
    rareWeaponInfo: [
      { tempId: 405, type: 4, level: 350, index: -1, holePos: 51 },
      { tempId: 505, type: 5, level: 350, index: 0, holePos: -1 },
    ],
  });
  assert.deepEqual(rareWeaponBonuses(donor, templates, upgrades, resonance), {
    Attack: 23660,
    MagicAttack: 23660,
    Defence: 18928,
    MagicDefence: 18928,
    Live: 473218,
    DefensePenetration: 9463,
  });
  // The single resonance row is Number 1: a slot-2 socket has no row.
  const slotTwo = dexAccount({
    rareWeaponInfo: [
      { tempId: 405, type: 4, level: 350, index: -1, holePos: 52 },
      { tempId: 505, type: 5, level: 350, index: 0, holePos: -1 },
    ],
  });
  assert.deepEqual(rareWeaponBonuses(slotTwo, templates, upgrades, resonance), {
    Attack: 18928,
    MagicAttack: 18928,
    Defence: 15143,
    MagicDefence: 15143,
    Live: 378575,
    DefensePenetration: 7571,
  });
});

// Audit Fase 6, §12: the equipped rare-weapon SKILLS reach combat.
test('equipped rare weapon skills: one per equipped type, grade gate 81', () => {
  const account = accountWith({
    grade: 160,
    gameState: {
      rareWeaponInfo: [
        { tempId: 402, type: 4, level: 3, index: 0, holePos: -1 },
        { tempId: 500, type: 5, level: 0, index: 0, holePos: -1 },
        { tempId: 1003, type: 10, level: 1, index: 0, holePos: -1 },
        // Owned but on a guard (index 2): attributes only, no player skill.
        { tempId: 603, type: 6, level: 5, index: 2, holePos: -1 },
        // Not owned (level -1): nothing.
        { tempId: 601, type: 6, level: -1, index: 0, holePos: -1 },
      ],
    },
  });
  assert.deepEqual(equippedRareWeaponSkillIds(account, templates), [
    50000033, 50000041, 50000094,
  ]);
  // Below the grade-81 unlock nothing is equipped for combat.
  assert.deepEqual(
    equippedRareWeaponSkillIds(accountWith({
      grade: 80,
      gameState: { rareWeaponInfo: [{ tempId: 402, type: 4, level: 3, index: 0, holePos: -1 }] },
    }), templates),
    [],
  );
  assert.deepEqual(equippedRareWeaponSkillIds(accountWith({}), templates), []);
});
