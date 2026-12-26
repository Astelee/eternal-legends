'use strict';

const GUARD_AWAKEN_UPDATE = String.raw`for(let t of e){if(!t.livingId||!t.awake)continue;let e=this.battleModel.getRoleById(t.livingId);e&&e.isGuardFake&&e.updateGuardAwaken(t.awake)}`;
const GUARD_AWAKEN_UPDATE_ZERO_SAFE = String.raw`for(let t of e){if(!t.livingId||null==t.awake)continue;let e=this.battleModel.getRoleById(t.livingId);e&&e.isGuardFake&&e.updateGuardAwaken(t.awake)}`;
const GUARD_AWAKEN_CLICK = String.raw`onUsedClick(){this.data&&this.parentEnable&&this.enabled&&(this.isCding||this.awaken<c6.GUARD_POWER_VALUE||this.clickFunc&&this.clickFunc(this,this.data))}`;
const GUARD_AWAKEN_CLICK_ENABLED = String.raw`onUsedClick(){this.data&&this.enabled&&(this.isCding||this.awaken<c6.GUARD_POWER_VALUE||this.clickFunc&&this.clickFunc(this,this.data))}`;

function patchGuardAwakeningClientBundle(source) {
  let contents = String(source);
  if (!contents.includes(GUARD_AWAKEN_UPDATE_ZERO_SAFE)) {
    const occurrences = contents.split(GUARD_AWAKEN_UPDATE).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one Guard awakening update handler, found ${occurrences}`);
    }
    contents = contents.replace(GUARD_AWAKEN_UPDATE, GUARD_AWAKEN_UPDATE_ZERO_SAFE);
  }
  if (!contents.includes(GUARD_AWAKEN_CLICK_ENABLED)) {
    const occurrences = contents.split(GUARD_AWAKEN_CLICK).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Expected one Guard awakening click handler, found ${occurrences}`);
    }
    contents = contents.replace(GUARD_AWAKEN_CLICK, GUARD_AWAKEN_CLICK_ENABLED);
  }
  return contents;
}

module.exports = { patchGuardAwakeningClientBundle };
