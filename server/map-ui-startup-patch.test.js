'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { patchMapUiStartupBundle } = require('./map-ui-startup-patch');

const originalMethod = 'showMapBtn(){switch(this.showUserInfoCtrl.selectedIndex=1,f_t.isWxMiniGame()&&(this.blank.width=this._wxBlankWidth,this.blank.height=this._wxBlankHeight),s6.Instance.currentType){case sa.CASTLE_SCENE:n0.Instance.thane.grades<ar.ENTER_SPACE?this.showMapCtrl.selectedIndex=GM.MODE_DEFAULT:this.showMapCtrl.selectedIndex=GM.MODE_NORMAL_SCENE;break;case sa.PLANE_CRISRIS:this.showMapCtrl.selectedIndex=GM.MODE_NONE_TOP_SCENE,this.showUserInfoCtrl.selectedIndex=0;break;default:this.showMapCtrl.selectedIndex=GM.MODE_DEFAULT}}';
const originalMethod42 = 'showMapBtn(){switch(this.showUserInfoCtrl.selectedIndex=1,$It.isWxMiniGame()&&(this.blank.width=this._wxBlankWidth,this.blank.height=this._wxBlankHeight),f7.Instance.currentType){case ha.CASTLE_SCENE:g3.Instance.thane.grades<cr.ENTER_SPACE?this.showMapCtrl.selectedIndex=gG.MODE_DEFAULT:this.showMapCtrl.selectedIndex=gG.MODE_NORMAL_SCENE;break;case ha.SPACE_SCENE:case ha.OUTER_CITY_SCENE:this.showMapCtrl.selectedIndex=gG.MODE_NORMAL_SCENE;break;default:this.showMapCtrl.selectedIndex=gG.MODE_DEFAULT}}';
const originalToolbarMethod = 'static setMainToolBarBtn(t,e,i=null,s=0,n=1){s=Number(s),n=Number(n);let a=GM.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;let o=a.model.getBtnDataListByLocaltionType();for(let t=0;t<o.length;t++){let e=o[t];e.open=-1!=r.indexOf(String(e.buttonType))}if(a.refreshBtnView(),s<=0)return a.refreshBtnPos(),void BL.execFunc(t,e)}';
const originalToolbarMethod42 = 'static setMainToolBarBtn(t,e,i=null,s=0,n=1){s=Number(s),n=Number(n);let a=gG.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;let o=a.model.getBtnDataListByLocaltionType();for(let t=0;t<o.length;t++){let e=o[t];e.open=-1!=r.indexOf(String(e.buttonType))}if(a.refreshBtnView(),s<=0)return a.refreshBtnPos(),void BL.execFunc(t,e)}';

function extractPatchedMethod(source) {
  const patched = patchMapUiStartupBundle(`${originalToolbarMethod}${source}showMainToolBar(){}`);
  const start = patched.indexOf('showMapBtn(){');
  const end = patched.indexOf('showMainToolBar(){', start);
  return patched.slice(start, end);
}

test('home map-button refresh safely skips missing optional map UI controllers', () => {
  const method = extractPatchedMethod(originalMethod);
  const context = {};
  vm.runInNewContext(`class Home { ${method} }; globalThis.Home = Home;`, context);
  assert.doesNotThrow(() => new context.Home().showMapBtn());
});

test('home map-button refresh works when map controller exists but user-info controller does not', () => {
  const method = extractPatchedMethod(originalMethod);
  const mapController = {};
  const context = {
    f_t: { isWxMiniGame: () => false },
    s6: { Instance: { currentType: 1 } },
    sa: { CASTLE_SCENE: 1, PLANE_CRISRIS: 2 },
    n0: { Instance: { thane: { grades: 24 } } },
    ar: { ENTER_SPACE: 30 },
    GM: { MODE_DEFAULT: 0, MODE_NORMAL_SCENE: 1, MODE_NONE_TOP_SCENE: 2 },
  };
  const sandbox = {
    ...context,
    mapController,
  };
  vm.runInNewContext(`class Home { constructor(){this.showMapCtrl=mapController} ${method} }; globalThis.Home = Home;`, sandbox);
  const home = new sandbox.Home();
  home.showMapBtn();
  assert.equal(mapController.selectedIndex, 0);
});

test('map-button client patch is idempotent and fails closed when the pinned method changes', () => {
  const source = `${originalToolbarMethod}${originalMethod}showMainToolBar(){}`;
  const once = patchMapUiStartupBundle(source);
  assert.equal(patchMapUiStartupBundle(once), once);
  assert.throws(() => patchMapUiStartupBundle(`${originalToolbarMethod}showMapBtn(){return}showMainToolBar(){}`), /changed/);
});

test('4.2 home map-button patch accepts only the official minified signature', () => {
  const source = `${originalToolbarMethod42}${originalMethod42}showMainToolBar(){}`;
  const patched = patchMapUiStartupBundle(source);
  assert.match(patched, /showMapBtn\(\)\{if\(!this\.showMapCtrl\)return;switch\(this\.showUserInfoCtrl&&/);
  assert.ok(patched.includes('$It.isWxMiniGame()&&this.blank&&'));
  assert.ok(patched.includes(',f7.Instance.currentType){'));
  assert.ok(patched.includes('let a=gG.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;if(!a||!a.model)return void BL.execFunc(t,e);'));
  assert.equal(patchMapUiStartupBundle(patched), patched);
  assert.throws(() => patchMapUiStartupBundle(`${originalToolbarMethod}showMapBtn(){return}showMainToolBar(){}`), /changed/);
  assert.throws(() => patchMapUiStartupBundle(`${originalToolbarMethod.replace('GM.Instance', 'Unknown.Instance')}${originalMethod}showMainToolBar(){}`), /main-toolbar/);
});

test('level-unlock refresh safely skips the main-toolbar update until its model is mounted', () => {
  const source = `${originalToolbarMethod}static playBtnEffect(){}${originalMethod}showMainToolBar(){}`;
  const patched = patchMapUiStartupBundle(source);
  const start = patched.indexOf('static setMainToolBarBtn(');
  const end = patched.indexOf('static playBtnEffect(', start);
  const method = patched.slice(start, end);
  let callbackCalled = false;
  const context = {
    GM: { Instance: { getMainToolBar: () => null } },
    BL: { execFunc: (fn) => fn() },
  };
  vm.runInNewContext(`class ToolbarUpdater { ${method} }; globalThis.ToolbarUpdater = ToolbarUpdater;`, context);
  assert.doesNotThrow(() => context.ToolbarUpdater.setMainToolBarBtn(() => { callbackCalled = true; }, null, '1', 1));
  assert.equal(callbackCalled, true, 'the unlock callback must still clear its pending state');
});
