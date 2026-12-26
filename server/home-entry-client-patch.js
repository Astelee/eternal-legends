'use strict';

const FARM_ENTER_PANEL = '[Ent.FarmEnterWnd]:{';
const FARM_ENTER_PANEL_END = '},[Ent.';
const FARM_ENTER_ON_SHOW = 'OnShowWind(){super.OnShowWind()}';
const FARM_ENTER_ON_SHOW_WITH_REQUEST =
  'OnShowWind(){super.OnShowWind(),YM.Instance.sendReqFarmInfo(YM.Instance.thane.userId)}';
const FARM_ENTER_REMOVE_EVENTS = 'removeEvent(){this.pasture.off(Laya.Event.MOUSE_OVER,this,this.pastureBtnOver),this.pasture.off(Laya.Event.MOUSE_OUT,this,this.onPastureOut),this.pasture.off(Laya.Event.CLICK,this,this.onPastureClick),this.navigation.off(Laya.Event.MOUSE_OVER,this,this.navigationOver),this.navigation.off(Laya.Event.MOUSE_OUT,this,this.navigationOut),this.navigation.off(Laya.Event.CLICK,this,this.navigationClick),this.farm.off(Laya.Event.MOUSE_OVER,this,this.farmOver),this.farm.off(Laya.Event.MOUSE_OUT,this,this.farmOut),this.farm.off(Laya.Event.CLICK,this,this.farmClick)}';
const FARM_ENTER_REMOVE_EVENTS_WITH_HOUSE = 'removeEvent(){this.pasture.off(Laya.Event.MOUSE_OVER,this,this.pastureBtnOver),this.pasture.off(Laya.Event.MOUSE_OUT,this,this.onPastureOut),this.pasture.off(Laya.Event.CLICK,this,this.onPastureClick),this.navigation.off(Laya.Event.MOUSE_OVER,this,this.navigationOver),this.navigation.off(Laya.Event.MOUSE_OUT,this,this.navigationOut),this.navigation.off(Laya.Event.CLICK,this,this.navigationClick),this.farm.off(Laya.Event.MOUSE_OVER,this,this.farmOver),this.farm.off(Laya.Event.MOUSE_OUT,this,this.farmOut),this.farm.off(Laya.Event.CLICK,this,this.farmClick),this.house.off(Laya.Event.MOUSE_OVER,this,this.houseOver),this.house.off(Laya.Event.MOUSE_OUT,this,this.houseOut),this.house.off(Laya.Event.CLICK,this,this.houseClick),this.fire.off(Laya.Event.MOUSE_OVER,this,this.fireOver),this.fire.off(Laya.Event.MOUSE_OUT,this,this.fireOut),this.fire.off(Laya.Event.CLICK,this,this.fireClick)}';
const HOUSE_PANEL_SHOW = 'OnShowWind(){super.OnShowWind(),this.leftCom.init(),this.furnitureLayer.init(),this.onHouseInfoUpdate(),this.onHouseFriendsUpdate(),this.initEvent(),_j.sendHouseFriends()}';
const HOUSE_PANEL_SHOW_WITHOUT_MAP_REQUIREMENT = 'OnShowWind(){super.OnShowWind(),this.leftCom.init(),this.furnitureLayer&&this.furnitureLayer.init(),this.onHouseInfoUpdate(),this.onHouseFriendsUpdate(),this.initEvent(),_j.sendHouseFriends()}';
const HOUSE_MAP_ENTRY = 'initView(){this._mapView.setFurniture(),QQ.Instance.open(Ent.HouseUIWnd),GM.Instance.instHide()}';
const HOUSE_MAP_ENTRY_WITH_REQUEST = 'initView(){this._mapView.setFurniture(),_j.enterHouse(),QQ.Instance.open(Ent.HouseUIWnd),GM.Instance.instHide()}';
const BONFIRE_MAP_ENTRY = 'initView(){QQ.Instance.open(Ent.BonFireUIWnd)}';
const BONFIRE_MAP_ENTRY_WITH_REQUEST = 'initView(){_j.enterBonFire(),QQ.Instance.open(Ent.BonFireUIWnd)}';

function replaceUnique(contents, before, after, label) {
  const occurrences = contents.split(before).length - 1;
  const patchedOccurrences = contents.split(after).length - 1;
  if (occurrences === 0 && patchedOccurrences === 1) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label}, found ${occurrences}`);
  }
  return contents.replace(before, after);
}

function patchHomeEntryClientBundle(source) {
  let contents = String(source);
  const panelStart = contents.indexOf(FARM_ENTER_PANEL);
  const panelEnd = contents.indexOf(FARM_ENTER_PANEL_END, panelStart);
  if (panelStart < 0 || panelEnd < 0) {
    throw new Error('Expected the bundled Home entry panel');
  }

  const panel = contents.slice(panelStart, panelEnd);
  const patchedPanel = replaceUnique(panel, FARM_ENTER_ON_SHOW,
    FARM_ENTER_ON_SHOW_WITH_REQUEST, 'Home entry farm-state request');
  const withEventCleanup = replaceUnique(patchedPanel, FARM_ENTER_REMOVE_EVENTS,
    FARM_ENTER_REMOVE_EVENTS_WITH_HOUSE, 'Home entry House/Bonfire event cleanup');
  contents = `${contents.slice(0, panelStart)}${withEventCleanup}${contents.slice(panelEnd)}`;

  const housePanelStart = contents.indexOf('[Ent.HouseUIWnd]:{');
  const housePanelEnd = contents.indexOf(FARM_ENTER_PANEL_END, housePanelStart);
  if (housePanelStart < 0 || housePanelEnd < 0) {
    throw new Error('Expected the bundled House panel');
  }
  const housePanel = contents.slice(housePanelStart, housePanelEnd);
  const safeHousePanel = replaceUnique(housePanel, HOUSE_PANEL_SHOW,
    HOUSE_PANEL_SHOW_WITHOUT_MAP_REQUIREMENT, 'House panel initialization');
  contents = `${contents.slice(0, housePanelStart)}${safeHousePanel}${contents.slice(housePanelEnd)}`;

  contents = replaceUnique(contents, HOUSE_MAP_ENTRY, HOUSE_MAP_ENTRY_WITH_REQUEST,
    'House map-entry state request');
  contents = replaceUnique(contents, BONFIRE_MAP_ENTRY, BONFIRE_MAP_ENTRY_WITH_REQUEST,
    'Bonfire map-entry state request');
  return contents;
}

module.exports = { patchHomeEntryClientBundle };
