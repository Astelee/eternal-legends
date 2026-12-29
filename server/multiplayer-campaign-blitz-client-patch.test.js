'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { patchMultiplayerCampaignBlitzClientBundle } = require('./multiplayer-campaign-blitz-client-patch');
const { ROOM_CAMPAIGN_BLITZ_CODE } = require('./multiplayer-campaign-blitz');

const senderClass = 'class uC{'
  + 'static sendStartCampaignScene(t=0,e=0,i=null,s=!1,n=!1){var a=new oC;1==e&&(a.paraInt1=e),a.paraBool1=s,a.paraInt2=t,a.isCross=n,vZ.Instance.send(Bn.U_C_CAMPAIGN_ENTER,a)}}';

const roomPanel = 'class Nc{constructor(t){this.btnStart=__makeButton();this.btnStart.width=120;this.btnStart.height=40;this.btnStart.x=300;this.btnStart.y=500;this.addChild=(c)=>__children.push(c)}}class Wtt extends Nc{'
  + 'constructor(t){super(t),this.clickBtnIncomeState=-1,this.showCancelBtnIncomeTip=!0,'
  + 'this.btnStart.soundRes=on.CAMPAIGN_READY_SOUND,this.btnStart.setCommonClickInternal(),this._inited=1}'
  + 'refreshOptBtn(){if(!this.roomInfo)return;let t=this.roomInfo.mapTemplate,e=this.model.isOwner;'
  + 'this.btnLock.enabled=e,this.btnLock.selected=Boolean(this.roomInfo.password),'
  + 'this.btnCancel.visible=!e,this.btnReady.visible=!e,'
  + 'this.btnStart.visible=e,this.btnStart.enabled=this.roomInfo.allPlayerReader,'
  + 'this.btnCrossStart.enabled=this.roomInfo.allPlayerReader}'
  + '__pveStartClick(t,e){if(this.roomInfo&&t){this.ctrl.senPlayerStart()}else this.btnStart.enabled=!0}'
  + 'get model(){return this.ctrl.data}'
  + 'get roomInfo(){return nq.Instance.roomInfo}}';

function makeFakeButton() {
  const handlers = new Map();
  return {
    width: 0, height: 0, x: 0, y: 0, title: '', visible: true, enabled: true,
    isDisposed: false, resourceURL: 'ui://RoomHall/Btn_Start', styledFromOriginal: false,
    onClick(owner, handler) { handlers.set('click', { owner, handler }); },
    offClick() { handlers.delete('click'); },
    setSize(w, h) { this.width = w; this.height = h; },
    setCommonClickInternal() {},
    click() { const entry = handlers.get('click'); if (entry) entry.handler.call(entry.owner); },
  };
}

test('room Blitz sender sends the new C_ROOM_CAMPAIGN_BLITZ packet (8600)', () => {
  const source = `${senderClass}\nglobalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  assert.equal(patched.includes('sendRoomCampaignBlitz'), true);
  assert.equal(ROOM_CAMPAIGN_BLITZ_CODE, 8600);
  assert.equal(patchMultiplayerCampaignBlitzClientBundle(patched), patched, 'Blitz patch is idempotent');
  const sent = [];
  const context = {
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: (code, request) => sent.push({ code, request }) } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.__Sender.sendRoomCampaignBlitz(true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 8600);
  assert.ok(Number(sent[0].request.paraInt1) > 0, 'the request carries a replay-safe nonce');
  assert.equal(sent[0].request.paraBool1, true, 'the request carries the no-attempt choice');
});

test('room panel gains a Modo Blitz button beside Começar that asks before sending', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  assert.equal(patched.includes('sendRoomCampaignBlitz'), true);
  assert.equal(patched.includes('__initBlitzBtn'), true);
  assert.equal(patched.includes('Modo Blitz'), true);
  assert.equal(patchMultiplayerCampaignBlitzClientBundle(patched), patched, 'Blitz patch is idempotent');

  const sent = [];
  const dialogs = [];
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: (code, request) => sent.push({ code, request }) } },
    fgui: { UIPackage: {
      createObjectFromURL: (url) => { const b = makeFakeButton(); b.styledFromOriginal = url === 'ui://RoomHall/Btn_Start'; return b; },
      createObject: () => makeFakeButton(),
    } },
    Kr: { Instance: { Show: (...args) => dialogs.push(args) } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  assert.equal(children.length, 0,
    'the Blitz button is NOT created in the panel constructor (a constructor-time addChild could abort the whole room panel)');
  panel.refreshOptBtn();
  assert.equal(children.length, 1, 'the Blitz button is added to the room panel on the first refresh');
  const blitzButton = children[0];
  assert.equal(blitzButton.title, 'Modo Blitz');
  assert.equal(blitzButton.height, 40);
  assert.equal(blitzButton.styledFromOriginal, true, 'Blitz button reuses the Começar button component and its background');
  assert.equal(blitzButton.x, 300, 'Blitz button sits directly below Começar (same left edge)');
  assert.equal(blitzButton.y, 500 + 40 + 8, 'Blitz button sits below Começar, never on top of it');
  // Clicking asks for confirmation first; nothing is sent yet.
  blitzButton.click();
  assert.equal(dialogs.length, 1, 'clicking Modo Blitz opens a confirmation dialog');
  assert.equal(sent.length, 0, 'nothing is sent before confirming');
  assert.match(dialogs[0][3], /Modo Blitz/);
  assert.match(dialogs[0][3], /tentativa diária/);
  assert.match(dialogs[0][3], /EXP e progresso da missão/);
  // Declining sends nothing.
  dialogs[0][6](false);
  assert.equal(sent.length, 0);
  // Confirming sends the Blitz packet with the current checkbox choice.
  panel.model.isNoGet = true;
  blitzButton.click();
  dialogs[1][6](true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 8600);
  assert.equal(sent[0].request.paraBool1, true, 'the panel forwards its live no-attempt choice');
  // Blitz is visible in PVE multiplayer rooms (capacity >= 2, no upper
  // bound) and follows the native owner/readiness rules.
  panel.refreshOptBtn();
  assert.equal(blitzButton.visible, true);
  assert.equal(blitzButton.enabled, true);
  context.nq.Instance.roomInfo.capacity = 1;
  panel.refreshOptBtn();
  assert.equal(blitzButton.visible, false, 'Blitz is hidden in ordinary solo campaign rooms');
  context.nq.Instance.roomInfo.capacity = 5;
  panel.refreshOptBtn();
  assert.equal(blitzButton.visible, true, 'Blitz shows in larger multiplayer rooms too (no capacity ceiling)');
  context.nq.Instance.roomInfo.capacity = 3;
  context.nq.Instance.roomInfo.roomType = 2;
  panel.refreshOptBtn();
  assert.equal(blitzButton.visible, false, 'Blitz is hidden in Domain rooms');
  context.nq.Instance.roomInfo.roomType = 0;
  context.nq.Instance.roomInfo.allPlayerReader = false;
  panel.refreshOptBtn();
  assert.equal(blitzButton.visible, true);
  assert.equal(blitzButton.enabled, false, 'Blitz is disabled while another member has not clicked Pronto');
  context.nq.Instance.roomInfo.allPlayerReader = true;
  panel.refreshOptBtn();
  assert.equal(blitzButton.visible, true);
  // The refresh re-glues the button below Começar even if the layout moved.
  panel.btnStart.x = 210;
  panel.btnStart.y = 480;
  panel.refreshOptBtn();
  assert.equal(blitzButton.x, 210, 'refresh keeps the Blitz button under Começar');
  assert.equal(blitzButton.y, 480 + 40 + 8, 'refresh keeps the Blitz button under Começar');
});

test('room Blitz patch also applies to the 4.2 bundle shapes', () => {
  const sender42 = 'class hC{'
    + 'static sendStartCampaignScene(t=0,e=0,i=null,s=!1,n=!1){var a=new iC;1==e&&(a.paraInt1=e),a.paraBool1=s,a.paraInt2=t,a.isCross=n,U1.Instance.send(Wn.U_C_CAMPAIGN_ENTER,a)}}';
  const panel42 = roomPanel
    .replace('class Wtt extends Nc', 'class nnt extends Nc')
    .replace('on.CAMPAIGN_READY_SOUND', '_n.CAMPAIGN_READY_SOUND');
  const source = `${sender42}\n${panel42}\nglobalThis.__Sender=hC;globalThis.__Panel=nnt;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  assert.equal(patched.includes('sendRoomCampaignBlitz'), true);
  assert.equal(patched.includes('__blitzConfirm(t){t&&hC.sendRoomCampaignBlitz(this.model.isNoGet)}'), true,
    'the 4.2 room panel calls the 4.2 sender');
  assert.equal(patchMultiplayerCampaignBlitzClientBundle(patched), patched, 'Blitz patch is idempotent');
  const sent = [];
  const dialogs = [];
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    iC: class {},
    Wn: { U_C_CAMPAIGN_ENTER: 5039 },
    U1: { Instance: { send: (code, request) => sent.push({ code, request }) } },
    fgui: { UIPackage: { createObject: () => makeFakeButton() } },
    Zr: { Instance: { Show: (...args) => dialogs.push(args) } },
    _n: { CAMPAIGN_READY_SOUND: 'ready' },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.__Sender.sendRoomCampaignBlitz(true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 8600);
  assert.ok(Number(sent[0].request.paraInt1) > 0, 'the 4.2 request carries a nonce');
  assert.equal(sent[0].request.paraBool1, true, 'the 4.2 request carries the no-attempt choice');
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  assert.equal(children.length, 0, 'the 4.2 button is not created in the constructor either');
  panel.refreshOptBtn();
  children[0].click();
  assert.equal(dialogs.length, 1, 'the 4.2 bundle uses Zr for its confirmation dialog');
  assert.match(dialogs[0][3], /Modo Blitz/);
});

test('a failing Blitz button creation never breaks the room panel refresh', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: () => {} } },
    // Both button factories throw, and addChild throws too: the worst case
    // for the lazy button creation. The room panel must keep working.
    fgui: {
      UIPackage: {
        createObjectFromURL: () => { throw new Error('no such component'); },
        createObject: () => { throw new Error('no such component'); },
      },
    },
    Kr: { Instance: { Show: () => {} } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  assert.equal(children.length, 0, 'no button is created in the constructor');
  // The refresh must not throw even when button creation fails, and the
  // native Começar button must still be updated by the same refresh.
  assert.doesNotThrow(() => panel.refreshOptBtn(), 'refresh survives a failing Blitz button');
  assert.equal(children.length, 0, 'no button is added when creation fails');
  assert.equal(panel.btnStart.visible, true, 'Começar is still shown');
  assert.equal(panel.btnStart.enabled, true, 'Começar is still enabled when everyone is ready');
  assert.doesNotThrow(() => panel.refreshOptBtn(), 'a second refresh also survives');
});

test('room Blitz confirmation explains that opting out does not consume the daily attempt', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  const dialogs = [];
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: () => {} } },
    fgui: { UIPackage: { createObjectFromURL: () => makeFakeButton(), createObject: () => makeFakeButton() } },
    Kr: { Instance: { Show: (...args) => dialogs.push(args) } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: true } };
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  panel.refreshOptBtn();
  assert.equal(children.length, 1, 'the Blitz button is added to the room panel on refresh');
  panel.btn_blitz.click();
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0][3], /não consumirá uma tentativa diária/);
  assert.match(dialogs[0][3], /recompensas comuns, EXP e progresso da missão/);
});

test('solo owner in a 1/3 multiplayer room sees an enabled Modo Blitz button', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: () => {} } },
    fgui: { UIPackage: { createObjectFromURL: () => makeFakeButton(), createObject: () => makeFakeButton() } },
    Kr: { Instance: { Show: () => {} } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  // Exactly Diego's room: Floresta do Submundo, capacity 3, owner alone.
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0, count: 1 };
  panel.refreshOptBtn();
  assert.equal(children.length, 1, 'the Blitz button appears for the solo owner of a multiplayer room');
  assert.equal(children[0].title, 'Modo Blitz');
  assert.equal(children[0].visible, true, 'solo Blitz is visible (no Pronto needed when alone)');
  assert.equal(children[0].enabled, true, 'solo Blitz is enabled (no Pronto needed when alone)');
  assert.equal(children[0].y, 500 + 40 + 8, 'Blitz sits below Começar');
});

test('Blitz button is created from the Começar button class when the URL and Dialog paths fail', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: () => {} } },
    // In the live minified client btnStart.resourceURL does not exist and
    // the Dialog package may not be loaded: both paths below fail.
    fgui: { UIPackage: {
      createObjectFromURL: () => { throw new Error('no resourceURL in minified client'); },
      createObject: () => { throw new Error('Dialog package not loaded'); },
    } },
    Kr: { Instance: { Show: () => {} } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  // The Começar button's own class can build an identical button from its
  // already-loaded package, without any URL or shared package.
  panel.btnStart.constructor = { createInstance: () => { const b = makeFakeButton(); b.fromCreateInstance = true; return b; } };
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  panel.refreshOptBtn();
  assert.equal(children.length, 1, 'the button is still created via the Começar class');
  assert.equal(children[0].fromCreateInstance, true, 'it came from the Começar button class, not the dead URL path');
  assert.equal(children[0].visible, true);
});

test('a failed addChild retries on the next refresh instead of stranding the button', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: () => {} } },
    fgui: { UIPackage: { createObjectFromURL: () => makeFakeButton(), createObject: () => makeFakeButton() } },
    Kr: { Instance: { Show: () => {} } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  // First refresh: addChild throws (e.g. panel not ready). The button must
  // NOT be remembered as created, or no later refresh would retry.
  const realAddChild = panel.addChild;
  let addChildCalls = 0;
  panel.addChild = (child) => { addChildCalls += 1; if (addChildCalls === 1) throw new Error('addChild failed'); realAddChild(child); };
  assert.doesNotThrow(() => panel.refreshOptBtn(), 'refresh survives a failed addChild');
  assert.equal(children.length, 0, 'nothing was added when addChild failed');
  assert.equal(panel.btn_blitz, null, 'the button is not remembered after a failed addChild');
  assert.equal(panel.btnStart.visible, true, 'Começar is still shown');
  // Second refresh: addChild works now, the button appears.
  panel.refreshOptBtn();
  assert.equal(children.length, 1, 'the next refresh retries and adds the button');
  assert.equal(children[0].title, 'Modo Blitz');
  assert.equal(children[0].visible, true);
});

test('when every creation path fails the room still works and the failure is recorded', () => {
  const source = `${senderClass}\n${roomPanel}\nglobalThis.__Panel=Wtt;globalThis.__Sender=uC;`;
  const patched = patchMultiplayerCampaignBlitzClientBundle(source);
  const children = [];
  const context = {
    __makeButton: makeFakeButton,
    __children: children,
    oC: class {},
    Bn: { U_C_CAMPAIGN_ENTER: 5039 },
    vZ: { Instance: { send: () => {} } },
    fgui: { UIPackage: {
      createObjectFromURL: () => { throw new Error('no resourceURL'); },
      createObject: () => { throw new Error('package not loaded'); },
    } },
    Kr: { Instance: { Show: () => {} } },
    on: { CAMPAIGN_READY_SOUND: 'ready' },
    DI: { STATE_COMPETEING: 3 },
    nq: { Instance: { roomInfo: null } },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btnLock = makeFakeButton();
  panel.btnCancel = makeFakeButton();
  panel.btnReady = makeFakeButton();
  panel.btnCrossStart = makeFakeButton();
  panel.ctrl = { data: { isOwner: true, isNoGet: false } };
  // Plain Object constructor has no createInstance, so every path fails.
  assert.equal(typeof panel.btnStart.constructor.createInstance, 'undefined');
  context.nq.Instance.roomInfo = { mapTemplate: {}, capacity: 3, roomType: 0, allPlayerReader: true, roomState: 0 };
  assert.doesNotThrow(() => panel.refreshOptBtn(), 'refresh survives total creation failure');
  assert.equal(children.length, 0, 'no button is added when creation fails');
  assert.equal(context.__roomBlitzBtnError, 'blitz-button-create-failed', 'the failure is recorded for diagnosis');
  assert.equal(panel.btnStart.visible, true, 'Começar is still shown');
  assert.equal(panel.btnStart.enabled, true, 'Começar is still enabled');
  assert.doesNotThrow(() => panel.refreshOptBtn(), 'a second refresh also survives');
});
