'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { patchFarmPanelClientBundle } = require('./farm-panel-client-patch');

const bundlePath = path.join(__dirname, '..', 'artifacts', 'official-4.2.0.3-2026-11-29',
  'files', 'js', 'bundle_release-7c5cd3ca60.js');

test('4.2 Farm panel guards missing skin and not-yet-selected pasture data', () => {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchFarmPanelClientBundle(source);

  assert.notEqual(patched, source);
  assert.ok(patched.includes(
    'this.farmModel.curSelectedFarmInfo.skinId=(SG.Instance.getOwnerHometownSkin()||{skinId:1001}).skinId',
  ));
  assert.ok(patched.includes('var e,i=this._data?this._data.animalList:[];'));
  assert.ok(patched.includes(
    'pastureBtnClick(){if(!this._curSelectedFarm)return;if(this._curSelectedFarm.userId',
  ));
  assert.equal(patchFarmPanelClientBundle(patched), patched);
});

test('Farm panel client patch rejects an unknown bundle shape', () => {
  assert.throws(() => patchFarmPanelClientBundle('unrecognized client source'),
    /Farm default skin fallback/);
});
