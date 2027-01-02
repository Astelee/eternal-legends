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
