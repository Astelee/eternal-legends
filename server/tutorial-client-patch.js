'use strict';

const NODE_SUCCESS_TARGET = 'this.mapModel.currentDieNodeId=e.nodeId,';
const FOLLOWER_NODE_CANDIDATE = 'let e=this._mapNodesData[t],i=2;';
const SKIP_DINAH_FOLLOWER_CANDIDATE = 'let e=this._mapNodesData[t];if(Number(this.mapId)===10002&&Number(e.nodeId)===1000107)continue;let i=2;';
const SELECTED_NODE_GUARD = 'if(e){if(b6.Instance.mapModel.onCollectionId==e.nodeId)';
const IGNORE_SELECTED_DINAH_FOLLOWER = 'if(e){if(Number(AN.mapModel.mapId)===10002&&Number(e.nodeId)===1000107)return null;if(b6.Instance.mapModel.onCollectionId==e.nodeId)';
const HERO_INFO_HANDLER = '__uHeroInfoHandler(t){let e=t.readBody(K$);Dp.readHeroInfo(this.thane,e)}';
const REVEAL_BLESSED_SKILL_HANDLER = '__uHeroInfoHandler(t){let e=t.readBody(K$),s=String(this.thane.skillCate&&this.thane.skillCate.skillScript||""),f=String(this.thane.skillCate&&this.thane.skillCate.fastKey||""),a=e&&(e.hasOwnProperty("fashionCloth")||e.hasOwnProperty("fashionArm")||e.hasOwnProperty("hide"))?e:null;Dp.readHeroInfo(this.thane,e,a);let c=this.thane.skillCate;if(c){let j=Number(this.thane.templateInfo&&this.thane.templateInfo.Job)||Number(this.thane.job)||0;if(s!==String(c.skillScript||"")&&typeof c.initAllSkill==="function")j>0&&(c.initAllSkill(j),c.dispatchEvent(ba.SKILL_INDEX,null),c.dispatchEvent(ba.THANE_SKILL_POINT,null));else if(f!==String(c.fastKey||""))c.dispatchEvent(ba.SKILL_INDEX,null)}let i=C6.Instance.battleUIView&&C6.Instance.battleUIView.bottomBar;if(i&&String(e.skillScript||"").split(",").map(Number).includes(jL.getJobSkillTempId(this.thane.templateInfo.Job)))jL.showNewSkillInBattle(1,202)}';
const UNSAFE_SKILL_RESET_PANEL_LOOKUP = 'let t=BL.getFrame(Ent.Skill).skillPanel;t&&t.resetSetting()';
const SAFE_SKILL_RESET_PANEL_LOOKUP = 'try{let t=BL.getFrame(Ent.Skill);t&&t.skillPanel&&t.skillPanel.resetSetting()}catch(e){}';
const UNSAFE_SKILL_CLOSE_CANCEL = 'this.skillPanel&&this.skillPanel.checkIsSetting()&&this.skillPanel.cancel()';
const SAVE_SKILL_SETUP_ON_CLOSE = 'this.skillPanel&&this.skillPanel.checkIsSetting()&&this.skillPanel.onSet()';
// The shared no-argument assignment handler is the commit point for every
// skill-bar mutation. Save there in all modes so edits never depend on the
// panel's Setup/Save toggle or a particular drag callback.
const UNSAFE_SKILL_FASTKEY_DROP_WITH_POINTER = 's.vdata=e,this.__setFastKeyHandler(),this.control.sendSetFastKey(this.fastKey)}';
const SAVE_SKILL_FASTKEY_DROP_WITH_POINTER = 's.vdata=e,this.__setFastKeyHandler()}';
const UNSAFE_SKILL_FASTKEY_DROP_WITHOUT_POINTER = 'else s.vdata=e,this.__setFastKeyHandler(),this.isFastMovingSkill=!1}';
const SAVE_SKILL_FASTKEY_DROP_WITHOUT_POINTER = UNSAFE_SKILL_FASTKEY_DROP_WITHOUT_POINTER;
const UNSAFE_SKILL_LIST_CLICK_ASSIGN = 'e.vdata=this.selectSkillData,this.__setFastKeyHandler(),i=1;break';
const SAVE_SKILL_LIST_CLICK_ASSIGN = UNSAFE_SKILL_LIST_CLICK_ASSIGN;
const UNSAFE_SKILL_FASTKEY_REMOVE = 'this.selectedFastSkillItem(null),this.__setFastKeyHandler()}onSet(){';
const SAVE_SKILL_FASTKEY_REMOVE = UNSAFE_SKILL_FASTKEY_REMOVE;
const UNSAFE_SKILL_FASTKEY_REPLACE = 'i.equiping=!1}}__setFastKeyHandler(t,e){';
const SAVE_SKILL_FASTKEY_REPLACE = 'i.equiping=!1,this.control.sendSetFastKey(this.fastKey)}}__setFastKeyHandler(t,e){';
const UNSAFE_SKILL_FASTKEY_CLICK_ASSIGN = 'this.selectedFastSkillItem(this.selectSkillData?null:t),void this.__setFastKeyHandler()}let e=t.vdata';
const SAVE_SKILL_FASTKEY_CLICK_ASSIGN = UNSAFE_SKILL_FASTKEY_CLICK_ASSIGN;
const UNSAFE_SKILL_FASTKEY_EVENT_MOVE = 'e.setDragData(t);let i=this.getSkillItem(t);i&&i.showEquipIcon()}return}';
const SAVE_SKILL_FASTKEY_EVENT_MOVE = 'e.setDragData(t);let i=this.getSkillItem(t);i&&i.showEquipIcon(),this.control.sendSetFastKey(this.fastKey)}return}';
const UNSAFE_SKILL_FASTKEY_EVENT_ASSIGN = 'if(e){e.setDragData(t);let i=this.getSkillItem(t);i&&i.showEquipIcon()}}else this.refreshSkill()';
const SAVE_SKILL_FASTKEY_EVENT_ASSIGN = 'if(e){e.setDragData(t);let i=this.getSkillItem(t);i&&i.showEquipIcon()}this.control.sendSetFastKey(this.fastKey)}else this.refreshSkill()';
const UNSAFE_SKILL_FASTKEY_ASSIGNMENT_COMMIT = 'else this.refreshSkill()}getSkillItem(t){';
const SAVE_SKILL_FASTKEY_ASSIGNMENT_COMMIT = 'else this.refreshSkill();this.control.sendSetFastKey(this.fastKey)}getSkillItem(t){';
const UNSAFE_GUARD_SKILL_CLOSE = 'OnHideWind(){this.saveFormation(),this.guardModel.currentSelectedGuardInfo=null';
const SAVE_GUARD_SKILL_ON_CLOSE = 'OnHideWind(){this.skillView&&this.skillView.isSetting&&this.skillView.btnSetHandler(),this.saveFormation(),this.guardModel.currentSelectedGuardInfo=null';
const UNSAFE_GUARD_SKILL_TAB_CHANGE = 'onTabListClick(){this.guardListShowController.selectedIndex=0,wh.isClickGuardList=!1;';
const SAVE_GUARD_SKILL_ON_TAB_CHANGE = 'onTabListClick(){this.skillView&&this.skillView.isSetting&&this.skillView.btnSetHandler(),this.guardListShowController.selectedIndex=0,wh.isClickGuardList=!1;';
const UNSAFE_GUARD_SKILL_SELECTION = 'setItemSelect(t){this.setItemSelectNone(),this.guardModel.currentSelectedGuardInfo=t.guardInfo';
const SAVE_GUARD_SKILL_ON_SELECTION = 'setItemSelect(t){this.skillView&&this.skillView.isSetting&&this.skillView.btnSetHandler(),this.setItemSelectNone(),this.guardModel.currentSelectedGuardInfo=t.guardInfo';
const UNSAFE_GUARD_FAST_SKILL_CLEAR = 'onFastSkillListClickItem(t){if(this.isSetting)return t.info=null,void this.updateSkillFlagShow()}onSkillList1ClickItem(t){';
const SAVE_GUARD_FAST_SKILL_CLEAR = 'onFastSkillListClickItem(t){if(this.isSetting)return t.info=null,this.updateSkillFlagShow(),void Dh.Instance.updateFastSkill(this._guardInfo.templateId,this._guardInfo.fastSkillKeyTemp,1)}onSkillList1ClickItem(t){';
const UNSAFE_GUARD_FAST_SKILL_ASSIGN = 'this.updateSkillFlagShow(),this.updateEditMode(),this._selectedItem=t,t.getChild("imgSelect").visible=!0}else this.skillList2.selectNone()';
const SAVE_GUARD_FAST_SKILL_ASSIGN = 'this.updateSkillFlagShow(),Dh.Instance.updateFastSkill(this._guardInfo.templateId,this._guardInfo.fastSkillKeyTemp,1),this.updateEditMode(),this._selectedItem=t,t.getChild("imgSelect").visible=!0}else this.skillList2.selectNone()';
const UNSAFE_GUARD_FAST_SKILL_DROP = 'this.updateSkillFlagShow(),this.updateEditMode()}updateDoubleSkillBtnState()';
const SAVE_GUARD_FAST_SKILL_DROP = 'this.updateSkillFlagShow(),Dh.Instance.updateFastSkill(this._guardInfo.templateId,this._guardInfo.fastSkillKeyTemp,1),this.updateEditMode()}updateDoubleSkillBtnState()';
const UNSAFE_GUARD_FAST_SKILL_CONTROL = 'updateFastSkill(t,e=""){let i=new xh;i.op=wh.OP_UPDATE_FAST_SKILL,i.guardId=t,i.sonTypes=e,vZ.Instance.send(Bn.C_GUARD_REQ,i)}';
const SAVE_GUARD_FAST_SKILL_CONTROL = 'updateFastSkill(t,e="",i=0){let s=new xh;s.op=wh.OP_UPDATE_FAST_SKILL,s.guardId=t,s.type=i,s.sonTypes=e,vZ.Instance.send(Bn.C_GUARD_REQ,s)}';
const UNSAFE_GUARD_SKILL_LOADOUT_SAVE = 'Dh.Instance.updateFastSkill(this._guardInfo.templateId,this._guardInfo.fastSkillKeyTemp)';
const WRONG_GUARD_SKILL_CURRENT_LOADOUT = 'Dh.Instance.updateFastSkill(this._guardInfo.templateId,Fy.FastSkillKeyTemp)';
const SAVE_GUARD_SKILL_CURRENT_LOADOUT = UNSAFE_GUARD_SKILL_LOADOUT_SAVE;
const UNSAFE_LOW_GRADE_SKILL_RESET_PROMPT = 'if(this.thane.grades<this.openGrade)return i=B.Instance.GetTranslation("armyII.viewII.skill.content02"),void Kr.Instance.Show(Kr.SIMPLE_ALERT,null,a,i,s,n,this.alertBack.bind(this));';
const SAFE_LOW_GRADE_SKILL_RESET_PROMPT = 'if(this.thane.grades<this.openGrade){let i=B.Instance.GetTranslation("armyII.viewII.skill.content02"),a=B.Instance.GetTranslation("public.prompt"),s=B.Instance.GetTranslation("public.confirm"),n=B.Instance.GetTranslation("public.cancel");return void Kr.Instance.Show(Kr.SIMPLE_ALERT,null,a,i,s,n,this.alertBack.bind(this))}';
const SKILL_TIP_POINT_LISTENERS = 'addEvent(){this.studyBtn.onClick(this,this._onStudySkill),this.upgradeBtn.onClick(this,this._onUpgradeSkill),this.list.itemRenderer=Laya.Handler.create(this,this.onRender,null,!1),rn.Instance.addEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this)}removeEvent(){this.studyBtn.offClick(this,this._onStudySkill),this.upgradeBtn.offClick(this,this._onUpgradeSkill),rn.Instance.removeEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this)}get thane(){return n0.Instance.thane}';
const SKILL_TIP_POINT_LISTENERS_REFRESHED = 'addEvent(){this.studyBtn.onClick(this,this._onStudySkill),this.upgradeBtn.onClick(this,this._onUpgradeSkill),this.list.itemRenderer=Laya.Handler.create(this,this.onRender,null,!1),rn.Instance.addEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),this.thane.skillCate.addEventListener(ba.THANE_SKILL_POINT,this.__skillPointChangeHandler,this)}removeEvent(){this.studyBtn.offClick(this,this._onStudySkill),this.upgradeBtn.offClick(this,this._onUpgradeSkill),rn.Instance.removeEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),this.thane.skillCate.removeEventListener(ba.THANE_SKILL_POINT,this.__skillPointChangeHandler,this)}__skillPointChangeHandler(){if(this.selectSkillData){let t=this.selectSkillData,e=t.templateInfo&&t.templateInfo.Index,i=!this.isMasterySkill&&this.thane.skillCate.allSkillList[e];this.selectSkillData=i||t;this.setSelectSkillInfo(this.selectSkillData)}}get thane(){return n0.Instance.thane}';
const SKILL_TILE_POINT_LISTENERS = 'initEvent(){this.on(Laya.Event.CLICK,this,this.__clickHandler),rn.Instance.addEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),rn.Instance.addEventListener(Ke.CLICK_MASTERY_SKILL,this.onResetBtnState,this)}removeEvent(){this.off(Laya.Event.CLICK,this,this.__clickHandler),rn.Instance.removeEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),rn.Instance.removeEventListener(Ke.CLICK_MASTERY_SKILL,this.onResetBtnState,this)}';
const SKILL_TILE_POINT_LISTENERS_REFRESHED = 'initEvent(){this.on(Laya.Event.CLICK,this,this.__clickHandler),rn.Instance.addEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),rn.Instance.addEventListener(Ke.CLICK_MASTERY_SKILL,this.onResetBtnState,this),this.thane.skillCate.addEventListener(ba.THANE_SKILL_POINT,this.__skillPointChangeHandler,this)}removeEvent(){this.off(Laya.Event.CLICK,this,this.__clickHandler),rn.Instance.removeEventListener(Ke.SKILL_UPGRADE,this.__skillChangeHandler,this),rn.Instance.removeEventListener(Ke.CLICK_MASTERY_SKILL,this.onResetBtnState,this),this.thane.skillCate.removeEventListener(ba.THANE_SKILL_POINT,this.__skillPointChangeHandler,this)}__skillPointChangeHandler(){if(this._data){let t=this._data.templateInfo,e=t&&t.Index,i=t&&Number(t.MasterType)>=41&&Number(t.MasterType)<=44,s=i?this.thane.skillCate.allExtrajobSkillList[t.MasterType+"_"+e]:this.thane.skillCate.allSkillList[e];s&&(this._data=s,this.isMasterySkill=i,this.tipData=s)}this.refreshView()}';
const UNSAFE_SKILL_TILE_PANEL_LOOKUP = 'let t,e=BL.getFrame(Ent.Skill).skillPanel;e&&e.checkIsSetting()?';
const SAFE_SKILL_TILE_PANEL_LOOKUP = 'let t,e;try{e=BL.getFrame(Ent.Skill).skillPanel}catch{}e&&e.checkIsSetting()?';
const SKILL_BALANCE_POINT_LISTENERS = 'addEvent(){this.skillResetBtn.onClick(this,this._onRestSkill),rn.Instance.addEventListener(Ke.RESET_SKILL_STATE,this.updateResetBtn,this),rn.Instance.addEventListener(Ke.UPDATE_SKILL_POINT,this.updateView,this),rn.Instance.addEventListener(Ke.SWITCH_MASTERY,this.onMastery,this),qo.Instance.gold.addEventListener(we.RESOURCE_UPDATE,this.updateGold,this)}removeEvent(){this.skillResetBtn.offClick(this,this._onRestSkill),rn.Instance.removeEventListener(Ke.RESET_SKILL_STATE,this.updateResetBtn,this),rn.Instance.removeEventListener(Ke.UPDATE_SKILL_POINT,this.updateView,this),rn.Instance.removeEventListener(Ke.SWITCH_MASTERY,this.onMastery,this),qo.Instance.gold.removeEventListener(we.RESOURCE_UPDATE,this.updateGold,this)}';
const SKILL_BALANCE_POINT_LISTENERS_REFRESHED = 'addEvent(){this.skillResetBtn.onClick(this,this._onRestSkill),rn.Instance.addEventListener(Ke.RESET_SKILL_STATE,this.updateResetBtn,this),rn.Instance.addEventListener(Ke.UPDATE_SKILL_POINT,this.updateView,this),rn.Instance.addEventListener(Ke.SWITCH_MASTERY,this.onMastery,this),this.thane.skillCate.addEventListener(ba.THANE_SKILL_POINT,this.updateView,this),qo.Instance.gold.addEventListener(we.RESOURCE_UPDATE,this.updateGold,this)}removeEvent(){this.skillResetBtn.offClick(this,this._onRestSkill),rn.Instance.removeEventListener(Ke.RESET_SKILL_STATE,this.updateResetBtn,this),rn.Instance.removeEventListener(Ke.UPDATE_SKILL_POINT,this.updateView,this),rn.Instance.removeEventListener(Ke.SWITCH_MASTERY,this.onMastery,this),this.thane.skillCate.removeEventListener(ba.THANE_SKILL_POINT,this.updateView,this),qo.Instance.gold.removeEventListener(we.RESOURCE_UPDATE,this.updateGold,this)}';
const BEAR_WALK_HELPER_MARKER = 'function __localTutorialWalkToBear(){';
const BEAR_WALK_HELPER = 'function __localTutorialWalkToBear(){let m=Wk.mapModel;if(!m||Number(m.mapId)!==10001||m._localTutorialBearWalkIssued||m._localTutorialBearHandoffPending)return;m._localTutorialBearWalkIssued=true;m._localTutorialBearHandoffPending=true;setTimeout(()=>{try{let n=m.getMapNodeByNodeId(1000106),v=n&&n.info&&b6.Instance.mapView&&b6.Instance.mapView.getNpcNodeById(n.info.id);m.currentDieNodeId=1000106;if(n)m.selectNode=n;if(!v){Wk.walkNext(1000106);return}let delay=250;if(!m._localTutorialBearCameraFocused&&b6.Instance.mapView.moveCenterPoint){m._localTutorialBearCameraFocused=true;b6.Instance.mapView.moveCenterPoint(new Laya.Point(v.x,v.y),.6,!0);delay=700}setTimeout(()=>{try{if(typeof v.attackFun==="function"){if(!v.attackFun())Wk.walkNext(1000106)}else{let moved=b6.Instance.controller.moveArmyByPos(v.x,v.y,!1,!0);if(!moved)Wk.walkNext(1000106)}}catch(e){try{Wk.walkNext(1000106)}catch{}}},delay)}catch(e){try{Wk.walkNext(1000106)}catch{}}},0)}';
const RESUME_NATIVE_TUTORIAL_WALK = 'Number(this.mapModel.mapId)===10001&&Number(e.nodeId)===1000106&&__localTutorialWalkToBear(),';
// The portal (1000108) is a non-combat MasterType 62 node, so there is no
// attackFun to call: walkNext is the driver and moveArmyByPos to the
// portal's fixed position (1251,210) is the fallback. Unlike the Bear
// helper this is throttled (3 s), not one-shot, so a re-sent 129 for the
// portal — the server re-issues it on every Dinah arrive while the player
// stands there — can retry the walk instead of being swallowed.
const PORTAL_WALK_HELPER_MARKER = 'function __localTutorialWalkToPortal(){';
const PORTAL_WALK_HELPER = 'function __localTutorialWalkToPortal(){let m=Wk.mapModel;if(!m||Number(m.mapId)!==10001)return;let t=Date.now();if(m._localTutorialPortalWalkAt&&t-m._localTutorialPortalWalkAt<3000)return;m._localTutorialPortalWalkAt=t;setTimeout(()=>{try{let n=m.getMapNodeByNodeId(1000108),v=n&&n.info&&b6.Instance.mapView&&b6.Instance.mapView.getNpcNodeById(n.info.id);m.currentDieNodeId=1000108;if(n)m.selectNode=n;if(!v){Wk.walkNext(1000108);return}let delay=250;if(!m._localTutorialPortalCameraFocused&&b6.Instance.mapView.moveCenterPoint){m._localTutorialPortalCameraFocused=true;b6.Instance.mapView.moveCenterPoint(new Laya.Point(v.x,v.y),.6,!0);delay=700}setTimeout(()=>{try{let moved=b6.Instance.controller.moveArmyByPos(v.x,v.y,!1,!0);if(!moved)Wk.walkNext(1000108)}catch(e){try{Wk.walkNext(1000108)}catch{}}},delay)}catch(e){try{Wk.walkNext(1000108)}catch{}}},0)}';
const RESUME_PORTAL_WALK = 'Number(this.mapModel.mapId)===10001&&Number(e.nodeId)===1000108&&__localTutorialWalkToPortal(),';
const BEAR_PLOT_ACTION_OVER = 'class ad extends ur{constructor(t){super(),this._pkg=t}prepare(){super.prepare()}update(){1==this._count&&this.updateImp(),this._count++}actionOver(){super.actionOver()}';
const RESUME_AFTER_BEAR_DIALOGUE = 'class ad extends ur{constructor(t){super(),this._pkg=t}prepare(){super.prepare()}update(){1==this._count&&this.updateImp(),this._count++}actionOver(){super.actionOver();if(Wk.mapModel&&!Wk.mapModel._localTutorialBearDialogueComplete&&Number(Wk.mapModel.mapId)===10001&&(Number(Wk.mapModel.currentDieNodeId)===1000104||Number(Wk.mapModel.currentDieNodeId)===1000106)){let t=Wk.mapModel.getMapNodeByNodeId(1000104),b=Wk.mapModel.getMapNodeByNodeId(1000106);if(t&&t.info&&Number(t.info.state)===8&&!(b&&b.info&&Number(b.info.state)===8)){Wk.mapModel._localTutorialBearDialogueComplete=true;Wk.mapModel.currentDieNodeId=1000106;__localTutorialWalkToBear()}}}';
const SKILL_INFO_CHECK = 'static checkSkillInfo(t){return t=Number(t),Boolean(n0.Instance.thane.getSkillBySontype(t))}';
const GENERIC_TUTORIAL_SKILL_INFO_CHECK = 'static checkSkillInfo(t){if(202==Number(t)){let e=jL.getJobSkillTempId(n0.Instance.thane.templateInfo.Job),i=mJ.Instance.getSkillTemplateInfoById(e);return Boolean(i&&n0.Instance.thane.getSkillBySontype(i.SonType))}return t=Number(t),Boolean(n0.Instance.thane.getSkillBySontype(t))}';
const SYSTEMOPEN_IS_OPEN = 'isSystemOpen(t){const e=this.getOneSystemOpenCfg(t);return!!e&&(!!this.systemopenAlreadySet.has(t)&&this.playerGrade>=e.ShowGrades)}';
// The release config leaves Inventory > Achievements at grade 999 even
// though the local realm implements the Achievement request and Ruby's level
// cap is 160. Treat that tab like the Inventory parent (grade 1), while still
// requiring the server's normal system-open announcement.
const SYSTEMOPEN_IS_OPEN_LOCAL_BAG = 'isSystemOpen(t){const e=this.getOneSystemOpenCfg(t);return!!e&&this.playerGrade>=(Number(t)===10106?1:e.ShowGrades)&&([101,10101,10102].includes(Number(t))||this.systemopenAlreadySet.has(t))}';
const BUTTON_VISIBLE = 'getVisible(){let t=!0;return this.limitShowfunc&&(t=this.limitShowfunc()),this.open&&t}';
const BUTTON_VISIBLE_LOCAL_BAG = 'getVisible(){let t=!0;return this.limitShowfunc&&(t=this.limitShowfunc()),(this.open||this.buttonType==Hc.BAG&&Ok.Instance.isSystemOpen(bk.BAG))&&t}';
function patchTutorialClientBundle(source) {
  const contents = String(source);
  const hasLocalBagUnlock = contents.includes(SYSTEMOPEN_IS_OPEN_LOCAL_BAG)
    || !contents.includes(SYSTEMOPEN_IS_OPEN);
  const hasDynamicBagVisibility = contents.includes(BUTTON_VISIBLE_LOCAL_BAG)
    || !contents.includes(BUTTON_VISIBLE);
  if (contents.includes(BEAR_WALK_HELPER_MARKER)
    && contents.includes(RESUME_NATIVE_TUTORIAL_WALK)
    && contents.includes(PORTAL_WALK_HELPER_MARKER)
    && contents.includes(RESUME_PORTAL_WALK)
    && contents.includes(RESUME_AFTER_BEAR_DIALOGUE)
    && contents.includes(GENERIC_TUTORIAL_SKILL_INFO_CHECK)
    && contents.includes(REVEAL_BLESSED_SKILL_HANDLER)
    && contents.includes(SKIP_DINAH_FOLLOWER_CANDIDATE)
    && contents.includes(IGNORE_SELECTED_DINAH_FOLLOWER)
    && contents.includes(SAFE_SKILL_RESET_PANEL_LOOKUP)
    && contents.includes(SAFE_LOW_GRADE_SKILL_RESET_PROMPT)
    && contents.includes(SAFE_SKILL_TILE_PANEL_LOOKUP)
    && contents.includes(SKILL_TILE_POINT_LISTENERS_REFRESHED)
    && contents.includes(SKILL_TIP_POINT_LISTENERS_REFRESHED)
    && contents.includes(SKILL_BALANCE_POINT_LISTENERS_REFRESHED)
    && contents.includes(SAVE_SKILL_SETUP_ON_CLOSE)
    && contents.includes(SAVE_SKILL_FASTKEY_DROP_WITH_POINTER)
    && contents.includes(SAVE_SKILL_FASTKEY_DROP_WITHOUT_POINTER)
    && contents.includes(SAVE_SKILL_LIST_CLICK_ASSIGN)
    && contents.includes(SAVE_SKILL_FASTKEY_REMOVE)
    && contents.includes(SAVE_SKILL_FASTKEY_REPLACE)
    && contents.includes(SAVE_SKILL_FASTKEY_CLICK_ASSIGN)
    && contents.includes(SAVE_SKILL_FASTKEY_EVENT_MOVE)
    && contents.includes(SAVE_SKILL_FASTKEY_EVENT_ASSIGN)
    && contents.includes(SAVE_SKILL_FASTKEY_ASSIGNMENT_COMMIT)
    && contents.includes(SAVE_GUARD_SKILL_ON_CLOSE)
    && contents.includes(SAVE_GUARD_SKILL_ON_TAB_CHANGE)
    && contents.includes(SAVE_GUARD_SKILL_ON_SELECTION)
    && contents.includes(SAVE_GUARD_SKILL_CURRENT_LOADOUT)
    && contents.includes(SAVE_GUARD_FAST_SKILL_CONTROL)
    && contents.includes(SAVE_GUARD_FAST_SKILL_CLEAR)
    && contents.includes(SAVE_GUARD_FAST_SKILL_ASSIGN)
    && contents.includes(SAVE_GUARD_FAST_SKILL_DROP)
    && !contents.includes(WRONG_GUARD_SKILL_CURRENT_LOADOUT)
    && hasLocalBagUnlock
    && hasDynamicBagVisibility) return contents;

  const targetOccurrences = contents.split(NODE_SUCCESS_TARGET).length - 1;
  if (targetOccurrences !== 1) {
    throw new Error(`Expected one bundled campaign node-success handler, found ${targetOccurrences}`);
  }
  const dialogueOccurrences = contents.split(BEAR_PLOT_ACTION_OVER).length - 1;
  if (dialogueOccurrences !== 1) {
    throw new Error(`Expected one bundled game-plot action completion handler, found ${dialogueOccurrences}`);
  }
  const skillInfoOccurrences = contents.split(SKILL_INFO_CHECK).length - 1;
  if (skillInfoOccurrences !== 1) {
    throw new Error(`Expected one bundled tutorial skill condition handler, found ${skillInfoOccurrences}`);
  }
  const heroInfoHandlerOccurrences = contents.split(HERO_INFO_HANDLER).length - 1;
  if (heroInfoHandlerOccurrences !== 1) {
    throw new Error(`Expected one bundled hero-info update handler, found ${heroInfoHandlerOccurrences}`);
  }
  const followerCandidateOccurrences = contents.split(FOLLOWER_NODE_CANDIDATE).length - 1;
  if (followerCandidateOccurrences !== 1) {
    throw new Error(`Expected one bundled campaign movement node selector, found ${followerCandidateOccurrences}`);
  }
  const selectedNodeOccurrences = contents.split(SELECTED_NODE_GUARD).length - 1;
  if (selectedNodeOccurrences !== 1) {
    throw new Error(`Expected one bundled selected campaign node handler, found ${selectedNodeOccurrences}`);
  }
  const systemOpenOccurrences = contents.split(SYSTEMOPEN_IS_OPEN).length - 1;
  if (systemOpenOccurrences > 1) {
    throw new Error(`Expected at most one bundled system-open handler, found ${systemOpenOccurrences}`);
  }
  const buttonVisibilityOccurrences = contents.split(BUTTON_VISIBLE).length - 1;
  if (buttonVisibilityOccurrences > 1) {
    throw new Error(`Expected at most one bundled toolbar button visibility handler, found ${buttonVisibilityOccurrences}`);
  }
  const unsafeSkillResetPanelOccurrences = contents
    .split(UNSAFE_SKILL_RESET_PANEL_LOOKUP).length - 1;
  if (unsafeSkillResetPanelOccurrences === 0
    && !contents.includes(SAFE_SKILL_RESET_PANEL_LOOKUP)) {
    throw new Error('Expected the bundled skill reset callbacks to guard the Skill window');
  }
  const skillCloseCancelOccurrences = contents.split(UNSAFE_SKILL_CLOSE_CANCEL).length - 1;
  if (skillCloseCancelOccurrences !== 1
    && !contents.includes(SAVE_SKILL_SETUP_ON_CLOSE)) {
    throw new Error(`Expected one skill-panel close cleanup hook, found ${skillCloseCancelOccurrences}`);
  }
  for (const [unsafe, saved, description] of [
    [UNSAFE_SKILL_FASTKEY_DROP_WITH_POINTER, SAVE_SKILL_FASTKEY_DROP_WITH_POINTER,
      'skill drop with pointer coordinates'],
    [UNSAFE_SKILL_FASTKEY_DROP_WITHOUT_POINTER, SAVE_SKILL_FASTKEY_DROP_WITHOUT_POINTER,
      'skill drop without pointer coordinates'],
    [UNSAFE_SKILL_LIST_CLICK_ASSIGN, SAVE_SKILL_LIST_CLICK_ASSIGN,
      'skill-list click assignment'],
    [UNSAFE_SKILL_FASTKEY_REMOVE, SAVE_SKILL_FASTKEY_REMOVE, 'skill removal'],
    [UNSAFE_SKILL_FASTKEY_REPLACE, SAVE_SKILL_FASTKEY_REPLACE, 'skill replacement'],
    [UNSAFE_SKILL_FASTKEY_CLICK_ASSIGN, SAVE_SKILL_FASTKEY_CLICK_ASSIGN,
      'click-based skill assignment'],
    [UNSAFE_SKILL_FASTKEY_EVENT_MOVE, SAVE_SKILL_FASTKEY_EVENT_MOVE,
      'selection-based skill move'],
    [UNSAFE_SKILL_FASTKEY_EVENT_ASSIGN, SAVE_SKILL_FASTKEY_EVENT_ASSIGN,
      'selection-based skill assignment'],
  ]) {
    const occurrences = contents.split(unsafe).length - 1;
    if (occurrences !== 1 && !contents.includes(saved)) {
      throw new Error(`Expected one skill fast-key ${description} hook, found ${occurrences}`);
    }
  }
  const skillFastKeyCommitOccurrences = contents.split(UNSAFE_SKILL_FASTKEY_ASSIGNMENT_COMMIT).length - 1;
  if (skillFastKeyCommitOccurrences !== 1
    && !contents.includes(SAVE_SKILL_FASTKEY_ASSIGNMENT_COMMIT)) {
    throw new Error(`Expected one active skill setup commit hook, found ${skillFastKeyCommitOccurrences}`);
  }
  const guardSkillCloseOccurrences = contents.split(UNSAFE_GUARD_SKILL_CLOSE).length - 1;
  if (guardSkillCloseOccurrences !== 1 && !contents.includes(SAVE_GUARD_SKILL_ON_CLOSE)) {
    throw new Error(`Expected one Guard window close hook, found ${guardSkillCloseOccurrences}`);
  }
  const guardSkillTabChangeOccurrences = contents.split(UNSAFE_GUARD_SKILL_TAB_CHANGE).length - 1;
  if (guardSkillTabChangeOccurrences !== 1 && !contents.includes(SAVE_GUARD_SKILL_ON_TAB_CHANGE)) {
    throw new Error(`Expected one Guard skill tab change hook, found ${guardSkillTabChangeOccurrences}`);
  }
  const guardSkillSelectionOccurrences = contents.split(UNSAFE_GUARD_SKILL_SELECTION).length - 1;
  if (guardSkillSelectionOccurrences !== 1 && !contents.includes(SAVE_GUARD_SKILL_ON_SELECTION)) {
    throw new Error(`Expected one Guard skill selection hook, found ${guardSkillSelectionOccurrences}`);
  }
  for (const [unsafe, saved, description] of [
    [UNSAFE_GUARD_FAST_SKILL_CLEAR, SAVE_GUARD_FAST_SKILL_CLEAR, 'Guard skill removal'],
    [UNSAFE_GUARD_FAST_SKILL_ASSIGN, SAVE_GUARD_FAST_SKILL_ASSIGN, 'Guard skill-list assignment'],
    [UNSAFE_GUARD_FAST_SKILL_DROP, SAVE_GUARD_FAST_SKILL_DROP, 'Guard skill drag or replacement'],
    [UNSAFE_GUARD_FAST_SKILL_CONTROL, SAVE_GUARD_FAST_SKILL_CONTROL, 'Guard skill autosave request'],
  ]) {
    const occurrences = contents.split(unsafe).length - 1;
    if (occurrences !== 1 && !contents.includes(saved)) {
      throw new Error(`Expected one ${description} save hook, found ${occurrences}`);
    }
  }
  const guardSkillLoadoutSaveOccurrences = contents.split(UNSAFE_GUARD_SKILL_LOADOUT_SAVE).length - 1;
  if (guardSkillLoadoutSaveOccurrences !== 1
    && !contents.includes(SAVE_GUARD_SKILL_CURRENT_LOADOUT)
    && !contents.includes(WRONG_GUARD_SKILL_CURRENT_LOADOUT)) {
    throw new Error(`Expected one Guard skill loadout save call, found ${guardSkillLoadoutSaveOccurrences}`);
  }
  const unsafeLowGradeSkillResetPromptOccurrences = contents
    .split(UNSAFE_LOW_GRADE_SKILL_RESET_PROMPT).length - 1;
  if (unsafeLowGradeSkillResetPromptOccurrences !== 1
    && !contents.includes(SAFE_LOW_GRADE_SKILL_RESET_PROMPT)) {
    throw new Error('Expected the bundled free skill-reset confirmation to supply its dialog labels');
  }
  const unsafeSkillTilePanelOccurrences = contents.split(UNSAFE_SKILL_TILE_PANEL_LOOKUP).length - 1;
  if (unsafeSkillTilePanelOccurrences > 1) {
    throw new Error(`Expected at most one bundled skill tile panel lookup, found ${unsafeSkillTilePanelOccurrences}`);
  }
  if (unsafeSkillTilePanelOccurrences === 0
    && !contents.includes(SAFE_SKILL_TILE_PANEL_LOOKUP)) {
    throw new Error('Expected the bundled skill tile refresh to guard the Skill window');
  }
  const skillTipPointListenerOccurrences = contents.split(SKILL_TIP_POINT_LISTENERS).length - 1;
  if (skillTipPointListenerOccurrences !== 1
    && !contents.includes(SKILL_TIP_POINT_LISTENERS_REFRESHED)) {
    throw new Error(`Expected one bundled skill detail panel point listener, found ${skillTipPointListenerOccurrences}`);
  }
  const skillTilePointListenerOccurrences = contents.split(SKILL_TILE_POINT_LISTENERS).length - 1;
  if (skillTilePointListenerOccurrences !== 1
    && !contents.includes(SKILL_TILE_POINT_LISTENERS_REFRESHED)) {
    throw new Error(`Expected one bundled skill tile point listener, found ${skillTilePointListenerOccurrences}`);
  }
  const skillBalancePointListenerOccurrences = contents.split(SKILL_BALANCE_POINT_LISTENERS).length - 1;
  if (skillBalancePointListenerOccurrences !== 1
    && !contents.includes(SKILL_BALANCE_POINT_LISTENERS_REFRESHED)) {
    throw new Error(`Expected one bundled skill point panel listener, found ${skillBalancePointListenerOccurrences}`);
  }
  const patched = contents.replace(
    NODE_SUCCESS_TARGET,
    `${NODE_SUCCESS_TARGET}${RESUME_NATIVE_TUTORIAL_WALK}${RESUME_PORTAL_WALK}`,
  ).replace(BEAR_PLOT_ACTION_OVER, `${BEAR_WALK_HELPER}${PORTAL_WALK_HELPER}${RESUME_AFTER_BEAR_DIALOGUE}`)
    .replace(SKILL_INFO_CHECK, GENERIC_TUTORIAL_SKILL_INFO_CHECK)
    .replace(HERO_INFO_HANDLER, REVEAL_BLESSED_SKILL_HANDLER)
    .replace(FOLLOWER_NODE_CANDIDATE, SKIP_DINAH_FOLLOWER_CANDIDATE)
    .replace(SELECTED_NODE_GUARD, IGNORE_SELECTED_DINAH_FOLLOWER)
    .replace(SYSTEMOPEN_IS_OPEN, SYSTEMOPEN_IS_OPEN_LOCAL_BAG)
    .replace(BUTTON_VISIBLE, BUTTON_VISIBLE_LOCAL_BAG)
    .replace(SKILL_TILE_POINT_LISTENERS, SKILL_TILE_POINT_LISTENERS_REFRESHED)
    .replace(SKILL_TIP_POINT_LISTENERS, SKILL_TIP_POINT_LISTENERS_REFRESHED)
    .replace(SKILL_BALANCE_POINT_LISTENERS, SKILL_BALANCE_POINT_LISTENERS_REFRESHED)
    .replace(UNSAFE_SKILL_CLOSE_CANCEL, SAVE_SKILL_SETUP_ON_CLOSE)
    .replace(UNSAFE_SKILL_FASTKEY_DROP_WITHOUT_POINTER, SAVE_SKILL_FASTKEY_DROP_WITHOUT_POINTER)
    .replace(UNSAFE_SKILL_FASTKEY_DROP_WITH_POINTER, SAVE_SKILL_FASTKEY_DROP_WITH_POINTER)
    .replace(UNSAFE_SKILL_LIST_CLICK_ASSIGN, SAVE_SKILL_LIST_CLICK_ASSIGN)
    .replace(UNSAFE_SKILL_FASTKEY_REMOVE, SAVE_SKILL_FASTKEY_REMOVE)
    .replace(UNSAFE_SKILL_FASTKEY_REPLACE, SAVE_SKILL_FASTKEY_REPLACE)
    .replace(UNSAFE_SKILL_FASTKEY_CLICK_ASSIGN, SAVE_SKILL_FASTKEY_CLICK_ASSIGN)
    .replace(UNSAFE_SKILL_FASTKEY_EVENT_MOVE, SAVE_SKILL_FASTKEY_EVENT_MOVE)
    .replace(UNSAFE_SKILL_FASTKEY_EVENT_ASSIGN, SAVE_SKILL_FASTKEY_EVENT_ASSIGN)
    .replace(UNSAFE_SKILL_FASTKEY_ASSIGNMENT_COMMIT, SAVE_SKILL_FASTKEY_ASSIGNMENT_COMMIT)
    .replace(UNSAFE_GUARD_SKILL_CLOSE, SAVE_GUARD_SKILL_ON_CLOSE)
    .replace(UNSAFE_GUARD_SKILL_TAB_CHANGE, SAVE_GUARD_SKILL_ON_TAB_CHANGE)
    .replace(UNSAFE_GUARD_SKILL_SELECTION, SAVE_GUARD_SKILL_ON_SELECTION)
    .replace(UNSAFE_GUARD_FAST_SKILL_CONTROL, SAVE_GUARD_FAST_SKILL_CONTROL)
    .replace(UNSAFE_GUARD_FAST_SKILL_CLEAR, SAVE_GUARD_FAST_SKILL_CLEAR)
    .replace(UNSAFE_GUARD_FAST_SKILL_ASSIGN, SAVE_GUARD_FAST_SKILL_ASSIGN)
    .replace(UNSAFE_GUARD_FAST_SKILL_DROP, SAVE_GUARD_FAST_SKILL_DROP)
    .replace(WRONG_GUARD_SKILL_CURRENT_LOADOUT, SAVE_GUARD_SKILL_CURRENT_LOADOUT)
    .split(UNSAFE_SKILL_RESET_PANEL_LOOKUP).join(SAFE_SKILL_RESET_PANEL_LOOKUP)
    .replace(UNSAFE_LOW_GRADE_SKILL_RESET_PROMPT, SAFE_LOW_GRADE_SKILL_RESET_PROMPT)
    .split(UNSAFE_SKILL_TILE_PANEL_LOOKUP).join(SAFE_SKILL_TILE_PANEL_LOOKUP);
  return patched;
}

module.exports = { patchTutorialClientBundle };
