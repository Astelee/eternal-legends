'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  UNHANDLED_PACKET_LOG_INTERVAL_MS,
  MAX_UNHANDLED_CODES_PER_SESSION,
  shouldRecordUnhandledPacket,
  unhandledPacketSummary,
} = require('./protocol-observability');
const { CLIENT_REQUESTS_BY_CODE } = require('./client-request-catalog');

test('unknown packet logging is throttled per session and command', () => {
  const firstSession = {};
  const secondSession = {};
  assert.equal(shouldRecordUnhandledPacket(firstSession, 62001, 1000), true);
  assert.equal(shouldRecordUnhandledPacket(firstSession, 62001, 1001), false);
  assert.equal(shouldRecordUnhandledPacket(firstSession, 62002, 1001), true);
  assert.equal(shouldRecordUnhandledPacket(secondSession, 62001, 1001), true);
  assert.equal(
    shouldRecordUnhandledPacket(firstSession, 62001, 1000 + UNHANDLED_PACKET_LOG_INTERVAL_MS),
    true,
  );
});

test('unknown packet summaries keep metadata only and cap unique codes per socket', () => {
  const session = { userId: 7 };
  const packet = {
    code: 62001,
    clientId: 3,
    routeId: 18,
    body: Buffer.from('private payload must not be copied'),
  };
  const summary = unhandledPacketSummary(session, packet, 'game', '');
  assert.deepEqual(summary, {
    userId: 7,
    phase: 'game',
    code: 62001,
    hex: '0xf231',
    name: 'UNKNOWN',
    clientId: 3,
    routeId: 18,
    bodyBytes: packet.body.length,
  });
  assert.equal(Object.hasOwn(summary, 'body'), false);

  for (let code = 1; code <= MAX_UNHANDLED_CODES_PER_SESSION; code += 1) {
    assert.equal(shouldRecordUnhandledPacket(session, code, 1), true);
  }
  assert.equal(shouldRecordUnhandledPacket(session, 65000, 1), false);
});

test('one audit session can record every unique request wire ID sent by the bundled client', () => {
  const session = {};
  assert.equal(CLIENT_REQUESTS_BY_CODE.size, 558);
  for (const code of CLIENT_REQUESTS_BY_CODE.keys()) {
    assert.equal(shouldRecordUnhandledPacket(session, code, 1), true, `records request ${code}`);
  }
  assert.equal(session.unhandledProtocolLastLoggedAt.size, CLIENT_REQUESTS_BY_CODE.size);
});
