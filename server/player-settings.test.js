'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyPlayerSetting,
  normalizePlayerSettingRequest,
  savedPlayerSettings,
} = require('./player-settings');

test('player boolean and push-notification settings persist as native 0/1 values', () => {
  let state = {};
  for (let optType = 1; optType <= 17; optType += 1) {
    const result = optType % 2;
    const applied = applyPlayerSetting(state, { optType, result, value: 'ignored' });
    assert.equal(applied.ok, true);
    assert.deepEqual(applied.response, { optType, result, value: '' });
    state = applied.gameState;
  }
  assert.equal(savedPlayerSettings(state).length, 17);
  assert.equal(state.playerSettings['17'].result, 1);
});

test('shortcut presets and chat-translation preferences preserve bounded strings', () => {
  let state = {};
  for (const request of [
    { optType: 18, result: 0, value: '1,2,4,7' },
    { optType: 19, result: 0, value: '2,3' },
    { optType: 20, result: 1, value: 'en-US' },
  ]) {
    const applied = applyPlayerSetting(state, request);
    assert.equal(applied.ok, true);
    assert.deepEqual(applied.response, request);
    state = applied.gameState;
  }
  assert.deepEqual(savedPlayerSettings(state), [
    { optType: 18, result: 0, value: '1,2,4,7' },
    { optType: 19, result: 0, value: '2,3' },
    { optType: 20, result: 1, value: 'en-US' },
  ]);
});

test('invalid setting requests preserve the previous value for a safe native reply', () => {
  const state = applyPlayerSetting({}, { optType: 18, result: 0, value: '1,3,5' }).gameState;
  for (const value of ['1,1', '0,2', '1,2,3,4,5,6,7,8', '2,NaN']) {
    const rejected = applyPlayerSetting(state, { optType: 18, result: 0, value });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.gameState, state);
    assert.deepEqual(rejected.response, { optType: 18, result: 0, value: '1,3,5' });
  }
  assert.equal(normalizePlayerSettingRequest({ optType: 1, result: 2 }).ok, false);
  assert.equal(normalizePlayerSettingRequest({ optType: 21, result: 1 }).ok, false);
});
