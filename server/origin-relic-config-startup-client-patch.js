'use strict';

const ORIGIN_RELIC_LIST_HANDLER = 'OnOriginRelicEquipList(t){let e=t.readBody(fz);';
const ORIGIN_RELIC_LIST_HANDLER_CONFIG_READY = 'OnOriginRelicEquipList(t){if(!JIt.Instance.isConfigZipReady){this._localPendingOriginRelicList=t;if(!this._localOriginRelicConfigReadyWait){this._localOriginRelicConfigReadyWait=!0;JIt.Instance.loadZip(null,()=>{this._localOriginRelicConfigReadyWait=!1;if(JIt.Instance.isConfigZipReady){const e=this._localPendingOriginRelicList;this._localPendingOriginRelicList=null;this._codexList=null;e&&this.OnOriginRelicEquipList(e)}})}return}let e=t.readBody(fz);';

function patchOriginRelicConfigStartupBundle(source) {
  const count = source.split(ORIGIN_RELIC_LIST_HANDLER).length - 1;
  if (count !== 1) {
    throw new Error(`Expected one Origin Relic list handler, found ${count}`);
  }
  return source.replace(ORIGIN_RELIC_LIST_HANDLER, ORIGIN_RELIC_LIST_HANDLER_CONFIG_READY);
}

module.exports = { patchOriginRelicConfigStartupBundle };
