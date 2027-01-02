'use strict';

// Retry stalled XHR downloads in Laya's HttpRequest (Diego, 2 Jan 2027 —
// the game froze intermittently at "Carregando 2/12 16%" and at
// "Preparando dados 0%", and the login crest sometimes stayed as the
// vanilla Wartune logo).
//
// Why: Laya's HttpRequest.send() uses XMLHttpRequest with NO timeout
// (timeout defaults to 0) and no retry. On Diego's unstable mobile
// connection (4–60 KB/s with drops to 0), a download can stall
// completely — no progress events, no error, no completion — and the
// loader waits forever. The startup loader (EY, step 0) loads 12
// resources (11 FGUI packages + the config zip) with up to 4 concurrent
// loads; when the in-flight downloads stall, _curLoadCount never
// advances and the screen sits at "Carregando 2/12 16%". The same
// stall hits the Eternal Legends crest image (628 KB), so the login
// logo patch falls back to the vanilla Wartune Ultra logo. The
// intermittency (sometimes it passes, sometimes it freezes in the same
// place) is exactly a connection stall: the downloads that completed
// before the drop advance the count, and the ones in flight hang.
//
// The fix monkey-patches Laya.HttpRequest.prototype.send (at bundle
// load time, when Laya already exists — the bundle loads after the
// Laya libs) to add:
//   * an inactivity watchdog: if no progress event arrives for 30 s,
//     the XHR is aborted and the request is retried;
//   * retry on network error (_onError): up to 5 attempts total with
//     exponential backoff (1 s, 2 s, 4 s, 8 s — the same grace as the
//     ImageBitmap fetch retry, 0de08be);
//   * GET only: non-GET requests (POST etc.) are passed through
//     untouched, so no server-side effect is ever duplicated.
//   * HTTP errors (404/500) are NOT retried: they arrive through
//     _onLoad -> error(), which is deterministic, and the original
//     handler runs unchanged. Only a stalled download (no progress)
//     or a network rejection is retried.
// A download that keeps making progress (even slowly — e.g. the 12 MB
// config.zip at 60 KB/s takes ~200 s) never trips the watchdog,
// because every progress event resets the inactivity clock. The
// watchdog only fires when zero bytes arrive for 30 s straight.
//
// The anchor is the bundle itself: the bootstrap is prepended to the
// bundle text (same pattern as the login-logo patch) and self-executes
// on load. It is idempotent (a __elStallRetryPatched flag) and guards
// against Laya being absent (tests / other contexts).

const HTTP_STALL_RETRY_BOOTSTRAP = String.raw`(function(){
  try {
    if (typeof Laya === 'undefined' || !Laya.HttpRequest || !Laya.HttpRequest.prototype) return;
    var proto = Laya.HttpRequest.prototype;
    if (proto.__elStallRetryPatched) return;
    proto.__elStallRetryPatched = true;
    var origSend = proto.send;
    var origOnProgress = proto._onProgress;
    var origOnLoad = proto._onLoad;
    var origOnError = proto._onError;
    var origOnAbort = proto._onAbort;
    var MAX_ATTEMPTS = 5;
    var STALL_MS = 30000;
    var CHECK_MS = 5000;
    function backoffMs(attempt) { return 1000 * Math.pow(2, attempt - 1); }
    proto.send = function(url, data, method, responseType, headers) {
      var self = this;
      var m = (method || 'get').toString().toLowerCase();
      if (m !== 'get') { return origSend.call(self, url, data, method, responseType, headers); }
      var attempts = 0;
      var done = false;
      var retryAbort = false;
      var timer = null;
      function clearTimer() { if (timer) { try { clearTimeout(timer); } catch (e) {} timer = null; } }
      function scheduleRetry() {
        if (done || attempts >= MAX_ATTEMPTS - 1) return false;
        attempts++;
        var delay = backoffMs(attempts);
        clearTimer();
        setTimeout(function() {
          if (done) return;
          self.__elLastProgressAt = Date.now();
          try { origSend.call(self, url, data, method, responseType, headers); } catch (e) { done = true; return; }
          armTimer();
        }, delay);
        return true;
      }
      function armTimer() {
        clearTimer();
        timer = setTimeout(function() {
          if (done) return;
          if (Date.now() - (self.__elLastProgressAt || 0) >= STALL_MS) {
            retryAbort = true;
            try { self._http.abort(); } catch (e) {}
          } else {
            armTimer();
          }
        }, CHECK_MS);
      }
      self._onProgress = function(e) {
        self.__elLastProgressAt = Date.now();
        return origOnProgress.call(self, e);
      };
      self._onLoad = function(e) {
        done = true; clearTimer();
        return origOnLoad.call(self, e);
      };
      self._onError = function(e) {
        if (!done && scheduleRetry()) return;
        done = true; clearTimer();
        return origOnError.call(self, e);
      };
      self._onAbort = function(e) {
        if (retryAbort) {
          retryAbort = false;
          if (!done && scheduleRetry()) return;
        }
        done = true; clearTimer();
        return origOnAbort.call(self, e);
      };
      self.__elLastProgressAt = Date.now();
      origSend.call(self, url, data, method, responseType, headers);
      armTimer();
    };
  } catch (e) {}
})();
`;

const HTTP_STALL_RETRY_MARKER = '__elStallRetryPatched';

function patchHttpRequestStallRetryClientBundle(source) {
  const contents = String(source);
  if (contents.includes(HTTP_STALL_RETRY_MARKER)) return contents;
  return HTTP_STALL_RETRY_BOOTSTRAP + contents;
}

module.exports = {
  patchHttpRequestStallRetryClientBundle,
  HTTP_STALL_RETRY_BOOTSTRAP,
  HTTP_STALL_RETRY_MARKER,
};
