'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DAY_MS,
  dayStartAtReset,
  dailySignInfo,
  claimDailySign,
  normalizeDailySignState,
} = require('./daily-sign');

function releaseRows(file, table) {
  const fullPath = path.join(__dirname, '..', 'res', 'release', 'config', file);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8'))[table];
}

const conditions = releaseRows('t_s_dropcondition-31fec41ba1.json', 't_s_dropcondition');
const drops = releaseRows('t_s_dropitem-358e5cbc6e.json', 't_s_dropitem');
const itemTemplates = new Map(releaseRows('t_s_itemtemplate-43b07d7a92.json', 't_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const now = Date.UTC(2026, 9, 28, 8);

test('daily sign state follows the shipped 28-day reward calendar and 05:00 Brasília reset', () => {
  const start = dayStartAtReset(now);
  // 08:00 UTC == 05:00 Brasília (the reset hour, now in Brasília time).
  assert.equal(new Date(start).toISOString(), '2026-10-28T08:00:00.000Z');
  assert.equal(normalizeDailySignState({}, conditions, now).maxDays, 28);
  const account = { gameState: {} };
  const info = dailySignInfo(account, conditions, now);
  assert.equal(info.currentDayIndex, 0);
  assert.equal(info.response.signDate, '2026-10-28 05:00:00');
  assert.equal(info.response.signTimes, 0);
  assert.equal(info.response.signSite, 0);
});

test('daily sign claims grant the configured reward once and advance the native bitmask', () => {
  const account = { userId: 7, gameState: { inventory: [] } };
  const first = claimDailySign(account, { optType: 2 }, conditions, drops, {
    itemTemplates, now,
  });
  assert.equal(first.ok, true);
  assert.equal(first.day, 1);
  assert.equal(first.info.response.signTimes, 1);
  assert.equal(first.info.response.signSite, 1 << 27);
  assert.equal(account.gameState.inventory[0].templateId, 2030102);
  assert.equal(claimDailySign(account, { optType: 2 }, conditions, drops, {
    itemTemplates, now,
  }).reason, 'already-signed');

  const second = claimDailySign(account, { optType: 2 }, conditions, drops, {
    itemTemplates, now: now + DAY_MS,
  });
  assert.equal(second.ok, true);
  assert.equal(second.day, 2);
  assert.equal(second.info.response.signTimes, 2);
  assert.equal(second.info.response.signSite, (1 << 27) | (1 << 26));
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 2060014).count, 4);
});

test('daily sign rejects stale cells and unprovisioned free make-up operations without changing rewards', () => {
  const account = { userId: 8, gameState: { inventory: [] } };
  const before = structuredClone(account.gameState);
  assert.equal(claimDailySign(account, { optType: 2, index: 2 }, conditions, drops, {
    itemTemplates, now,
  }).reason, 'sign-day-not-current');
  assert.equal(claimDailySign(account, { optType: 3, payType: 0 }, conditions, drops, {
    itemTemplates, now,
  }).reason, 'unsupported-sign-payment');
  assert.equal(claimDailySign(account, { optType: 4 }, conditions, drops, {
    itemTemplates, now,
  }).reason, 'unsupported-sign-operation');
  assert.deepEqual(account.gameState, before);
});

test('daily sign sends item rewards to mail when the bag is full', () => {
  const inventory = Array.from({ length: 100 }, (_, pos) => ({
    id: pos + 1, templateId: 999000 + pos, count: 1, bagType: 1, objectId: 0, pos,
  }));
  const account = { userId: 9, nickName: 'DailySign', gameState: { inventory } };
  const result = claimDailySign(account, { optType: 2 }, conditions, drops, {
    itemTemplates, bagCapacity: 100, now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.delivery.delivery, 'mail');
  assert.equal(account.gameState.mailbox.length, 1);
  assert.equal(account.gameState.mailbox[0].attachments[0].templateId, 2030102);
  assert.equal(account.gameState.dailySign.signTimes, 1);
});

test('daily sign starts a fresh cycle after its final configured day', () => {
  const start = dayStartAtReset(now);
  const state = normalizeDailySignState({ dailySign: {
    startTimeMs: start, signSite: 0x0fffffff,
  } }, conditions, start + 28 * DAY_MS);
  assert.equal(state.currentDayIndex, 0);
  assert.equal(state.state.startTimeMs, start + 28 * DAY_MS);
  assert.equal(state.state.signSite, 0);
});
