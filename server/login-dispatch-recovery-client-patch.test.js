'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { patchLoginDispatchRecoveryBundle } = require('./login-dispatch-recovery-client-patch');

const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
const source = fs.readFileSync(bundlePath, 'utf8');

test('real client bundle patch guards missing rare-weapon defaults and recovers its queue after a listener throws', () => {
  const patched = patchLoginDispatchRecoveryBundle(source);
  assert.notEqual(patched, source);
  assert.match(patched, /getDefaultRareWeapon\(\)\{const t=I_t\.Instance\.getConfigMap\("t_s_rareweapontemplate"\);return t&&Array\.isArray\(t\.defaultDatas\)\?t\.defaultDatas:\[\]\}/);

  const start = patched.indexOf('dispatchMsg(){this._isBlock=!0;try{');
  const end = patched.indexOf('clearAll(){this.offAll()}', start);
  assert.ok(start >= 0 && end > start, 'patched dispatcher should be present in the real bundle');
  const method = patched.slice(start, end);
  const context = {
    errors: [],
    console: { error: (...args) => context.errors.push(args) },
    Laya: { stage: { getTimeFromFrameStart: () => 0 }, timer: { frameOnce() {} } },
  };
  vm.runInNewContext(`class Dispatcher { constructor(){this._msgs=[];this._isBlock=false;this.timeout=10;this.handled=[]} dispatchEvent(code){if(code==='bad')throw new Error('startup listener failed');this.handled.push(code)} ${method} }; globalThis.Dispatcher=Dispatcher;`, context);
  const dispatcher = new context.Dispatcher();
  dispatcher.add = function add(code) { this._msgs.push(code, {}); if (!this._isBlock) this.dispatchMsg(); };
  dispatcher.add('bad');
  dispatcher.add('good');

  assert.equal(dispatcher._isBlock, false);
  assert.deepEqual(Array.from(dispatcher.handled), ['good']);
  assert.equal(context.errors.length, 1);
});

test('client packet recovery patch is idempotent and fails closed when the pinned bundle changes', () => {
  const patched = patchLoginDispatchRecoveryBundle(source);
  assert.equal(patchLoginDispatchRecoveryBundle(patched), patched);
  assert.throws(() => patchLoginDispatchRecoveryBundle('unrecognized client bundle'), /Expected one/);
});
