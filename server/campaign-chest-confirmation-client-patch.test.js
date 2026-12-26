'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { patchCampaignChestConfirmationClientBundle } = require('./campaign-chest-confirmation-client-patch');

function createBattleReportHandler(templateInfo = { Icon: 'item.png' }) {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const source = patchCampaignChestConfirmationClientBundle(fs.readFileSync(bundlePath, 'utf8'));
  const marker = 'let e,i,s,n=t.readBody(qG),a=[],r=n.baseItem.length;';
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, 'patched battle report handler should be present');
  const end = source.indexOf('}__', start);
  assert.notEqual(end, -1, 'battle report handler should end before the next method');
  const body = source.slice(start, end);
  class Item {
    constructor() {
      if (templateInfo) this.templateInfo = templateInfo;
    }
  }
  class MapNode {}
  class NodeInfo {}
  const globals = {
    qG: {},
    g_t: Item,
    Laya: { Point: class Point { constructor(x, y) { this.x = x; this.y = y; } } },
    WN: MapNode,
    Fl: NodeInfo,
    n0: { Instance: { army: { curPosX: 7, curPosY: 9 } } },
    B: { Instance: { GetTranslation: () => 'Battle rewards' } },
    Gl: { FALL_CHEST: 92 },
    Bl: { EXIST: 1 },
  };
  const bodyFunction = new Function(...Object.keys(globals), `return function(t){${body}}`)(
    ...Object.values(globals),
  );
  const created = [];
  const context = {
    mapModel: {
      selfMemberData: { curPosX: 11, curPosY: 13 },
      addTempChestNode(node) { created.push(node); },
    },
  };
  return { handler: bodyFunction.bind(context), created };
}

test('campaign battle drops only create claimable map chests for valid visible items', () => {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchCampaignChestConfirmationClientBundle(source);

  assert.match(patched, /Number\(e\.templateId\)>0&&Number\(e\.count\)>0&&e\.templateInfo&&String\(e\.templateInfo\.Icon\|\|""\)\.trim\(\)\.length>0&&a\.push\(e\)/);
  assert.match(patched, /if\(a\.length>0&&String\(n\.signId\|\|""\)\.trim\(\)\.length>0&&\(e=n\.signId,i=new Laya\.Point\(n\.posX,n\.posY\)\),a\.length>0&&e&&this\.mapModel\)/);
  assert.doesNotMatch(patched, /e\.templateId=s\.templateId,e\.count=s\.count,a\.push\(e\)\}if\(r>0&&\(e=n\.signId/);
});

test('campaign chest client patch is safe to apply more than once', () => {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const source = fs.readFileSync(bundlePath, 'utf8');
  const once = patchCampaignChestConfirmationClientBundle(source);
  const twice = patchCampaignChestConfirmationClientBundle(once);

  assert.equal(twice, once);
});

test('empty, malformed, or unresolved campaign battle drops do not create a temporary chest', () => {
  for (const baseItem of [[], [{ templateId: 0, count: 1 }], [{ templateId: 123, count: 0 }]]) {
    const { handler, created } = createBattleReportHandler();
    handler({ readBody: () => ({ baseItem, signId: '', posX: 20, posY: 30 }) });
    assert.equal(created.length, 0);
  }
  const { handler, created } = createBattleReportHandler(null);
  handler({
    readBody: () => ({
      baseItem: [{ templateId: 123, count: 1 }],
      signId: 'unknown-template',
      posX: 20,
      posY: 30,
    }),
  });
  assert.equal(created.length, 0);

  const withoutIcon = createBattleReportHandler({ Icon: '' });
  withoutIcon.handler({
    readBody: () => ({
      baseItem: [{ templateId: 123, count: 1 }],
      signId: 'item-template-without-icon',
      posX: 20,
      posY: 30,
    }),
  });
  assert.equal(withoutIcon.created.length, 0);
});

test('a valid signed campaign battle drop creates one claimable temporary chest', () => {
  const { handler, created } = createBattleReportHandler();
  handler({
    readBody: () => ({
      baseItem: [{ templateId: 123, count: 2 }],
      signId: 'battle-drop-test',
      posX: 20,
      posY: 30,
    }),
  });

  assert.equal(created.length, 1);
  assert.equal(created[0].info.signId, 'battle-drop-test');
  assert.equal(created[0].tempData.length, 1);
  assert.equal(created[0].tempData[0].count, 2);
});
