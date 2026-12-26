'use strict';

const MULTI_COPY_MAX_COUNT_ACCESSORS = String.raw`get multiCopyMaxCount(){let t=mJ.Instance.getConfigInfoByConfigName("MultiCampaign_MaxCount");return t&&(this._multiCopyMaxCount=Number(t.ConfigValue)),this._multiCopyMaxCount}set multiCopyMaxCount(t){}`;
const MULTI_COPY_MAX_COUNT_ACCESSORS_PATCHED = String.raw`get multiCopyMaxCount(){if(this._multiCopyMaxCountFromServer)return this._multiCopyMaxCount;let t=mJ.Instance.getConfigInfoByConfigName("MultiCampaign_MaxCount");return t&&(this._multiCopyMaxCount=Number(t.ConfigValue)),this._multiCopyMaxCount}set multiCopyMaxCount(t){let e=Number(t);Number.isFinite(e)&&e>=0&&(this._multiCopyMaxCount=e,this._multiCopyMaxCountFromServer=!0)}`;

function patchMultiplayerCampaignAttemptsClient(source) {
  const contents = String(source);
  if (contents.includes(MULTI_COPY_MAX_COUNT_ACCESSORS_PATCHED)) return contents;
  const occurrences = contents.split(MULTI_COPY_MAX_COUNT_ACCESSORS).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one multiplayer campaign max-count accessor, found ${occurrences}`);
  }
  return contents.replace(MULTI_COPY_MAX_COUNT_ACCESSORS, MULTI_COPY_MAX_COUNT_ACCESSORS_PATCHED);
}

module.exports = { patchMultiplayerCampaignAttemptsClient };
