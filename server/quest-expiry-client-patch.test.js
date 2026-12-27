'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { patchQuestExpiryClientBundle } = require('./quest-expiry-client-patch');

// The two minified spellings found across the shipped bundles: the live
// 4.2.1.0 bundle (and 261fa38578 / 3f6e11bb94) use J2/mo, while 6938732abd
// and the legacy ad60bfe795 bundle use G$/ho.
const variant42 = 'class EU{checkIsAchieved(t){return 1e3*J2.Instance.currentPlayerModel.sysCurTimeBySecond>mo.parse(t.EndDate,"YYYY-MM-DD hh:mm:ss").getTime()}}';
const variantLegacy = 'class EU{checkIsAchieved(t){return 1e3*G$.Instance.currentPlayerModel.sysCurTimeBySecond>ho.parse(t.EndDate,"YYYY-MM-DD hh:mm:ss").getTime()}}';

function evaluateCheckIsAchieved(patchedSource, playerModelName, dateParserName) {
  const sandbox = {
    [playerModelName]: {
      Instance: { currentPlayerModel: { sysCurTimeBySecond: Math.floor(Date.now() / 1000) } },
    },
    [dateParserName]: {
      parse: (value) => new Date(String(value).replace(' ', 'T')),
    },
    result: null,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const script = `
    ${patchedSource}
    const manager = new EU();
    result = {
      sentinel: manager.checkIsAchieved({ EndDate: '2000-01-01 00:00:00' }),
      future: manager.checkIsAchieved({ EndDate: '2050-01-01 00:00:00' }),
      expired: manager.checkIsAchieved({ EndDate: '2020-01-01 00:00:00' }),
    };
  `;
  vm.runInContext(script, sandbox);
  return sandbox.result;
}

test('treats the 2000-01-01 EndDate sentinel as unbounded (4.2 spelling)', () => {
  const patched = patchQuestExpiryClientBundle(variant42);
  assert.notEqual(patched, variant42);
  assert.match(patched, /startsWith\("2000-01-01"\)/);
  assert.match(patched, /1e3\*J2\.Instance\.currentPlayerModel\.sysCurTimeBySecond>mo\.parse/);
  const result = evaluateCheckIsAchieved(patched, 'J2', 'mo');
  assert.equal(result.sentinel, false, 'quest 10/20/30/40 EndDate must not count as expired');
  assert.equal(result.future, false, 'a 2050 EndDate must not count as expired');
  assert.equal(result.expired, true, 'a genuinely past EndDate must still count as expired');
});

test('treats the 2000-01-01 EndDate sentinel as unbounded (legacy spelling)', () => {
  const patched = patchQuestExpiryClientBundle(variantLegacy);
  assert.notEqual(patched, variantLegacy);
  assert.match(patched, /1e3\*G\$\.Instance\.currentPlayerModel\.sysCurTimeBySecond>ho\.parse/);
  const result = evaluateCheckIsAchieved(patched, 'G$', 'ho');
  assert.equal(result.sentinel, false);
  assert.equal(result.future, false);
  assert.equal(result.expired, true);
});

test('is idempotent and leaves a bundle without the pattern unchanged', () => {
  const patched = patchQuestExpiryClientBundle(variant42);
  assert.equal(patchQuestExpiryClientBundle(patched), patched);
  const unrelated = 'class EU{checkIsAchieved(t){return false}}';
  assert.equal(patchQuestExpiryClientBundle(unrelated), unrelated);
});

test('applies to the live 4.2.1.0 bundle and the other shipped bundles', () => {
  const candidates = [
    path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'),
    path.join(__dirname, '..', 'js', 'bundle_release-261fa38578.js'),
    path.join(__dirname, '..', 'js', 'bundle_release-6938732abd.js'),
    path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'),
  ];
  let checked = 0;
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const source = fs.readFileSync(candidate, 'utf8');
    const patched = patchQuestExpiryClientBundle(source);
    assert.notEqual(patched, source, `patch must change ${path.basename(candidate)}`);
    assert.match(patched, /startsWith\("2000-01-01"\)/);
    assert.equal(patchQuestExpiryClientBundle(patched), patched, 'patch must be idempotent');
    checked += 1;
  }
  assert.ok(checked >= 1, 'expected at least one shipped bundle to be present for the patch test');
});
