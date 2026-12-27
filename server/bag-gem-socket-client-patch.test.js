'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { patchBagGemSocketClientBundle42 } = require('./bag-gem-socket-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

test('bag gem-socket patch hides inlay circles on non-equipment', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = patchBagGemSocketClientBundle42(source);
  assert.notEqual(patched, source, 'patch should change the bundle');
  assert.ok(
    patched.includes('[101,102,103,104,105,106,107,108].indexOf(t.templateInfo.SonType)>=0'),
    'patched bundle should contain the hero-equipment SonType guard',
  );
  // The patch must be idempotent: applying it twice is a no-op the second time.
  assert.equal(patchBagGemSocketClientBundle42(patched), patched);
});

test('full 4.2 persistent chain with gem-socket patch still parses', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = applyPersistentClientFixes(source, '4.2');
  assert.doesNotThrow(() => new vm.Script(patched), 'patched bundle must still parse');
  assert.ok(
    patched.includes('[101,102,103,104,105,106,107,108].indexOf(t.templateInfo.SonType)>=0'),
    'full chain should include the gem-socket guard',
  );
});
