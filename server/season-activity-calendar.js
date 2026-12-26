'use strict';

function seasonTimeMs(value) {
  const text = String(value || '').trim();
  if (!text) return 0;
  const parsed = Date.parse(text.includes('T') ? text : text.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function seasonRowOpenAt(row) {
  const effective = Number(row && row.effectiveOpenTimeMs);
  return Number.isFinite(effective) && effective > 0 ? effective : seasonTimeMs(row && row.OpenTime);
}

function seasonRowCloseAt(row) {
  const effective = Number(row && row.effectiveCloseTimeMs);
  return Number.isFinite(effective) && effective > 0 ? effective : seasonTimeMs(row && row.CloseTime);
}

function projectSeasonScheduleRows(rows = [], serverDayOneAtMs = 0) {
  const sourceRows = Array.isArray(rows) ? rows : [];
  const firstSeasonStart = sourceRows
    .filter((row) => Number(row && row.Activation) === 1 && Number(row && row.Type) === 1)
    .map((row) => ({ seasonId: Number(row.SeasonId) || 0, startAt: seasonTimeMs(row.OpenTime) }))
    .filter((entry) => entry.seasonId > 0 && entry.startAt > 0)
    .sort((left, right) => left.seasonId - right.seasonId || left.startAt - right.startAt)[0];
  const dayOne = Number(serverDayOneAtMs);
  const shiftMs = firstSeasonStart && Number.isSafeInteger(dayOne) && dayOne > 0
    ? dayOne - firstSeasonStart.startAt : 0;
  return sourceRows.map((row) => {
    const openAt = seasonTimeMs(row && row.OpenTime);
    const closeAt = seasonTimeMs(row && row.CloseTime);
    return {
      ...row,
      effectiveOpenTimeMs: openAt > 0 ? openAt + shiftMs : 0,
      effectiveCloseTimeMs: closeAt > 0 ? closeAt + shiftMs : 0,
    };
  });
}

function seasonRowStatus(row, now = Date.now()) {
  if (!row || Number(row.Activation) !== 1) return 0;
  const open = seasonRowOpenAt(row);
  const close = seasonRowCloseAt(row);
  if (!open || !close) return 0;
  if (now < open) return 0;
  if (now > close) return 2;
  return 1;
}

function chooseSeasonScheduleRow(rows, now = Date.now()) {
  const configured = (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row && row.Activation) === 1)
    .map((row) => ({ row, open: seasonRowOpenAt(row), close: seasonRowCloseAt(row) }))
    .filter((entry) => entry.open > 0 && entry.close >= entry.open);
  const active = configured.filter((entry) => now >= entry.open && now <= entry.close)
    .sort((a, b) => b.open - a.open);
  if (active.length) return active[0].row;
  const upcoming = configured.filter((entry) => entry.open > now).sort((a, b) => a.open - b.open);
  if (upcoming.length) return upcoming[0].row;
  const expired = configured.filter((entry) => entry.close < now).sort((a, b) => b.close - a.close);
  return expired.length ? expired[0].row : null;
}

function seasonActivitySnapshot(rows = [], now = Date.now(), serverDayOneAtMs = 0) {
  const scheduleRows = projectSeasonScheduleRows(rows, serverDayOneAtMs);
  const mainRows = scheduleRows.filter((row) => Number(row.Type) === 1);
  const main = chooseSeasonScheduleRow(mainRows, now);
  if (!main) return { seasonId: 0, states: [], shop: null };
  const seasonId = Math.max(0, Math.floor(Number(main.SeasonId) || 0));
  const seasonRows = scheduleRows.filter((row) => Number(row.SeasonId) === seasonId);
  const byType = new Map();
  for (const row of seasonRows) {
    const type = Math.floor(Number(row.Type) || 0);
    if (!type) continue;
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(row);
  }
  const states = [];
  for (const [type, candidates] of byType) {
    const row = type === 1 ? main : chooseSeasonScheduleRow(candidates, now);
    if (row) states.push({
      type,
      template: Math.max(0, Math.floor(Number(row.TemplateId) || 0)),
      status: seasonRowStatus(row, now),
      row,
    });
  }
  states.sort((a, b) => (a.type === 1 ? -1 : b.type === 1 ? 1 : a.type - b.type));
  const shop = states.find((entry) => entry.type === 5) || null;
  return { seasonId, states, shop };
}

function formatSeasonDateTime(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  const pad = (part) => String(part).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

module.exports = {
  chooseSeasonScheduleRow,
  formatSeasonDateTime,
  projectSeasonScheduleRows,
  seasonActivitySnapshot,
  seasonRowCloseAt,
  seasonRowOpenAt,
  seasonRowStatus,
  seasonTimeMs,
};
