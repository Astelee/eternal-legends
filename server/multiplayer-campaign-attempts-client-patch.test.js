'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { patchMultiplayerCampaignAttemptsClient } = require('./multiplayer-campaign-attempts-client-patch');

const bundlePath = path.resolve(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');

test('client uses the server-provided maximum for daily and Empire Crusade attempts', () => {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchMultiplayerCampaignAttemptsClient(source);
  assert.equal(patched, source, 'the served client bundle includes the server max-count accessor patch');
  assert.match(patched, /this\._multiCopyMaxCountFromServer=!0/);
});

test('client max-count patch is idempotent and rejects an ambiguous bundle', () => {
  const source = 'xget multiCopyMaxCount(){let t=mJ.Instance.getConfigInfoByConfigName("MultiCampaign_MaxCount");return t&&(this._multiCopyMaxCount=Number(t.ConfigValue)),this._multiCopyMaxCount}set multiCopyMaxCount(t){}y';
  const patched = patchMultiplayerCampaignAttemptsClient(source);
  assert.equal(patchMultiplayerCampaignAttemptsClient(patched), patched);
  assert.throws(() => patchMultiplayerCampaignAttemptsClient(`${source}${source}`), /found 2/);
});
