'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldExposeTutorialCampaignNode } = require('./tutorial-path');

const hiddenTrigger = {
  Id: 1000110,
  CampaignId: 10001,
  AI: 'com.road.yishi.mapphysics.ai.ai10001.CNHidenAi',
};
const secondMapHiddenTrigger = {
  Id: 1000208,
  CampaignId: 10002,
  AI: 'com.road.yishi.mapphysics.ai.ai10002.CNHidenAi',
};

test('omits the Enna Pass hidden trigger that interrupts the route to the Bear', () => {
  assert.equal(shouldExposeTutorialCampaignNode(hiddenTrigger, 10001), false);
  assert.equal(shouldExposeTutorialCampaignNode(hiddenTrigger, 10002), true);
  assert.equal(shouldExposeTutorialCampaignNode({ ...hiddenTrigger, AI: '' }, 10001), true);
  assert.equal(shouldExposeTutorialCampaignNode({ Id: 1000106, CampaignId: 10001 }, 10001), true);
});

test('omits the Gold Mountain hidden trigger beside the first Bear', () => {
  assert.equal(shouldExposeTutorialCampaignNode(secondMapHiddenTrigger, 10002), false);
  assert.equal(shouldExposeTutorialCampaignNode(secondMapHiddenTrigger, 10001), true);
  assert.equal(shouldExposeTutorialCampaignNode({ ...secondMapHiddenTrigger, AI: '' }, 10002), true);
  assert.equal(shouldExposeTutorialCampaignNode({ Id: 1000203, CampaignId: 10002 }, 10002), true);
});
