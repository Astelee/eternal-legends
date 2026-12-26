'use strict';

const ADVANCED_TRAIN_REQUEST = String.raw`this.checkCountEnouth(this.cfgAdvTrainCost))return;var t=Qp.getPropertyValue(this._selectedItem.valueType);dm.Instance.domesticate(t,1,1,!1)`;
const ADVANCED_TRAIN_REQUEST_WITH_BATCH = String.raw`this.checkCountEnouth(this.cfgAdvTrainCost))return;var t=Qp.getPropertyValue(this._selectedItem.valueType);dm.Instance.domesticate(t,1,this.cfgAdvTrainCost,!1)`;

function patchMountClientBundle(source) {
  const contents = String(source);
  if (contents.includes(ADVANCED_TRAIN_REQUEST_WITH_BATCH)) return contents;
  const occurrences = contents.split(ADVANCED_TRAIN_REQUEST).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one advanced mount-training request, found ${occurrences}`);
  }
  return contents.replace(ADVANCED_TRAIN_REQUEST, ADVANCED_TRAIN_REQUEST_WITH_BATCH);
}

module.exports = { patchMountClientBundle };
