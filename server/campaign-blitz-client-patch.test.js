'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchCampaignBlitzClientBundle } = require('./campaign-blitz-client-patch');

test('campaign Blitz client accumulates one-result packets and deduplicates reconnect replay', () => {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const original = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchCampaignBlitzClientBundle(original);

  assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
  assert.match(patched, /let i=Number\(e\.status\)\|\|0,s=i===1/);
  assert.match(patched, /this\.data\.resultInfoList=n/);
  assert.match(patched, /case 4:break/);
  assert.match(patched, /this\.data\.mopupEnd=!0/);
  assert.equal(patchCampaignBlitzClientBundle(patched), patched,
    'serving the already patched bundle is idempotent');
});

test('campaign Blitz client patch fails closed if the bundled result handler changes', () => {
  assert.throws(() => patchCampaignBlitzClientBundle('unrecognized client bundle'),
    /Expected one bundled campaign Blitz result handler/);
});
