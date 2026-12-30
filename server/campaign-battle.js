'use strict';

// Campaign bosses are represented by hero templates in release data. The
// shared BattlePrepare payload must include those templates for each campaign
// implementation that uses the native campaign battle path.
const CAMPAIGN_TYPES_WITH_HERO_ENEMIES = new Set([
  'worg',
  'baylon',
  'temple',
  'inner-temple',
  'orc-plains',
  'release-campaign',
  'world-boss',
  'guild-battle-pvp',
  'warfield',
  'wilds',
  'ui-play',
  'confused-tower',
  'sylph-expedition',
  'guard-expedition',
  'guard-war',
  'domain',
]);

function campaignTypeHasHeroEnemies(campaignType) {
  return CAMPAIGN_TYPES_WITH_HERO_ENEMIES.has(String(campaignType || ''));
}

function campaignEnemyHeroEntries(node, heroTemplates) {
  const templates = Array.isArray(heroTemplates) ? heroTemplates : [];
  return String(node && (node.Heros || node.Heroes) || '').split('|').filter(Boolean).flatMap((group) => {
    const [rawTemplateId, rawGrade] = group.split(',');
    const templateId = Number(rawTemplateId);
    const template = templates.find((row) => Number(row.TemplateId) === templateId);
    if (!template) return [];
    return [{
      template,
      templateId,
      grade: Math.max(1, Number(rawGrade) || Number(node.Level) || Number(template.Grades) || 1),
    }];
  });
}

// The Elemental Forest's final boss, the Chaotic Gate (Hall of Heroes
// maps 2271/2281/2341, nodes 227107/228107/234107), ships with THREE hero
// templates in Heros — one El per element (easy: Fire of Chaos / Wind of
// the Forgotten / Electro of the Tempest; nightmare: Laise / Raylan /
// Barao; hell: the three Elemental Spirits). The encounter is a duel
// against ONE El, drawn at random on each entry (Diego, 2026-12-30): the
// other two stay out of the fight. Other multi-hero final bosses (Toros
// 108304, Karda 114206, Light Dark Will 231107) are real multi-enemy
// encounters, so the draw is scoped to nodes named "Chaotic Gate" only.
// The drawn group keeps its shipped `template,grade` pair verbatim, so
// the El's attributes are untouched; the payload builder puts a lone
// boss at formation position 5, which is the shipped position of all
// three groups.
const CHAOTIC_GATE_NODE_NAME = 'chaotic gate';

function isChaoticGateNode(node) {
  return Boolean(node && Number(node.MasterType) === 41
    && String(node.NodeName_en || node.NodeName || '').trim().toLowerCase() === CHAOTIC_GATE_NODE_NAME);
}

function chaoticGateBattleNode(node, random = Math.random) {
  if (!isChaoticGateNode(node)) return node;
  const groups = String(node.Heros || node.Heroes || '').split('|').filter(Boolean);
  if (groups.length < 2) return node;
  const index = Math.min(groups.length - 1,
    Math.floor(Math.max(0, Number(random()) || 0) * groups.length));
  return { ...node, Heros: groups[index], Heroes: groups[index] };
}

module.exports = {
  campaignTypeHasHeroEnemies,
  campaignEnemyHeroEntries,
  isChaoticGateNode,
  chaoticGateBattleNode,
};
