'use strict';

// The bundled client contains an older and a newer command enum. Keep the
// equivalent bag operations pointed at the same local handlers.
const BAG_COMMAND_CODES = Object.freeze({
  buy: Object.freeze([5010]),
  move: Object.freeze([54, 5005]),
  useItem: Object.freeze([55, 5006]),
  sell: Object.freeze([56, 5007]),
  batchSell: Object.freeze([8624]),
  batchMove: Object.freeze([8643]),
  arrange: Object.freeze([8220]),
});

const BAG_PROTOCOL_NAME_ENTRIES = Object.freeze([
  [5010, 'U_C_BAG_BUY'],
  [54, 'U_C_BAG_MOVE'],
  [5005, 'U_C_BAG_MOVE'],
  [55, 'U_C_BAG_USEITEM'],
  [5006, 'U_C_BAG_USEITEM'],
  [56, 'U_C_BAG_SELL'],
  [5007, 'U_C_BAG_SELL'],
  [8624, 'C_BAG_BATCH_SELL'],
  [8643, 'C_BAG_BATCH_MOVE'],
  [8220, 'C_BAG_ARRANGE'],
]);

function isBagCommand(code, command) {
  const codes = BAG_COMMAND_CODES[command];
  return Array.isArray(codes) && codes.includes(Number(code));
}

module.exports = { BAG_PROTOCOL_NAME_ENTRIES, isBagCommand };
