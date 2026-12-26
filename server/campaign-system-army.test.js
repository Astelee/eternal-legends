'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  templateIdsFromCampaignField,
  campaignSystemArmyPayload,
} = require('./campaign-system-army');

test('campaign template fields keep positive IDs and support the shipped separator format', () => {
  assert.deepEqual(templateIdsFromCampaignField('1011,5|1012,2|-1,1|bad,9|0,3'), [1011, 1012]);
  assert.deepEqual(templateIdsFromCampaignField(''), []);
});

test('campaign preload payload contains sorted unique hero and soldier templates', () => {
  const payload = campaignSystemArmyPayload([
    { CampaignId: 1021, NodeState: 1, Heros: '1011,1', Soldiers: '2011,4|2012,6' },
    { CampaignId: 1021, NodeState: 1, Heros: '1011,2|1012,1', Soldiers: '2011,3' },
    { CampaignId: 1021, NodeState: 8, Heros: '1999,1', Soldiers: '2999,1' },
    { CampaignId: 10001, NodeState: 1, Heros: '1004,1', Soldiers: '2001,2' },
  ], 1021);
  assert.deepEqual(payload, {
    heroTemplated: [1011, 1012],
    soldierTemplated: [2011, 2012],
  });
});

test('campaigns with bundled rows return an empty hero list when the map has no heroes', () => {
  assert.deepEqual(campaignSystemArmyPayload([
    { CampaignId: 10002, NodeState: 1, Heros: '', Soldiers: '2002,3|2003,4' },
  ], 10002), {
    heroTemplated: [],
    soldierTemplated: [2002, 2003],
  });
  assert.equal(campaignSystemArmyPayload([], 9999), null);
  assert.equal(campaignSystemArmyPayload([], 1021), null);
});

test('Baylon Plains preload IDs come from both shipped map node lists', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith('t_s_campaigndata-') && entry.endsWith('.json'));
  assert.ok(filename, 'the bundled campaign node table exists');
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_campaigndata;

  const firstMap = campaignSystemArmyPayload(rows, 1141);
  assert.deepEqual(firstMap, {
    heroTemplated: [],
    soldierTemplated: [2022],
  });

  const secondMap = campaignSystemArmyPayload(rows, 1142);
  assert.deepEqual(secondMap, {
    heroTemplated: [1021, 1022, 1023],
    soldierTemplated: [2021, 2022],
  });
});
