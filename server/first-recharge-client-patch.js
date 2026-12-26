'use strict';

// The local game has no external checkout service. Keep the bundled first-
// recharge rewards/event UI active. Local shop payments are routed through
// the game's existing C_CHARGE_ORDER packet and never call an external SDK.
const FIRST_CHARGE_SETUP = 'setup(){this.thisLoginHasOpened=!1,this._model=new Sp(1),this._secondPayModel=new Sp(2),f_t.isShowPayEntry&&(Qn.listen(Mn.U_C_FIRST_CHARGE_AWARD,this,this._firstPayDataHandler),rn.Instance.addEventListener(Le.SWITCH_SCENE,this._onCheckOpenFirstPayHandler,this),n0.Instance.thane.addEventListener(ba.THANE_LEVEL_UPDATE,this._onHeroLevelUpdateHandler,this))}';
const FIRST_CHARGE_SETUP_LOCAL = 'setup(){this.thisLoginHasOpened=!1,this._model=new Sp(1),this._secondPayModel=new Sp(2),Qn.listen(Mn.U_C_FIRST_CHARGE_AWARD,this,this._firstPayDataHandler),rn.Instance.addEventListener(Le.SWITCH_SCENE,this._onCheckOpenFirstPayHandler,this),n0.Instance.thane.addEventListener(ba.THANE_LEVEL_UPDATE,this._onHeroLevelUpdateHandler,this)}';
const FIRST_CHARGE_AUTO_OPEN_GATE = 'f_t.isShowPayEntry&&Ok.Instance.isSystemOpen(bk.FIRSTPAY)';
const FIRST_CHARGE_AUTO_OPEN_GATE_LOCAL = 'Ok.Instance.isSystemOpen(bk.FIRSTPAY)';
const FIRST_CHARGE_ENTRY = 'get isFirstChargeOpen(){return!!f_t.isShowPayEntry&&(!!Ok.Instance.isShowSystem(bk.FIRSTPAY)&&((!this.playerInfo.isFirstCharge||!Ap.Instance.model.IsAllGot)&&!(this.thane.grades<ar.SHOP)))}';
const FIRST_CHARGE_ENTRY_LOCAL = 'get isFirstChargeOpen(){return!!Ok.Instance.isShowSystem(bk.FIRSTPAY)&&(!this.playerInfo.isFirstCharge||!Ap.Instance.model.IsAllGot)&&(this.thane.grades>=ar.SHOP||this.playerInfo.isFirstCharge)}';
const APPELL_ACTIVE_GUARD = 'getAppellIsActive(t){const e=this.appells[t];return!!e&&(!!e.isGet&&(1!=e.Activation||e.isGet))}';
const APPELL_ACTIVE_GUARD_LOCAL = 'getAppellIsActive(t){const e=this.appells&&this.appells[t];return!!e&&(!!e.isGet&&(1!=e.Activation||e.isGet))}';
const RECHARGE_SHOP_HANDLER = 'openShopRecharge(t=Wc.Recharge_Shop){QQ.Instance.open(Ent.ShopWnd,{page:t})}';
const RECHARGE_ADMIN_HANDLER = 'openShopRecharge(t=Wc.Recharge_Shop){Laya.Browser.window.open("http://127.0.0.1:8080/admin","wartune-local-admin-checkout")}';
const RECHARGE_LOCAL_SUBMIT = 'oldrecharge(t="",e=1,i=0,s=0){if(!t)return;if(this.hasRequestProduct||this.rechargeIntervalState)return;this.showWaiting(),this.hasRequestProduct=!0,this.rechargeIntervalState=!0,Laya.timer.once(1500,this,()=>{this.rechargeIntervalState=!1,this.hasRequestProduct=!1}),w_.Instance.requestChargeOrderId(t,e,i,s)}';
const RECHARGE_LOCAL_COMPLETE = 'startToRecharge(t,e){this.hideWaiting(),this.hasRequestProduct=!1,this.rechargeIntervalState=!1,a6.Instance.show("Purchase complete.")}';
const RECHARGE_LOCAL_FAILURE = '__chargeOrderRsp(t){let e=t.readBody(E_);1==e.result?rn.Instance.dispatchEvent(Le.CHARGE_ORDER_RSP,e.orderId,e.productId):(this.hideWaiting(),this.hasRequestProduct=!1,this.rechargeIntervalState=!1,a6.Instance.show(B.Instance.GetTranslation("ShopManager.tip1")))}';
const RECHARGE_LOCAL_PROMPT = 'show(t=null){QQ.Instance.isOpen(Ent.ShopWnd)?rn.Instance.dispatchEvent(Li.PAGE_SELECTED,8):this.openShopRecharge(),t&&t()}';
const RECHARGE_LOCAL_NAVIGATE = 'navigateToRechargePage(){this.openShopRecharge()}';
const VIP_BUTTON_GATE = 'checkVipOn(){n0.Instance.thane.grades<ar.VIP?this.vipBtn.visible=!1:f_t.isShowPayEntry?(this.vipBtn.visible=!0,this.refreshVip()):this.vipBtn.visible=!1}';
const VIP_BUTTON_LOCAL = 'checkVipOn(){this.vipBtn.visible=n0.Instance.thane.grades>=ar.VIP||G$.Instance.currentPlayerModel.playerInfo.isFirstCharge,this.vipBtn.visible&&this.refreshVip()}';
const VIP_WINDOW_GATE = 'open(t,e=null,i=!1,s=null){if(!f_t.isShowPayEntry&&t==Ent.VipPrivilege)return;';
const VIP_WINDOW_LOCAL = 'open(t,e=null,i=!1,s=null){';
const SHOP_PAGE_SELECT_GATE = 't&&(f_t.isShowPayEntry||7!=t&&8!=t||(t=0),this.tab1.selectedIndex=t)';
const SHOP_PAGE_SELECT_LOCAL = 't&&(this.tab1.selectedIndex=t)';
const SHOP_PAGE_SHOW_GATE = 'f_t.isShowPayEntry||7!=e&&8!=e||(e=0),this.tab1.selectedIndex=e';
const SHOP_PAGE_SHOW_LOCAL = 'this.tab1.selectedIndex=e';
const SHOP_PAGE_CHANGE_GATE = 'if(f_t.isShowPayEntry||7!=t.selectedIndex&&8!=t.selectedIndex)switch(t.selectedIndex){';
const SHOP_PAGE_CHANGE_LOCAL = 'if(!0)switch(t.selectedIndex){';
const RECHARGE_FREEPOINT_FILTER = 'i.FreePoint>0||this.mDataList.push(i)';
const RECHARGE_FREEPOINT_FILTER_LOCAL = 'this.mDataList.push(i)';

function replaceExpected(source, before, after, label, expected = 1) {
  const occurrences = source.split(before).length - 1;
  if (occurrences !== expected) {
    throw new Error(`Expected ${expected} bundled ${label}, found ${occurrences}`);
  }
  return source.split(before).join(after);
}

function replaceFirstExpected(source, before, after, label) {
  const occurrences = source.split(before).length - 1;
  if (occurrences < 1) throw new Error(`Expected bundled ${label}, found ${occurrences}`);
  return source.replace(before, after);
}

function replaceMethod(source, start, end, replacement, label, expected = 1) {
  const occurrences = source.split(start).length - 1;
  if (occurrences !== expected) {
    throw new Error(`Expected ${expected} bundled ${label}, found ${occurrences}`);
  }
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  if (endIndex < 0) throw new Error(`Could not find the end of bundled ${label}`);
  return source.slice(0, startIndex) + replacement + source.slice(endIndex);
}

function patchFirstRechargeClientBundle(source) {
  let contents = String(source);
  const alreadyPatched = contents.includes(FIRST_CHARGE_SETUP_LOCAL)
    && contents.includes(FIRST_CHARGE_AUTO_OPEN_GATE_LOCAL)
    && contents.includes(FIRST_CHARGE_ENTRY_LOCAL)
    && contents.includes(APPELL_ACTIVE_GUARD_LOCAL)
    && contents.includes(RECHARGE_LOCAL_SUBMIT)
    && contents.includes(RECHARGE_LOCAL_COMPLETE)
    && contents.includes(RECHARGE_LOCAL_FAILURE)
    && contents.includes(RECHARGE_LOCAL_PROMPT)
    && contents.includes(RECHARGE_LOCAL_NAVIGATE)
    && contents.includes(VIP_BUTTON_LOCAL)
    && contents.includes(VIP_WINDOW_LOCAL)
    && contents.includes(SHOP_PAGE_SELECT_LOCAL)
    && contents.includes(SHOP_PAGE_SHOW_LOCAL)
    && contents.includes(SHOP_PAGE_CHANGE_LOCAL)
    && contents.includes(RECHARGE_FREEPOINT_FILTER_LOCAL)
    && !contents.includes(RECHARGE_FREEPOINT_FILTER)
    && contents.split(SHOP_PAGE_CHANGE_GATE).length - 1 === 1;
  if (alreadyPatched) return contents;

  contents = replaceExpected(contents, FIRST_CHARGE_SETUP,
    FIRST_CHARGE_SETUP_LOCAL, 'first-recharge listener setup');
  contents = replaceExpected(contents, FIRST_CHARGE_AUTO_OPEN_GATE,
    FIRST_CHARGE_AUTO_OPEN_GATE_LOCAL, 'first-recharge auto-open gate');
  contents = replaceExpected(contents, FIRST_CHARGE_ENTRY,
    FIRST_CHARGE_ENTRY_LOCAL, 'first-recharge event entry gate', 2);
  contents = replaceExpected(contents, APPELL_ACTIVE_GUARD,
    APPELL_ACTIVE_GUARD_LOCAL, 'optional appellation-state guard');
  if (contents.includes(RECHARGE_ADMIN_HANDLER)) {
    contents = replaceExpected(contents, RECHARGE_ADMIN_HANDLER,
      RECHARGE_SHOP_HANDLER, 'temporary admin checkout route');
  }
  contents = replaceMethod(contents,
    'oldrecharge(t="",e=1,i=0,s=0){',
    'checkRecharge(){',
    RECHARGE_LOCAL_SUBMIT,
    'in-game local shop purchase flow');
  contents = replaceExpected(contents,
    'startToRecharge(t,e){if(!f_t.isShowPayEntry)return;this.hideWaiting();let i=nZ.Instance.getChannel(),s=mJ.Instance.getRechargeTempleteByProductID(e);s&&(nZ.Instance.getChannel().postGameEvent(Cr.Code_9999,JSON.stringify({eventToken:yr.view_purchase_ui})),s.ProductType==tr.GROWTH_RECHARGE?i.pay(0,t,e,e,s.ProductName,s.ProductDesc,s.MoneyNum.toString(),Number(s.Para1),"",1,s.MoneyType,"钻石",""):s.ProductType==tr.PROMOTION||s.ProductType==tr.PROMOTION_WEEK?i.pay(0,t,e,e,s.ProductName,s.ProductDesc,s.MoneyNum.toString(),Number(0),"",1,s.MoneyType,"钻石",""):i.pay(0,t,e,e,s.ProductName,s.ProductDesc,s.MoneyNum.toString(),Number(s.Para2),"",1,s.MoneyType,"钻石",""),this.hasRequestProduct=!1)}',
    RECHARGE_LOCAL_COMPLETE,
    'external checkout completion handler');
  contents = replaceExpected(contents,
    '__chargeOrderRsp(t){let e=t.readBody(E_);1==e.result?rn.Instance.dispatchEvent(Le.CHARGE_ORDER_RSP,e.orderId,e.productId):a6.Instance.show(B.Instance.GetTranslation("ShopManager.tip1"))}',
    RECHARGE_LOCAL_FAILURE,
    'local shop failure response');
  contents = replaceExpected(contents,
    'show(t=null){if(!f_t.isShowPayEntry)return;let e=B.Instance.GetTranslation("public.prompt"),i=B.Instance.GetTranslation("public.confirm"),s=B.Instance.GetTranslation("public.cancel"),n=B.Instance.GetTranslation("yishi.manager.RechargeAlertMannager.content");f_t.isWxMiniGame()&&I.IOS_VERSION&&(n=B.Instance.GetTranslation("Auction.ResultAlert11")),Kr.Instance.Show(Kr.SIMPLE_ALERT,null,e,n,i,s,(e,i,s)=>{!e||f_t.isWxMiniGame()&&I.IOS_VERSION||(QQ.Instance.isOpen(Ent.ShopWnd)?rn.Instance.dispatchEvent(Li.PAGE_SELECTED,8):__.Instance.openShopRecharge(),t&&t())})}',
    RECHARGE_LOCAL_PROMPT,
    'native recharge prompt');
  contents = replaceExpected(contents,
    'navigateToRechargePage(){if(!f_t.isShowPayEntry)return;let t;if(I.SITE&&"7road"==I.SITE.slice(0,5)){let e=G$.Instance.currentPlayerModel.userInfo.site,i=G$.Instance.currentPlayerModel.userInfo.user;t=Ba.info.PAY+"&site="+e+"&uid="+i,Laya.Browser.window.open(t)}else t=Ba.info.PAY,Laya.Browser.window.open(t)}',
    RECHARGE_LOCAL_NAVIGATE,
    'native recharge navigation');
  contents = replaceExpected(contents, VIP_BUTTON_GATE,
    VIP_BUTTON_LOCAL, 'avatar VIP button visibility gate');
  contents = replaceExpected(contents, VIP_WINDOW_GATE,
    VIP_WINDOW_LOCAL, 'VIP window payment gate');
  contents = replaceExpected(contents, SHOP_PAGE_SELECT_GATE,
    SHOP_PAGE_SELECT_LOCAL, 'local shop tab selection gate');
  contents = replaceExpected(contents, SHOP_PAGE_SHOW_GATE,
    SHOP_PAGE_SHOW_LOCAL, 'local shop page open gate');
  contents = replaceFirstExpected(contents, SHOP_PAGE_CHANGE_GATE,
    SHOP_PAGE_CHANGE_LOCAL, 'local ShopWnd tab content gate');
  contents = replaceExpected(contents, RECHARGE_FREEPOINT_FILTER,
    RECHARGE_FREEPOINT_FILTER_LOCAL, 'hidden top-up product filter');
  return contents;
}

module.exports = { patchFirstRechargeClientBundle };
