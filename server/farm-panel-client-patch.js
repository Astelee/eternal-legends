'use strict';

const FARM_SKIN_INITIALIZATION =
  'this.farmModel.curSelectedFarmInfo.skinId=SG.Instance.getOwnerHometownSkin().skinId';
const FARM_SKIN_INITIALIZATION_WITH_FALLBACK =
  'this.farmModel.curSelectedFarmInfo.skinId=(SG.Instance.getOwnerHometownSkin()||{skinId:1001}).skinId';
const FARM_ANIMAL_UPDATE = 'var e,i=this._data.animalList;';
const FARM_ANIMAL_UPDATE_WITH_GUARD = 'var e,i=this._data?this._data.animalList:[];';
const PASTURE_CLICK = 'pastureBtnClick(){if(this._curSelectedFarm.userId';
const PASTURE_CLICK_WITH_GUARD = 'pastureBtnClick(){if(!this._curSelectedFarm)return;if(this._curSelectedFarm.userId';

function replaceUnique(source, before, after, label) {
  const occurrences = source.split(before).length - 1;
  const patchedOccurrences = source.split(after).length - 1;
  if (occurrences === 0 && patchedOccurrences === 1) return source;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label}, found ${occurrences}`);
  }
  return source.replace(before, after);
}

function patchFarmPanelClientBundle(source) {
  let contents = String(source);
  contents = replaceUnique(contents, FARM_SKIN_INITIALIZATION,
    FARM_SKIN_INITIALIZATION_WITH_FALLBACK, 'Farm default skin fallback');
  contents = replaceUnique(contents, FARM_ANIMAL_UPDATE,
    FARM_ANIMAL_UPDATE_WITH_GUARD, 'Farm animal update initialization guard');
  contents = replaceUnique(contents, PASTURE_CLICK,
    PASTURE_CLICK_WITH_GUARD, 'Farm pasture click selection guard');
  return contents;
}

module.exports = { patchFarmPanelClientBundle };
