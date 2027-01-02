'use strict';

// Seven Target: claimed tasks showed "Ir" (Go) instead of "Concluído"
// (server/seven-target-button-client-patch.js).
//
// Diego, 2 Jan 2027: three Day 1 growth missions were complete AND already
// claimed (Tesouraria Nv. 13 13/13, 5.000 soldados 5000/5000, encantar 30
// vezes 30/30), but the row still showed the "Ir" button. Root cause:
// the task-row renderer set c1.selectedIndex = 4 for status 2 (claimed),
// but in the official FGUI package the c1 pages are "0","1","2","3","5"
// (pageId "4" was deleted), so index 4 is gotoBtn ("前往" / Ir), not
// overBtn ("已结束" / Ended, index 3). The completed button was
// unreachable. The fix selects index 3 for claimed tasks.
//
// These tests verify, on the live 4.2.1.0 bundle:
//   * the replacement happens exactly once and is idempotent;
//   * the patched bundle is still valid JS;
//   * the button decision for every status/day/tab combination:
//     status 0 (incomplete) -> -1 (no button, as before — the player
//     navigates manually; Diego did not flag this);
//     status 1 (claimable)  -> 0 (getRewardBtn, Claim);
//     status 2 (claimed)    -> 3 (overBtn, Ended) in every case —
//     Diego's case (Day 1, current day 1, growth tab), a claimed task
//     from a previous day, and a claimed task in the daily-challenges
//     tab (the old code left the last one on "Not completed").
//   * the patch is wired into the persistent 4.2 chain.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchSevenTargetButtonClientBundle,
  SEVEN_TARGET_BUTTON_ORIGINAL,
  SEVEN_TARGET_BUTTON_PATCHED,
} = require('./seven-target-button-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

function countOccurrences(contents, needle) {
  let count = 0;
  let index = -1;
  while ((index = contents.indexOf(needle, index + 1)) !== -1) count += 1;
  return count;
}

test('seven target button patch applies to the live 4.2.1.0 bundle exactly once', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  assert.equal(countOccurrences(source, SEVEN_TARGET_BUTTON_ORIGINAL), 1, 'task-button anchor');
  assert.equal(countOccurrences(source, SEVEN_TARGET_BUTTON_PATCHED), 0, 'not already patched');

  const patched = patchSevenTargetButtonClientBundle(source);
  assert.equal(countOccurrences(patched, SEVEN_TARGET_BUTTON_ORIGINAL), 0);
  assert.equal(countOccurrences(patched, SEVEN_TARGET_BUTTON_PATCHED), 1);
  // The old claimed-state index (4) is gone from the task renderer.
  assert.equal(countOccurrences(patched, SEVEN_TARGET_BUTTON_ORIGINAL), 0);

  assert.equal(patchSevenTargetButtonClientBundle(patched), patched, 'idempotent');
  new vm.Script(patched, { filename: 'bundle_release-6476d7123a.js' });
});

test('seven target button patch is wired into the persistent 4.2 chain', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = applyPersistentClientFixes(source, '4.2');
  assert.equal(countOccurrences(patched, SEVEN_TARGET_BUTTON_PATCHED), 1);
  assert.equal(countOccurrences(patched, SEVEN_TARGET_BUTTON_ORIGINAL), 0);
});

// Runs the patched button-decision expression with a fake task-row
// context and returns the c1.selectedIndex it ends on. The c1 page
// layout (from the official SevenTarget FGUI package) is:
//   0 -> getRewardBtn (Claim), 1 -> openrationBtn (Not completed),
//   2 -> n11, 3 -> overBtn (Ended), 4 -> gotoBtn (Go).
function decideButtonIndex({ status, day, currentDay, tabValue }) {
  let selectedIndex = null;
  const fakeThis = {
    c1: {
      set selectedIndex(value) { selectedIndex = value; },
      get selectedIndex() { return selectedIndex; },
    },
    _info: { status },
    sevenData: { Day: day },
    sevenGoalsModel: { sevenCurrentDay: currentDay, tabValue },
  };
  const decide = new Function(`(function () { ${SEVEN_TARGET_BUTTON_PATCHED} }).call(this);`);
  decide.call(fakeThis);
  return selectedIndex;
}

test('claimed tasks show the Ended button, claimable tasks show Claim', () => {
  // Status 0 (incomplete): -1, no button — unchanged from the official
  // behavior; Diego did not report this.
  assert.equal(decideButtonIndex({ status: 0, day: 1, currentDay: 1, tabValue: 0 }), -1);
  // Status 1 (complete, not claimed): index 0 -> getRewardBtn (Claim).
  assert.equal(decideButtonIndex({ status: 1, day: 1, currentDay: 1, tabValue: 0 }), 0);
  // Status 2 (claimed): index 3 -> overBtn (Ended) — Diego's case:
  // Day 1 task, current day 1, growth tab. Was index 4 (gotoBtn, "Ir").
  assert.equal(decideButtonIndex({ status: 2, day: 1, currentDay: 1, tabValue: 0 }), 3);
  // Claimed task from a previous day, growth tab: Ended too.
  assert.equal(decideButtonIndex({ status: 2, day: 1, currentDay: 2, tabValue: 0 }), 3);
  // Claimed task from a previous day, daily-challenges tab: Ended too.
  // (The old code left this one on index 1, openrationBtn "Not completed".)
  assert.equal(decideButtonIndex({ status: 2, day: 1, currentDay: 2, tabValue: 1 }), 3);
});

test('seven target button patch throws when the anchor is missing', () => {
  assert.throws(
    () => patchSevenTargetButtonClientBundle('var x = 1;'),
    /Could not find the Seven Target task-button anchor/,
  );
});
