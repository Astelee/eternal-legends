'use strict';

// Temporary diagnostic for the dead Talent nodes.
//
// The in-game Talent nodes do not respond to taps even with a direct
// click handler bypassing the tooltip manager, so the events are not
// reaching the nodes at all. This patch instruments the tree so we can
// see who actually receives the touch instead of guessing.
//
// It is diagnostic only: it changes no gameplay, no upgrade logic and
// no visuals. It posts its findings to /api/diag/talent-hit, which the
// server appends to a local file. Remove it once the culprit is found.
//
// What it records:
// - Every talent node, when the tree is built: its class, visibility,
//   touchable flag, grayed flag and parent chain.
// - MOUSE_DOWN / CLICK on a node, if the node ever receives one.
// - Every MOUSE_DOWN on the stage, with the event target and its
//   parent chain, so a tap on a node shows exactly which object got it.
const TALENT_DIAG_UPDATE_BEFORE = 'updateTelentTree(){let t=this.currentBranch.toString(),e=10*parseInt(t.charAt(3)),i=this.telent_com.getChild("telents").asCom;this.thane.talentData.resetUserTalentSkill();for(let t=1;t<8;t++){const n=i.getChild("telent"+t);var s=this.thane.talentData.allTalentList[e+t];n.Itemdata=s}}';
const TALENT_DIAG_UPDATE_AFTER = 'updateTelentTree(){let t=this.currentBranch.toString(),e=10*parseInt(t.charAt(3)),i=this.telent_com.getChild("telents").asCom;this.thane.talentData.resetUserTalentSkill();for(let t=1;t<8;t++){const n=i.getChild("telent"+t);var s=this.thane.talentData.allTalentList[e+t];n.Itemdata=s;try{if(!window.__talentDiagPost){window.__talentDiagPost=function(d){try{fetch("/api/diag/talent-hit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(d),keepalive:!0}).catch(function(){})}catch(__e){}};if(!window.__talentDiagStageHooked){window.__talentDiagStageHooked=!0;try{Laya.stage.on(Laya.Event.MOUSE_DOWN,null,function(e){var t=e&&e.target,chain=[],c=t;while(c&&chain.length<8){chain.push((c.name||"")+"<"+(c.constructor&&c.constructor.name||"?")+">");c=c.parent}window.__talentDiagPost&&window.__talentDiagPost({type:"stage-down",x:e&&e.stageX,y:e&&e.stageY,target:t&&(t.name||""),targetCls:t&&t.constructor&&t.constructor.name,chain:chain})})}catch(__e){}}}window.__talentDiagPost&&window.__talentDiagPost({type:"node",name:n.name,cls:n.constructor&&n.constructor.name,visible:n.visible,touchable:n.touchable,grayed:n.grayed,parent:n.parent&&n.parent.name,parentCls:n.parent&&n.parent.constructor&&n.parent.constructor.name});if(!n.__talentDiagHooked){n.__talentDiagHooked=!0;var __self=n;n.on(Laya.Event.MOUSE_DOWN,null,function(){window.__talentDiagPost&&window.__talentDiagPost({type:"event",event:"MOUSE_DOWN",name:__self.name})});n.on(Laya.Event.CLICK,null,function(){window.__talentDiagPost&&window.__talentDiagPost({type:"event",event:"CLICK",name:__self.name})})}}catch(__e){}}}';

function replaceExactlyOnce(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 1) return source;
  if (beforeCount !== 1) {
    throw new Error(`Expected one ${label} source, found ${beforeCount}`);
  }
  return source.replace(before, after);
}

function patchTalentDiagClientBundle42(source) {
  return replaceExactlyOnce(
    String(source),
    TALENT_DIAG_UPDATE_BEFORE,
    TALENT_DIAG_UPDATE_AFTER,
    'talent diagnostic updateTelentTree',
  );
}

module.exports = { patchTalentDiagClientBundle42 };
