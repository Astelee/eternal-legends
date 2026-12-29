'use strict';

// Wire payload for one campaign map node (tutorial, release and guild maps).
//
// The node name is what the client draws as the floating label over the node
// on the map. The game runs in pt-BR: battle enemy names already come from
// the client's pawn templates in Portuguese (PawnName_pt, e.g. the tutorial
// bear shows "Urso Dourado Montanhês" in battle), but this payload used to
// send the English name (NodeName_en), so the same bear was labelled
// "Gold Mountain Bear" on the map. Prefer the Portuguese name and fall back
// to English (or the bare name) when a row has no Portuguese label, so
// code-built rows such as guild-chamber nodes keep working unchanged.
function campaignNodePayload(row, options = null) {
  const x = Number(row.FixX) || 0;
  const y = Number(row.FixY) || 0;
  const cellX = Math.floor(x / 20);
  const cellY = Math.floor(y / 20);
  const stateOverride = options && typeof options === 'object' ? options.stateOverride : undefined;
  return {
    nodeId: Number(row.Id),
    campDataId: Number(row.Id),
    nodeName: String(row.NodeName_pt || row.NodeName_en || row.NodeName || ''),
    masterType: Number(row.MasterType) || 0,
    sonType: Number(row.SonType) || 0,
    heroTempId: Number(String(row.Heros || '').split(',')[0]) || 0,
    preNodeIds: String(row.PreNodeIds || ''),
    nextNodeIds: String(row.NextNodeIds || ''),
    state: Number.isFinite(Number(stateOverride)) ? Number(stateOverride) : Number(row.NodeState) || 0,
    refreshSpeed: Number(row.RefreshSpeed) || 0,
    posX: cellX,
    posY: cellY,
    curX: cellX,
    curY: cellY,
    level: Number(row.Level) || 0,
    styleType: Number(row.StyleType) || 0,
    attackTypes: Number(row.AttackTypes) || 0,
    nameColor: Number(row.NameColor) || 0,
    sizeType: Number(row.SizeType) || 0,
    toward: Number(row.Toward) || 0,
    resource: Number(row.Resource) || 0,
    fixX: x,
    fixY: y,
    handlerRange: Number(row.HandlerRange) || 0,
    fightCapaity: Number(row.HeroGP) || 0,
    param1: Number(row.Param1) || 0,
    param2: Number(row.Param2) || 0,
    param3: String(row.Param3 || ''),
    param4: String(row.Param4 || ''),
    param5: String(row.Param5 || ''),
    visitUserIds: [],
    visitServerName: [],
    leftFightingTime: 0,
  };
}

module.exports = { campaignNodePayload };
