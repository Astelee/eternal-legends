'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  GAME_PACKET_HEADER_BYTES,
  MAX_GAME_PACKET_LENGTH,
  MAX_GAME_PACKET_BODY_BYTES,
  gamePacketLength,
} = require('./protocol-frame');

test('game packet body limit preserves the uint16 total frame boundary', () => {
  assert.equal(GAME_PACKET_HEADER_BYTES, 20);
  assert.equal(MAX_GAME_PACKET_LENGTH, 65_535);
  assert.equal(MAX_GAME_PACKET_BODY_BYTES, 65_515);
  assert.equal(gamePacketLength(0), 20);
  assert.equal(gamePacketLength(MAX_GAME_PACKET_BODY_BYTES), MAX_GAME_PACKET_LENGTH);
  assert.equal(gamePacketLength(MAX_GAME_PACKET_BODY_BYTES + 1), null);
  assert.equal(gamePacketLength(-1), null);
  assert.equal(gamePacketLength(1.5), null);
  assert.equal(gamePacketLength(Number.MAX_SAFE_INTEGER), null);
});
