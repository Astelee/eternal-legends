'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { patchGuardRosterClientBundle } = require('./guard-roster-client-patch');

test('newly activated hidden Guards keep their ID and enter both client Guard lists', () => {
  const bundlePath = path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js');
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchGuardRosterClientBundle(source);

  assert.doesNotThrow(() => new vm.Script(patched), 'patched client bundle parses');
  assert.match(patched,
    /s\.templateId=i\.guardId,\(\(\)=>\{let t=mJ\.Instance\.getGuardtemplateByTemplateId\(i\.guardId\);t&&\(s\.guardOldName=t\.TemplateNameLang,ga\.isNullOrEmpty\(i\.guardName\)&&\(s\.guardName=t\.TemplateNameLang\),s\.skill=t\.Skill,s\.allSkillSonTypeArr=this\.model\.getSkillSonTypeArr\(s\.skill\),ga\.isNullOrEmpty\(s\.skill\)\|\|\(s\.skillIdArr=s\.skill\.split\(","\)\),s\.initialSkill=t\.InitialSkill,s\.resiAttackProperty=t\.ResiAttackProperty,s\.activateItem=t\.ActivateItem,s\.BasicItem=t\.BasicItem,s\.ChangeItem=t\.ChangeItem\)\}\)\(\),/,
    'the full-roster handler hydrates hidden Guard names, skill lists, and equipment metadata');
  assert.match(patched,
    /s\.guardTemplate=mJ\.Instance\.getGuardQuailtyByGuardIdAndProfile\(s\.templateId,s\.guardStage\),1\)\{let t=this\.readSkillsData\(i\.skills\|\|""\);s\.hasLearnSkillSonTypeArr=t\[0\],s\.hasLearnSkillsMap=t\[1\],s\.hasLearnSkillIdArr=ga\.isNullOrEmpty\(i\.skills\)\?\[\]:i\.skills\.split\(","\)/,
    'the full-roster handler initializes learned-skill collections for Guards with no learned skills yet');
  assert.match(patched,
    /getGuardSkillByType\(t,e\)\{let i=\[\];if\(t\)\{if\(ga\.isNullOrEmpty\(t\.skill\)\)\{let g=mJ\.Instance\.getGuardtemplateByTemplateId\(t\.templateId\);g&&\(t\.skill=g\.Skill,t\.guardOldName=t\.guardOldName\|\|g\.TemplateNameLang\)\}if\(t\.skill\)\{t\.allSkillSonTypeArr=this\.getSkillSonTypeArr\(t\.skill\),t\.skillIdArr=t\.skill\.split\(","\)\}if\(!Array\.isArray\(t\.hasLearnSkillSonTypeArr\)\|\|!Array\.isArray\(t\.hasLearnSkillIdArr\)\)\{let g=this\.readSkillsData\(t\.skills\|\|""\);t\.hasLearnSkillSonTypeArr=g\[0\],t\.hasLearnSkillsMap=g\[1\],t\.hasLearnSkillIdArr=ga\.isNullOrEmpty\(t\.skills\)\?\[\]:t\.skills\.split\(","\)\}\}if\(1==e\)\{/,
    'skill lists recover from the configured Guard template even if the roster response omitted static metadata');
  assert.match(patched,
    /this\.model\.allGuardInfoDic\.set\(i\.guardId,s\),this\.model\.allActiveGuardInfoDic\.set\(s\.templateId,s\)\}this\.updateEnterBattleGuard\(\)/,
    'the full-roster handler stores each unlocked Guard in the property roster and active roster');
  assert.equal(patchGuardRosterClientBundle(patched), patched,
    'serving the already patched bundle is idempotent');
});

test('Guard roster patch fails closed if the shipped client handler changes', () => {
  assert.throws(() => patchGuardRosterClientBundle('unrecognized bundle'),
    /Guard roster record initializer/);
});
