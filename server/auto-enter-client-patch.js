'use strict';

// Auto-enter the game from the client's start screen when the player already
// authenticated on the HTML entry screen (WAN: ?user=&from=WAN), and tell the
// page when the castle scene starts so the loading overlay hides at the
// first game frame.
//
// Why: the HTML entry screen has its own "Começar Jogo" button, and the
// client's own start screen has a second "Começar" (btnEnterGame). The player
// had to click twice, and between the HTML loading overlay hiding (it hid as
// soon as the LayaAir canvas appeared) and the client's start screen painting
// there was a black screen.
//
// The client already auto-enters for QQ Hall: autoEnterGame() schedules
// onEnterGame on a timer. The WAN flow auto-loads the server list on mount
// (OnInitWind calls requestServerList when objData.isWan) and enables
// btnEnterGame when the list loads (checkLoginOverTime is false here — the
// WAN login has no `tamp` in the URL, so the freshness check is NaN and
// never trips — and checkPrivacy() returns true outside the special
// platforms).
//
// Auto-enter is gated on ?autostart=1 (Diego, 2 Jan 2027 — the start screen
// IS the login): only the login app's autostart flow enters the game on its
// own. In the normal flow the player is already logged in on the start
// screen — the button reads "Iniciar" with the account ID above it (see
// server/start-screen-login-client-patch.js) — and THEY tap it to enter.
// Auto-entering there would skip the "Iniciar" state entirely, so the
// player would never see which account is about to enter. The gate reads
// the autostart URL param with the bundle's own query helper
// ($It/f_t.GetUrlQueryString), which returns the value ("1") or null.
//
// The first version of this patch scheduled onEnterGame exactly once, 600 ms
// after the server list loaded, and only if the button was already enabled
// at that instant. That single shot was fragile in three ways, all confirmed
// by reading the 4.2 bundle:
//   1. OnHideWind() clears the onEnterGame timer (Laya.timer.clear), so if
//      anything hides the login window inside those 600 ms the auto-enter
//      is cancelled and never retried — the player is left on the client's
//      start screen and has to click "Começar" by hand.
//   2. If onEnterGame() returns early (no server selected, server not open
//      or under maintenance) its timer is already cleared and nothing
//      re-arms it.
//   3. If the server list request fails, reRequestServerList() retried
//      three times back-to-back with no delay and then gave up for good,
//      leaving btnEnterGame disabled with no way to retry short of a reload.
// This patch makes the auto-enter state-driven instead of one-shot: a
// bounded retry tick (every 500 ms) watches the real button state. It waits
// while the button is disabled (list still loading), schedules onEnterGame
// once the button is enabled, and re-schedules it (up to 3 attempts, 3 s
// apart) if the attempt was cancelled or refused — the button stays enabled
// in that case, which is how the tick tells a refused attempt from a
// launched one (a launched onEnterGame disables the button). The tick stops
// when the game launches, when the window hides (OnHideWind also clears it),
// or when its caps are hit (120 s waiting, 3 attempts). No fixed time is
// the entry condition: the timers only poll the real client state.
//
// The castle-scene dispatch makes the existing "local-game-scene-ready"
// listener in index.html actually fire: it never fired on the 4.2 bundle
// before (nothing in the bundle dispatches it). setScene() already shows
// the client's own loading UI (lc.Instance.Show()) when a scene switch
// starts, so by the time the page hides its overlay the client is showing
// its loading screen — never a black canvas.

const AUTO_ENTER_42_ORIGINAL = 'autoEnterGame(){$It.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}';
const AUTO_ENTER_42_PATCHED = 'autoEnterGame(){if($It.isQQHall()){Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame)}else if(this.objData&&this.objData.isWan&&$It.GetUrlQueryString("autostart")){this.__elAutoEnterTick&&Laya.timer.clear(this,this.__elAutoEnterTick),Laya.timer.clear(this,this.onEnterGame),this.__elAutoEnterWaits=0,this.__elAutoEnterTries=0,this.__elAutoEnterLastTry=0,this.__elAutoEnterTick=function(){if(!this.btnEnterGame||!this.btnEnterGame.enabled){if(this.__elAutoEnterTries>0){Laya.timer.clear(this,this.__elAutoEnterTick);return}if(++this.__elAutoEnterWaits>240){Laya.timer.clear(this,this.__elAutoEnterTick);return}return}var now=Date.now();if(this.__elAutoEnterLastTry&&now-this.__elAutoEnterLastTry<3000)return;if(this.__elAutoEnterTries>=3){Laya.timer.clear(this,this.__elAutoEnterTick);return}this.__elAutoEnterTries++,this.__elAutoEnterLastTry=now,Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(600,this,this.onEnterGame)},Laya.timer.loop(500,this,this.__elAutoEnterTick)}}';
const AUTO_ENTER_LEGACY_ORIGINAL = 'autoEnterGame(){f_t.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}';
const AUTO_ENTER_LEGACY_PATCHED = 'autoEnterGame(){if(f_t.isQQHall()){Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame)}else if(this.objData&&this.objData.isWan&&f_t.GetUrlQueryString("autostart")){this.__elAutoEnterTick&&Laya.timer.clear(this,this.__elAutoEnterTick),Laya.timer.clear(this,this.onEnterGame),this.__elAutoEnterWaits=0,this.__elAutoEnterTries=0,this.__elAutoEnterLastTry=0,this.__elAutoEnterTick=function(){if(!this.btnEnterGame||!this.btnEnterGame.enabled){if(this.__elAutoEnterTries>0){Laya.timer.clear(this,this.__elAutoEnterTick);return}if(++this.__elAutoEnterWaits>240){Laya.timer.clear(this,this.__elAutoEnterTick);return}return}var now=Date.now();if(this.__elAutoEnterLastTry&&now-this.__elAutoEnterLastTry<3000)return;if(this.__elAutoEnterTries>=3){Laya.timer.clear(this,this.__elAutoEnterTick);return}this.__elAutoEnterTries++,this.__elAutoEnterLastTry=now,Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(600,this,this.onEnterGame)},Laya.timer.loop(500,this,this.__elAutoEnterTick)}}';

// The castle branch of SceneManager.setScene. 4.2 and legacy use different
// minified identifiers (ha/jo/J2 vs sa/Uo/G$), so both variants are patched.
const CASTLE_SCENE_42_ORIGINAL = 't==ha.CASTLE_SCENE?(jo.Instance.enterCastle(!0),J2.Instance.currentPlayerModel.inCastle=!0)';
const CASTLE_SCENE_42_PATCHED = 't==ha.CASTLE_SCENE?(jo.Instance.enterCastle(!0),J2.Instance.currentPlayerModel.inCastle=!0,window.dispatchEvent&&window.dispatchEvent(new CustomEvent("local-game-scene-ready")))';
const CASTLE_SCENE_LEGACY_ORIGINAL = 't==sa.CASTLE_SCENE?(Uo.Instance.enterCastle(!0),G$.Instance.currentPlayerModel.inCastle=!0)';
const CASTLE_SCENE_LEGACY_PATCHED = 't==sa.CASTLE_SCENE?(Uo.Instance.enterCastle(!0),G$.Instance.currentPlayerModel.inCastle=!0,window.dispatchEvent&&window.dispatchEvent(new CustomEvent("local-game-scene-ready")))';

// OnHideWind of the login window (identical in both bundles, once per login
// class — Login and LoginOS). It already clears the onEnterGame timer; the
// patch also clears the auto-enter retry tick so it can never fire
// onEnterGame after the window closed (e.g. after the game started). The
// guard (`this.__elAutoEnterTick&&`) matters: Laya's Timer.clear throws
// when the method is undefined, and the tick does not exist yet on the
// first auto-enter.
const ON_HIDE_WIND_ORIGINAL = 'OnHideWind(){super.OnHideWind(),clearTimeout(this.TimeOutID),Laya.timer.clear(this,this.onEnterGame),this.offEvent()}';
const ON_HIDE_WIND_PATCHED = 'OnHideWind(){super.OnHideWind(),clearTimeout(this.TimeOutID),Laya.timer.clear(this,this.onEnterGame),this.__elAutoEnterTick&&Laya.timer.clear(this,this.__elAutoEnterTick),this.offEvent()}';

// Server-list retry (identical prefix in both bundles, once per login
// class). The original retried immediately, back-to-back, so a transient
// network blip exhausted all attempts in under a second and left the Enter
// button disabled for good. The patch spaces the retries 2 s apart (same
// attempt count, same final error popup) so a short outage recovers. The
// delayed call must be requestServerList itself, with its original
// arguments — re-invoking reRequestServerList would only burn through the
// counter without ever re-issuing the request. Laya's Timer.once accepts
// an args array, applied to the method when the timer fires.
const REREQUEST_ORIGINAL = 'reRequestServerList(){this.requestServerTimes<=this.requestServerMaxTimes?(this.requestServerTimes++,this.requestServerList(this.requestPID,this.userName,""!=this.userSite))';
const REREQUEST_PATCHED = 'reRequestServerList(){this.requestServerTimes<=this.requestServerMaxTimes?(this.requestServerTimes++,Laya.timer.once(2e3,this,this.requestServerList,[this.requestPID,this.userName,""!=this.userSite]))';

function patchAll(contents, original, patched) {
  const occurrences = contents.split(original).length - 1;
  if (occurrences < 1) return { contents, patchedCount: 0 };
  return { contents: contents.split(original).join(patched), patchedCount: occurrences };
}

// Applies one patch: already patched -> no-op; original present -> apply;
// neither present -> the bundle changed under us, fail loudly instead of
// silently shipping an unpatched client.
function applyPatch(contents, original, patched, label) {
  if (contents.includes(patched)) return contents;
  const result = patchAll(contents, original, patched);
  if (result.patchedCount < 1) {
    throw new Error(`Could not find ${label} in the client bundle`);
  }
  return result.contents;
}

// Same as applyPatch, but reports instead of throwing when the anchor is
// absent — used for the 4.2/legacy variants, where exactly one exists per
// bundle.
function tryPatch(contents, original, patched) {
  if (contents.includes(patched)) return { contents, applied: true };
  const result = patchAll(contents, original, patched);
  if (result.patchedCount < 1) return { contents, applied: false };
  return { contents: result.contents, applied: true };
}

function patchAutoEnterClientBundle(source) {
  let contents = String(source);

  // Auto-enter: exactly one variant exists per bundle ($It vs f_t).
  let step = tryPatch(contents, AUTO_ENTER_42_ORIGINAL, AUTO_ENTER_42_PATCHED);
  if (!step.applied) step = tryPatch(contents, AUTO_ENTER_LEGACY_ORIGINAL, AUTO_ENTER_LEGACY_PATCHED);
  if (!step.applied) throw new Error('Could not find autoEnterGame in the client bundle');
  contents = step.contents;

  // Castle scene: exactly one variant exists per bundle (ha/jo/J2 vs sa/Uo/G$).
  step = tryPatch(contents, CASTLE_SCENE_42_ORIGINAL, CASTLE_SCENE_42_PATCHED);
  if (!step.applied) step = tryPatch(contents, CASTLE_SCENE_LEGACY_ORIGINAL, CASTLE_SCENE_LEGACY_PATCHED);
  if (!step.applied) throw new Error('Could not find the castle branch of SceneManager.setScene in the client bundle');
  contents = step.contents;

  // OnHideWind and reRequestServerList use shared anchors, present in both
  // bundles (once per login class).
  contents = applyPatch(contents, ON_HIDE_WIND_ORIGINAL, ON_HIDE_WIND_PATCHED, 'OnHideWind (login window)');
  contents = applyPatch(contents, REREQUEST_ORIGINAL, REREQUEST_PATCHED, 'reRequestServerList');
  return contents;
}

module.exports = { patchAutoEnterClientBundle };
