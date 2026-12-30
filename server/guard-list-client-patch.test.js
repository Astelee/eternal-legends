'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchGuardListClientBundle42 } = require('./guard-list-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE = fs.readFileSync(
  path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'),
  'utf8',
);
const SERVED_BUNDLE = fs.readFileSync(
  path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'),
  'utf8',
);

const SORT_BEFORE = 'sortByStatusAndId(t,e){return t.hasActive&&!e.hasActive?-1:!t.hasActive&&e.hasActive?1:t.templateId<e.templateId?-1:t.templateId>e.templateId?1:0}';
const SORT_AFTER = 'sortByStatusAndId(t,e){return t.isFight&&!e.isFight?-1:!t.isFight&&e.isFight?1:t.hasActive&&!e.hasActive?-1:!t.hasActive&&e.hasActive?1:t.templateId<e.templateId?-1:t.templateId>e.templateId?1:0}';

// The handbook list has its own sortByStatusAndId (by illustrationStar);
// it must be left alone.
const BOOK_SORT = 'sortByStatusAndId(t,e){return t.hasActive&&!e.hasActive?-1:!t.hasActive&&e.hasActive?1:t.illustrationStar>e.illustrationStar?-1:t.illustrationStar<e.illustrationStar?1:t.templateId<e.templateId?-1:t.templateId>e.templateId?1:0}';

function sortComparator(patched) {
  const match = patched.match(/sortByStatusAndId\(t,e\)\{return t\.isFight[^}]*\}/);
  assert.ok(match, 'patched comparator is present');
  // eslint-disable-next-line no-new-func
  return new Function('t', 'e', match[0]
    .replace('sortByStatusAndId(t,e){', '').replace(/}$/, ''));
}

test('guard list patch applies to the 4.2 bundle and is idempotent', () => {
  assert.equal(BUNDLE.split(SORT_BEFORE).length - 1, 1, 'one panel sort to patch');
  assert.equal(SERVED_BUNDLE.split(SORT_BEFORE).length - 1, 1, 'one panel sort in the served bundle');
  const once = patchGuardListClientBundle42(BUNDLE);
  assert.ok(once.includes(SORT_AFTER), 'equipped-first comparator is injected');
  assert.ok(once.includes(BOOK_SORT), 'handbook sort is untouched');
  assert.equal(once.split(SORT_BEFORE).length - 1, 0, 'no unpatched panel sort remains');
  const twice = patchGuardListClientBundle42(once);
  assert.equal(twice, once, 'patch is idempotent');
  const served = patchGuardListClientBundle42(SERVED_BUNDLE);
  assert.ok(served.includes(SORT_AFTER), 'patch applies to the served bundle too');
  assert.doesNotThrow(() => new vm.Script(once), 'patched bundle still parses');
});

test('guard list patch keeps the full 4.2 persistent chain parseable', () => {
  const patched = applyPersistentClientFixes(BUNDLE, '4.2');
  assert.ok(patched.includes(SORT_AFTER), 'equipped-first sort is in the served chain');
  assert.doesNotThrow(() => new vm.Script(patched), 'patched bundle still parses');
});

test('patched sort puts the equipped guard first, then activated by TemplateId', () => {
  const compare = sortComparator(patchGuardListClientBundle42(BUNDLE));
  // Diego's panel: all 7 activated, the Mage (templateId 4) equipped.
  const guards = [1, 2, 3, 4, 5, 6, 7].map((templateId) => ({
    templateId,
    hasActive: true,
    isFight: templateId === 4,
  }));
  const sorted = [...guards].sort(compare);
  assert.deepEqual(sorted.map((guard) => guard.templateId), [4, 1, 2, 3, 5, 6, 7],
    'equipped Mage first, the rest by TemplateId');
  // Not-yet-activated guards still sort after the activated ones.
  const mixed = [
    { templateId: 4, hasActive: true, isFight: true },
    { templateId: 1, hasActive: true, isFight: false },
    { templateId: 8, hasActive: false, isFight: false },
  ];
  assert.deepEqual([...mixed].sort(compare).map((guard) => guard.templateId), [4, 1, 8]);
  // Without an equipped guard the order is unchanged (activated, then id).
  const none = [3, 1, 2].map((templateId) => ({ templateId, hasActive: true, isFight: false }));
  assert.deepEqual([...none].sort(compare).map((guard) => guard.templateId), [1, 2, 3]);
});

test('guard list patch fails closed if the shipped comparator changes', () => {
  assert.throws(() => patchGuardListClientBundle42('unrecognized bundle'),
    /guard list sortByStatusAndId/);
});
