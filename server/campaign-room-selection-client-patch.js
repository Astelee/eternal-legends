'use strict';

const NATIVE_CREATE_ROOM_PACKET = 'static sendCreateRoom(t,e,i=""){if(aC.InternalState)';
const CREATE_ROOM_PACKET = 'static sendCreateRoom(t,e,i="",c=0){if(aC.InternalState)';

const NATIVE_CAMPAIGN_ROOM_CONTROLLER = 'sendCreateRoom(){aC.sendCreateRoom(1,xn.NORMAL,"")}requestDropData(t){';
const CAMPAIGN_ROOM_CONTROLLER = 'sendCreateRoom(t=0){aC.sendCreateRoom(1,xn.NORMAL,"",t)}requestDropData(t){';

const NATIVE_CAMPAIGN_ROOM_CREATE_CLICK = 'nq.selectAreaInfo=this.model.selectedArea,nq.selectDiffculty=t,this.ctrl.sendCreateRoom()';
const CAMPAIGN_ROOM_CREATE_CLICK = 'nq.selectAreaInfo=this.model.selectedArea,nq.selectDiffculty=t,this.ctrl.sendCreateRoom(this.model.selectedArea.getMapByDifficult(t).CampaignId)';

// The official 4.2.0.3 bundle renamed the room packet/controller classes and
// uses UX for the selected Hall/Event campaign. Patch this bundle family too;
// otherwise its Create button sends campaignId=0 and the server falls back to
// Nether Forest (9000).
const NATIVE_4203_CREATE_ROOM_PACKET = 'static sendCreateRoom(t,e,i=""){';
const CREATE_ROOM_PACKET_4203 = 'static sendCreateRoom(t,e,i="",c=0){';
const NATIVE_4203_CREATE_ROOM_CAMPAIGN_FIELD = 's.password=i,U1.Instance.send(Wn.U_C_CAMPAIGN_ROOM_CREATE,s)';
const CREATE_ROOM_CAMPAIGN_FIELD_4203 = 's.password=i,c&&(s.campaignId=Number(c)),U1.Instance.send(Wn.U_C_CAMPAIGN_ROOM_CREATE,s)';
const NATIVE_4203_CAMPAIGN_ROOM_CONTROLLER = 'sendCreateRoom(){tC.sendCreateRoom(1,Mn.NORMAL,"")}requestDropData(t){';
const CAMPAIGN_ROOM_CONTROLLER_4203 = 'sendCreateRoom(t=0){tC.sendCreateRoom(1,Mn.NORMAL,"",t)}requestDropData(t){';
const NATIVE_4203_CAMPAIGN_ROOM_CREATE_CLICK = 'UX.selectAreaInfo=this.model.selectedArea,UX.selectDiffculty=t,this.ctrl.sendCreateRoom()';
const CAMPAIGN_ROOM_CREATE_CLICK_4203 = 'UX.selectAreaInfo=this.model.selectedArea,UX.selectDiffculty=t,this.ctrl.sendCreateRoom(this.model.selectedArea.getMapByDifficult(t).CampaignId)';

// Timespace Fault is part of the Hall of Heroes Event category (AreaId 302).
// Official scheduling hides it unless the timed SpaceTimeFault_Open switch is
// active. A local realm has no upstream event-switch service, but it does
// implement the release-backed 8401/8402 dungeon, so keep that entry visible.
const NATIVE_TIMESPACE_FAULT_EVENT_GATE = 'if(e.areaId==Et.SPACE_TIME_FAULT)Hl.info.SpaceTimeFault_Open&&Hl.info.SpaceTimeFault_BeginTime.getTime()<=this.playerModel.nowDate&&Hl.info.SpaceTimeFault_EndTime.getTime()>=this.playerModel.nowDate&&h.push(new AJ(TJ.SecondItem,{icon:e.getAreaSmallIcon(),text:e.getItemTitle()},e.areaId,s,n));';
const LOCAL_TIMESPACE_FAULT_EVENT_GATE = 'if(e.areaId==Et.SPACE_TIME_FAULT)h.push(new AJ(TJ.SecondItem,{icon:e.getAreaSmallIcon(),text:e.getItemTitle()},e.areaId,s,n));';

// Keep both seasonal Hall dungeon groups active after their release schedule
// ends. Character-level system access still applies; only calendar/status
// windows are removed for the PVE and Maze City activity types.
const NATIVE_SEASON_DUNGEON_OPEN_CHECK = 'checkSeasonActivityOpen(t){if(!this._mainActivityData)return!1;if(!this.isSeasonAcivitiyOpen)return!1;const e=this.activityTypeTempIdInfo.find(e=>e.Type==t);if(!e)return!1;if(0==e.state||2==e.state)return!1;if(!nD.Instance.isSystemOpen(eD.SEASONACTIVITY))return!1;const i=J2.Instance.currentPlayerModel.sysCurtime.getTime(),s=x0.Instance.getSeasonActivityCfgByTemplateId(e.TemplateId);return!!s&&(i>=s.startTime.getTime()&&i<=s.endTime.getTime())}';
const LOCAL_SEASON_DUNGEON_OPEN_CHECK = 'checkSeasonActivityOpen(t){if((t==rx.PVE||t==rx.MazeCity)&&nD.Instance.isSystemOpen(eD.SEASONACTIVITY))return!0;if(!this._mainActivityData)return!1;if(!this.isSeasonAcivitiyOpen)return!1;const e=this.activityTypeTempIdInfo.find(e=>e.Type==t);if(!e)return!1;if(0==e.state||2==e.state)return!1;if(!nD.Instance.isSystemOpen(eD.SEASONACTIVITY))return!1;const i=J2.Instance.currentPlayerModel.sysCurtime.getTime(),s=x0.Instance.getSeasonActivityCfgByTemplateId(e.TemplateId);return!!s&&(i>=s.startTime.getTime()&&i<=s.endTime.getTime())}';
const NATIVE_SEASON_DUNGEON_DATA = 'getSeasonDataByType(t){if(!this._mainActivityData)return null;if(!this.isSeasonAcivitiyOpen)return null;const e=this.activityTypeTempIdInfo.find(e=>e.Type==t);if(!e)return null;if(0==e.state||2==e.state)return null;if(!nD.Instance.isSystemOpen(eD.SEASONACTIVITY))return null;const i=x0.Instance.getSeasonActivityCfgByTemplateId(e.TemplateId);return i||null}';
const LOCAL_SEASON_DUNGEON_DATA = 'getSeasonDataByType(t){if(t==rx.PVE||t==rx.MazeCity){if(!nD.Instance.isSystemOpen(eD.SEASONACTIVITY))return null;const e=this.activityTypeTempIdInfo.find(e=>e.Type==t);if(!e||0==e.state||2==e.state)return null;return x0.Instance.getSeasonActivityCfgByTemplateId(e.TemplateId)||null}if(!this._mainActivityData)return null;if(!this.isSeasonAcivitiyOpen)return null;const e=this.activityTypeTempIdInfo.find(e=>e.Type==t);if(!e)return null;if(0==e.state||2==e.state)return null;if(!nD.Instance.isSystemOpen(eD.SEASONACTIVITY))return null;const i=x0.Instance.getSeasonActivityCfgByTemplateId(e.TemplateId);return i||null}';

function replaceOnce(contents, nativeText, patchedText, label) {
  const occurrences = contents.split(nativeText).length - 1;
  if (occurrences === 0 && contents.includes(patchedText)) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label} client hook, found ${occurrences}`);
  }
  return contents.replace(nativeText, patchedText);
}

function patchCampaignRoomSelectionClientBundle(contents) {
  const gateOccurrences = contents.split(NATIVE_TIMESPACE_FAULT_EVENT_GATE).length - 1;
  if (gateOccurrences === 1) {
    contents = contents.replace(NATIVE_TIMESPACE_FAULT_EVENT_GATE,
      LOCAL_TIMESPACE_FAULT_EVENT_GATE);
  } else if (gateOccurrences === 0 && contents.includes('Hl.info.SpaceTimeFault_Open')
    && !contents.includes(LOCAL_TIMESPACE_FAULT_EVENT_GATE)) {
    throw new Error(`Expected one Timespace Fault Hall Event visibility gate, found ${gateOccurrences}`);
  } else if (gateOccurrences > 1) {
    throw new Error(`Expected one Timespace Fault Hall Event visibility gate, found ${gateOccurrences}`);
  }
  if (contents.includes(NATIVE_SEASON_DUNGEON_OPEN_CHECK)
    || contents.includes(LOCAL_SEASON_DUNGEON_OPEN_CHECK)) {
    contents = replaceOnce(contents, NATIVE_SEASON_DUNGEON_OPEN_CHECK,
      LOCAL_SEASON_DUNGEON_OPEN_CHECK, 'seasonal Hall dungeon availability check');
    contents = replaceOnce(contents, NATIVE_SEASON_DUNGEON_DATA,
      LOCAL_SEASON_DUNGEON_DATA, 'seasonal Hall dungeon event state');
  }
  if (contents.includes(NATIVE_4203_CREATE_ROOM_CAMPAIGN_FIELD)
    || contents.includes(CREATE_ROOM_CAMPAIGN_FIELD_4203)) {
    let patched = replaceOnce(contents, NATIVE_4203_CREATE_ROOM_PACKET,
      CREATE_ROOM_PACKET_4203, '4.2.0.3 campaign room-create packet signature');
    patched = replaceOnce(patched, NATIVE_4203_CREATE_ROOM_CAMPAIGN_FIELD,
      CREATE_ROOM_CAMPAIGN_FIELD_4203, '4.2.0.3 campaign room-create selected campaign field');
    patched = replaceOnce(patched, NATIVE_4203_CAMPAIGN_ROOM_CONTROLLER,
      CAMPAIGN_ROOM_CONTROLLER_4203, '4.2.0.3 campaign room-create controller');
    patched = replaceOnce(patched, NATIVE_4203_CAMPAIGN_ROOM_CREATE_CLICK,
      CAMPAIGN_ROOM_CREATE_CLICK_4203, '4.2.0.3 selected campaign room-create action');
    return patched;
  }
  let patched = replaceOnce(contents, NATIVE_CREATE_ROOM_PACKET,
    CREATE_ROOM_PACKET, 'campaign room-create packet signature');
  patched = replaceOnce(patched, 's.capacity=t,s.roomType=e,s.password=i,vZ.Instance.send(Bn.U_C_CAMPAIGN_ROOM_CREATE,s)',
    's.capacity=t,s.roomType=e,s.password=i,c&&(s.campaignId=Number(c)),vZ.Instance.send(Bn.U_C_CAMPAIGN_ROOM_CREATE,s)',
    'campaign room-create selected campaign field');
  patched = replaceOnce(patched, NATIVE_CAMPAIGN_ROOM_CONTROLLER,
    CAMPAIGN_ROOM_CONTROLLER, 'campaign room-create controller');
  patched = replaceOnce(patched, NATIVE_CAMPAIGN_ROOM_CREATE_CLICK,
    CAMPAIGN_ROOM_CREATE_CLICK, 'selected campaign room-create action');
  return patched;
}

module.exports = { patchCampaignRoomSelectionClientBundle };
