'use strict';

// Retry a stalled login-init-data batch ("Preparando dados 0%")
// (server/login-init-data-stall-retry-client-patch.js).
//
// Diego, 2 Jan 2027: the game froze intermittently at "Preparando dados
// 0%" on his 4–60 KB/s mobile connection, in the APK and the browser.
// The startup loader (EY, step 2) sends ONE WebSocket request,
// C_LONIG_LOAD_REQ (8224, castle=true), and waits for 10 responses
// counted by the yY batch object. The batch has NO timeout: if zero
// responses arrive, the callback never fires and the screen stays at
// "Preparando dados 0%" forever. U1.send silently drops the request
// when the socket is not connected, and the reconnect never re-sends
// it; the server also only answered the first castle request per
// session (fixed server-side in the 8224 handler).
//
// Besides the string-level checks (the patch is present, idempotent,
// the bootstrap is valid JS), this file runs the patched losyBackCall
// for real against a fake yY instance + fake U1 + fake timers. That is
// how the reported defect is reproduced — the old batch never retried
// a stalled request — and how the watchdog retry is verified.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchLoginInitDataStallRetryClientBundle,
  LOGIN_INIT_DATA_LOSY_BACK_CALL,
  LOGIN_INIT_DATA_WATCHDOG_METHOD,
} = require('./login-init-data-stall-retry-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

// ---- fake timers (virtual time; the patch uses Date.now + setInterval) ----
function makeFakeTimers() {
  let now = 0;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => now,
    setInterval: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, every: ms, next: now + ms });
      return id;
    },
    clearInterval: (id) => { timers.delete(id); },
    advance: (ms) => {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) {
          if (t.next <= end && (!next || t.next < next[1].next)) next = [id, t];
        }
        if (!next) break;
        now = next[1].next;
        next[1].next += next[1].every;
        next[1].fn();
      }
      now = end;
    },
    pendingCount: () => timers.size,
  };
}

// Build a runnable fake yY instance from the patched method text: the
// patch output is two class methods (losyBackCall + __elInitWatchdog),
// so wrap them in a class with a counting request() and the fields the
// real batch carries (_current, _callBack).
function makeFakeBatch({ connected }) {
  const patched = patchLoginInitDataStallRetryClientBundle(LOGIN_INIT_DATA_LOSY_BACK_CALL);
  const timers = makeFakeTimers();
  const u1 = { Instance: { isConnected: () => connected.value } };
  // losyBackCall uses (new Date).getTime() and the watchdog uses
  // Date.now(): the fake Date must be a real constructor with a virtual
  // static now().
  class FakeDate extends Date {
    static now() { return timers.now(); }
  }
  const sandbox = {
    igt: { info() {} },
    U1: u1,
    Date: FakeDate,
    setInterval: timers.setInterval.bind(timers),
    clearInterval: timers.clearInterval.bind(timers),
    console,
  };
  vm.createContext(sandbox);
  const classSource = `class FakeYY { ${patched} request() { this.requestCount = (this.requestCount || 0) + 1; } } FakeYY;`;
  const FakeYY = vm.runInContext(classSource, sandbox);
  const batch = new FakeYY();
  batch._current = 0;
  batch._callBack = () => {};
  batch.requestCount = 0;
  return { batch, timers, connected };
}

test('the patch applies to the real bundle exactly once and is idempotent', () => {
  const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = patchLoginInitDataStallRetryClientBundle(bundle);
  assert.ok(patched.includes('__elInitWatchdog'), 'watchdog method is present');
  assert.equal(
    patchLoginInitDataStallRetryClientBundle(patched),
    patched,
    'second run is a no-op',
  );
  assert.throws(
    () => patchLoginInitDataStallRetryClientBundle('no anchor here'),
    /Could not find the login-init-data losyBackCall anchor/,
  );
  // The watchdog source is valid JS when wrapped as a class method.
  const patchedAnchor = patchLoginInitDataStallRetryClientBundle(LOGIN_INIT_DATA_LOSY_BACK_CALL);
  assert.doesNotThrow(() => vm.runInContext(
    `class Check { ${patchedAnchor} } Check;`,
    vm.createContext({}),
  ));
  assert.ok(patchedAnchor.includes(LOGIN_INIT_DATA_WATCHDOG_METHOD));
});

test('the 4.2 persistent chain carries the init-data watchdog', () => {
  const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = applyPersistentClientFixes(bundle, '4.2');
  assert.ok(patched.includes('__elInitWatchdog'), 'chain output has the watchdog');
  assert.ok(patched.includes('__elStallRetryPatched'), 'chain output keeps the XHR stall retry');
});

test('a batch with zero progress re-sends the request after 30s while connected', () => {
  const { batch, timers } = makeFakeBatch({ connected: { value: true } });
  batch.losyBackCall(() => {});
  assert.equal(batch.requestCount, 1, 'losyBackCall sends once');
  timers.advance(29000);
  assert.equal(batch.requestCount, 1, 'no retry before 30s of zero progress');
  timers.advance(1000);
  assert.equal(batch.requestCount, 2, 'first retry fires at 30s');
  timers.advance(30000);
  assert.equal(batch.requestCount, 3, 'second retry fires 30s later');
});

test('a batch with zero progress does NOT re-send while the socket is down, but does once it recovers', () => {
  const ctx = makeFakeBatch({ connected: { value: false } });
  const { batch, timers } = ctx;
  batch.losyBackCall(() => {});
  timers.advance(90000);
  assert.equal(batch.requestCount, 1, 'no retry while disconnected');
  assert.equal(timers.pendingCount(), 1, 'watchdog keeps waiting');
  ctx.connected.value = true;
  timers.advance(5000);
  assert.equal(batch.requestCount, 2, 'retry fires on the next tick after reconnect');
});

test('a batch that keeps making progress never retries', () => {
  const { batch, timers } = makeFakeBatch({ connected: { value: true } });
  batch.losyBackCall(() => {});
  for (let step = 0; step < 6; step += 1) {
    timers.advance(10000);
    batch._current += 1;
  }
  assert.equal(batch.requestCount, 1, 'progress resets the stall clock');
  assert.equal(timers.pendingCount(), 1, 'watchdog still armed');
});

test('the watchdog stops after 5 retries and clears its timer on completion', () => {
  const { batch, timers } = makeFakeBatch({ connected: { value: true } });
  batch.losyBackCall(() => {});
  timers.advance(180000);
  assert.equal(batch.requestCount, 6, '1 initial send + 5 retries');
  assert.equal(timers.pendingCount(), 0, 'timer cleared after the last retry');

  const second = makeFakeBatch({ connected: { value: true } });
  second.batch.losyBackCall(() => {});
  second.timers.advance(10000);
  second.batch._callBack = null; // nextStep completed the batch
  second.timers.advance(60000);
  assert.equal(second.batch.requestCount, 1, 'no retry after completion');
  assert.equal(second.timers.pendingCount(), 0, 'timer cleared on completion');
});
