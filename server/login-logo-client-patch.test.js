'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchLoginLogoClientBundle } = require('./login-logo-client-patch');

test('login logo patch preserves the original footer without adding a personal name', () => {
  const source = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
  const patched = patchLoginLogoClientBundle(source);
  assert.match(patched, /var originalText = String\(footer\.text \|\| ''\);/);
  assert.match(patched, /var combinedText = originalText;/);
  assert.doesNotMatch(patched, /ZergLing|Modded By/);
  assert.equal(patchLoginLogoClientBundle(patched), patched, 'patch remains idempotent');
});
