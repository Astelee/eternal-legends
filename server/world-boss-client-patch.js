'use strict';

// World Boss timer / chat / entry button (Diego's live test, 2026-12-30):
//
// 1. Timer "Restante: 00:00:00" from the start of a MANUAL opening.
//    Root cause (proven in the 4.2.1.0 bundle): WoundInfoView.updateTimeView
//    computes "Restante" ENTIRELY client-side from the campaign config's
//    StopTime (t_s_campaign, from config.zip): _offTime = StopTime(today)
//    − now. The server sends NO time value for this panel. For a manual
//    opening starting after the scheduled StopTime (22:37 > 22:00), the
//    difference is negative, the countdown loop never starts, and the
//    panel reads 00:00:00 from the start. Diego's "entered before the
//    15 minutes" fits too: a load requested before the opening returns
//    leftTime 0 (the scheduled state was "after"), so any client-side
//    value from before the opening is stale. The server already sends
//    the right value — worldBossSecondsToNextTransition (manual:
//    stopAtMs − now; scheduled: StopTime − now) as leftTime in the
//    WorldBossInfoLoadMsg (8259 response) — but the client only used it
//    for the map-preload popup (new CW(campaignId, leftTime)) and never
//    stored it. This patch stashes it on the worldBossDic entry in
//    __worldBossLoadHandler and makes updateTimeView prefer the stashed
//    server time (aged by elapsed time, trusted only while fresh, < 5
//    min old) with fallback to the config StopTime computation. The
//    server also sends a fresh load at entry (enterWorldBossWaitingRoom),
//    so the stash is fresh even when the player asked for the load before
//    the opening. "Restante" keeps its established meaning — the
//    remaining WINDOW time (stopAtMs − now / StopTime − now) — and the
//    attack-release countdown is shown by the chat line at entry.
//
//    Opcode (Diego 2026-12-30 ~20:47 -03, after this patch shipped):
//    the load MUST arrive on U_C_WORLDBOSS_LOAD (4381) — the opcode both
//    shipped bundles dispatch to __worldBossLoadHandler. The server used
//    to send it on U_C_WORLD_BOSSINFO (4171) only, which has NO listener
//    in either bundle (it appears in the opcode tables and nowhere else),
//    so the handler — and this stash — never ran and "Restante" stayed
//    00:00:00 with the patched bundle served. server/index.js
//    sendWorldBossInfoLoad sends the same body on 4381 and 4171.
//
// 2. Global announcements vanish when the chat is opened. The boss
//    announcements go on packet 83 (U_CH_CHANNEL_CHA, channel 10,
//    sender "Sistema") and ARE stored in the chat history (allChats) —
//    the closed-chat mini chat shows them. But the open chat (ChatWnd)
//    rebuilds its list only on tab switch, on UPDATE_CHAT_VIEW while
//    showing, or in refreshData (init); OnShowWind does NOT rebuild it.
//    So messages that arrived while the window was closed never reach
//    the open chat's chatMessages until a tab switch or a new message
//    arrives while open. This patch makes OnShowWind rebuild the list
//    (updateChatMsgList() with no argument rebuilds and scrolls to the
//    bottom).
//
// 3. Entry button open for the whole window while the boss lives
// (Diego's rule, 2026-12-30 ~20:19 -03, reconciled with the earlier
// "button only in the last 5 minutes" rule): the button appears when the
// 5-minute wait starts (at the opening) and STAYS open for the whole
// 65-minute window while the boss is alive — a late player can still enter
// after the release. When the boss dies the server sends state 2
// (worldBossPanelState reads pool.killed) and the button disappears;
// the window ending does the same. The server now sends a panel state
// in the 4182 WorldBossStateMsg (8271 response): 0 while the boss is in
// its wait, 3 once the attack is released and the boss is still alive,
// 1 before, 2 after the window or when the boss is dead
// (worldBossPanelState in server/world-boss.js). This patch renders
// state 3 with the entry button, exactly like state 0. Entry itself
// (8258) is unchanged and still accepted for the whole window while the
// boss lives — only the button is gated.
//
// The 4.2 and legacy bundles share updateState/stateValue byte for byte
// but differ in the timer/chat/load-handler identifiers, so there are
// two variants: patchWorldBossClientBundle42 and
// patchWorldBossClientBundle (legacy). Both are wired through
// persistent-client-fixes.js so a newly supported release cannot omit
// them (unlike the guard skill-name patch, which is legacy-chain-only).

function replaceOnce(contents, needle, replacement, label) {
  if (contents.includes(replacement)) return contents;
  const occurrences = contents.split(needle).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label}, found ${occurrences}`);
  }
  return contents.replace(needle, replacement);
}

// --- Shared: the panel entry button + its label (identical in both bundles).

// WorldBossItem.updateState tail: state 0 shows the entry button,
// state 1 shows "Abertura em Breve" + the buy state, state 2 shows
// "Terminou". State 3 (open, attack released, boss alive) shows the
// entry button exactly like state 0 — the button stays open for the
// whole 65-minute window while the boss lives (Diego's rule, 2026-12-30
// ~20:19 -03). When the boss dies the server sends state 2, so the
// button disappears with it.
const UPDATE_STATE_TAIL = String.raw`2==this.state?this.openStatusTxt.visible=!0:1==this.state?(this.openStatusTxt.visible=!0,this.updateBuyState()):0==this.state&&(this.openStatusTxt.visible=!1,a.normal(this.typeLoad1.displayObject),this.btnChallenge.visible=!0,this.effect.visible=!0,this.mutTxt.text=this.playerInfo.multiple+"%",this.c3.selectedIndex=this.playerInfo.multiple>100?1:0)}`;
const UPDATE_STATE_TAIL_PATCHED = String.raw`2==this.state?this.openStatusTxt.visible=!0:1==this.state?(this.openStatusTxt.visible=!0,this.updateBuyState()):(0==this.state||3==this.state)&&(this.openStatusTxt.visible=!1,a.normal(this.typeLoad1.displayObject),this.btnChallenge.visible=!0,this.effect.visible=!0,this.mutTxt.text=this.playerInfo.multiple+"%",this.c3.selectedIndex=this.playerInfo.multiple>100?1:0)}`;

// Campaign template stateValue getter: state 3 reads as "Abrir" (the
// boss is open), the same label as state 0. Without this the status
// text for state 3 would be empty (the getter falls through to "").
const STATE_VALUE_OPEN = String.raw`0==this.state?B.Instance.GetTranslation("yishi.datas.templates.stateValue01")`;
const STATE_VALUE_OPEN_PATCHED = String.raw`0==this.state||3==this.state?B.Instance.GetTranslation("yishi.datas.templates.stateValue01")`;

// 4. The 4174 HP sync clobbers arriveWorldBoss and freezes autodrive
// (Diego, 2026-12-30 ~23:01 -03: "não consigo andar até ele para atacar,
// chega certo ponto trava"). Root cause, proven in the 4.2.1.0 bundle and
// the server proto:
//
// * The 4.2 client's CampaignSocketManger.__syncBossHpHandler (4174)
//   does `fV.Instance.arriveWorldBoss = e.arrive` (and dispatches
//   UPDATE_WORLDBOSS_NODE_STATE when arrive flips to true).
// * The WorldBossInfoMsg proto (libs/protobuf-bundles-*.js) has NO
//   `arrive` field (fields 1–12 only: curHp … bossState), so protobufjs
//   drops the server's `arrive: true` on the wire and the client reads
//   e.arrive === undefined. The handler therefore sets
//   arriveWorldBoss = undefined (falsy).
// * `moveArmyByPos(t,e,i,s)` refuses every node-targeted move on a World
//   Boss map while !arriveWorldBoss and s is true — and s=true is exactly
//   how autodrive walks to the next node (walkNext), how the auto-walk
//   reaches the map end point, and how clicking the boss node / an NPC
//   walks to it. The same flag gates autoWalkToBoss, checkHasOpen,
//   updateBossState and the auto-fight workNextNode. So after the first
//   4174 (sent when the boss-map scene reports, 5035 state 4) the player
//   can no longer autodrive or click-to-walk to the boss: he walks while
//   the flag is still the default `true`, then freezes wherever he was
//   when the 4174 landed — "chega certo ponto trava".
// * Before the HP sync shipped (b447aca) the server never sent 4174, so
//   the flag stayed at its class default `true` and movement worked.
//
// This patch keeps arriveWorldBoss true in the handler (the proto can
// never deliver `arrive`, so the default is the only sane value) and
// keeps the node-state dispatch for the moment it flips to true. The
// server already gates the FIGHT itself on the 5-minute unlock
// (handleWorldBossMapAction refuses before release), so the client's
// arrive gate is redundant here — the player may always walk to the
// boss; he just cannot fight it before the release.
//
// The legacy bundle (4.1.12.0) needs NO equivalent patch: its
// __syncBossHpHandler only sets wordBossInvincibleState (never
// arriveWorldBoss — the property does not exist there) and its
// moveArmyByPos has no arriveWorldBoss gate at all.
//
// --- 4.2 bundle (bundle_release-6476d7123a.js, asset version 4.2.1.0).

// __syncBossHpHandler tail: the arrive assignment + node-state dispatch.
// The needle is the whole tail so the replacement keeps the dispatch
// semantics (fire when arrive flips to true) while the flag stays true.
const SYNC_BOSS_HP_ARRIVE_42 = String.raw`const t=e.arrive!=fV.Instance.arriveWorldBoss;fV.Instance.arriveWorldBoss=e.arrive,t&&e.arrive&&cn.Instance.dispatchEvent(fe.UPDATE_WORLDBOSS_NODE_STATE)`;
const SYNC_BOSS_HP_ARRIVE_PATCHED_42 = String.raw`const t=!fV.Instance.arriveWorldBoss;fV.Instance.arriveWorldBoss=!0,t&&cn.Instance.dispatchEvent(fe.UPDATE_WORLDBOSS_NODE_STATE)`;

// __worldBossLoadHandler: stash the server's leftTime on the dic entry
// (with the client time it was received at, for ageing). The try/catch
// keeps a missing dic entry from breaking the map-preload popup.
const LOAD_HANDLER_HEAD_42 = String.raw`__worldBossLoadHandler(t){let e=t.readBody(WW),i=J2.Instance.currentPlayerModel.playerInfo.userId;`;
const LOAD_HANDLER_STASH_42 = String.raw`try{var n=JIt.Instance.worldBossDic[e.campaignId];n&&(n.__wbLeft={left:e.leftTime,at:J2.Instance.currentPlayerModel.sysCurTimeBySecond})}catch(o){}`;

// updateTimeView head: prefer the stashed server time while it is fresh
// (received < 5 min ago) and still counting down; otherwise fall through
// to the config StopTime computation (unchanged scheduled behaviour).
const UPDATE_TIME_VIEW_HEAD_42 = String.raw`updateTimeView(){var t=1e3*J2.Instance.currentPlayerModel.sysCurTimeBySecond;if(UX.Instance.roomInfo){var e=JIt.Instance.worldBossDic[UX.Instance.roomInfo.campaignId],i=[];`;
const UPDATE_TIME_VIEW_STASH_42 = String.raw`var n=e&&e.__wbLeft;if(n&&Number(n.at)>0){var o=J2.Instance.currentPlayerModel.sysCurTimeBySecond-Number(n.at);if(o>=0&&o<300){var l=Math.floor(Number(n.left)-o);if(l>0){this._offTime=l,Laya.timer.clear(this,this.__updateSTimeHandler),Laya.timer.loop(1e3,this,this.__updateSTimeHandler);return}}}`;

// ChatWnd (Ctt) OnShowWind: rebuild the message list from the history,
// so announcements that arrived while the window was closed are shown.
const CHAT_ON_SHOW_WIND_42 = String.raw`OnShowWind(){super.OnShowWind(),this.y=($n.gameHeight-this.contentPane.height)/2,this.x=$n.deviceStatusBarHeightL,this.chatShowCtrl&&(this.chatShowCtrl.selectedIndex=1),this.translateSetBtn.visible=Hl.info.CHAT_TRANSLATE,0==GV.Instance.model.faceType?this.btn_face.icon=Tn.getItemURL(Uht.Chat,"face11"):this.btn_face.icon=Tn.getItemURL(Uht.Chat,"face51")}`;
const CHAT_ON_SHOW_WIND_PATCHED_42 = String.raw`OnShowWind(){super.OnShowWind(),this.y=($n.gameHeight-this.contentPane.height)/2,this.x=$n.deviceStatusBarHeightL,this.chatShowCtrl&&(this.chatShowCtrl.selectedIndex=1),this.translateSetBtn.visible=Hl.info.CHAT_TRANSLATE,0==GV.Instance.model.faceType?this.btn_face.icon=Tn.getItemURL(Uht.Chat,"face11"):this.btn_face.icon=Tn.getItemURL(Uht.Chat,"face51"),this.updateChatMsgList()}`;

// --- Legacy bundle (bundle_release-ad60bfe795.js, 4.1.12.0).

const LOAD_HANDLER_HEAD_LEGACY = String.raw`__worldBossLoadHandler(t){let e=t.readBody(XH),i=G$.Instance.currentPlayerModel.playerInfo.userId;`;
const LOAD_HANDLER_STASH_LEGACY = String.raw`try{var n=I_t.Instance.worldBossDic[e.campaignId];n&&(n.__wbLeft={left:e.leftTime,at:G$.Instance.currentPlayerModel.sysCurTimeBySecond})}catch(o){}`;

const UPDATE_TIME_VIEW_HEAD_LEGACY = String.raw`updateTimeView(){var t=1e3*G$.Instance.currentPlayerModel.sysCurTimeBySecond;if(nq.Instance.roomInfo){var e=I_t.Instance.worldBossDic[nq.Instance.roomInfo.campaignId],i=[];`;
const UPDATE_TIME_VIEW_STASH_LEGACY = String.raw`var n=e&&e.__wbLeft;if(n&&Number(n.at)>0){var o=G$.Instance.currentPlayerModel.sysCurTimeBySecond-Number(n.at);if(o>=0&&o<300){var l=Math.floor(Number(n.left)-o);if(l>0){this._offTime=l,Laya.timer.clear(this,this.__updateSTimeHandler),Laya.timer.loop(1e3,this,this.__updateSTimeHandler);return}}}`;

const CHAT_ON_SHOW_WIND_LEGACY = String.raw`OnShowWind(){super.OnShowWind(),this.y=(zn.gameHeight-this.contentPane.height)/2,this.x=zn.deviceStatusBarHeightL,this.chatShowCtrl&&(this.chatShowCtrl.selectedIndex=1),this.translateSetBtn.visible=ld.info.CHAT_TRANSLATE,0==HF.Instance.model.faceType?this.btn_face.icon=pn.getItemURL(ynt.Chat,"face11"):this.btn_face.icon=pn.getItemURL(ynt.Chat,"face51")}`;
const CHAT_ON_SHOW_WIND_PATCHED_LEGACY = String.raw`OnShowWind(){super.OnShowWind(),this.y=(zn.gameHeight-this.contentPane.height)/2,this.x=zn.deviceStatusBarHeightL,this.chatShowCtrl&&(this.chatShowCtrl.selectedIndex=1),this.translateSetBtn.visible=ld.info.CHAT_TRANSLATE,0==HF.Instance.model.faceType?this.btn_face.icon=pn.getItemURL(ynt.Chat,"face11"):this.btn_face.icon=pn.getItemURL(ynt.Chat,"face51"),this.updateChatMsgList()}`;

function patchWorldBossClientBundle42(source) {
  let contents = String(source);
  contents = replaceOnce(contents, LOAD_HANDLER_HEAD_42,
    LOAD_HANDLER_HEAD_42 + LOAD_HANDLER_STASH_42, '4.2 world boss load handler');
  contents = replaceOnce(contents, UPDATE_TIME_VIEW_HEAD_42,
    UPDATE_TIME_VIEW_HEAD_42 + UPDATE_TIME_VIEW_STASH_42, '4.2 world boss waiting-room timer');
  contents = replaceOnce(contents, CHAT_ON_SHOW_WIND_42,
    CHAT_ON_SHOW_WIND_PATCHED_42, '4.2 chat window show');
  contents = replaceOnce(contents, UPDATE_STATE_TAIL,
    UPDATE_STATE_TAIL_PATCHED, 'world boss panel entry button');
  contents = replaceOnce(contents, STATE_VALUE_OPEN,
    STATE_VALUE_OPEN_PATCHED, 'world boss panel state label');
  contents = replaceOnce(contents, SYNC_BOSS_HP_ARRIVE_42,
    SYNC_BOSS_HP_ARRIVE_PATCHED_42, '4.2 world boss HP sync arrive flag');
  return contents;
}

function patchWorldBossClientBundle(source) {
  let contents = String(source);
  contents = replaceOnce(contents, LOAD_HANDLER_HEAD_LEGACY,
    LOAD_HANDLER_HEAD_LEGACY + LOAD_HANDLER_STASH_LEGACY, 'legacy world boss load handler');
  contents = replaceOnce(contents, UPDATE_TIME_VIEW_HEAD_LEGACY,
    UPDATE_TIME_VIEW_HEAD_LEGACY + UPDATE_TIME_VIEW_STASH_LEGACY, 'legacy world boss waiting-room timer');
  contents = replaceOnce(contents, CHAT_ON_SHOW_WIND_LEGACY,
    CHAT_ON_SHOW_WIND_PATCHED_LEGACY, 'legacy chat window show');
  contents = replaceOnce(contents, UPDATE_STATE_TAIL,
    UPDATE_STATE_TAIL_PATCHED, 'world boss panel entry button');
  contents = replaceOnce(contents, STATE_VALUE_OPEN,
    STATE_VALUE_OPEN_PATCHED, 'world boss panel state label');
  return contents;
}

module.exports = { patchWorldBossClientBundle42, patchWorldBossClientBundle };
