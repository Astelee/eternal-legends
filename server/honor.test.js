'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  MAX_HONOR_DAILY_DISPLAY,
  honorDayKey,
  parseHonorUpperLimits,
  honorUpperLimitForGrade,
  honorEarnedToday,
  honorDailyUpdate,
} = require('./honor');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const playerProto = globalThis.com.road.yishi.proto.player;
const simpleProto = globalThis.com.road.yishi.proto.simple;

test('honor caps come from the configured release format with the 4.1 fallback preserved', () => {
  const caps = '34,10000|39,32000|44,60000';
  assert.deepEqual(parseHonorUpperLimits(caps), [[34, 10000], [39, 32000], [44, 60000]]);
  assert.equal(honorUpperLimitForGrade(6, caps), 10000);
  assert.equal(honorUpperLimitForGrade(34, caps), 10000);
  assert.equal(honorUpperLimitForGrade(41, caps), 32000);
  assert.equal(honorUpperLimitForGrade(50, 'malformed'), 0x7fffffff);
  assert.equal(honorUpperLimitForGrade(1), 1_000_000_000);
  assert.equal(honorUpperLimitForGrade(80), 1_000_000_000);
});

test('the selected 4.1.12 and official 4.2 configs expose their own Honor limits', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const configPaths = [
    path.resolve(repoRoot, require('./data/release-config-map-4.1.12.json')['res/release/config/t_s_config.json']),
    path.resolve(repoRoot, 'artifacts/official-4.2-2026-11-24/release-config/t_s_config.json'),
  ];
  for (const configPath of configPaths) {
    const rows = JSON.parse(fs.readFileSync(configPath, 'utf8')).t_s_config;
    const dailyHonor = rows.find((row) => row.ConfigName === 'DayAddGeste');
    const totalHonor = rows.find((row) => row.ConfigName === 'Geste_UpperLimit');
    assert.ok(dailyHonor, `${configPath} has the Honor daily setting`);
    assert.ok(totalHonor, `${configPath} has the total Honor setting`);
    if (Number(dailyHonor.ConfigValue) === 6000) {
      assert.equal(honorUpperLimitForGrade(80, totalHonor.ConfigValue), 320_000);
      assert.equal(honorUpperLimitForGrade(200, totalHonor.ConfigValue), 2_200_000);
    } else {
      assert.equal(Number(dailyHonor.ConfigValue), 0x7fffffff);
      assert.equal(honorUpperLimitForGrade(80, totalHonor.ConfigValue), 1_000_000_000);
    }
  }
});

test('honor daily count resets on a new UTC calendar day', () => {
  const nowMs = Date.parse('2026-10-26T00:01:00.000Z');
  assert.equal(honorDayKey(nowMs), '2026-10-26');
  assert.equal(honorEarnedToday({ gesteDay: 1000, gesteDayKey: '2026-10-25' }, nowMs), 0);
  assert.deepEqual(honorDailyUpdate({ gesteDay: 1000, gesteDayKey: '2026-10-26' }, nowMs), {
    param1: 1000,
    param2: 0x7fffffff,
  });
  assert.equal(MAX_HONOR_DAILY_DISPLAY, 0x7fffffff);
});

test('honor totals and daily counters encode in the client wire messages', () => {
  const player = playerProto.PlayerMsg.decode(playerProto.PlayerMsg.encode({ geste: 2500 }).finish());
  const daily = simpleProto.PropertyMsg.decode(simpleProto.PropertyMsg.encode({
    param1: 1500,
    param2: MAX_HONOR_DAILY_DISPLAY,
  }).finish());
  assert.equal(player.geste, 2500);
  assert.equal(daily.param1, 1500);
  assert.equal(daily.param2, 0x7fffffff);
});
