'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchCampaignBlitzClientBundle, patchCampaignBlitzButtonClientBundle42, patchMopupSetPageClientBundle } = require('./campaign-blitz-client-patch');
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

test('Mopup setPage syncs the end state so Confirmar works after a reconnect re-delivery', () => {
  const live4210 = fs.readFileSync(path.join(__dirname, '..', 'artifacts',
    'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'), 'utf8');
  const live4200 = fs.readFileSync(path.join(__dirname, '..', 'js', 'bundle_release-261fa38578.js'), 'utf8');
  const legacy = fs.readFileSync(path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'), 'utf8');
  for (const bundle of [live4210, live4200, legacy]) {
    const patched = patchMopupSetPageClientBundle(bundle);
    assert.match(patched, /this\.model\.mopupEnd&&this\.__mopupEnd\(\)/,
      'the progress page re-enables Confirmar when the sweep already ended');
    assert.equal(patchMopupSetPageClientBundle(patched), patched,
      'serving the already patched bundle is idempotent');
    assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
  }
  assert.throws(() => patchMopupSetPageClientBundle('unrecognized client bundle'),
    /Expected one 4.2\/legacy Mopup setPage client hook/);
  const viaChain = applyPersistentClientFixes(live4210, '4.2');
  assert.match(viaChain, /this\.model\.mopupEnd&&this\.__mopupEnd\(\)/,
    'the persistent 4.2 chain carries the setPage sync');
});

// The bundled Mopup frame enables its Confirmar button only from __mopupEnd,
// which runs only when the MOPUP_END event fires while the window is open.
// After a reconnect, the login re-delivery sends status 10 while the window
// is closed, so the event fires with no listener and the button stays
// disabled even though the model already says the sweep ended and the reward
// panel re-opens. Extract the real setPage from the bundle (patched and
// unpatched) and run it against a stub frame in that exact desync.
function extractSetPage(bundle) {
  const marker = 'setPage(t=!1){this.model.isMopup=t';
  const start = bundle.indexOf(marker);
  assert.ok(start >= 0, 'setPage hook found in the bundle');
  let depth = 0;
  let index = bundle.indexOf('{', start);
  for (; index < bundle.length; index += 1) {
    if (bundle[index] === '{') depth += 1;
    if (bundle[index] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = bundle.slice(bundle.indexOf('{', start) + 1, index);
  return new Function('t', 'iy', 'ey', body);
}

function makeMopupFrame({ mopupEnd }) {
  const frame = {
    model: { isMopup: false, mopupEnd },
    frameData: { type: 1, state: 11 },
    gMopuping: { visible: false },
    gMopupPre: { visible: true },
    _tickTimer: null,
    _totalTickTimer: null,
    _remainTimeCnt: 5,
    txtLeftTime: { text: '5' },
    btnStop: { enabled: false },
    btnSpeed: { enabled: true },
    mopupEndCalls: 0,
    speedImmediately() {},
    __refreshMopupingList() {},
    __mopupEnd() {
      this.mopupEndCalls += 1;
      this.model.mopupEnd = true;
      this.btnSpeed.enabled = false;
      this.btnStop.enabled = true;
      this._remainTimeCnt = 0;
      this.txtLeftTime.text = '';
    },
  };
  return frame;
}

test('re-opening the reward panel after a missed MOPUP_END re-enables Confirmar', () => {
  const live4210 = fs.readFileSync(path.join(__dirname, '..', 'artifacts',
    'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'), 'utf8');
  const patched = patchMopupSetPageClientBundle(live4210);
  const iy = { CampaignMopup: 1, PetCampaignMopup: 2 };
  const ey = {
    CampaignMopuping: 11, CampaignMopupPre: 10,
    PetCampaignMopupping: 21, PetCampaignMopupPre: 20,
    MazeMopuping: 31, MazeMopupPre: 30,
  };
  const unpatchedSetPage = extractSetPage(live4210);
  const patchedSetPage = extractSetPage(patched);

  // Diego's case: status 10 was processed while the window was closed, so
  // the model says the sweep ended but the button was never enabled.
  const stuckFrame = makeMopupFrame({ mopupEnd: true });
  unpatchedSetPage.call(stuckFrame, true, iy, ey);
  assert.equal(stuckFrame.btnStop.enabled, false,
    'unpatched: Confirmar stays disabled after a missed MOPUP_END');
  assert.equal(stuckFrame.mopupEndCalls, 0);

  const fixedFrame = makeMopupFrame({ mopupEnd: true });
  patchedSetPage.call(fixedFrame, true, iy, ey);
  assert.equal(fixedFrame.btnStop.enabled, true,
    'patched: re-opening the ended reward panel re-enables Confirmar');
  assert.equal(fixedFrame.mopupEndCalls, 1);

  // A sweep still running must not enable Confirmar early.
  const runningFrame = makeMopupFrame({ mopupEnd: false });
  patchedSetPage.call(runningFrame, true, iy, ey);
  assert.equal(runningFrame.btnStop.enabled, false,
    'a running sweep keeps Confirmar disabled');
  assert.equal(runningFrame.mopupEndCalls, 0);

  // The normal end path already enabled the button; the sync is idempotent.
  const endedFrame = makeMopupFrame({ mopupEnd: true });
  endedFrame.btnStop.enabled = true;
  patchedSetPage.call(endedFrame, true, iy, ey);
  assert.equal(endedFrame.btnStop.enabled, true);
  assert.equal(endedFrame.mopupEndCalls, 1);
});
