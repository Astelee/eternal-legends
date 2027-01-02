'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EVENT_ID,
  EVENT_TYPE,
  MAX_DAYS,
  SEVEN_LOGIN_START_AT_MS,
  resolveSevenLoginRewardRows,
  sevenLoginActivity,
  sevenLoginActivityStatus,
  sevenLoginSnapshot,
  claimSevenLoginPackage,
} = require('./new-server-seven-day-login');

const rows = Array.from({ length: MAX_DAYS }, (_, index) => {
  const id = index + 1;
  const day = ((id - 1) % 7) + 1;
  const phase = Math.ceil(id / 7);
  return {
    Id: id, Day: day, Phase: phase, Item: `${10000 + id},2|-100,300000`,
  };
});
const launch = Date.UTC(2026, 0, 1, 5);

test('New Server SevenLogin activity uses the native Open Server contract and release rewards', () => {
  const active = sevenLoginActivity(rows, launch, launch + 60_000);
  assert.equal(active.activeId, EVENT_ID);
  assert.equal(active.activeType, EVENT_TYPE);
  assert.equal(active.packages.length, 14);
  assert.equal(active.packages[7].packageId, '8');
  assert.equal(active.packages[7].conditions[0].conditionValue, 1);
  assert.deepEqual(active.packages[0].items[0], {
    templateId: 10001, templateType: 1, count: 2, isbind: false, length: 0, job: 0,
  });
});

test('SevenLogin activity ships in pt-BR (Diego, Jan 2 2027) so it reads in the Events panel', () => {
  const active = sevenLoginActivity(rows, SEVEN_LOGIN_START_AT_MS, SEVEN_LOGIN_START_AT_MS + 60_000);
  assert.equal(active.title, 'Login de 7 Dias do Servidor Novo');
  assert.equal(active.detail, 'Duas fases de recompensas de login de sete dias para servidores novos.');
  assert.equal(active.conditionDetail, 'Entre todos os dias para desbloquear a recompensa daquele dia.');
});

test('login phase and package status advance from phase 1 to phase 2 per character', () => {
  const account = { createdAt: launch, gameState: {} };
  const phaseOne = sevenLoginSnapshot(account, rows, launch + 6 * 86_400_000, launch);
  assert.deepEqual([phaseOne.loginDays, phaseOne.stage, phaseOne.phaseDay], [7, 1, 7]);
  assert.equal(sevenLoginActivityStatus(account, rows, launch + 6 * 86_400_000, launch).packdata[6].status, 1);
  const phaseTwo = sevenLoginSnapshot(account, rows, launch + 7 * 86_400_000, launch);
  assert.deepEqual([phaseTwo.loginDays, phaseTwo.stage, phaseTwo.phaseDay], [8, 2, 1]);
  const status = sevenLoginActivityStatus(account, rows, launch + 7 * 86_400_000, launch);
  assert.equal(status.packdata[0].status, 0);
  assert.equal(status.packdata[7].status, 1);
});

test('claims settle once, reject locked rows, and return the client awardRecord IDs', () => {
  const account = { createdAt: launch, gameState: {} };
  const grants = [];
  const grantReward = (_working, reward) => {
    grants.push(reward);
    return { ok: true, delivery: reward.itemId < 0 ? 'balance' : 'bag', reward };
  };
  const opts = { now: launch + 2 * 86_400_000, serverDayOneAtMs: launch, grantReward };
  assert.equal(claimSevenLoginPackage(account, '4', rows, opts).reason, 'login-day-locked');
  const claimed = claimSevenLoginPackage(account, '3', rows, opts);
  assert.equal(claimed.ok, true);
  assert.deepEqual(account.gameState.newServerSevenDayLogin.claimedIds, [3]);
  assert.equal(grants.length, 2);
  assert.equal(grants[1].itemId, -100);
  assert.equal(claimSevenLoginPackage(account, '3', rows, opts).reason, 'already-claimed');
  const info = sevenLoginSnapshot(account, rows, opts.now, launch);
  assert.deepEqual(info.response.awardRecord, [3]);
  assert.equal(sevenLoginActivityStatus(account, rows, opts.now, launch).packdata[2].status, 2);
});

test('event feed hides at the end of its fourteen-day realm window', () => {
  assert.equal(sevenLoginActivity(rows, launch, launch + 14 * 86_400_000), null);
});

test('the re-anchored window runs 2027-01-02 to 2027-01-16, not the realm Day 1', () => {
  assert.equal(SEVEN_LOGIN_START_AT_MS, Date.UTC(2027, 0, 2));
  const start = SEVEN_LOGIN_START_AT_MS;
  const active = sevenLoginActivity(rows, start, start + 60_000);
  assert.ok(active, 'the event is visible once the re-anchored window opens');
  assert.equal(active.beginDate, '2027-01-02 00:00:00');
  assert.equal(active.endDate, '2027-01-16 00:00:00');
  assert.equal(active.packages.length, 14);
  assert.equal(sevenLoginActivity(rows, start, start + 14 * 86_400_000), null,
    'the event hides when the fourteen days end');
  // The old realm Day 1 window (2026-11-23) is long over, so it must not
  // drive the event any more.
  assert.equal(sevenLoginActivity(rows, Date.UTC(2026, 10, 23, 8, 59, 24), start + 60_000), null);
});

test('per-character progress starts at creation or the re-anchored start, whichever is later', () => {
  const start = SEVEN_LOGIN_START_AT_MS;
  const now = start + 60_000;
  // Dex-like account created before the re-anchor (2026-12-26) starts on 2027-01-02.
  const existing = sevenLoginSnapshot({ createdAt: Date.UTC(2026, 11, 26), gameState: {} }, rows, now, start);
  assert.deepEqual([existing.loginDays, existing.stage, existing.phaseDay], [1, 1, 1]);
  assert.equal(existing.state.startTimeMs, start);
  // A brand-new account created inside the window starts at creation.
  const createdAt = start + 3 * 86_400_000;
  const fresh = sevenLoginSnapshot({ createdAt, gameState: {} }, rows, createdAt + 60_000, start);
  assert.deepEqual([fresh.loginDays, fresh.stage, fresh.phaseDay], [1, 1, 1]);
  assert.equal(fresh.state.startTimeMs, createdAt);
});

test('resolveSevenLoginRewardRows substitutes the three missing templates and nothing else', () => {
  const releaseRows = [
    { Id: 1, Day: 1, Phase: 1, Item: '2060014,5|2126010,2|-100,300000' },
    { Id: 4, Day: 4, Phase: 1, Item: '2126147,10|2126010,3|-100,600000' },
    { Id: 8, Day: 1, Phase: 2, Item: '2126148,1|2126010,2|-100,300000' },
    { Id: 2, Day: 2, Phase: 1, Item: '2120043,5|2126010,2|-100,400000' },
  ];
  const resolved = resolveSevenLoginRewardRows(releaseRows);
  assert.equal(resolved[0].Item, '2060014,5|2060014,2|-100,300000');
  assert.equal(resolved[1].Item, '2125090,10|2060014,3|-100,600000');
  assert.equal(resolved[2].Item, '2131011,1|2060014,2|-100,300000');
  assert.equal(resolved[3].Item, '2120043,5|2060014,2|-100,400000');
  // The source rows are not mutated.
  assert.equal(releaseRows[0].Item, '2060014,5|2126010,2|-100,300000');
  // Rows without a missing template come back unchanged.
  const clean = resolveSevenLoginRewardRows([{ Id: 9, Day: 2, Phase: 2, Item: '-500,200|2126010,2|-100,400000' }]);
  assert.equal(clean[0].Item, '-500,200|2060014,2|-100,400000');
});

test('a day-one claim settles with the substituted rewards instead of rolling back', () => {
  const start = SEVEN_LOGIN_START_AT_MS;
  const now = start + 2 * 86_400_000;
  const account = { createdAt: Date.UTC(2026, 11, 26), gameState: { gold: 0, inventory: [] } };
  // Only the substitute templates exist (the release has no 2126010/2126147/2126148).
  const itemTemplates = new Map([[2060014, { TemplateId: 2060014 }]]);
  const grantReward = (working, reward, templates) => {
    if (reward.itemId === -100) {
      working.gameState.gold = (working.gameState.gold || 0) + reward.count;
      return { ok: true, delivery: 'balance', reward };
    }
    if (!templates.has(reward.itemId)) return { ok: false, reason: 'item-template-missing' };
    working.gameState.inventory.push({ templateId: reward.itemId, count: reward.count });
    return { ok: true, delivery: 'bag', reward };
  };
  const rawRows = [{ Id: 1, Day: 1, Phase: 1, Item: '2060014,5|2126010,2|-100,300000' }];
  // Without the substitution the claim rolls back (the original bug).
  const raw = claimSevenLoginPackage(
    { createdAt: account.createdAt, gameState: { gold: 0, inventory: [] } },
    '1', rawRows, { itemTemplates, now, serverDayOneAtMs: start, grantReward },
  );
  assert.equal(raw.ok, false);
  assert.equal(raw.reason, 'item-template-missing');
  // With the substitution the same claim settles.
  const resolvedRows = resolveSevenLoginRewardRows(rawRows);
  const claimed = claimSevenLoginPackage(account, '1', resolvedRows,
    { itemTemplates, now, serverDayOneAtMs: start, grantReward });
  assert.equal(claimed.ok, true);
  assert.equal(account.gameState.gold, 300000);
  assert.equal(account.gameState.inventory.filter((entry) => entry.templateId === 2060014)
    .reduce((sum, entry) => sum + entry.count, 0), 7);
  assert.deepEqual(account.gameState.newServerSevenDayLogin.claimedIds, [1]);
});
