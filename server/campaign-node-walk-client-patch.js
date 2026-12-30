'use strict';

// Campaign-map monsters teleport (Diego's report, 2026-12-30): every 10 s
// each wandering mob blinked to a different, often far-away spot on its
// patrol route while its idle/walk animation kept playing. Root cause,
// proven in the shipped client bundle:
//
//   * The server's wander ticker sends CampaignNodePosRefershListMsg
//     (packet 4253) with a new target every slot, and the client's
//     __nodePosRefershHandler applies it with s.move(posX, posY).
//   * BS.move only sets _x/_y to the target cell and emits MOVE_POS, and
//     the node view's __movePosHandler is `this.x=this.info.x,
//     this.y=this.info.y` — an instant snap. The packet carries no path,
//     no start time and no interpolation, so every refresh IS a teleport
//     by construction. The client never moves a campaign node on its own:
//     PatrolPos is parsed into the node info and never walked.
//   * The 877c048 targets made it blatant: a hash-random patrol point per
//     slot, up to 26 cells (520 units) from where the mob stood, so the
//     mob ping-ponged across the whole route every 10 s.
//
// The client DOES know how to walk a node: the altar-NPC handler
// (moveNpc) computes a path with b6.Instance.controller.findPath and
// hands it to the node view as aiInfo.pathInfo, and the view's
// per-frame execute() (WO.nextWalk + WO.playMovie, driven by the map
// view's enterFrame) then walks it cell by cell — pathInfo points are
// cells, the view converts them to pixels (20*cell+10), steps at
// aiInfo.speed (5 px/frame) and plays the WALK avatar state until
// walkOver(). Assigning pathInfo also resets walkIndex to 1 (skipping
// the start cell the mob already stands on) and the frame counters.
//
// This patch rewires __nodePosRefershHandler to use that same machinery:
// the mob's logical position (info.posX/posY, fixX/fixY, curPosX/curPosY)
// is still updated to the target immediately — the server-side arrival
// check measures against the last-sent position, so fights still trigger
// at the wandered mob — but the VIEW walks there along a path computed
// from the cell it visually stands on (nodeView.getTilePos()), instead
// of snapping. A new refresh mid-walk re-paths from the current visual
// cell, so the mob just changes direction; it never blinks.
//
// The old snap stays as the fallback, exactly as before, when walking is
// impossible: no node view / no aiInfo / no getTilePos, the node is
// FIGHTING, the mob already stands on the target cell, or findPath finds
// no route (unwalkable target). A missing node no longer throws and
// aborts the whole refresh (the original crashed the loop on a null s);
// it is skipped instead, like moveNpc does.

const NODE_POS_REFRESH_HANDLER_LEGACY = String.raw`__nodePosRefershHandler(t){let e=t.readBody(zG);for(const t in e.node){let i=e.node[t];if(this.mapModel.mapId!=i.mapId)return;let s=this.mapModel.getMapNodesById(i.nodeId);s.info.state=i.state,s.info.posX=i.posX,s.info.posY=i.posY,s.fixX=i.posX*Ul.WIDTH,s.fixY=i.posY*Ul.HEIGHT,s.curPosX=i.posX,s.curPosY=i.posY,s.move(i.posX,i.posY)}}`;
const NODE_POS_REFRESH_HANDLER_LEGACY_PATCHED = String.raw`__nodePosRefershHandler(t){let e=t.readBody(zG);for(const t in e.node){let i=e.node[t];if(this.mapModel.mapId!=i.mapId)return;let s=this.mapModel.getMapNodesById(i.nodeId);if(!s)continue;s.info.state=i.state,s.info.posX=i.posX,s.info.posY=i.posY,s.fixX=i.posX*Ul.WIDTH,s.fixY=i.posY*Ul.HEIGHT,s.curPosX=i.posX,s.curPosY=i.posY;if(s.nodeView&&s.nodeView.aiInfo&&s.nodeView.getTilePos&&s.info.state!=Bl.FIGHTING){let n=s.nodeView.getTilePos();if(n.x!=i.posX||n.y!=i.posY){let r=b6.Instance.controller.findPath.find(new Laya.Point(n.x,n.y),new Laya.Point(i.posX,i.posY));if(r&&r.length>1){s.nodeView.aiInfo.pathInfo=r;continue}}}s.move(i.posX,i.posY)}}`;

const NODE_POS_REFRESH_HANDLER_42 = String.raw`__nodePosRefershHandler(t){let e=t.readBody(GH);for(const t in e.node){let i=e.node[t];if(this.mapModel.mapId!=i.mapId)return;let s=this.mapModel.getMapNodesById(i.nodeId);s.info.state=i.state,s.info.posX=i.posX,s.info.posY=i.posY,s.fixX=i.posX*OS.WIDTH,s.fixY=i.posY*OS.HEIGHT,s.curPosX=i.posX,s.curPosY=i.posY,s.move(i.posX,i.posY)}}`;
const NODE_POS_REFRESH_HANDLER_42_PATCHED = String.raw`__nodePosRefershHandler(t){let e=t.readBody(GH);for(const t in e.node){let i=e.node[t];if(this.mapModel.mapId!=i.mapId)return;let s=this.mapModel.getMapNodesById(i.nodeId);if(!s)continue;s.info.state=i.state,s.info.posX=i.posX,s.info.posY=i.posY,s.fixX=i.posX*OS.WIDTH,s.fixY=i.posY*OS.HEIGHT,s.curPosX=i.posX,s.curPosY=i.posY;if(s.nodeView&&s.nodeView.aiInfo&&s.nodeView.getTilePos&&s.info.state!=Tv.FIGHTING){let n=s.nodeView.getTilePos();if(n.x!=i.posX||n.y!=i.posY){let r=W7.Instance.controller.findPath.find(new Laya.Point(n.x,n.y),new Laya.Point(i.posX,i.posY));if(r&&r.length>1){s.nodeView.aiInfo.pathInfo=r;continue}}}s.move(i.posX,i.posY)}}`;

function patchCampaignNodeWalkClientBundle(source) {
  let contents = String(source);
  if (contents.includes(NODE_POS_REFRESH_HANDLER_LEGACY_PATCHED)) return contents;
  const occurrences = contents.split(NODE_POS_REFRESH_HANDLER_LEGACY).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one node position refresh handler, found ${occurrences}`);
  }
  return contents.replace(NODE_POS_REFRESH_HANDLER_LEGACY, NODE_POS_REFRESH_HANDLER_LEGACY_PATCHED);
}

function patchCampaignNodeWalkClientBundle42(source) {
  let contents = String(source);
  if (contents.includes(NODE_POS_REFRESH_HANDLER_42_PATCHED)) return contents;
  const occurrences = contents.split(NODE_POS_REFRESH_HANDLER_42).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one node position refresh handler (4.2), found ${occurrences}`);
  }
  return contents.replace(NODE_POS_REFRESH_HANDLER_42, NODE_POS_REFRESH_HANDLER_42_PATCHED);
}

module.exports = { patchCampaignNodeWalkClientBundle, patchCampaignNodeWalkClientBundle42 };
