'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { staticCacheControl } = require('./static-cache-control');

test('hashed (content-addressed) files are immutable for a year', () => {
  assert.equal(
    staticCacheControl('/res/release/config-55df4180c6.zip', '/app/res/release/config-55df4180c6.zip'),
    'public, max-age=31536000, immutable',
  );
  assert.equal(
    staticCacheControl('/libs/laya-14c709d9c8.core.js', '/app/libs/laya-14c709d9c8.core.js'),
    'public, max-age=31536000, immutable',
  );
  assert.equal(
    staticCacheControl('/res/release/config/t_s_config-3db439f3c4.msgpack', '/app/res/release/config/t_s_config-3db439f3c4.msgpack'),
    'public, max-age=31536000, immutable',
  );
  assert.equal(
    staticCacheControl('/res/release/UI/Login-f8bc56e710.fui', '/app/res/release/UI/Login-f8bc56e710.fui'),
    'public, max-age=31536000, immutable',
  );
});

test('the patched client bundle keeps no-store (its name is not a hash of the served bytes)', () => {
  assert.equal(
    staticCacheControl('/js/bundle_release-6476d7123a.js', '/app/js/bundle_release-6476d7123a.js'),
    'no-store',
  );
  assert.equal(
    staticCacheControl('/js/bundle_release-6938732abd.js', '/app/js/bundle_release-6938732abd.js'),
    'no-store',
  );
});

test('the per-request patched Realm activation config keeps no-store', () => {
  assert.equal(
    staticCacheControl(
      '/res/release/config/t_s_runeactivation-9a36b1a3e2.json',
      '/app/res/release/config/t_s_runeactivation-9a36b1a3e2.json',
    ),
    'no-store',
  );
});

test('un-hashed manifest/entry files keep no-store', () => {
  assert.equal(staticCacheControl('/version.zip', '/app/version.zip'), 'no-store');
  assert.equal(staticCacheControl('/index.js', '/app/index.js'), 'no-store');
  assert.equal(staticCacheControl('/gameindex.js', '/app/gameindex.js'), 'no-store');
  assert.equal(staticCacheControl('/siteConfig.json', '/app/siteConfig.json'), 'no-store');
  assert.equal(staticCacheControl('/version.json', '/app/version.json'), 'no-store');
});

test('other un-hashed files keep the previous one-hour cache', () => {
  assert.equal(
    staticCacheControl('/res/release/UI/Loading.fui', '/app/res/release/UI/Loading.fui'),
    'public, max-age=3600',
  );
  assert.equal(
    staticCacheControl('/imgNetSpeedTest.png', '/app/netSpeedTest-ca84938e6a.png'),
    'public, max-age=31536000, immutable',
  );
});
