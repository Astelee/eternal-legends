'use strict';

const DEFAULT_BATTLE_PROTECTION_SELECTION = String.raw`setDefaultItem(){let t=kZ.instance.battleGuardItemList,e=t.length,i=0;for(let s=1;s<=e;s++)t[s-1].level>i&&(i=t[s-1].level,kZ.instance.selectedType=s,kZ.instance.selectedTemplateId=t[s-1].templateId);this._currentSelecetItem=this["item"+kZ.instance.selectedType]}`;
const PRESERVE_BATTLE_PROTECTION_SELECTION = String.raw`setDefaultItem(){let t=kZ.instance.battleGuardItemList,e=t.length,n=Number(kZ.instance._battleProtectionUserSelectedTemplateId||window.__wtuBattleProtectionSelectedTemplateId||localStorage.getItem("wtu.battleProtection.selectedTemplateId")),i=0;if(n>0)for(let s=0;s<e;s++)if(Number(t[s]&&t[s].templateId)===n){i=s+1;break}if(!i){let s=-1;for(let n=0;n<e;n++){let r=Number(t[n]&&t[n].level)||0;r>s&&(s=r,i=n+1)}if(!(n>0)){n=i?Number(t[i-1].templateId):0,kZ.instance._battleProtectionUserSelectedTemplateId=n,window.__wtuBattleProtectionSelectedTemplateId=n,n?localStorage.setItem("wtu.battleProtection.selectedTemplateId",String(n)):localStorage.removeItem("wtu.battleProtection.selectedTemplateId")}}i>0?(kZ.instance.selectedType=i,kZ.instance.selectedTemplateId=t[i-1].templateId,this._currentSelecetItem=this["item"+i]):(kZ.instance.selectedType=0,kZ.instance.selectedTemplateId=0,this._currentSelecetItem=null)}`;
const DEFAULT_BATTLE_PROTECTION_SELECTION_42 = String.raw`setDefaultItem(){let t=j1.instance.battleGuardItemList,e=t.length,i=0;for(let s=1;s<=e;s++)t[s-1].level>i&&(i=t[s-1].level,j1.instance.selectedType=s,j1.instance.selectedTemplateId=t[s-1].templateId);this._currentSelecetItem=this["item"+j1.instance.selectedType]}`;
const PRESERVE_BATTLE_PROTECTION_SELECTION_42 = String.raw`setDefaultItem(){let t=j1.instance.battleGuardItemList,e=t.length,n=Number(j1.instance._battleProtectionUserSelectedTemplateId||window.__wtuBattleProtectionSelectedTemplateId||localStorage.getItem("wtu.battleProtection.selectedTemplateId")),i=0;if(n>0)for(let s=0;s<e;s++)if(Number(t[s]&&t[s].templateId)===n){i=s+1;break}if(!i){let s=-1;for(let n=0;n<e;n++){let r=Number(t[n]&&t[n].level)||0;r>s&&(s=r,i=n+1)}if(!(n>0)){n=i?Number(t[i-1].templateId):0,j1.instance._battleProtectionUserSelectedTemplateId=n,window.__wtuBattleProtectionSelectedTemplateId=n,n?localStorage.setItem("wtu.battleProtection.selectedTemplateId",String(n)):localStorage.removeItem("wtu.battleProtection.selectedTemplateId")}}i>0?(j1.instance.selectedType=i,j1.instance.selectedTemplateId=t[i-1].templateId,this._currentSelecetItem=this["item"+i]):(j1.instance.selectedType=0,j1.instance.selectedTemplateId=0,this._currentSelecetItem=null)}`;
const BATTLE_GUARD_ITEM_SELECTION_CLICK = String.raw`kZ.instance.selectedTemplateId=e.info.templateId,kZ.instance.selectedType=t):i.selectedStatus=0`;
const BATTLE_GUARD_ITEM_SELECTION_CLICK_WITH_STABLE_SELECTION = String.raw`kZ.instance.selectedTemplateId=e.info.templateId,kZ.instance.selectedType=t,kZ.instance._battleProtectionUserSelectedTemplateId=Number(e.info.templateId),window.__wtuBattleProtectionSelectedTemplateId=Number(e.info.templateId),localStorage.setItem("wtu.battleProtection.selectedTemplateId",String(e.info.templateId))):i.selectedStatus=0`;
const NATIVE_SOCKET_ACTION = String.raw`else rn.Instance.sendNotification(Le.DOUBLE_CLICK,this._info)`;
const CONNECTED_NATIVE_SOCKET_ACTION = String.raw`else{let t=G$.Instance.currentPlayerModel.playerInfo.battleGuardInfo,e=this._info,i=-1,s=-1;if(t)for(let n=0;n<6&&i<0;n++){let a=t.getSocketInfo(2,n);if(!a||a.state!==1)continue;for(let r=0;r<3;r++)if(!(Number(a.itemList[r])>0)&&!a.existSameGoods(e.templateId,r)){i=n,s=r;break}}if(i>=0)G$.Instance.sendAddBattleGem(2,i,s,e);else{let i=-1;if(t)for(let s=0;s<2;s++){let n=t.getSocketInfo(2,s);if(!n||n.state!==1){i=s;break}}i>=0?(G$.Instance.sendOpenBattleItem(2,i),a6.Instance.show("An elemental grid is opening. Click Socket again after it refreshes to install the crystal.")):a6.Instance.show("No open elemental socket is available. Open another grid in Battle Protection first.")}}`;

const BATTLE_GUARD_ITEM_CLICK_42 = String.raw`this.updateCurrentView(j1.instance.selectedGuardInfo)}battleGuardSkillBtnHandler()`;
const BATTLE_GUARD_ITEM_SELECTION_CLICK_42 = String.raw`j1.instance.selectedTemplateId=e.info.templateId,j1.instance.selectedType=t):i.selectedStatus=0`;
const BATTLE_GUARD_ITEM_SELECTION_CLICK_WITH_STABLE_SELECTION_42 = String.raw`j1.instance.selectedTemplateId=e.info.templateId,j1.instance.selectedType=t,j1.instance._battleProtectionUserSelectedTemplateId=Number(e.info.templateId),window.__wtuBattleProtectionSelectedTemplateId=Number(e.info.templateId),localStorage.setItem("wtu.battleProtection.selectedTemplateId",String(e.info.templateId))):i.selectedStatus=0`;
const BATTLE_GUARD_ATTRIBUTE_VIEW_42 = String.raw`updateAttributeView(){this._totalValue=[0,0,0,0,0,0,0];for(let t=14;t<=20;t++)j1.instance.allAttribute[t]&&(this._totalValue[t-14]+=j1.instance.allAttribute[t]);for(let t=1;t<=7;t++)this["valueTxt"+(t-1)].setVar("property",""+this._totalValue[t-1]).flushVars();let t=j1.instance.battleGuardItemList;t=ir.sortOn(t,"star",er.NUMERIC),t.length>0&&(j1.instance.currentStar=t[0].star),this.battleGuardSkillBtn.icon=j1.instance.getActiveStarSkillIcon()}`;
const BATTLE_GUARD_ATTRIBUTE_VIEW_WITH_CRYSTALS_42 = String.raw`updateAttributeView(){this._totalValue=[0,0,0,0,0,0,0];let e=g3.Instance.thane.battleGuardInfo,i=e&&e.getAllPoint?e.getAllPoint():[];for(let t=14;t<=20;t++)this._totalValue[t-14]=(Number(j1.instance.allAttribute[t])||0)+(Number(i[t-14])||0);for(let t=1;t<=7;t++)this["valueTxt"+(t-1)].setVar("property",""+this._totalValue[t-1]).flushVars();let t=j1.instance.battleGuardItemList;t=ir.sortOn(t,"star",er.NUMERIC),t.length>0&&(j1.instance.currentStar=t[0].star),this.battleGuardSkillBtn.icon=j1.instance.getActiveStarSkillIcon()}`;
const BATTLE_GUARD_SOCKET_PANEL_INIT_42 = String.raw`window.__wtuBattleGuardSocketPanel||(window.__wtuBattleGuardSocketPanel=(()=>{let r=null,s=null,k=null;const m=()=>J2.Instance.thane.battleGuardInfo||g3.Instance.thane.battleGuardInfo;const close=()=>{if(k){clearInterval(k);k=null}if(r){r.remove();r=null}};const el=(tag,cls,txt)=>{let n=document.createElement(tag);if(cls)n.className=cls;if(txt!=null)n.textContent=txt;return n};const open=(info)=>{close();if(!info)return;let type=Number(info.type),pos=Number(info.pos);s={type:type,pos:pos,slot:-1};J2.Instance.thane.selectGuardSocketInfo=info;g3.Instance.thane.selectGuardSocketInfo=info;let style=document.getElementById('wtu-bg-socket-style');if(!style){style=document.createElement('style');style.id='wtu-bg-socket-style';style.textContent='#wtu-bg-socket{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.68);font:20px Arial,sans-serif;color:#f5dfb1}#wtu-bg-socket .panel{box-sizing:border-box;width:min(760px,92vw);max-height:88vh;overflow:auto;background:linear-gradient(145deg,#4a2d18,#1e120c);border:4px solid #9a6d2c;border-radius:16px;box-shadow:0 12px 40px #000;padding:22px}#wtu-bg-socket .head{display:flex;justify-content:space-between;align-items:center;font-size:30px;color:#ffe4a0;border-bottom:1px solid #a47738;padding-bottom:12px}#wtu-bg-socket .close{background:#622313;color:#fff4d2;border:2px solid #d59a3d;border-radius:10px;font-size:24px;padding:4px 14px;cursor:pointer}#wtu-bg-socket .intro{color:#eacb8d;margin:14px 0 18px;font-size:17px}#wtu-bg-socket .slot{display:grid;grid-template-columns:1fr auto auto;gap:12px;align-items:center;margin:10px 0;padding:14px;background:rgba(0,0,0,.35);border:1px solid #805b2b;border-radius:10px}#wtu-bg-socket .slotname{font-size:20px;color:#ffe3a2}#wtu-bg-socket .slotvalue{font-size:16px;color:#eee0c4;margin-top:5px}#wtu-bg-socket button.action{background:linear-gradient(#a75314,#6f280e);color:#fff1c8;border:2px solid #dfaa4d;border-radius:8px;padding:9px 13px;font-size:16px;cursor:pointer}#wtu-bg-socket button.action:disabled{opacity:.45;cursor:default}#wtu-bg-socket .status{min-height:26px;margin-top:16px;color:#9be29a;font-size:16px}#wtu-bg-socket .foot{margin-top:10px;color:#c9b18a;font-size:14px}#wtu-bg-socket .headtitle small{display:block;color:#ccb588;font-size:15px;margin-top:6px}';document.head.appendChild(style)}r=el('div','','');r.id='wtu-bg-socket';let p=el('div','panel',''),h=el('div','head',''),title=el('div','headtitle','Battle Protection Crystals'),sub=el('small','',((B.Instance.GetTranslation('BattleGuardItemNames')||'').split(',')[type===1?0:pos+1]||''));title.appendChild(sub);let x=el('button','close','×');x.onclick=close;h.append(title,x);p.appendChild(h);let intro=el('div','intro','Select a slot to insert a crystal, or remove or replace an installed crystal.');p.appendChild(intro);let list=el('div','slots','');p.appendChild(list);let status=el('div','status','');p.appendChild(status);let foot=el('div','foot','To insert or replace, choose the slot here, then select a matching resistance crystal in your bag and press Socket.');p.appendChild(foot);r.appendChild(p);document.body.appendChild(r);const draw=()=>{if(!r)return;let current=m(),live=current&&current.getSocketInfo(type,pos);if(!live)return;J2.Instance.thane.selectGuardSocketInfo=live;g3.Instance.thane.selectGuardSocketInfo=live;list.textContent='';if(Number(live.state)!==1){let row=el('div','slot',''),a=el('div','',''),nm=el('div','slotname','Elemental crystal grid'),val=el('div','slotvalue','This grid is closed. Opening may consume its configured unlock item.');a.append(nm,val);let b=el('button','action','Open grid');b.onclick=()=>{J2.Instance.sendOpenBattleItem(type,pos);status.textContent='Opening grid…'};row.append(a,b);list.appendChild(row);return}for(let i=0;i<3;i++){let row=el('div','slot',''),a=el('div','',''),nm=el('div','slotname','Crystal slot '+(i+1)),gem=live.getTempByPos(i),label=gem?(gem.DescriptionLang||gem.name||('Crystal '+Number(live.itemList[i]||0))):'Empty';let val=el('div','slotvalue',label);a.append(nm,val);row.appendChild(a);if(gem){let remove=el('button','action','Remove');remove.onclick=()=>{if(remove.dataset.confirm==='1'){remove.disabled=true;J2.Instance.sendRemoveBattleGem(type,pos,i);s={type:type,pos:pos,slot:i,replace:false};status.textContent='Removing crystal…'}else{remove.dataset.confirm='1';remove.textContent='Confirm remove'}};let replace=el('button','action','Replace');replace.onclick=()=>{if(replace.dataset.confirm==='1'){replace.disabled=true;s={type:type,pos:pos,slot:i,replace:true};window.__wtuBattleGuardSocketTarget=s;J2.Instance.sendRemoveBattleGem(type,pos,i);status.textContent='Removing crystal. Select its replacement from your bag after the slot refreshes.';close()}else{replace.dataset.confirm='1';replace.textContent='Confirm replace'}};row.append(remove,replace)}else{let choose=el('button','action','Select slot');choose.onclick=()=>{s={type:type,pos:pos,slot:i,replace:false};window.__wtuBattleGuardSocketTarget=s;status.textContent='Slot selected. Choose a matching crystal in your bag and press Socket.';close();Va.Instance.show('Slot selected. Choose a matching resistance crystal in your bag and press Socket.')};let spacer=el('span','','');row.append(choose,spacer)}list.appendChild(row)}};draw();k=setInterval(draw,400);r.addEventListener('click',e=>{if(e.target===r)close()})};return{open:open,close:close}})());`;
const BATTLE_GUARD_ITEM_CLICK_WITH_SOCKET_42 = String.raw`this.updateCurrentView(j1.instance.selectedGuardInfo),this.showCrystalSocketPrompt(t,j1.instance.selectedType)}showCrystalSocketPrompt(e,t){let n=document.getElementById("wtu-bg-open-prompt");if(n&&n.remove(),n=document.createElement("button"),n.id="wtu-bg-open-prompt",n.type="button",n.textContent="Open",n.style.cssText="position:fixed;z-index:2147482000;transform:translate(-50%,-100%);padding:7px 19px;border:2px solid #dfaa4d;border-radius:8px;background:linear-gradient(#a75314,#6f280e);box-shadow:0 3px 12px #000;color:#fff1c8;font: bold 16px Arial,sans-serif;cursor:pointer",document.body.appendChild(n),e){let o=document.querySelector("canvas"),i=o&&o.getBoundingClientRect(),r=Number(e.stageX??e.clientX),s=Number(e.stageY??e.clientY);if(i&&Number.isFinite(r)&&Number.isFinite(s)){let a=Number(Laya.stage.width)||1334,c=Number(Laya.stage.height)||750;n.style.left=i.left+r/a*i.width+"px",n.style.top=i.top+s/c*i.height-8+"px"}else if(Number.isFinite(Number(e.clientX))&&Number.isFinite(Number(e.clientY)))n.style.left=Number(e.clientX)+"px",n.style.top=Number(e.clientY)-8+"px";else n.style.left="50%",n.style.top="28%"}else n.style.left="50%",n.style.top="28%";n.onclick=i=>{i.stopPropagation(),n.remove(),document.removeEventListener("pointerdown",o,true),this.openCrystalSocket(t)};let o=i=>{i.target!==n&&!n.contains(i.target)&&n.isConnected&&(n.remove(),document.removeEventListener("pointerdown",o,true))};document.addEventListener("pointerdown",o,true)}openCrystalSocket(t){${BATTLE_GUARD_SOCKET_PANEL_INIT_42}let e=J2.Instance.thane.battleGuardInfo||g3.Instance.thane.battleGuardInfo;if(!e)return;let i=7===Number(t)?e.getSocketInfo(1,0):e.getSocketInfo(2,Number(t)-1);i&&(J2.Instance.thane.selectGuardSocketInfo=i,g3.Instance.thane.selectGuardSocketInfo=i,window.__wtuBattleGuardSocketPanel.open(i))}battleGuardSkillBtnHandler()`;
const NATIVE_SOCKET_ACTION_42 = String.raw`else cn.Instance.sendNotification(Ee.DOUBLE_CLICK,this._info)`;
const CONNECTED_NATIVE_SOCKET_ACTION_42 = String.raw`else{let e=this._info,n=Number(e.templateInfo.Property1),s=window.__wtuBattleGuardSocketTarget,t=s&&Number(s.type),p=s&&Number(s.pos),a=s&&Number(s.slot),g=J2.Instance.thane.battleGuardInfo||g3.Instance.thane.battleGuardInfo;if(!s||!Number.isInteger(a)||a<0||a>2)return void Va.Instance.show("Open Battle Protection and select a crystal slot first.");let i=g&&g.getSocketInfo(t,p);if(!i)return void Va.Instance.show("That Battle Protection slot is unavailable.");J2.Instance.thane.selectGuardSocketInfo=i;g3.Instance.thane.selectGuardSocketInfo=i;let v=1===t?100===n:[101,102,103,104,105,106].includes(n);if(!v)return void Va.Instance.show(B.Instance.GetTranslation("cell.mediator.playerbag.PlayerBagCellDropMediator.command02"));if(Number(i.state)!==1)return void J2.Instance.sendOpenBattleItem(t,p);if(Number(i.itemList[a])>0)return void Va.Instance.show(s.replace?"Wait for the current crystal to be removed before inserting its replacement.":"Remove the crystal in this slot before inserting another one.");if(t===2&&i.existSameGoods(e.templateId,a))return void Va.Instance.show(B.Instance.GetTranslation("PlayerManager.sendAddBattleGemTip01"));J2.Instance.sendAddBattleGem(t,p,a,e);window.__wtuBattleGuardSocketTarget=null}`;

function patchBattleProtectionSelection(contents, defaultSelection, preservedSelection, itemClick, itemClickWithStableSelection, label) {
  if (!contents.includes(preservedSelection)) {
    const occurrences = contents.split(defaultSelection).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one ${label} selector default, found ${occurrences}`);
    }
    contents = contents.replace(defaultSelection, preservedSelection);
  }
  if (!contents.includes(itemClickWithStableSelection)) {
    const occurrences = contents.split(itemClick).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one ${label} item selection handler, found ${occurrences}`);
    }
    contents = contents.replace(itemClick, itemClickWithStableSelection);
  }
  return contents;
}

function patchBattleProtectionClientBundle(source) {
  let contents = patchBattleProtectionSelection(
    String(source),
    DEFAULT_BATTLE_PROTECTION_SELECTION,
    PRESERVE_BATTLE_PROTECTION_SELECTION,
    BATTLE_GUARD_ITEM_SELECTION_CLICK,
    BATTLE_GUARD_ITEM_SELECTION_CLICK_WITH_STABLE_SELECTION,
    'Battle Protection',
  );

  if (!contents.includes(CONNECTED_NATIVE_SOCKET_ACTION)) {
    const socketActions = contents.split(NATIVE_SOCKET_ACTION).length - 1;
    if (socketActions !== 1) {
      throw new Error(`Expected one native crystal Socket action, found ${socketActions}`);
    }
    contents = contents.replace(NATIVE_SOCKET_ACTION, CONNECTED_NATIVE_SOCKET_ACTION);
  }
  return contents;
}

function patchBattleProtectionClientBundle42(source) {
  let contents = patchBattleProtectionSelection(
    String(source),
    DEFAULT_BATTLE_PROTECTION_SELECTION_42,
    PRESERVE_BATTLE_PROTECTION_SELECTION_42,
    BATTLE_GUARD_ITEM_SELECTION_CLICK_42,
    BATTLE_GUARD_ITEM_SELECTION_CLICK_WITH_STABLE_SELECTION_42,
    '4.2 Battle Protection',
  );
  if (!contents.includes(BATTLE_GUARD_ATTRIBUTE_VIEW_WITH_CRYSTALS_42)) {
    const occurrences = contents.split(BATTLE_GUARD_ATTRIBUTE_VIEW_42).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one 4.2 Battle Protection stat display, found ${occurrences}`);
    }
    contents = contents.replace(
      BATTLE_GUARD_ATTRIBUTE_VIEW_42,
      BATTLE_GUARD_ATTRIBUTE_VIEW_WITH_CRYSTALS_42,
    );
  }

  if (!contents.includes(BATTLE_GUARD_ITEM_CLICK_WITH_SOCKET_42)) {
    const occurrences = contents.split(BATTLE_GUARD_ITEM_CLICK_42).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one 4.2 Battle Protection item click handler, found ${occurrences}`);
    }
    contents = contents.replace(BATTLE_GUARD_ITEM_CLICK_42, BATTLE_GUARD_ITEM_CLICK_WITH_SOCKET_42);
  }

  if (!contents.includes(CONNECTED_NATIVE_SOCKET_ACTION_42)) {
    const occurrences = contents.split(NATIVE_SOCKET_ACTION_42).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one 4.2 crystal Socket action, found ${occurrences}`);
    }
    contents = contents.replace(NATIVE_SOCKET_ACTION_42, CONNECTED_NATIVE_SOCKET_ACTION_42);
  }
  return contents;
}

module.exports = { patchBattleProtectionClientBundle, patchBattleProtectionClientBundle42 };
