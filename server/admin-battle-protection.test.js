'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  BATTLE_PROTECTION_GRIDS,
  adminBattleProtectionSummary,
  adminMaxBattleProtection,
  crystalName,
  wantedState,
} = require('./admin-battle-protection');
const { normalizeBattleGuardState } = require('./battle-guard');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

// Resolve through the same release-config map the server uses, so the
// test reads exactly the tables the live server loads.
function configMap() {
  const filename = fs.readdirSync(DATA_DIR)
    .find((entry) => entry.startsWith('release-config-map-') && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
}

function table(name) {
  const map = configMap();
  const mapped = map[`res/release/config/${name}.json`];
  const filename = mapped ? path.basename(mapped)
    : fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

function mapTable(name) {
  return new Map(table(name).map((row) => [Number(row.TemplateId), row]));
}

const itemTemplates = mapTable('t_s_itemtemplate');
const options = { itemTemplates };

const USER_ID = 7001;

function account(battleGuard = undefined) {
  return {
    userId: USER_ID,
    grade: 160,
    gameState: battleGuard === undefined ? {} : { battleGuard },
  };
}

test('the seven grids are the seven Battle Protection protections', () => {
  assert.equal(BATTLE_PROTECTION_GRIDS.length, 7);
  assert.deepEqual(
    BATTLE_PROTECTION_GRIDS.map((grid) => `${grid.gridType}:${grid.gridPos}`),
    ['1:1', '2:1', '2:2', '2:3', '2:4', '2:5', '2:6'],
  );
  // Every grid holds three sockets and every crystal is a level-12
  // resistance gem (3120013 does not exist, so 12 is the top).
  for (const grid of BATTLE_PROTECTION_GRIDS) {
    assert.equal(grid.crystals.length, 3);
    for (const templateId of grid.crystals) {
      const template = itemTemplates.get(templateId);
      assert.ok(template, `crystal ${templateId} is in the item table`);
      assert.equal(Number(template.MasterType), 2);
      assert.equal(Number(template.SonType), 312);
      assert.equal(templateId % 100, 12);
    }
  }
  // The type-1 grid only takes total-RES crystals; type-2 grids take
  // one element each and never repeat an element inside one grid.
  const type1 = BATTLE_PROTECTION_GRIDS[0];
  assert.ok(type1.crystals.every((id) => id === 3120012));
  for (const grid of BATTLE_PROTECTION_GRIDS.slice(1)) {
    const properties = grid.crystals.map((id) => Number(itemTemplates.get(id).Property1));
    assert.equal(new Set(properties).size, 3, 'no duplicate element in a grid');
    assert.ok(properties.every((property) => property >= 101 && property <= 106));
  }
  // Every element appears three times across the six type-2 grids.
  const counts = {};
  for (const grid of BATTLE_PROTECTION_GRIDS.slice(1)) {
    for (const id of grid.crystals) {
      const property = Number(itemTemplates.get(id).Property1);
      counts[property] = (counts[property] || 0) + 1;
    }
  }
  assert.deepEqual(counts, { 101: 3, 102: 3, 103: 3, 104: 3, 105: 3, 106: 3 });
});

test('the wanted state is a legal state for the battle-guard rules', () => {
  const normalized = normalizeBattleGuardState(wantedState(), itemTemplates);
  assert.equal(normalized.opened.length, 7);
  for (const grid of BATTLE_PROTECTION_GRIDS) {
    const key = `${grid.gridType}:${grid.gridPos}`;
    assert.deepEqual(normalized.slots[key], grid.crystals);
  }
});

test('summary reports an empty Battle Protection as all closed', () => {
  const summary = adminBattleProtectionSummary(account(), options);
  assert.equal(summary.openedCount, 0);
  assert.equal(summary.maxedCount, 0);
  assert.equal(summary.isMaxed, false);
  assert.deepEqual(summary.totals, {
    reduceResi: 0,
    fireResi: 0,
    waterResi: 0,
    windResi: 0,
    electResi: 0,
    darkResi: 0,
    lightResi: 0,
    elementalTotal: 0,
    grandTotal: 0,
  });
  for (const grid of summary.grids) {
    assert.equal(grid.opened, false);
    assert.deepEqual(grid.crystals, [0, 0, 0]);
    assert.equal(grid.isMaxed, false);
  }
});

test('max-all opens every grid and sockets the best crystal everywhere', () => {
  const acc = account();
  const result = adminMaxBattleProtection(acc, options);
  assert.equal(result.ok, true);
  assert.equal(result.maxed.length, 7);
  assert.equal(result.alreadyMax.length, 0);
  assert.deepEqual(result.totalsAfter, {
    reduceResi: 2640,
    fireResi: 1050,
    waterResi: 1050,
    windResi: 1050,
    electResi: 1050,
    darkResi: 1050,
    lightResi: 1050,
    elementalTotal: 6300,
    grandTotal: 8940,
  });
  const after = adminBattleProtectionSummary(acc, options);
  assert.equal(after.isMaxed, true);
  assert.equal(after.openedCount, 7);
  assert.equal(after.maxedCount, 7);
  // The type-1 unlock needs elemental resistance 300; the maxed
  // type-2 grids alone give 6300, so the state is legal.
  assert.ok(after.totals.elementalTotal >= 300);
  // Nothing else was written to the game state.
  assert.deepEqual(Object.keys(acc.gameState), ['battleGuard']);
});

test('max-all is idempotent and reports already-maxed grids', () => {
  const acc = account();
  const first = adminMaxBattleProtection(acc, options);
  assert.equal(first.ok, true);
  assert.equal(first.maxed.length, 7);
  const before = JSON.stringify(acc.gameState);
  const second = adminMaxBattleProtection(acc, options);
  assert.equal(second.ok, true);
  assert.equal(second.maxed.length, 0);
  assert.equal(second.alreadyMax.length, 7);
  assert.equal(JSON.stringify(acc.gameState), before);
});

test('max-all keeps grids that are already maxed and fixes the rest', () => {
  const acc = account({
    opened: ['1:1', '2:1'],
    slots: {
      '1:1': [3120012, 3120012, 3120012],
      '2:1': [3120112, 3120212, 3120301],
    },
    bound: { '1:1': [false, false, false], '2:1': [false, false, false] },
  });
  const result = adminMaxBattleProtection(acc, options);
  assert.equal(result.ok, true);
  assert.equal(result.alreadyMax.length, 1);
  assert.equal(result.alreadyMax[0].key, '1:1');
  assert.equal(result.maxed.length, 6);
  const fixed = result.maxed.find((grid) => grid.key === '2:1');
  assert.deepEqual(fixed.crystalsBefore, [3120112, 3120212, 3120301]);
  const after = adminBattleProtectionSummary(acc, options);
  assert.equal(after.isMaxed, true);
});

test('max-all fails without changing anything when a crystal is missing', () => {
  const partial = new Map(itemTemplates);
  partial.delete(3120612);
  const acc = account();
  const result = adminMaxBattleProtection(acc, { itemTemplates: partial });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'battle-protection-crystal-missing');
  assert.equal(result.templateId, 3120612);
  assert.deepEqual(acc.gameState, {});
});

test('crystal names describe the element and level', () => {
  assert.equal(crystalName(3120012, options), 'Cristal Redução de RES Nv. 12');
  assert.equal(crystalName(3120112, options), 'Cristal Fogo Nv. 12');
  assert.equal(crystalName(3120612, options), 'Cristal Luz Nv. 12');
});
