'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  warfieldDayKey,
  warfieldLimits,
  warfieldState,
  warfieldRemaining,
  warfieldBracketForGrade,
  parseWarfieldRewardList,
  warfieldSettlementRewards,
  WARFIELD_HONOR_ITEM_ID,
  applyWarfieldHonorBonus,
  warfieldBotPick,
} = require('./warfield');
const { campaignTypeHasHeroEnemies } = require('./campaign-battle');

test('the warfield campaign type carries hero enemies in the battle payload', () => {
  // tutorialBattlePayload only builds the enemy hero from node.Heros when
  // campaignTypeHasHeroEnemies(campaignType) is true. Without 'warfield'
  // in that set the payload came back with no enemy at all and the enter
  // silently failed.
  assert.equal(campaignTypeHasHeroEnemies('warfield'), true);
  assert.equal(campaignTypeHasHeroEnemies('guild-battle-pvp'), true);
});

const TEMPLATES = [
  { Battlefield: 1, Id: 1, LevelLowerLimit: 30, LevelUpperLimit: 39, Type: 1 },
  { Battlefield: 1, Id: 2, LevelLowerLimit: 40, LevelUpperLimit: 49, Type: 2 },
  { Battlefield: 1, Id: 6, LevelLowerLimit: 81, LevelUpperLimit: 999, Type: 6 },
  { Battlefield: 2, Id: 7, LevelLowerLimit: 81, LevelUpperLimit: 120, Type: 7 },
  { Battlefield: 2, Id: 8, LevelLowerLimit: 121, LevelUpperLimit: 999, Type: 8 },
];

test('warfield day key is the UTC date', () => {
  assert.equal(warfieldDayKey(Date.parse('2026-12-29T05:37:21Z')), '2026-12-29');
});

test('warfield limits read WarField_MaxCount from config', () => {
  assert.deepEqual(warfieldLimits(new Map([['WarField_MaxCount', '1']])), { dailyAttempts: 1 });
  assert.deepEqual(warfieldLimits(new Map()), { dailyAttempts: 1 });
  assert.deepEqual(warfieldLimits(new Map([['WarField_MaxCount', '3']])), { dailyAttempts: 3 });
});

test('warfield state resets attempts on a new day but keeps wins/losses/honor', () => {
  const account = {
    gameState: {
      warfield: {
        dailyDate: '2026-12-28', attemptsUsed: 1, wins: 2, losses: 1, honor: 320,
      },
    },
  };
  const state = warfieldState(account, Date.parse('2026-12-29T05:00:00Z'));
  assert.equal(state.dailyDate, '2026-12-29');
  assert.equal(state.attemptsUsed, 0);
  assert.equal(state.wins, 2);
  assert.equal(state.losses, 1);
  assert.equal(state.honor, 320);
});

test('warfield state keeps today attempts', () => {
  const account = {
    gameState: {
      warfield: {
        dailyDate: '2026-12-29', attemptsUsed: 1, wins: 0, losses: 0, honor: 0,
      },
    },
  };
  assert.equal(warfieldState(account, Date.parse('2026-12-29T06:00:00Z')).attemptsUsed, 1);
  assert.equal(warfieldState({ gameState: {} }).attemptsUsed, 0);
});

test('warfield remaining is daily attempts minus used', () => {
  assert.equal(warfieldRemaining({ attemptsUsed: 0 }, { dailyAttempts: 1 }), 1);
  assert.equal(warfieldRemaining({ attemptsUsed: 1 }, { dailyAttempts: 1 }), 0);
  assert.equal(warfieldRemaining({ attemptsUsed: 5 }, { dailyAttempts: 1 }), 0);
});

test('warfield bracket matches the player grade, first bracket below 30', () => {
  assert.equal(warfieldBracketForGrade(5, TEMPLATES).Id, 1);
  assert.equal(warfieldBracketForGrade(30, TEMPLATES).Id, 1);
  assert.equal(warfieldBracketForGrade(39, TEMPLATES).Id, 1);
  assert.equal(warfieldBracketForGrade(45, TEMPLATES).Id, 2);
  assert.equal(warfieldBracketForGrade(160, TEMPLATES).Id, 6);
  assert.equal(warfieldBracketForGrade(200, TEMPLATES).Id, 6);
  assert.equal(warfieldBracketForGrade(5, []), null);
});

test('warfield reward lists parse the configured settlement rewards', () => {
  assert.deepEqual(parseWarfieldRewardList('208001,160|2032202,18'), [
    { itemId: 208001, count: 160 },
    { itemId: 2032202, count: 18 },
  ]);
  assert.deepEqual(parseWarfieldRewardList('208001,60|2032202,6'), [
    { itemId: 208001, count: 60 },
    { itemId: 2032202, count: 6 },
  ]);
  assert.deepEqual(parseWarfieldRewardList(''), []);
  assert.deepEqual(parseWarfieldRewardList('208001,0|bad'), []);
});

test('warfield settlement rewards come from the release config', () => {
  const config = new Map([
    ['Battlefield_VictorySettlementRewards', '208001,160|2032202,18'],
    ['Battlefield_FailSettlementRewards', '208001,60|2032202,6'],
  ]);
  assert.deepEqual(warfieldSettlementRewards(true, config), [
    { itemId: 208001, count: 160 },
    { itemId: 2032202, count: 18 },
  ]);
  assert.deepEqual(warfieldSettlementRewards(false, config), [
    { itemId: 208001, count: 60 },
    { itemId: 2032202, count: 6 },
  ]);
  assert.deepEqual(warfieldSettlementRewards(true, new Map()), []);
});

test('warfield bot pick is deterministic and varies across attempts', () => {
  const first = warfieldBotPick(1, 5, 0);
  const second = warfieldBotPick(1, 5, 1);
  assert.deepEqual(first, warfieldBotPick(1, 5, 0));
  assert.ok([1, 2, 3].includes(first.job));
  assert.equal(typeof first.name, 'string');
  assert.ok(first.name.length > 0);
  assert.notDeepEqual(first, second);
});

test('Double Honor Scroll doubles only the Insignia in the Warfield settlement', () => {
  assert.equal(WARFIELD_HONOR_ITEM_ID, 208001);
  const victory = [
    { itemId: 208001, count: 160 },
    { itemId: 2032202, count: 18 },
  ];
  assert.deepEqual(applyWarfieldHonorBonus(victory, 100), [
    { itemId: 208001, count: 320 },
    { itemId: 2032202, count: 18 },
  ]);
  const loss = [
    { itemId: 208001, count: 60 },
    { itemId: 2032202, count: 6 },
  ];
  assert.deepEqual(applyWarfieldHonorBonus(loss, 100), [
    { itemId: 208001, count: 120 },
    { itemId: 2032202, count: 6 },
  ]);
  assert.deepEqual(applyWarfieldHonorBonus(victory, 0), victory);
  assert.deepEqual(applyWarfieldHonorBonus(victory, undefined), victory);
  assert.notEqual(applyWarfieldHonorBonus(victory, 100)[0], victory[0]);
});
