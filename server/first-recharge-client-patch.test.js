'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchFirstRechargeClientBundle } = require('./first-recharge-client-patch');

test('local first-recharge event and native shop purchases stay inside the client', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'), 'utf8');
  const patched = patchFirstRechargeClientBundle(bundle);
  assert.doesNotThrow(() => new vm.Script(patched), 'patched game bundle parses');

  assert.ok(patched.includes('setup(){this.thisLoginHasOpened=!1,this._model=new Sp(1),this._secondPayModel=new Sp(2),Qn.listen(Mn.U_C_FIRST_CHARGE_AWARD,this,this._firstPayDataHandler)'));
  assert.ok(patched.includes('Ok.Instance.isSystemOpen(bk.FIRSTPAY)&&this.canOpenInCurrentScene'));
  assert.ok(patched.includes('get isFirstChargeOpen(){return!!Ok.Instance.isShowSystem(bk.FIRSTPAY)&&(!this.playerInfo.isFirstCharge||!Ap.Instance.model.IsAllGot)'));
  assert.ok(patched.includes('this.thane.grades>=ar.SHOP||this.playerInfo.isFirstCharge)}'));
  assert.ok(patched.includes('getAppellIsActive(t){const e=this.appells&&this.appells[t];return!!e&&(!!e.isGet&&(1!=e.Activation||e.isGet))}'));
  assert.ok(patched.includes('openShopRecharge(t=Wc.Recharge_Shop){QQ.Instance.open(Ent.ShopWnd,{page:t})}'));
  assert.ok(patched.includes('oldrecharge(t="",e=1,i=0,s=0){if(!t)return;if(this.hasRequestProduct||this.rechargeIntervalState)return'));
  assert.ok(patched.includes('this.mDataList.push(i)'), 'FreePoint-tagged top-up rows remain in the in-game recharge catalog');
  assert.ok(!patched.includes('i.FreePoint>0||this.mDataList.push(i)'), 'the client no longer hides those configured rows');
  assert.ok(patched.includes('requestChargeOrderId(t,e,i,s)'));
  assert.ok(patched.includes('startToRecharge(t,e){this.hideWaiting(),this.hasRequestProduct=!1,this.rechargeIntervalState=!1,a6.Instance.show("Purchase complete.")}'));
  assert.ok(patched.includes('navigateToRechargePage(){this.openShopRecharge()}'));
  assert.ok(!patched.includes('wartune-local-admin-checkout'));
  assert.ok(!patched.includes('navigateToRechargePage(){if(!f_t.isShowPayEntry)return'));
  assert.ok(patched.includes('checkVipOn(){this.vipBtn.visible=n0.Instance.thane.grades>=ar.VIP||G$.Instance.currentPlayerModel.playerInfo.isFirstCharge,this.vipBtn.visible&&this.refreshVip()}'));
  assert.ok(!patched.includes('if(!f_t.isShowPayEntry&&t==Ent.VipPrivilege)return'));
  assert.ok(!patched.includes('show(t=null){if(!f_t.isShowPayEntry)return'));
  assert.ok(!patched.includes('oldrecharge(t="",e=1,i=0,s=0){if(!f_t.isShowPayEntry)return'));
  assert.ok(patched.includes('onPageSelect(t){f_t.isWxMiniGame()&&I.IOS_VERSION&&3==t&&(t=1),t&&(this.tab1.selectedIndex=t)}'));
  assert.ok(patched.includes('this.tab1.selectedIndex=e}else this.tab1.selectedIndex=0'));
  assert.ok(patched.includes('if(!0)switch(t.selectedIndex){case 0:this.account.switchIcon(0)'));
  assert.ok(!patched.includes('f_t.isShowPayEntry||7!=t&&8!=t||(t=0)'));
  assert.equal(patched.split('if(f_t.isShowPayEntry||7!=t.selectedIndex&&8!=t.selectedIndex)switch(t.selectedIndex){').length - 1, 1,
    'the unrelated shop keeps its separate page guard');
  assert.ok(patched.indexOf('if(!0)switch(t.selectedIndex){case 0:this.account.switchIcon(0)')
    < patched.indexOf('if(f_t.isShowPayEntry||7!=t.selectedIndex&&8!=t.selectedIndex)switch(t.selectedIndex){'));
  assert.equal(patchFirstRechargeClientBundle(patched), patched);

  const currentBundle = fs.readFileSync(path.join(__dirname, '..', 'js', 'bundle_release-6938732abd.js'), 'utf8');
  const currentPatched = patchFirstRechargeClientBundle(currentBundle);
  assert.doesNotThrow(() => new vm.Script(currentPatched), 'current 4.1.12 game bundle parses');
  assert.ok(currentPatched.includes('this.mDataList.push(i)'),
    'the current client exposes FreePoint-tagged top-up rows to the local Admin Coin purchase route');
  assert.ok(!currentPatched.includes('i.FreePoint>0||this.mDataList.push(i)'));
  assert.equal(patchFirstRechargeClientBundle(currentPatched), currentPatched);
});

test('first-recharge patch fails closed when the pinned client contract changes', () => {
  assert.throws(() => patchFirstRechargeClientBundle('unrecognized client bundle'),
    /Expected 1 bundled first-recharge listener setup/);
});
