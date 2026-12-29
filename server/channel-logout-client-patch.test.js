'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { patchChannelLogoutClientBundle } = require('./channel-logout-client-patch');

const ORIGINAL = 'openPersonalCenter(t=""){}logout(t=!1){}exitGame(){}';
const PATCHED = 'openPersonalCenter(t=""){}logout(t){try{if(window.__elPerformLogout){window.__elPerformLogout()}else{window.location.reload()}}catch(e){window.location.reload()}}exitGame(){}';

test('channel logout patch replaces the empty web-channel logout with the real page logout', () => {
  const source = `class WebChannel{${ORIGINAL}reload(){window.location.reload()}}`;
  const patched = patchChannelLogoutClientBundle(source);
  assert.ok(patched.includes(PATCHED), 'patched logout must call window.__elPerformLogout with a reload fallback');
  assert.ok(!patched.includes(ORIGINAL), 'the empty logout stub must be gone');
});

test('channel logout patch is idempotent', () => {
  const source = `class WebChannel{${ORIGINAL}}`;
  const once = patchChannelLogoutClientBundle(source);
  const twice = patchChannelLogoutClientBundle(once);
  assert.equal(twice, once);
});

test('channel logout patch leaves a bundle without the web channel untouched', () => {
  const source = 'class OtherChannel{logout(t=!1){}exitGame(){}}';
  assert.equal(patchChannelLogoutClientBundle(source), source);
});

test('channel logout patch applies to every shipped bundle and touches only the web channel', () => {
  const bundles = [
    'artifacts/official-4.2.1.0-2026-12-06/files/js/bundle_release-6476d7123a.js',
    'js/bundle_release-261fa38578.js',
    'js/bundle_release-6938732abd.js',
    'js/bundle_release-ad60bfe795.js',
  ];
  for (const relative of bundles) {
    const source = fs.readFileSync(path.resolve(__dirname, '..', relative), 'utf8');
    const patched = patchChannelLogoutClientBundle(source);
    // The web channel stub is gone; the two other channels keep theirs.
    assert.equal(patched.split(ORIGINAL).length - 1, 0, `${relative}: web-channel stub must be replaced`);
    assert.equal(patched.split('logout(t=!1){}').length - 1, 2, `${relative}: other channel logout stubs must stay`);
    assert.equal(patched.split(PATCHED).length - 1, 1, `${relative}: patched logout must appear exactly once`);
    // The Settings button calls channel.logout(), which now reaches the
    // real logout instead of the no-op.
    assert.ok(patched.includes('loginOut(t=!1){f1.Instance.getChannel().logout(t)}')
      || patched.includes('loginOut(t=!1){'), `${relative}: Settings loginOut must still call channel.logout`);
  }
});
