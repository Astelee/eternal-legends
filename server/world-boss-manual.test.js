'use strict';

// World Boss manual openings (admin on-demand, Diego's request,
// 2026-12-30 ~19:24 -03): the boss only opens on its fixed schedule
// (11:30–12:30 / 21:00–22:00 server time), so testing the entry flow
// outside a window was impossible without waiting for the next one. A
// manual opening must behave exactly like a scheduled one — same waiting
// place, same 5-minute server-wide attack countdown, same shared HP pool
// (its own key, so the pool starts fresh), same announcements — except
// its window is set by the admin call. The schedule is never touched:
// once the manual window ends, the next scheduled opening runs exactly
// as configured.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  WORLD_BOSS_CAMPAIGN_IDS,
  worldBossScheduleState,
  worldBossMinutesToOpen,
  worldBossAttackUnlockAtMs,
  worldBossSecondsToAttackUnlock,
  worldBossOpeningKey,
  createWorldBossAnnouncements,
  worldBossDueAnnouncements,
  createWorldBossManualOpenings,
  worldBossManualOpeningKey,
  worldBossOpenManual,
  worldBossCloseManual,
  worldBossManualOpeningFor,
  worldBossManualOpeningStatus,
  worldBossPanelState,
} = require('./world-boss');

const { brasiliaWallClockToUtcMs } = require('./game-time');

const bloodfang = {
  CampaignId: 5001,
  CampaignName_pt: 'Presa Sanguínea',
  CampaignName_en: 'Bloodfang',
  OpenTime: '11:30',
  StopTime: '12:30',
  StandardDamage: 10000,
};
const bloodfangEvening = {
  CampaignId: 5003,
  CampaignName_pt: 'Presa Sanguínea',
  CampaignName_en: 'Bloodfang',
  OpenTime: '21:00',
  StopTime: '22:00',
  StandardDamage: 10000,
};

function at(hours, minutes, seconds = 0) {
  // Brasília wall-clock on 2026-12-30 (the boss schedule is Brasília
  // time, Diego 2026-12-31).
  return new Date(brasiliaWallClockToUtcMs(2026, 12, 30, hours, minutes, seconds));
}

test('manual open: creates a window starting now, 65 minutes by default', () => {
  const openings = createWorldBossManualOpenings();
  const result = worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  assert.equal(result.ok, true);
  assert.equal(result.opening.campaignId, 5003);
  assert.equal(result.opening.source, 'manual');
  assert.equal(result.opening.openAtMs, at(22, 24).getTime());
  // Diego's correction (2026-12-30 ~23:01 -03): the window is 65 minutes
  // (5-minute wait + 60 minutes of fighting), so a 22:24 opening closes
  // at 23:29.
  assert.equal(result.opening.stopAtMs, at(23, 29).getTime());
  assert.equal(result.opening.durationMinutes, 65);
  assert.equal(worldBossManualOpeningFor(openings, 5003, at(22, 24)), result.opening);
  assert.equal(worldBossManualOpeningFor(openings, 5003, at(23, 28)), result.opening);
});

test('manual open: duration is clamped to 5–240 minutes', () => {
  const openings = createWorldBossManualOpenings();
  assert.equal(worldBossOpenManual(openings, 5001, { now: at(10, 0), durationMinutes: 1 }).opening.durationMinutes, 5);
  assert.equal(worldBossOpenManual(openings, 5001, { now: at(10, 0), durationMinutes: 999 }).opening.durationMinutes, 240);
  assert.equal(worldBossOpenManual(openings, 5001, { now: at(10, 0), durationMinutes: 30 }).opening.durationMinutes, 30);
  assert.equal(worldBossOpenManual(openings, 5001, { now: at(10, 0) }).opening.durationMinutes, 65);
});

test('manual open: only World Boss campaigns (5001/5003) can be opened', () => {
  const openings = createWorldBossManualOpenings();
  assert.deepEqual(worldBossOpenManual(openings, 5002, { now: at(22, 24) }),
    { ok: false, reason: 'not-a-world-boss-campaign' });
  assert.deepEqual(worldBossOpenManual(openings, 9999, { now: at(22, 24) }),
    { ok: false, reason: 'not-a-world-boss-campaign' });
  assert.equal(worldBossManualOpeningFor(openings, 5002, at(22, 24)), null);
  assert.deepEqual(WORLD_BOSS_CAMPAIGN_IDS, [5001, 5003]);
});

test('manual open: the boss reads as open outside its scheduled window', () => {
  const openings = createWorldBossManualOpenings();
  // 22:24 — the evening window (21:00–22:00) already ended.
  assert.equal(worldBossScheduleState(bloodfangEvening, at(22, 24)), 'after');
  assert.equal(worldBossMinutesToOpen(bloodfangEvening, at(22, 24)), -84);
  worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  const manual = worldBossManualOpeningFor(openings, 5003, at(22, 24));
  assert.ok(manual);
  assert.equal(worldBossScheduleState(bloodfangEvening, at(22, 24), manual), 'open');
  assert.equal(worldBossMinutesToOpen(bloodfangEvening, at(22, 24), manual), 0);
  // The morning boss is untouched by the evening manual opening.
  assert.equal(worldBossScheduleState(bloodfang, at(22, 24)), 'after');
  assert.equal(worldBossManualOpeningFor(openings, 5001, at(22, 24)), null);
});

test('manual open: the 5-minute attack countdown starts at the admin call', () => {
  const openings = createWorldBossManualOpenings();
  worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  const manual = worldBossManualOpeningFor(openings, 5003, at(22, 24));
  assert.equal(worldBossAttackUnlockAtMs(bloodfangEvening, at(22, 24), 300, manual),
    at(22, 29).getTime());
  assert.equal(worldBossSecondsToAttackUnlock(bloodfangEvening, at(22, 24), 300, manual), 300);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfangEvening, at(22, 28), 300, manual), 60);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfangEvening, at(22, 29), 300, manual), 0);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfangEvening, at(22, 40), 300, manual), 0);
});

test('manual open: the opening key is its own, so the pool starts fresh', () => {
  const openings = createWorldBossManualOpenings();
  worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  const manual = worldBossManualOpeningFor(openings, 5003, at(22, 24));
  const key = worldBossOpeningKey(bloodfangEvening, at(22, 24), manual);
  assert.equal(key, worldBossManualOpeningKey(5003, at(22, 24).getTime()));
  assert.notEqual(key, worldBossOpeningKey(bloodfangEvening, at(22, 24)));
  // A second manual opening later is a different opening (fresh pool).
  worldBossOpenManual(openings, 5003, { now: at(23, 30) });
  const second = worldBossManualOpeningFor(openings, 5003, at(23, 30));
  assert.notEqual(
    worldBossOpeningKey(bloodfangEvening, at(23, 30), second), key);
});

test('manual open: announcements fire opened + attack-released, once each', () => {
  const openings = createWorldBossManualOpenings();
  const milestones = createWorldBossAnnouncements();
  const campaigns = [bloodfang, bloodfangEvening];
  worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  // No 15/10/5-minute warnings for a manual opening: it is already open.
  let due = worldBossDueAnnouncements(campaigns, at(22, 24), 300, milestones, openings);
  assert.deepEqual(due.map((entry) => entry.kind), ['opened']);
  assert.match(due[0].text, /abriu/);
  assert.equal(due[0].campaignId, 5003);
  due = worldBossDueAnnouncements(campaigns, at(22, 24, 30), 300, milestones, openings);
  assert.deepEqual(due, []);
  due = worldBossDueAnnouncements(campaigns, at(22, 28), 300, milestones, openings);
  assert.deepEqual(due, []);
  due = worldBossDueAnnouncements(campaigns, at(22, 29), 300, milestones, openings);
  assert.deepEqual(due.map((entry) => entry.kind), ['attack-released']);
  assert.match(due[0].text, /foi liberado/);
  due = worldBossDueAnnouncements(campaigns, at(22, 40), 300, milestones, openings);
  assert.deepEqual(due, []);
  // A second manual opening announces again (fresh milestone set).
  worldBossOpenManual(openings, 5003, { now: at(23, 30) });
  due = worldBossDueAnnouncements(campaigns, at(23, 30), 300, milestones, openings);
  assert.deepEqual(due.map((entry) => entry.kind), ['opened']);
});

test('manual close: ends the opening early and the schedule takes over', () => {
  const openings = createWorldBossManualOpenings();
  worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  assert.equal(worldBossCloseManual(openings, 5003), true);
  assert.equal(worldBossManualOpeningFor(openings, 5003, at(22, 24)), null);
  // Without the manual opening the schedule rules again.
  assert.equal(worldBossScheduleState(bloodfangEvening, at(22, 24)), 'after');
  // Closing a boss with no manual opening reports false.
  assert.equal(worldBossCloseManual(openings, 5003), false);
  assert.equal(worldBossCloseManual(openings, 5001), false);
});

test('manual open: expires on its own and the schedule takes over', () => {
  const openings = createWorldBossManualOpenings();
  worldBossOpenManual(openings, 5003, { now: at(22, 24), durationMinutes: 30 });
  assert.ok(worldBossManualOpeningFor(openings, 5003, at(22, 53)));
  assert.equal(worldBossManualOpeningFor(openings, 5003, at(22, 54)), null);
  // Expired openings are pruned: the store is empty again.
  assert.equal(openings.size, 0);
  // The schedule is untouched by the expired opening: the next morning
  // window still reads 'before' at 10:00, 'open' at 11:30.
  assert.equal(worldBossScheduleState(bloodfangEvening, at(10, 0)), 'before');
  assert.equal(worldBossScheduleState(bloodfang, at(11, 30)), 'open');
  assert.equal(worldBossScheduleState(bloodfang, at(11, 15)), 'before');
});

test('manual open: status view carries the unlock and close instants', () => {
  const openings = createWorldBossManualOpenings();
  assert.equal(worldBossManualOpeningStatus(openings, bloodfangEvening, at(22, 24)), null);
  worldBossOpenManual(openings, 5003, { now: at(22, 24), durationMinutes: 60 });
  const status = worldBossManualOpeningStatus(openings, bloodfangEvening, at(22, 24), 300);
  assert.equal(status.campaignId, 5003);
  assert.equal(status.source, 'manual');
  assert.equal(status.openAtMs, at(22, 24).getTime());
  assert.equal(status.stopAtMs, at(23, 24).getTime());
  assert.equal(status.durationMinutes, 60);
  assert.equal(status.attackUnlockAtMs, at(22, 29).getTime());
  assert.equal(status.secondsToAttackUnlock, 300);
  assert.equal(status.secondsToClose, 3600);
  const later = worldBossManualOpeningStatus(openings, bloodfangEvening, at(22, 28), 300);
  assert.equal(later.secondsToAttackUnlock, 60);
  assert.equal(later.secondsToClose, 3360);
});

test('manual open: panel state is 0 in the wait, 3 once the attack is released, 2 when the boss is dead', () => {
  const openings = createWorldBossManualOpenings();
  worldBossOpenManual(openings, 5003, { now: at(22, 24) });
  const manual = worldBossManualOpeningFor(openings, 5003, at(22, 24));
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 24), 300, manual), 0,
    'manual opening, in the wait: the entry button shows');
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 28), 300, manual), 0);
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 29), 300, manual), 3,
    'manual opening, attack released: open, button stays while the boss lives');
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 40), 300, manual), 3);
  // Boss dead for this opening: the button disappears even inside the
  // manual window.
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 40), 300, manual, { killed: true }), 2,
    'manual opening, boss dead: no button');
  // Once the manual window ends the schedule takes over (after). The
  // default manual window is 65 minutes (22:24 → 23:29), so 23:25 is
  // still open and only 23:30 reads as after.
  assert.equal(worldBossPanelState(bloodfangEvening, at(23, 25), 300,
    worldBossManualOpeningFor(openings, 5003, at(23, 25))), 3);
  assert.equal(worldBossPanelState(bloodfangEvening, at(23, 30), 300,
    worldBossManualOpeningFor(openings, 5003, at(23, 30))), 2);
});
