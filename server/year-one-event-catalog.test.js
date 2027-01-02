'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const roster = require('./data/year-one-event-roster.json');
const { startupEventEntries } = require('./year-one-event-catalog');

test('Day 1 startup event catalog exposes sign-in, level-gated targets, and gifts', () => {
  const entries = startupEventEntries(roster, {
    'seven-day-sign-in': 7,
    'new-server-seven-day-login': 14,
    'seven-day-targets': 20,
    'seven-day-gifts': 7,
  }, 1);
  assert.deepEqual(entries.map((entry) => entry.id), [
    'seven-day-sign-in', 'new-server-seven-day-login', 'seven-day-targets', 'seven-day-gifts',
  ]);
  // Sign-in, targets and gifts start on realm Day 1; SevenLogin was
  // re-anchored (Diego, 2027-01-02) to server Day 40 (2027-01-02).
  assert.ok(entries.filter((entry) => entry.id !== 'new-server-seven-day-login')
    .every((entry) => entry.startDay === 1));
  const sevenLogin = entries.find((entry) => entry.id === 'new-server-seven-day-login');
  assert.equal(sevenLogin.startDay, 40);
  assert.equal(sevenLogin.durationDays, 14);
  assert.match(sevenLogin.availability, /Scheduled for server Day 40/);
  assert.match(sevenLogin.availability, /Available from server Day 40 for 14 days/);
  assert.ok(entries.filter((entry) => entry.durationDays === 7).length === 3);
  assert.match(entries[0].availability, /prelaunch characters without a saved cycle start at Day 1/);
  assert.match(entries[2].availability, /level 15/);
  assert.match(entries[3].availability, /level 15/);
  assert.equal(entries[2].rows, 20);
});

test('startup catalog reports the configured opening day before the realm launches', () => {
  const entries = startupEventEntries(roster, { 'seven-day-sign-in': 7 }, 0);
  assert.match(entries[0].availability, /Scheduled for server Day 1/);
});

test('4.2-only event catalog rows stay visible as unscheduled references', () => {
  assert.equal(roster.basis.release, 'Official Wartune 4.2.0.0 client release data');
  assert.equal(roster.basis.verifiedCatalog.hotEventPackageRows, 209);
  assert.equal(roster.basis.verifiedCatalog.seasonActivityRows, 42);
  const references = new Map(roster.clientEventReferences.map((entry) => [entry.id, entry]));
  for (const id of [
    'treasure-gachapon-4-2',
    'covenant-gifts-issue-301',
    'covenant-gifts-issue-302',
    'covenant-gifts-issue-303',
    'christmas-battle-pass-4-2',
    'super-group-buy-4-2',
  ]) assert.ok(references.has(id), `missing roster reference: ${id}`);
  assert.match(references.get('treasure-gachapon-4-2').coverage, /reward pool, odds, event window, and claim ledger remain unverified/);
  assert.match(references.get('covenant-gifts-issue-301').coverage, /does not schedule the event/);
});
