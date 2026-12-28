'use strict';

// Multiplayer Blitz ("Modo Blitz"): a new game packet, C_ROOM_CAMPAIGN_BLITZ
// (8600, free: 8596 is C_FASHION_COMPOSE_ALL, 8597 is C_APPELL_EXCHANGE,
// 8598/8599 are warfield/cross-realm, 8604/8605/8608/8609 are used). The
// sender gets a sendRoomCampaignBlitz() next to sendStartCampaignScene, and
// the PVE room panel (Wtt in the legacy bundle, nnt in 4.2) gets a
// "Modo Blitz" button next to the Começar (Start) button. The button follows
// the Start button's rules: visible only to the room owner, enabled only
// when every other member is ready (roomInfo.allPlayerReader already
// excludes the master, so solo rooms are always enabled and duo rooms
// unlock when the other player clicks Pronto). The server is authoritative:
// it re-checks the gate and the per-member Recompensa Tentativa (isNoGet)
// choice, so the client button is only a convenience. No second
// "Sem recompensas" toggle is created: the Blitz reads the existing
// Recompensa Tentativa checkbox (this.model.isNoGet).
//
// Two bundle families, like the fashion patch: the legacy bundle (4.1.12.0,
// sender uC over vZ/Bn, panel Wtt, sound enum `on`) and the 4.2 bundle
// (sender hC over U1/Wn, panel nnt, sound enum `_n`). The refresh and
// methods anchors are identical in both; only the sender class/message and
// the constructor sound enum differ.
const ROOM_BLITZ_SENDERS = Object.freeze([
  Object.freeze({
    id: 'legacy',
    request: 'static sendStartCampaignScene(t=0,e=0,i=null,s=!1,n=!1){var a=new oC;1==e&&(a.paraInt1=e),a.paraBool1=s,a.paraInt2=t,a.isCross=n,vZ.Instance.send(Bn.U_C_CAMPAIGN_ENTER,a)',
    patched: 'static sendRoomCampaignBlitz(t=!1){var a=new oC,n=Math.floor(Date.now()%2000000000),p=Number(window.__roomBlitzNonce)||0,q=Math.max(n,p+1);q>2147483647&&(q=1),window.__roomBlitzNonce=q,a.paraInt1=q,a.paraBool1=!!t,vZ.Instance.send(8600,a)}static sendStartCampaignScene(t=0,e=0,i=null,s=!1,n=!1){var a=new oC;1==e&&(a.paraInt1=e),a.paraBool1=s,a.paraInt2=t,a.isCross=n,vZ.Instance.send(Bn.U_C_CAMPAIGN_ENTER,a)',
    senderClass: 'uC',
    dialogClass: 'Kr',
  }),
  Object.freeze({
    id: '4.2',
    request: 'static sendStartCampaignScene(t=0,e=0,i=null,s=!1,n=!1){var a=new iC;1==e&&(a.paraInt1=e),a.paraBool1=s,a.paraInt2=t,a.isCross=n,U1.Instance.send(Wn.U_C_CAMPAIGN_ENTER,a)',
    patched: 'static sendRoomCampaignBlitz(t=!1){var a=new iC,n=Math.floor(Date.now()%2000000000),p=Number(window.__roomBlitzNonce)||0,q=Math.max(n,p+1);q>2147483647&&(q=1),window.__roomBlitzNonce=q,a.paraInt1=q,a.paraBool1=!!t,U1.Instance.send(8600,a)}static sendStartCampaignScene(t=0,e=0,i=null,s=!1,n=!1){var a=new iC;1==e&&(a.paraInt1=e),a.paraBool1=s,a.paraInt2=t,a.isCross=n,U1.Instance.send(Wn.U_C_CAMPAIGN_ENTER,a)',
    senderClass: 'hC',
    dialogClass: 'Zr',
  }),
]);

const ROOM_BLITZ_CTOR_REQUESTS = Object.freeze([
  'this.btnStart.soundRes=on.CAMPAIGN_READY_SOUND,this.btnStart.setCommonClickInternal(),',
  'this.btnStart.soundRes=_n.CAMPAIGN_READY_SOUND,this.btnStart.setCommonClickInternal(),',
]);
const ROOM_BLITZ_CTOR_PATCHED_SUFFIX = 'this.__initBlitzBtn(),';

const ROOM_BLITZ_REFRESH_REQUEST = 'this.btnStart.visible=e,this.btnStart.enabled=this.roomInfo.allPlayerReader,';
// STATE_COMPETEING is 2 in both bundle families (legacy DI and 4.2 yI), so
// compare against the number instead of a bundle-specific enum. The button
// is re-glued below Começar on every refresh so it follows the layout.
const ROOM_BLITZ_REFRESH_PATCHED = 'this.btnStart.visible=e,this.btnStart.enabled=this.roomInfo.allPlayerReader,this.btn_blitz&&(this.btn_blitz.visible=e&&this.roomInfo.roomType===0&&this.roomInfo.capacity>=2&&this.roomInfo.capacity<=4,this.btn_blitz.enabled=this.roomInfo.allPlayerReader,this.btn_blitz.x=this.btnStart.x,this.btn_blitz.y=this.btnStart.y+this.btnStart.height+8),';

// Recreate the exact FairyGUI component used by the existing Começar button
// so the Blitz action inherits its original background, border, font and
// states. The button is created once per panel lifetime; its click listener
// is re-attached on every init, and its visibility/enabled state is synced
// in refreshOptBtn next to btnStart. It sits directly BELOW Começar (same x
// and width): Começar spans the panel width, so placing Blitz to its left
// pushed it off-panel and on top of the other controls.
const ROOM_BLITZ_METHODS_REQUEST = '__pveStartClick(t,e){if(this.roomInfo&&t){';
function roomBlitzMethods(senderClass, dialogClass) {
  return '__initBlitzBtn(){if(!this.btn_blitz||this.btn_blitz.isDisposed){this.btn_blitz=null;let b=null;try{let u=this.btnStart&&this.btnStart.resourceURL;u&&(b=fgui.UIPackage.createObjectFromURL(u))}catch(e){}if(!b){try{b=fgui.UIPackage.createObject("Dialog","Btn_2red")}catch(e){}}if(!b)return;this.btn_blitz=b;b.title="Modo Blitz";b.height=this.btnStart.height;this.addChild(b)}let g=8,w=this.btnStart.width;this.btn_blitz.setSize?this.btn_blitz.setSize(w,this.btnStart.height):(this.btn_blitz.width=w,this.btn_blitz.height=this.btnStart.height);this.btn_blitz.x=this.btnStart.x;this.btn_blitz.y=this.btnStart.y+this.btnStart.height+g;this.btn_blitz.offClick(this,this.__blitzClick);this.btn_blitz.onClick(this,this.__blitzClick)}__blitzClick(){if(!this.roomInfo)return;let h=this.model.isNoGet?"Modo Blitz: a masmorra será concluída instantaneamente. Sua opção não consumirá uma tentativa diária; recompensas comuns, EXP e progresso da missão serão concedidos normalmente. Continuar?":"Modo Blitz: a masmorra será concluída instantaneamente. Sua opção usará uma tentativa diária, se disponível. Recompensas comuns, EXP e progresso da missão serão concedidos normalmente. Continuar?";'+dialogClass+'.Instance.Show(null,null,null,h,null,null,this.__blitzConfirm.bind(this))}__blitzConfirm(t){t&&' + senderClass + '.sendRoomCampaignBlitz(this.model.isNoGet)}__pveStartClick(t,e){if(this.roomInfo&&t){';
}

function replaceOnce(contents, nativeText, patchedText, label) {
  const occurrences = contents.split(nativeText).length - 1;
  if (occurrences === 0 && contents.includes(patchedText)) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label} client hook, found ${occurrences}`);
  }
  return contents.replace(nativeText, patchedText);
}

function patchMultiplayerCampaignBlitzClientBundle(source) {
  let contents = String(source);
  if (contents.includes('sendRoomCampaignBlitz')) return contents;
  const senderMatches = ROOM_BLITZ_SENDERS.filter(({ request }) => contents.includes(request));
  if (senderMatches.length === 0) {
    // A minimal fragment (the sender-only test) has no room sender and is
    // left alone. A full bundle has exactly one; a bundle with a sender but
    // missing panel anchors is a shape change that must fail loudly.
    return contents;
  }
  if (senderMatches.length !== 1) {
    throw new Error(`Expected one supported room Blitz sender, found ${senderMatches.length}`);
  }
  const sender = senderMatches[0];
  contents = replaceOnce(contents, sender.request, sender.patched, 'room Blitz packet sender');
  const ctorMatches = ROOM_BLITZ_CTOR_REQUESTS.filter((anchor) => contents.includes(anchor));
  const refreshPresent = contents.includes(ROOM_BLITZ_REFRESH_REQUEST);
  const methodsPresent = contents.includes(ROOM_BLITZ_METHODS_REQUEST);
  if (ctorMatches.length === 0 && !refreshPresent && !methodsPresent) {
    if (contents.length > 100000) throw new Error('Room Blitz sender found, but PVE room panel hooks are missing');
    return contents;
  }
  if (ctorMatches.length !== 1 || !refreshPresent || !methodsPresent) {
    throw new Error(`Expected all room Blitz panel hooks, found ctor ${ctorMatches.length}, refresh ${refreshPresent ? 1 : 0}, methods ${methodsPresent ? 1 : 0}`);
  }
  contents = replaceOnce(contents, ctorMatches[0],
    ctorMatches[0] + ROOM_BLITZ_CTOR_PATCHED_SUFFIX, 'room Blitz button init');
  contents = replaceOnce(contents, ROOM_BLITZ_REFRESH_REQUEST,
    ROOM_BLITZ_REFRESH_PATCHED, 'room Blitz button state refresh');
  contents = replaceOnce(contents, ROOM_BLITZ_METHODS_REQUEST,
    roomBlitzMethods(sender.senderClass, sender.dialogClass), 'room Blitz button methods');
  return contents;
}

module.exports = { patchMultiplayerCampaignBlitzClientBundle };
