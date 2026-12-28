'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchTalentRootInitClientBundle42 } = require('./talent-root-init-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE = fs.readFileSync(
  path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'),
  'utf8',
);

test('talent branch-root init patch applies and is idempotent', () => {
  const once = patchTalentRootInitClientBundle42(BUNDLE);
  assert.ok(once.includes('n.templateId=910001'), 'Vigor root default is injected');
  assert.ok(once.includes('n.templateId=920001'), 'Perseverança root default is injected');
  assert.ok(once.includes('n.templateId=930001'), 'Foco root default is injected');
  assert.ok(once.includes('!this.item1._itemdata'), 'only uninitialized roots are set');
  assert.ok(once.includes('!this.item2._itemdata'), 'only uninitialized roots are set');
  assert.ok(once.includes('!this.item3._itemdata'), 'only uninitialized roots are set');
  const twice = patchTalentRootInitClientBundle42(once);
  assert.equal(twice, once, 'patch is idempotent');
});

test('talent branch-root init patch keeps the full 4.2 persistent chain parseable', () => {
  const patched = applyPersistentClientFixes(BUNDLE, '4.2');
  assert.ok(patched.includes('n.templateId=920001'), 'root init is in the served chain');
  assert.doesNotThrow(() => new vm.Script(patched), 'patched bundle still parses');
});
