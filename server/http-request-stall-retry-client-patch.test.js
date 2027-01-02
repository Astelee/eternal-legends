'use strict';

// Retry stalled XHR downloads in Laya's HttpRequest
// (server/http-request-stall-retry-client-patch.js).
//
// Diego, 2 Jan 2027: the game froze intermittently at "Carregando 2/12
// 16%" (and at "Preparando dados 0%") on his 4–60 KB/s mobile
// connection. The startup loader (EY, step 0) loads 12 resources (11
// FGUI packages + the config zip) with up to 4 concurrent loads through
// Laya's HttpRequest (plain XMLHttpRequest, no timeout, no retry). When
// the connection drops to zero, the in-flight downloads stall — no
// progress, no error, no completion — and _curLoadCount never advances,
// so the screen sits at 2/12 forever. The same stall hits the Eternal
// Legends crest image, so the login logo falls back to the vanilla
// Wartune Ultra logo.
//
// Besides the string-level checks (the patch is present, idempotent,
// the bootstrap is valid JS), this file runs the patched send() for
// real against a fake Laya.HttpRequest + fake XHR + fake timers. That
// is how the reported defect is reproduced — the old send() never
// retried a stalled download — and how the retry is verified.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchHttpRequestStallRetryClientBundle,
  HTTP_STALL_RETRY_BOOTSTRAP,
  HTTP_STALL_RETRY_MARKER,
} = require('./http-request-stall-retry-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

// ---- fake timers (virtual time; the patch uses Date.now + setTimeout) ----
function makeFakeTimers() {
  let now = 0;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
    advance: (ms) => {
      now += ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) {
          if (t.at <= now && (!next || t.at < next[1].at)) next = [id, t];
        }
        if (!next) break;
        timers.delete(next[0]);
        next[1].fn();
      }
    },
    pendingCount: () => timers.size,
  };
}

// ---- fake XHR + fake Laya.HttpRequest (same handler wiring as the real one) ----
function makeFakeLaya() {
  class FakeXHR {
    constructor() {
      this.sentCount = 0;
      this.abortCount = 0;
      this.status = 200;
      this.response = 'OK';
      this.responseText = 'OK';
      this.onprogress = null;
      this.onload = null;
      this.onerror = null;
      this.onabort = null;
    }
    open() {}
    setRequestHeader() {}
    send() { this.sentCount++; }
    abort() {
      this.abortCount++;
      if (this.onabort) this.onabort({});
    }
    fireProgress() { if (this.onprogress) this.onprogress({ lengthComputable: true, loaded: 1, total: 10 }); }
    fireLoad() { if (this.onload) this.onload({}); }
    fireError() { if (this.onerror) this.onerror({}); }
  }
  class FakeHttpRequest {
    constructor() {
      this._http = new FakeXHR();
      this.events = [];
    }
    send(url, data, method, responseType, headers) {
      const self = this;
      const http = this._http;
      http.open(method || 'get', url, true);
      http.responseType = responseType === 'arraybuffer' ? 'arraybuffer' : 'text';
      http.onerror = (e) => self._onError(e);
      http.onabort = (e) => self._onAbort(e);
      http.onprogress = (e) => self._onProgress(e);
      http.onload = (e) => self._onLoad(e);
      http.send(data);
    }
    _onProgress() {}
    _onLoad() {
      const status = this._http.status !== undefined ? this._http.status : 200;
      if (status === 200 || status === 204 || status === 0) {
        this.events.push(['complete', this._http.response]);
      } else {
        this.events.push(['error', 'HTTP ' + status]);
      }
    }
    _onError() { this.events.push(['error', 'network']); }
    _onAbort() { this.events.push(['error', 'aborted']); }
  }
  return { HttpRequest: FakeHttpRequest };
}

// Run the bootstrap in a vm context with the fakes, then drive one request.
function runPatchedSend(behavior) {
  const timers = makeFakeTimers();
  const Laya = makeFakeLaya();
  const sandbox = {
    Laya,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    Date: { now: timers.now },
    Math,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(HTTP_STALL_RETRY_BOOTSTRAP, sandbox);
  const req = new Laya.HttpRequest();
  const delays = [];
  // Record the backoff delays scheduled by the patch.
  const realSetTimeout = timers.setTimeout;
  sandbox.setTimeout = (fn, ms) => {
    delays.push(ms);
    return realSetTimeout(fn, ms);
  };
  // The bootstrap captured the sandbox setTimeout at load time for its
  // own use; re-run the send with the recording wrapper in place by
  // re-applying: the patched send closes over the global setTimeout, so
  // swap it on the sandbox global before calling send.
  req.send('https://example.invalid/res/release/UI/Base.fui', null, 'get', 'arraybuffer', null);
  return { req, timers, delays, xhr: req._http };
}

test('patch applies to the live 4.2.1.0 bundle, is idempotent, bootstrap is valid JS', () => {
  const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = patchHttpRequestStallRetryClientBundle(bundle);
  assert.ok(patched.includes(HTTP_STALL_RETRY_MARKER));
  assert.strictEqual(patched.indexOf(HTTP_STALL_RETRY_BOOTSTRAP), 0);
  assert.strictEqual(patchHttpRequestStallRetryClientBundle(patched), patched);
  assert.doesNotThrow(() => new Function(HTTP_STALL_RETRY_BOOTSTRAP));
  // Through the persistent chain (4.2): the bootstrap is present exactly once.
  // (The chain itself is not re-runnable on its own output — some patches
  // throw when their anchor is already replaced — so chain idempotency is
  // not asserted here; the patch's own idempotency is asserted above.)
  const chained = applyPersistentClientFixes(bundle, '4.2');
  assert.strictEqual(chained.split(HTTP_STALL_RETRY_BOOTSTRAP).length - 1, 1);
});

test('stall with no progress for 30s aborts and retries, up to 5 attempts total', () => {
  const { req, timers, xhr } = runPatchedSend();
  assert.strictEqual(xhr.sentCount, 1);
  assert.deepStrictEqual(req.events, []);
  // 30 s of silence: the watchdog aborts and schedules retry #1 (1 s backoff).
  timers.advance(30000);
  assert.strictEqual(xhr.abortCount, 1);
  assert.deepStrictEqual(req.events, []);
  timers.advance(1000);
  assert.strictEqual(xhr.sentCount, 2);
  // Stall again, three more times: attempts 3, 4, 5 (backoffs 2 s, 4 s, 8 s).
  const backoffs = [2000, 4000, 8000];
  for (let i = 0; i < backoffs.length; i++) {
    timers.advance(30000);
    assert.strictEqual(xhr.abortCount, 2 + i);
    timers.advance(backoffs[i]);
    assert.strictEqual(xhr.sentCount, 3 + i);
  }
  assert.strictEqual(xhr.sentCount, 5);
  // Fifth attempt stalls too: no more retries — the abort error propagates.
  timers.advance(30000);
  assert.strictEqual(xhr.abortCount, 5);
  assert.deepStrictEqual(req.events, [['error', 'aborted']]);
  assert.strictEqual(timers.pendingCount(), 0);
});

test('network error retries with exponential backoff 1s/2s/4s/8s, then fails', () => {
  const { req, timers, delays, xhr } = runPatchedSend();
  for (let i = 0; i < 4; i++) {
    xhr.fireError();
    assert.deepStrictEqual(req.events, []);
    timers.advance([1000, 2000, 4000, 8000][i]);
    assert.strictEqual(xhr.sentCount, 2 + i);
  }
  assert.deepStrictEqual(delays.filter((d) => d !== 5000), [1000, 2000, 4000, 8000]);
  xhr.fireError();
  assert.deepStrictEqual(req.events, [['error', 'network']]);
  assert.strictEqual(xhr.sentCount, 5);
  assert.strictEqual(timers.pendingCount(), 0);
});

test('success on first try completes with no retry and no timer left', () => {
  const { req, timers, xhr } = runPatchedSend();
  xhr.fireProgress();
  timers.advance(10000);
  xhr.fireLoad();
  assert.deepStrictEqual(req.events, [['complete', 'OK']]);
  assert.strictEqual(xhr.sentCount, 1);
  assert.strictEqual(xhr.abortCount, 0);
  assert.strictEqual(timers.pendingCount(), 0);
});

test('steady progress never trips the watchdog, even past 30s total', () => {
  const { req, timers, xhr } = runPatchedSend();
  // 200 s of slow-but-steady progress (e.g. the 12 MB config.zip at 60 KB/s).
  for (let i = 0; i < 20; i++) {
    timers.advance(10000);
    xhr.fireProgress();
  }
  xhr.fireLoad();
  assert.deepStrictEqual(req.events, [['complete', 'OK']]);
  assert.strictEqual(xhr.sentCount, 1);
  assert.strictEqual(xhr.abortCount, 0);
});

test('HTTP error (404) is not retried', () => {
  const { req, timers, xhr } = runPatchedSend();
  xhr.status = 404;
  xhr.fireLoad();
  assert.deepStrictEqual(req.events, [['error', 'HTTP 404']]);
  assert.strictEqual(xhr.sentCount, 1);
  assert.strictEqual(timers.pendingCount(), 0);
});

test('non-GET passes through unpatched (no stall retry)', () => {
  const timers = makeFakeTimers();
  const Laya = makeFakeLaya();
  const sandbox = {
    Laya,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    Date: { now: timers.now },
    Math,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(HTTP_STALL_RETRY_BOOTSTRAP, sandbox);
  const req = new Laya.HttpRequest();
  req.send('https://example.invalid/api/x', '{}', 'post', 'json', null);
  assert.strictEqual(req._http.sentCount, 1);
  timers.advance(60000);
  assert.strictEqual(req._http.abortCount, 0);
  assert.strictEqual(req._http.sentCount, 1);
  assert.strictEqual(timers.pendingCount(), 0);
});
