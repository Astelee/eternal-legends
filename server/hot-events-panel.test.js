'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildHotEventPanelFeed,
  formatHotEventClientDate,
  findHotEventPackage,
  hotEventPanelStatus,
  markHotEventPackageClaim,
  recordHotEventProgress,
  purchaseCount,
} = require('./hot-events-panel');
const { OFFICIAL_HOT_EVENTS, officialHotEventSourceId } = require('./official-hot-events');

const productRows = [
  { ProductId: 'paid-wish', ProductType: 8 },
  { ProductId: 'season-pass', ProductType: 8 },
];

function packageRow(activeType, issue, id, extra = {}) {
  return {
    ActiveType: activeType,
    Issue: issue,
    Id: id,
    Sort: id,
    Item: '100,1',
    ProductId: '',
    PurchaseLimit: 1,
    ...extra,
  };
}

function sampleRows() {
  return [
    packageRow(141, 1, 1),
    packageRow(141, 1, 2, { ProductId: 'paid-wish' }),
    packageRow(141, 2, 1),
    packageRow(141, 3, 1),
    packageRow(141, 4, 1),
    packageRow(150, 1, 1),
    packageRow(1001, 1, 1),
    packageRow(1001, 2, 1),
    packageRow(1001, 3, 1),
    packageRow(1001, 101, 1),
    packageRow(1001, 102, 1),
    packageRow(1001, 103, 1),
    packageRow(1002, '', 100115, {
      Item: '',
      ProductId: 'season-pass',
      PurchaseLimit: '',
    }),
    packageRow(131, '', 131001, { Item: '', ProductId: 'season-pass' }),
    packageRow(1003, 1, 100301),
    packageRow(1004, 1, 100401),
  ];
}

function parseBundledHotEventDate(value) {
  const source = escape(value);
  const format = escape('YYYY-MM-DD hh:mm:ss');
  const date = new Date(1296e6);
  format.replace(/([YMDhms])\1*/g, (token, _field, offset) => {
    const parsed = Number.parseInt(source.substr(offset, token.length), 10);
    switch (token[0]) {
      case 'Y': date.setFullYear(parsed); break;
      case 'M': date.setMonth(parsed - 1); break;
      case 'D': date.setDate(parsed); break;
      case 'h': date.setHours(parsed); break;
      case 'm': date.setMinutes(parsed); break;
      case 's': date.setSeconds(parsed); break;
      default: break;
    }
    return '';
  });
  return date;
}

test('admin catalog can inspect release groups while the client feed hides unscheduled groups', () => {
  const base = Date.UTC(2026, 10, 8, 10, 25, 0);
  const first = buildHotEventPanelFeed(sampleRows(), productRows, base, {
    seasonPassActive: true, includeUnscheduledCatalog: true,
  });
  assert.equal(first.actives.length, 15);
  assert.equal(first.actives.every((active) => active.beginDate === '' && active.endDate === ''), true);
  assert.equal(first.actives.some((active) => active.title === 'Presentes do Recrutamento de Desejos · Ciclo 1'), true);
  assert.equal(first.actives.some((active) => active.title === 'Passe de Batalha da Temporada'), true);
  assert.equal(first.actives.some((active) => active.activeId === 'local-hot-angel-guardian-gifts'), true);
  assert.equal(first.actives.some((active) => active.activeId.includes('guard-recruitment-order')), true);
  assert.equal(first.actives.some((active) => active.activeId.includes('return-battle-pass')), true);
  assert.equal(new Set(first.actives.map((active) => active.activeId)).size, 15);
  assert.equal(first.packageRowsByActiveId.has('local-hot-wish-recruitment-1'), true);
  assert.equal(first.packageRowsByActiveId.has('local-hot-wish-recruitment-2'), true);
  assert.equal(first.packageRowsByActiveId.has('local-hot-covenant-gifts-103'), true);
  assert.equal(first.packageRowsByActiveId.has('local-hot-undefined'), false);

  const clientFeed = buildHotEventPanelFeed(sampleRows(), productRows, base, { seasonPassActive: true });
  assert.equal(clientFeed.actives.length, 0,
    'catalog rows without a managed activation window are not sent to the game client');

  const currentRow = first.packageRowsByActiveId.get(first.actives[0].activeId)[0];
  const resolved = findHotEventPackage(first, first.actives[0].activeId, currentRow.Id, base);
  assert.equal(resolved.ActiveType, currentRow.ActiveType);
  const later = findHotEventPackage(first, first.actives[0].activeId, currentRow.Id,
    base + 72 * 60 * 60 * 1000);
  assert.equal(later.ActiveType, currentRow.ActiveType);
});

test('Hot Events keeps every chest in the carousel and hides claimed rewards', () => {
  const now = Date.UTC(2026, 10, 8, 10, 25, 0);
  const rows = [
    ...Array.from({ length: 14 }, (_, index) => packageRow(141, 1, index + 1)),
    packageRow(150, 1, 1),
    packageRow(1001, 1, 1),
  ];
  const feed = buildHotEventPanelFeed(rows, [], now, { includeUnscheduledCatalog: true });
  const wish = feed.packageRowsByActiveId.get('local-hot-wish-recruitment-1');
  assert.equal(wish.length, 14);
  assert.deepEqual(wish.slice(5, 7).map((row) => row.Id), [6, 7]);

  const state = {};
  let statuses = hotEventPanelStatus(state, feed, now);
  const wishStatus = statuses.find((entry) => entry.activeId === 'local-hot-wish-recruitment-1');
  assert.equal(wishStatus.packdata.length, 14);
  assert.equal(wishStatus.packdata[5].isShow, true);
  markHotEventPackageClaim(state, wish[5]);
  statuses = hotEventPanelStatus(state, feed, now);
  const claimedDaySix = statuses.find((entry) => entry.activeId === 'local-hot-wish-recruitment-1')
    .packdata.find((entry) => entry.packId === '6');
  assert.equal(claimedDaySix.status, 2);
  assert.equal(claimedDaySix.isShow, false);

  const nextActiveId = feed.actives[1].activeId;
  const nextEventStatus = statuses.find((entry) => entry.activeId === nextActiveId);
  assert.equal(nextEventStatus.packdata[0].status, 1);
  assert.equal(nextEventStatus.packdata[0].countDown, 0);
});

test('managed repeated Hot Events groups get a fresh claim allowance each occurrence', () => {
  const start = Date.UTC(2026, 10, 23, 9);
  const configured = {
    event_id: 81,
    name: 'Wish Recruitment Year 1',
    description: '',
    source_active_id: 'local-hot-wish-recruitment-1',
    starts_at: start,
    ends_at: start + 7 * 86400000 - 1,
    repeat_every_days: 70,
    repeat_count: 2,
    status: 'scheduled',
    min_grade: 0,
    max_grade: 0,
    rewards_json: '[]',
  };
  const state = {};
  const firstFeed = buildHotEventPanelFeed(sampleRows(), productRows, start, {
    calendarEvents: [configured],
  });
  const firstPackage = findHotEventPackage(firstFeed, configured.source_active_id, '1');
  assert.equal(firstPackage.CalendarCycleKey, '81:1');
  markHotEventPackageClaim(state, firstPackage);
  assert.equal(hotEventPanelStatus(state, firstFeed, 1)
    .find((entry) => entry.activeId === configured.source_active_id).packdata[0].status, 2);

  const secondStart = start + 70 * 86400000;
  const secondFeed = buildHotEventPanelFeed(sampleRows(), productRows, secondStart, {
    calendarEvents: [configured],
  });
  const secondPackage = findHotEventPackage(secondFeed, configured.source_active_id, '1');
  assert.equal(secondPackage.CalendarCycleKey, '81:2');
  assert.equal(hotEventPanelStatus(state, secondFeed, 1)
    .find((entry) => entry.activeId === configured.source_active_id).packdata[0].status, 1);

  const paidRow = findHotEventPackage(firstFeed, configured.source_active_id, '2');
  const purchaseState = { localShopPurchases: { lifetime: { '8:141:1:2:calendar:81:1': 1 } } };
  assert.equal(purchaseCount(purchaseState, paidRow), 1);
  assert.equal(purchaseCount(purchaseState, { ...paidRow, CalendarCycleKey: '81:2' }), 0);
});

test('Hot Events excludes season pass without an active season and ignores unverified empty packs', () => {
  const feed = buildHotEventPanelFeed(sampleRows(), productRows, 1_800_000_000_000,
    { includeUnscheduledCatalog: true });
  assert.equal(feed.actives.some((active) => active.activeId === 'local-hot-season-battle-pass'), false);
  assert.equal(feed.actives.length, 14);
});

test('unsupported empty release groups never become broken in-game slides even when scheduled', () => {
  const start = Date.UTC(2026, 10, 23, 9);
  const feed = buildHotEventPanelFeed(sampleRows(), productRows, start, {
    calendarEvents: [{
      event_id: 99,
      source_active_id: 'local-hot-guard-recruitment-order',
      starts_at: start,
      ends_at: start + 7 * 86400000 - 1,
      status: 'scheduled',
      rewards_json: '[]',
    }],
  });
  assert.equal(feed.actives.some((active) => active.activeId === 'local-hot-guard-recruitment-order'), false);
  assert.equal(feed.actives.every((active) => Number.isFinite(parseBundledHotEventDate(active.startTime).getTime())), true);
});

test('admin calendar entries appear only inside their saved window with the configured rewards', () => {
  const now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const calendarEvents = [
    {
      event_id: 42,
      name: 'November event',
      description: 'Configured local event',
      starts_at: now - 60_000,
      ends_at: now + 60_000,
      rewards_json: JSON.stringify([
        { type: 'item', templateId: 100001, count: 2, isBind: true },
        { type: 'gold', amount: 500 },
        { type: 'balens', amount: 25 },
        { type: 'boundBalens', amount: 10 },
        { type: 'vipExp', amount: 15 },
      ]),
      status: 'scheduled',
    },
    {
      event_id: 43,
      name: 'Future event',
      starts_at: now + 1_000,
      ends_at: now + 60_000,
      rewards_json: JSON.stringify([{ type: 'gold', amount: 1 }]),
      status: 'scheduled',
    },
    {
      event_id: 44,
      name: 'Cancelled event',
      starts_at: now - 60_000,
      ends_at: now + 60_000,
      rewards_json: JSON.stringify([{ type: 'gold', amount: 1 }]),
      status: 'cancelled',
    },
  ];
  const feed = buildHotEventPanelFeed([], [], now, { calendarEvents });
  assert.deepEqual(feed.actives.map((active) => active.activeId), ['local-calendar-42']);
  const active = feed.actives[0];
  for (const key of ['beginDate', 'endDate', 'startTime', 'stopTime']) {
    assert.match(active[key], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const timestamp = key === 'beginDate' || key === 'startTime' ? now - 60_000 : now + 60_000;
    assert.equal(parseBundledHotEventDate(active[key]).getTime(), Math.floor(timestamp / 1000) * 1000);
  }
  assert.deepEqual(feed.actives[0].packages[0].items.map((item) => item.templateId), [100001, -100, -400, -500, -5500]);
  assert.deepEqual(feed.actives[0].packages[0].items.map((item) => item.count), [2, 500, 25, 10, 15]);
  const packageRow = findHotEventPackage(feed, 'local-calendar-42', '1');
  assert.equal(packageRow.CalendarEventId, 42);
  const gameState = {};
  assert.equal(hotEventPanelStatus(gameState, feed)[0].packdata[0].isShow, true);
  markHotEventPackageClaim(gameState, packageRow);
  assert.equal(hotEventPanelStatus(gameState, feed)[0].packdata[0].isShow, false);
});

test('managed release-backed Hot Events preserve release offers and append one claimable package', () => {
  const now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const sourceActiveId = 'local-hot-wish-recruitment-1';
  const calendarEvents = [{
    event_id: 72,
    source_active_id: sourceActiveId,
    name: 'Wish week',
    description: 'Extra local claim',
    starts_at: now - 60_000,
    ends_at: now + 60_000,
    rewards_json: JSON.stringify([{ type: 'item', templateId: 100001, count: 2, isBind: true }]),
    status: 'scheduled',
  }];
  const feed = buildHotEventPanelFeed(sampleRows(), productRows, now, { calendarEvents });
  const active = feed.actives.find((entry) => entry.activeId === sourceActiveId);
  assert.ok(active);
  assert.equal(active.title, 'Wish week');
  assert.equal(active.startTime, formatHotEventClientDate(now - 60_000));
  assert.equal(active.stopTime, formatHotEventClientDate(now + 60_000));
  assert.equal(parseBundledHotEventDate(active.beginDate).getTime(), now - 60_000);
  assert.equal(parseBundledHotEventDate(active.endDate).getTime(), now + 60_000);
  assert.equal(active.packages.length, 3, 'the two release offers remain and one local package is appended');
  assert.deepEqual(active.packages[1].items.map((item) => item.templateId), [100]);
  assert.equal(active.packages[2].packageId, '1000000072');
  assert.equal(active.packages[2].items[0].templateId, 100001);

  const packageRow = findHotEventPackage(feed, sourceActiveId, '1000000072');
  assert.equal(packageRow.CalendarEventId, 72);
  assert.equal(packageRow.SourceActiveId, sourceActiveId);
  const state = {};
  const before = hotEventPanelStatus(state, feed).find((entry) => entry.activeId === sourceActiveId);
  assert.equal(before.packdata.at(-1).isShow, true);
  markHotEventPackageClaim(state, packageRow);
  const after = hotEventPanelStatus(state, feed).find((entry) => entry.activeId === sourceActiveId);
  assert.equal(after.packdata.at(-1).status, 2);
  assert.equal(after.packdata.at(-1).isShow, false);
});

test('Hot Events client feed includes every Admin-scheduled active and upcoming cycle', () => {
  const now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const calendarEvents = [
    'local-hot-wish-recruitment-2',
    'local-hot-covenant-gifts-2',
    'local-hot-covenant-gifts-102',
  ].map((source_active_id, index) => ({
    event_id: 90 + index,
    source_active_id,
    name: `Admin cycle ${index + 1}`,
    starts_at: now + (index + 1) * 60_000,
    ends_at: now + 7 * 86400000,
    rewards_json: '[]',
    status: 'scheduled',
  }));

  const feed = buildHotEventPanelFeed(sampleRows(), productRows, now, {
    calendarEvents,
    includeUpcomingScheduled: true,
  });

  assert.deepEqual(feed.actives.map((active) => active.activeId), calendarEvents.map((event) => event.source_active_id));
  assert.equal(feed.actives.every((active) => active.calendarUpcoming === true), true,
    'all future Admin windows are retained for the client date-filter patch');
});

test('Hot Events follows the active and next upcoming Admin occurrence order', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const wishFirstStart = Date.UTC(2026, 10, 23, 11, 0, 0);
  const covenantStart = Date.UTC(2026, 10, 30, 11, 0, 0);
  const wishSecondStart = Date.UTC(2026, 11, 7, 11, 0, 0);
  const customStart = Date.UTC(2026, 11, 8, 11, 0, 0);
  const sevenDays = 7 * 86400000;
  const calendarEvents = [
    { event_id: 1, source_active_id: 'local-hot-wish-recruitment-1',
      starts_at: wishFirstStart, ends_at: wishFirstStart + sevenDays - 1,
      repeat_every_days: 70, repeat_count: 2, status: 'scheduled' },
    { event_id: 2, source_active_id: 'local-hot-covenant-gifts-1',
      starts_at: covenantStart, ends_at: covenantStart + sevenDays - 1, status: 'scheduled' },
    { event_id: 3, source_active_id: 'local-hot-wish-recruitment-2',
      starts_at: wishSecondStart, ends_at: wishSecondStart + sevenDays - 1, status: 'scheduled' },
    { event_id: 4, source_active_id: '', name: 'Custom Admin event',
      starts_at: customStart, ends_at: customStart + sevenDays - 1,
      rewards_json: '[{"type":"item","templateId":100,"count":1}]', status: 'scheduled' },
  ];
  const feed = buildHotEventPanelFeed(sampleRows(), productRows, now, {
    calendarEvents, includeUpcomingScheduled: true,
  });
  assert.deepEqual(feed.actives.map((active) => active.activeId), [
    'local-hot-covenant-gifts-1',
    'local-hot-wish-recruitment-2',
    'local-calendar-4',
    'local-hot-wish-recruitment-1',
  ]);
  assert.deepEqual(feed.actives.map((active) => active.order), [1, 2, 3, 4]);
  const statuses = hotEventPanelStatus({}, feed);
  assert.equal(statuses[0].packdata[0].status, 1);
  assert.equal(statuses.slice(1).every((entry) => entry.packdata[0].status === 3), true,
    'upcoming rows stay visible in the roster but unavailable for claims');
});

test('managed release-backed Hot Events obey the saved window and stay hidden after cancellation', () => {
  const now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const sourceActiveId = 'local-hot-wish-recruitment-1';
  const future = {
    event_id: 73,
    source_active_id: sourceActiveId,
    starts_at: now + 60_000,
    ends_at: now + 120_000,
    rewards_json: JSON.stringify([{ type: 'gold', amount: 1 }]),
    status: 'scheduled',
  };
  const outsideWindow = buildHotEventPanelFeed(sampleRows(), productRows, now, { calendarEvents: [future] });
  assert.equal(outsideWindow.actives.some((active) => active.activeId === sourceActiveId), false,
    'a scheduled override keeps its release group hidden until its activation window');

  const cancelled = buildHotEventPanelFeed(sampleRows(), productRows, now, {
    calendarEvents: [{ ...future, status: 'cancelled' }],
  });
  assert.equal(cancelled.actives.some((active) => active.activeId === sourceActiveId), false,
    'cancelling the local override does not expose the unscheduled release group to game clients');
  assert.equal(cancelled.packageRowsByActiveId.has(sourceActiveId), false);
});

test('managed release groups can be scheduled without adding a second reward package', () => {
  const now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const sourceActiveId = 'local-hot-wish-recruitment-1';
  const feed = buildHotEventPanelFeed(sampleRows(), productRows, now, { calendarEvents: [{
    event_id: 74,
    source_active_id: sourceActiveId,
    name: 'Wish cycle launch window',
    starts_at: now - 60_000,
    ends_at: now + 120_000,
    rewards_json: '[]',
    status: 'scheduled',
  }] });
  const active = feed.actives.find((entry) => entry.activeId === sourceActiveId);
  assert.ok(active);
  assert.equal(active.packages.length, 2, 'both release packages remain in the native feed');
  assert.equal(feed.packageRowsByActiveId.get(sourceActiveId).length, 2);
  assert.equal(active.conditionDetail, 'Ofertas disponíveis durante esta janela agendada.');
});

test('release group schedules repeat through their saved server-day rotation', () => {
  const launchAt = Date.UTC(2026, 10, 23, 9, 0, 0);
  const sourceActiveId = 'local-hot-wish-recruitment-1';
  const schedule = {
    event_id: 76,
    source_active_id: sourceActiveId,
    starts_at: launchAt,
    ends_at: launchAt + 7 * 86400000 - 1,
    repeat_every_days: 91,
    repeat_count: 4,
    rewards_json: '[]',
    status: 'scheduled',
  };
  const outside = buildHotEventPanelFeed(sampleRows(), productRows, launchAt + 8 * 86400000,
    { calendarEvents: [schedule] });
  assert.equal(outside.actives.some((active) => active.activeId === sourceActiveId), false);
  const repeatedStart = launchAt + 91 * 86400000;
  const repeated = buildHotEventPanelFeed(sampleRows(), productRows, repeatedStart,
    { calendarEvents: [schedule] });
  const active = repeated.actives.find((entry) => entry.activeId === sourceActiveId);
  assert.ok(active);
  assert.equal(active.startTime, formatHotEventClientDate(repeatedStart));
  assert.equal(active.stopTime, formatHotEventClientDate(repeatedStart + 7 * 86400000 - 1));
  assert.equal(active.packages.length, 2, 'repeat windows keep native release rewards and purchase rules');
});

test('Hot Events package status hides higher-level release and calendar rewards', () => {
  const now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const rows = [
    packageRow(141, 1, 1, { GiftLevel: 1 }),
    packageRow(141, 1, 2, { GiftLevel: 8 }),
  ];
  const feed = buildHotEventPanelFeed(rows, productRows, now, { includeUnscheduledCatalog: true });
  const levelFour = hotEventPanelStatus({}, feed, 4)[0];
  assert.equal(levelFour.isShow, true);
  assert.equal(levelFour.packdata.find((row) => row.packId === '1').isShow, true);
  assert.equal(levelFour.packdata.find((row) => row.packId === '2').isShow, false);
  assert.equal(levelFour.packdata.find((row) => row.packId === '2').status, 1,
    'hidden packs retain the native unclaimed status value');

  const onlyHighLevel = buildHotEventPanelFeed([packageRow(141, 1, 3, { GiftLevel: 8 })], productRows, now,
    { includeUnscheduledCatalog: true });
  assert.equal(hotEventPanelStatus({}, onlyHighLevel, 4)[0].isShow, false);

  const calendarFeed = buildHotEventPanelFeed([], [], now, { calendarEvents: [{
    event_id: 75,
    name: 'Level-gated event',
    starts_at: now - 1,
    ends_at: now + 1,
    min_grade: 10,
    max_grade: 30,
    rewards_json: JSON.stringify([{ type: 'gold', amount: 5 }]),
    status: 'scheduled',
  }] });
  assert.equal(hotEventPanelStatus({}, calendarFeed, 9)[0].isShow, false);
  assert.equal(hotEventPanelStatus({}, calendarFeed, 10)[0].isShow, true);
  assert.equal(hotEventPanelStatus({}, calendarFeed, 31)[0].isShow, false);
});

test('official scheduled task events show bound rewards and cycle-scoped progress', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const reference = OFFICIAL_HOT_EVENTS.find((entry) => entry.id === 'stamina-consumption');
  const sourceActiveId = officialHotEventSourceId(reference.id);
  const feed = buildHotEventPanelFeed([], [], now, {
    officialHotEvents: [reference],
    calendarEvents: [{
      event_id: 501,
      source_active_id: sourceActiveId,
      name: reference.name,
      starts_at: now - 60_000,
      ends_at: now + 60_000,
      repeat_count: 1,
      status: 'scheduled',
      rewards_json: '[]',
    }],
  });
  const active = feed.actives.find((entry) => entry.activeId === sourceActiveId);
  const packages = feed.packageRowsByActiveId.get(sourceActiveId);
  assert.ok(active);
  assert.equal(active.activeType, 505);
  assert.deepEqual(active.packages[0].items.map((item) => item.templateId), [2126907, -100, 4020003, 208101]);
  assert.equal(active.packages[0].items.every((item) => item.isbind), true);
  assert.equal(packages.length, 3);

  let status = hotEventPanelStatus({}, feed, 80).find((entry) => entry.activeId === sourceActiveId);
  assert.equal(status.value, 0);
  assert.deepEqual(status.packdata.map((row) => row.status), [3, 3, 3]);
  assert.equal(status.packdata.every((row) => row.isShow), true,
    'incomplete official rewards remain visible while their status is 3');

  const state = {};
  assert.equal(recordHotEventProgress(state, feed, 'stamina-spent', 300), true);
  status = hotEventPanelStatus(state, feed, 80).find((entry) => entry.activeId === sourceActiveId);
  assert.equal(status.value, 300);
  assert.deepEqual(status.packdata.map((row) => row.status), [1, 1, 3]);
  assert.deepEqual(status.packdata.map((row) => row.finishValue), [300, 300, 300]);

  markHotEventPackageClaim(state, packages[0]);
  status = hotEventPanelStatus(state, feed, 80).find((entry) => entry.activeId === sourceActiveId);
  assert.equal(status.packdata[0].status, 2, 'a settled claim is retained in the cycle claim ledger');
  assert.equal(status.packdata[0].isShow, true, 'official rows stay visible and let status control the claim state');
});

test('official event exchanges display cost plus reward and use native purchase status', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const reference = OFFICIAL_HOT_EVENTS.find((entry) => entry.id === 'special-exchange-ii');
  const sourceActiveId = officialHotEventSourceId(reference.id);
  const feed = buildHotEventPanelFeed([], [], now, {
    officialHotEvents: [reference],
    calendarEvents: [{
      event_id: 502,
      source_active_id: sourceActiveId,
      name: reference.name,
      starts_at: now - 60_000,
      ends_at: now + 60_000,
      status: 'scheduled',
      rewards_json: '[]',
    }],
  });
  const active = feed.actives.find((entry) => entry.activeId === sourceActiveId);
  const row = findHotEventPackage(feed, sourceActiveId, '1');
  assert.deepEqual(active.packages[0].items.map((item) => item.templateId), [2126907, 208022]);
  assert.deepEqual(parsePackItemIds(row.Item), [208022], 'the consumed token is not included in the reward grant');
  assert.equal(row.CostItemId, 2126907);
  assert.equal(row.CostCount, 25);

  const insufficient = hotEventPanelStatus({ inventory: [{ bagType: 1, objectId: 0, templateId: 2126907, count: 24 }] }, feed)
    .find((entry) => entry.activeId === sourceActiveId).packdata[0];
  const available = hotEventPanelStatus({ inventory: [{ bagType: 1, objectId: 0, templateId: 2126907, count: 25 }] }, feed)
    .find((entry) => entry.activeId === sourceActiveId).packdata[0];
  assert.equal(insufficient.status, 3);
  assert.equal(available.status, 1);
  assert.equal(available.getCount, 2, 'the native exchange response carries the configured per-offer cap');
});

function parsePackItemIds(value) {
  return String(value || '').split('|').filter(Boolean).map((part) => Number(part.split(',')[0]));
}
