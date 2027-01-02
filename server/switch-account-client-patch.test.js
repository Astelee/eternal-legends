'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { patchSwitchAccountClientBundle } = require('./switch-account-client-patch');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

test('switch-account patch reloads the page after the channel logout', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = patchSwitchAccountClientBundle(source);
  assert.notEqual(patched, source, 'patch should change the bundle');
  assert.ok(
    patched.includes('window.location.reload()'),
    'patched bundle should reload after the channel logout',
  );
  assert.ok(
    patched.includes('onInit(){this.offEvent(),this.onInitData(),this.addEvent(),this._btn_account.visible=!0}'),
    'switch-account button should be visible in the APK settings',
  );
  assert.ok(
    patched.includes('if(t)return void(window.__elPerformLogout?window.__elPerformLogout():(_0.Instance.exit(Hht.LoginSetting),cn.Instance.emit(Ee.SWITCH_ACCOUNT)))'),
    'switch-account confirmation should revoke the web session and return to login',
  );
  assert.ok(
    !patched.includes('this._btn_account.visible=$It.isApp()'),
    'button visibility should not depend on the native channel detector',
  );
  assert.ok(
    !patched.includes('f1.Instance.getChannel().logout(!0)):$It.isIOS()&&f1.Instance.getChannel().logout(!0))})}'),
    'patched bundle should not keep the original handler without a reload',
  );
  // The patch must be idempotent: applying it twice is a no-op the second time.
  assert.equal(patchSwitchAccountClientBundle(patched), patched);
});

test('switch-account patch is a no-op when the handler is absent', () => {
  const source = 'var x = 1;';
  assert.equal(patchSwitchAccountClientBundle(source), source);
});

test('switch-account patched bundle still parses', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = patchSwitchAccountClientBundle(source);
  new (require('node:vm').Script)(patched);
});
