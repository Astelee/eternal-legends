'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { patchTutorialClientBundle } = require('./tutorial-client-patch');

const handler = 'function __attackNodeHandler(t){let e=t.readBody(vG);this.mapModel.currentDieNodeId=e.nodeId,y_t.xjy("next",e.nodeId),e=null,t=null}';
const plotAction = 'class ad extends ur{constructor(t){super(),this._pkg=t}prepare(){super.prepare()}update(){1==this._count&&this.updateImp(),this._count++}actionOver(){super.actionOver()}updateImp(){}}';
const skillCondition = 'class ML{static checkSkillInfo(t){return t=Number(t),Boolean(n0.Instance.thane.getSkillBySontype(t))}}';
const heroInfoHandler = '__uHeroInfoHandler(t){let e=t.readBody(K$);Dp.readHeroInfo(this.thane,e)}';
const skillTipPointListeners = 'addEvent(){this.studyBtn.onClick(this,this._onStudySkill),this.upgradeBtn.onClick(this,this._onUpgradeSkill),this.list.itemRenderer=Laya.Handler.create(this,this.onRender,null,!1),rn.Instance.addEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this)}removeEvent(){this.studyBtn.offClick(this,this._onStudySkill),this.upgradeBtn.offClick(this,this._onUpgradeSkill),rn.Instance.removeEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this)}get thane(){return n0.Instance.thane}';
const skillTilePointListeners = 'initEvent(){this.on(Laya.Event.CLICK,this,this.__clickHandler),rn.Instance.addEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),rn.Instance.addEventListener(Ke.CLICK_MASTERY_SKILL,this.onResetBtnState,this)}removeEvent(){this.off(Laya.Event.CLICK,this,this.__clickHandler),rn.Instance.removeEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),rn.Instance.removeEventListener(Ke.CLICK_MASTERY_SKILL,this.onResetBtnState,this)}';
const unsafeSkillTilePanelLookup = 'let t,e=BL.getFrame(Ent.Skill).skillPanel;e&&e.checkIsSetting()?';
const lowGradeSkillResetPrompt = 'if(this.thane.grades<this.openGrade)return i=B.Instance.GetTranslation("armyII.viewII.skill.content02"),void Kr.Instance.Show(Kr.SIMPLE_ALERT,null,a,i,s,n,this.alertBack.bind(this));';
const skillBalancePointListeners = 'addEvent(){this.skillResetBtn.onClick(this,this._onRestSkill),rn.Instance.addEventListener(Ke.RESET_SKILL_STATE,this.updateResetBtn,this),rn.Instance.addEventListener(Ke.UPDATE_SKILL_POINT,this.updateView,this),rn.Instance.addEventListener(Ke.SWITCH_MASTERY,this.onMastery,this),qo.Instance.gold.addEventListener(we.RESOURCE_UPDATE,this.updateGold,this)}removeEvent(){this.skillResetBtn.offClick(this,this._onRestSkill),rn.Instance.removeEventListener(Ke.RESET_SKILL_STATE,this.updateResetBtn,this),rn.Instance.removeEventListener(Ke.UPDATE_SKILL_POINT,this.updateView,this),rn.Instance.removeEventListener(Ke.SWITCH_MASTERY,this.onMastery,this),qo.Instance.gold.removeEventListener(we.RESOURCE_UPDATE,this.updateGold,this)}';
const freeSkillResetHandler = `class SkillBalancePanel{${skillBalancePointListeners}get thane(){return n0.Instance.thane}_onRestSkill(){${lowGradeSkillResetPrompt}}alertBack(t,e){if(t){this.control.sendWashSkillPoint(0,!0);let t=BL.getFrame(Ent.Skill).skillPanel;t&&t.resetSetting()}}}`;
const skillWindowCloseHandler = 'class SkillWindow{OnHideWind(){this.skillPanel&&this.skillPanel.checkIsSetting()&&this.skillPanel.cancel()}}';
const skillSetupHandlers = 'class HeroSkillSetup{constructor(){this._fastKeyList=[];this.control={sendSetFastKey:(key)=>this.sentFastKeys.push(key)};this.sentFastKeys=[]}get fastKey(){let t="",e=this._fastKeyList.length;for(let i=0;i<e;i++){let e=this._fastKeyList[i];e.vdata?t+=e.vdata.templateInfo.SonType+",":t+="-1,"}return t}getEmputyItem(){return this._fastKeyList.find((item)=>!item.vdata)||null}checkSkillEquip(){return!1}checkSkillEquiped(skill){return this._fastKeyList.find((slot)=>slot.vdata===skill)||null}getSkillItem(){return null}refreshSkill(){}_onEquipOffSkill(t){t.vdata=null,t.isUsed=!1,this.selectFastSkillData=null,this.selectedFastSkillItem(null),this.__setFastKeyHandler()}onSet(){}selectedFastSkillItem(){}onReplace(t,e){if(this.checkSkillEquiped(t))return;let i=this.checkSkillEquiped(e.getDragData());if(i){this._onEquipOffSkill(i),i.vdata=t;let e=this.getSkillItem(t);e&&e.showEquipIcon(),i.equiping=!1}}__setFastKeyHandler(t,e){if(t){let s=this.checkSkillEquiped(t);if(s){if(this._onEquipOffSkill(s),e){e.setDragData(t);let i=this.getSkillItem(t);i&&i.showEquipIcon()}return}if(e){e.setDragData(t);let i=this.getSkillItem(t);i&&i.showEquipIcon()}}else this.refreshSkill()}getSkillItem(t){return null}onSkillSelect(){if(this.isSetting){let i=0;for(let t=0;t<this._fastKeyList.length;t++){const e=this._fastKeyList[t];if(!e.vdata){e.vdata=this.selectSkillData,this.__setFastKeyHandler(),i=1;break}}0==i&&this.showFull()}}onFastSkillSelect(t){if(this.isSetting)return void this._onEquipOffSkill(t);if(this.equiping){let e,i=this.selectSkillData||this.selectFastSkillData;for(let s of this._fastKeyList)if(t!=e&&s.vdata==i){e=s;break}return e&&(e.vdata=t.vdata),t.vdata=i,this.selectedFastSkillItem(this.selectSkillData?null:t),void this.__setFastKeyHandler()}let e=t.vdata;e&&(this.selectedFastSkillItem(t.vdata?t:null),this.selectSkillData=null,this.selectFastSkillData=e,this.updateSkillSelFlag(e))}__fastKeyMoveHandler(t){if(this.isFastMovingSkill)return;var e=t.data;let i=t.point;var s=this.getEmputyItem();let n=this.checkSkillEquip(e.templateInfo.SonType);if(s&&!n)if(this.isFastMovingSkill=!0,i){s.vdata=e,this.__setFastKeyHandler(),this.control.sendSetFastKey(this.fastKey)}else s.vdata=e,this.__setFastKeyHandler(),this.isFastMovingSkill=!1}}';
const guardWindowHandlers = 'class GuardWindow{OnHideWind(){this.saveFormation(),this.guardModel.currentSelectedGuardInfo=null,this.guardModel.currentSelectedEquipInfo=null,wh.needSaveFormation=!1,wh.isClickGuardList=!1,this.removeEvent()}onTabListClick(){this.guardListShowController.selectedIndex=0,wh.isClickGuardList=!1;}setItemSelect(t){this.setItemSelectNone(),this.guardModel.currentSelectedGuardInfo=t.guardInfo,t.cSelected.selectedIndex=1,this.updateRightView()}saveGuardSkill(){Dh.Instance.updateFastSkill(this._guardInfo.templateId,this._guardInfo.fastSkillKeyTemp)}}';
const guardSkillEditHandlers = 'class GuardSkillEdits{onFastSkillListClickItem(t){if(this.isSetting)return t.info=null,void this.updateSkillFlagShow()}onSkillList1ClickItem(t){if(this.selected){this.updateSkillFlagShow(),this.updateEditMode(),this._selectedItem=t,t.getChild("imgSelect").visible=!0}else this.skillList2.selectNone()}onDrop(){this.updateSkillFlagShow(),this.updateEditMode()}updateDoubleSkillBtnState(){}updateFastSkill(t,e=""){let i=new xh;i.op=wh.OP_UPDATE_FAST_SKILL,i.guardId=t,i.sonTypes=e,vZ.Instance.send(Bn.C_GUARD_REQ,i)}}';
const skillTipPanel = `class SkillItemTips{${skillTipPointListeners}}`;
const skillTile = `class SkillTile{${skillTilePointListeners}refreshView(){${unsafeSkillTilePanelLookup}t=e.checkSkillEquiped(this._data):t=this.checkEquipState();this.refreshCount=(this.refreshCount||0)+1}checkEquipState(){return!1}get thane(){return n0.Instance.thane}}`;
const movementSelector = 'class CampaignMap{constructor(){this.mapId=10002;this._mapNodesData={};this.selfMemberData={teamId:1};this._checkTempPoint={distance:()=>0};this._checkNodePoint={}}getNotHandlerNodeByXY(t,e){for(const t in this._mapNodesData)if(Object.prototype.hasOwnProperty.call(this._mapNodesData,t)){let e=this._mapNodesData[t],i=2;switch(e.info.types){case Gl.COPY_NPC:break}if(this._checkTempPoint.distance(this._checkNodePoint.x,this._checkNodePoint.y)<=i)return e}return null}}';
const selectPoint = 'class AN{static goSelectPoint(t){var e=b6.Instance.mapModel.selectNode;if(e){if(b6.Instance.mapModel.onCollectionId==e.nodeId)return null;return e}return null}}';
const clientSource = `(function clientBundle(){class ur{actionOver(){this._finished=true}};${handler}${movementSelector}${selectPoint}${plotAction}${skillCondition}${skillTipPanel}${freeSkillResetHandler}${skillTile}${skillWindowCloseHandler}${skillSetupHandlers}${guardWindowHandlers}${guardSkillEditHandlers};class HeroInfoHandler{constructor(thane){this.thane=thane}${heroInfoHandler}};globalThis.CampaignMap=CampaignMap;globalThis.AN=AN;globalThis.LocalAttackNodeHandler=__attackNodeHandler;globalThis.LocalPlotAction=ad;globalThis.LocalSkillCondition=ML;globalThis.LocalHeroInfoHandler=HeroInfoHandler;globalThis.LocalSkillItemTips=SkillItemTips;globalThis.LocalSkillBalancePanel=SkillBalancePanel;globalThis.LocalSkillTile=SkillTile;globalThis.LocalHeroSkillSetup=HeroSkillSetup;globalThis.LocalGuardWindow=GuardWindow;})();`;

test('resumes the native Bear route when the map dialogue closes after Huntera two', () => {
  const patched = patchTutorialClientBundle(clientSource);

  assert.match(patched, /function __localTutorialWalkToBear\(\)/);
  assert.match(patched, /mapView\.moveCenterPoint\(new Laya\.Point\(v\.x,v\.y\),\.6,!0\)/);
  assert.match(patched, /typeof v\.attackFun==="function"\)\{if\(!v\.attackFun\(\)\)Wk\.walkNext\(1000106\)\}/);
  assert.match(patched, /controller\.moveArmyByPos\(v\.x,v\.y,!1,!0\)/);
  assert.match(patched, /_localTutorialBearCameraFocused=true/);
  assert.match(patched, /202==Number\(t\).*jL\.getJobSkillTempId\(n0\.Instance\.thane\.templateInfo\.Job\)/);
  assert.ok(patched.indexOf('function __localTutorialWalkToBear()') > patched.indexOf('function clientBundle()'));
  assert.ok(patched.indexOf('function __localTutorialWalkToBear()') < patched.indexOf('class ad extends ur'));
  assert.match(patched, /let t=Wk\.mapModel\.getMapNodeByNodeId\(1000104\),b=Wk\.mapModel\.getMapNodeByNodeId\(1000106\);if\(t&&t\.info&&Number\(t\.info\.state\)===8&&!\(b&&b\.info&&Number\(b\.info\.state\)===8\)\)/);
  assert.match(patched, /currentDieNodeId=e\.nodeId,Number\(this\.mapModel\.mapId\)===10001&&Number\(e\.nodeId\)===1000106&&__localTutorialWalkToBear\(\),Number\(this\.mapModel\.mapId\)===10001&&Number\(e\.nodeId\)===1000108&&__localTutorialWalkToPortal\(\),y_t\.xjy/);
  assert.match(patched, /Number\(this\.mapId\)===10002&&Number\(e\.nodeId\)===1000107\)continue/);
  assert.match(patched, /Number\(AN\.mapModel\.mapId\)===10002&&Number\(e\.nodeId\)===1000107\)return null/);
  assert.doesNotMatch(patched, /_localTutorialBearDialogueComplete&&Wk\.walkNext\(Number\(e\.nodeId\)\)/);

  const calls = [];
  const mapModel = {
    mapId: 10001,
    currentDieNodeId: 1000104,
    getMapNodeByNodeId: (nodeId) => ({ info: { id: nodeId, state: nodeId === 1000104 ? 8 : 0 } }),
  };
  const context = {
    setTimeout: (callback) => callback(),
    vG: {},
    Wk: { mapModel, walkNext: () => calls.push('walkNext') },
    b6: { Instance: {
      mapView: {
        getNpcNodeById: () => ({ x: 12, y: 34, attackFun: () => { calls.push(['attackFun']); return false; } }),
        moveCenterPoint: (point, duration, focus) => calls.push(['camera', point.x, point.y, duration, focus]),
      },
      controller: { moveArmyByPos: (x, y, walk, auto) => { calls.push(['move', x, y, walk, auto]); return true; } },
    } },
    Laya: { Point: class Point { constructor(x, y) { this.x = x; this.y = y; } } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.LocalPlotAction.prototype.actionOver.call({ _finished: false });
  assert.equal(mapModel.currentDieNodeId, 1000106);
  assert.equal(mapModel._localTutorialBearDialogueComplete, true);
  assert.deepEqual(calls, [
    ['camera', 12, 34, 0.6, true],
    ['attackFun'],
    'walkNext',
  ]);

  // A duplicate native node-success notification must not issue a second
  // route while the Bear handoff is already active.
  context.y_t = { xjy: () => {} };
  context.LocalAttackNodeHandler.call({ mapModel }, { readBody: () => ({ nodeId: 1000106 }) });
  assert.deepEqual(calls, [
    ['camera', 12, 34, 0.6, true],
    ['attackFun'],
    'walkNext',
  ]);
  assert.equal(mapModel._localTutorialBearWalkIssued, true);
});

test('does not reroute to the Bear when later story dialogue closes after the Bear is defeated', () => {
  const patched = patchTutorialClientBundle(clientSource);
  const calls = [];
  const mapModel = {
    mapId: 10001,
    currentDieNodeId: 1000106,
    getMapNodeByNodeId: (nodeId) => ({
      info: { id: nodeId, state: nodeId === 1000104 || nodeId === 1000106 ? 8 : 0 },
    }),
  };
  const context = {
    setTimeout: (callback) => callback(),
    Wk: { mapModel, walkNext: () => calls.push('walkNext') },
    b6: { Instance: {
      mapView: { getNpcNodeById: () => { calls.push('getNpcNodeById'); return null; } },
      controller: { moveArmyByPos: () => { calls.push('moveArmyByPos'); return false; } },
    } },
    Laya: { Point: class Point {} },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.LocalPlotAction.prototype.actionOver.call({ _finished: false });

  assert.equal(mapModel._localTutorialBearDialogueComplete, undefined);
  assert.equal(mapModel.currentDieNodeId, 1000106);
  assert.deepEqual(calls, []);
});

test('leaves other targets on the bundled client path and applies the patch idempotently', () => {
  const patched = patchTutorialClientBundle(clientSource);
  assert.equal(patchTutorialClientBundle(patched), patched);
  assert.doesNotMatch(patched, /Number\(e\.nodeId\)===1000104/);
});

test('saves Guard skill setup when closing, changing tabs, or selecting another Guard', () => {
  const patched = patchTutorialClientBundle(clientSource);
  assert.match(patched, /OnHideWind\(\)\{this\.skillView&&this\.skillView\.isSetting&&this\.skillView\.btnSetHandler\(\),this\.saveFormation\(\)/);
  assert.match(patched, /onTabListClick\(\)\{this\.skillView&&this\.skillView\.isSetting&&this\.skillView\.btnSetHandler\(\),this\.guardListShowController/);
  assert.match(patched, /setItemSelect\(t\)\{this\.skillView&&this\.skillView\.isSetting&&this\.skillView\.btnSetHandler\(\),this\.setItemSelectNone\(\)/);
  assert.match(patched, /Dh\.Instance\.updateFastSkill\(this\._guardInfo\.templateId,this\._guardInfo\.fastSkillKeyTemp\)/);
  assert.doesNotMatch(patched, /Dh\.Instance\.updateFastSkill\(this\._guardInfo\.templateId,Fy\.FastSkillKeyTemp\)/,
    'Guard skill saves must use the selected Guard bar, not the pet skill bar');

  const previouslyPatched = clientSource.replace(
    'Dh.Instance.updateFastSkill(this._guardInfo.templateId,this._guardInfo.fastSkillKeyTemp)',
    'Dh.Instance.updateFastSkill(this._guardInfo.templateId,Fy.FastSkillKeyTemp)',
  );
  const migrated = patchTutorialClientBundle(previouslyPatched);
  assert.match(migrated, /Dh\.Instance\.updateFastSkill\(this\._guardInfo\.templateId,this\._guardInfo\.fastSkillKeyTemp\)/,
    'the patch should repair bundles carrying the earlier cross-system argument');

  const calls = [];
  const skillView = { isSetting: true, btnSetHandler: () => calls.push('save-fast-skills') };
  const currentGuard = {};
  const context = {
    wh: { needSaveFormation: true, isClickGuardList: true },
    globalThis: null,
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const window = Object.assign(Object.create(context.LocalGuardWindow.prototype), {
    skillView,
    guardModel: { currentSelectedGuardInfo: currentGuard, currentSelectedEquipInfo: {} },
    guardListShowController: {},
    saveFormation: () => calls.push('save-formation'),
    removeEvent() {},
    setItemSelectNone() { calls.push('clear-selection'); },
    updateRightView() {},
  });
  window.OnHideWind();
  assert.deepEqual(calls.splice(0), ['save-fast-skills', 'save-formation']);

  skillView.isSetting = true;
  window.onTabListClick();
  assert.deepEqual(calls.splice(0), ['save-fast-skills']);

  skillView.isSetting = true;
  window.setItemSelect({ guardInfo: {}, cSelected: { selectedIndex: 0 } });
  assert.deepEqual(calls.splice(0), ['save-fast-skills', 'clear-selection']);
});

test('persists hero active-skill additions, removals, and replacements immediately', () => {
  const patched = patchTutorialClientBundle(clientSource);
  assert.match(patched, /s\.vdata=e,this\.__setFastKeyHandler\(\)\}/);
  assert.match(patched, /else s\.vdata=e,this\.__setFastKeyHandler\(\),this\.isFastMovingSkill=!1\}/);
  assert.match(patched, /this\.selectedFastSkillItem\(null\),this\.__setFastKeyHandler\(\)\}onSet\(\)/);
  assert.match(patched, /e\.vdata=this\.selectSkillData,this\.__setFastKeyHandler\(\),i=1;break/);
  assert.match(patched, /i\.equiping=!1,this\.control\.sendSetFastKey\(this\.fastKey\)\}\}__setFastKeyHandler/);
  assert.match(patched, /this\.selectedFastSkillItem\(this\.selectSkillData\?null:t\),void this\.__setFastKeyHandler\(\)\}let e=t\.vdata/);
  assert.match(patched, /else this\.refreshSkill\(\);this\.control\.sendSetFastKey\(this\.fastKey\)\}getSkillItem/);

  const context = {};
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const makeSkill = (sonType) => ({ templateInfo: { SonType: sonType } });
  const added = new context.LocalHeroSkillSetup();
  added._fastKeyList = [{ vdata: null }];
  added.__fastKeyMoveHandler({ data: makeSkill(201), point: null });
  assert.deepEqual(Array.from(added.sentFastKeys), ['201,']);

  const selectedFromList = new context.LocalHeroSkillSetup();
  selectedFromList._fastKeyList = Array.from({ length: 6 }, () => ({ vdata: null }));
  selectedFromList.isSetting = true;
  selectedFromList.selectSkillData = makeSkill(205);
  selectedFromList.onSkillSelect();
  assert.equal(selectedFromList._fastKeyList[0].vdata, selectedFromList.selectSkillData);
  assert.deepEqual(Array.from(selectedFromList.sentFastKeys), ['205,-1,-1,-1,-1,-1,']);


  const removed = new context.LocalHeroSkillSetup();
  removed._fastKeyList = [{ vdata: makeSkill(201) }];
  removed._onEquipOffSkill(removed._fastKeyList[0]);
  assert.deepEqual(Array.from(removed.sentFastKeys), ['-1,']);

  const replaced = new context.LocalHeroSkillSetup();
  const oldSkill = makeSkill(201);
  const newSkill = makeSkill(202);
  replaced._fastKeyList = [{ vdata: oldSkill }];
  replaced.onReplace(newSkill, { getDragData: () => oldSkill });
  assert.deepEqual(Array.from(replaced.sentFastKeys), ['-1,', '202,']);

  const clicked = new context.LocalHeroSkillSetup();
  const clickedSkill = makeSkill(204);
  const clickedSlot = { vdata: null };
  clicked._fastKeyList = [{ vdata: makeSkill(203) }, clickedSlot];
  clicked.equiping = true;
  clicked.selectSkillData = clickedSkill;
  clicked.onFastSkillSelect(clickedSlot);
  assert.equal(clickedSlot.vdata, clickedSkill);
  assert.deepEqual(Array.from(clicked.sentFastKeys), ['203,204,']);
});

test('free skill reset keeps the bundled free-reset argument', () => {
  const patched = patchTutorialClientBundle(clientSource);
  assert.match(patched, /sendWashSkillPoint\(0,!0\)/);
  assert.doesNotMatch(patched, /sendWashSkillPoint\(0,0\)/);
  assert.match(patched, /try\{let t=BL\.getFrame\(Ent\.Skill\);t&&t\.skillPanel&&t\.skillPanel\.resetSetting\(\)\}catch\(e\)\{\}/);
  assert.match(patched, /if\(this\.thane\.grades<this\.openGrade\)\{let i=B\.Instance\.GetTranslation\("armyII\.viewII\.skill\.content02"\),a=B\.Instance\.GetTranslation\("public\.prompt"\),s=B\.Instance\.GetTranslation\("public\.confirm"\),n=B\.Instance\.GetTranslation\("public\.cancel"\);return void Kr\.Instance\.Show\(Kr\.SIMPLE_ALERT,null,a,i,s,n,this\.alertBack\.bind\(this\)\)\}/);

  const calls = [];
  const context = {
    BL: { getFrame: () => ({ skillPanel: { resetSetting: () => calls.push('reset-setting') } }) },
    Ent: { Skill: 1 },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.LocalSkillBalancePanel.prototype.alertBack.call({
    control: { sendWashSkillPoint: (...args) => calls.push(args) },
  }, true);
  assert.equal(JSON.stringify(calls), JSON.stringify([[0, true], 'reset-setting']));

  const missingFrameContext = {
    BL: { getFrame: () => null },
    Ent: { Skill: 1 },
  };
  missingFrameContext.globalThis = missingFrameContext;
  vm.runInNewContext(patched, missingFrameContext);
  assert.doesNotThrow(() => missingFrameContext.LocalSkillBalancePanel.prototype.alertBack.call({
    control: { sendWashSkillPoint: (...args) => calls.push(args) },
  }, true));
  assert.deepEqual(calls.at(-1), [0, true]);

  for (const getFrame of [
    () => { throw new Error('frame closed during reset'); },
    () => ({ skillPanel: { resetSetting() { throw new Error('panel disposed during reset'); } } }),
  ]) {
    const closingPanelContext = { BL: { getFrame }, Ent: { Skill: 1 } };
    closingPanelContext.globalThis = closingPanelContext;
    vm.runInNewContext(patched, closingPanelContext);
    assert.doesNotThrow(() => closingPanelContext.LocalSkillBalancePanel.prototype.alertBack.call({
      control: { sendWashSkillPoint: (...args) => calls.push(args) },
    }, true));
  }

  const dialogCalls = [];
  const gradeGateContext = {
    B: { Instance: { GetTranslation: (key) => `localized:${key}` } },
    Kr: { SIMPLE_ALERT: 'simple-alert', Instance: { Show: (...args) => dialogCalls.push(args) } },
  };
  gradeGateContext.globalThis = gradeGateContext;
  vm.runInNewContext(patched, gradeGateContext);
  gradeGateContext.LocalSkillBalancePanel.prototype._onRestSkill.call({
    thane: { grades: 6 },
    openGrade: 25,
    alertBack() {},
  });
  assert.equal(dialogCalls.length, 1);
  assert.deepEqual(dialogCalls[0].slice(0, 6), [
    'simple-alert',
    null,
    'localized:public.prompt',
    'localized:armyII.viewII.skill.content02',
    'localized:public.confirm',
    'localized:public.cancel',
  ]);
  assert.equal(typeof dialogCalls[0][6], 'function');
});

test('authoritative point changes refresh skill tiles, selected skill gate, and point balance', () => {
  const patched = patchTutorialClientBundle(clientSource);
  assert.match(patched, /this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.__skillPointChangeHandler,this\)/);
  assert.match(patched, /this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.updateView,this\)/);
  assert.match(patched, /this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.__skillPointChangeHandler,this\).*__skillPointChangeHandler\(\)\{if\(this\._data\).*this\.refreshView\(\)\}/);
  assert.match(patched, /try\{e=BL\.getFrame\(Ent\.Skill\)\.skillPanel\}catch\{\}e&&e\.checkIsSetting\(\)\?/);
  assert.match(patched, /this\.thane\.skillCate\.removeEventListener\(ba\.THANE_SKILL_POINT,this\.__skillPointChangeHandler,this\)/);
  assert.match(patched, /this\.thane\.skillCate\.removeEventListener\(ba\.THANE_SKILL_POINT,this\.updateView,this\)/);

  const listeners = new Map();
  const selectedSkill = { templateId: 10411, templateInfo: { Index: 19 } };
  const rebuiltSelectedSkill = { templateId: 10411, templateInfo: { Index: 19 }, grade: 1 };
  const skillCategory = {
    allSkillList: {},
    addEventListener(type, handler, scope) {
      const entries = listeners.get(type) || [];
      entries.push({ handler, scope });
      listeners.set(type, entries);
    },
    removeEventListener(type, handler, scope) {
      listeners.set(type, (listeners.get(type) || [])
        .filter((entry) => entry.handler !== handler || entry.scope !== scope));
    },
    emit(type) {
      for (const entry of listeners.get(type) || []) entry.handler.call(entry.scope);
    },
  };
  const eventHub = { addEventListener() {}, removeEventListener() {} };
  const refreshed = { selectedSkill: [], pointBalance: 0 };
  const context = {
    n0: { Instance: { thane: { skillCate: skillCategory } } },
    ba: { THANE_SKILL_POINT: 'thane-skill-point' },
    Ke: {
      SKILL_UPGRADE: 'skill-upgrade',
      CLICK_MASTERY_SKILL: 'click-mastery-skill',
      RESET_SKILL_STATE: 'reset-state',
      UPDATE_SKILL_POINT: 'update-point',
      SWITCH_MASTERY: 'switch-mastery',
    },
    rn: { Instance: eventHub },
    BL: { getFrame: () => undefined },
    Ent: { Skill: 1 },
    qo: { Instance: { gold: eventHub } },
    we: { RESOURCE_UPDATE: 'resource-update' },
    Laya: { Event: { CLICK: 'click' }, Handler: { create: (...args) => args } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);

  const detail = new context.LocalSkillItemTips();
  detail.studyBtn = { onClick() {}, offClick() {} };
  detail.upgradeBtn = { onClick() {}, offClick() {} };
  detail.list = {};
  detail.onRender = () => {};
  detail._onStudySkill = () => {};
  detail._onUpgradeSkill = () => {};
  detail.__skillChangeHandler = () => {};
  detail.selectSkillData = selectedSkill;
  detail.setSelectSkillInfo = (skill) => refreshed.selectedSkill.push(skill);
  detail.addEvent();

  const balance = new context.LocalSkillBalancePanel();
  balance.skillResetBtn = { onClick() {}, offClick() {} };
  balance._onRestSkill = () => {};
  balance.updateResetBtn = () => {};
  balance.updateView = () => { refreshed.pointBalance += 1; };
  balance.onMastery = () => {};
  balance.updateGold = () => {};
  balance.addEvent();

  const tile = new context.LocalSkillTile();
  tile.on = () => {};
  tile.off = () => {};
  tile.__clickHandler = () => {};
  tile.__skillChangeHandler = () => {};
  tile.onResetBtnState = () => {};
  tile._data = {};
  tile.initEvent();

  assert.equal((listeners.get('thane-skill-point') || []).length, 3);
  // Hero-info skill-script changes rebuild SkillCategory's node objects.
  // Keep the detail panel on the current node so its activation gate and
  // next-rank button are not calculated from a detached pre-reset object.
  skillCategory.allSkillList[19] = rebuiltSelectedSkill;
  skillCategory.emit('thane-skill-point');
  assert.deepEqual(refreshed.selectedSkill, [rebuiltSelectedSkill]);
  assert.equal(refreshed.pointBalance, 1);
  assert.equal(tile.refreshCount, 1);
  assert.doesNotThrow(() => tile.refreshView());

  detail.removeEvent();
  balance.removeEvent();
  tile.removeEvent();
  assert.equal((listeners.get('thane-skill-point') || []).length, 0);
});

test('the shipped client wrapper encodes a free normal skill reset', () => {
  const bundledClient = fs.readFileSync(path.join(
    __dirname,
    '..',
    'js',
    'bundle_release-ad60bfe795.js',
  ), 'utf8');
  const patched = patchTutorialClientBundle(bundledClient);
  const controlMethod = patched.match(/sendWashSkillPoint\(t,e\)\{Gr\.sendWashSkillPoint\(t,0,e\)\}/)?.[0];
  const senderMethod = patched.match(/static sendWashSkillPoint\(t,e=0,i=!0\)\{[^}]*\}/)?.[0];
  assert.ok(controlMethod);
  assert.ok(senderMethod);
  assert.match(patched, /this\.on\(Laya\.Event\.CLICK,this,this\.__clickHandler\),rn\.Instance\.addEventListener\(Ke\.SKILL_UPGRADE,this\.__skillChangeHandler,this\),rn\.Instance\.addEventListener\(Ke\.CLICK_MASTERY_SKILL,this\.onResetBtnState,this\),this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.__skillPointChangeHandler,this\)/);
  assert.match(patched, /try\{e=BL\.getFrame\(Ent\.Skill\)\.skillPanel\}catch\{\}e&&e\.checkIsSetting\(\)\?/);
  assert.match(patched, /initEvent\(\).*this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.__skillPointChangeHandler,this\).*__skillPointChangeHandler\(\)\{if\(this\._data\).*this\.refreshView\(\)\}/);
  assert.match(patched, /this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.__skillPointChangeHandler,this\)/);
  assert.match(patched, /this\.thane\.skillCate\.addEventListener\(ba\.THANE_SKILL_POINT,this\.updateView,this\)/);
  assert.equal(patched.split('this.control.sendWashSkillPoint(0,!0)').length - 1, 1);
  assert.equal(patched.split('this.control.sendWashSkillPoint(0,0)').length - 1, 0);
  assert.equal(patched.split('if(this.thane.grades<this.openGrade){let i=B.Instance.GetTranslation("armyII.viewII.skill.content02"),a=B.Instance.GetTranslation("public.prompt"),s=B.Instance.GetTranslation("public.confirm"),n=B.Instance.GetTranslation("public.cancel");return void Kr.Instance.Show(Kr.SIMPLE_ALERT,null,a,i,s,n,this.alertBack.bind(this))}').length - 1, 1);
  assert.equal(patched.split('try{let t=BL.getFrame(Ent.Skill);t&&t.skillPanel&&t.skillPanel.resetSetting()}catch(e){}').length - 1, 2);
  assert.equal(patched.split('let t=BL.getFrame(Ent.Skill).skillPanel;t&&t.resetSetting()').length - 1, 0);

  const sentPackets = [];
  const context = {
    br: class ResetRequest { constructor() { this.payType = 0; this.type = 0; } },
    Bn: { C_HERO_SKILLPOINT_RESET: 5184 },
    vZ: { Instance: { send: (code, payload) => sentPackets.push({ code, ...payload }) } },
  };
  vm.runInNewContext(`class Gr{${senderMethod}};globalThis.Gr=Gr;`, context);
  const control = new Function('Gr', `return ({${controlMethod}})`)(context.Gr);
  control.sendWashSkillPoint(0, true);
  assert.deepEqual(sentPackets, [{ code: 5184, payType: 0, type: 0 }]);
  assert.equal(patchTutorialClientBundle(patched), patched);
});

test('Dinah follower cannot consume a movement click or selected-node walk', () => {
  const patched = patchTutorialClientBundle(clientSource);
  const dinah = { nodeId: 1000107, handlerRange: 2, info: { types: 1 } };
  const enemy = { nodeId: 1000203, handlerRange: 2, info: { types: 1 } };
  const context = {
    Gl: { COPY_NPC: 1 },
    Bl: { EXIST: 1 },
    b6: { Instance: { mapModel: { mapId: 10002, selectNode: dinah, onCollectionId: null } } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.AN.mapModel = context.b6.Instance.mapModel;
  const map = new context.CampaignMap();
  map._mapNodesData = { dinah, enemy };
  assert.equal(map.getNotHandlerNodeByXY(0, 0), enemy);
  assert.equal(context.AN.goSelectPoint({ x: 0, y: 0 }), null);
  context.AN.mapModel.selectNode = enemy;
  context.b6.Instance.mapModel.selectNode = enemy;
  assert.equal(context.AN.goSelectPoint({ x: 0, y: 0 }), enemy);
});

test('the native skill condition follows the current class skill template', () => {
  const patched = patchTutorialClientBundle(clientSource);
  const learned = new Set([108]);
  const context = {
    n0: { Instance: { thane: {
      templateInfo: { Job: 1 },
      getSkillBySontype: (sonType) => learned.has(Number(sonType)),
    } } },
    jL: { getJobSkillTempId: (job) => ({ 1: 10811, 2: 20811, 3: 30811 })[Number(job)] },
    mJ: { Instance: { getSkillTemplateInfoById: (id) => ({ SonType: ({ 10811: 108, 20811: 208, 30811: 308 })[Number(id)] }) } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  assert.equal(context.LocalSkillCondition.checkSkillInfo(202), true);
  learned.clear();
  assert.equal(context.LocalSkillCondition.checkSkillInfo(202), false);
  context.n0.Instance.thane.templateInfo.Job = 2;
  learned.add(208);
  assert.equal(context.LocalSkillCondition.checkSkillInfo(202), true);
});

test('reveals Dinah’s unlocked skill in the active Bear battle when hero info updates', () => {
  const patched = patchTutorialClientBundle(clientSource);
  const skillSlot = { data: null, enabled: false };
  const revealCalls = [];
  const rebuiltSkills = [];
  const skillRefreshes = [];
  const appearanceUpdates = [];
  const thane = {
    templateInfo: { Job: 1 },
    skillCate: {
      skillScript: '',
      initAllSkill: (job) => rebuiltSkills.push(job),
      dispatchEvent: (eventName, data) => skillRefreshes.push([eventName, data]),
    },
  };
  const context = {
    K$: {},
    ba: { SKILL_INDEX: 'skill-index', THANE_SKILL_POINT: 'skill-point' },
    Dp: { readHeroInfo: (hero, info, appearanceInfo) => {
      appearanceUpdates.push(appearanceInfo);
      hero.skillCate.skillScript = info.skillScript;
      if (Object.hasOwn(info, 'fastKey')) hero.skillCate.fastKey = info.fastKey;
    } },
    C6: { Instance: { battleModel: { battleId: 'local-tutorial-bear' }, battleUIView: {
      bottomBar: { skillList: { skillItemViews: [{}, skillSlot] } },
    } } },
    jL: {
      getJobSkillTempId: (job) => ({ 1: 10811, 2: 20811, 3: 30811 })[Number(job)],
      showNewSkillInBattle: (index, skillAlias) => {
        revealCalls.push([index, skillAlias]);
        skillSlot.data = { templateId: 10811 };
        skillSlot.enabled = true;
      },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const handler = new context.LocalHeroInfoHandler(thane);

  const firstHeroInfo = { skillScript: '10711', fastKey: '107,-1,-1', fashionCloth: '/robe', fashionArm: '/weapon', hide: false };
  handler.__uHeroInfoHandler({ readBody: () => firstHeroInfo });
  assert.equal(appearanceUpdates[0], firstHeroInfo, 'full hero updates refresh the displayed outfit');
  assert.deepEqual(revealCalls, []);
  assert.equal(skillSlot.data, null);
  assert.deepEqual(rebuiltSkills, [1]);
  assert.deepEqual(skillRefreshes, [['skill-index', null], ['skill-point', null]]);

  handler.__uHeroInfoHandler({ readBody: () => ({ skillScript: '10711,10811', fastKey: '107,-1,-1' }) });
  assert.equal(appearanceUpdates[1], null, 'sparse hero updates do not clear the displayed outfit');
  assert.deepEqual(revealCalls, [[1, 202]]);
  assert.deepEqual(skillSlot.data, { templateId: 10811 });
  assert.equal(skillSlot.enabled, true);
  assert.deepEqual(rebuiltSkills, [1, 1]);
  assert.deepEqual(skillRefreshes, [
    ['skill-index', null], ['skill-point', null],
    ['skill-index', null], ['skill-point', null],
  ]);

  handler.__uHeroInfoHandler({ readBody: () => ({ skillScript: '10711,10811', fastKey: '107,108,-1' }) });
  assert.deepEqual(rebuiltSkills, [1, 1], 'a bar-only update does not rebuild learned skills');
  assert.deepEqual(skillRefreshes, [
    ['skill-index', null], ['skill-point', null],
    ['skill-index', null], ['skill-point', null],
    ['skill-index', null],
  ], 'a saved hotbar refreshes the active skill slots');

  handler.__uHeroInfoHandler({ readBody: () => ({ skillScript: '10711,10811', fastKey: '107,108,-1' }) });
  assert.deepEqual(rebuiltSkills, [1, 1], 'unchanged skill scripts do not rebuild the tree');
  assert.equal(skillRefreshes.length, 5, 'an unchanged hotbar does not dispatch another refresh');
});

test('fails closed if the pinned client no longer has the expected handler shape', () => {
  assert.throws(() => patchTutorialClientBundle('unrecognized bundle'), /Expected one bundled campaign node-success handler/);
  assert.throws(() => patchTutorialClientBundle(handler), /Expected one bundled game-plot action completion handler/);
});

test('walks to the portal when the server re-issues its node-success target', () => {
  const patched = patchTutorialClientBundle(clientSource);

  assert.match(patched, /function __localTutorialWalkToPortal\(\)/);
  assert.match(patched, /Number\(this\.mapModel\.mapId\)===10001&&Number\(e\.nodeId\)===1000108&&__localTutorialWalkToPortal\(\),y_t\.xjy/);
  assert.match(patched, /_localTutorialPortalWalkAt&&t-m\._localTutorialPortalWalkAt<3000/);
  assert.match(patched, /getMapNodeByNodeId\(1000108\)/);
  assert.match(patched, /Wk\.walkNext\(1000108\)/);

  const calls = [];
  const mapModel = {
    mapId: 10001,
    currentDieNodeId: 1000107,
    getMapNodeByNodeId: (nodeId) => ({ info: { id: nodeId, state: 1 } }),
  };
  const context = {
    setTimeout: (callback) => callback(),
    vG: {},
    Wk: { mapModel, walkNext: (nodeId) => calls.push(['walkNext', nodeId]) },
    b6: { Instance: {
      mapView: { getNpcNodeById: () => null, moveCenterPoint: () => {} },
      controller: { moveArmyByPos: () => false },
    } },
    Laya: { Point: class Point { constructor(x, y) { this.x = x; this.y = y; } } },
    y_t: { xjy: () => {} },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  // The 129 handler for the portal sets the target and walks to it.
  context.LocalAttackNodeHandler.call({ mapModel }, { readBody: () => ({ nodeId: 1000108 }) });
  assert.equal(mapModel.currentDieNodeId, 1000108);
  assert.deepEqual(calls, [['walkNext', 1000108]]);
  // A duplicate 129 inside the 3 s throttle does not re-walk.
  context.LocalAttackNodeHandler.call({ mapModel }, { readBody: () => ({ nodeId: 1000108 }) });
  assert.deepEqual(calls, [['walkNext', 1000108]]);
  // The patch stays idempotent with the portal helper present.
  assert.equal(patchTutorialClientBundle(patched), patched);
});
