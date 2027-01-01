'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {
  HOT_EVENTS_REFRESH,
  HOT_EVENTS_SELECT,
  HOT_EVENTS_ROSTER_REFRESH,
  patchHotEventsTabRefreshBundle,
} = require('./hot-events-tab-client-patch');

test('Hot Events tab guard leaves the served bundle parseable and is idempotent', () => {
  // The preview-time patch needs the real bundle's Hot Events panel markers
  // (class het / class det) around the panel code; the synthetic bundle
  // carries them so the full pipeline runs, as it does on the served bundle.
  const original = `class het extends oet{setTimeText(){this.timeTxt.text=B.Instance.GetTranslation("funny.FunnyRightView.active.timeText",mo.getMonthDayString(this._infoData.startTime),mo.getMonthDayString(this._infoData.endTime)),this.setRemainTime()}} class HotEvents { refresh(){${HOT_EVENTS_REFRESH}} ${HOT_EVENTS_SELECT} ${HOT_EVENTS_ROSTER_REFRESH}for(let i=0;i<i.actives.length;i++){const row=i.actives[i];if(!e.has(row.activeId)){e.set(row.activeId,row);t.push(row)}} } } class det extends fgui.GComponent{}`;
  const patched = patchHotEventsTabRefreshBundle(original);

  assert.notEqual(patched, original, 'the source bundle receives the Hot Events guard');
  assert.equal(patched.includes('local-hot-official-'), true,
    'the official-event preview-time patch hides the time text for official rows');
  assert.doesNotThrow(() => new vm.Script(patched), 'the patched client bundle parses as JavaScript');
  assert.equal(patchHotEventsTabRefreshBundle(patched), patched,
    'a request that is already patched does not apply the replacement again');
});

test('Hot Events roster feed replaces stale rows even when realm data stamps are not increasing', () => {
  const original = `class het extends oet{setTimeText(){this.timeTxt.text=B.Instance.GetTranslation("funny.FunnyRightView.active.timeText",mo.getMonthDayString(this._infoData.startTime),mo.getMonthDayString(this._infoData.endTime)),this.setRemainTime()}} class HotEvents { refresh(){${HOT_EVENTS_REFRESH}} ${HOT_EVENTS_SELECT} ${HOT_EVENTS_ROSTER_REFRESH}for(let i=0;i<a.length;i++){const row=a[i];if(!e.has(row.activeId)){e.set(row.activeId,row);t.push(row)}} } } class det extends fgui.GComponent{}`;
  const patched = patchHotEventsTabRefreshBundle(original);
  const { HotEvents } = vm.runInNewContext(`${patched};({HotEvents})`, {
    oet: class {},
    fgui: { GComponent: class {} },
  });
  const manager = new HotEvents();
  const disposed = [];
  const stale = { activeId: 'old-realm-cycle', dispose() { disposed.push(this.activeId); } };
  const roster = [stale];
  const rosterById = new Map([[stale.activeId, stale]]);
  const active = [{ activeId: 'current-realm-cycle' }];

  manager.readFunnyData(roster, rosterById, { actives: active }, 0, 0);

  assert.deepEqual(disposed, ['old-realm-cycle']);
  assert.deepEqual(roster.map((row) => row.activeId), ['current-realm-cycle']);
  assert.deepEqual([...rosterById.keys()], ['current-realm-cycle']);

  const otherMode = [{ activeId: 'open-server-entry' }];
  const otherModeById = new Map([[otherMode[0].activeId, otherMode[0]]]);
  manager.readFunnyData(otherMode, otherModeById, { actives: [{ activeId: 'new-open-server-entry' }] }, 2, 0);
  assert.deepEqual(otherMode.map((row) => row.activeId), ['open-server-entry', 'new-open-server-entry']);
});
