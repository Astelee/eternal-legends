'use strict';

const PLAN_TAB_CONSTRUCTOR = 'this.planTabCtrl.on(fgui.Events.STATE_CHANGED,this,this.onPlanTabChangeHandler),this.planShowCtrl=this.getController("planShowCtrl");let e=this.planTab1.getChild("redDot"),i=this.planTab2.getChild("redDot"),s=this.planTab3.getChild("redDot");';
const PLAN_TAB_CONSTRUCTOR_WIRED = 'this.planTabCtrl.on(fgui.Events.STATE_CHANGED,this,this.onPlanTabChangeHandler),this.planShowCtrl=this.getController("planShowCtrl"),this._planTabClickHandlers=[0,1,2].map(t=>this.onPlanTabClick.bind(this,t)),this.planTab1.onClick(this,this._planTabClickHandlers[0]),this.planTab2.onClick(this,this._planTabClickHandlers[1]),this.planTab3.onClick(this,this._planTabClickHandlers[2]);let e=this.planTab1.getChild("redDot"),i=this.planTab2.getChild("redDot"),s=this.planTab3.getChild("redDot");';
const PLAN_CHANGE_HANDLER = 'onPlanTabChangeHandler(){if(!this.currentComposePlans)return void y_t.error("合成方案为空");const t=this.planTabCtrl.selectedIndex;t<this.currentComposePlans.length&&this.refreshRight(this.currentComposePlans[t],!1)}';
const PLAN_CHANGE_HANDLER_WIRED = 'onPlanTabChangeHandler(){if(!this.currentComposePlans)return;const t=this.currentComposePlans[this.planTabCtrl.selectedIndex];t&&this.model.selectedCompose!==t&&this.refreshRight(t,!1)}onPlanTabClick(t){if(!this.currentComposePlans||t<0||t>=this.currentComposePlans.length)return;const e=this.currentComposePlans[t];this.planTabCtrl.selectedIndex=t,this.model.selectedCompose!==e&&this.refreshRight(e,!1)}';
const PLAN_TAB_DISPOSE = 'this.planTabCtrl.off(fgui.Events.STATE_CHANGED,this,this.onPlanTabChangeHandler),this.btnComp.offClick(this,this.btnCompClick.bind(this))';
const PLAN_TAB_DISPOSE_WIRED = 'this.planTabCtrl.off(fgui.Events.STATE_CHANGED,this,this.onPlanTabChangeHandler),this.planTab1.offClick(this,this._planTabClickHandlers[0]),this.planTab2.offClick(this,this._planTabClickHandlers[1]),this.planTab3.offClick(this,this._planTabClickHandlers[2]),this.btnComp.offClick(this,this.btnCompClick.bind(this))';
const CLICK_HANDLER_MARKER = 'onPlanTabClick(t){if(!this.currentComposePlans||t<0||t>=this.currentComposePlans.length)return;';

function replaceExactlyOnce(source, before, after, label) {
  const occurrences = source.split(before).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label} anchor, found ${occurrences}`);
  }
  return source.replace(before, after);
}

function patchBlacksmithPlanTabsBundle(source) {
  let contents = String(source);
  if (contents.includes(CLICK_HANDLER_MARKER)) return contents;
  contents = replaceExactlyOnce(contents, PLAN_TAB_CONSTRUCTOR, PLAN_TAB_CONSTRUCTOR_WIRED,
    'Blacksmith plan-tab constructor');
  contents = replaceExactlyOnce(contents, PLAN_CHANGE_HANDLER, PLAN_CHANGE_HANDLER_WIRED,
    'Blacksmith plan-tab change handler');
  contents = replaceExactlyOnce(contents, PLAN_TAB_DISPOSE, PLAN_TAB_DISPOSE_WIRED,
    'Blacksmith plan-tab cleanup');
  return contents;
}

module.exports = { patchBlacksmithPlanTabsBundle };
