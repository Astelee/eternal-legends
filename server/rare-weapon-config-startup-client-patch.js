'use strict';

const MAIN_INFO_HANDLER = '__onMainInfoHandler(t){const e=t.readBody(Fz);';
const MAIN_INFO_HANDLER_CONFIG_READY = '__onMainInfoHandler(t){if(!JIt.Instance.isConfigZipReady){this._localPendingMainInfo=t;if(!this._localConfigReadyWait){this._localConfigReadyWait=!0;JIt.Instance.loadZip(null,()=>{this._localConfigReadyWait=!1;if(JIt.Instance.isConfigZipReady){const e=this._localPendingMainInfo;this._localPendingMainInfo=null;e&&this.__onMainInfoHandler(e)}})}return}const e=t.readBody(Fz);';

function patchRareWeaponConfigStartupBundle(source) {
  const count = source.split(MAIN_INFO_HANDLER).length - 1;
  if (count !== 1) {
    throw new Error(`Expected one 4.2 MainInfo handler, found ${count}`);
  }
  return source.replace(MAIN_INFO_HANDLER, MAIN_INFO_HANDLER_CONFIG_READY);
}

module.exports = { patchRareWeaponConfigStartupBundle };
