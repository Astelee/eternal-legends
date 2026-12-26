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
