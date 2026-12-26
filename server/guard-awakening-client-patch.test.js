'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchGuardAwakeningClientBundle } = require('./guard-awakening-client-patch');

test('Guard awakening client patch accepts a charged E click when the Guard already acted', () => {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchGuardAwakeningClientBundle(source);

  assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
  assert.match(patched, /for\(let t of e\)\{if\(!t\.livingId\|\|null==t\.awake\)continue/,
    'the 4602 handler accepts zero so a spent meter is cleared');
  assert.match(patched,
    /onUsedClick\(\)\{this\.data&&this\.enabled&&\(this\.isCding\|\|this\.awaken<c6\.GUARD_POWER_VALUE\|\|this\.clickFunc&&this\.clickFunc\(this,this\.data\)\)\}/,
    'the charged E button no longer depends on parentEnable');
  assert.equal(patchGuardAwakeningClientBundle(patched), patched,
    'serving the already patched bundle is idempotent');
});

test('a full Guard awakening meter invokes the E click handler even when parentEnable is false', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'), 'utf8',
  );
  const patched = patchGuardAwakeningClientBundle(source);
  const method = patched.match(/onUsedClick\(\)\{this\.data&&this\.enabled&&\(this\.isCding\|\|this\.awaken<c6\.GUARD_POWER_VALUE\|\|this\.clickFunc&&this\.clickFunc\(this,this\.data\)\)\}/);
  assert.ok(method, 'patched E click method exists');
  const click = new Function('c6', `return ({${method[0]}}).onUsedClick`)({ GUARD_POWER_VALUE: 100 });
  let clickCount = 0;
  const button = {
    data: { TemplateId: 10030610 },
    enabled: true,
    parentEnable: false,
    isCding: false,
    awaken: 100,
    clickFunc: () => { clickCount += 1; },
  };

  click.call(button);
  assert.equal(clickCount, 1);
});

test('Guard awakening client patch fails closed for an unrecognized bundle', () => {
  assert.throws(() => patchGuardAwakeningClientBundle('unrecognized client bundle'),
    /Expected one Guard awakening update handler/);
});
