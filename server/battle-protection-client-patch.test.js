'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const { patchBattleProtectionClientBundle42 } = require('./battle-protection-client-patch');

const bundlePath = path.join(__dirname, '..', 'artifacts', 'official-4.2.0.3-2026-11-29', 'files', 'js',
  'bundle_release-7c5cd3ca60.js');

test('4.2 Battle Protection socket panel is served with insert, remove, and replace actions', () => {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchBattleProtectionClientBundle42(source);

  assert.match(patched, /Battle Protection Crystals/);
  assert.match(patched, /Select slot/);
  assert.match(patched, /sendOpenBattleItem\(type,pos\)/);
  assert.match(patched, /sendAddBattleGem\(t,p,a,e\)/);
  assert.match(patched, /sendRemoveBattleGem\(type,pos,i\)/);
  assert.match(patched, /Confirm replace/);
  assert.equal(patchBattleProtectionClientBundle42(patched), patched, 'bundle patch is idempotent');
  assert.doesNotThrow(() => new vm.Script(patched), 'patched game bundle remains valid JavaScript');
});
