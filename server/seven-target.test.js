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
  sevenTargetInfo,
} = require('./seven-target');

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

