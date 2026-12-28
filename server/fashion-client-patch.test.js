'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { patchFashionClientBundle } = require('./fashion-client-patch');

const requestBuilder = 'static sendFashionCompose(t=!1,e=0){let i=new $q;i.count=e,vZ.Instance.send(Bn.C_FASHION_COMPOSE,i)}';

test('fashion engulf request includes the selected bag slot and item identity', () => {
  const source = `class iz{${requestBuilder}}globalThis.sendFashionCompose=iz.sendFashionCompose;`;
  const patched = patchFashionClientBundle(source);
  const sent = [];
  const context = {
    $q: class {},
    Bn: { C_FASHION_COMPOSE: 8594 },
    V$: { selectedItemInfo: { bagType: 1, pos: 17, templateId: 208020, count: 4 } },
    vZ: { Instance: { send: (code, request) => sent.push({ code, request }) } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.sendFashionCompose(true, 4);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 8594);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0].request)), {
    count: 4,
    bagType: 1,
    bagPos: 17,
    composeId: 208020,
    composeNum: 4,
  });
  assert.equal(patchFashionClientBundle(patched), patched);
});

test('fashion engulf request preserves staging-bag type zero', () => {
  const source = `class iz{${requestBuilder}}globalThis.sendFashionCompose=iz.sendFashionCompose;`;
  const patched = patchFashionClientBundle(source);
  const sent = [];
  const context = {
    $q: class {},
    Bn: { C_FASHION_COMPOSE: 8594 },
    V$: { selectedItemInfo: { bagType: 0, pos: 3, templateId: 1098057, count: 1 } },
    vZ: { Instance: { send: (code, request) => sent.push(request) } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.sendFashionCompose(true, 1);
  assert.equal(sent[0].bagType, 0);
  assert.equal(sent[0].bagPos, 3);
});

const bulkPanel = 'class V${'
  + 'initEvent(){this.btn_compose.onClick(this,this.__composeHandler),this.btn_detail.onClick(this,this.onBonusDetailBtn),this._inited=1}'
  + 'removeEvent(){this.isInited=!1,this.btn_compose.offClick(this,this.__composeHandler),this.btn_detail.offClick(this,this.onBonusDetailBtn),this._inited=0}'
  + '__composeHandler(t){this.doCompose()}'
  + 'doCompose(){}}';

function makeFakeButton() {
  const handlers = new Map();
  return {
    width: 0, height: 0, x: 0, y: 0, title: '', isDisposed: false,
    resourceURL: 'ui://Fashion/Btn_Compose', styledFromOriginal: false,
    onClick(owner, handler) { handlers.set('click', { owner, handler }); },
    offClick() { handlers.delete('click'); },
    click() { const entry = handlers.get('click'); if (entry) entry.handler.call(entry.owner); },
  };
}

test('bulk engulf adds an Engolir Todas button that sends the new bulk packet', () => {
  const sender = 'class iz{'
    + 'static sendFashionCompose(t=!1,e=0){let i=new $q;i.count=e,vZ.Instance.send(Bn.C_FASHION_COMPOSE,i)}'
    + 'static sendFashionSwitch(){let t=new $q;vZ.Instance.send(Bn.C_FASHION_SWITCH,t)}}';
  const source = `${sender}\n${bulkPanel}\nglobalThis.__Panel=V$;`;
  const patched = patchFashionClientBundle(source);
  assert.equal(patched.includes('sendFashionComposeAll'), true);
  assert.equal(patched.includes('__initBulkComposeBtn'), true);
  assert.equal(patched.includes('__bulkComposeHandler'), true);
  assert.equal(patched.includes('Engolir Todas'), true);
  assert.equal(patchFashionClientBundle(patched), patched, 'bulk patch is idempotent');

  const sent = [];
  const context = {
    $q: class {},
    Bn: { C_FASHION_COMPOSE: 8594, C_FASHION_SWITCH: 8595 },
    vZ: { Instance: { send: (code, request) => sent.push({ code, request }) } },
    fgui: { UIPackage: {
      createObjectFromURL: (url) => { const b = makeFakeButton(); b.styledFromOriginal = url === 'ui://Fashion/Btn_Compose'; return b; },
      createObject: () => makeFakeButton(),
    } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  const panel = new context.__Panel();
  panel.btn_compose = makeFakeButton();
  panel.btn_compose.width = 120;
  panel.btn_compose.height = 40;
  panel.btn_compose.x = 190;
  panel.btn_compose.y = 100;
  panel.btn_detail = makeFakeButton();
  panel.width = 500;
  panel.height = 500;
  const children = [];
  panel.addChild = (child) => children.push(child);
  panel.initEvent();
  assert.equal(children.length, 1, 'the bulk button is added to the panel');
  const bulkButton = children[0];
  assert.equal(bulkButton.title, 'Engolir Todas');
  assert.equal(bulkButton.width, 160, 'bulk button expands to fit its full label');
  assert.equal(bulkButton.height, 40);
  assert.equal(panel.btn_compose.x, 106, 'the original button moves to center the expanded two-button row');
  assert.equal(bulkButton.x, 234, 'bulk button sits beside the original button');
  assert.equal(bulkButton.y, 100, 'both buttons share the same row');
  assert.equal(bulkButton.styledFromOriginal, true, 'bulk button reuses the original button component and its background');
  bulkButton.click();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 8596, 'the bulk button sends the new C_FASHION_COMPOSE_ALL packet');
  // Re-initialising the panel re-attaches the listener instead of adding a
  // second button.
  panel.removeEvent();
  panel.initEvent();
  assert.equal(children.length, 1);
  children[0].click();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].code, 8596);
});

test('bulk engulf patch also applies to the 4.2 bundle shapes', () => {
  const sender = 'class BQ{'
    + 'static sendFashionCompose(t=!1,e=0){let i=new DQ;i.count=e,U1.Instance.send(Wn.C_FASHION_COMPOSE,i)}'
    + 'static sendFashionSwitch(){let t=new DQ;U1.Instance.send(Wn.C_FASHION_SWITCH,t)}}';
  const panel = bulkPanel.replace('class V$', 'class i3');
  const source = `${sender}\n${panel}\nglobalThis.__Sender=BQ;`;
  const patched = patchFashionClientBundle(source);
  assert.equal(patched.includes('sendFashionComposeAll'), true);
  assert.equal(patched.includes('__bulkComposeHandler(){BQ.sendFashionComposeAll()}'), true);
  const sent = [];
  const context = {
    DQ: class {},
    Wn: { C_FASHION_COMPOSE: 8594, C_FASHION_SWITCH: 8595 },
    U1: { Instance: { send: (code, request) => sent.push({ code, request }) } },
    fgui: { UIPackage: { createObject: () => makeFakeButton() } },
  };
  context.globalThis = context;
  vm.runInNewContext(patched, context);
  context.__Sender.sendFashionComposeAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 8596);
  assert.equal(patchFashionClientBundle(patched), patched);
});
