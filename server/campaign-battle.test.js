'use strict';

// Chaotic Gate draw (Diego, 2026-12-30): the Elemental Forest's final
// boss ships with all three Els in Heros, but the encounter is a duel
// against ONE El, drawn at random on each entry. The other multi-hero
// final bosses (Toros, Karda, Light Dark Will) are real multi-enemy
// encounters and must keep all of their heroes.
// Run: node --test server/campaign-battle.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  campaignEnemyHeroEntries,
  isChaoticGateNode,
  chaoticGateBattleNode,
} = require('./campaign-battle');

const EASY_GATE = {
  Id: 227107,
  CampaignId: 2271,
  MasterType: 41,
  NodeState: 1,
  NodeName_en: 'Chaotic Gate',
  Heros: '3143,5|3144,5|3145,5',
  Soldiers: '',
};
const NIGHTMARE_GATE = {
  Id: 228107,
  CampaignId: 2281,
  MasterType: 41,
  NodeState: 1,
  NodeName_en: 'Chaotic Gate',
  Heros: '4133,5|4134,5|4135,5',
  Soldiers: '',
};
const FAKE_HERO_TEMPLATES = [
  { TemplateId: 3143, TemplateName_en: 'Fire of Chaos', Grades: 80, Live: 6000000 },
  { TemplateId: 3144, TemplateName_en: 'Wind of the Forgotten', Grades: 80, Live: 6000000 },
  { TemplateId: 3145, TemplateName_en: 'Electro of the Tempest', Grades: 80, Live: 6000000 },
  { TemplateId: 4133, TemplateName_en: 'Laise', Grades: 80, Live: 10000000 },
  { TemplateId: 4134, TemplateName_en: 'Raylan', Grades: 80, Live: 10000000 },
  { TemplateId: 4135, TemplateName_en: 'Barao', Grades: 80, Live: 10000000 },
];

test('Chaotic Gate is recognised on all three Forest difficulties, and nothing else is', () => {
  assert.equal(isChaoticGateNode(EASY_GATE), true);
  assert.equal(isChaoticGateNode(NIGHTMARE_GATE), true);
  assert.equal(isChaoticGateNode({ ...EASY_GATE, CampaignId: 2341, Id: 234107,
    Heros: '221323,5|221324,5|221325,5' }), true);
  // The other multi-hero final bosses are real encounters, not draws.
  assert.equal(isChaoticGateNode({
    Id: 231107, CampaignId: 2311, MasterType: 41,
    NodeName_en: 'Light Dark Will', Heros: '3155,8|3156,5',
  }), false);
  assert.equal(isChaoticGateNode({
    Id: 108304, CampaignId: 1083, MasterType: 41,
    NodeName_en: 'Toros', Heros: '1052,1|1052,7|1054,6',
  }), false);
  // A small mob (or any non-boss node) is never a Gate, even with the name.
  assert.equal(isChaoticGateNode({ ...EASY_GATE, MasterType: 42 }), false);
  assert.equal(isChaoticGateNode(null), false);
  assert.equal(isChaoticGateNode({}), false);
});

test('Chaotic Gate draw picks exactly one El, and every El can be drawn', () => {
  assert.equal(chaoticGateBattleNode(EASY_GATE, () => 0).Heros, '3143,5');
  assert.equal(chaoticGateBattleNode(EASY_GATE, () => 0.34).Heros, '3144,5');
  assert.equal(chaoticGateBattleNode(EASY_GATE, () => 0.67).Heros, '3145,5');
  assert.equal(chaoticGateBattleNode(EASY_GATE, () => 0.999999).Heros, '3145,5');
  assert.equal(chaoticGateBattleNode(NIGHTMARE_GATE, () => 0).Heros, '4133,5');
  assert.equal(chaoticGateBattleNode(NIGHTMARE_GATE, () => 0.5).Heros, '4134,5');
  assert.equal(chaoticGateBattleNode(NIGHTMARE_GATE, () => 0.99).Heros, '4135,5');
  // The drawn group keeps its shipped pair verbatim: the El's attributes
  // are untouched, and the fight is built from exactly one hero entry.
  for (const roll of [0, 0.5, 0.99]) {
    const drawn = chaoticGateBattleNode(NIGHTMARE_GATE, () => roll);
    const entries = campaignEnemyHeroEntries(drawn, FAKE_HERO_TEMPLATES);
    assert.equal(entries.length, 1,
      `roll ${roll} must draw exactly one El (got ${entries.length})`);
    assert.equal(entries[0].templateId, Number(drawn.Heros.split(',')[0]));
    assert.equal(entries[0].template.Live, 10000000,
      'the drawn El keeps its shipped Live (no attribute change)');
  }
  // The shipped node is never mutated by the draw.
  const before = { ...EASY_GATE };
  chaoticGateBattleNode(EASY_GATE, () => 0.5);
  assert.deepEqual(EASY_GATE, before);
});

test('Chaotic Gate draw leaves every other node untouched', () => {
  const will = {
    Id: 231107, CampaignId: 2311, MasterType: 41,
    NodeName_en: 'Light Dark Will', Heros: '3155,8|3156,5',
  };
  assert.equal(chaoticGateBattleNode(will, () => 0), will,
    'Light Dark Will keeps both of its heroes');
  assert.equal(chaoticGateBattleNode({ ...EASY_GATE, Heros: '3143,5' }, () => 0.99).Heros,
    '3143,5', 'a single-El Gate has nothing to draw');
  const mob = {
    Id: 227102, CampaignId: 2271, MasterType: 42,
    NodeName_en: 'Water Elemental Dacia', Heros: '0', Soldiers: '4131,2|4131,8',
  };
  assert.equal(chaoticGateBattleNode(mob, () => 0.5), mob);
});
