'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchMountClientBundle } = require('./mount-client-patch');

const request = String.raw`this.checkCountEnouth(this.cfgAdvTrainCost))return;var t=Qp.getPropertyValue(this._selectedItem.valueType);dm.Instance.domesticate(t,1,1,!1)`;
const patchedRequest = String.raw`this.checkCountEnouth(this.cfgAdvTrainCost))return;var t=Qp.getPropertyValue(this._selectedItem.valueType);dm.Instance.domesticate(t,1,this.cfgAdvTrainCost,!1)`;

test('advanced mount training sends the batch quantity it already checked', () => {
  assert.equal(patchMountClientBundle(`class MountPanel{doAdvanceTrain(){${request}}}`),
    `class MountPanel{doAdvanceTrain(){${patchedRequest}}}`);
});

test('mount client patch is idempotent and refuses an ambiguous bundle', () => {
  assert.equal(patchMountClientBundle(patchedRequest), patchedRequest);
  assert.throws(() => patchMountClientBundle(`${request}${request}`), /found 2/);
});
