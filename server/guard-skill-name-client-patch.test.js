'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchGuardSkillNameClientBundle } = require('./guard-skill-name-client-patch');

test('Guard skill-name client patch shows the ally guard skill banner (Diego Forest report 2026-12-30, problem 4)', () => {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchGuardSkillNameClientBundle(source);

  assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
  assert.match(patched,
    /!this\.isDefaultSkill\(\)&&t\.isGuardFake&&t\.side==this\.selfHero\.side/,
    'the skill-name gate now fires for the ally guard too');
  assert.equal(patchGuardSkillNameClientBundle(patched), patched,
    'serving the already patched bundle is idempotent');

  // The gate is a plain boolean: prove the patched disjunct fires exactly
  // for the ally guard's non-default skill, and stays silent for the
  // enemy guard, the hero's default attack and the guard's default attack.
  const gate = '(this.battleModel.isAllPetPKBattle()&&t.side==this.selfHero.side&&!this.isDefaultSkill()||!this.isDefaultSkill()&&t==this.selfHero&&!this.battleModel.isAllPetPKBattle()||!this.isDefaultSkill()&&t.isGuardFake&&t.side==this.selfHero.side)';
  assert.ok(patched.includes(gate), 'the full patched gate is in the bundle');
  const evaluate = new Function('t', `return ${gate}`);
  const context = {
    battleModel: { isAllPetPKBattle: () => false },
    selfHero: { side: 1 },
    isDefaultSkill: () => false,
  };
  const allyGuard = { side: 1, isGuardFake: true };
  const enemyGuard = { side: 2, isGuardFake: true };
  assert.equal(evaluate.call(context, allyGuard), true,
    'ally guard, non-default skill: banner fires');
  assert.equal(evaluate.call(context, enemyGuard), false,
    'enemy guard: no banner for the player');
  context.isDefaultSkill = () => true;
  assert.equal(evaluate.call(context, allyGuard), false,
    'ally guard, default attack: no banner');
  context.isDefaultSkill = () => false;
  assert.equal(evaluate.call(context, context.selfHero), true,
    'the hero himself still fires the banner as before');
});

test('Guard skill-name client patch fails closed for an unrecognized bundle', () => {
  assert.throws(() => patchGuardSkillNameClientBundle('unrecognized client bundle'),
    /Expected one skill-name notification gate/);
});
