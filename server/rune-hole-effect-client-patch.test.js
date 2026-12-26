'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { patchRealmEffectClientBundle } = require('./realm-effect-client-patch');

const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
const source = fs.readFileSync(bundlePath, 'utf8');

function panelRenderer() {
  const bundle = patchRealmEffectClientBundle(source);
  const startMarker = 'updateView(t){this.costTxt.text=bz.EffectEngravingCost';
  const start = bundle.indexOf(startMarker);
  assert.notEqual(start, -1, 'the patched Realm effect panel renderer should exist');
  const end = bundle.indexOf('}onEffectClick()', start);
  assert.notEqual(end, -1, 'the Realm effect renderer should end before its click handlers');
  const bodyStart = bundle.indexOf('{', start) + 1;
  const body = bundle.slice(bodyStart, end);
  return new Function('bz', `return function(t){${body}}`)({ EffectEngravingCost: 40 });
}

function panelContext() {
  const setInfoCalls = [];
  const context = {
    costTxt: {}, effectItem: {}, costPos: {}, saveBtn: {}, saveSkill: {
      setInfo(...args) { setInfoCalls.push(['pending', ...args]); },
    },
    curSkill: { setInfo(...args) { setInfoCalls.push(['current', ...args]); } },
    nextFlag: {}, levelupDetail: {}, openTips: {}, noEffectTips: {},
    lockedGroup: {}, optionBtns: {}, costGroup: {}, valueBtn: {},
  };
  return { context, setInfoCalls };
}

test('shows and lets a first-time Realm effect engraving be saved', () => {
  const render = panelRenderer();
  const { context, setInfoCalls } = panelContext();
  render.call(context, {
    skill: 0,
    tempSkillId: 93113,
    checkOpenAllRune: () => true,
  });

  assert.equal(context.saveBtn.visible, true);
  assert.equal(context.saveBtn.enabled, true,
    'a temporary specialization or Realm effect can be saved from the panel');
  assert.equal(context.saveSkill.visible, true);
  assert.equal(context.costPos.selectedIndex, 1);
  assert.equal(context.levelupDetail.visible, true);
  assert.equal(context.noEffectTips.visible, false);
  assert.equal(context.curSkill.visible, false);
  assert.deepEqual(setInfoCalls, [['pending', {
    skill: 0, tempSkillId: 93113, checkOpenAllRune: context.effectItem.info.checkOpenAllRune,
  }, true]]);
});

test('shows saved Realm effects and clears stale pending state for locked holes', () => {
  const render = panelRenderer();
  const saved = panelContext();
  render.call(saved.context, {
    skill: 93113,
    tempSkillId: 0,
    checkOpenAllRune: () => true,
  });
  assert.equal(saved.context.saveBtn.visible, false);
  assert.equal(saved.context.saveBtn.enabled, false);
  assert.equal(saved.context.curSkill.visible, true);
  assert.equal(saved.context.noEffectTips.visible, false);
  assert.deepEqual(saved.setInfoCalls, [['current', {
    skill: 93113, tempSkillId: 0, checkOpenAllRune: saved.context.effectItem.info.checkOpenAllRune,
  }, false]]);

  const locked = panelContext();
  render.call(locked.context, {
    skill: 0,
    tempSkillId: 0,
    checkOpenAllRune: () => false,
  });
  assert.equal(locked.context.saveBtn.visible, false);
  assert.equal(locked.context.saveBtn.enabled, false);
  assert.equal(locked.context.saveSkill.visible, false);
  assert.equal(locked.context.curSkill.visible, false);
  assert.equal(locked.context.openTips.visible, true);
  assert.equal(locked.context.valueBtn.enabled, false);
});

test('Realm effect client patch is idempotent', () => {
  const once = patchRealmEffectClientBundle(source);
  assert.equal(patchRealmEffectClientBundle(once), once);
});
