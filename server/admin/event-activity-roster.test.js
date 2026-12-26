'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildClientEventInventory } = require('./event-activity-roster');

test('event discovery inventory includes implemented, partial, and undispatched client routes', () => {
  const inventory = buildClientEventInventory();
  assert.equal(inventory.operations.length, inventory.totals.clientOperationRoutes);
  assert.equal(inventory.assetFamilies.length, inventory.totals.clientAssetFamilies);
  assert.equal(inventory.operations.find((entry) => entry.routeId === '8682').status, 'implemented');
  assert.equal(inventory.totals.multiplexedEventRoutes, 41);
  assert.equal(inventory.totals.nativeEventRoutes, 4);
  assert.equal(inventory.totals.locallyImplementedRoutes, 1);
  assert.equal(inventory.operations.find((entry) => entry.routeId === 141).status, 'partial');
  assert.equal(inventory.operations.find((entry) => entry.routeId === 129).status, 'unavailable');
  assert.match(inventory.operations.find((entry) => entry.routeId === 129).coverage, /no active sender/);
  assert.equal(inventory.totals.partiallyImplementedRoutes, 4);
  assert.equal(inventory.operations.find((entry) => entry.routeId === '8604').status, 'empty');
  assert.equal(inventory.assetFamilies.some((entry) => entry.name === 'Solar Divine Tree / Blazing Sun Tree'), true);
  assert.match(inventory.operations.find((entry) => entry.routeId === 141).coverage, /ops 5–10 remain safe fallbacks/);
  assert.equal(inventory.operations.find((entry) => entry.routeId === 131).status, 'fallback');
  assert.equal(inventory.operations.find((entry) => entry.routeId === 133).status, 'fallback');
  assert.equal(inventory.operations.find((entry) => entry.routeId === 151).status, 'empty');
  assert.match(inventory.operations.find((entry) => entry.routeId === 151).coverage, /native Star-Moon request\/state family/);
  assert.match(inventory.operations.find((entry) => entry.routeId === 147).coverage, /9079/);
  for (const routeId of [135, 136, 137, 138, 139, 140]) {
    assert.equal(inventory.operations.find((entry) => entry.routeId === routeId).status, 'fallback');
  }
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Synodic Month / Water Music').releaseCoverage, /typed safe fallbacks/);
  assert.equal(inventory.assetFamilies.some((entry) => entry.name === 'Carnival'), true);
  assert.equal(inventory.assetFamilies.some((entry) => entry.name === 'Colorful Wonderland'), true);
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Colorful Wonderland').releaseCoverage, /t_s_crisiscollect: 37/);
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Plane Crisis').releaseCoverage, /t_s_crisismap: 85/);
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Daily Recharge').releaseCoverage, /days 1–14/);
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Active Countdown').releaseCoverage, /server-pushed start\/end/);
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Season Activity').releaseCoverage, /42 dated release rows across Seasons 1–3 in official 4\.2/);
  assert.match(inventory.assetFamilies.find((entry) => entry.name === 'Funny / Hot Events').releaseCoverage, /209 official 4\.2 release package rows/);
  assert.equal(inventory.totals.historicalCalendarNames, 227);
  assert.equal(inventory.totals.datedEventReferences, 85);
  assert.equal(inventory.calendarHistory.events.find((entry) => entry.name === '7-Day Logins').occurrencesSince2024_03_07, 61);
  assert.equal(inventory.calendarHistory.events.find((entry) => entry.name === 'Wish Recruitment').status, 'historical-reference-only');
  const starMoon = inventory.calendarHistory.events.find((entry) => entry.name === 'Star-Moon Ruin');
  assert.ok(starMoon.observedStarts.includes('2026-02-12'));
  assert.ok(starMoon.observedStarts.includes('2026-03-12'));
  assert.match(inventory.calendarHistory.activationPolicy, /do not activate or schedule/);
  assert.ok(inventory.uiPackages.some((entry) => entry.name === 'WishRecruit' && entry.assetFiles >= 15));
  assert.ok(inventory.uiPackages.some((entry) => entry.name === 'Wonderland' && entry.assetFiles >= 40));
  assert.ok(inventory.uiPackages.some((entry) => entry.name === 'GoldenRoad'));
  assert.ok(inventory.uiPackages.some((entry) => entry.name === 'GuardExpeditionary'));
  assert.equal(inventory.totals.clientUiPackages, inventory.uiPackages.length);
});
