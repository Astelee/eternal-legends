'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { CLIENT_REQUESTS_BY_CODE } = require('./client-request-catalog');

const EMPTY_BODY_SWEEP_EXCLUSIONS = new Set([
  20001, 9645, 28672, 28674, 28676, 28678, 28680,
]);
const FUNCTIONAL_STATUS_BY_REQUEST = new Map([
  ['U_C_BAG_USEITEM', 'verified'],
  ['U_C_BAG_MOVE', 'verified'],
  ['U_C_BAG_BUY', 'verified'],
  ['U_C_BAG_SELL', 'verified'],
  ['U_C_HERO_UPDATE_EQUIPMENT', 'verified'],
  ['C_BAG_BATCH_SELL', 'verified'],
  ['C_BAG_ARRANGE', 'verified'],
  ['C_BAG_BATCH_MOVE', 'verified'],
  ['C_BAG_REMOVE', 'verified'],
  ['C_BAG_USESTORE', 'verified'],
  ['U_C_MAILITEM_MOVE', 'verified'],
  ['U_C_MAIL_DEL', 'verified'],
  ['U_C_CASTLE_UPDATE', 'verified'],
  ['C_BUBBLE_CHANGE', 'verified'],
  ['C_FRAME_CHANGE', 'verified'],
  ['C_BATTLEGUARD_OP', 'verified'],
  ['C_NEW_ACTIVE_OP', 'verified'],
  ['C_MARRIAGE_REQUEST', 'verified'],
  ['C_MARRIAGE_HEART', 'verified'],
  ['C_MARRIAGE_CAMPAIGN_REQ', 'verified'],
  ['CH_FARM_OPER_CHECK', 'partially_verified'],
  ['C_VIP_OPEN', 'partially_verified'],
  ['C_PLAYER_SPACE_ENTER', 'verified'],
  ['C_PLAYER_SPACE_MOVE', 'verified'],
  ['C_PLAYER_SPACE_NODE_TRIGGER', 'verified'],
  ['C_EXTRAJOB_REQ', 'verified'],
  ['C_EXTRAJOBEQUIP_REQ', 'verified'],
  ['C_USER_EXTRAJOB_REQ', 'verified'],
  ['C_MONTH_CARD', 'verified'],
  ['C_PASS_REWARD_INFO', 'partially_verified'],
  ['C_PASS_Task_INFO', 'partially_verified'],
  ['C_PASS_TASK_FRESH', 'partially_verified'],
  ['C_PASS_BUY', 'partially_verified'],
  ['C_CHALLENGEINFO_REQUEST', 'verified'],
  ['C_MARKET_INFO_REQ', 'verified'],
  ['C_UPDATE_AREA', 'partially_verified'],
  ['C_SKY_LOTTERY_REQ', 'verified'],
  ['C_SKY_TREASURE_REQ_RANK_INFO', 'verified'],
  ['C_SKY_TREASURE_RANK_HISTORY_REQ', 'verified'],
  ['C_REQ_FRIEND_FARM_STATE', 'verified'],
  ['C_LEED_FINISH', 'verified'],
  ['C_DEGREE_ACTIVITY_DATA_REFRESH', 'verified'],
  ['C_CLIENT_EVENT', 'verified'],
  ['C_USER_BIND_QUERY', 'verified'],
  ['C_USER_UPACCOUNT_REWARD', 'verified'],
  ['CH_PRIVATE_CHAT', 'verified'],
  ['C_LEED_CLIENT', 'verified'],
  ['C_STAR_RAND', 'verified'],
  ['C_WORLDBOSS_STATE', 'verified'],
  ['C_MAPBOSS_REVIVE', 'verified'],
  ['C_MAPBOX_PICK', 'verified'],
]);

// Request codes with validated behavior, from valid-payload protocol coverage
// or correlated persisted runtime evidence. Keep the intro setup/character-creation
// path out of this set because it is not part of the user-requested request audit.
const TESTED_WIRE_CODE_STATUS = new Map([
  ...[5004, 5005, 5006, 5007, 5008, 5010, 5011, 5015, 5016, 5020, 5021, 5032, 5129,
    5012, 5014, 5017, 5022, 5025, 5026, 5033, 5035, 5038, 5039, 5120, 5122, 5124, 5125, 9033,
    5150, 5151, 5152, 5153, 5154, 5155, 5156, 5157, 5158, 5167, 5172, 5174, 5175, 5180, 5184, 5185, 5187, 5188, 5189, 5190, 5191, 8479, 8480, 8532, 8533, 8536,
    8196, 8251, 8253, 8254, 8255, 8256, 8264, 8267, 8268, 8270, 8290, 8330, 8331, 8332, 8334, 8335, 8336, 8337, 8338, 8339, 8343, 8344, 8352, 8353, 8464, 8538, 8597, 9034,
    8301, 5146, 5143, 5147, 5145, 5133, 5023, 5034, 5036, 5037, 8215, 8216, 8217, 5130, 5131, 5134, 5135, 5137, 8544, 9689, 9690, 9691, 9692,
    8198, 8199, 8200, 8201, 8203, 8204, 8220, 8224, 8232, 8257, 8266, 8341, 8694,
    8276, 8281, 8326, 8327, 8340, 8345, 8346, 8484, 8594, 8624, 8625, 9582, 8455, 8456,
    8218, 8202, 8279, 8328, 8504, 8528, 8529, 8530, 8540, 8567, 8643, 8644, 8688, 8689, 8690, 8692, 8704, 8705, 8747, 8780, 8782,
    8781, 8784, 8785, 8786, 8787, 8788, 8789, 8790, 8791, 8792, 8795, 8796, 8797, 8810, 8259, 9037, 9525, 9610, 8448, 8806,
    8794, 8853, 8854, 8855, 8856, 8857, 8858, 8869,
    8626, 8628, 8641, 8724, 8727, 8728, 8876, 9568,
    8631, 8793, 8802, 9020, 9061, 9079, 9092, 9584, 9585, 9586, 9972, 10007, 10008, 10020, 5126,
    20001, 20008, 5127, 8595, 8612, 8682, 8223, 5442, 5444, 5445, 5132, 5139, 5140, 5144, 5148, 5149, 5141, 5142, 8205, 8207, 8208, 8209, 8210, 8211, 8213, 8214, 8219, 8288, 8289, 8291, 8296, 8297, 8329, 8545, 8580, 8783, 8879, 9040, 9057, 9076, 9078, 9588, 9589, 9590, 9591, 9592, 9593, 9602, 9603, 9604, 9605, 9606, 9607, 9608, 9679, 9680, 9681, 9682, 9683, 9684, 9685, 15013, 15029, 15054, 15057, 5024, 5027, 5028, 5029, 5030, 5031, 8473, 8481, 8541, 8542, 8547, 8550, 8577, 8578, 8579, 8593, 8711, 8742, 8743, 8773, 8801]
    .map((code) => [code, 'verified']),
  ...[8860, 8862].map((code) => [code, 'verified']),
  [9070, 'verified'],
  [9071, 'verified'],
  [9041, 'verified'],
  [9587, 'verified'],
  [20010, 'verified'],
  ...[5633, 8586, 8800, 8851,
    9068, 9628, 9645, 15050, 8592,
    5173, 5176, 5178, 8465, 9069, 15017, 15058, 8605, 20009,
    4969, 5041, 5443, 9528, 9544]
    .map((code) => [code, 'partially_verified']),
  ...[8237, 8241].map((code) => [code, 'verified']),
  ...[8524, 8534, 8574, 8582].map((code) => [code, 'verified']),
  ...[9081, 9088].map((code) => [code, 'verified']),
  [10506, 'partially_verified'],
  [8505, 'partially_verified'],
  [9091, 'verified'],
  ...[8234, 8518].map((code) => [code, 'partially_verified']),
  [5181, 'partially_verified'],
  [8632, 'verified'],
  [8621, 'verified'],
  [8633, 'verified'],
  [8702, 'verified'],
  [8693, 'verified'],
  [8635, 'verified'],
  [8637, 'partially_verified'],
  ...[8638, 8639, 8640].map((code) => [code, 'partially_verified']),
  [8730, 'partially_verified'],
  [8733, 'verified'],
  [8734, 'verified'],
  [8736, 'verified'],
  [8737, 'verified'],
  [8738, 'verified'],
  [8739, 'verified'],
  [8740, 'verified'],
  [8741, 'verified'],
  [8744, 'verified'],
  [8745, 'verified'],
  [8746, 'verified'],
  [8753, 'partially_verified'],
  [8755, 'partially_verified'],
  [8756, 'partially_verified'],
  [8758, 'verified'],
  [8757, 'verified'],
  [8798, 'partially_verified'],
  [8812, 'verified'],
  [8815, 'verified'],
  [8817, 'verified'],
  [8852, 'partially_verified'],
  [8859, 'partially_verified'],
  [8861, 'verified'],
  [8863, 'verified'],
  [8864, 'verified'],
  [8865, 'verified'],
  [8866, 'verified'],
  [8877, 'verified'],
  [8878, 'partially_verified'],
  [8974, 'verified'],
  [8975, 'verified'],
  [8978, 'verified'],
  [8992, 'partially_verified'],
  [8994, 'partially_verified'],
  [9019, 'partially_verified'],
  [9021, 'partially_verified'],
  [9025, 'partially_verified'],
  [9026, 'partially_verified'],
  [9027, 'partially_verified'],
  [9032, 'partially_verified'],
  [9039, 'verified'],
  [9058, 'verified'],
  [9059, 'verified'],
  [9060, 'verified'],
  [9063, 'verified'],
  [9077, 'partially_verified'],
  [9062, 'partially_verified'],
  [9075, 'verified'],
  [9087, 'verified'],
  [9066, 'partially_verified'],
  ...[9089, 9504, 9506, 9520, 9521, 9522].map((code) => [code, 'partially_verified']),
  [8623, 'verified'],
  ...[
    8197, 8212,
    8471, 8472, 8477, 8537,
    8546, 8699, 8779,
    8846, 8847, 9098].map((code) => [code, 'partially_verified']),
  [5179].map((code) => [code, 'partially_verified']),
  ...[5160, 5161].map((code) => [code, 'verified']),
  [8556, 'verified'],
  [5170, 'partially_verified'],
  [5192, 'partially_verified'],
  [8298, 'partially_verified'],
  [8299, 'verified'],
  [8300, 'partially_verified'],
]);
for (const [code, status] of TESTED_WIRE_CODE_STATUS) {
  for (const name of CLIENT_REQUESTS_BY_CODE.get(code) || []) {
    if (!FUNCTIONAL_STATUS_BY_REQUEST.has(name)) FUNCTIONAL_STATUS_BY_REQUEST.set(name, status);
  }
}

// Request-level statuses from the current checked-in ledger. The historical
// code-level evidence map above is deliberately conservative; these overrides
// keep newer request-by-request reviews from being downgraded when the CSV is
// regenerated from a capture.
for (const [name, status] of [
  ['U_C_QQ_DAWANKA_INFO', 'verified'],
  ['U_C_TREE_PICK', 'verified'],
  ['U_C_UNOCCPWILDLAND', 'verified'],
  ['C_WORLD_BOSS_CMD', 'partially_verified'],
  ['C_FRIEND_REFUSE', 'verified'],
  ['C_ROOM_REFUSE', 'verified'],
  ['C_CALL_TREE', 'verified'],
  ['C_FAM_BUFFER', 'verified'],
  ['C_BOTTLE_OP', 'partially_verified'],
  ['C_VEHICLE_QUICK_PLAY', 'partially_verified'],
  ['C_VEHICLE_QUICK_PLAY_CANCEL', 'partially_verified'],
  ['C_CHECK_MOVEABLE', 'partially_verified'],
  ['C_GET_PET_ARTIFACT_LIST', 'verified'],
  ['C_GET_SPACE_PLAYER_ARMY_INFO', 'verified'],
  ['C_GET_PLAYER_PET_INFO', 'verified'],
  ['C_ENTER_REQUEST', 'partially_verified'],
  ['C_REQUEST_START', 'partially_verified'],
  ['C_REQUEST_FINAL_ORDERLIST', 'partially_verified'],
  ['C_BET_ADDLORDS', 'partially_verified'],
  ['C_LEAVE_LORDS', 'partially_verified'],
  ['C_REQUEST_BET_LIST', 'partially_verified'],
  ['C_TAKE_FINAL_REWARD', 'partially_verified'],
  ['C_REQUEST_LOCAL_FINAL_ORDER', 'partially_verified'],
  ['C_PET_CHALLENGE_FORMATION', 'verified'],
  ['C_PET_CHALLENGE_SKILL', 'verified'],
  ['C_LANDER_RANK_REQ', 'partially_verified'],
  ['C_STACK_HEAD_REQUEST', 'partially_verified'],
  ['C_ARTIFACT_APPLRAISAL', 'verified'],
  ['C_ARTIFACT_RECAST', 'verified'],
  ['C_SECRET_INFO', 'verified'],
  ['C_SECRET_CHOOSE', 'verified'],
  ['C_SECRET_OP', 'verified'],
  ['C_SECRET_LAYER_INFO', 'verified'],
  ['C_OPEN_SERVICE_HISTORY_INFO', 'verified'],
  ['U_B_USR_STOP_CMD', 'verified'],
  ['B_PAUSE_FINISHED', 'verified'],
  ['B_BATTLE_OVER', 'verified'],
  ['B_REMOTE_PET_ORDER', 'verified'],
  ['U_CH_ADD_RELATIONSHIP', 'verified'],
  ['U_CH_REMOVE_RELATIONSHIP', 'verified'],
  ['U_CH_FRIENDADD_CONFIRM', 'verified'],
  ['CH_BATCHADD_RELATIONSHIP', 'verified'],
  ['CH_SNS_UPDATE', 'verified'],
  ['CH_SNSINFO_RESET', 'verified'],
  ['CH_SIMPLEUSER_INFO', 'verified'],
  ['CH_CHAT_STATE', 'verified'],
  ['C_PLAYER_REFAIRE', 'verified'],
  ['C_RECOVER', 'verified'],
  ['ARRIVE_ALTAR', 'verified'],
  ['C_CHECK_WARFIELD_COUNT', 'verified'],
  ['B_USE_ITEM', 'verified'],
  ['B_USE_TRIAL', 'verified'],
  ['B_BATTLE_CHAT', 'verified'],
  ['C_BATTER_COUNT', 'verified'],
  ['C_WORLDBOSS_BUFFER', 'verified'],
  ['C_OPRATE_REPLACEMENTS', 'verified'],
  ['C_HANGUP_PVP', 'verified'],
  ['C_SPACEMAP_ATTACK', 'verified'],
  ['C_SHARE_FOR_GIFT', 'verified'],
  ['C_ENTER_ACTIVE_VEHICLE', 'verified'],
  ['C_TAKE_CROSS_SCORE_REWARD', 'verified'],
  ['B_WITHDRAW_BATTLE', 'verified'],
  ['CR_WARFIELD_USER_INFO', 'verified'],
  ['CR_VOTEKILL_CHOOSE', 'verified'],
  ['CR_MULTICAMPAIGN_MATCH', 'verified'],
  ['CR_MULTI_MATCH_CHOOSE', 'verified'],
  ['CR_FIGHTPOS_REQ', 'verified'],
  ['CR_FIGHTPOS_EDIT', 'verified'],
  ['C_ACTIVE_VEHICLE_ATTACK', 'verified'],
  ['C_ACTIVE_VEHICLE_PICK', 'verified'],
  ['C_ACTIVE_VEHICLE_MOVE', 'verified'],
  ['C_LEAVE_ACTIVE_VEHICLE', 'verified'],
  ['L_GET_PLAYER_LIST', 'verified'],
  ['L_PREPARE_LOGIN', 'verified'],
  ['L_REGISTER_ROLE', 'verified'],
  ['L_CREATE_LOGIN', 'verified'],
  ['C_CAMPIAGN_ARMYPOS_EDIT', 'verified'],
  ['C_CAMPIAGN_ARMYPOS_REQ', 'verified'],
  ['CH_ADD_GROUP', 'verified'],
  ['CH_DEL_GROUP', 'verified'],
  ['CH_RENAME_GROUP', 'verified'],
  ['CH_FRIEND_MOVE', 'verified'],
  ['CH_FRIEND_SEARCH', 'verified'],
  ['CH_FRIEND_SEARCH_NICKNAME', 'verified'],
  ['CH_FRIEND_REQMSG_ACT', 'verified'],
  ['U_C_ROOM_FIND', 'verified'],
  ['C_REQUEST_GUILDLIST', 'verified'],
  ['C_VIPROULETTE', 'verified'],
  ['C_ENTER_CONSORTIA_FAM', 'verified'],
  ['C_CONSORTIA_PVE_REQ', 'verified'],
  ['C_KING_CONTRACT', 'verified'],
  ['C_QUICKCOOL_CHALLENGE_TIME', 'verified'],
  ['CH_HOUSE_REQ', 'verified'],
]) {
  FUNCTIONAL_STATUS_BY_REQUEST.set(name, status);
}

function csv(value) {
  const text = String(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

function createClientRequestAudit(databasePath, outputPath) {
  if (!databasePath) throw new Error('Usage: node server/client-request-audit.js <capture-game.sqlite> [output.csv]');
  const resolvedDatabase = path.resolve(databasePath);
  if (!fs.existsSync(resolvedDatabase)) throw new Error(`Capture database not found: ${resolvedDatabase}`);
  const resolvedOutput = path.resolve(outputPath || path.join(__dirname, 'client-request-audit.csv'));
  const excludedCodes = [...EMPTY_BODY_SWEEP_EXCLUSIONS]
    .filter((code) => CLIENT_REQUESTS_BY_CODE.has(code));
  const database = new DatabaseSync(resolvedDatabase, { readOnly: true });
  let events;
  let captureWindow;
  try {
    events = database.prepare(`SELECT at, details_json FROM events
      WHERE name = 'protocol-unhandled' ORDER BY id`).all();
    captureWindow = database.prepare(`SELECT MIN(at) AS firstEvent, MAX(at) AS lastEvent
      FROM events WHERE name = 'protocol-unhandled'`).get();
  } finally {
    database.close();
  }

  const unhandled = new Map();
  for (const event of events) {
    try {
      const code = Number(JSON.parse(event.details_json || '{}').code);
      if (Number.isInteger(code)) unhandled.set(code, (unhandled.get(code) || 0) + 1);
    } catch {
      // Ignore malformed diagnostic rows; the exported report is still useful.
    }
  }

  const rows = [['wire_code', 'client_request_type', 'empty_body_sweep_status', 'unhandled_event_count', 'functional_status']];
  let sweptCodes = 0;
  for (const [code, names] of [...CLIENT_REQUESTS_BY_CODE].sort((a, b) => a[0] - b[0])) {
    const eventCount = unhandled.get(code) || 0;
    const excluded = EMPTY_BODY_SWEEP_EXCLUSIONS.has(code);
    if (!excluded) sweptCodes += 1;
    for (const name of names) {
      rows.push([
        code,
        name,
        excluded ? 'excluded_from_empty_body_sweep'
          : eventCount ? 'unhandled_with_empty_body' : 'not_unhandled_with_empty_body',
        eventCount,
        FUNCTIONAL_STATUS_BY_REQUEST.get(name) || 'unverified',
      ]);
    }
  }

  const functionalStatusCounts = rows.slice(1).reduce((counts, row) => {
    const status = row[4];
    counts[status] = (counts[status] || 0) + 1;
    return counts;
  }, {});

  const countUniqueCodeStatuses = (requestRows) => {
    const statusesByCode = new Map();
    for (const row of requestRows) {
      const code = Number(row[0]);
      const status = row[4];
      if (!statusesByCode.has(code)) statusesByCode.set(code, new Set());
      statusesByCode.get(code).add(status);
    }
    const counts = {
      verifiedOnly: 0,
      partiallyVerifiedOnly: 0,
      unverifiedOnly: 0,
      mixed: 0,
    };
    for (const statuses of statusesByCode.values()) {
      if (statuses.size > 1) counts.mixed += 1;
      else if (statuses.has('verified')) counts.verifiedOnly += 1;
      else if (statuses.has('partially_verified')) counts.partiallyVerifiedOnly += 1;
      else counts.unverifiedOnly += 1;
    }
    return counts;
  };
  const requestRows = rows.slice(1);
  const inboundRows = requestRows.filter((row) => /^(?:C_|CH_|CR_)/.test(row[1]));

  fs.writeFileSync(resolvedOutput, `${rows.map((row) => row.map(csv).join(',')).join('\n')}\n`);
  return {
    output: resolvedOutput,
    requestTypes: rows.length - 1,
    wireCodes: CLIENT_REQUESTS_BY_CODE.size,
    sweptCodes,
    excludedCodes: excludedCodes.length,
    distinctUnhandledCodes: unhandled.size,
    unhandledEvents: events.length,
    functionalStatusCounts,
    uniqueWireCodeFunctionalStatusCounts: countUniqueCodeStatuses(requestRows),
    inboundRequestTypes: inboundRows.length,
    inboundWireCodes: new Set(inboundRows.map((row) => Number(row[0]))).size,
    inboundUniqueWireCodeFunctionalStatusCounts: countUniqueCodeStatuses(inboundRows),
    firstUnhandledEvent: captureWindow && captureWindow.firstEvent || null,
    lastUnhandledEvent: captureWindow && captureWindow.lastEvent || null,
  };
}

if (require.main === module) {
  try {
    console.log(JSON.stringify(createClientRequestAudit(process.argv[2], process.argv[3])));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { createClientRequestAudit };
