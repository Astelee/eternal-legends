'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {
  patchEnchantLuckStoneClientBundle,
  patchEnchantLuckStoneClientBundle42,
} = require('./enchant-luck-stone-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

// Live 4.2.1.0 spellings (w0/ln/vc). The legacy bundle uses cJ/nn/Uc.
const LIVE_STD_RATE = 'static getSuccessRate(t,e){let i;return t&&(i=w0.SUCCESS_RATE-t.strengthenGrade*w0.RATE_STEP,i=i>100?100:i<10?10:i),e&&(i+=e.templateInfo.Property1),i=i>100?100:i,i}';
const LEGACY_STD_RATE = 'static getSuccessRate(t,e){let i;return t&&(i=cJ.SUCCESS_RATE-t.strengthenGrade*cJ.RATE_STEP,i=i>100?100:i<10?10:i),e&&(i+=e.templateInfo.Property1),i=i>100?100:i,i}';
const LIVE_PICKER = 'if(t.templateInfo.SonType==ln.SONTYPE_INTENSIFY)return t.templateInfo.Property6==e';
const LEGACY_PICKER = 'if(t.templateInfo.SonType==nn.SONTYPE_INTENSIFY)return t.templateInfo.Property6==e';
const ADV_RATE = 'this.equip2&&this.equip2.info&&(i+=this.equip2.info.templateInfo.Property1)';

// A minimal source carrying all three hooks, so the whole patch can run.
const liveSource = [LIVE_STD_RATE, ADV_RATE, LIVE_PICKER].join('\n');
const legacySource = [LEGACY_STD_RATE, ADV_RATE, LEGACY_PICKER].join('\n');

function evaluateStdRate(patchedSource) {
  const sandbox = {
    w0: { SUCCESS_RATE: 100, RATE_STEP: 10 },
    result: null,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  // Only the getSuccessRate line is a class member; the other two hooks are
  // bare expressions in the bundle, so extract just that line to evaluate.
  const stdRateLine = patchedSource.split('\n')
    .find((line) => line.includes('getSuccessRate'));
  const script = `
    class Helper { ${stdRateLine} }
    const regularStone = { templateInfo: { NeedGrades: 1, Property1: 90 } };
    const advanceStone = { templateInfo: { NeedGrades: 81, Property1: 90 } };
    const jobChangeGear = { isJobChange: true, strengthenGrade: 80 };
    const plainGear = { isJobChange: false, strengthenGrade: 80 };
    result = {
      jobChangeAdvance: Helper.getSuccessRate(jobChangeGear, advanceStone),
      jobChangeRegular: Helper.getSuccessRate(jobChangeGear, regularStone),
      plainAdvance: Helper.getSuccessRate(plainGear, advanceStone),
      plainRegular: Helper.getSuccessRate(plainGear, regularStone),
      noStone: Helper.getSuccessRate(jobChangeGear, null),
    };
  `;
  vm.runInContext(script, sandbox);
  return sandbox.result;
}

test('4.2 patch: job-change gear at grade 80 only counts the advance stone', () => {
  const patched = patchEnchantLuckStoneClientBundle42(liveSource);
  assert.notEqual(patched, liveSource);
  const result = evaluateStdRate(patched);
  // Base rate at grade 80 is 10; the matching stone adds its Property1 (90).
  assert.equal(result.jobChangeAdvance, 100, 'advance stone must boost job-change gear');
  assert.equal(result.jobChangeRegular, 10, 'regular stone must not boost job-change gear');
  assert.equal(result.plainAdvance, 10, 'advance stone must not boost plain gear');
  assert.equal(result.plainRegular, 100, 'regular stone must boost plain gear');
  assert.equal(result.noStone, 10, 'no stone keeps the base rate');
});

test('4.2 patch: picker shows every luck stone', () => {
  const patched = patchEnchantLuckStoneClientBundle42(liveSource);
  assert.match(patched, /SONTYPE_INTENSIFY\)return!0/);
  const sandbox = {
    ln: { SONTYPE_INTENSIFY: 204 },
    result: null,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const pickerLine = patched.split('\n').find((line) => line.includes('SONTYPE_INTENSIFY'));
  const script = `
    function filterGoods(t, e) { ${pickerLine}; return false; }
    result = {
      regular: filterGoods({ templateInfo: { SonType: 204, Property6: 0 } }, 0),
      advance: filterGoods({ templateInfo: { SonType: 204, Property6: 1 } }, 0),
      other: filterGoods({ templateInfo: { SonType: 999, Property6: 0 } }, 0),
    };
  `;
  vm.runInContext(script, sandbox);
  assert.equal(sandbox.result.regular, true, 'regular stone must show');
  assert.equal(sandbox.result.advance, true, 'advance stone must show');
  assert.equal(sandbox.result.other, false, 'non luck-stone items are unaffected');
});

test('4.2 patch: advanced success rate only counts the matching tier', () => {
  const patched = patchEnchantLuckStoneClientBundle42(liveSource);
  assert.match(patched, /vc\.JOB_CHANGE_GRADES\)\?Number\(this\.equip2\.info\.templateInfo\.NeedGrades\)>=81/);
});

test('4.2 patch is idempotent', () => {
  const once = patchEnchantLuckStoneClientBundle42(liveSource);
  assert.equal(patchEnchantLuckStoneClientBundle42(once), once);
});

test('legacy patch still applies to the legacy spellings', () => {
  const patched = patchEnchantLuckStoneClientBundle(legacySource);
  assert.match(patched, /Uc\.JOB_CHANGE_GRADES/);
  assert.match(patched, /QQ\.Instance\.getCtrl/);
});

test('4.2 patch applies to the live 4.2.1.0 bundle via the persistent chain', () => {
  const bundlePath = path.join(__dirname, '..', 'artifacts',
    'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js');
  const bundle = fs.readFileSync(bundlePath, 'utf8');
  const patched = applyPersistentClientFixes(bundle, '4.2');
  assert.match(patched, /if\(t\.templateInfo\.SonType==ln\.SONTYPE_INTENSIFY\)return!0/);
  assert.match(patched, /t\.isJobChange&&t\.strengthenGrade>=80\)\?Number\(e\.templateInfo\.NeedGrades\)>=81/);
  assert.match(patched, /t\.isJobChange&&t\.strengthenGrade>=vc\.JOB_CHANGE_GRADES\)\?Number\(this\.equip2\.info\.templateInfo\.NeedGrades\)>=81/);
  // The patched bundle must still parse.
  new vm.Script(patched);
});
