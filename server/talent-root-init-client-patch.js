'use strict';

// Initialize the Talent branch-root swords even when the player has not
// learned anything in that branch yet.
//
// Root cause of the dead Talent nodes: the branch roots (item1/item2/
// item3 in circleCom, class Ebt) only get setData() called from
// updateSonTypeItem() when the player already has a learned skill in
// that branch (the loop walks talentSkill.split(",")). A player with
// zero learned talents — like one who could never tap a node — leaves
// every root without _itemdata, so Ebt.refreshView() never runs, the
// tooltip is never registered with Zp, and tapping the sword does
// nothing. That is a deadlock: the root cannot be learned because it
// does not respond, and it does not respond because nothing was learned.
//
// The skill nodes (telent1..7) do not have this problem: updateTelentTree
// always assigns their Itemdata from allTalentList, so they open their
// popup normally. Only the branch roots were dead.
//
// Fix: after the learned-skill loop, give every root that still lacks
// _itemdata a default PU for its branch's grade-1 root template
// (910001 Vigor, 920001 Perseverança, 930001 Foco) at grade 0. PU's
// nextTemplateInfo returns templateInfo itself when grade is 0, so the
// popup correctly offers the grade-1 skill with Aprender available.
const TALENT_ROOT_INIT_BEFORE = 'this.item3.getChild("img_mask").visible=!0,this.item3.getChild("img_mask").alpha=1}}}getTalentPoint(t){';
const TALENT_ROOT_INIT_AFTER = 'this.item3.getChild("img_mask").visible=!0,this.item3.getChild("img_mask").alpha=1}}if(!this.item1._itemdata){let n=new PU;n.templateId=910001;n.grade=0;this.item1.setData(n)}if(!this.item2._itemdata){let n=new PU;n.templateId=920001;n.grade=0;this.item2.setData(n)}if(!this.item3._itemdata){let n=new PU;n.templateId=930001;n.grade=0;this.item3.setData(n)}}getTalentPoint(t){';

function replaceExactlyOnce(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 1) return source;
  if (beforeCount !== 1) {
    throw new Error(`Expected one ${label} source, found ${beforeCount}`);
  }
  return source.replace(before, after);
}

function patchTalentRootInitClientBundle42(source) {
  return replaceExactlyOnce(
    String(source),
    TALENT_ROOT_INIT_BEFORE,
    TALENT_ROOT_INIT_AFTER,
    'talent branch-root init updateSonTypeItem',
  );
}

module.exports = { patchTalentRootInitClientBundle42 };
