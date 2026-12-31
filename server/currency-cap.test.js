'use strict';

// Regression: Dec 31, 2026 — Neide's gold went 5,000 over INT32_MAX
// (2,147,488,647) and both Ivoneide and Neide black-screened on login with
// all three wallet currencies at exactly INT32_MAX (2,147,483,647), while
// Dex — whose three currencies are all below the max — logs in fine. The
// admin grant left the accounts at the absolute max; gameplay gold (Wilds
// mine income settled on every PlayerInfo, quest rewards) added on top
// without clamping. The client reads the wallet as signed 32-bit ints and
// adds the two Balens fields together (`giftToken + point`) in several
// places, so a value at the absolute max leaves no headroom for any
// client-side addition. Currencies now clamp to a safe cap 100,000 below
// the absolute max (2,147,383,647): enough headroom for any small
// client-side addition, small enough not to touch Dex (his highest
// currency, Balens, is 2,147,306,831 — 76,816 below the safe cap).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  MAX_PROTO_INT,
  SAFE_CURRENCY_CAP,
  clampCurrency,
  clampGameStateCurrencies,
  playerCurrencyFields,
  castleYieldFields,
} = require('./currencies');
const { applyTutorialQuestRewards } = require('./tutorial-progression');
const { applyAdminGrant } = require('./admin-economy');

const ABSOLUTE_MAX = 0x7fffffff; // 2,147,483,647

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  assert.ok(file, `bundled ${name} table is present`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}
const playerGradeExp = new Map(loadTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 3)
  .map((row) => [Number(row.Grades), Number(row.Data)]));
const questTemplates = loadTable('t_s_questtemplate');
const quest45 = questTemplates.find((row) => Number(row.TemplateId) === 45);
const questGoods = loadTable('t_s_questgood');

test('the safe currency cap sits 100,000 below the absolute INT32_MAX', () => {
  assert.equal(MAX_PROTO_INT, ABSOLUTE_MAX);
  assert.equal(SAFE_CURRENCY_CAP, ABSOLUTE_MAX - 100000);
  assert.equal(SAFE_CURRENCY_CAP, 2147383647);
});

test('clampCurrency caps wallet values at the safe cap, never the absolute max', () => {
  // Neide's exact live value: 5,000 over the absolute max.
  assert.equal(clampCurrency(2147488647), SAFE_CURRENCY_CAP);
  // Ivoneide's exact live value: exactly at the absolute max.
  assert.equal(clampCurrency(ABSOLUTE_MAX), SAFE_CURRENCY_CAP);
  assert.equal(clampCurrency(SAFE_CURRENCY_CAP), SAFE_CURRENCY_CAP);
  assert.equal(clampCurrency(SAFE_CURRENCY_CAP - 1), SAFE_CURRENCY_CAP - 1);
  assert.equal(clampCurrency(0), 0);
  assert.equal(clampCurrency(-5), 0);
  assert.equal(clampCurrency('invalid'), 0);
});

test('clampGameStateCurrencies repairs Neide and Ivoneide to the safe cap', () => {
  // Neide (live, Dec 31 ~02:24): gold 5,000 over max, Balens/bound at max.
  const neide = { gold: 2147488647, balens: ABSOLUTE_MAX, boundBalens: ABSOLUTE_MAX };
  assert.equal(clampGameStateCurrencies(neide), true);
  assert.deepEqual(neide, {
    gold: SAFE_CURRENCY_CAP,
    balens: SAFE_CURRENCY_CAP,
    boundBalens: SAFE_CURRENCY_CAP,
  });
  // Ivoneide (live, Dec 31 ~02:27): all three exactly at the absolute max.
  const ivoneide = { gold: ABSOLUTE_MAX, balens: ABSOLUTE_MAX, boundBalens: ABSOLUTE_MAX };
  assert.equal(clampGameStateCurrencies(ivoneide), true);
  assert.deepEqual(ivoneide, {
    gold: SAFE_CURRENCY_CAP,
    balens: SAFE_CURRENCY_CAP,
    boundBalens: SAFE_CURRENCY_CAP,
  });
  // Legacy `point` / `giftToken` aliases are clamped the same way.
  const legacy = { point: ABSOLUTE_MAX, giftToken: ABSOLUTE_MAX + 1000 };
  assert.equal(clampGameStateCurrencies(legacy), true);
  assert.deepEqual(legacy, { point: SAFE_CURRENCY_CAP, giftToken: SAFE_CURRENCY_CAP });
});

test('clampGameStateCurrencies leaves Dex untouched (all currencies below the safe cap)', () => {
  // Dex (live, Dec 31 ~02:24): gold 961,077,997, Balens 2,147,306,831,
  // bound Balens 2,146,261,824 — all below SAFE_CURRENCY_CAP (2,147,383,647).
  const dex = { gold: 961077997, balens: 2147306831, boundBalens: 2146261824 };
  assert.equal(clampGameStateCurrencies(dex), false);
  assert.deepEqual(dex, { gold: 961077997, balens: 2147306831, boundBalens: 2146261824 });
});

test('PlayerMsg currency fields and castle gold total never exceed the safe cap', () => {
  const maxed = { balens: ABSOLUTE_MAX, boundBalens: ABSOLUTE_MAX, gold: 2147488647 };
  assert.deepEqual(playerCurrencyFields(maxed), {
    point: SAFE_CURRENCY_CAP,
    giftToken: SAFE_CURRENCY_CAP,
  });
  const payload = castleYieldFields({ gameState: maxed, buildings: [], buildingTemplates: [] });
  assert.equal(payload.goldTotalCount, SAFE_CURRENCY_CAP);
});

test('a quest reward on a maxed account does not push gold over the safe cap', () => {
  // Quest 45 rewards 10,000 gold. On an account already at the absolute
  // max, the reward must land at the safe cap, not MAX + 10,000.
  const account = { grade: 1, job: 1, gameState: { gp: 0, gold: ABSOLUTE_MAX } };
  const reward = applyTutorialQuestRewards(account, quest45, playerGradeExp, questGoods);
  assert.equal(reward.gold, 10000);
  assert.equal(account.gameState.gold, SAFE_CURRENCY_CAP);
  assert.ok(account.gameState.gold <= SAFE_CURRENCY_CAP);
});

test('an admin grant that would push a wallet over the safe cap is rejected', () => {
  const templates = new Map([[101, { TemplateId: 101, MaxCount: 20 }]]);
  const thresholds = [{ Types: 4, Grades: 1, Data: 60 }];
  // Neide's Balens are at the absolute max: any positive grant is over.
  const neide = { userId: 32, job: 3, sex: 0, gameState: { gold: 100, balens: ABSOLUTE_MAX, boundBalens: 100, inventory: [] } };
  const rejected = applyAdminGrant(neide, { currencies: { balens: 1 } },
    { itemTemplates: templates, vipGradeThresholds: thresholds, now: 1234 });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'currency-limit');
  assert.equal(neide.gameState.balens, ABSOLUTE_MAX);
  // A grant that lands exactly on the safe cap succeeds.
  const ivoneide = { userId: 31, job: 3, sex: 0, gameState: { gold: 100, balens: SAFE_CURRENCY_CAP - 5000, boundBalens: 100, inventory: [] } };
  const granted = applyAdminGrant(ivoneide, { currencies: { balens: 5000 } },
    { itemTemplates: templates, vipGradeThresholds: thresholds, now: 1234 });
  assert.equal(granted.ok, true);
  assert.equal(granted.balances.balens, SAFE_CURRENCY_CAP);
  assert.equal(ivoneide.gameState.balens, SAFE_CURRENCY_CAP);
});
