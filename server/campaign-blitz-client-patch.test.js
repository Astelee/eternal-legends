'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchCampaignBlitzClientBundle, patchCampaignBlitzButtonClientBundle42 } = require('./campaign-blitz-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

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

test('4.2 Blitz button is enabled for cleared and available campaigns', () => {
  const live = 'this.btnSweep.enabled=this.model.selectCampaign.state==vT.OVER_CAMPAIGN,this.txtSweepTip.visible=this.model.selectCampaign.state!=vT.OVER_CAMPAIGN,';
  const patched = patchCampaignBlitzButtonClientBundle42(live);
  assert.match(patched, /btnSweep\.enabled=this\.model\.selectCampaign\.state==vT\.OVER_CAMPAIGN\|\|this\.model\.selectCampaign\.state==vT\.OPEN_CAMPAIGN/);
  assert.match(patched, /txtSweepTip\.visible=this\.model\.selectCampaign\.state!=vT\.OVER_CAMPAIGN&&this\.model\.selectCampaign\.state!=vT\.OPEN_CAMPAIGN/);
  assert.equal(patchCampaignBlitzButtonClientBundle42(patched), patched,
    'serving the already patched bundle is idempotent');
  assert.throws(() => patchCampaignBlitzButtonClientBundle42('unrecognized client bundle'),
    /Expected one 4.2 campaign Blitz button client hook/);
});

test('4.2 Blitz button patch applies to the live 4.2.1.0 bundle via the persistent chain', () => {
  const bundlePath = path.join(__dirname, '..', 'artifacts',
    'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js');
  const bundle = fs.readFileSync(bundlePath, 'utf8');
  const patched = applyPersistentClientFixes(bundle, '4.2');
  assert.match(patched, /btnSweep\.enabled=this\.model\.selectCampaign\.state==vT\.OVER_CAMPAIGN\|\|this\.model\.selectCampaign\.state==vT\.OPEN_CAMPAIGN/);
  assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
});
