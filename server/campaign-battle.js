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

module.exports = { campaignTypeHasHeroEnemies, campaignEnemyHeroEntries };
