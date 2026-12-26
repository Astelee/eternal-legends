'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  projectSeasonScheduleRows,
  seasonActivitySnapshot,
  seasonTimeMs,
} = require('./season-activity-calendar');

const rows = [
  { SeasonId: 1, Type: 1, Activation: 1, TemplateId: 1,
    OpenTime: '2026-06-23 05:00:00', CloseTime: '2026-09-20 23:59:59' },
  { SeasonId: 1, Type: 3, Activation: 1, TemplateId: 5, LinkId: 1,
    OpenTime: '2026-06-23 05:00:00', CloseTime: '2026-07-21 23:59:59' },
  { SeasonId: 1, Type: 3, Activation: 1, TemplateId: 8, LinkId: 2,
    OpenTime: '2026-07-23 05:00:00', CloseTime: '2026-08-20 23:59:59' },
  { SeasonId: 2, Type: 1, Activation: 1, TemplateId: 101,
    OpenTime: '2026-09-29 12:00:00', CloseTime: '2026-12-27 23:59:59' },
  { SeasonId: 2, Type: 3, Activation: 1, TemplateId: 105, LinkId: 101,
    OpenTime: '2026-09-29 12:00:00', CloseTime: '2026-10-27 23:59:59' },
];

test('new realm Day 1 rebases release season windows without changing their relative schedule', () => {
  const dayOneAt = Date.UTC(2026, 10, 23, 8, 59, 24);
  const snapshot = seasonActivitySnapshot(rows, dayOneAt + 60_000, dayOneAt);
  assert.equal(snapshot.seasonId, 1);
  assert.equal(snapshot.states.find((entry) => entry.type === 1).status, 1);
  assert.equal(snapshot.states.find((entry) => entry.type === 3).template, 5);
  assert.equal(snapshot.states.find((entry) => entry.type === 3).row.LinkId, 1);

  const projected = projectSeasonScheduleRows(rows, dayOneAt);
  const originalSeasonGap = seasonTimeMs(rows[3].OpenTime) - seasonTimeMs(rows[0].OpenTime);
  assert.equal(projected[0].effectiveOpenTimeMs, dayOneAt);
  assert.equal(projected[3].effectiveOpenTimeMs - projected[0].effectiveOpenTimeMs, originalSeasonGap);
  assert.equal(snapshot.states.some((entry) => entry.row.SeasonId === 2), false);
});

test('next release season becomes current only after the rebased vanilla window', () => {
  const dayOneAt = Date.UTC(2026, 10, 23, 8, 59, 24);
  const projected = projectSeasonScheduleRows(rows, dayOneAt);
  const seasonTwoStart = projected.find((row) => row.SeasonId === 2 && row.Type === 1).effectiveOpenTimeMs;
  const before = seasonActivitySnapshot(rows, seasonTwoStart - 1, dayOneAt);
  const after = seasonActivitySnapshot(rows, seasonTwoStart, dayOneAt);
  assert.equal(before.states.find((entry) => entry.type === 1).status, 0,
    'the release gap between seasons remains inactive');
  assert.equal(after.seasonId, 2);
  assert.equal(after.states.find((entry) => entry.type === 1).status, 1);
});

test('bundled season release starts in Season 1 on the configured realm Day 1', () => {
  const map = require('./data/release-config-map-4.1.12.json');
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const mapped = map['res/release/config/t_s_season.json'];
  const rows = JSON.parse(fs.readFileSync(path.join(__dirname, '..', mapped), 'utf8')).t_s_season;
  const dayOneAt = Date.UTC(2026, 10, 23, 8, 59, 24);
  const snapshot = seasonActivitySnapshot(rows, dayOneAt + 60_000, dayOneAt);
  const pass = snapshot.states.find((entry) => entry.type === 3);
  assert.equal(snapshot.seasonId, 1);
  assert.equal(snapshot.states.find((entry) => entry.type === 1).status, 1);
  assert.equal(pass.row.LinkId, 1);
  assert.equal(snapshot.states.some((entry) => entry.row.SeasonId === 2), false);
});
