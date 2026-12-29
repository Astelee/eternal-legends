'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DINAH_CAMPAIGN_NODE_ID,
  isDinahFollowing,
  tutorialDinahFollowerNode,
  tutorialDinahFollowPayload,
} = require('./tutorial-companion');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const configFile = fs.readdirSync(configDir)
  .find((filename) => filename.startsWith('t_s_campaigndata-') && filename.endsWith('.json'));
assert.ok(configFile, 'bundled campaign node table is present');
const campaignRows = JSON.parse(fs.readFileSync(path.join(configDir, configFile), 'utf8')).t_s_campaigndata;
const dinah = campaignRows.find((row) => Number(row.Id) === DINAH_CAMPAIGN_NODE_ID);
assert.ok(dinah, 'bundled Dinah campaign node is present');

test('Dinah follows on both tutorial maps once rescued, on neither before', () => {
  const following = { userId: 41, gameState: { tutorialDinahFollowing: true } };
  const waiting = { userId: 41, gameState: {} };
  const playerPosition = { mapId: 10002, x: 1430, y: 1391 };

  assert.equal(isDinahFollowing(following), true);
  assert.equal(isDinahFollowing(waiting), false);
  // Before the rescue she is a stationary node by the Bear, not a follower.
  assert.equal(tutorialDinahFollowerNode(waiting, 10001, dinah, playerPosition), null);
  assert.equal(tutorialDinahFollowerNode(waiting, 10002, dinah, playerPosition), null);
  // After the rescue she follows on the first scene too (Enna Pass, where
  // the stationary node used to duplicate and block the walk to the portal).
  const firstScene = tutorialDinahFollowerNode(following, 10001, dinah, playerPosition);
  assert.equal(firstScene.Id, DINAH_CAMPAIGN_NODE_ID);
  assert.equal(firstScene.CampaignId, 10001);
  assert.equal(firstScene.SonType, Number(dinah.SonType));
  assert.equal(firstScene.Resource, Number(dinah.Resource));
  assert.equal(firstScene.FixX, 1360);
  assert.equal(firstScene.FixY, 1380);
  const secondScene = tutorialDinahFollowerNode(following, 10002, dinah, playerPosition);
  assert.equal(secondScene.Id, DINAH_CAMPAIGN_NODE_ID);
  assert.equal(secondScene.CampaignId, 10002);
  assert.equal(secondScene.FixX, 1360);
  assert.equal(secondScene.FixY, 1380);
  // Any other map is not a tutorial scene.
  assert.equal(tutorialDinahFollowerNode(following, 10003, dinah, playerPosition), null);
});

test('native escort-follow packet targets the player army from Dinah’s map-cell position', () => {
  const account = { userId: 41, gameState: { tutorialDinahFollowing: true } };
  assert.deepEqual(tutorialDinahFollowPayload(account, 10002, dinah, { x: 1430, y: 1391 }), {
    escortId: DINAH_CAMPAIGN_NODE_ID,
    curPosX: 68,
    curPosY: 69,
    followId: 41,
  });
  assert.deepEqual(tutorialDinahFollowPayload(account, 10001, dinah, { x: 1430, y: 1391 }), {
    escortId: DINAH_CAMPAIGN_NODE_ID,
    curPosX: 68,
    curPosY: 69,
    followId: 41,
  });
  assert.equal(tutorialDinahFollowPayload(
    { userId: 41, gameState: {} },
    10001,
    dinah,
    { x: 1430, y: 1391 },
  ), null);
  assert.equal(tutorialDinahFollowPayload(
    { userId: 0, gameState: { tutorialDinahFollowing: true } },
    10002,
    dinah,
    { x: 1430, y: 1391 },
  ), null);
});
