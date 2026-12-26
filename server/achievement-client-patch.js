'use strict';

const TRANSLATION_BOOTSTRAP = [
  'window.__localAchievementCategoryEn=function(value){',
  'const labels={"个人成长":"Personal Growth","角色旅途":"Character Journey",',
  '"等级":"Level","战力":"Battle Rating","装备":"Equipment","英灵":"Sylph",',
  '"坐骑":"Mount","技能":"Skills","符文":"Runes","符孔":"Rune Holes",',
  '"士兵":"Troops","星运":"Astrals","灵魂刻印":"Soul Engraving",',
  '"命运守护":"Fate Guardian","龙纹":"Dragon Tattoo","荣誉":"Honor",',
  '"战役":"Campaign","迷宫":"Maze","英灵征战":"Sylph Expedition",',
  '"英灵岛":"Sylph Island","外域":"Outland"};',
  'const text=String(value==null?"":value);return labels[text]||text};',
  'window.__localAchievementExplainEn=function(value){',
  'const text=String(value==null?"":value);let match;',
  'const formatNumber=(number)=>String(number).replace(/\\B(?=(\\d{3})+(?!\\d))/g,",");',
  'if((match=/^总层就点到达(\\d+)点$/.exec(text)))return "Reach "+formatNumber(match[1])+" total Achievement Points";',
  'if((match=/^角色等级到达(\\d+)级$/.exec(text)))return "Reach character level "+match[1];',
  'if((match=/^角色战力到达(\\d+)$/.exec(text)))return "Reach "+formatNumber(match[1])+" Battle Rating";',
  'if((match=/^角色穿戴装备(\\d+)件(\\d+)级装备$/.exec(text)))return "Equip "+match[1]+" pieces of level "+match[2]+" equipment";',
  'if((match=/^角色穿戴(\\d+)件(紫色|橙色)品质的(\\d+)级装备$/.exec(text)))return "Equip "+match[1]+" pieces of level "+match[3]+" "+({"紫色":"Purple","橙色":"Orange"}[match[2]])+" equipment";',
  'if((match=/^强化(\\d+)件装备到(\\d+)级$/.exec(text)))return "Enhance "+match[1]+" equipment pieces to level "+match[2];',
  'if((match=/^进行装备洗练(\\d+)次$/.exec(text)))return "Refine equipment "+match[1]+" times";',
  'if((match=/^拥有(\\d+)只英灵$/.exec(text)))return "Own "+match[1]+" "+(Number(match[1])===1?"Sylph":"Sylphs");',
  'if(text==="角色装备洗炼X次")return "Refine equipment X times";',
  'return text};',
  'window.__localAchievementTitleEn=function(value){',
  'const text=String(value==null?"":value);let match;',
  'if((match=/^提升等级\\.(\\d+)$/.exec(text)))return "Level Up "+match[1];',
  'if((match=/^战力提升\\.(\\d+)$/.exec(text)))return "Battle Rating "+match[1];',
  'if((match=/^装备等级\\.(\\d+)$/.exec(text)))return "Equipment Level "+match[1];',
  'if((match=/^装备品质\\.(\\d+)$/.exec(text)))return "Equipment Quality "+match[1];',
  'const labels={"装备强化":"Equipment Enhancement","装备洗练":"Equipment Refinement",',
  '"英灵助战":"Sylph Collection","英灵品质":"Sylph Quality"};',
  'return labels[text]||text};',
  '',
].join('');

const CATEGORY_MODEL = 'class Rht extends it{constructor(t){if(super(),this.Id=0,this.Type1=0,this.Type1Name="",this.Type2=0,this.Type2Name="",t)for(let e in t)this[e]=t[e]}}class Pht';
const CATEGORY_MODEL_TRANSLATED = 'class Rht extends it{constructor(t){if(super(),this.Id=0,this.Type1=0,this.Type1Name="",this.Type2=0,this.Type2Name="",t)for(let e in t)this[e]=t[e];this.Type1Name=window.__localAchievementCategoryEn(this.Type1Name);this.Type2Name=window.__localAchievementCategoryEn(this.Type2Name)}}class Pht';
const ACHIEVEMENT_MODEL = 'class bht extends it{constructor(t){if(super(),this.Id=0,this.Type1=0,this.Type2=0,this.Type3=0,this.Level=0,this.Target=0,this.Limit="",this.Achievement=0,this.Award="",this.Title="",this.Explain="",t)for(let e in t)this[e]=t[e]}}class xht';
const ACHIEVEMENT_MODEL_TRANSLATED = 'class bht extends it{constructor(t){if(super(),this.Id=0,this.Type1=0,this.Type2=0,this.Type3=0,this.Level=0,this.Target=0,this.Limit="",this.Achievement=0,this.Award="",this.Title="",this.Explain="",t)for(let e in t)this[e]=t[e];this.Title=window.__localAchievementTitleEn(this.Title);this.Explain=window.__localAchievementExplainEn(this.Explain)}}class xht';

const ACHIEVEMENT_TASK_CLAIM_HANDLER = 'onClickReceiveBtnHandler(){tg.Instance.sendReq(2,this._info.Type1,this._info.Type2,this._info.Id)}';
const ACHIEVEMENT_TASK_CLAIM_HANDLER_FIXED = 'onClickReceiveBtnHandler(){if(!this._info)return;const t=window.__localAchievementClaimsPending||(window.__localAchievementClaimsPending=new Set),e=Number(this._info.Id)||0;if(!e||t.has(e))return;t.add(e),this.receiveBtn.enabled=!1,tg.Instance.sendReq(2,this._info.Type1,this._info.Type2,e),Laya.timer.once(5e3,this,()=>{t.delete(e)&&rn.Instance.sendNotification(Ss.INFO_UPDATE)})}';
const ACHIEVEMENT_LIST_HANDLER = '__achieveListInfoHandler(t){const e=t.readBody(ZI).activeRspInfo;for(let t of e)this.model.updateAchievementInfo(t.id,t.value,t.status);rn.Instance.sendNotification(Ss.INFO_UPDATE)}';
const ACHIEVEMENT_LIST_HANDLER_FIXED = '__achieveListInfoHandler(t){const e=t.readBody(ZI).activeRspInfo,i=window.__localAchievementClaimsPending;for(let t of e)this.model.updateAchievementInfo(t.id,t.value,t.status),i&&i.delete(t.id);rn.Instance.sendNotification(Ss.INFO_UPDATE)}';
const ACHIEVEMENT_AWARD_LOOKUP = 'getAchievementAwardByType1(t){const e=I_t.Instance.getConfigMap("t_s_achievement_award");return e.mDataMap.has(t)?e.mDataMap.get(t):null}';
const ACHIEVEMENT_AWARD_LOOKUP_FIXED = 'getAchievementAwardByType1(t){const e=I_t.Instance.getConfigMap("t_s_achievement_award");return window.__localAchievementMergeAwardRows(e,t)}';
const ACHIEVEMENT_SUMMARY_POINT_TOTAL = 'getAchievementTotalPointByType1(t){let e=0;const i=this.getAchievementAwardByType1(t);if(!i)return 0;const s=i.keys();for(let t of s){const s=i.get(t);for(let t of s)e+=t.Achievement}return e}';
const ACHIEVEMENT_SUMMARY_POINT_TOTAL_FIXED = 'getAchievementTotalPointByType1(t){let e=0;const i=this.getAchievementAwardByType1(t);if(!i)return 0;const s=i.keys();for(let t of s){const s=i.get(t);for(let t of s)e+=Number(t.Achievement)||0}return e}';
const ACHIEVEMENT_SUMMARY_REWARD_ADD_EVENT = 'addEvent(){this.receiveBtn.onClick(this,this.onClickReceiveBtnHandler)}';
const ACHIEVEMENT_SUMMARY_REWARD_ADD_EVENT_FIXED = 'addEvent(){this.rewardList.defaultItem="ui://og5jeos3xbyy10psp2w",this.rewardList.setVirtual(),this.rewardList.itemRenderer=Laya.Handler.create(this,this.onRenderRewardItemHandler,null,!1),this.receiveBtn.onClick(this,this.onClickReceiveBtnHandler)}';
const ACHIEVEMENT_SUMMARY_REWARD_REMOVE_EVENT = 'removeEvent(){this.receiveBtn.offClick(this,this.onClickReceiveBtnHandler)}';
const ACHIEVEMENT_SUMMARY_REWARD_REMOVE_EVENT_FIXED = 'removeEvent(){f_t.clearGListHandle(this.rewardList),this.receiveBtn.offClick(this,this.onClickReceiveBtnHandler)}';
const ACHIEVEMENT_SUMMARY_REWARD_RENDERER = 'onClickReceiveBtnHandler(){tg.Instance.sendReq(2,this._info.Id,this._info.Type1,this._info.Type2)}';
const ACHIEVEMENT_SUMMARY_REWARD_RENDERER_FIXED = 'onRenderRewardItemHandler(t,e){e.info=this._rawardDatas[t]}onClickReceiveBtnHandler(){tg.Instance.sendReq(2,this._info.Id,this._info.Type1,this._info.Type2)}';
const ACHIEVEMENT_SUMMARY_CLICK = 'onClickSummaryBtnHandler(){0!=this.viewCtrl.selectedIndex&&(this.viewCtrl.selectedIndex=0,this.summaryView.show())}';
const ACHIEVEMENT_SUMMARY_CLICK_FIXED = 'onClickSummaryBtnHandler(){Laya.timer.clear(this,this.firstDefaultShow),this._localAchievementNavigationChosen=!0,this._localAchievementSelectedType1=0,0!=this.viewCtrl.selectedIndex&&(this.viewCtrl.selectedIndex=0,this.summaryView.show())}';
const ACHIEVEMENT_TREE_CLICK = 'onClickTreeItemHandler(t){this.viewCtrl.selectedIndex=1;const e=t.treeNode,i=e.data;';
const ACHIEVEMENT_TREE_CLICK_FIXED = 'onClickTreeItemHandler(t){Laya.timer.clear(this,this.firstDefaultShow),this._localAchievementNavigationChosen=!0;const e=t.treeNode,i=e.data;this._localAchievementSelectedType1=i.nodeType==yPt.FirstNode?i.type:i.Type1,this.viewCtrl.selectedIndex=1;';
const ACHIEVEMENT_INIT_VIEW = 'initView(){this._selectedTreeNode=new XOt(0,0,null),this.refreshView(),Laya.timer.once(100,this,this.firstDefaultShow)}';
const ACHIEVEMENT_INIT_VIEW_FIXED = 'initView(){this._localAchievementNavigationChosen=!1,this._localAchievementSelectedType1=0,this._selectedTreeNode=new XOt(0,0,null),this.refreshView(),Laya.timer.once(100,this,this.firstDefaultShow)}';
const ACHIEVEMENT_FIRST_DEFAULT_SHOW = 'firstDefaultShow(){this._haveRewardTreeNode?this.onClickTreeItemHandler(this._haveRewardTreeNode):(this.viewCtrl.selectedIndex=0,this.summaryView.show())}';
const ACHIEVEMENT_FIRST_DEFAULT_SHOW_FIXED = 'firstDefaultShow(){if(this._localAchievementNavigationChosen)return;this._haveRewardTreeNode?this.onClickTreeItemHandler(this._haveRewardTreeNode):(this.viewCtrl.selectedIndex=0,this.summaryView.show())}';
const ACHIEVEMENT_TREE_REFRESH = 'refreshView(){this._firstTreeNodes.length=0,this._secondTreeNodeMap=new Map,this.tree.rootNode.removeChildren();';
const ACHIEVEMENT_TREE_REFRESH_FIXED = 'refreshView(){this._haveRewardTreeNode=null,this._firstTreeNodes.length=0,this._secondTreeNodeMap=new Map,this.tree.rootNode.removeChildren();';
const ACHIEVEMENT_RECOVER_SELECT = 'recoverSelectItem(){if(!this._selectedTreeNode.data)return;const t=this._selectedTreeNode.data,e=this._secondTreeNodeMap.get(t.Type1);if(e)for(let i of e){if(i.data.data.Type2==t.Type2){this.tree.selectNode(i);break}}}';
const ACHIEVEMENT_RECOVER_SELECT_FIXED = 'recoverSelectItem(){const t=this._selectedTreeNode.data;if(t){const e=this._secondTreeNodeMap.get(t.Type1);if(e)for(let i of e)if(i.data.data.Type2==t.Type2){this.tree.selectNode(i);break}}if(this._localAchievementSelectedType1){const n=this._firstTreeNodes.find(n=>n.data.type==this._localAchievementSelectedType1);n&&this.tree.expandAll(n)}}';

function localAwardRows(rows) {
  const categories = new Set([
    ...Array.from({ length: 10 }, (_unused, index) => `1:${index + 5}`),
    ...Array.from({ length: 4 }, (_unused, index) => `2:${index + 2}`),
  ]);
  return (Array.isArray(rows) ? rows : []).filter((row) => categories.has(
    `${Number(row && row.Type1)}:${Number(row && row.Type2)}`,
  )).map((row) => {
    if (Number(row && row.Type3) !== 1105 || Number(row && row.Target) <= 6) return row;
    return {
      ...row,
      Target: 6,
      Explain: String(row.Explain || '').replace(/Own troops of \d+ different types/i,
        'Own troops of 6 different types'),
    };
  });
}

function achievementAwardBootstrap(rows) {
  return `window.__localAchievementAwardRows=${JSON.stringify(localAwardRows(rows))};`
    + 'window.__localAchievementMergeAwardRows=function(config,type1){'
    + 'const map=config&&config.mDataMap;if(!map)return null;'
    + 'const key=Number(type1),rows=(window.__localAchievementAwardRows||[])'
    + '.filter(row=>Number(row.Type1)===key);let grouped=map.get(key);'
    + 'if(!rows.length)return grouped||null;if(!grouped){grouped=new Map;map.set(key,grouped)}'
    + 'for(const row of rows){const subkey=Number(row.Type2);let list=grouped.get(subkey);'
    + 'if(!list){list=[];grouped.set(subkey,list)}'
    + 'const existing=list.find(entry=>Number(entry.Id)===Number(row.Id));'
    + 'if(existing)Object.assign(existing,row);else list.push(row)}'
    + 'return grouped};';
}

function replaceExactlyOnce(source, original, replacement, label) {
  const count = source.split(original).length - 1;
  if (count !== 1) throw new Error(`Expected one ${label} in the client bundle, found ${count}`);
  return source.replace(original, replacement);
}

function patchAchievementClientBundle(source, rows = []) {
  const contents = String(source || '');
  if (contents.includes('window.__localAchievementCategoryEn=function(value){')
    && contents.includes('window.__localAchievementTitleEn=function(value){')
    && contents.includes('window.__localAchievementAwardRows=')
    && contents.includes(ACHIEVEMENT_AWARD_LOOKUP_FIXED)
    && contents.includes(ACHIEVEMENT_SUMMARY_POINT_TOTAL_FIXED)
    && contents.includes(ACHIEVEMENT_SUMMARY_REWARD_ADD_EVENT_FIXED)
    && contents.includes(ACHIEVEMENT_SUMMARY_REWARD_REMOVE_EVENT_FIXED)
    && contents.includes(ACHIEVEMENT_SUMMARY_REWARD_RENDERER_FIXED)
    && contents.includes(CATEGORY_MODEL_TRANSLATED)
    && contents.includes(ACHIEVEMENT_MODEL_TRANSLATED)
    && contents.includes(ACHIEVEMENT_TASK_CLAIM_HANDLER_FIXED)
    && contents.includes(ACHIEVEMENT_LIST_HANDLER_FIXED)
    && contents.includes(ACHIEVEMENT_SUMMARY_CLICK_FIXED)
    && contents.includes(ACHIEVEMENT_TREE_CLICK_FIXED)
    && contents.includes(ACHIEVEMENT_INIT_VIEW_FIXED)
    && contents.includes(ACHIEVEMENT_FIRST_DEFAULT_SHOW_FIXED)
    && contents.includes(ACHIEVEMENT_TREE_REFRESH_FIXED)
    && contents.includes(ACHIEVEMENT_RECOVER_SELECT_FIXED)
    && contents.includes('this.taskList.refreshVirtualList()')) return contents;

  let patched = replaceExactlyOnce(contents, CATEGORY_MODEL, CATEGORY_MODEL_TRANSLATED,
    'Achievement category model');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_MODEL, ACHIEVEMENT_MODEL_TRANSLATED,
    'Achievement detail model');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_TASK_CLAIM_HANDLER, ACHIEVEMENT_TASK_CLAIM_HANDLER_FIXED,
    'Achievement task claim button handler');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_LIST_HANDLER, ACHIEVEMENT_LIST_HANDLER_FIXED,
    'Achievement list response handler');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_SUMMARY_CLICK, ACHIEVEMENT_SUMMARY_CLICK_FIXED,
    'Achievement summary selection handler');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_TREE_CLICK, ACHIEVEMENT_TREE_CLICK_FIXED,
    'Achievement category selection handler');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_INIT_VIEW, ACHIEVEMENT_INIT_VIEW_FIXED,
    'Achievement navigation selection initialization');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_FIRST_DEFAULT_SHOW, ACHIEVEMENT_FIRST_DEFAULT_SHOW_FIXED,
    'Achievement delayed default selection');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_TREE_REFRESH, ACHIEVEMENT_TREE_REFRESH_FIXED,
    'Achievement tree refresh selection reset');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_RECOVER_SELECT, ACHIEVEMENT_RECOVER_SELECT_FIXED,
    'Achievement category selection recovery');
  patched = replaceExactlyOnce(patched, ACHIEVEMENT_AWARD_LOOKUP, ACHIEVEMENT_AWARD_LOOKUP_FIXED,
    'Achievement award table lookup');
  patched = replaceExactlyOnce(patched,
    ACHIEVEMENT_SUMMARY_POINT_TOTAL,
    ACHIEVEMENT_SUMMARY_POINT_TOTAL_FIXED,
    'Achievement summary point total number conversion');
  patched = replaceExactlyOnce(patched,
    ACHIEVEMENT_SUMMARY_REWARD_ADD_EVENT,
    ACHIEVEMENT_SUMMARY_REWARD_ADD_EVENT_FIXED,
    'Achievement summary reward item renderer initialization');
  patched = replaceExactlyOnce(patched,
    ACHIEVEMENT_SUMMARY_REWARD_REMOVE_EVENT,
    ACHIEVEMENT_SUMMARY_REWARD_REMOVE_EVENT_FIXED,
    'Achievement summary reward item renderer cleanup');
  patched = replaceExactlyOnce(patched,
    ACHIEVEMENT_SUMMARY_REWARD_RENDERER,
    ACHIEVEMENT_SUMMARY_REWARD_RENDERER_FIXED,
    'Achievement summary reward item renderer');
  patched = replaceExactlyOnce(patched,
    'this.taskList.numItems=this._achievementAwards.length):this.clear()',
    'this.taskList.numItems=this._achievementAwards.length,this.taskList.refreshVirtualList()):this.clear()',
    'Achievement task list refresh');
  patched = replaceExactlyOnce(patched,
    'this.numPointText.text=""+this._info.Achievement,this.titleText.text=this._info.Title;const s=t>=this._info.Target?"#00FF00":"#FF0000";this.targetRichText.text=this._info.Explain+"  "+B.Instance.GetTranslation("SRole.AchievementCom.text1",s,t,this._info.Target),this.stateCtrl.selectedIndex=e,this._rawardDatas.length=0;const n=this._info.Award.split("|")',
    'this.numPointText.text=""+this._info.Achievement,this.titleText.text=this._info.Title;const s=t>=this._info.Target?"#00FF00":"#FF0000";this.targetRichText.text=this._info.Explain+"  "+B.Instance.GetTranslation("SRole.AchievementCom.text1",s,t,this._info.Target),this.stateCtrl.selectedIndex=e,this.receiveBtn.enabled=1===e&&!(window.__localAchievementClaimsPending&&window.__localAchievementClaimsPending.has(this._info.Id)),this._rawardDatas.length=0;const n=this._info.Award.split("|")',
    'Achievement claim button state');
  return `${TRANSLATION_BOOTSTRAP}${achievementAwardBootstrap(rows)}${patched}`;
}

module.exports = { achievementAwardBootstrap, localAwardRows, patchAchievementClientBundle };
