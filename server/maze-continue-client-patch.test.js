'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchMazeContinueClientBundle } = require('./maze-continue-client-patch');

const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');

function nativeMazeSelectedPage(source, state) {
  const start = source.indexOf('this._vdata.maxIndex<CT.OPEN_SWEEP_LEVEL?');
  const end = source.indexOf(',0!=this.cMazeOpt.selectedIndex', start);
  assert.ok(start >= 0 && end > start, 'the bundled native Maze selector is present');
  const expression = source.slice(start, end);
  const select = new Function('CT', `return function(){return ${expression}}`)({ OPEN_SWEEP_LEVEL: 11 });
  const selected = [];
  select.call({
    _vdata: state,
    cMazeOpt: { setSelectedIndex(index) { selected.push(index); } },
  });
  return selected.at(-1);
}

test('native Maze client shows Continue for an active next floor above the cleared record', () => {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchMazeContinueClientBundle(source);

  assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
  assert.equal(nativeMazeSelectedPage(patched, { towerIndex: 29, maxIndex: 28, pass: 0 }), 2);
  assert.equal(nativeMazeSelectedPage(patched, { towerIndex: 28, maxIndex: 28, pass: 0 }), 2,
    'the existing same-floor Continue path remains available');
  assert.equal(nativeMazeSelectedPage(patched, { towerIndex: 27, maxIndex: 28, pass: 0 }), 3,
    'the existing sweep path remains available below the record');
  assert.equal(nativeMazeSelectedPage(patched, { towerIndex: 0, maxIndex: 28, pass: 0 }), 1,
    'a character with no active floor keeps the existing advanced-floor page');
  assert.equal(patchMazeContinueClientBundle(patched), patched,
    'serving an already patched bundle is idempotent');
});

test('native Maze client patch fails closed when the bundled selector changes', () => {
  assert.throws(() => patchMazeContinueClientBundle('unrecognized client bundle'),
    /Expected one native Maze continue selector/);
});
