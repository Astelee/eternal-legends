'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BAG_PROTOCOL_NAME_ENTRIES, isBagCommand } = require('./bag-protocol');

test('old and bundled-client bag command IDs resolve to the same operations', () => {
  assert.equal(isBagCommand(54, 'move'), true);
  assert.equal(isBagCommand(5005, 'move'), true);
  assert.equal(isBagCommand(55, 'useItem'), true);
  assert.equal(isBagCommand(5006, 'useItem'), true);
  assert.equal(isBagCommand(56, 'sell'), true);
  assert.equal(isBagCommand(5007, 'sell'), true);
  assert.equal(isBagCommand(8624, 'batchSell'), true);
  assert.equal(isBagCommand(8643, 'batchMove'), true);
  assert.equal(isBagCommand(8220, 'arrange'), true);
  assert.equal(isBagCommand(5005, 'sell'), false);
  assert.equal(isBagCommand('not-a-code', 'move'), false);
  assert.deepEqual(BAG_PROTOCOL_NAME_ENTRIES.filter(([code]) => [54, 5005].includes(code)), [
    [54, 'U_C_BAG_MOVE'],
    [5005, 'U_C_BAG_MOVE'],
  ]);
  assert.deepEqual(BAG_PROTOCOL_NAME_ENTRIES.find(([code]) => code === 8643), [
    8643, 'C_BAG_BATCH_MOVE',
  ]);
  assert.deepEqual(BAG_PROTOCOL_NAME_ENTRIES.find(([code]) => code === 8624), [
    8624, 'C_BAG_BATCH_SELL',
  ]);
  assert.deepEqual(BAG_PROTOCOL_NAME_ENTRIES.find(([code]) => code === 8220), [
    8220, 'C_BAG_ARRANGE',
  ]);
});
