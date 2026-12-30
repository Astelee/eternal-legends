'use strict';

// Admin (Astrology / Stargazing) operations.
//
// The Astrology panel has two tabs, both per zodiac sign (12 signs,
// Type 1-12 = Áries, Touro, Gêmeos, Câncer, Leão, Virgem, Libra,
// Escorpião, Sagitário, Capricórnio, Aquário, Peixes):
//
// - Mapa Estelar (Star Map, server/stargazing.js op 3): each sign has a
//   mapRank (1-18), a mapStarGrade (0-5) and mapFragments (the cell,
//   0-9) — one row of t_s_starmap per (Type, Rank, StarGrade, Cell).
//   The in-game Aprimorar flow advances one template at a time
//   (nextTemplate = Id + 1) and costs sign materials (e.g. 2125135 for
//   Áries) plus gold, and each step requires the formation of the same
//   sign to be at least the Expend2 grade (the top map stages require
//   formationStarGrade 5). Map upgrades always succeed.
// - Potencial Estelar (Star Potential / formation, op 2): each sign has
//   a formationRank (always 1 — the only tier in t_s_starformation is
//   Bronze), a formationStarGrade (0-5) and formationPoints (the cell,
//   0-9), plus formationLuck (0-100). The in-game Encantar flow
//   advances one template at a time and only succeeds with probability
//   `Probably` (50% at the top stages) plus the accumulated luck;
//   a failed attempt consumes the materials and raises the luck instead.
//   Bringing 12 signs to the top of both tabs that way would take
//   hundreds of attempts, thousands of materials and billions of gold
//   the player does not have.
//
// These helpers are the server-side counterpart: they use the
// astrology system's own data (t_s_starmap / t_s_starformation) and
// write the account's zodiac signs directly to the top stage of both
// tabs — map (18, 5, 9) and formation (1, 5, 9), luck 0 — exactly like
// an upgrade that succeeded on every attempt. The HTTP route in
// index.js owns authentication, persistence (saveAccount) and pushing
// the snapshot to a live session (packet 275 StargazingResponseMsg
// plus player/hero info, so the power gain shows up).
//
// The top stage exists for every sign in both tables (verified:
// t_s_starmap has 12 x 1080 contiguous rows, t_s_starformation
// 12 x 60 contiguous rows), so nothing is skipped on a full table.
// At the top of both tabs one sign gives (map + formation):
// Áries ATQ/DEF/ATQM/DEFM +5014, PV +41044; the other signs vary
// (one attribute doubled to 6028 on the map side, PV 15672 — 23207
// for Capricórnio/Aquário). All 12 signs at the top give
// ATQ/DEF/ATQM/DEFM +67703 and PV +338506 in total.
//
// Out of scope, deliberately untouched:
// - The third Astrology tab, Desejo Estelar (Star Wish, op 1): it
//   spends Star Wish items / balens on random drops, it has no level
//   or star to max, and the request was only about the two tabs.
// - The daily dig (stargazing.dig, op 4/5): a separate daily system,
//   preserved untouched — the helpers only replace zodiacSigns.
// - Signs the account does not have yet: stargazingSigns defaults a
//   missing sign to map (1, 0, 0) / formation (1, 0, 0), so max-all
//   still brings it to the top; nothing is invented beyond the
//   account's own 12 signs.
//
// Everything here is pure with respect to the server process: no DB,
// no sockets, no globals. Options are the same shape the game
// handlers use: { mapRows, formationRows }.

const {
  stargazingSigns,
  stargazingStatBonuses,
} = require('./stargazing');

const ZODIAC_NAMES_PT = [
  'Áries',
  'Touro',
  'Gêmeos',
  'Câncer',
  'Leão',
  'Virgem',
  'Libra',
  'Escorpião',
  'Sagitário',
  'Capricórnio',
  'Aquário',
  'Peixes',
];

const ZODIAC_COUNT = 12;

// Top of the Mapa Estelar: Rank 18, 5 stars, cell 9.
const MAP_MAX = { rank: 18, starGrade: 5, cell: 9 };
// Top of the Potencial Estelar: Rank 1 (Bronze, the only tier in the
// table), 5 stars, cell 9.
const FORMATION_MAX = { rank: 1, starGrade: 5, cell: 9 };

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function rowsByKey(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = [
      integer(row && row.Type),
      integer(row && row.Rank),
      integer(row && row.StarGrade),
      integer(row && row.Cell),
    ].join('|');
    if (!map.has(key)) map.set(key, row);
  }
  return map;
}

function templateAt(index, type, rank, starGrade, cell) {
  return index.get([
    integer(type),
    integer(rank),
    integer(starGrade),
    integer(cell),
  ].join('|')) || null;
}

// Same attribute mapping as attributeValues in server/stargazing.js:
// 6 attack, 7 defence, 8 magicattack, 9 magicdefence, 10 live.
function attributeValues(template) {
  const result = { attack: 0, defence: 0, magicattack: 0, magicdefence: 0, live: 0 };
  const target = new Map([[6, 'attack'], [7, 'defence'], [8, 'magicattack'], [9, 'magicdefence'], [10, 'live']]);
  for (const pair of String(template && template.AttributeValue || '').split('|')) {
    const [idText, valueText] = pair.split(',');
    const key = target.get(Number(idText));
    const value = Number(valueText);
    if (key && Number.isFinite(value)) result[key] = Math.max(0, Math.floor(value));
  }
  return result;
}

function isMapMaxed(sign) {
  return integer(sign.mapRank) === MAP_MAX.rank
    && integer(sign.mapStarGrade) === MAP_MAX.starGrade
    && integer(sign.mapFragments) === MAP_MAX.cell;
}

function isFormationMaxed(sign) {
  return integer(sign.formationRank) === FORMATION_MAX.rank
    && integer(sign.formationStarGrade) === FORMATION_MAX.starGrade
    && integer(sign.formationPoints) === FORMATION_MAX.cell;
}

function describeSign(sign, options = {}) {
  const mapIndex = rowsByKey(options.mapRows);
  const formationIndex = rowsByKey(options.formationRows);
  const mapTemplate = templateAt(mapIndex, sign.index, sign.mapRank, sign.mapStarGrade, sign.mapFragments);
  const formationTemplate = templateAt(
    formationIndex, sign.index, sign.formationRank, sign.formationStarGrade, sign.formationPoints,
  );
  return {
    index: integer(sign.index),
    name: ZODIAC_NAMES_PT[integer(sign.index) - 1] || '',
    map: {
      rank: integer(sign.mapRank),
      starGrade: integer(sign.mapStarGrade),
      cell: integer(sign.mapFragments),
      rankMax: MAP_MAX.rank,
      starGradeMax: MAP_MAX.starGrade,
      cellMax: MAP_MAX.cell,
      attributes: attributeValues(mapTemplate),
      templateKnown: Boolean(mapTemplate),
      isMaxed: isMapMaxed(sign),
    },
    formation: {
      rank: integer(sign.formationRank),
      starGrade: integer(sign.formationStarGrade),
      cell: integer(sign.formationPoints),
      luck: Math.max(0, integer(sign.formationLuck)),
      rankMax: FORMATION_MAX.rank,
      starGradeMax: FORMATION_MAX.starGrade,
      cellMax: FORMATION_MAX.cell,
      attributes: attributeValues(formationTemplate),
      templateKnown: Boolean(formationTemplate),
      isMaxed: isFormationMaxed(sign),
    },
    isMaxed: isMapMaxed(sign) && isFormationMaxed(sign),
  };
}

function totalBonuses(account, options = {}) {
  const bonuses = stargazingStatBonuses(
    (account && account.gameState) || {}, options.mapRows || [], options.formationRows || [],
  );
  return {
    attack: Math.max(0, integer(bonuses.Attack)),
    defence: Math.max(0, integer(bonuses.Defence)),
    magicattack: Math.max(0, integer(bonuses.MagicAttack)),
    magicdefence: Math.max(0, integer(bonuses.MagicDefence)),
    live: Math.max(0, integer(bonuses.Live)),
  };
}

function adminAstrologySummary(account, options = {}) {
  const signs = stargazingSigns((account && account.gameState) || {})
    .map((sign) => describeSign(sign, options));
  return {
    signs,
    totalSigns: signs.length,
    mapMaxedCount: signs.filter((sign) => sign.map.isMaxed).length,
    formationMaxedCount: signs.filter((sign) => sign.formation.isMaxed).length,
    fullyMaxedCount: signs.filter((sign) => sign.isMaxed).length,
    mapMax: { ...MAP_MAX },
    formationMax: { ...FORMATION_MAX },
    totalBonuses: totalBonuses(account, options),
  };
}

// Bring every sign to the top of the Mapa Estelar and/or the Potencial
// Estelar, depending on scope ('all' | 'map' | 'formation'). Signs
// already there are reported separately; a sign whose top template is
// missing from the loaded tables is reported and skipped instead of
// failing the whole call; a second call changes nothing. Nothing is
// consumed — no materials, no gold, no luck roll. Only zodiacSigns is
// replaced; the rest of gameState.stargazing (e.g. the daily dig) and
// everything else on the account is left untouched.
function adminMaxAstrology(account, options = {}, scope = 'all') {
  const normalizedScope = scope === 'map' ? 'map' : scope === 'formation' ? 'formation' : 'all';
  const doMap = normalizedScope === 'all' || normalizedScope === 'map';
  const doFormation = normalizedScope === 'all' || normalizedScope === 'formation';
  const state = (account && account.gameState) || {};
  const signs = stargazingSigns(state);
  const mapIndex = rowsByKey(options.mapRows);
  const formationIndex = rowsByKey(options.formationRows);
  const before = adminAstrologySummary(account, options);
  const totalBonusesBefore = before.totalBonuses;

  const nextSigns = signs.map((sign) => ({ ...sign }));
  const map = { maxed: [], alreadyMax: [], skipped: [] };
  const formation = { maxed: [], alreadyMax: [], skipped: [] };

  for (const next of nextSigns) {
    const beforeSign = before.signs.find((entry) => entry.index === next.index);
    if (doMap) {
      if (isMapMaxed(next)) {
        map.alreadyMax.push(beforeSign);
      } else if (!templateAt(mapIndex, next.index, MAP_MAX.rank, MAP_MAX.starGrade, MAP_MAX.cell)) {
        map.skipped.push({ index: next.index, name: beforeSign.name, reason: 'missing-template' });
      } else {
        next.mapRank = MAP_MAX.rank;
        next.mapStarGrade = MAP_MAX.starGrade;
        next.mapFragments = MAP_MAX.cell;
        map.maxed.push({
          index: next.index,
          name: beforeSign.name,
          before: beforeSign.map,
          after: describeSign(next, options).map,
        });
      }
    }
    if (doFormation) {
      if (isFormationMaxed(next)) {
        formation.alreadyMax.push(beforeSign);
      } else if (!templateAt(
        formationIndex, next.index, FORMATION_MAX.rank, FORMATION_MAX.starGrade, FORMATION_MAX.cell,
      )) {
        formation.skipped.push({ index: next.index, name: beforeSign.name, reason: 'missing-template' });
      } else {
        next.formationRank = FORMATION_MAX.rank;
        next.formationStarGrade = FORMATION_MAX.starGrade;
        next.formationPoints = FORMATION_MAX.cell;
        // At the top there is nothing left to enchant; the success path
        // of the in-game flow resets the luck to 0 as well.
        next.formationLuck = 0;
        formation.maxed.push({
          index: next.index,
          name: beforeSign.name,
          before: beforeSign.formation,
          after: describeSign(next, options).formation,
        });
      }
    }
  }

  account.gameState = {
    ...state,
    stargazing: {
      ...(state.stargazing || {}),
      zodiacSigns: nextSigns,
    },
  };
  const after = adminAstrologySummary(account, options);
  return {
    ok: true,
    scope: normalizedScope,
    map,
    formation,
    signs: after.signs,
    totalBonusesBefore,
    totalBonusesAfter: after.totalBonuses,
  };
}

module.exports = {
  ZODIAC_NAMES_PT,
  ZODIAC_COUNT,
  MAP_MAX,
  FORMATION_MAX,
  describeSign,
  adminAstrologySummary,
  adminMaxAstrology,
};
