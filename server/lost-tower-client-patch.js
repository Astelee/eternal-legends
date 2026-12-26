'use strict';

// The native Lost Tower panel waits for SCROLL_END before sending the next
// challenge. At the end of the list the requested position can be clamped to
// its current value, so no event fires and the avatar remains stuck.
const NATIVE_SCROLL_CALLBACK = 'onListMonsterScroll(){this.needChallenge&&this.playMove()}';
const IMMEDIATE_SCROLL_CALLBACK = 'onListMonsterScroll(){}';
const NATIVE_CHALLENGE_MOVE = 'startChallengeMove(){this.listMaster.displayObject.mouseEnabled=!1,this.btnChallange.enabled=!1,this.btnRaid.enabled=!1,this.needChallenge=!0;const t=this._listMonsterArray.findIndex(t=>t.UiLevelId==this.towerInfo.levelId),e=375*(t<0||t==this._listMonsterArray.length-1?this._listMonsterArray.length-2:t);this.listMaster.scrollPane.posY==e-this.offSetY||this.listMaster.scrollPane.posY==e?this.playMove():this.scrollToDefult()}';
const IMMEDIATE_CHALLENGE_MOVE = 'startChallengeMove(){this.listMaster.displayObject.mouseEnabled=!1,this.btnChallange.enabled=!1,this.btnRaid.enabled=!1,this.needChallenge=!0,this.scrollToDefult(!1),this.playMove()}';

function replaceOnce(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count === 0 && source.includes(after)) return source;
  if (count !== 1) throw new Error(`Expected one ${label}, found ${count}`);
  return source.replace(before, after);
}

function patchLostTowerClientBundle(source) {
  let patched = replaceOnce(String(source), NATIVE_SCROLL_CALLBACK,
    IMMEDIATE_SCROLL_CALLBACK, 'Lost Tower scroll callback');
  patched = replaceOnce(patched, NATIVE_CHALLENGE_MOVE,
    IMMEDIATE_CHALLENGE_MOVE, 'Lost Tower challenge movement');
  return patched;
}

module.exports = { patchLostTowerClientBundle };
