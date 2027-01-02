'use strict';

// Seven Target: claimed tasks showed "Ir" (Go) instead of "Concluído".
//
// Diego, 2 Jan 2027: three Day 1 growth missions were complete AND already
// claimed (Tesouraria Nv. 13 13/13, 5.000 soldados 5000/5000, encantar 30
// vezes 30/30), but the task row still showed the "Ir" button, as if
// something was left to do. He asked whether a completed-and-delivered
// mission should show something else instead.
//
// Root cause, proven in the official 4.2.1.0 bundle + FGUI package
// (res/release/UI/SevenTarget-c1779b3b35.fui, parsed byte by byte):
//
// The server sends the right state — taskStatus in server/seven-target.js
// returns status 2 (claimed) for a task in taskClaims, and the client
// model keeps it (readSevenTaskInfo copies status verbatim). The bug is
// the task-row renderer (SevenGoalsTaskItem.refreshView, class FNt):
//
//   this.c1.selectedIndex = this._info.status - 1,
//   2 == this._info.status && (... this.c1.selectedIndex = 4 ...)
//
// The c1 controller has 5 pages (pageIds "0","1","2","3","5" — pageId "4"
// was deleted from the package at some point, so the indices shifted):
//   index 0 (pageId "0") -> getRewardBtn  "领取" (Claim)
//   index 1 (pageId "1") -> openrationBtn "未完成" (Not completed)
//   index 2 (pageId "2") -> n11 (decoration)
//   index 3 (pageId "3") -> overBtn       "已结束" (Ended / completed)
//   index 4 (pageId "5") -> gotoBtn       "前往" (Go)
//
// So status 1 (claimable) -> index 0 -> Claim, correct. But status 2
// (claimed) -> index 4 -> gotoBtn ("Ir"), wrong: the completed button
// (overBtn, index 3) is never selected by this code — it is unreachable.
// The `selectedIndex = 4` was written when pageId "4" still existed at
// index 4 (the claimed state); after that page was deleted from the
// package, index 4 became gotoBtn. The official client carries the same
// bug; the server state was never wrong.
//
// Fix: for a claimed task (status 2) always select index 3 (overBtn,
// "已结束"), whatever the day or the tab. The old day/tab conditional
// served no purpose once the index is right — a claimed task is
// completed in every tab, and it must never show "Not completed"
// (openrationBtn, index 1) either, which the old code did for claimed
// tasks from a previous day in the daily-challenges tab.

const SEVEN_TARGET_BUTTON_ORIGINAL =
  'this.c1.selectedIndex=this._info.status-1,2==this._info.status&&(this.sevenData.Day<this.sevenGoalsModel.sevenCurrentDay?0==this.sevenGoalsModel.tabValue&&(this.c1.selectedIndex=4):this.c1.selectedIndex=4)';

const SEVEN_TARGET_BUTTON_PATCHED =
  'this.c1.selectedIndex=this._info.status-1,2==this._info.status&&(this.c1.selectedIndex=3)';

function patchSevenTargetButtonClientBundle(source) {
  const contents = String(source);
  if (contents.includes(SEVEN_TARGET_BUTTON_PATCHED)) return contents;
  const occurrences = contents.split(SEVEN_TARGET_BUTTON_ORIGINAL).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Could not find the Seven Target task-button anchor (found ${occurrences})`,
    );
  }
  return contents.split(SEVEN_TARGET_BUTTON_ORIGINAL).join(SEVEN_TARGET_BUTTON_PATCHED);
}

module.exports = {
  patchSevenTargetButtonClientBundle,
  SEVEN_TARGET_BUTTON_ORIGINAL,
  SEVEN_TARGET_BUTTON_PATCHED,
};
