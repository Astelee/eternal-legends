'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_STARTS_AT,
  DEFAULT_DURATION_DAYS,
  DEFAULT_REPEAT_EVERY_DAYS,
  DEFAULT_REPEAT_COUNT,
  defaultHotEventCalendarRows,
  defaultWindow,
} = require('./hot-events-default-schedule');
const { buildHotEventPanelFeed } = require('./hot-events-panel');
const { OFFICIAL_HOT_EVENTS, officialHotEventSourceId } = require('./official-hot-events');
const { scheduleOccurrence } = require('./realm-day-clock');

function realPackageRows() {
  const file = fs.readFileSync(
    path.join(__dirname, '..', 'res', 'release', 'config', 't_s_activitygiftpackage-cd331d8ffe.json'),
    'utf8',
  );
  return JSON.parse(file)['t_s_activitygiftpackage'];
}

test('default Hot Events schedule seeds every implemented group and event', () => {
  const rows = defaultHotEventCalendarRows();
  const ids = rows.map((row) => row.source_active_id);
  assert.equal(new Set(ids).size, ids.length, 'one row per source_active_id');
  assert.equal(rows.length, 19, '10 release groups + 9 official events');

  const window = defaultWindow();
  assert.equal(window.startsAt, DEFAULT_STARTS_AT);
  assert.equal(window.startsAt, Date.UTC(2027, 0, 1));
  assert.equal(DEFAULT_DURATION_DAYS, 30);
  assert.equal(DEFAULT_REPEAT_EVERY_DAYS, 30);
  assert.equal(DEFAULT_REPEAT_COUNT, 12);
  assert.equal(window.endsAt, window.startsAt + 30 * 24 * 60 * 60 * 1000 - 1);

  for (const row of rows) {
    assert.equal(row.starts_at, window.startsAt);
    assert.equal(row.ends_at, window.endsAt);
    assert.equal(row.repeat_every_days, 30);
    assert.equal(row.repeat_count, 12);
    assert.ok(String(row.name).length > 0);
    assert.ok(String(row.description).length > 0);
  }

  // Release groups: every Wish Recruitment and Covenant Gifts issue that has
  // package rows in the release catalog.
  for (const issue of [1, 2, 3, 4]) {
    assert.ok(ids.includes(`local-hot-wish-recruitment-${issue}`));
  }
  for (const issue of [1, 2, 3, 101, 102, 103]) {
    assert.ok(ids.includes(`local-hot-covenant-gifts-${issue}`));
  }

  // Official events with a claimable package contract.
  for (const id of ['stamina-consumption', 'solo-arena', 'defeat-riotous-sylph-elite',
    'dragon-tattoo-upgrade', 'clothing-devour', 'special-exchange-ii',
    'black-gold-quill-pen', 'recharge-gift-pack', 'light-up-wartune']) {
    assert.ok(ids.includes(officialHotEventSourceId(id)), id);
  }

  // Deliberately not seeded: Golden Tree (Diego decides the prizes),
  // Angel's Blessing (no settlement contract), Arcane Feast (own panel).
  assert.equal(ids.includes('local-hot-official-solar-divine-tree'), false);
  assert.equal(ids.includes('local-hot-official-angels-blessing'), false);
  assert.equal(ids.includes('local-hot-official-arcane-feast'), false);
  assert.equal(OFFICIAL_HOT_EVENTS.some((entry) => entry.id === 'solar-divine-tree'), false);

  // The seed window is active on deploy day and repeats monthly for a year.
  const deployDay = Date.UTC(2027, 0, 1, 12, 0, 0);
  const first = rows[0];
  assert.equal(scheduleOccurrence(first, deployDay).status, 'active');
  assert.equal(scheduleOccurrence(first, Date.UTC(2027, 1, 15, 12, 0, 0)).status, 'active');
  assert.equal(scheduleOccurrence(first, Date.UTC(2027, 11, 15, 12, 0, 0)).status, 'active');
  assert.equal(scheduleOccurrence(first, Date.UTC(2028, 0, 5, 12, 0, 0)).status, 'ended');
});

test('the default schedule makes the client Hot Events feed non-empty', () => {
  const now = Date.UTC(2027, 0, 1, 12, 0, 0);
  const calendarEvents = defaultHotEventCalendarRows().map((row, index) => ({
    event_id: 1000 + index,
    name: row.name,
    description: row.description,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    rewards_json: '[]',
    source_active_id: row.source_active_id,
    status: 'scheduled',
    repeat_every_days: row.repeat_every_days,
    repeat_count: row.repeat_count,
  }));
  const feed = buildHotEventPanelFeed(realPackageRows(), [], now, {
    calendarEvents,
    officialHotEvents: OFFICIAL_HOT_EVENTS,
    includeUpcomingScheduled: true,
  });
  assert.ok(feed.actives.length > 0, 'the client feed has events again');
  const shown = new Set(feed.actives.map((active) => active.activeId));
  for (const issue of [1, 2, 3, 4]) {
    assert.ok(shown.has(`local-hot-wish-recruitment-${issue}`), `wish ${issue}`);
  }
  for (const issue of [1, 2, 3, 101, 102, 103]) {
    assert.ok(shown.has(`local-hot-covenant-gifts-${issue}`), `covenant ${issue}`);
  }
  for (const id of ['stamina-consumption', 'solo-arena', 'defeat-riotous-sylph-elite',
    'dragon-tattoo-upgrade', 'clothing-devour', 'special-exchange-ii',
    'black-gold-quill-pen', 'recharge-gift-pack', 'light-up-wartune']) {
    assert.ok(shown.has(officialHotEventSourceId(id)), id);
  }
  // The stamina row carries its official type so the client shows task progress.
  const stamina = feed.actives.find((active) => active.activeId === officialHotEventSourceId('stamina-consumption'));
  assert.equal(stamina.activeType, 505);
  assert.equal(stamina.statusType, 505);
});

test('the default schedule and the client feed show event names in pt-BR', () => {
  const rows = defaultHotEventCalendarRows();
  const byId = new Map(rows.map((row) => [row.source_active_id, row]));
  // Release groups: Portuguese titles with "Ciclo", never the English "Cycle".
  assert.equal(byId.get('local-hot-wish-recruitment-1').name, 'Presentes do Recrutamento de Desejos · Ciclo 1');
  assert.equal(byId.get('local-hot-covenant-gifts-101').name, 'Presentes do Pacto · Ciclo 4');
  assert.equal(byId.get('local-hot-covenant-gifts-103').name, 'Presentes do Pacto · Ciclo 6');
  // Official events: Portuguese names from the references.
  assert.equal(byId.get(officialHotEventSourceId('special-exchange-ii')).name, 'Troca Especial II');
  assert.equal(byId.get(officialHotEventSourceId('stamina-consumption')).name, 'Consumo de Vigor');
  assert.equal(byId.get(officialHotEventSourceId('solo-arena')).name, 'Arena Solo · Evento Especial');
  assert.equal(byId.get(officialHotEventSourceId('defeat-riotous-sylph-elite')).name, 'Derrote a Sílfide Elite Tumultuada');
  assert.equal(byId.get(officialHotEventSourceId('light-up-wartune')).name, 'Ilumine Wartune');
  assert.equal(byId.get(officialHotEventSourceId('black-gold-quill-pen')).name, 'Pena de Ouro Negro');
  // No seeded row keeps an English display name or description.
  for (const row of rows) {
    assert.equal(/Covenant Gifts|Wish Recruitment|Cycle \d/.test(row.name), false, row.name);
    assert.equal(/Captured 4\.2 offer|Reach level 1/.test(row.description), false, row.description);
  }
  // The Special Exchange II description names the official pt-BR items.
  const exchange = byId.get(officialHotEventSourceId('special-exchange-ii'));
  assert.match(exchange.description, /Penas de Ouro Negro/);
  assert.match(exchange.description, /Varinhas Douradas/);

  // The feed built from the seeded rows shows the same pt-BR titles, and
  // the Special Exchange II detail is the pt-BR reference description.
  const now = Date.UTC(2027, 0, 1, 12, 0, 0);
  const calendarEvents = rows.map((row, index) => ({
    event_id: 1000 + index,
    name: row.name,
    description: row.description,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    rewards_json: '[]',
    source_active_id: row.source_active_id,
    status: 'scheduled',
    repeat_every_days: row.repeat_every_days,
    repeat_count: row.repeat_count,
  }));
  const feed = buildHotEventPanelFeed(realPackageRows(), [], now, {
    calendarEvents,
    officialHotEvents: OFFICIAL_HOT_EVENTS,
    includeUpcomingScheduled: true,
  });
  const titles = new Set(feed.actives.map((active) => active.title));
  assert.ok(titles.has('Presentes do Pacto · Ciclo 4'));
  assert.ok(titles.has('Troca Especial II'));
  assert.ok(titles.has('Consumo de Vigor'));
  const exchangeActive = feed.actives.find((active) => active.title === 'Troca Especial II');
  assert.match(exchangeActive.detail, /Penas de Ouro Negro/);
  assert.match(exchangeActive.detail, /Varinhas Douradas/);
});

test('the pt-BR rename map covers every seeded row with its legacy English name', () => {
  const { defaultHotEventCalendarRenameMap } = require('./hot-events-default-schedule');
  const renames = defaultHotEventCalendarRenameMap();
  const rows = defaultHotEventCalendarRows();
  assert.equal(renames.length, rows.length, 'one rename entry per seeded row');
  assert.equal(new Set(renames.map((entry) => entry.source_active_id)).size, renames.length);
  for (const entry of renames) {
    const row = rows.find((candidate) => candidate.source_active_id === entry.source_active_id);
    assert.ok(row, entry.source_active_id);
    assert.equal(entry.name, row.name);
    assert.equal(entry.description, row.description);
    assert.ok(String(entry.legacyName).length > 0);
    assert.notEqual(entry.legacyName, entry.name, 'the legacy name is the English default');
  }
  // Spot-check the legacy names the live calendar was seeded with.
  const byId = new Map(renames.map((entry) => [entry.source_active_id, entry]));
  assert.equal(byId.get('local-hot-covenant-gifts-101').legacyName, 'Covenant Gifts · Cycle 4');
  assert.equal(byId.get(officialHotEventSourceId('special-exchange-ii')).legacyName, 'Special Exchange II');
  assert.equal(byId.get(officialHotEventSourceId('stamina-consumption')).legacyName, 'Stamina Consumption');
});
