'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  ZODIAC_NAMES_PT,
  MAP_MAX,
  FORMATION_MAX,
  describeSign,
  adminAstrologySummary,
  adminMaxAstrology,
} = require('./admin-astrology');
const { stargazingStatBonuses } = require('./stargazing');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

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

const mapRows = table('t_s_starmap');
const formationRows = table('t_s_starformation');
const options = { mapRows, formationRows };

const USER_ID = 7003;

// Dex's Áries from his prints (30/12): Mapa Nv.3 · 0 Estrela
// (ATQ +336 -> 338) and Potencial Bronze grade 4 cell 9 (+1462 -> 1695,
// 50% enchant chance). The other signs start at the defaults.
function sign(index, overrides = {}) {
  return {
    index,
    mapRank: 1,
    mapStarGrade: 0,
    mapFragments: 0,
    formationPoints: 0,
    formationRank: 1,
    formationStarGrade: 0,
    formationLuck: 0,
    ...overrides,
  };
}

function account(signs = []) {
  return {
    userId: USER_ID,
    grade: 160,
    gameState: {
      gold: 1108000000,
      inventory: [{ bagType: 1, objectId: 0, templateId: 2125135, count: 447 }],
      stargazing: {
        dig: { dayKey: '2026-12-30', usedCount: 0, nextNodeId: 1, nodes: [], remainingCoordinates: [] },
        zodiacSigns: signs,
      },
    },
  };
}

function dexLikeAccount() {
  return account([
    sign(1, { mapRank: 3, mapStarGrade: 0, mapFragments: 0, formationRank: 1, formationStarGrade: 4, formationPoints: 9, formationLuck: 0 }),
  ]);
}

test('the top stage exists for all 12 signs in both tables', () => {
  assert.deepEqual(MAP_MAX, { rank: 18, starGrade: 5, cell: 9 });
  assert.deepEqual(FORMATION_MAX, { rank: 1, starGrade: 5, cell: 9 });
  assert.equal(ZODIAC_NAMES_PT.length, 12);
  assert.equal(ZODIAC_NAMES_PT[0], 'Áries');
  assert.equal(ZODIAC_NAMES_PT[11], 'Peixes');
  for (let type = 1; type <= 12; type += 1) {
    const mapTop = mapRows.find((row) => Number(row.Type) === type
      && Number(row.Rank) === MAP_MAX.rank
      && Number(row.StarGrade) === MAP_MAX.starGrade
      && Number(row.Cell) === MAP_MAX.cell);
    assert.ok(mapTop, `map top for sign ${type}`);
    assert.equal(mapTop.Expend2, '1,5', `map top of sign ${type} requires formation grade 5`);
    const formationTop = formationRows.find((row) => Number(row.Type) === type
      && Number(row.Rank) === FORMATION_MAX.rank
      && Number(row.StarGrade) === FORMATION_MAX.starGrade
      && Number(row.Cell) === FORMATION_MAX.cell);
    assert.ok(formationTop, `formation top for sign ${type}`);
    assert.deepEqual(
      formationTop.AttributeValue.split('|').map((pair) => pair.split(',').map(Number)),
      [[6, 2000], [7, 2000], [8, 2000], [9, 2000], [10, 10000]],
      `formation top attributes of sign ${type}`,
    );
  }
  // The Id+1 chain the in-game flow walks is contiguous per sign.
  for (let type = 1; type <= 12; type += 1) {
    const ids = mapRows.filter((row) => Number(row.Type) === type)
      .map((row) => Number(row.Id)).sort((a, b) => a - b);
    assert.equal(ids.length, 1080, `map rows of sign ${type}`);
    assert.ok(ids.every((id, i) => i === 0 || id - ids[i - 1] === 1), `map Ids of sign ${type} contiguous`);
    const formationIds = formationRows.filter((row) => Number(row.Type) === type)
      .map((row) => Number(row.Id)).sort((a, b) => a - b);
    assert.equal(formationIds.length, 60, `formation rows of sign ${type}`);
    assert.ok(formationIds.every((id, i) => i === 0 || id - formationIds[i - 1] === 1), `formation Ids of sign ${type} contiguous`);
  }
});

test('summary reports Dex-like state and matches his prints', () => {
  const dex = dexLikeAccount();
  const summary = adminAstrologySummary(dex, options);
  assert.equal(summary.totalSigns, 12);
  assert.equal(summary.mapMaxedCount, 0);
  assert.equal(summary.formationMaxedCount, 0);
  const aries = summary.signs[0];
  assert.equal(aries.name, 'Áries');
  assert.equal(aries.map.rank, 3);
  assert.equal(aries.map.starGrade, 0);
  assert.equal(aries.map.cell, 0);
  // Print 1: ATQ +336, DEF +336, ATQM +336, DEFM +336, PV +3460.
  assert.deepEqual(aries.map.attributes, {
    attack: 336, defence: 336, magicattack: 336, magicdefence: 336, live: 3460,
  });
  assert.equal(aries.formation.rank, 1);
  assert.equal(aries.formation.starGrade, 4);
  assert.equal(aries.formation.cell, 9);
  // Print 2: ATQ/DEF/ATQM/DEFM +1462, PV +7308.
  assert.deepEqual(aries.formation.attributes, {
    attack: 1462, defence: 1462, magicattack: 1462, magicdefence: 1462, live: 7308,
  });
  assert.equal(aries.isMaxed, false);
  // The other 11 signs are at the defaults.
  assert.ok(summary.signs.slice(1).every((entry) => entry.map.rank === 1
    && entry.map.starGrade === 0 && entry.formation.starGrade === 0));
});

test('max-all brings every sign to the top of both tabs and consumes nothing', () => {
  const dex = dexLikeAccount();
  const goldBefore = dex.gameState.gold;
  const inventoryBefore = JSON.parse(JSON.stringify(dex.gameState.inventory));
  const result = adminMaxAstrology(dex, options, 'all');
  assert.equal(result.ok, true);
  assert.equal(result.scope, 'all');
  assert.equal(result.map.maxed.length, 12);
  assert.equal(result.map.alreadyMax.length, 0);
  assert.equal(result.map.skipped.length, 0);
  assert.equal(result.formation.maxed.length, 12);
  assert.equal(result.formation.alreadyMax.length, 0);
  assert.equal(result.formation.skipped.length, 0);
  // Áries before -> after, both tabs.
  const ariesMap = result.map.maxed[0];
  assert.equal(ariesMap.name, 'Áries');
  assert.deepEqual(ariesMap.before, { rank: 3, starGrade: 0, cell: 0, rankMax: 18, starGradeMax: 5, cellMax: 9, attributes: { attack: 336, defence: 336, magicattack: 336, magicdefence: 336, live: 3460 }, templateKnown: true, isMaxed: false });
  assert.deepEqual(ariesMap.after, { rank: 18, starGrade: 5, cell: 9, rankMax: 18, starGradeMax: 5, cellMax: 9, attributes: { attack: 3014, defence: 3014, magicattack: 3014, magicdefence: 3014, live: 31044 }, templateKnown: true, isMaxed: true });
  const ariesFormation = result.formation.maxed[0];
  assert.deepEqual(ariesFormation.before, { rank: 1, starGrade: 4, cell: 9, luck: 0, rankMax: 1, starGradeMax: 5, cellMax: 9, attributes: { attack: 1462, defence: 1462, magicattack: 1462, magicdefence: 1462, live: 7308 }, templateKnown: true, isMaxed: false });
  assert.deepEqual(ariesFormation.after, { rank: 1, starGrade: 5, cell: 9, luck: 0, rankMax: 1, starGradeMax: 5, cellMax: 9, attributes: { attack: 2000, defence: 2000, magicattack: 2000, magicdefence: 2000, live: 10000 }, templateKnown: true, isMaxed: true });
  // Everything is maxed now, and the totals match the tables.
  const after = adminAstrologySummary(dex, options);
  assert.equal(after.fullyMaxedCount, 12);
  assert.equal(after.mapMaxedCount, 12);
  assert.equal(after.formationMaxedCount, 12);
  assert.deepEqual(result.totalBonusesAfter, {
    attack: 67703, defence: 67703, magicattack: 67703, magicdefence: 67703, live: 338506,
  });
  assert.deepEqual(after.totalBonuses, result.totalBonusesAfter);
  const live = stargazingStatBonuses(dex.gameState, mapRows, formationRows);
  assert.equal(live.Attack, 67703);
  assert.equal(live.Live, 338506);
  // Nothing consumed, nothing else touched.
  assert.equal(dex.gameState.gold, goldBefore);
  assert.deepEqual(dex.gameState.inventory, inventoryBefore);
  assert.deepEqual(dex.gameState.stargazing.dig, {
    dayKey: '2026-12-30', usedCount: 0, nextNodeId: 1, nodes: [], remainingCoordinates: [],
  });
  // Idempotent: a second call changes nothing.
  const second = adminMaxAstrology(dex, options, 'all');
  assert.equal(second.map.maxed.length, 0);
  assert.equal(second.map.alreadyMax.length, 12);
  assert.equal(second.formation.maxed.length, 0);
  assert.equal(second.formation.alreadyMax.length, 12);
  assert.deepEqual(second.totalBonusesBefore, second.totalBonusesAfter);
});

test('max-map and max-formation only touch their own tab', () => {
  const dex = dexLikeAccount();
  const mapOnly = adminMaxAstrology(dex, options, 'map');
  assert.equal(mapOnly.map.maxed.length, 12);
  assert.equal(mapOnly.formation.maxed.length, 0);
  assert.equal(mapOnly.formation.alreadyMax.length, 0);
  const summary = adminAstrologySummary(dex, options);
  assert.equal(summary.mapMaxedCount, 12);
  assert.equal(summary.formationMaxedCount, 0);
  assert.equal(summary.signs[0].formation.starGrade, 4);
  assert.equal(summary.signs[0].formation.cell, 9);

  const fresh = dexLikeAccount();
  const formationOnly = adminMaxAstrology(fresh, options, 'formation');
  assert.equal(formationOnly.formation.maxed.length, 12);
  assert.equal(formationOnly.map.maxed.length, 0);
  const freshSummary = adminAstrologySummary(fresh, options);
  assert.equal(freshSummary.formationMaxedCount, 12);
  assert.equal(freshSummary.mapMaxedCount, 0);
  assert.equal(freshSummary.signs[0].map.rank, 3);
  // A failed enchant's luck is cleared when the formation is maxed.
  const unlucky = account([sign(2, { formationLuck: 73 })]);
  const done = adminMaxAstrology(unlucky, options, 'formation');
  assert.equal(done.formation.maxed.length, 12);
  assert.equal(unlucky.gameState.stargazing.zodiacSigns[1].formationLuck, 0);
});

test('a sign already at the top is reported, not rewritten', () => {
  const dex = account([
    sign(1, { mapRank: 18, mapStarGrade: 5, mapFragments: 9, formationRank: 1, formationStarGrade: 5, formationPoints: 9 }),
    sign(2, { mapRank: 18, mapStarGrade: 5, mapFragments: 9 }),
  ]);
  const result = adminMaxAstrology(dex, options, 'all');
  assert.equal(result.map.maxed.length, 10);
  assert.equal(result.map.alreadyMax.length, 2);
  assert.deepEqual(result.map.alreadyMax.map((entry) => entry.name), ['Áries', 'Touro']);
  assert.equal(result.formation.maxed.length, 11);
  assert.equal(result.formation.alreadyMax.length, 1);
  assert.equal(result.formation.alreadyMax[0].name, 'Áries');
});

test('a sign whose top template is missing is skipped, not failed', () => {
  const dex = dexLikeAccount();
  const noTwelve = {
    mapRows: mapRows.filter((row) => Number(row.Type) !== 12),
    formationRows,
  };
  const result = adminMaxAstrology(dex, noTwelve, 'all');
  assert.equal(result.ok, true);
  const changed = adminAstrologySummary(dex, options);
  // Only the map of Peixes was skipped (its map rows were removed);
  // its formation was still maxed.
  assert.equal(changed.signs[11].map.rank, 1);
  assert.equal(changed.signs[11].map.isMaxed, false);
  assert.equal(changed.signs[11].formation.starGrade, 5);
  assert.equal(changed.signs[11].formation.isMaxed, true);
  assert.deepEqual(result.map.skipped, [{ index: 12, name: 'Peixes', reason: 'missing-template' }]);
  assert.equal(result.map.maxed.length, 11);
  assert.equal(result.formation.maxed.length, 12);
  // With both tables empty, everything is skipped and nothing changes.
  const empty = adminMaxAstrology(dexLikeAccount(), { mapRows: [], formationRows: [] }, 'all');
  assert.equal(empty.map.maxed.length, 0);
  assert.equal(empty.map.skipped.length, 12);
  assert.equal(empty.formation.maxed.length, 0);
  assert.equal(empty.formation.skipped.length, 12);
});

test('describeSign is safe for unknown stages', () => {
  const described = describeSign(sign(5, { mapRank: 99, mapStarGrade: 9, mapFragments: 99 }), options);
  assert.equal(described.name, 'Leão');
  assert.equal(described.map.templateKnown, false);
  assert.deepEqual(described.map.attributes, { attack: 0, defence: 0, magicattack: 0, magicdefence: 0, live: 0 });
  assert.equal(described.isMaxed, false);
});
