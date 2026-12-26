'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MAZE_VARIANTS, mazeInfoForAccount } = require('./maze-info');
const { dayStartAtReset } = require('./daily-sign');

const campaignTemplates = new Map([...MAZE_VARIANTS.values()]
  .map(({ campaignId }) => [campaignId, { CampaignId: campaignId }]));

test('Maze info maps each client index and gives a fresh profile one entry', () => {
  const account = { gameState: {} };
  const expectedCampaignIds = [8001, 8101, 8301];

  for (const [index, campaignId] of expectedCampaignIds.entries()) {
    assert.deepEqual(mazeInfoForAccount(account, index, campaignTemplates), {
      campaignId,
      index,
      enterCount: 0,
      maxEnterCount: 1,
      freeEnterCount: 0,
      towerIndex: 0,
      maxIndex: 0,
      order: 0,
      totalGp: 0,
      itemTempIds: '',
      firstHitId: 0,
      firstHitName: '',
      passIndex: 0,
      pass: 0,
    });
  }
  assert.deepEqual(account.gameState, {});
});

test('Maze info returns only sanitized persisted progress and caps floor values to release limits', () => {
  const now = Date.parse('2026-10-29T12:00:00.000Z');
  const account = {
    gameState: {
      mazeProgress: {
        0: {
          dailyResetAt: dayStartAtReset(now),
          enterCount: 3,
          maxEnterCount: 2,
          freeEnterCount: -1,
          towerIndex: 150,
          maxIndex: 101,
          order: '4',
          totalGp: '900',
          itemTempIds: ['not', 'a', 'string'],
          firstHitId: 77,
          firstHitName: 'Solo',
          passIndex: 105,
          pass: 2,
        },
      },
    },
  };

  assert.deepEqual(mazeInfoForAccount(account, 0, campaignTemplates, now), {
    campaignId: 8001,
    index: 0,
    enterCount: 3,
    maxEnterCount: 2,
    freeEnterCount: 0,
    towerIndex: 100,
    maxIndex: 100,
    order: 4,
    totalGp: 900,
    itemTempIds: '',
    firstHitId: 77,
    firstHitName: 'Solo',
    passIndex: 100,
    pass: 2,
  });
});

test('Maze info exposes Continue from an active run when saved tower progress is missing', () => {
  for (const [index, variant] of MAZE_VARIANTS) {
    const currentFloor = Math.min(variant.maxFloor, 4);
    const account = { gameState: {
      mazeProgress: { [index]: { towerIndex: 0, maxIndex: currentFloor - 1 } },
      releaseCampaignRuns: { [variant.campaignId]: { activeRun: {
        status: 'active',
        mapId: variant.campaignId + currentFloor - 1,
      } } },
    } };

    assert.equal(mazeInfoForAccount(account, index, campaignTemplates).towerIndex,
      currentFloor, `Maze ${variant.campaignId} exposes Continue at its saved active floor`);
  }
});

test('Maze entry counts roll over at the configured daily reset without mutating saved progress', () => {
  const now = Date.parse('2026-10-29T04:59:00.000Z');
  const account = { gameState: { mazeProgress: { 0: {
    enterCount: 1,
    maxEnterCount: 2,
    dailyResetAt: dayStartAtReset(now) - 86_400_000,
  } } } };
  const before = structuredClone(account.gameState);
  const info = mazeInfoForAccount(account, 0, campaignTemplates, now);
  assert.equal(info.enterCount, 0);
  assert.equal(info.maxEnterCount, 2);
  assert.deepEqual(account.gameState, before, 'the query is read-only');
});

test('Maze info preserves an explicit zero-entry limit', () => {
  const account = { gameState: { mazeProgress: { 0: { maxEnterCount: 0 } } } };
  assert.equal(mazeInfoForAccount(account, 0, campaignTemplates).maxEnterCount, 0);
});

test('Maze info rejects invalid indices, missing accounts, and missing release campaigns without mutation', () => {
  const account = { gameState: { mazeProgress: { 0: { maxIndex: 8 } } } };
  const before = structuredClone(account);

  for (const invalidIndex of [-1, 3, 1.5, 'not-an-index']) {
    assert.equal(mazeInfoForAccount(account, invalidIndex, campaignTemplates), null);
  }
  assert.equal(mazeInfoForAccount(null, 0, campaignTemplates), null);
  assert.equal(mazeInfoForAccount(account, 0, new Map()), null);
  assert.deepEqual(account, before);
});
