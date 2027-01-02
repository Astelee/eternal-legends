'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  claimSevenTargetGift,
  claimSevenTargetTask,
  isSevenTargetOpen,
  recordSevenTargetProgress,
  seedSevenTargetBackfill,
  sevenTargetInfo,
} = require('./seven-target');
const { staminaCycleKey } = require('./temple-stamina');

const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
function table(name) {
  const file = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}

const itemTemplates = new Map(table('t_s_itemtemplate').map((row) => [Number(row.TemplateId), row]));
const buildingTemplates = table('t_s_buildingtemplate');
const commonOptions = {
  unlockGrade: 15,
  maxDay: 7,
  refreshTime: '5:00:00',
  itemTemplates,
  buildingTemplates,
  bagCapacity: 100,
  now: new Date(2026, 9, 29, 12, 0, 0).getTime(),
};

function account(overrides = {}) {
  return {
    userId: 7,
    grade: 15,
    gameState: {
      gold: 0,
      balens: 20,
      boundBalens: 0,
      inventory: [],
      mailbox: [],
      ...(overrides.gameState || {}),
    },
    ...overrides,
  };
}

const taskRows = [
  { Id: 1101, Day: 1, Type: 1, MainType: 0, Num: 2, Para1: 15, Sort: 1, Item: '208021,1|-100,10' },
  { Id: 1102, Day: 1, Type: 1, MainType: 0, Num: 1, Para1: 16, Sort: 2, Item: '208021,1' },
  { Id: 1103, Day: 1, Type: 43, MainType: 1, Num: 1, Para1: 4, Sort: 3, Item: '208021,1' },
  { Id: 1104, Day: 2, Type: 1, MainType: 0, Num: 1, Para1: 15, Sort: 4, Item: '-1400,1' },
];
const treasureRows = [{ Id: 1, Integral: 2, Item: '-500,5' }];
const giftRows = [{ Id: 1, Day: 1, Currency: 15, Item: '208021,2' }];

test('Seven Target reports shipped release rows, gate, measured progress and task families', () => {
  const accountAtUnlock = account();
  const snapshot = sevenTargetInfo(accountAtUnlock, taskRows, treasureRows, giftRows, commonOptions);
  assert.equal(snapshot.response.day, 1);
  assert.equal(snapshot.response.sevenTask.length, 4);
  assert.deepEqual(snapshot.response.sevenTask.slice(0, 3), [
    { taskId: 1101, taskType: 0, status: 1, finishNum: 15 },
    { taskId: 1102, taskType: 0, status: 0, finishNum: 15 },
    { taskId: 1103, taskType: 1, status: 0, finishNum: 0 },
  ]);
  const locked = sevenTargetInfo(account({ grade: 14 }), taskRows, treasureRows, giftRows, commonOptions);
  assert.equal(locked.response.day, 0);
  assert.deepEqual(locked.response.sevenTask, []);
});

test('isSevenTargetOpen drives the PlayerMsg flag the toolbar button reads', () => {
  // The native client only adds the Seven Target button to the main-screen
  // toolbar (and only requests the board, 8785) when the character is
  // grade 15+ and PlayerMsg.isTargetOpen is true. The window is the
  // official 7-day per-character window from the grade-15 unlock (5:00
  // daily refresh); the Seven Gift Bags day packs live inside this window.
  const options = { ...commonOptions };
  assert.equal(isSevenTargetOpen(account(), taskRows, options), true);
  assert.equal(isSevenTargetOpen(account({ grade: 14 }), taskRows, options), false);
  assert.equal(isSevenTargetOpen(account({ grade: 160 }), taskRows, options), true);
  assert.equal(isSevenTargetOpen(null, taskRows, options), false);
  const day7 = account({ gameState: { sevenTarget: {
    startTimeMs: new Date(2026, 9, 23, 5, 0, 0).getTime(),
  } } });
  assert.equal(isSevenTargetOpen(day7, taskRows, options), true);
  const day8 = account({ gameState: { sevenTarget: {
    startTimeMs: new Date(2026, 9, 22, 5, 0, 0).getTime(),
  } } });
  assert.equal(isSevenTargetOpen(day8, taskRows, options), false);
});

test('Seven Target reads building grades and records local cumulative actions', () => {
  const treasuryLevel13 = buildingTemplates.find((row) => row.BuildingName_en === 'Treasury'
    && Number(row.BuildingGrade) === 13);
  assert.ok(treasuryLevel13);
  const buildingTask = {
    Id: 3001, Day: 1, Type: 3, MainType: 0, Num: 1, Para1: 13,
    Title_en: 'Upgrade Treasury to Lv. 13', Item: '208021,1',
  };
  const player = account({ gameState: { buildings: [{ sonType: treasuryLevel13.SonType,
    templateId: treasuryLevel13.TemplateId }] } });
  const buildingInfo = sevenTargetInfo(player, [buildingTask], [], [], commonOptions);
  assert.deepEqual(buildingInfo.response.sevenTask[0], {
    taskId: 3001, taskType: 0, status: 1, finishNum: 13,
  });

  assert.equal(recordSevenTargetProgress(player, 43, 2, taskRows), true);
  let progress = sevenTargetInfo(player, taskRows, treasureRows, giftRows, commonOptions)
    .response.sevenTask.find((task) => task.taskId === 1103);
  assert.deepEqual(progress, { taskId: 1103, taskType: 1, status: 0, finishNum: 2 });
  assert.equal(recordSevenTargetProgress(player, 43, 2, taskRows), true);
  progress = sevenTargetInfo(player, taskRows, treasureRows, giftRows, commonOptions)
    .response.sevenTask.find((task) => task.taskId === 1103);
  assert.deepEqual(progress, { taskId: 1103, taskType: 1, status: 1, finishNum: 4 });
  assert.equal(recordSevenTargetProgress(account({ grade: 14 }), 43, 4, taskRows), false);
});

test('Seven Target task, free star prize and paid daily pack claim exactly once', () => {
  const player = account();
  const task = claimSevenTargetTask(player, 1101, taskRows, treasureRows, giftRows, commonOptions);
  assert.equal(task.ok, true);
  assert.equal(task.starNum, 2);
  assert.equal(player.gameState.gold, 10);
  assert.equal(player.gameState.inventory.reduce((sum, item) => sum + Number(item.count), 0), 1);
  assert.equal(claimSevenTargetTask(player, 1101, taskRows, treasureRows, giftRows, commonOptions).reason,
    'already-claimed');

  const freePrize = claimSevenTargetGift(player, { op: 1, site: 1 }, taskRows, treasureRows, giftRows, commonOptions);
  assert.equal(freePrize.ok, true);
  assert.equal(freePrize.rewardSite, 2);
  assert.equal(player.gameState.boundBalens, 5);
  assert.equal(claimSevenTargetGift(player, { op: 1, site: 1 }, taskRows, treasureRows, giftRows, commonOptions).reason,
    'already-claimed');

  const paidPack = claimSevenTargetGift(player, { op: 2, site: 1 }, taskRows, treasureRows, giftRows, commonOptions);
  assert.equal(paidPack.ok, true);
  assert.equal(paidPack.giftSite, 2);
  assert.equal(player.gameState.balens, 5);
  assert.equal(player.gameState.inventory.reduce((sum, item) => sum + Number(item.count), 0), 3);
  assert.equal(claimSevenTargetGift(player, { op: 2, site: 1 }, taskRows, treasureRows, giftRows, commonOptions).reason,
    'already-claimed');
});

test('Seven Target rejects locked, incomplete, unaffordable and undefined-currency claims without mutation', () => {
  const player = account();
  assert.equal(claimSevenTargetTask(player, 1102, taskRows, treasureRows, giftRows, commonOptions).reason,
    'task-incomplete');
  assert.equal(claimSevenTargetTask(player, 1104, taskRows, treasureRows, giftRows, commonOptions).reason,
    'task-locked');
  assert.equal(claimSevenTargetTask(account({ grade: 14 }), 1101, taskRows, treasureRows, giftRows, commonOptions).reason,
    'feature-locked');
  player.gameState.sevenTarget = sevenTargetInfo(player, taskRows, treasureRows, giftRows, commonOptions).state;
  const before = structuredClone(player.gameState);
  assert.equal(claimSevenTargetTask(player, 1104, taskRows, treasureRows, giftRows, {
    ...commonOptions,
    now: new Date(2026, 9, 30, 12, 0, 0).getTime(),
  }).reason, 'unsupported-currency-item');
  assert.deepEqual(player.gameState, before);

  const noFunds = account({ gameState: { balens: 14 } });
  assert.equal(claimSevenTargetGift(noFunds, { op: 2, site: 1 }, taskRows, treasureRows, giftRows, commonOptions).reason,
    'insufficient-balens');
  assert.deepEqual(noFunds.gameState, { balens: 14 });
});


// Diego, 2 Jan 2027: the altar claim (type 72) and the Catacombs clears
// (type 38) never counted — no server handler called
// recordSevenTargetProgress for those types, so the board stayed at 0/1
// and 0/20. The three hooks live in server/index.js (temple claim,
// live maze floor clear, blitz settle); the backfill below credits the
// actions the player already did, from proof already in gameState.
const backfillRows = [
  { Id: 1108, Day: 1, Type: 72, MainType: 1, Num: 1, Para1: 1, Sort: 1, Item: '208021,1' },
  { Id: 1501, Day: 1, Type: 38, MainType: 1, Num: 3, Para1: 20, Sort: 2, Item: '208021,1' },
  { Id: 2109, Day: 2, Type: 38, MainType: 1, Num: 2, Para1: 25, Sort: 3, Item: '208021,1' },
];

function claimedToday() {
  return {
    dayKey: staminaCycleKey(new Date(commonOptions.now)),
    claimedSlots: [1],
  };
}

test('Seven Target backfill seeds the altar claim from the current stamina cycle', () => {
  const player = account({ gameState: { templeStamina: claimedToday() } });
  assert.equal(seedSevenTargetBackfill(player, backfillRows, commonOptions), true);
  assert.equal(player.gameState.sevenTarget.progress[1108], 1);
  // Idempotent: a second run seeds nothing more.
  assert.equal(seedSevenTargetBackfill(player, backfillRows, commonOptions), false);
  assert.equal(player.gameState.sevenTarget.progress[1108], 1);

  const unclaimed = account({ gameState: { templeStamina: { dayKey: staminaCycleKey(new Date(commonOptions.now)), claimedSlots: [] } } });
  assert.equal(seedSevenTargetBackfill(unclaimed, backfillRows, commonOptions), false);
  assert.equal(unclaimed.gameState.sevenTarget, undefined);

  // A claim from a previous cycle does not prove today's claim.
  const yesterday = account({ gameState: { templeStamina: { dayKey: '2000-01-01', claimedSlots: [1] } } });
  assert.equal(seedSevenTargetBackfill(yesterday, backfillRows, commonOptions), false);
  assert.equal(yesterday.gameState.sevenTarget, undefined);

  // Locked characters (grade < 15) get no credit.
  const locked = account({ grade: 14, gameState: { templeStamina: claimedToday() } });
  assert.equal(seedSevenTargetBackfill(locked, backfillRows, commonOptions), false);
  assert.equal(locked.gameState.sevenTarget, undefined);
});

test('Seven Target backfill seeds one Catacombs clear from the maze progress', () => {
  const player = account({ gameState: { mazeProgress: { 0: { maxIndex: 2, towerIndex: 2 } } } });
  assert.equal(seedSevenTargetBackfill(player, backfillRows, commonOptions), true);
  assert.equal(player.gameState.sevenTarget.progress[1501], 1);
  assert.equal(player.gameState.sevenTarget.progress[2109], 1);
  // Idempotent: a second run seeds nothing more.
  assert.equal(seedSevenTargetBackfill(player, backfillRows, commonOptions), false);
  assert.equal(player.gameState.sevenTarget.progress[1501], 1);

  const noFloor = account({ gameState: { mazeProgress: { 0: { maxIndex: 0, towerIndex: 0 } } } });
  assert.equal(seedSevenTargetBackfill(noFloor, backfillRows, commonOptions), false);
  assert.equal(noFloor.gameState.sevenTarget, undefined);

  const noMaze = account();
  assert.equal(seedSevenTargetBackfill(noMaze, backfillRows, commonOptions), false);
  assert.equal(noMaze.gameState.sevenTarget, undefined);
});

test('Seven Target board shows the backfilled altar and Catacombs progress', () => {
  const player = account({
    gameState: {
      templeStamina: claimedToday(),
      mazeProgress: { 0: { maxIndex: 1, towerIndex: 1 } },
    },
  });
  const snapshot = sevenTargetInfo(player, backfillRows, treasureRows, giftRows, commonOptions);
  const altar = snapshot.response.sevenTask.find((entry) => entry.taskId === 1108);
  const catacombs = snapshot.response.sevenTask.find((entry) => entry.taskId === 1501);
  assert.equal(altar.finishNum, 1);
  assert.equal(altar.status, 1);
  assert.equal(catacombs.finishNum, 1);
  assert.equal(catacombs.status, 0);
  // The seeded state is what the board sender persists.
  assert.equal(snapshot.state.progress[1108], 1);
  assert.equal(snapshot.state.progress[1501], 1);
  // The seeded altar task is claimable.
  assert.equal(claimSevenTargetTask(player, 1108, backfillRows, treasureRows, giftRows, commonOptions).ok, true);
});

test('Seven Target progress hooks are wired in server/index.js', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  // 1. Altar claim (C_TEMPLE_RECEIVE 8796): type 72, before the next handler.
  const temple = src.indexOf('if (packet.code === 8796) { // C_TEMPLE_RECEIVE');
  const altarCall = src.indexOf('recordSevenTargetProgress(account, 72, 1, sevenTargetRows');
  const nextHandler = src.indexOf('if (packet.code === CASTLE_UPDATE_REQUEST_CODE)', temple);
  assert.ok(temple !== -1 && altarCall > temple && altarCall < nextHandler,
    'altar claim must record Seven Target type 72');
  // 2. Live maze floor clear (campaign 8001, boss node MasterType 42): type 38 +1.
  const mazeBlock = src.indexOf('Number(node && node.MasterType) === 42');
  const mazeCall = src.indexOf('recordSevenTargetProgress(account, 38, 1, sevenTargetRows');
  const mazeInfo = src.indexOf('sendMazeTowerInfo(session, account, mazeIndex, clientId)', mazeBlock);
  assert.ok(mazeBlock !== -1 && mazeCall > mazeBlock && mazeCall < mazeInfo,
    'live Catacombs floor clear must record Seven Target type 38');
  // 3. Catacombs blitz settle (blitzCampaignId === 8001): type 38, one per run.
  const blitzBlock = src.indexOf('if (blitzCampaignId === 8001)');
  const blitzCall = src.indexOf(
    'recordSevenTargetProgress(account, 38, Math.max(1, Number(settled.sweep.count) || 1)');
  const bounty = src.indexOf('const activeBounty', blitzBlock);
  assert.ok(blitzBlock !== -1 && blitzCall > blitzBlock && blitzCall < bounty,
    'Catacombs blitz settle must record Seven Target type 38');
});
