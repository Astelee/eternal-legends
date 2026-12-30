'use strict';

// Admin (Battle Protection / Proteção de Batalha) operations.
//
// "Proteção de pet" is the Battle Protection system. The game itself
// defines its total as the active Sylph's RES reduction plus the
// resistance reduction of the socketed crystals ("O total da Proteção
// de Batalha é o total da redução de RES do silfo ativo e da redução
// de resistência do cristal"). There is no separate system literally
// called "Proteção de Pet/Silfo" anywhere in the data or the code —
// the Sylph panel has no Protection tab, and the only other
// "protection" strings are the Mithril Mine scroll (a consumable) and
// the Castle War protection period. The pets are already maxed (level
// 160, quality at the top of their tables, EX gear +90, artifacts at
// their maximum blessings), so the Sylph half of the total is already
// at its ceiling; the actionable half is the Battle Protection grids
// and crystals (server/battle-guard.js), which the in-game flow can
// only fill by opening grids one at a time and socketing crystals one
// at a time. These helpers are the server-side counterpart: they use
// the battle-guard system's own data and rules and write the maxed
// grid state directly — every grid open, every socket holding the
// best (level 12) crystal — exactly like a player who opened every
// grid and socketed the best crystal in every socket. The HTTP route
// in index.js owns authentication, persistence (saveAccount) and
// pushing the snapshot to a live session.
//
// The seven protections (BattleGuardItemNames, in list order) and
// their grids (server/battle-guard.js: type 1 pos 1 is the
// RES-reduction shield; type 2 pos 1-6 are the elemental grids):
//   1:1 Redução de Resistência — 3 sockets, Property1 100 crystals.
//   2:1 Escudo de Madeira ... 2:6 Escudo de Diamante — 3 sockets
//   each, Property1 101-106 crystals, no duplicate element in a grid.
// (The client indexes the names list by type===1?0:pos+1; the labels
// below follow the list order.)
//
// Maximum is level 12 crystals (3120013 does not exist):
//   Property1 100: 3120012, ReduceResi 880 each (3 x 880 = 2640).
//   Property1 101-106: 3120112/3120212/3120312/3120412/3120512/
//   3120612, 350 of their element each. Every element appears three
//   times across the six type-2 grids (6 x 3 = 18 sockets), so each
//   element totals 1050 and the elemental total is 6300.
// The type-1 grid's in-game unlock needs elemental resistance 300;
// the maxed type-2 grids alone give 6300, so the maxed state is a
// legal state for the server's own unlock rule.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers
// use: { itemTemplates }.

const {
  normalizeBattleGuardState,
  battleGuardStatBonuses,
} = require('./battle-guard');

const RESIST_GEM_SON_TYPE = 312;
const SOCKET_COUNT = 3;

// The seven grids and the level-12 crystal for every socket. Each
// type-2 grid holds three different elements (the game rejects a
// duplicate element inside one grid), and every element appears three
// times across the six grids.
const BATTLE_PROTECTION_GRIDS = Object.freeze([
  {
    gridType: 1, gridPos: 1, name: 'Redução de Resistência',
    crystals: Object.freeze([3120012, 3120012, 3120012]),
  },
  {
    gridType: 2, gridPos: 1, name: 'Escudo de Madeira',
    crystals: Object.freeze([3120112, 3120212, 3120312]),
  },
  {
    gridType: 2, gridPos: 2, name: 'Escudo de Ferro',
    crystals: Object.freeze([3120412, 3120512, 3120612]),
  },
  {
    gridType: 2, gridPos: 3, name: 'Escudo de Cobre',
    crystals: Object.freeze([3120112, 3120412, 3120512]),
  },
  {
    gridType: 2, gridPos: 4, name: 'Escudo de Prata',
    crystals: Object.freeze([3120212, 3120312, 3120612]),
  },
  {
    gridType: 2, gridPos: 5, name: 'Escudo de Ouro',
    crystals: Object.freeze([3120112, 3120312, 3120612]),
  },
  {
    gridType: 2, gridPos: 6, name: 'Escudo de Diamante',
    crystals: Object.freeze([3120212, 3120412, 3120512]),
  },
]);

const ELEMENT_NAMES = Object.freeze({
  100: 'Redução de RES',
  101: 'Fogo',
  102: 'Água',
  103: 'Elétrico',
  104: 'Vento',
  105: 'Escuridão',
  106: 'Luz',
});

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function positive(value, fallback = 0) {
  return Math.max(0, integer(value, fallback));
}

function asMap(source) {
  if (source instanceof Map) return source;
  if (!Array.isArray(source)) return new Map();
  return new Map(source.map((row) => [integer(row && row.TemplateId), row])
    .filter(([id]) => id > 0));
}

function itemTemplates(options = {}) {
  return asMap(options.itemTemplates || options.itemTemplateRows);
}

function gridKey(gridType, gridPos) {
  return `${Number(gridType)}:${Number(gridPos)}`;
}

// Mirror of validCrystalForGrid in server/battle-guard.js (not
// exported): a resistance gem (MasterType 2, SonType 312) whose
// Property1 is 100 for the type-1 grid and 101-106 for type-2 grids.
function isValidCrystalForGrid(template, gridType) {
  if (!template || integer(template.MasterType) !== 2
    || integer(template.SonType) !== RESIST_GEM_SON_TYPE) return false;
  const property = integer(template.Property1);
  return gridType === 1 ? property === 100 : property >= 101 && property <= 106;
}

function crystalName(templateId, options = {}) {
  const template = itemTemplates(options).get(templateId) || null;
  const property = template ? integer(template.Property1) : 0;
  const level = templateId % 100;
  const element = ELEMENT_NAMES[property] || `Elemento ${property}`;
  return `Cristal ${element} Nv. ${level}`;
}

function crystalNames(crystals, options = {}) {
  return crystals.map((templateId) => crystalName(templateId, options));
}

function wantedState() {
  const opened = BATTLE_PROTECTION_GRIDS.map((grid) => gridKey(grid.gridType, grid.gridPos));
  const slots = {};
  const bound = {};
  for (const grid of BATTLE_PROTECTION_GRIDS) {
    const key = gridKey(grid.gridType, grid.gridPos);
    slots[key] = [...grid.crystals];
    bound[key] = Array(SOCKET_COUNT).fill(false);
  }
  return { opened, slots, bound };
}

function currentState(account) {
  const state = (account && account.gameState) || {};
  return state.battleGuard && typeof state.battleGuard === 'object'
    ? state.battleGuard : {};
}

function describeGrid(grid, account, options = {}) {
  const normalized = normalizeBattleGuardState(
    currentState(account), itemTemplates(options),
  );
  const key = gridKey(grid.gridType, grid.gridPos);
  const crystals = normalized.slots[key] || Array(SOCKET_COUNT).fill(0);
  const wanted = [...grid.crystals];
  return {
    gridType: grid.gridType,
    gridPos: grid.gridPos,
    name: grid.name,
    key,
    opened: normalized.opened.includes(key),
    crystals,
    crystalNames: crystalNames(crystals, options),
    wantedCrystals: wanted,
    wantedCrystalNames: crystalNames(wanted, options),
    isMaxed: normalized.opened.includes(key)
      && wanted.every((templateId, index) => crystals[index] === templateId),
  };
}

function totalsFor(account, options = {}) {
  const bonuses = battleGuardStatBonuses(account, itemTemplates(options));
  const elemental = ['FireResi', 'WaterResi', 'WindResi', 'ElectResi', 'DarkResi', 'LightResi']
    .reduce((sum, stat) => sum + positive(bonuses[stat]), 0);
  return {
    reduceResi: positive(bonuses.ReduceResi),
    fireResi: positive(bonuses.FireResi),
    waterResi: positive(bonuses.WaterResi),
    windResi: positive(bonuses.WindResi),
    electResi: positive(bonuses.ElectResi),
    darkResi: positive(bonuses.DarkResi),
    lightResi: positive(bonuses.LightResi),
    elementalTotal: elemental,
    grandTotal: positive(bonuses.ReduceResi) + elemental,
  };
}

function adminBattleProtectionSummary(account, options = {}) {
  const grids = BATTLE_PROTECTION_GRIDS.map((grid) => describeGrid(grid, account, options));
  return {
    grids,
    openedCount: grids.filter((grid) => grid.opened).length,
    totalGrids: grids.length,
    maxedCount: grids.filter((grid) => grid.isMaxed).length,
    totals: totalsFor(account, options),
    isMaxed: grids.every((grid) => grid.isMaxed),
  };
}

function fail(reason, extra = {}) {
  return { ok: false, reason, ...extra };
}

// Validate every wanted crystal before touching anything, so a
// failure changes nothing.
function validateCrystals(options = {}) {
  const templates = itemTemplates(options);
  for (const grid of BATTLE_PROTECTION_GRIDS) {
    const seen = new Set();
    for (const templateId of grid.crystals) {
      const template = templates.get(templateId);
      if (!template) return fail('battle-protection-crystal-missing', { templateId });
      if (!isValidCrystalForGrid(template, grid.gridType)) {
        return fail('battle-protection-crystal-invalid', {
          templateId, gridType: grid.gridType, gridPos: grid.gridPos,
        });
      }
      if (grid.gridType === 2) {
        const property = integer(template.Property1);
        if (seen.has(property)) {
          return fail('battle-protection-crystal-duplicate', {
            templateId, gridType: grid.gridType, gridPos: grid.gridPos,
          });
        }
        seen.add(property);
      }
    }
  }
  return { ok: true };
}

// Open all seven Battle Protection grids and socket the best (level
// 12) crystal in every socket. Grids already there are reported
// separately; a second call changes nothing. Nothing is consumed:
// no Kingdom Marks, no crystals, no gold — the state is set directly,
// exactly like a player who opened every grid and socketed the best
// crystal in every socket.
function adminMaxBattleProtection(account, options = {}) {
  const validated = validateCrystals(options);
  if (!validated.ok) return validated;
  const state = (account && account.gameState) || {};
  const before = adminBattleProtectionSummary(account, options);
  const maxed = [];
  const alreadyMax = [];
  for (const grid of before.grids) {
    if (grid.isMaxed) {
      alreadyMax.push(grid);
      continue;
    }
    maxed.push({ ...grid, crystalsBefore: grid.crystals });
  }
  account.gameState = { ...state, battleGuard: wantedState() };
  const after = adminBattleProtectionSummary(account, options);
  return {
    ok: true,
    maxed,
    alreadyMax,
    battleProtection: after,
    totalsBefore: before.totals,
    totalsAfter: after.totals,
  };
}

module.exports = {
  BATTLE_PROTECTION_GRIDS,
  ELEMENT_NAMES,
  SOCKET_COUNT,
  adminBattleProtectionSummary,
  adminMaxBattleProtection,
  crystalName,
  isValidCrystalForGrid,
  wantedState,
};
