'use strict';

const NATIVE_KEY_CHEST_CONFIRMATION = 'if(this._preFrameIsClose=!1,0==h)x6.Instance.ShowWind(Ent.IconAlertHelperWnd,{data:[this.__callServerSccess,r,o],content:[i,s,n,a]});else if(2==h)';
const CUSTOM_KEY_CHEST_CONFIRMATION = `if(this._preFrameIsClose=!1,0==h){window.__wartuneCampaignChestConfirm||(window.__wartuneCampaignChestConfirm=function(title,content,mapId,nodeId,callback){var doc=window.document,old=doc.getElementById("wartune-campaign-chest-confirm");if(old&&old.parentNode)old.parentNode.removeChild(old);var overlay=doc.createElement("div");overlay.id="wartune-campaign-chest-confirm";overlay.setAttribute("role","presentation");overlay.style.cssText="position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:18px;box-sizing:border-box;background:rgba(0,0,0,.72);font-family:Arial,sans-serif;pointer-events:auto";var panel=doc.createElement("div");panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");panel.setAttribute("aria-labelledby","wartune-campaign-chest-title");panel.style.cssText="position:relative;width:min(540px,calc(100vw - 36px));box-sizing:border-box;padding:28px 30px 24px;border:2px solid #b7833f;border-radius:12px;background:linear-gradient(160deg,#392316 0%,#17100d 62%,#26180f 100%);box-shadow:0 0 0 4px rgba(22,12,7,.88),0 12px 48px rgba(0,0,0,.8);color:#ffe2ad;text-align:center";var heading=doc.createElement("div");heading.id="wartune-campaign-chest-title";heading.textContent=String(title||"Open treasure chest");heading.style.cssText="padding:0 30px 15px;color:#ffd47b;font-size:26px;font-weight:700;text-shadow:0 2px 3px #000";var closeButton=doc.createElement("button");closeButton.type="button";closeButton.setAttribute("aria-label","Cancel");closeButton.textContent="×";closeButton.style.cssText="position:absolute;right:9px;top:7px;width:38px;height:38px;border:1px solid #b7833f;border-radius:50%;background:#6f2716;color:#ffe2ad;font-size:28px;line-height:28px;cursor:pointer";var message=doc.createElement("div");message.textContent=String(content||"Open this treasure chest?");message.style.cssText="padding:15px 6px 26px;border-top:1px solid rgba(218,166,89,.42);font-size:20px;line-height:1.45;color:#fff0d3";var actions=doc.createElement("div");actions.style.cssText="display:flex;justify-content:center;gap:18px;flex-wrap:wrap";var cancel=doc.createElement("button");cancel.type="button";cancel.textContent="Cancel";cancel.style.cssText="min-width:145px;padding:12px 24px;border:1px solid #a78344;border-radius:6px;background:linear-gradient(#537d1d,#31520c);color:#fff1d0;font-size:19px;font-weight:700;cursor:pointer";var confirm=doc.createElement("button");confirm.type="button";confirm.textContent="Use Key & Open";confirm.style.cssText="min-width:175px;padding:12px 24px;border:1px solid #d49c48;border-radius:6px;background:linear-gradient(#d86b20,#9d3111);color:#fff1d0;font-size:19px;font-weight:700;cursor:pointer";var closed=!1;function finish(accepted){if(closed)return;closed=!0;doc.removeEventListener("keydown",onKey);if(overlay.parentNode)overlay.parentNode.removeChild(overlay);if(typeof callback==="function")callback(!!accepted,mapId,nodeId)}function onKey(ev){if(ev.key==="Escape"){ev.preventDefault();finish(!1)}}closeButton.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();finish(!1)});cancel.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();finish(!1)});confirm.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();finish(!0)});overlay.addEventListener("click",function(ev){ev.stopPropagation();if(ev.target===overlay)finish(!1)});actions.appendChild(cancel);actions.appendChild(confirm);panel.appendChild(heading);panel.appendChild(closeButton);panel.appendChild(message);panel.appendChild(actions);overlay.appendChild(panel);(doc.body||doc.documentElement).appendChild(overlay);doc.addEventListener("keydown",onKey);cancel.focus()});window.__wartuneCampaignChestConfirm(i,s,r,o,this.__callServerSccess.bind(this))}else if(2==h)`;

const NATIVE_PORTAL_INITIAL_FRAME = 'this._frame?this.gotoAndPlayCall(this._frame):this.gotoAndPlayCall(sj.randomFrame)';
const PORTAL_INITIAL_FRAME = 'this._info&&this._info.sonType==2336?this.gotoAndPlayCall(this._info.info.state==Bl.STATE2?"state2":"state1"):this._frame?this.gotoAndPlayCall(this._frame):this.gotoAndPlayCall(sj.randomFrame)';

const NATIVE_PORTAL_ACTIVATION_UPDATE = 'n.info.state=s,n.info.types==zl.WORLD_BOSS_NOT_PASS';
const PORTAL_ACTIVATION_UPDATE = 'n.info.state!=s&&n.sonType==2336&&n.nodeView&&(s==Bl.STATE2?n.nodeView.gotoAndPlayCall("state2"):s==Bl.EXIST&&n.nodeView.gotoAndPlayCall("state1")),n.info.state=s,n.info.types==zl.WORLD_BOSS_NOT_PASS';

const NATIVE_CHEST_DESTROYED_VIEW = 't==Bl.DESTROYED?this.visible=!1:this.visible=!0;this.active=this.visible';
const CHEST_DESTROYED_VIEW = 't==Bl.DESTROYED?(this.visible&&!this._localChestCloseAnimating&&(this._localChestCloseAnimating=!0,this.mouseEnabled=!1,Laya.Tween.clearAll(this),Laya.Tween.to(this,{scaleX:.12,scaleY:.12,alpha:0},460,null,Laya.Handler.create(this,function(){this.visible=!1,this.active=!1,this._localChestCloseAnimating=!1,this.mouseEnabled=!0,this.scale(1,1),this.alpha=1})))):this.visible=!0;this.active=this.visible';

const NATIVE_BATTLE_DROP_CHEST = '__battleInfoResultHandler(t){let e,i,s,n=t.readBody(qG),a=[],r=n.baseItem.length;for(let t=0;t<r;t++){s=n.baseItem[t];let e=new g_t;e.templateId=s.templateId,e.count=s.count,a.push(e)}if(r>0&&(e=n.signId,i=new Laya.Point(n.posX,n.posY)),a.length>0&&this.mapModel){';
const BATTLE_DROP_CHEST = '__battleInfoResultHandler(t){let e,i,s,n=t.readBody(qG),a=[],r=n.baseItem.length;for(let t=0;t<r;t++){s=n.baseItem[t];let e=new g_t;e.templateId=s.templateId,e.count=s.count,Number(e.templateId)>0&&Number(e.count)>0&&e.templateInfo&&String(e.templateInfo.Icon||"").trim().length>0&&a.push(e)}if(a.length>0&&String(n.signId||"").trim().length>0&&(e=n.signId,i=new Laya.Point(n.posX,n.posY)),a.length>0&&e&&this.mapModel){';

function replaceOnce(contents, nativeText, patchedText, label) {
  if (contents.includes(patchedText)) return contents;
  const occurrences = contents.split(nativeText).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label} client hook, found ${occurrences}`);
  }
  return contents.replace(nativeText, patchedText);
}

function patchCampaignChestConfirmationClientBundle(contents) {
  let patched = replaceOnce(contents, NATIVE_KEY_CHEST_CONFIRMATION,
    CUSTOM_KEY_CHEST_CONFIRMATION, 'campaign confirmation');
  patched = replaceOnce(patched, NATIVE_PORTAL_INITIAL_FRAME,
    PORTAL_INITIAL_FRAME, 'portal initial animation');
  patched = replaceOnce(patched, NATIVE_PORTAL_ACTIVATION_UPDATE,
    PORTAL_ACTIVATION_UPDATE, 'portal activation animation');
  patched = replaceOnce(patched, NATIVE_CHEST_DESTROYED_VIEW,
    CHEST_DESTROYED_VIEW, 'treasure chest close animation');
  patched = replaceOnce(patched, NATIVE_BATTLE_DROP_CHEST,
    BATTLE_DROP_CHEST, 'battle drop chest validation');
  return patched;
}

module.exports = { patchCampaignChestConfirmationClientBundle };
