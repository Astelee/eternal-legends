'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchLoginLogoClientBundle } = require('./login-logo-client-patch');

test('login logo patch loads Diego\'s logo file with its real dimensions', () => {
  const source = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
  const patched = patchLoginLogoClientBundle(source);
  assert.match(patched, /res\/game\/logo\/logo-eternal-legends\.png/);
  assert.doesNotMatch(patched, /eternal-legends-crest\.png/);
  // Diego's logo is rectangular (2194x717), not a 512x512 square: the patch
  // must scale from the texture's real width/height, not a hardcoded 512.
  assert.match(patched, /var tw = texture\.width, th = texture\.height;/);
  assert.match(patched, /createFromTexture\(texture, 0, 0, tw, th\)/);
  assert.doesNotMatch(patched, /\/ 512/);
  // The game has TWO login windows (normal Login and DebugLogin), each with
  // its own logo node. The mount must run per logo node: findLogo skips
  // nodes that are already mounted, searches inside the login window that
  // opened, and falls back to a structural match for the DebugLogin slot
  // (whose coordinates differ from the normal Login slot). A global
  // once-only flag would leave the second window with the Wartune logo.
  assert.match(patched, /isLogoLike/);
  assert.match(patched, /windowHasMountedLogo/);
  assert.match(patched, /__mountWartuneUltraLogo\(this\)/);
  assert.doesNotMatch(patched, /if \(window\.__wartuneUltraLogoPending \|\| window\.__wartuneUltraLogoMounted\) return;/);
  // The mount reports its outcome so a missing logo can be diagnosed
  // from the server log instead of silently keeping the Wartune logo.
  assert.match(patched, /logo-not-found/);
  assert.match(patched, /logo-installed/);
  assert.match(patched, /logo-load-failed/);
  assert.match(patched, /\/clientlog/);
  assert.equal(patchLoginLogoClientBundle(patched), patched, 'patch remains idempotent');
});

test('login logo patch preserves the original footer without adding a personal name', () => {
  const source = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
  const patched = patchLoginLogoClientBundle(source);
  assert.match(patched, /var originalText = String\(footer\.text \|\| ''\);/);
  assert.match(patched, /var combinedText = originalText;/);
  assert.doesNotMatch(patched, /ZergLing|Modded By/);
  assert.equal(patchLoginLogoClientBundle(patched), patched, 'patch remains idempotent');
});
