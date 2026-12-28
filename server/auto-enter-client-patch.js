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
// platforms). This extends that auto-enter to WAN: when autoEnterGame runs
// and the player came from the HTML gate with the Enter button enabled, it
// schedules onEnterGame 600 ms later — the same client-native pattern QQ
// Hall uses (30 s). If the button is not enabled, nothing is scheduled and
// the player sees the client's start screen and clicks manually (the page
// then hides its loading overlay via the start-screen fallback).
//
// The castle-scene dispatch makes the existing "local-game-scene-ready"
// listener in index.html actually fire: it never fired on the 4.2 bundle
// before (nothing in the bundle dispatches it). setScene() already shows
// the client's own loading UI (lc.Instance.Show()) when a scene switch
// starts, so by the time the page hides its overlay the client is showing
// its loading screen — never a black canvas.

const AUTO_ENTER_42_ORIGINAL = 'autoEnterGame(){$It.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}';
const AUTO_ENTER_42_PATCHED = 'autoEnterGame(){if($It.isQQHall()){Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame)}else if(this.objData&&this.objData.isWan&&this.btnEnterGame&&this.btnEnterGame.enabled){Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(600,this,this.onEnterGame)}}';
const AUTO_ENTER_LEGACY_ORIGINAL = 'autoEnterGame(){f_t.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}';
const AUTO_ENTER_LEGACY_PATCHED = 'autoEnterGame(){if(f_t.isQQHall()){Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame)}else if(this.objData&&this.objData.isWan&&this.btnEnterGame&&this.btnEnterGame.enabled){Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(600,this,this.onEnterGame)}}';

// The castle branch of SceneManager.setScene. 4.2 and legacy use different
// minified identifiers (ha/jo/J2 vs sa/Uo/G$), so both variants are patched.
const CASTLE_SCENE_42_ORIGINAL = 't==ha.CASTLE_SCENE?(jo.Instance.enterCastle(!0),J2.Instance.currentPlayerModel.inCastle=!0)';
const CASTLE_SCENE_42_PATCHED = 't==ha.CASTLE_SCENE?(jo.Instance.enterCastle(!0),J2.Instance.currentPlayerModel.inCastle=!0,window.dispatchEvent&&window.dispatchEvent(new CustomEvent("local-game-scene-ready")))';
const CASTLE_SCENE_LEGACY_ORIGINAL = 't==sa.CASTLE_SCENE?(Uo.Instance.enterCastle(!0),G$.Instance.currentPlayerModel.inCastle=!0)';
const CASTLE_SCENE_LEGACY_PATCHED = 't==sa.CASTLE_SCENE?(Uo.Instance.enterCastle(!0),G$.Instance.currentPlayerModel.inCastle=!0,window.dispatchEvent&&window.dispatchEvent(new CustomEvent("local-game-scene-ready")))';

function patchAll(contents, original, patched) {
  const occurrences = contents.split(original).length - 1;
  if (occurrences < 1) return { contents, patchedCount: 0 };
  return { contents: contents.split(original).join(patched), patchedCount: occurrences };
}

function patchAutoEnterClientBundle(source) {
  let contents = String(source);

  // Idempotente: se já está corrigido, não mexe de novo.
  const alreadyPatched =
    (contents.includes(AUTO_ENTER_42_PATCHED) || contents.includes(AUTO_ENTER_LEGACY_PATCHED))
    && (contents.includes(CASTLE_SCENE_42_PATCHED) || contents.includes(CASTLE_SCENE_LEGACY_PATCHED));
  if (alreadyPatched) return contents;

  let autoEnterCount = 0;
  let result = patchAll(contents, AUTO_ENTER_42_ORIGINAL, AUTO_ENTER_42_PATCHED);
  contents = result.contents;
  autoEnterCount += result.patchedCount;
  result = patchAll(contents, AUTO_ENTER_LEGACY_ORIGINAL, AUTO_ENTER_LEGACY_PATCHED);
  contents = result.contents;
  autoEnterCount += result.patchedCount;

  let castleCount = 0;
  result = patchAll(contents, CASTLE_SCENE_42_ORIGINAL, CASTLE_SCENE_42_PATCHED);
  contents = result.contents;
  castleCount += result.patchedCount;
  result = patchAll(contents, CASTLE_SCENE_LEGACY_ORIGINAL, CASTLE_SCENE_LEGACY_PATCHED);
  contents = result.contents;
  castleCount += result.patchedCount;

  if (autoEnterCount < 1) {
    throw new Error('Could not find autoEnterGame in the client bundle');
  }
  if (castleCount < 1) {
    throw new Error('Could not find the castle branch of SceneManager.setScene in the client bundle');
  }
  return contents;
}

module.exports = { patchAutoEnterClientBundle };
