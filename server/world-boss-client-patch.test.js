'use strict';

// World Boss timer / chat / entry button client patch (Diego's live test,
// 2026-12-30): the manual opening showed "Restante: 00:00:00" from the
// start, the global announcements vanished when the chat was opened, and
// the entry button must stay open for the whole 1-hour window while the
// boss lives (it appears when the 5-minute wait starts and disappears
// only when the boss dies or the window ends). The patch is proven
// against the real bundles (4.2.1.0, the live one, and the legacy
// 4.1.12.0): it applies, the patched bundle parses, it is idempotent, it
// fails closed on an unrecognized bundle, and the patched functions
// behave correctly when evaluated with fake client objects.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  patchWorldBossClientBundle42,
  patchWorldBossClientBundle,
} = require('./world-boss-client-patch');

const BUNDLE_42 = path.join(__dirname, '..', 'artifacts',
  'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js');
const BUNDLE_LEGACY = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');

// Extract one minified method from the bundle by its signature, balancing
// braces while skipping string literals.
function extractMethod(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `method not found in bundle: ${signature}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  let index = open;
  let quote = null;
  while (index < source.length) {
    const ch = source[index];
    if (quote) {
      if (ch === '\\') { index += 2; continue; }
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
    index += 1;
  }
  throw new Error(`unbalanced braces in ${signature}`);
}

test('world boss client patch applies to both bundles, parses, and is idempotent', () => {
  const source42 = fs.readFileSync(BUNDLE_42, 'utf8');
  const patched42 = patchWorldBossClientBundle42(source42);
  assert.doesNotThrow(() => new vm.Script(patched42), 'patched 4.2 bundle parses');
  assert.equal(patchWorldBossClientBundle42(patched42), patched42,
    'serving the already patched 4.2 bundle is idempotent');
  assert.match(patched42, /__wbLeft=\{left:e\.leftTime,at:/,
    'the load handler (4381) stashes the server leftTime');
  assert.match(patched42, /this\.updateChatMsgList\(\)\}/,
    'OnShowWind rebuilds the chat list');
  assert.match(patched42, /\(0==this\.state\|\|3==this\.state\)&&\(this\.openStatusTxt\.visible=!1/,
    'states 0 and 3 (open, wait or released with the boss alive) show the entry button');
  assert.match(patched42, /0==this\.state\|\|3==this\.state\?B\.Instance\.GetTranslation\("yishi\.datas\.templates\.stateValue01"\)/,
    'state 3 reads as "Abrir"');

  const sourceLegacy = fs.readFileSync(BUNDLE_LEGACY, 'utf8');
  const patchedLegacy = patchWorldBossClientBundle(sourceLegacy);
  assert.doesNotThrow(() => new vm.Script(patchedLegacy), 'patched legacy bundle parses');
  assert.equal(patchWorldBossClientBundle(patchedLegacy), patchedLegacy,
    'serving the already patched legacy bundle is idempotent');
  assert.match(patchedLegacy, /__wbLeft=\{left:e\.leftTime,at:/,
    'the legacy load handler (4381) stashes the server leftTime');
  assert.match(patchedLegacy, /\(0==this\.state\|\|3==this\.state\)&&\(this\.openStatusTxt\.visible=!1/,
    'the legacy panel shows the button for state 3 too');
});

test('world boss client patch fails closed for an unrecognized bundle', () => {
  assert.throws(() => patchWorldBossClientBundle42('unrecognized client bundle'),
    /Expected one 4.2 world boss load handler/);
  assert.throws(() => patchWorldBossClientBundle('unrecognized client bundle'),
    /Expected one legacy world boss load handler/);
});

// --- Opcode dispatch (Diego 2026-12-30 ~20:47 -03): the 70a9b6c timer
// fix shipped and the patched bundle was served, yet "Restante" stayed
// 00:00:00 on the phone. Root cause, proven against the real bundles:
// the server sent WorldBossInfoLoadMsg on U_C_WORLD_BOSSINFO (4171),
// which has NO listener in either shipped bundle — it appears in the
// opcode tables and nowhere else — while __worldBossLoadHandler (the
// only place the stash runs) is dispatched on U_C_WORLDBOSS_LOAD
// (4381). A packet on the wrong opcode never reaches the handler, so
// no stash existed and updateTimeView fell back to the config StopTime.
// The server must send the load on 4381 (sendWorldBossInfoLoad).

test('world boss timer: the info-load is dispatched to the load handler on 4381, not 4171', () => {
  for (const [label, bundlePath, listen] of [
    ['4.2', BUNDLE_42, 'ea.listen(Fn.U_C_WORLDBOSS_LOAD,this,this.__worldBossLoadHandler)'],
    ['legacy', BUNDLE_LEGACY, 'Qn.listen(Mn.U_C_WORLDBOSS_LOAD,this,this.__worldBossLoadHandler)'],
  ]) {
    const source = fs.readFileSync(bundlePath, 'utf8');
    assert.match(source, /U_C_WORLDBOSS_LOAD\s*=\s*4381/,
      `${label}: U_C_WORLDBOSS_LOAD is 4381`);
    assert.match(source, /U_C_WORLD_BOSSINFO\s*=\s*4171/,
      `${label}: U_C_WORLD_BOSSINFO is 4171`);
    assert.ok(source.includes(listen),
      `${label}: __worldBossLoadHandler is registered on U_C_WORLDBOSS_LOAD (4381)`);
    assert.ok(!source.includes('U_C_WORLD_BOSSINFO,this,this.__worldBossLoadHandler')
      && !source.includes('U_C_WORLD_BOSSINFO, this, this.__worldBossLoadHandler'),
      `${label}: nothing dispatches 4171 to the load handler`);
    const listeners = source.match(/\.listen\([^)]*U_C_WORLD_BOSSINFO[^)]*\)/g) || [];
    assert.equal(listeners.length, 0,
      `${label}: no client code listens on U_C_WORLD_BOSSINFO (4171) at all — a 4171 alone is dropped`);
    assert.ok(source.includes('WW=com.road.yishi.proto.campaign.WorldBossInfoLoadMsg')
      || source.includes('WorldBossInfoLoadMsg'),
      `${label}: the load handler decodes WorldBossInfoLoadMsg, the body the server sends`);
  }
  // End to end the way the client dispatches it: a 4381 carrying the
  // manual window remaining (3400 s) stashes, and the waiting-room view
  // then counts down from it — the exact path that was dead on 4171.
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const f = makeTimerFakes(patched);
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = 1000000;
  f.dic[5003] = { CampaignId: 5003, StopTime: '22:00' };
  f.loadHandler.call({ thane: { grades: 160 } },
    { readBody: () => ({ campaignId: 5003, leftTime: 3400 }) });
  assert.deepEqual(f.dic[5003].__wbLeft, { left: 3400, at: 1000000 },
    'a 4381 load stashes the server leftTime on the dic entry');
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = 1000010;
  f.updateTimeView.call(f.view);
  assert.equal(f.view._offTime, 3390,
    'the timer counts down from the stashed server time after a 4381 dispatch');
  assert.equal(f.calls.loop, 1, 'the countdown loop starts');
});

// --- Timer: the load handler (4381) stashes the server time, and updateTimeView
// counts down from it (the manual-opening root cause: the config StopTime
// computation alone gives 0 once the scheduled window has ended).

function makeTimerFakes(bundle42) {
  const calls = { clear: 0, loop: 0 };
  const Laya = { timer: {
    clear() { calls.clear += 1; },
    loop() { calls.loop += 1; },
  } };
  const dic = {};
  const J2 = { Instance: { currentPlayerModel: {
    playerInfo: { userId: 23 },
    sysCurTimeBySecond: 0,
  } } };
  const JIt = { Instance: { worldBossDic: dic } };
  const UX = { Instance: { roomInfo: { campaignId: 5003 } } };
  const W7 = { Instance: { mapModel: { syncErrorTime: 0 } } };
  const view = {
    _offTime: 0,
    bufferLeftTimeTxt: null,
    getTimeArr(text) { return String(text).split(':'); },
    __updateSTimeHandler() {},
  };
  const handlerSrc = extractMethod(bundle42, '__worldBossLoadHandler(t){');
  const loadHandler = new Function('WW', 'J2', 'JIt', 'CW',
    `return { ${handlerSrc} }.__worldBossLoadHandler;`)({}, J2, JIt, () => {});
  const viewSrc = extractMethod(bundle42, 'updateTimeView(){');
  const updateTimeView = new Function('J2', 'UX', 'JIt', 'W7', 'Laya',
    `return { ${viewSrc} }.updateTimeView;`)(J2, UX, JIt, W7, Laya);
  return { calls, dic, J2, JIt, UX, view, loadHandler, updateTimeView };
}

test('world boss timer: a fresh 4381 load stash makes the manual opening count down (Diego 2026-12-30)', () => {
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const f = makeTimerFakes(patched);
  // Manual opening, 22:37 server time: the scheduled StopTime (22:00) is
  // already past, so the config computation alone gives 0 (the bug).
  // The server's fresh 4381 load at entry carries leftTime 3400 (window
  // remaining); the handler stashes it with the client time.
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = 1000000;
  f.dic[5003] = { CampaignId: 5003, StopTime: '22:00' };
  f.loadHandler.call({ thane: { grades: 160 } },
    { readBody: () => ({ campaignId: 5003, leftTime: 3400 }) });
  assert.deepEqual(f.dic[5003].__wbLeft, { left: 3400, at: 1000000 },
    'the load handler (4381) stashes the server leftTime on the dic entry');
  // Ten seconds later the waiting-room view mounts: it must count down
  // from the stashed server time (3390), not from the config StopTime.
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = 1000010;
  f.updateTimeView.call(f.view);
  assert.equal(f.view._offTime, 3390,
    'the timer counts down from the stashed server time (3400 - 10 s)');
  assert.equal(f.calls.loop, 1, 'the countdown loop starts');
});

test('world boss timer: no stash falls back to the config StopTime (scheduled openings unchanged)', () => {
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const f = makeTimerFakes(patched);
  // Scheduled opening, StopTime one hour after a fixed midday clock, no
  // 4381 stash: the old config computation still runs.
  const base = new Date();
  base.setHours(12, 0, 0, 0);
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = Math.floor(base.getTime() / 1000);
  f.dic[5003] = { CampaignId: 5003, StopTime: '13:00' };
  f.updateTimeView.call(f.view);
  assert.equal(f.view._offTime, 3600,
    `scheduled timer still counts down from the config StopTime (got ${f.view._offTime})`);
  assert.equal(f.calls.loop, 1, 'the countdown loop starts');
});

test('world boss timer: a stale stash is ignored (Diego entered before the 15-minute warning)', () => {
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const f = makeTimerFakes(patched);
  // A load requested before the opening (leftTime 3400, 10 minutes ago)
  // must not drive the timer: the aged value (2800) is stale, so the
  // config computation runs instead (3600 to a StopTime an hour ahead).
  const base = new Date();
  base.setHours(12, 0, 0, 0);
  const baseSec = Math.floor(base.getTime() / 1000);
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = baseSec;
  f.dic[5003] = {
    CampaignId: 5003,
    StopTime: '13:00',
    __wbLeft: { left: 3400, at: baseSec - 600 },
  };
  f.updateTimeView.call(f.view);
  assert.equal(f.view._offTime, 3600,
    `a stale stash falls back to the config time (got ${f.view._offTime}, not the aged 2800)`);
});

test('world boss timer: the config computation alone gives 0 for a manual opening (the root cause)', () => {
  const source = fs.readFileSync(BUNDLE_42, 'utf8');
  const f = makeTimerFakes(source);
  // No stash at all, StopTime an hour in the past (the manual opening
  // started after the scheduled window ended): _offTime <= 0 and the
  // loop never starts — exactly the "Restante: 00:00:00" Diego saw.
  const base = new Date();
  base.setHours(12, 0, 0, 0);
  f.J2.Instance.currentPlayerModel.sysCurTimeBySecond = Math.floor(base.getTime() / 1000);
  f.dic[5003] = { CampaignId: 5003, StopTime: '11:00' };
  f.updateTimeView.call(f.view);
  assert.equal(f.view._offTime, -3600, `config-only timer is negative (got ${f.view._offTime})`);
  assert.equal(f.calls.loop, 0, 'the countdown loop never starts');
});

// --- Chat: OnShowWind rebuilds the list, so messages that arrived while
// the window was closed appear when it is opened.

test('world boss chat: opening the chat rebuilds the message list from history', () => {
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const src = extractMethod(patched, 'OnShowWind(){super.OnShowWind(),this.y=');
  const $n = { gameHeight: 800, deviceStatusBarHeightL: 0 };
  const Hl = { info: { CHAT_TRANSLATE: false } };
  const GV = { Instance: { model: { faceType: 0 } } };
  const Tn = { getItemURL: () => 'face11' };
  const Uht = { Chat: 'Chat' };
  const Base = function Base() {};
  Base.prototype.OnShowWind = function OnShowWind() { this.superCalled = true; };
  const ChatWnd = new Function('Base', '$n', 'Hl', 'GV', 'Tn', 'Uht',
    `return class extends Base { ${src} };`)(Base, $n, Hl, GV, Tn, Uht);
  const wnd = new ChatWnd();
  wnd.contentPane = { height: 600 };
  wnd.chatShowCtrl = { selectedIndex: 0 };
  wnd.translateSetBtn = {};
  wnd.btn_face = {};
  let rebuilds = 0;
  wnd.updateChatMsgList = () => { rebuilds += 1; };
  wnd.OnShowWind();
  assert.equal(wnd.superCalled, true, 'the base OnShowWind still runs');
  assert.equal(rebuilds, 1, 'opening the chat rebuilds the message list');
});

// --- Button: state 3 (open, attack released, boss alive) shows the
// entry button exactly like state 0 — the button stays open for the
// whole 1-hour window while the boss lives, and only disappears when
// the boss dies (server sends state 2) or the window ends.

function makePanelFakes(bundle42) {
  const a = { gray() {}, normal() {} };
  const stateSrc = extractMethod(bundle42, 'updateState(){this.state=this._info.state');
  const updateState = new Function('a', `return { ${stateSrc} }.updateState;`)(a);
  const valueSrc = extractMethod(bundle42, 'get stateValue(){return ');
  const B = { Instance: { GetTranslation: (key) => key } };
  const holder = new Function('B', `return { ${valueSrc} };`)(B);
  const stateValue = Object.getOwnPropertyDescriptor(holder, 'stateValue').get;
  return { a, updateState, stateValue };
}

function makePanelItem(state, stateValue) {
  return {
    _info: { state, stateValue },
    state,
    openStatusTxt: { text: stateValue, visible: false },
    checkBtn: { visible: false },
    userTishenTxt: { visible: false },
    typeLoad1: { displayObject: {} },
    btnChallenge: { visible: false },
    effect: { visible: false },
    c2: { selectedIndex: 0 },
    c3: { selectedIndex: 0 },
    _CrisMassiveState: 0,
    mutTxt: { text: '' },
    playerInfo: { multiple: 0 },
    updateBuyStateCalled: 0,
    updateBuyState() { this.updateBuyStateCalled += 1; },
  };
}

test('world boss button: state 0 and state 3 show the button, state 1/2 keep their labels', () => {
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const f = makePanelFakes(patched);
  const open = makePanelItem(0, 'yishi.datas.templates.stateValue01');
  f.updateState.call(open);
  assert.equal(open.btnChallenge.visible, true, 'state 0 (in the wait): the entry button shows');
  assert.equal(open.effect.visible, true, 'state 0: the glow shows');
  assert.equal(open.openStatusTxt.visible, false, 'state 0: no status text');

  const released = makePanelItem(3, 'yishi.datas.templates.stateValue01');
  f.updateState.call(released);
  assert.equal(released.btnChallenge.visible, true,
    'state 3 (open, attack released, boss alive): the entry button shows — late entry works');
  assert.equal(released.effect.visible, true, 'state 3: the glow shows');
  assert.equal(released.openStatusTxt.visible, false, 'state 3: no status text');

  const before = makePanelItem(1, 'yishi.datas.templates.stateValue02');
  f.updateState.call(before);
  assert.equal(before.btnChallenge.visible, false, 'state 1: no button');
  assert.equal(before.openStatusTxt.visible, true, 'state 1: "Abertura em Breve" shows');
  assert.equal(before.updateBuyStateCalled, 1, 'state 1: the buy state still updates');

  const after = makePanelItem(2, 'yishi.datas.templates.stateValue03');
  f.updateState.call(after);
  assert.equal(after.btnChallenge.visible, false, 'state 2: no button');
  assert.equal(after.openStatusTxt.visible, true, 'state 2: "Terminou" shows');
});

test('world boss button: stateValue reads "Abrir" for state 3, unchanged otherwise', () => {
  const patched = patchWorldBossClientBundle42(fs.readFileSync(BUNDLE_42, 'utf8'));
  const f = makePanelFakes(patched);
  const read = (state) => f.stateValue.call({ state });
  assert.equal(read(0), 'yishi.datas.templates.stateValue01', 'state 0: Abrir');
  assert.equal(read(3), 'yishi.datas.templates.stateValue01', 'state 3: Abrir');
  assert.equal(read(1), 'yishi.datas.templates.stateValue02', 'state 1: Abertura em Breve');
  assert.equal(read(2), 'yishi.datas.templates.stateValue03', 'state 2: Terminou');
});
