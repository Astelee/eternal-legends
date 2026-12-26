'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchCampaignRoomSelectionClientBundle } = require('./campaign-room-selection-client-patch');

const roomPacket = 'static sendCreateRoom(t,e,i=""){if(aC.InternalState)return;aC.InternalState=!0;let s=new eC;s.capacity=t,s.roomType=e,s.password=i,vZ.Instance.send(Bn.U_C_CAMPAIGN_ROOM_CREATE,s)}';
const controller = 'sendCreateRoom(){aC.sendCreateRoom(1,xn.NORMAL,"")}requestDropData(t){';
const createClick = 'nq.selectAreaInfo=this.model.selectedArea,nq.selectDiffculty=t,this.ctrl.sendCreateRoom()';
const roomPacket4203 = 'static sendCreateRoom(t,e,i=""){let s=new U1;s.capacity=t,s.roomType=e,s.password=i,';
const controller4203 = 'sendCreateRoom(){tC.sendCreateRoom(1,Mn.NORMAL,"")}requestDropData(t){';
const createClick4203 = 'UX.selectAreaInfo=this.model.selectedArea,UX.selectDiffculty=t,this.ctrl.sendCreateRoom()';
const nativeTimespaceFaultGate = 'if(e.areaId==Et.SPACE_TIME_FAULT)Hl.info.SpaceTimeFault_Open&&Hl.info.SpaceTimeFault_BeginTime.getTime()<=this.playerModel.nowDate&&Hl.info.SpaceTimeFault_EndTime.getTime()>=this.playerModel.nowDate&&h.push(new AJ(TJ.SecondItem,{icon:e.getAreaSmallIcon(),text:e.getItemTitle()},e.areaId,s,n));';
const localTimespaceFaultGate = 'if(e.areaId==Et.SPACE_TIME_FAULT)h.push(new AJ(TJ.SecondItem,{icon:e.getAreaSmallIcon(),text:e.getItemTitle()},e.areaId,s,n));';
const nativeCampaignField = 's.password=i,U1.Instance.send(Wn.U_C_CAMPAIGN_ROOM_CREATE,s)';

test('Hall Event roster exposes the supported Timespace Fault entry locally', () => {
  const source = `${roomPacket4203}${controller4203}${createClick4203}${nativeTimespaceFaultGate}${nativeCampaignField}`;
  const patched = patchCampaignRoomSelectionClientBundle(source);
  assert.ok(patched.includes(localTimespaceFaultGate));
  assert.ok(!patched.includes(nativeTimespaceFaultGate));
  assert.equal(patchCampaignRoomSelectionClientBundle(patched), patched,
    'the roster gate stays patched exactly once');
});

test('campaign create sends the selected Hall dungeon ID to the server', () => {
  const patched = patchCampaignRoomSelectionClientBundle(`${roomPacket}${controller}${createClick}`);
  assert.ok(patched.includes('s.campaignId=Number(c)'));
  assert.ok(patched.includes('sendCreateRoom(t=0){aC.sendCreateRoom(1,xn.NORMAL,"",t)}'));
  assert.ok(patched.includes('this.ctrl.sendCreateRoom(this.model.selectedArea.getMapByDifficult(t).CampaignId)'));
  assert.equal(patchCampaignRoomSelectionClientBundle(patched), patched,
    'the patch stays idempotent after the served bundle has been patched');
});

test('campaign create patch fails closed if pinned client hooks drift', () => {
  assert.throws(() => patchCampaignRoomSelectionClientBundle('changed bundle'), /campaign room-create packet signature/);
});

test('4.2.0.3 room-selection hooks use the campaign-field signature to identify the bundle family', () => {
  const patchedCampaignField = 's.password=i,c&&(s.campaignId=Number(c)),U1.Instance.send(Wn.U_C_CAMPAIGN_ROOM_CREATE,s)';
  const source = `${roomPacket4203}${controller4203}${createClick4203}${nativeCampaignField}`;
  const patched = patchCampaignRoomSelectionClientBundle(source);
  assert.ok(patched.includes(patchedCampaignField));
  assert.ok(patched.includes('sendCreateRoom(t=0){tC.sendCreateRoom(1,Mn.NORMAL,"",t)}'));
  assert.ok(patched.includes('this.ctrl.sendCreateRoom(this.model.selectedArea.getMapByDifficult(t).CampaignId)'));
  assert.equal(patchCampaignRoomSelectionClientBundle(patched), patched,
    'the 4.2.0.3 patch is idempotent on an already patched bundle');
});
