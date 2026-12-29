'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { patchAutoFightClientBundle } = require('./auto-fight-client-patch');

// Minified identifiers per bundle family (mirrors auto-fight-client-patch.js).
const VARIANTS = {
  '4.2': { settingsManager: 'Cn', autoFightEnum: 'S7', log: 'igt', level: 'LV' },
  legacy: { settingsManager: 'mn', autoFightEnum: 'c6', log: 'y_t', level: 'Xl' },
};

function initAutoFightOriginal(v, initLog = '自动战斗初始值==') {
  return `initAutoFight(t){const e=t;if(0===t){const e=${v.settingsManager}.Instance.getAutoFightSetting();null!=e&&(t=e)}else ${v.settingsManager}.Instance.setAutoFightSetting(t);this.applyAutoFightParam(t),${v.log}.info("${initLog}",this._autoFightFlag),${v.autoFightEnum}.allowAutoFight?${v.level}.inMazeFlag&&${v.level}.isHangUp&&this._autoFightFlag!=${v.autoFightEnum}.AUTO_FIGHT?this.setAutoFight(${v.autoFightEnum}.AUTO_FIGHT):t!==e&&this.sendAutoFightToServer():this.setAutoFight(${v.autoFightEnum}.CANCEL_AUTO_FIGHT,!1)}`;
}

function setAutoFightOriginal(v, setLog = '自动战斗返回2  this._autoFightFlag=') {
  return `setAutoFight(t,e=!0){this._autoFightFlag!=t?(this._autoFightFlag=t,${v.level}.inMazeFlag&&${v.level}.isHangUp&&this._autoFightFlag!=${v.autoFightEnum}.AUTO_FIGHT&&(${v.level}.isHangUp=!1),e&&this.persistAutoFightSetting(),this.sendAutoFightToServer()):${v.log}.info("${setLog}",this._autoFightFlag)}`;
}

function fakeBundle(variantName, initLog, setLog) {
  const v = VARIANTS[variantName];
  return `class BattleModel{${initAutoFightOriginal(v, initLog)}${setAutoFightOriginal(v, setLog)}}\n`;
}

// Extract a balanced {...} block starting at the given index of '{'.
function extractBlock(source, openBraceIndex) {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBraceIndex, i + 1);
    }
  }
  throw new Error('unbalanced braces');
}

function extractMethod(source, name) {
  const startIndex = source.indexOf(`${name}(`);
  assert.ok(startIndex >= 0, `${name} is present`);
  const braceIndex = source.indexOf('{', startIndex);
  return source.slice(startIndex, braceIndex + extractBlock(source, braceIndex).length);
}

// Run a patched method body in a sandbox with a fake `this` and the
// minified identifiers it references, and return the resulting `this`.
// The sandbox identifiers (settings manager, enum, level, log) are passed
// as named function parameters so the method body can resolve them.
function runMethod(source, name, variantName, thisState, arg) {
  const v = VARIANTS[variantName];
  const method = extractMethod(source, name);
  const body = method.slice(method.indexOf('{') + 1, method.lastIndexOf('}'));
  const sandbox = {
    [v.settingsManager]: {
      Instance: {
        savedSetting: null,
        getAutoFightSetting() { return this.savedSetting; },
        setAutoFightSetting(value) { this.savedSetting = value; },
      },
    },
    [v.autoFightEnum]: { AUTO_FIGHT: 1, CANCEL_AUTO_FIGHT: 0, allowAutoFight: true },
    [v.level]: { inMazeFlag: false, isHangUp: false },
    [v.log]: { info() {} },
  };
  const sandboxNames = Object.keys(sandbox);
  const sandboxValues = sandboxNames.map((key) => sandbox[key]);
  const state = { ...thisState };
  state.sentToServer = [];
  state.persisted = null;
  state.applyAutoFightParam = function applyAutoFightParam(t) {
    this._autoFightFlag = 1 & t ? 1 : 0;
    this._autoRuneFlag = 2 & t ? 1 : 0;
    this._autopetFlag = 4 & t ? 1 : 0;
    this._autoTalentFlag = 8 & t ? 1 : 0;
  };
  state.persistAutoFightSetting = function persistAutoFightSetting() {
    let t = 0;
    if (this._autoFightFlag === 1) t |= 1;
    if (this._autoRuneFlag === 1) t |= 2;
    if (this._autopetFlag === 1) t |= 4;
    if (this._autoTalentFlag === 1) t |= 8;
    this.persisted = t;
    sandbox[v.settingsManager].Instance.setAutoFightSetting(t);
  };
  state.sendAutoFightToServer = function sendAutoFightToServer() {
    this.sentToServer.push(this._autoFightFlag);
  };
  state.setAutoFight = function setAutoFight(t, e = true) {
    // Re-run the patched setAutoFight body for this state object.
    const setBody = extractMethod(source, 'setAutoFight');
    const inner = setBody.slice(setBody.indexOf('{') + 1, setBody.lastIndexOf('}'));
    const fn = new Function(...sandboxNames, 't', 'e', `with(this){${inner}}`);
    fn.call(this, ...sandboxValues, t, e);
  };
  // `e` is setAutoFight's second parameter (persist on change, default
  // true); initAutoFight does not use it, so passing true is harmless.
  const fn = new Function(...sandboxNames, 't', 'e', `with(this){${body}}`);
  fn.call(state, ...sandboxValues, arg, true);
  return { state, settings: sandbox[v.settingsManager].Instance };
}

for (const variantName of ['4.2', 'legacy']) {
  test(`auto-fight patch (${variantName}): server 0 stays 0 and clears the stale local value`, () => {
    const patched = patchAutoFightClientBundle(fakeBundle(variantName));
    // The local-override branch is gone: the server's 0 is never replaced
    // by the locally saved value.
    assert.ok(!patched.includes('getAutoFightSetting();null!=e&&(t=e)'),
      'initAutoFight no longer substitutes the local value for a server 0');
    assert.ok(patched.includes('setAutoFightSetting(t);this.applyAutoFightParam(t)'),
      'initAutoFight persists the server value before applying it');

    // Simulate: local value is 14 (sub-flags on, AFK off), server sends 0.
    const { state, settings } = runMethod(patched, 'initAutoFight', variantName, {
      _autoFightFlag: 0, _autoRuneFlag: 1, _autopetFlag: 1, _autoTalentFlag: 1,
    }, 0);
    assert.equal(settings.savedSetting, 0, 'server 0 is written to local storage');
    assert.equal(state._autoFightFlag, 0, 'AFK stays off');
    assert.equal(state._autoRuneFlag, 0, 'sub-flags are cleared by the server 0');
    assert.equal(state._autopetFlag, 0);
    assert.equal(state._autoTalentFlag, 0);
    assert.deepEqual(state.sentToServer, [], 'no stale local value is re-sent to the server');
  });

  test(`auto-fight patch (${variantName}): server 15 turns AFK on with all sub-flags`, () => {
    const patched = patchAutoFightClientBundle(fakeBundle(variantName));
    const { state, settings } = runMethod(patched, 'initAutoFight', variantName, {
      _autoFightFlag: 0, _autoRuneFlag: 0, _autopetFlag: 0, _autoTalentFlag: 0,
    }, 15);
    assert.equal(settings.savedSetting, 15);
    assert.equal(state._autoFightFlag, 1);
    assert.equal(state._autoRuneFlag, 1);
    assert.equal(state._autopetFlag, 1);
    assert.equal(state._autoTalentFlag, 1);
  });

  test(`auto-fight patch (${variantName}): turning AFK off zeroes all four flags and clears local storage`, () => {
    const patched = patchAutoFightClientBundle(fakeBundle(variantName));
    const { state, settings } = runMethod(patched, 'setAutoFight', variantName, {
      _autoFightFlag: 1, _autoRuneFlag: 1, _autopetFlag: 1, _autoTalentFlag: 1,
    }, 0);
    assert.equal(state._autoFightFlag, 0);
    assert.equal(state._autoRuneFlag, 0, 'rune sub-flag is zeroed on off');
    assert.equal(state._autopetFlag, 0, 'pet sub-flag is zeroed on off');
    assert.equal(state._autoTalentFlag, 0, 'talent sub-flag is zeroed on off');
    assert.equal(state.persisted, 0, 'persisted local value is 0, not 14');
    assert.equal(settings.savedSetting, 0);
    assert.deepEqual(state.sentToServer, [0], 'server is told AFK is off');
  });

  test(`auto-fight patch (${variantName}): turning AFK on keeps the sub-flags untouched`, () => {
    const patched = patchAutoFightClientBundle(fakeBundle(variantName));
    const { state } = runMethod(patched, 'setAutoFight', variantName, {
      _autoFightFlag: 0, _autoRuneFlag: 1, _autopetFlag: 0, _autoTalentFlag: 1,
    }, 1);
    assert.equal(state._autoFightFlag, 1);
    assert.equal(state._autoRuneFlag, 1, 'rune sub-flag survives turning AFK on');
    assert.equal(state._autopetFlag, 0);
    assert.equal(state._autoTalentFlag, 1);
    assert.equal(state.persisted, 11, 'persisted value keeps the sub-flags (1+2+8)');
  });

  test(`auto-fight patch (${variantName}): patch is idempotent and produces valid JS`, () => {
    const patched = patchAutoFightClientBundle(fakeBundle(variantName));
    assert.equal(patchAutoFightClientBundle(patched), patched);
    assert.doesNotThrow(() => new vm.Script(patched));
    assert.ok(patched.includes('__elAutoFightPatched'));
  });
}

test('auto-fight patch applies to the real 4.2 and legacy bundles', () => {
  for (const filename of [
    'bundle_release-3f6e11bb94.js',
    'bundle_release-261fa38578.js',
    'bundle_release-ad60bfe795.js',
    'bundle_release-6938732abd.js',
  ]) {
    const bundlePath = path.resolve(__dirname, '..', 'js', filename);
    if (!fs.existsSync(bundlePath)) continue;
    const source = fs.readFileSync(bundlePath, 'utf8');
    const patched = patchAutoFightClientBundle(source);
    assert.doesNotThrow(() => new vm.Script(patched), `${filename} stays valid JS`);
    assert.ok(patched.includes('__elAutoFightPatched'), `${filename} carries the marker`);
    assert.ok(!patched.includes('getAutoFightSetting();null!=e&&(t=e)'),
      `${filename} no longer substitutes the local AFK value`);
    assert.ok(patched.includes('0===t&&(this._autoRuneFlag=0,this._autopetFlag=0,this._autoTalentFlag=0)'),
      `${filename} zeroes the sub-flags when AFK is turned off`);
    assert.equal(patchAutoFightClientBundle(patched), patched, `${filename} is idempotent`);
  }
});

test('auto-fight patch applies after the console-english patch translates the log strings', () => {
  // The console-english patch runs first in both serving chains and
  // translates the two Chinese log strings in these methods; the AFK
  // patch must still match (this is the order the live server serves).
  const { patchClientConsoleEnglish } = require('./client-console-english-patch');
  for (const variantName of ['4.2', 'legacy']) {
    const translated = patchClientConsoleEnglish(fakeBundle(variantName));
    assert.ok(translated.includes('Auto-battle initial value=='),
      `${variantName} log string is translated before the AFK patch runs`);
    assert.ok(translated.includes('Auto-battle result 2'),
      `${variantName} setAutoFight log string is translated before the AFK patch runs`);
    const patched = patchAutoFightClientBundle(translated);
    assert.ok(patched.includes('__elAutoFightPatched'), `${variantName} carries the marker`);
    assert.ok(!patched.includes('getAutoFightSetting();null!=e&&(t=e)'),
      `${variantName} no longer substitutes the local AFK value`);
    assert.ok(patched.includes('Auto-battle initial value=='),
      `${variantName} keeps the translated log string`);
    assert.doesNotThrow(() => new vm.Script(patched), `${variantName} stays valid JS`);
  }
  // Same check on the real served 4.2 bundle, in serving-chain order.
  const { applyPersistentClientFixes } = require('./persistent-client-fixes');
  const { patchMultiplayerCampaignBlitzClientBundle } = require('./multiplayer-campaign-blitz-client-patch');
  const { patchMountSpeedClientBundle } = require('./mount-speed-client-patch');
  const bundlePath = path.resolve(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js');
  if (fs.existsSync(bundlePath)) {
    const chained = patchAutoFightClientBundle(patchMountSpeedClientBundle(
      patchMultiplayerCampaignBlitzClientBundle(
        applyPersistentClientFixes(
          patchClientConsoleEnglish(fs.readFileSync(bundlePath, 'utf8')), '4.2',
        ),
      ),
    ));
    assert.ok(chained.includes('__elAutoFightPatched'), 'served 4.2 bundle carries the marker');
    assert.doesNotThrow(() => new vm.Script(chained), 'served 4.2 bundle stays valid JS');
  }
});

test('auto-fight patch rejects an empty bundle and a bundle without the AFK methods', () => {
  assert.throws(() => patchAutoFightClientBundle(''), /non-empty bundle string/);
  assert.throws(() => patchAutoFightClientBundle('class Foo{}'), /Could not find initAutoFight/);
});
