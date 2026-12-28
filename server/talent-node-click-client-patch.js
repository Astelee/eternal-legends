'use strict';

// Make regular Talent tree nodes respond to a tap.
//
// The talent nodes (class TSt, the "GeniusItem" buttons in the Talents tab)
// show their detail tooltip through the shared tooltip manager (Zp).
// They register with showType nn.onClick, which only opens the tooltip on
// MOUSE_UP and only when the pointer did not move more than 20 px between
// MOUSE_DOWN and MOUSE_UP (Zp.ontipedDisplayMove sets isMove, and
// ontipedDisplayUp skips showTip when isMove is set). On a phone a tap
// almost always drifts a few pixels, and the press is also easily read as
// the start of a scroll, so the tooltip never opens: tapping a node does
// nothing at all, no popup, no highlight, no error. The server-side upgrade
// itself works (verified by a direct node test), the nodes are just
// unreachable in the client. Other tooltips in the game (skill popup, bag
// item popup) work fine, so the failure is specific to these nodes.
//
// Fix, in two layers:
// 1. Show the tooltip on MOUSE_DOWN instead (nn.onMouseDown). Zp then
//    opens the tooltip the moment the node is pressed, with no
//    move-distance check and no wait for the release.
// 2. Add a direct GButton onClick handler on the node itself that opens
//    the same TalentItemTips window with the node's data. This bypasses
//    the tooltip manager entirely, so the popup opens even if Zp's
//    press/release tracking never fires for the node. The tooltip is the
//    same window with the same "Aprender" button, so learning a node works
//    exactly as before once the popup opens.
const TALENT_NODE_TST_CTOR_BEFORE = 'class TSt extends GTt{constructor(){super(...arguments),this.extData="center",this.canOperate=!1,this.showType=nn.onClick,this.startPoint=new Laya.Point(0,0)}';
const TALENT_NODE_TST_CTOR_AFTER = 'class TSt extends GTt{constructor(){super(...arguments),this.extData="center",this.canOperate=!1,this.showType=nn.onMouseDown,this.startPoint=new Laya.Point(0,0)}';
const TALENT_NODE_TST_ONCONSTRUCT_BEFORE = 'class TSt extends GTt{constructor(){super(...arguments),this.extData="center",this.canOperate=!1,this.showType=nn.onMouseDown,this.startPoint=new Laya.Point(0,0)}onConstruct(){super.onConstruct()}';
const TALENT_NODE_TST_ONCONSTRUCT_AFTER = 'class TSt extends GTt{constructor(){super(...arguments),this.extData="center",this.canOperate=!1,this.showType=nn.onMouseDown,this.startPoint=new Laya.Point(0,0)}onConstruct(){super.onConstruct(),this.onClick(this,this.__onTalentNodeClick)}__onTalentNodeClick(){if(this._itemdata&&this._itemdata.templateInfo){V7.Instance.ShowWind(Hht.TalentItemTips,[this._itemdata,this.canOperate,this.extData],!1)}}';

function replaceExactlyOnce(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 1) return source;
  if (beforeCount !== 1) {
    throw new Error(`Expected one ${label} source, found ${beforeCount}`);
  }
  return source.replace(before, after);
}

function patchTalentNodeClickClientBundle42(source) {
  let patched = replaceExactlyOnce(
    String(source),
    TALENT_NODE_TST_CTOR_BEFORE,
    TALENT_NODE_TST_CTOR_AFTER,
    'talent node TSt constructor showType',
  );
  patched = replaceExactlyOnce(
    patched,
    TALENT_NODE_TST_ONCONSTRUCT_BEFORE,
    TALENT_NODE_TST_ONCONSTRUCT_AFTER,
    'talent node TSt onConstruct click handler',
  );
  return patched;
}

module.exports = { patchTalentNodeClickClientBundle42 };
