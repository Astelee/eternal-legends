'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  GAMEINDEX_LOCAL_BUILD,
  OFFICIAL_LOCAL_BUILD,
  patchGameIndexLocalBuild,
} = require('./gameindex-local-build-patch');

const gameIndexPath = path.join(
  __dirname,
  '..',
  'artifacts',
  'official-4.2.1.0-2026-12-06',
  'gameindex.js',
);

test('gameindex localBuild bump changes only the release bundle URL query', () => {
  const source = fs.readFileSync(gameIndexPath, 'utf8');
  assert.ok(
    source.includes(`localBuild=${OFFICIAL_LOCAL_BUILD}`),
    'official gameindex.js still pins localBuild=61 (fixture changed?)',
  );
  const patched = patchGameIndexLocalBuild(source);
  // The new URL differs from the official one, so a URL-keyed client cache misses.
  assert.ok(patched.includes(`bundle_release-6476d7123a.js?localBuild=${GAMEINDEX_LOCAL_BUILD}`));
  assert.ok(!patched.includes(`localBuild=${OFFICIAL_LOCAL_BUILD}`));
  // The bundle file itself is unchanged — only the query value moves.
  assert.ok(patched.includes('js/bundle_release-6476d7123a.js?localBuild='));
  // Nothing else in the file is touched (beta libs, laya libs, version logic).
  assert.equal(patched.replace(`localBuild=${GAMEINDEX_LOCAL_BUILD}`, `localBuild=${OFFICIAL_LOCAL_BUILD}`), source);
  assert.ok(patched.includes('js/bundle_beta.js'));
});

test('gameindex localBuild bump is actually newer than the official value', () => {
  assert.ok(
    Number.isInteger(GAMEINDEX_LOCAL_BUILD) && GAMEINDEX_LOCAL_BUILD > OFFICIAL_LOCAL_BUILD,
    `GAMEINDEX_LOCAL_BUILD (${GAMEINDEX_LOCAL_BUILD}) must be > official ${OFFICIAL_LOCAL_BUILD}`,
  );
});

test('gameindex localBuild patch refuses to silently no-op', () => {
  assert.throws(() => patchGameIndexLocalBuild(''), /empty/);
  assert.throws(
    () => patchGameIndexLocalBuild('loadLib("js/bundle_release-6476d7123a.js")'),
    /does not contain localBuild=61/,
  );
});
