'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  patchCampaignNodeWalkClientBundle,
  patchCampaignNodeWalkClientBundle42,
} = require('./campaign-node-walk-client-patch');

const LEGACY_BUNDLES = [
  ['live legacy bundle (4.1.12.0)', path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js')],
  ['legacy alias bundle', path.join(__dirname, '..', 'js', 'bundle_release-6938732abd.js')],
];
const BUNDLES_42 = [
  ['4.2.0.0 bundle', path.join(__dirname, '..', 'js', 'bundle_release-261fa38578.js')],
  ['4.2.1.0 bundle', path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
    'files', 'js', 'bundle_release-6476d7123a.js')],
];

// Extract the (patched) __nodePosRefershHandler method from a bundle and
// run it against stubbed client objects, proving the refresh walks the
// node along a path instead of snapping it — and that the snap survives
// as the fallback when walking is impossible. The handler has no string
// literals, so a brace counter finds its end.
function runPatchedHandler(patched, readBodyName, { path, fighting = false, nodeMissing = false } = {}) {
  const marker = `__nodePosRefershHandler(t){let e=t.readBody(${readBodyName});`;
  const start = patched.indexOf(marker);
  assert.ok(start >= 0, 'the patched refresh handler is in the bundle');
  const open = patched.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let index = open; index < patched.length; index += 1) {
    if (patched[index] === '{') depth += 1;
    else if (patched[index] === '}') {
      depth -= 1;
      if (depth === 0) { end = index; break; }
    }
  }
  assert.ok(end > start, 'the patched refresh handler closes');
  const methodSrc = patched.slice(start, end + 1);

  let moveCalledWith = null;
  let pathSet = null;
  const view = {
    x: 1200,
    y: 4120,
    getTilePos() { return { x: 60, y: 206 }; },
    aiInfo: {},
  };
  Object.defineProperty(view.aiInfo, 'pathInfo', {
    set(value) { pathSet = value; },
    get() { return pathSet; },
  });
  const model = nodeMissing ? null : {
    info: { state: fighting ? 99 : 1, posX: 60, posY: 206 },
    nodeView: view,
    fixX: 1200,
    fixY: 4120,
    curPosX: 60,
    curPosY: 206,
    move(x, y) { moveCalledWith = { x, y }; },
  };
  const sandbox = {
    Bl: { FIGHTING: 99 },
    Tv: { FIGHTING: 99 },
    zG: {},
    GH: {},
    Laya: { Point: function Point(x, y) { this.x = x; this.y = y; } },
    Ul: { WIDTH: 20, HEIGHT: 20 },
    OS: { WIDTH: 20, HEIGHT: 20 },
    b6: { Instance: { controller: { findPath: { find: () => path } } } },
    W7: { Instance: { controller: { findPath: { find: () => path } } } },
    mediator: {
      mapModel: { mapId: 2271, getMapNodesById: () => model },
    },
    packet: {
      readBody() {
        return { node: [{ mapId: 2271, nodeId: 227102, state: fighting ? 99 : 1, posX: 73, posY: 203 }] };
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`__holder = {${methodSrc}};`, sandbox);
  sandbox.__holder.__nodePosRefershHandler.call(sandbox.mediator, sandbox.packet);
  return { model, moveCalledWith, pathSet };
}

const WALK_PATH = [{ x: 60, y: 206 }, { x: 61, y: 200 }, { x: 73, y: 203 }];

for (const [label, bundlePath] of LEGACY_BUNDLES) {
  test(`Campaign node walk client patch: the ${label} walks instead of teleporting`, () => {
    const source = fs.readFileSync(bundlePath, 'utf8');
    const patched = patchCampaignNodeWalkClientBundle(source);
    assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
    assert.match(patched, /s\.nodeView\.aiInfo\.pathInfo=r/,
      'the refresh handler hands the node a walk path');
    assert.match(patched, /b6\.Instance\.controller\.findPath\.find\(new Laya\.Point\(n\.x,n\.y\),new Laya\.Point\(i\.posX,i\.posY\)\)/,
      'the path starts at the cell the mob visually stands on');
    assert.equal(patchCampaignNodeWalkClientBundle(patched), patched,
      'serving the already patched bundle is idempotent');

    const walked = runPatchedHandler(patched, 'zG', { path: WALK_PATH });
    assert.deepEqual(walked.pathSet, WALK_PATH,
      'a normal refresh sets pathInfo so the view walks to the target');
    assert.equal(walked.moveCalledWith, null,
      '...and does NOT snap the node to the target');
    assert.equal(walked.model.info.posX, 73, 'the logical position still updates to the target');
    assert.equal(walked.model.fixX, 73 * 20, 'fixX still updates to the target');

    const fighting = runPatchedHandler(patched, 'zG', { path: WALK_PATH, fighting: true });
    assert.deepEqual(fighting.moveCalledWith, { x: 73, y: 203 },
      'a fighting node still snaps (the old behavior) instead of walking');
    assert.equal(fighting.pathSet, null, '...and gets no walk path');

    const noPath = runPatchedHandler(patched, 'zG', { path: null });
    assert.deepEqual(noPath.moveCalledWith, { x: 73, y: 203 },
      'an unwalkable target still snaps instead of freezing the mob');
    assert.equal(noPath.pathSet, null, '...and gets no walk path');

    const missing = runPatchedHandler(patched, 'zG', { path: WALK_PATH, nodeMissing: true });
    assert.equal(missing.moveCalledWith, null,
      'a node that is not on this map is skipped instead of crashing the refresh');
  });
}

for (const [label, bundlePath] of BUNDLES_42) {
  test(`Campaign node walk client patch: the ${label} walks instead of teleporting`, () => {
    const source = fs.readFileSync(bundlePath, 'utf8');
    const patched = patchCampaignNodeWalkClientBundle42(source);
    assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
    assert.match(patched, /s\.nodeView\.aiInfo\.pathInfo=r/,
      'the refresh handler hands the node a walk path');
    assert.match(patched, /W7\.Instance\.controller\.findPath\.find\(new Laya\.Point\(n\.x,n\.y\),new Laya\.Point\(i\.posX,i\.posY\)\)/,
      'the path starts at the cell the mob visually stands on');
    assert.equal(patchCampaignNodeWalkClientBundle42(patched), patched,
      'serving the already patched bundle is idempotent');

    const walked = runPatchedHandler(patched, 'GH', { path: WALK_PATH });
    assert.deepEqual(walked.pathSet, WALK_PATH,
      'a normal refresh sets pathInfo so the view walks to the target');
    assert.equal(walked.moveCalledWith, null, '...and does NOT snap the node');
  });
}

test('Campaign node walk client patch fails closed for an unrecognized bundle', () => {
  assert.throws(() => patchCampaignNodeWalkClientBundle('unrecognized client bundle'),
    /Expected one node position refresh handler/);
  assert.throws(() => patchCampaignNodeWalkClientBundle42('unrecognized client bundle'),
    /Expected one node position refresh handler \(4\.2\)/);
});
