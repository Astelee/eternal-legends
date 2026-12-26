'use strict';

const DAY_GATE = 'zv.Instance.model.checkIsOpenDay()&&(e.state==Bv.OVER?';
const ACTIVE_TEST_GATE = '(e.state==Bv.FIGHTING||5==jA.Instance.model.state||6==jA.Instance.model.state||zv.Instance.model.checkIsOpenDay())&&(e.state==Bv.OVER?';
const OPEN_TIME_GATE = 'zv.Instance.model.isOpenTime()?t.promptTxt=';
const ACTIVE_OPEN_TIME_GATE = '(zv.Instance.model.isOpenTime()||e.state==Bv.FIGHTING||5==jA.Instance.model.state||6==jA.Instance.model.state)?t.promptTxt=';
const SCENE_CLICK_GATE = '(0==this._data.id||Wk.checkScene())&&(this.openMovie';
const REGISTERED_ACTIVE_GUILD_BATTLE = '(zv.Instance.stateMsg&&zv.Instance.stateMsg.state==Bv.FIGHTING&&(jA.Instance.model.hasSignIn||zv.Instance.stateMsg.myGuildSignup))';
const ACTIVE_CLICK_GATE = `(0==this._data.id||2==this._data.id&&(${REGISTERED_ACTIVE_GUILD_BATTLE}||(5==jA.Instance.model.state||6==jA.Instance.model.state)&&jA.Instance.model.hasSignIn)||Wk.checkScene())&&(this.openMovie`;
const CLICK_HANDLER = '__gotoTxtBtnClickHandler(){' + ACTIVE_CLICK_GATE;
const ACTIVE_CLICK_HANDLER = '__gotoTxtBtnClickHandler(){console.info("[guild-battle] card click",this._data&&this._data.id,jA.Instance.model.state,jA.Instance.model.hasSignIn,zv.Instance.stateMsg);if(2==this._data.id&&(' + REGISTERED_ACTIVE_GUILD_BATTLE + '||(5==jA.Instance.model.state||6==jA.Instance.model.state)&&jA.Instance.model.hasSignIn))return void QQ.Instance.open(Ent.ConsortiaBattleWnd);' + ACTIVE_CLICK_GATE + 'this.openMovie';
const STACKHEAD_ENTER_HANDLER = 'enterConsortiaBattle(){if(5==this.consortiaBattleModel.state||6==this.consortiaBattleModel.state)';
const ACTIVE_STACKHEAD_ENTER_HANDLER = 'enterConsortiaBattle(){if(' + REGISTERED_ACTIVE_GUILD_BATTLE + ')return void QQ.Instance.open(Ent.ConsortiaBattleWnd);if(5==this.consortiaBattleModel.state||6==this.consortiaBattleModel.state)';
const SCHEDULED_ENTER_HANDLER = 'enterConsortiaBattle(){if(jA.Instance.model.checkIsOpenDay()&&jA.Instance.model.checkIsInOpenTime())';
const ACTIVE_SCHEDULED_ENTER_HANDLER = 'enterConsortiaBattle(){if(' + REGISTERED_ACTIVE_GUILD_BATTLE + ')return void QQ.Instance.open(Ent.ConsortiaBattleWnd);if(jA.Instance.model.checkIsOpenDay()&&jA.Instance.model.checkIsInOpenTime())';
const EVENT_BINDINGS = 'this.gotoTxtBtn.onClick(this,this.__gotoTxtBtnClickHandler),this.operatingBtn.onClick(this,this.__operatingBtnClickHandler)';
const CARD_BINDINGS = 'this.gotoTxtBtn.onClick(this,this.__gotoTxtBtnClickHandler),this.activityIcon.onClick(this,this.__gotoTxtBtnClickHandler),this.activityName.onClick(this,this.__gotoTxtBtnClickHandler),this.operatingBtn.onClick(this,this.__operatingBtnClickHandler)';
const ROOT_CARD_BINDINGS = 'this.touchable=!0,this.gotoTxtBtn.touchable=!0,this.activityIcon.touchable=!0,this.activityName.touchable=!0,this.promptText.touchable=!0,this.timeText.touchable=!0,this.onClick(this,this.__gotoTxtBtnClickHandler),this.gotoTxtBtn.onClick(this,this.__gotoTxtBtnClickHandler),this.activityIcon.onClick(this,this.__gotoTxtBtnClickHandler),this.activityName.onClick(this,this.__gotoTxtBtnClickHandler),this.promptText.onClick(this,this.__gotoTxtBtnClickHandler),this.timeText.onClick(this,this.__gotoTxtBtnClickHandler),this.operatingBtn.onClick(this,this.__operatingBtnClickHandler)';
const EVENT_UNBINDINGS = 'this.gotoTxtBtn.offClick(this,this.__gotoTxtBtnClickHandler),this.operatingBtn.offClick(this,this.__operatingBtnClickHandler)';
const CARD_UNBINDINGS = 'this.gotoTxtBtn.offClick(this,this.__gotoTxtBtnClickHandler),this.activityIcon.offClick(this,this.__gotoTxtBtnClickHandler),this.activityName.offClick(this,this.__gotoTxtBtnClickHandler),this.operatingBtn.offClick(this,this.__operatingBtnClickHandler)';
const ROOT_CARD_UNBINDINGS = 'this.offClick(this,this.__gotoTxtBtnClickHandler),this.gotoTxtBtn.offClick(this,this.__gotoTxtBtnClickHandler),this.activityIcon.offClick(this,this.__gotoTxtBtnClickHandler),this.activityName.offClick(this,this.__gotoTxtBtnClickHandler),this.promptText.offClick(this,this.__gotoTxtBtnClickHandler),this.timeText.offClick(this,this.__gotoTxtBtnClickHandler),this.operatingBtn.offClick(this,this.__operatingBtnClickHandler)';
const ITEM_REFRESH_END = 'this.initData()}}setEffect(t){';
const ACTIVE_ITEM_REFRESH_END = 'this.initData(),2==this._data.id&&(this.gotoTxtBtn.setSize(this.width,this.height),this.gotoTxtBtn.x=0,this.gotoTxtBtn.y=0,this.gotoTxtBtn.touchable=!0,this.gotoTxtBtn.enabled=!0,this.gotoTxtBtn.alpha=.01,this.setChildIndex(this.gotoTxtBtn,this.numChildren-1),((5==jA.Instance.model.state||6==jA.Instance.model.state)&&jA.Instance.model.hasSignIn||zv.Instance.stateMsg&&zv.Instance.stateMsg.state==Bv.FIGHTING)&&(this.promptText.text=B.Instance.GetTranslation("consortia.view.myConsortia.activity.gvgTxt3"),this.promptText.visible=!0))}}setEffect(t){';
const CAMPAIGN_CREATE_HANDLER = 'let s=!1;s=e.isCross;let n=nq.Instance.roomInfo,a=!0;';
const GUILD_BATTLE_CAMPAIGN_CREATE_HANDLER = 'let s=!1;s=e.isCross,e.room&&7502==e.room.campaignId&&(C6.loginToBattleFlag=!1);let n=nq.Instance.roomInfo,a=!0;';
const CAMPAIGN_SCENE_SWITCH = 's6.Instance.setScene(sa.CAMPAIGN_MAP_SCENE,t,!0,!1,i)}}createVehicle(t){';
const GUILD_BATTLE_SCENE_SWITCH = 's6.Instance.setScene(sa.CAMPAIGN_MAP_SCENE,t,!0,!1,i),e.room&&7502==e.room.campaignId&&uC.sendStartCampaignScene(7502,0,null,!0,!0)}}createVehicle(t){';

function patchGuildBattleClientBundle(source) {
  const bundle = String(source || '');
  let patched = bundle;
  if (!patched.includes(ACTIVE_TEST_GATE)) {
    if (!patched.includes(DAY_GATE)) {
      throw new Error('Could not locate the Guild Gameplay day gate in the client bundle.');
    }
    patched = patched.replace(DAY_GATE, ACTIVE_TEST_GATE);
  }
  if (!patched.includes(ACTIVE_OPEN_TIME_GATE)) {
    if (!patched.includes(OPEN_TIME_GATE)) {
      throw new Error('Could not locate the Guild Gameplay status gate in the client bundle.');
    }
    patched = patched.replace(OPEN_TIME_GATE, ACTIVE_OPEN_TIME_GATE);
  }
  if (!patched.includes(ACTIVE_CLICK_GATE)) {
    if (!patched.includes(SCENE_CLICK_GATE)) {
      throw new Error('Could not locate the Guild Gameplay click gate in the client bundle.');
    }
    patched = patched.replace(SCENE_CLICK_GATE, ACTIVE_CLICK_GATE);
  }
  if (!patched.includes(ACTIVE_CLICK_HANDLER)) {
    if (!patched.includes(CLICK_HANDLER)) {
      throw new Error('Could not locate the Guild Gameplay click handler.');
    }
    patched = patched.replace(CLICK_HANDLER, ACTIVE_CLICK_HANDLER);
  }
  if (!patched.includes(ACTIVE_STACKHEAD_ENTER_HANDLER)) {
    if (!patched.includes(STACKHEAD_ENTER_HANDLER)) {
      throw new Error('Could not locate the Guild Battle activity entry handler.');
    }
    patched = patched.replace(STACKHEAD_ENTER_HANDLER, ACTIVE_STACKHEAD_ENTER_HANDLER);
  }
  if (!patched.includes(ACTIVE_SCHEDULED_ENTER_HANDLER)) {
    if (!patched.includes(SCHEDULED_ENTER_HANDLER)) {
      throw new Error('Could not locate the Guild Battle scheduled entry handler.');
    }
    patched = patched.replace(SCHEDULED_ENTER_HANDLER, ACTIVE_SCHEDULED_ENTER_HANDLER);
  }
  if (!patched.includes(ROOT_CARD_BINDINGS)) {
    if (!patched.includes(CARD_BINDINGS) && !patched.includes(EVENT_BINDINGS)) {
      throw new Error('Could not locate the Guild Gameplay card click bindings.');
    }
    patched = patched.replace(CARD_BINDINGS, ROOT_CARD_BINDINGS);
    patched = patched.replace(EVENT_BINDINGS, ROOT_CARD_BINDINGS);
  }
  if (!patched.includes(ROOT_CARD_UNBINDINGS)) {
    if (!patched.includes(CARD_UNBINDINGS) && !patched.includes(EVENT_UNBINDINGS)) {
      throw new Error('Could not locate the Guild Gameplay card click cleanup.');
    }
    patched = patched.replace(CARD_UNBINDINGS, ROOT_CARD_UNBINDINGS);
    patched = patched.replace(EVENT_UNBINDINGS, ROOT_CARD_UNBINDINGS);
  }
  if (!patched.includes(ACTIVE_ITEM_REFRESH_END)) {
    if (!patched.includes(ITEM_REFRESH_END)) {
      throw new Error('Could not locate the Guild Gameplay card status renderer.');
    }
    patched = patched.replace(ITEM_REFRESH_END, ACTIVE_ITEM_REFRESH_END);
  }
  if (!patched.includes(GUILD_BATTLE_CAMPAIGN_CREATE_HANDLER)) {
    if (!patched.includes(CAMPAIGN_CREATE_HANDLER)) {
      throw new Error('Could not locate the campaign map transfer handler.');
    }
    patched = patched.replace(CAMPAIGN_CREATE_HANDLER, GUILD_BATTLE_CAMPAIGN_CREATE_HANDLER);
  }
  if (!patched.includes(GUILD_BATTLE_SCENE_SWITCH)) {
    if (!patched.includes(CAMPAIGN_SCENE_SWITCH)) {
      throw new Error('Could not locate the campaign scene transition handler.');
    }
    patched = patched.replace(CAMPAIGN_SCENE_SWITCH, GUILD_BATTLE_SCENE_SWITCH);
  }
  if (!patched.includes(ACTIVE_TEST_GATE) || !patched.includes(ACTIVE_OPEN_TIME_GATE)
    || !patched.includes(ACTIVE_CLICK_GATE) || !patched.includes(ACTIVE_CLICK_HANDLER)
    || !patched.includes(ACTIVE_STACKHEAD_ENTER_HANDLER)
    || !patched.includes(ACTIVE_SCHEDULED_ENTER_HANDLER)
    || !patched.includes(ROOT_CARD_BINDINGS)
    || !patched.includes(ROOT_CARD_UNBINDINGS) || !patched.includes(ACTIVE_ITEM_REFRESH_END)
    || !patched.includes(GUILD_BATTLE_CAMPAIGN_CREATE_HANDLER)
    || !patched.includes(GUILD_BATTLE_SCENE_SWITCH)) {
    throw new Error('Could not locate the Guild Gameplay day gate in the client bundle.');
  }
  return patched;
}

module.exports = { patchGuildBattleClientBundle };
