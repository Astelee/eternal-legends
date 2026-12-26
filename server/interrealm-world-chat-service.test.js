'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createInterRealmWorldChatService } = require('./interrealm-world-chat-service');

test('world chat publish is idempotent and poll returns only native public chat fields', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createInterRealmWorldChatService({ db });
    const realm = { id: 'ragezone' };
    const input = { messageId: 'm-1', payload: {
      channel: 10, type: 7, encodeMsg: '<invite>', name: 'Ruby', serverName: 'RageZone',
      job: 3, level: 22, items: [{ templateId: 99 }], isImportant: true,
    } };
    const first = service.publish(realm, input, 1_000_000);
    const duplicate = service.publish(realm, input, 1_000_001);
    assert.deepEqual(first, { ok: true, sequence: 1 });
    assert.deepEqual(duplicate, first);
    assert.equal(service.latestSequence().latestSequence, 1);
    const polled = service.poll({ id: 'ragezone1' }, { afterSequence: 0 }, 1_000_002);
    assert.equal(polled.messages.length, 1);
    assert.equal(polled.messages[0].originRealm, 'ragezone');
    assert.deepEqual(polled.messages[0].payload.items, []);
    assert.equal(polled.messages[0].payload.type, 0);
    assert.equal(polled.messages[0].payload.encodeMsg, '<invite>');
    assert.equal(polled.messages[0].payload.channel, 10);
  } finally { db.close(); }
});

test('world chat rejects private channels and empty sender data', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createInterRealmWorldChatService({ db });
    assert.equal(service.publish({ id: 'ragezone' }, { messageId: 'x', payload: { channel: 2, name: 'Ruby', encodeMsg: 'hello' } }).ok, false);
    assert.equal(service.publish({ id: 'ragezone' }, { messageId: 'y', payload: { channel: 1, name: '', encodeMsg: 'hello' } }).ok, false);
    assert.equal(service.latestSequence().latestSequence, 0);
  } finally { db.close(); }
});

test('world chat poll ignores expired rows and never returns more than the configured window', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createInterRealmWorldChatService({ db });
    service.publish({ id: 'ragezone' }, { messageId: 'old', payload: { channel: 1, name: 'Ruby', encodeMsg: 'old' } }, 1_000);
    service.publish({ id: 'ragezone' }, { messageId: 'new', payload: { channel: 1, name: 'Ruby', encodeMsg: 'new' } }, 500_000);
    assert.deepEqual(service.poll({ id: 'ragezone1' }, { afterSequence: 0 }, 500_001).messages.map((row) => row.payload.encodeMsg), ['new']);
  } finally { db.close(); }
});

test('cross-server bugle keeps its native identity payload and is idempotent', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createInterRealmWorldChatService({ db });
    const input = { kind: 'crossBugle', messageId: 'cross-1', payload: {
      content: 'Hello both realms', userId: 7, serverName: 'RageZone', nickName: 'Ruby',
      headId: 12, isLookInfo: true,
    } };
    const published = service.publish({ id: 'ragezone' }, input, 1_000_000);
    assert.deepEqual(published, { ok: true, sequence: 1 });
    assert.deepEqual(service.publish({ id: 'ragezone' }, input, 1_000_001), published);
    const [row] = service.poll({ id: 'ragezone1' }, { afterSequence: 0 }, 1_000_002).messages;
    assert.equal(row.kind, 'crossBugle');
    assert.deepEqual(row.payload, {
      content: 'Hello both realms', userId: 7, serverName: 'RageZone', nickName: 'Ruby',
      isLookInfo: true, headId: 12,
    });
  } finally { db.close(); }
});
