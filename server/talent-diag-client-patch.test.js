'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchTalentDiagClientBundle42 } = require('./talent-diag-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE = fs.readFileSync(
  path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'),
  'utf8',
);

test('talent diagnostic patch applies and is idempotent', () => {
  const once = patchTalentDiagClientBundle42(BUNDLE);
  assert.ok(once.includes('__talentDiagPost'), 'diagnostic post helper is injected');
  assert.ok(once.includes('__talentDiagStageHooked'), 'stage hit-test hook is injected');
  assert.ok(once.includes('/api/diag/talent-hit'), 'diagnostic endpoint is referenced');
  const twice = patchTalentDiagClientBundle42(once);
  assert.equal(twice, once, 'patch is idempotent');
});

test('talent diagnostic patch keeps the full 4.2 persistent chain parseable', () => {
  const patched = applyPersistentClientFixes(BUNDLE, '4.2');
  assert.ok(patched.includes('__talentDiagPost'), 'diagnostic is in the served chain');
  assert.doesNotThrow(() => new vm.Script(patched), 'patched bundle still parses');
});
