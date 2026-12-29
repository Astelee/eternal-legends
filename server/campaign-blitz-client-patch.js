'use strict';

const HANDLER_START = '__refreshMopupInfoHandler(t){let e=t.readBody(lz);';
const HANDLER_END = 'enterSpaceShow(t){';
const HANDLER_LOCAL = String.raw`__refreshMopupInfoHandler(t){let e=t.readBody(lz);if(!e||e.sweepType!=oy.PveSecretMopup){this.data.beginChanges(),y_t.xjy("[MopupCtrl]__refreshMopupInfoHandler",e);let i=Number(e.status)||0,s=i===1,n=Array.isArray(this.data.resultInfoList)?this.data.resultInfoList.slice():[];s&&(n=[]);let a=v=>String(v.campaignId||e.campaignId||0)+":"+String(Number(v.cIndex)||0)+":"+String(Number(v.eIndex)||0);for(let t of e.result||[]){if(!t)continue;let e=a(t),i=n.findIndex(t=>a(t)===e);i<0?n.push(t):n[i]=t}0!=e.campaignId&&(this.data.campaignId=e.campaignId),s&&(this.data.mopupEnd=!1,this.data.mopupExt=0,this.data.mopupGoods=[]),this.data.resultInfoList=n,this.data.mopupExt=n.reduce((t,e)=>t+Math.max(0,Number(e&&e.gp)||0),0),e.result&&e.result.length>0&&(this.data.mopupRemainTime=e.result[e.result.length-1].time||this.data.mopupRemainTime),e.status===10&&(this.data.mopupExt=e.totalGp||0),e.dropItems&&e.dropItems.length>0&&(this.data.mopupGoods=e.dropItems.map(t=>({...t})));if(e.status){var r="";switch(e.status){case 1:if(!this.view)return void y_t.error("[MopupCtrl] 界面未打开");this.view.setPage(!0);break;case 2:r=B.Instance.GetTranslation("mopup.MopupManager.mopupTipData01"),a6.Instance.show(r);break;case 3:r=B.Instance.GetTranslation("mopup.MopupManager.mopupTipData02"),a6.Instance.show(r);break;case 4:break;case 6:r=B.Instance.GetTranslation("mopup.MopupManager.mopupTipData03"),a6.Instance.show(r);break;case 7:break;case 9:return;case 10:this.data.mopupEnd=!0,e.result&&e.result.length>0&&(1==e.result[e.result.length-1].type?this.data.mopupEnd=!0:2==e.result[e.result.length-1].type?this.data.mopupEnd=!1:this.data.mopupEnd=!0),Laya.timer.once(1e3,this,()=>{e.sweepType===oy.CampaignMopup?QQ.Instance.open(Ent.Mopup,{type:oy.CampaignMopup,state:ry.CampaignMopuping}):cd.Instance.addPkgToBuffer(t,sa.SPACE_SCENE,this.enterSpaceShow.bind(this))});break;case 11:this.data.mopupEnd=!0,this.data.isNormalEnd=!0;break;case 12:r=B.Instance.GetTranslation("maze.MazeFrame.command01"),a6.Instance.show(r);break;case 14:r=B.Instance.GetTranslation("mopup.view.MazeMopupPrepareFrame.layerTipData2"),a6.Instance.show(r);break;case 15:this.data.mopupEnd=!0,this.data.isNormalEnd=!1}}this.data.commit()}}`;

function patchCampaignBlitzClientBundle(source) {
  const contents = String(source);
  if (contents.includes(HANDLER_LOCAL)) return contents;
  const occurrences = contents.split(HANDLER_START).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one bundled campaign Blitz result handler, found ${occurrences}`);
  }
  const start = contents.indexOf(HANDLER_START);
  const end = contents.indexOf(HANDLER_END, start + HANDLER_START.length);
  if (end < 0) throw new Error('Could not find the end of the bundled campaign Blitz result handler');
  const patched = contents.slice(0, start) + HANDLER_LOCAL + contents.slice(end);
  if (patched.split(HANDLER_LOCAL).length - 1 !== 1) {
    throw new Error('Campaign Blitz result handler patch was not unique');
  }
  return patched;
}

function replaceOnce42(contents, native, patched, label) {
  const occurrences = contents.split(native).length - 1;
  if (occurrences === 1) return contents.replace(native, patched);
  if (occurrences === 0 && contents.includes(patched)) return contents;
  throw new Error(`Expected one 4.2 ${label} client hook, found ${occurrences}`);
}

// 4.2.1.0 live bundle: the campaign panel (PveCampaignWnd) enables the Blitz
// button only when the selected campaign is OVER_CAMPAIGN (cleared), and
// shows "Desbloqueia após a primeira conclusão" otherwise. Blitz is now
// allowed on any campaign the player can already enter (OPEN_CAMPAIGN:
// prerequisite cleared, this one not yet cleared), so the button must be
// enabled for OPEN campaigns too and the tip hidden for them. The sequential
// unlock is unchanged: a NO_ACCEPT_CAMPAIGN (locked) campaign still shows
// the tip and keeps both buttons disabled.
const NATIVE_BLITZ_BUTTON_42 = 'this.btnSweep.enabled=this.model.selectCampaign.state==vT.OVER_CAMPAIGN,this.txtSweepTip.visible=this.model.selectCampaign.state!=vT.OVER_CAMPAIGN,';
const MATCHED_BLITZ_BUTTON_42 = 'this.btnSweep.enabled=this.model.selectCampaign.state==vT.OVER_CAMPAIGN||this.model.selectCampaign.state==vT.OPEN_CAMPAIGN,this.txtSweepTip.visible=this.model.selectCampaign.state!=vT.OVER_CAMPAIGN&&this.model.selectCampaign.state!=vT.OPEN_CAMPAIGN,';

function patchCampaignBlitzButtonClientBundle42(contents) {
  return replaceOnce42(contents, NATIVE_BLITZ_BUTTON_42,
    MATCHED_BLITZ_BUTTON_42, 'campaign Blitz button');
}

// 4.2.1.0 live bundle (and 4.2.0.0): the Mopup reward window enables its
// Confirmar (btnStop) button only from __mopupEnd, which runs only when the
// MOPUP_END event fires while the window is open. When a Blitz result is
// re-delivered after a reconnect, the status-10 packet is processed while the
// window is closed: the event fires with no listener, so the button stays
// disabled even though the model already says the sweep ended and the reward
// panel re-opens showing the rewards. Sync the end state when the progress
// page shows an already ended sweep, so Confirmar is clickable again. The
// sync is a no-op while a sweep is still running (mopupEnd is false then)
// and idempotent when the normal end path already ran __mopupEnd.
const NATIVE_MOPUP_SET_PAGE_42 = 'setPage(t=!1){this.model.isMopup=t,this.gMopuping.visible=t,this.gMopupPre.visible=!t,this.frameData.type==iy.CampaignMopup?this.frameData.state=t?ey.CampaignMopuping:ey.CampaignMopupPre:this.frameData.type==iy.PetCampaignMopup?this.frameData.state=t?ey.PetCampaignMopupping:ey.PetCampaignMopupPre:this.frameData.state=t?ey.MazeMopuping:ey.MazeMopupPre,t&&(this.speedImmediately(),this.__refreshMopupingList())}';
const MATCHED_MOPUP_SET_PAGE_42 = 'setPage(t=!1){this.model.isMopup=t,this.gMopuping.visible=t,this.gMopupPre.visible=!t,this.frameData.type==iy.CampaignMopup?this.frameData.state=t?ey.CampaignMopuping:ey.CampaignMopupPre:this.frameData.type==iy.PetCampaignMopup?this.frameData.state=t?ey.PetCampaignMopupping:ey.PetCampaignMopupPre:this.frameData.state=t?ey.MazeMopuping:ey.MazeMopupPre,t&&(this.speedImmediately(),this.__refreshMopupingList(),this.model.mopupEnd&&this.__mopupEnd())}';
const NATIVE_MOPUP_SET_PAGE_LEGACY = 'setPage(t=!1){this.model.isMopup=t,this.gMopuping.visible=t,this.gMopupPre.visible=!t,this.frameData.type==oy.CampaignMopup?this.frameData.state=t?ry.CampaignMopuping:ry.CampaignMopupPre:this.frameData.type==oy.PetCampaignMopup?this.frameData.state=t?ry.PetCampaignMopupping:ry.PetCampaignMopupPre:this.frameData.state=t?ry.MazeMopuping:ry.MazeMopupPre,t&&(this.speedImmediately(),this.__refreshMopupingList())}';
const MATCHED_MOPUP_SET_PAGE_LEGACY = 'setPage(t=!1){this.model.isMopup=t,this.gMopuping.visible=t,this.gMopupPre.visible=!t,this.frameData.type==oy.CampaignMopup?this.frameData.state=t?ry.CampaignMopuping:ry.CampaignMopupPre:this.frameData.type==oy.PetCampaignMopup?this.frameData.state=t?ry.PetCampaignMopupping:ry.PetCampaignMopupPre:this.frameData.state=t?ry.MazeMopuping:ry.MazeMopupPre,t&&(this.speedImmediately(),this.__refreshMopupingList(),this.model.mopupEnd&&this.__mopupEnd())}';

function patchMopupSetPageClientBundle(contents) {
  const source = String(contents);
  if (source.includes(MATCHED_MOPUP_SET_PAGE_42)
    || source.includes(MATCHED_MOPUP_SET_PAGE_LEGACY)) return source;
  if (source.includes(NATIVE_MOPUP_SET_PAGE_42)) {
    if (source.split(NATIVE_MOPUP_SET_PAGE_42).length - 1 !== 1) {
      throw new Error('Expected one 4.2 Mopup setPage client hook, found more than one');
    }
    return source.replace(NATIVE_MOPUP_SET_PAGE_42, MATCHED_MOPUP_SET_PAGE_42);
  }
  if (source.includes(NATIVE_MOPUP_SET_PAGE_LEGACY)) {
    if (source.split(NATIVE_MOPUP_SET_PAGE_LEGACY).length - 1 !== 1) {
      throw new Error('Expected one legacy Mopup setPage client hook, found more than one');
    }
    return source.replace(NATIVE_MOPUP_SET_PAGE_LEGACY, MATCHED_MOPUP_SET_PAGE_LEGACY);
  }
  throw new Error('Expected one 4.2/legacy Mopup setPage client hook, found 0');
}

module.exports = { patchCampaignBlitzClientBundle, patchCampaignBlitzButtonClientBundle42, patchMopupSetPageClientBundle };
