'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  WORLD_BOSS_CAMPAIGN_IDS,
  WORLD_BOSS_WINDOW_MINUTES,
  parseWorldBossTime,
  worldBossStopAtMs,
  worldBossScheduleState,
  worldBossMinutesToOpen,
  worldBossAttackUnlockAtMs,
  worldBossSecondsToAttackUnlock,
  worldBossOpeningKey,
  formatWorldBossMinutes,
  worldBossAnnouncementText,
  createWorldBossAnnouncements,
  worldBossDueAnnouncements,
  createWorldBossPoolStore,
  worldBossPoolFor,
  worldBossApplyDamage,
  worldBossDamageByUser,
  worldBossRankForUser,
  worldBossGoldForDamage,
  worldBossLastHitTitleId,
  worldBossLastHitTitleRow,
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
  // Brasília wall-clock on 2026-12-30. The boss schedule (11:30 / 21:00)
  // is Brasília time (Diego, 2026-12-31), so the test instants are built
  // as Brasília wall-clocks, not server-local (UTC) times.
  return new Date(brasiliaWallClockToUtcMs(2026, 12, 30, hours, minutes, seconds));
}

test('world boss schedule: before / open / after on the server clock', () => {
  assert.equal(worldBossScheduleState(bloodfang, at(11, 29)), 'before');
  assert.equal(worldBossScheduleState(bloodfang, at(11, 30)), 'open');
  // Diego's correction (2026-12-30 ~23:01 -03): the window is 65 minutes
  // (5-minute wait + 60 minutes of fighting), so it closes at 12:35, not
  // at the config StopTime 12:30 (the old 60-minute end).
  assert.equal(worldBossScheduleState(bloodfang, at(12, 30)), 'open');
  assert.equal(worldBossScheduleState(bloodfang, at(12, 35)), 'open');
  assert.equal(worldBossScheduleState(bloodfang, at(12, 36)), 'after');
  assert.equal(worldBossScheduleState(bloodfangEvening, at(11, 30)), 'before');
  assert.equal(worldBossScheduleState(bloodfangEvening, at(21, 30)), 'open');
  assert.equal(worldBossScheduleState({ CampaignId: 5002 }, at(11, 30)), 'after');
  assert.equal(parseWorldBossTime('11:30'), 690);
  assert.equal(parseWorldBossTime('9:05'), 545);
  assert.equal(parseWorldBossTime(''), null);
  assert.equal(parseWorldBossTime('25:00'), null);
});

test('world boss window: 65 minutes total — "Restante" starts at 1:05:00, attack releases at 1:00:00 remaining', () => {
  assert.equal(WORLD_BOSS_WINDOW_MINUTES, 65);
  // The window closes 65 minutes after the opening, not at StopTime.
  assert.equal(worldBossStopAtMs(bloodfang, at(11, 30)), at(12, 35).getTime());
  assert.equal(worldBossStopAtMs(bloodfangEvening, at(21, 0)), at(22, 5).getTime());
  // Panel state: 0 while the 5-minute wait runs (11:30–11:35), 3 once the
  // attack is released and the boss is alive (11:35–12:35), 2 after the
  // window ends (12:36) or when the boss is dead.
  assert.equal(worldBossPanelState(bloodfang, at(11, 32), 300), 0);
  assert.equal(worldBossPanelState(bloodfang, at(11, 35), 300), 3);
  assert.equal(worldBossPanelState(bloodfang, at(12, 34), 300), 3);
  assert.equal(worldBossPanelState(bloodfang, at(12, 36), 300), 2);
  assert.equal(worldBossPanelState(bloodfang, at(12, 34), 300, null, { killed: true }), 2);
  assert.equal(worldBossPanelState(bloodfang, at(11, 20), 300), 1);
});

test('world boss countdown: 5 minutes after the opening, server-wide', () => {
  // Opens 11:30, attack releases 11:35 — the same instant for everyone,
  // whether they are already inside or not.
  assert.equal(worldBossSecondsToAttackUnlock(bloodfang, at(11, 30), 300), 300);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfang, at(11, 33), 300), 120);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfang, at(11, 35), 300), 0);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfang, at(11, 40), 300), 0);
  assert.equal(worldBossSecondsToAttackUnlock(bloodfang, at(12, 20), 300), 0);
  // Late entry (after the 5 minutes) releases immediately.
  assert.equal(worldBossSecondsToAttackUnlock(bloodfang, at(12, 29), 300), 0);
  assert.equal(worldBossAttackUnlockAtMs(bloodfang, at(11, 30), 300),
    at(11, 35).getTime());
  assert.equal(worldBossMinutesToOpen(bloodfang, at(11, 15)), 15);
  assert.equal(worldBossMinutesToOpen(bloodfang, at(11, 20)), 10);
  assert.equal(worldBossMinutesToOpen(bloodfang, at(11, 25)), 5);
  assert.equal(formatWorldBossMinutes(300), '5 minutos');
  assert.equal(formatWorldBossMinutes(120), '2 minutos');
  assert.equal(formatWorldBossMinutes(45), '45 segundos');
  assert.equal(formatWorldBossMinutes(0), '0 segundos');
});

test('world boss announcements fire once per opening at 15/10/5, opened and released', () => {
  const milestones = createWorldBossAnnouncements();
  const campaigns = [bloodfang, bloodfangEvening];
  // 15 minutes before: only the 15-minute warning.
  let due = worldBossDueAnnouncements(campaigns, at(11, 15), 300, milestones);
  assert.deepEqual(due.map((entry) => entry.kind), ['opens-in-15']);
  assert.match(due[0].text, /abre em 15 minutos/);
  assert.match(due[0].text, /Presa Sanguínea/);
  // Same instant again: nothing (already fired for this opening).
  due = worldBossDueAnnouncements(campaigns, at(11, 15, 30), 300, milestones);
  assert.deepEqual(due, []);
  // 10 and 5 minutes before.
  due = worldBossDueAnnouncements(campaigns, at(11, 20), 300, milestones);
  assert.deepEqual(due.map((entry) => entry.kind), ['opens-in-10']);
  due = worldBossDueAnnouncements(campaigns, at(11, 25), 300, milestones);
  assert.deepEqual(due.map((entry) => entry.kind), ['opens-in-5']);
  // Opening: the "abriu" warning, then the attack-release at 11:35.
  due = worldBossDueAnnouncements(campaigns, at(11, 30), 300, milestones);
  assert.deepEqual(due.map((entry) => entry.kind), ['opened']);
  assert.match(due[0].text, /abriu/);
  assert.match(due[0].text, /5 minutos/);
  due = worldBossDueAnnouncements(campaigns, at(11, 34), 300, milestones);
  assert.deepEqual(due, []);
  due = worldBossDueAnnouncements(campaigns, at(11, 35), 300, milestones);
  assert.deepEqual(due.map((entry) => entry.kind), ['attack-released']);
  assert.match(due[0].text, /foi liberado/);
  // Nothing more for this opening.
  due = worldBossDueAnnouncements(campaigns, at(11, 40), 300, milestones);
  assert.deepEqual(due, []);
  // A new day is a new opening: the 15-minute warning fires again.
  due = worldBossDueAnnouncements(campaigns,
    new Date(brasiliaWallClockToUtcMs(2026, 12, 31, 11, 15)), 300, milestones);
  assert.deepEqual(due.map((entry) => entry.kind), ['opens-in-15']);
  // Unscheduled campaigns never announce.
  due = worldBossDueAnnouncements(
    [{ CampaignId: 5002, OpenTime: '11:30', StopTime: '12:30' }],
    at(11, 15), 300, createWorldBossAnnouncements());
  assert.deepEqual(due, []);
});

test('world boss opening keys separate one opening from the next', () => {
  assert.equal(worldBossOpeningKey(bloodfang, at(11, 15)), '5001:2026-12-30');
  assert.equal(worldBossOpeningKey(bloodfang, at(12, 15)), '5001:2026-12-30');
  // 12:31 is still inside the 65-minute window (closes 12:35), so it is
  // still today's opening; only after 12:35 does the key roll to tomorrow.
  assert.equal(worldBossOpeningKey(bloodfang, at(12, 31)), '5001:2026-12-30');
  assert.equal(worldBossOpeningKey(bloodfang, at(12, 36)), '5001:2026-12-31');
  assert.equal(worldBossOpeningKey(bloodfang, at(23, 0)), '5001:2026-12-31');
});

test('world boss gold per damage: 1 gold per 100 damage', () => {
  assert.equal(worldBossGoldForDamage(0, 10000), 0);
  assert.equal(worldBossGoldForDamage(9999, 10000), 0);
  assert.equal(worldBossGoldForDamage(10000, 10000), 100);
  assert.equal(worldBossGoldForDamage(18000000, 10000), 180000);
  // A full 18M-damage kill earns ~180,000 gold from damage alone; the
  // 5,000,000 is the separate last-hit bonus.
  assert.equal(worldBossGoldForDamage(456789, 10000), 4500);
  assert.equal(worldBossGoldForDamage(10000, 0), 100);
});

test('world boss shared pool: damage accumulates, last hit kills it once', () => {
  const store = createWorldBossPoolStore();
  const pool = worldBossPoolFor(store, 5001, '5001:2026-12-30', 18000000);
  assert.equal(pool.totalHp, 18000000);
  assert.equal(pool.curHp, 18000000);
  // Same opening, same pool — the total is not reset by a second fight.
  assert.equal(worldBossPoolFor(store, 5001, '5001:2026-12-30', 18000000), pool);
  // A defeat still deals its damage to the pool.
  let applied = worldBossApplyDamage(pool, 23, 5000000);
  assert.deepEqual(applied, { damage: 5000000, poolHp: 13000000, killed: false, isLastHit: false });
  assert.equal(worldBossDamageByUser(pool, 23), 5000000);
  assert.equal(worldBossRankForUser(pool, 23), 1);
  applied = worldBossApplyDamage(pool, 24, 12000000);
  assert.equal(applied.killed, false);
  assert.equal(applied.poolHp, 1000000);
  assert.equal(worldBossRankForUser(pool, 24), 1);
  assert.equal(worldBossRankForUser(pool, 23), 2);
  // The fight that brings the pool to 0 lands the last hit.
  applied = worldBossApplyDamage(pool, 23, 3000000);
  assert.deepEqual(applied, { damage: 3000000, poolHp: 0, killed: true, isLastHit: true });
  assert.equal(pool.killerUserId, 23);
  assert.equal(worldBossDamageByUser(pool, 23), 8000000);
  // Later damage changes nothing — the boss is already dead.
  applied = worldBossApplyDamage(pool, 24, 1000000);
  assert.deepEqual(applied, { damage: 1000000, poolHp: 0, killed: true, isLastHit: false });
  assert.equal(pool.killerUserId, 23);
  // A different opening is a different pool.
  const next = worldBossPoolFor(store, 5001, '5001:2026-12-31', 18000000);
  assert.notEqual(next, pool);
  assert.equal(next.curHp, 18000000);
  assert.equal(next.killed, false);
});

test('world boss last-hit title comes from the most specific t_s_appell row', () => {
  const rows = [
    { TemplateId: 32, CondtionType: 11, Para: [5001], Title_pt: 'Caçador de Lobos' },
    { TemplateId: 43, CondtionType: 11, Para: [5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008], Title_pt: 'Assassino do Chefão Mundial' },
    { TemplateId: 1002, CondtionType: 11, Para: [5002, 5004], Title_pt: 'Salvador do Caos' },
  ];
  assert.equal(worldBossLastHitTitleId(5001, rows), 32);
  assert.equal(worldBossLastHitTitleRow(5001, rows).Title_pt, 'Caçador de Lobos');
  assert.equal(worldBossLastHitTitleId(5003, rows), 43);
  assert.equal(worldBossLastHitTitleRow(5003, rows).Title_pt, 'Assassino do Chefão Mundial');
  assert.equal(worldBossLastHitTitleId(5002, rows), 1002);
  assert.equal(worldBossLastHitTitleId(5005, rows), 43);
  assert.equal(worldBossLastHitTitleId(9999, rows), null);
  assert.equal(worldBossLastHitTitleId(5001, []), null);
});

test('world boss announcement texts are in pt-BR and name the boss', () => {
  assert.match(worldBossAnnouncementText('opens-in-15', bloodfang), /15 minutos/);
  assert.match(worldBossAnnouncementText('opened', bloodfang), /abriu/);
  assert.match(worldBossAnnouncementText('attack-released', bloodfang), /liberado/);
  const killed = worldBossAnnouncementText('killed', bloodfang, { killerName: 'Dex', titleName: 'Caçador de Lobos' });
  assert.match(killed, /Dex deu o golpe fatal no Presa Sanguínea/);
  assert.match(killed, /Caçador de Lobos/);
  assert.equal(WORLD_BOSS_CAMPAIGN_IDS.length, 2);
});

test('world boss panel state: 1 before, 0 in the wait, 3 once the attack is released, 2 after or when the boss is dead (Diego 2026-12-30)', () => {
  // Morning window 11:30–12:35 (65 minutes), attack released at 11:35 (5-minute wait).
  assert.equal(worldBossPanelState(bloodfang, at(11, 29)), 1, 'before the window');
  assert.equal(worldBossPanelState(bloodfang, at(11, 30)), 0, 'opens: in the wait');
  assert.equal(worldBossPanelState(bloodfang, at(11, 34)), 0, 'one minute before the release');
  assert.equal(worldBossPanelState(bloodfang, at(11, 35)), 3, 'released: open, button shows while the boss lives');
  assert.equal(worldBossPanelState(bloodfang, at(12, 0)), 3, 'mid-window, released, boss alive');
  assert.equal(worldBossPanelState(bloodfang, at(12, 30)), 3, 'old StopTime, still open in the 65-minute window');
  assert.equal(worldBossPanelState(bloodfang, at(12, 35)), 3, 'last minute of the window, boss alive');
  assert.equal(worldBossPanelState(bloodfang, at(12, 36)), 2, 'after the window');
  // Evening window 21:00–22:05, attack released at 21:05.
  assert.equal(worldBossPanelState(bloodfangEvening, at(20, 59)), 1);
  assert.equal(worldBossPanelState(bloodfangEvening, at(21, 4)), 0);
  assert.equal(worldBossPanelState(bloodfangEvening, at(21, 5)), 3);
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 5)), 3);
  assert.equal(worldBossPanelState(bloodfangEvening, at(22, 6)), 2);
  // A campaign with no schedule reads as after.
  assert.equal(worldBossPanelState({ CampaignId: 5002 }, at(11, 30)), 2);
  // Boss dead for this opening: the button disappears (state 2) even
  // inside the window — in the wait and after the release alike — and a
  // pool that is not killed changes nothing.
  const killedPool = { killed: true };
  assert.equal(worldBossPanelState(bloodfang, at(11, 32), 300, null, killedPool), 2,
    'boss dead during the wait: no button');
  assert.equal(worldBossPanelState(bloodfang, at(12, 0), 300, null, killedPool), 2,
    'boss dead after the release: no button');
  assert.equal(worldBossPanelState(bloodfang, at(12, 0), 300, null, { killed: false }), 3,
    'boss alive: state 3 stands');
});
