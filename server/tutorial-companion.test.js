'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DINAH_CAMPAIGN_NODE_ID,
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

test('Dinah is included as her bundled NPC node on the next scene after rescue', () => {
  const account = { userId: 41, gameState: { tutorialDinahFollowing: true } };
  const playerPosition = { mapId: 10002, x: 1430, y: 1391 };

  assert.equal(tutorialDinahFollowerNode(account, 10001, dinah, playerPosition), null);
  const follower = tutorialDinahFollowerNode(account, 10002, dinah, playerPosition);
  assert.equal(follower.Id, DINAH_CAMPAIGN_NODE_ID);
  assert.equal(follower.SonType, Number(dinah.SonType));
  assert.equal(follower.Resource, Number(dinah.Resource));
  assert.equal(follower.FixX, 1360);
  assert.equal(follower.FixY, 1380);
});

test('native escort-follow packet targets the player army from Dinah’s map-cell position', () => {
  const account = { userId: 41, gameState: { tutorialDinahFollowing: true } };
  assert.deepEqual(tutorialDinahFollowPayload(account, 10002, dinah, { x: 1430, y: 1391 }), {
    escortId: DINAH_CAMPAIGN_NODE_ID,
    curPosX: 68,
    curPosY: 69,
    followId: 41,
  });
  assert.equal(tutorialDinahFollowPayload(account, 10001, dinah, { x: 1430, y: 1391 }), null);
  assert.equal(tutorialDinahFollowPayload(
    { userId: 0, gameState: { tutorialDinahFollowing: true } },
    10002,
    dinah,
    { x: 1430, y: 1391 },
  ), null);
});

