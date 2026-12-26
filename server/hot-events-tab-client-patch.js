'use strict';

const HOT_EVENTS_REFRESH = 'if(this._numberOfActivity!=this.funnyData.length){if(0!=this._activityType)for(let t=0,e=this.tabData.length;t<e;t++){if(this.tabData[t].type==this._activityType){this._index=t;break}}this.tabList.selectedIndex=this._index,this._numberOfActivity=this.funnyData.length}this.tabList.numItems=this.tabData.length,this.tabData.length?this.onSelectTab(this._index):this.onActivityCodeHandler()';
const HOT_EVENTS_REFRESH_GUARDED = 'if(this._numberOfActivity!=this.funnyData.length){if(0!=this._activityType){let t=this.tabData.findIndex(t=>t.type==this._activityType);this._index=t>=0?t:0}this._numberOfActivity=this.funnyData.length}this._index=this.tabData.length?Math.max(0,Math.min(this._index,this.tabData.length-1)):0,this.tabList.numItems=this.tabData.length,this.tabData.length?(this.tabList.selectedIndex=this._index,this.onSelectTab(this._index)):this.onActivityCodeHandler()';
const HOT_EVENTS_SELECT = 'onSelectTab(t){if(!this.tabList||this.tabList.isDisposed)return;this._intervalTime=Laya.Browser.now(),this.tabList.selectedIndex=t;let e=this.tabData[t];e&&(rp.Instance.selectedId=this.tabData[t].id,this.onShowContentType(e.type,this.tabData[t].id))}';
const HOT_EVENTS_SELECT_GUARDED = 'onSelectTab(t){if(!this.tabList||this.tabList.isDisposed||!Array.isArray(this.tabData))return;let e=Number(t);if(!Number.isInteger(e)||e<0||e>=this.tabData.length)return;this._intervalTime=Laya.Browser.now(),this.tabList.numItems=this.tabData.length,this.tabList.selectedIndex=e;let r=this.tabData[e];r&&(rp.Instance.selectedId=r.id,this.onShowContentType(r.type,r.id))}';
const HOT_EVENTS_DATE_FILTER = 'if(this._showData[e].showEnd<this.playerModel.nowDate||this._showData[e].showStart>this.playerModel.nowDate)continue;';
const HOT_EVENTS_DATE_FILTER_ADMIN = 'if(this._showData[e].showEnd<this.playerModel.nowDate||(this._showData[e].showStart>this.playerModel.nowDate&&String(this._showData[e].id).indexOf("local-hot-")!==0&&String(this._showData[e].id).indexOf("local-calendar-")!==0))continue;';
const HOT_EVENTS_MODEL_DATE_FILTER = 'this._data[i].showEnd<this.playerModel.nowDate||this._data[i].showStart>this.playerModel.nowDate||this._data[i].type!=Vc.TYPE_ONLINE&&(this._data[i].type!=Vc.TYPE_LEAVE||this.playerInfo.isBackPlayer)&&(this._data[i].type==Vc.TYPE_DELETE_CHARGE&&-3==this._data[i].state||this._data[i].type==Vc.TYPE_DELETE_FILELEVEL&&-3==this._data[i].state||this._showData.push(this._data[i]));';
const HOT_EVENTS_MODEL_DATE_FILTER_ADMIN = 'this._data[i].showEnd<this.playerModel.nowDate||(this._data[i].showStart>this.playerModel.nowDate&&String(this._data[i].id).indexOf("local-hot-")!==0&&String(this._data[i].id).indexOf("local-calendar-")!==0)||this._data[i].type!=Vc.TYPE_ONLINE&&(this._data[i].type!=Vc.TYPE_LEAVE||this.playerInfo.isBackPlayer)&&(this._data[i].type==Vc.TYPE_DELETE_CHARGE&&-3==this._data[i].state||this._data[i].type==Vc.TYPE_DELETE_FILELEVEL&&-3==this._data[i].state||this._showData.push(this._data[i]));';
const HOT_EVENTS_ROSTER_REFRESH = 'readFunnyData(t,e,i,s,n){let a=i.actives;';
const HOT_EVENTS_ROSTER_REFRESH_REPLACEMENT = 'readFunnyData(t,e,i,s,n){if(0===s){for(;t.length>0;)t.pop().dispose();e.clear()}let a=i.actives;';

function patchOfficialHotPreviewTime(source) {
  const contents = String(source);
  const start = contents.indexOf('class het extends oet{');
  const end = contents.indexOf('class det extends fgui.GComponent{', start);
  if (start < 0 || end < 0) throw new Error('Expected the generic Hot Events panel in the active client bundle');
  const segment = contents.slice(start, end);
  const original = 'setTimeText(){this.timeTxt.text=B.Instance.GetTranslation("funny.FunnyRightView.active.timeText",mo.getMonthDayString(this._infoData.startTime),mo.getMonthDayString(this._infoData.endTime)),this.setRemainTime()}';
  const preview = 'setTimeText(){if(this._infoData&&String(this._infoData.id).indexOf("local-hot-official-")===0){this.timeTxt.text="",this.timeTxt.visible=!1;return}this.timeTxt.visible=!0,this.timeTxt.text=B.Instance.GetTranslation("funny.FunnyRightView.active.timeText",mo.getMonthDayString(this._infoData.startTime),mo.getMonthDayString(this._infoData.endTime)),this.setRemainTime()}';
  if (segment.includes(preview) && !segment.includes(original)) return contents;
  if (segment.split(original).length !== 2 || segment.includes(preview)) throw new Error('Generic Hot Events time patch anchor changed');
  return contents.slice(0, start) + segment.replace(original, preview) + contents.slice(end);
}
function patchHotEventsTabRefreshBundle(source) {
  const contents = String(source);
  const refreshMatches = contents.split(HOT_EVENTS_REFRESH).length - 1;
  const refreshAlreadyPatched = contents.split(HOT_EVENTS_REFRESH_GUARDED).length - 1;
  const selectMatches = contents.split(HOT_EVENTS_SELECT).length - 1;
  const selectAlreadyPatched = contents.split(HOT_EVENTS_SELECT_GUARDED).length - 1;
  const dateFilterMatches = contents.split(HOT_EVENTS_DATE_FILTER).length - 1;
  const dateFilterAlreadyPatched = contents.split(HOT_EVENTS_DATE_FILTER_ADMIN).length - 1;
  const modelDateFilterMatches = contents.split(HOT_EVENTS_MODEL_DATE_FILTER).length - 1;
  const modelDateFilterAlreadyPatched = contents.split(HOT_EVENTS_MODEL_DATE_FILTER_ADMIN).length - 1;
  const rosterRefreshMatches = contents.split(HOT_EVENTS_ROSTER_REFRESH).length - 1;
  const rosterRefreshAlreadyPatched = contents.split(HOT_EVENTS_ROSTER_REFRESH_REPLACEMENT).length - 1;
  if (refreshMatches === 0 && refreshAlreadyPatched === 1
    && selectMatches === 0 && selectAlreadyPatched === 1
    && dateFilterMatches === 0 && dateFilterAlreadyPatched <= 1
    && modelDateFilterMatches === 0 && modelDateFilterAlreadyPatched <= 1
    && rosterRefreshMatches === 0 && rosterRefreshAlreadyPatched === 1) return patchOfficialHotPreviewTime(contents);
  if (refreshMatches !== 1 || selectMatches !== 1
    || refreshAlreadyPatched !== 0 || selectAlreadyPatched !== 0
    || dateFilterMatches > 1 || dateFilterAlreadyPatched > 1
    || (dateFilterMatches && dateFilterAlreadyPatched)
    || modelDateFilterMatches > 1 || modelDateFilterAlreadyPatched > 1
    || (modelDateFilterMatches && modelDateFilterAlreadyPatched)
    || rosterRefreshMatches !== 1 || rosterRefreshAlreadyPatched !== 0) {
    throw new Error(`Expected one unpatched Hot Events refresh and selection method, found refresh=${refreshMatches}/${refreshAlreadyPatched} selection=${selectMatches}/${selectAlreadyPatched}`);
  }
  let patched = contents
    .replace(HOT_EVENTS_REFRESH, HOT_EVENTS_REFRESH_GUARDED)
    .replace(HOT_EVENTS_SELECT, HOT_EVENTS_SELECT_GUARDED)
    .replace(HOT_EVENTS_ROSTER_REFRESH, HOT_EVENTS_ROSTER_REFRESH_REPLACEMENT);
  if (dateFilterMatches === 1) patched = patched.replace(HOT_EVENTS_DATE_FILTER, HOT_EVENTS_DATE_FILTER_ADMIN);
  if (modelDateFilterMatches === 1) {
    patched = patched.replace(HOT_EVENTS_MODEL_DATE_FILTER, HOT_EVENTS_MODEL_DATE_FILTER_ADMIN);
  }
  return patchOfficialHotPreviewTime(patched);
}

module.exports = {
  HOT_EVENTS_REFRESH,
  HOT_EVENTS_SELECT,
  HOT_EVENTS_DATE_FILTER,
  HOT_EVENTS_MODEL_DATE_FILTER,
  HOT_EVENTS_ROSTER_REFRESH,
  HOT_EVENTS_ROSTER_REFRESH_REPLACEMENT,
  patchHotEventsTabRefreshBundle,
};
