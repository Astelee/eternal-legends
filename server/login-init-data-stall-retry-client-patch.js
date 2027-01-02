'use strict';

// Retry a stalled login-init-data batch ("Preparando dados 0%").
//
// Diego, 2 Jan 2027: the game froze intermittently at "Preparando dados
// 0%" on his 4–60 KB/s mobile connection, in the APK and the browser.
// Root cause, proven in the bundle: the startup loader (EY, step 2)
// sends ONE WebSocket request, C_LONIG_LOAD_REQ (8224, castle=true), and
// waits for 10 responses (LOAD_CASTLE 4153, LOAD_BUILD 4154,
// LOAD_BUILD_ORDER 4155, LOAD_FRIEND_LIST 4156, LOAD_WATER 4157,
// SEND_SYSPROPERTY 4160, PLAYER_AASREFRESH 4173, CHALLENGE_TIME 4176,
// SEND_VERSION 4233, SNS_REQ 4245) counted by the yY batch object.
// The batch has NO timeout: if zero responses arrive, the callback never
// fires and the screen stays at "Preparando dados 0%" forever.
//
// Two ways zero responses arrive, both real on a flaky connection:
//  - U1.send silently drops the packet when the socket is not connected
//    (this._socket && this._socket.connected && ...). Step 0 takes
//    minutes on a slow connection, so the idle game socket can die and be
//    mid-reconnect when step 2 fires; the reconnect's onSuccess never
//    re-sends the pending request.
//  - The request reaches the server but the replies are lost; the server
//    only answered the FIRST castle request per session
//    (session.initialDataSent guard), so a re-sent request got nothing.
//    That half is fixed server-side (the 10 responses are now re-sent on
//    every castle load request).
//
// This patch arms a watchdog on the yY batch: every 5s it checks whether
// _current advanced; if nothing arrived for 30s it re-sends request(),
// but ONLY while the game socket is connected (U1.Instance.isConnected),
// up to 5 times. A batch that keeps making progress never trips it, and
// a dead socket is left alone — the watchdog just keeps waiting for the
// socket to come back. On completion (_callBack set to null by nextStep)
// the timer clears itself.

const LOGIN_INIT_DATA_LOSY_BACK_CALL =
  'losyBackCall(t){this._time=(new Date).getTime(),igt.info("request login data-----------------------:"),this._callBack=t,this.request()}';

const LOGIN_INIT_DATA_WATCHDOG_METHOD = '__elInitWatchdog(){'
  + 'var e=this;'
  + 'if(e.__elWatchTimer)return;'
  + 'e.__elLastCurrent=0;'
  + 'e.__elStallSince=Date.now();'
  + 'e.__elRetries=0;'
  + 'e.__elWatchTimer=setInterval(function(){'
  + 'try{'
  + 'if(!e._callBack){clearInterval(e.__elWatchTimer);e.__elWatchTimer=null;return;}'
  + 'if(e._current>e.__elLastCurrent){e.__elLastCurrent=e._current;e.__elStallSince=Date.now();return;}'
  + 'if(Date.now()-e.__elStallSince<3e4)return;'
  + 'try{if("undefined"!=typeof U1&&U1.Instance&&U1.Instance.isConnected&&U1.Instance.isConnected()){'
  + 'if(e.__elRetries>=5){clearInterval(e.__elWatchTimer);e.__elWatchTimer=null;return;}'
  + 'e.__elRetries++;'
  + 'e.__elStallSince=Date.now();'
  + 'e.request();}}catch(t){}'
  + '}catch(t){}'
  + '},5e3)}';

const LOGIN_INIT_DATA_LOSY_BACK_CALL_PATCHED =
  'losyBackCall(t){this._time=(new Date).getTime(),igt.info("request login data-----------------------:"),this._callBack=t,this.request(),this.__elInitWatchdog()}'
  + LOGIN_INIT_DATA_WATCHDOG_METHOD;

function patchLoginInitDataStallRetryClientBundle(source) {
  const contents = String(source);
  if (contents.includes(LOGIN_INIT_DATA_LOSY_BACK_CALL_PATCHED)) return contents;
  const occurrences = contents.split(LOGIN_INIT_DATA_LOSY_BACK_CALL).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Could not find the login-init-data losyBackCall anchor (found ${occurrences})`,
    );
  }
  return contents.split(LOGIN_INIT_DATA_LOSY_BACK_CALL).join(LOGIN_INIT_DATA_LOSY_BACK_CALL_PATCHED);
}

module.exports = {
  patchLoginInitDataStallRetryClientBundle,
  LOGIN_INIT_DATA_LOSY_BACK_CALL,
  LOGIN_INIT_DATA_WATCHDOG_METHOD,
};
