'use strict';

const { extraJobSkillIds } = require('./extra-jobs');

const REALM_SPECIALIZATION_STAT_KEYS = [
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'ForceHit', 'Parry',
];
const CLASS_BY_JOB = new Map([[1, 'warrior'], [2, 'hunter'], [3, 'wizard']]);

function parseSkillIds(value) {
  return [...new Set(String(value || '').split(',')
    .map((entry) => Math.floor(Number(entry.trim()) || 0))
    .filter((id) => id > 0))];
}

function specializationIconClass(template) {
  const icon = String(template && template.Icons || '').toLowerCase();
  for (const className of CLASS_BY_JOB.values()) {
    if (icon.includes(`talent_skill_${className}_`)) return className;
  }
  return '';
}

function activeTalentSkillIds(account) {
  const gameState = account && account.gameState || {};
  const index = Number(gameState.talentIndex) === 1 ? 1 : 0;
  const tree = gameState.talentTrees && gameState.talentTrees[String(index)];
  return parseSkillIds(tree && tree.talentSkill != null
    ? tree.talentSkill : gameState.talentSkill);
}

function activeCodexSkillIds(account, skillTemplates) {
  return extraJobSkillIds(account, skillTemplates).filter((id) => (
    Number(skillTemplates.get(Number(id))?.UseWay) === 2
  ));
}

function learnedRealmSpecializationSkillIds(account, skillTemplates) {
  const job = Math.floor(Number(account && account.job) || 0);
  const className = CLASS_BY_JOB.get(job);
  if (!className || !skillTemplates || typeof skillTemplates.get !== 'function') return [];
  const allowedMasterType = job * 10;
  const learnedTalentSkills = activeTalentSkillIds(account).filter((id) => {
    const template = skillTemplates.get(id);
    return template
      && Number(template.UseWay) === 2
      && Number(template.MasterType) === allowedMasterType
      && specializationIconClass(template) === className;
  });
  return [...new Set([...learnedTalentSkills, ...activeCodexSkillIds(account, skillTemplates)])];
}

function realmSpecializationActivationRows(baseRows, skillTemplates) {
  if (!skillTemplates || typeof skillTemplates.values !== 'function') return [];
  const baseRowsByIcon = new Map();
  for (const row of Array.isArray(baseRows) ? baseRows : []) {
    const template = skillTemplates.get(Number(row && row.SKillId));
    const icon = String(template && template.Icons || '').toLowerCase();
    if (!icon) continue;
    if (!baseRowsByIcon.has(icon)) baseRowsByIcon.set(icon, []);
    baseRowsByIcon.get(icon).push(row);
  }
  for (const rows of baseRowsByIcon.values()) {
    rows.sort((left, right) => Number(left.SKillId) - Number(right.SKillId));
  }

  const specs = [...skillTemplates.values()]
    .filter((template) => Number(template.UseWay) === 2
      && (specializationIconClass(template)
        || [41, 42, 43, 44].includes(Number(template.MasterType))))
    .sort((left, right) => Number(left.TemplateId) - Number(right.TemplateId));
  const rows = [];
  const firstTemplateId = Math.max(0, ...(Array.isArray(baseRows) ? baseRows : [])
    .map((row) => Math.floor(Number(row && row.TemplateId) || 0))) + 1;
  for (const template of specs) {
    const skillId = Math.floor(Number(template.TemplateId) || 0);
    const icon = String(template.Icons || '').toLowerCase()
      .replace('/talent_skill_', '/skill_');
    const family = baseRowsByIcon.get(icon);
    if (!skillId) continue;

    let source = null;
    if (family && family.length) {
      // The talent track has ten ranks while the matching Realm skill has five
      // configured stat gates. Pair each two talent ranks with one gate tier.
      const grade = Math.max(1, Math.floor(Number(template.Grades) || 1));
      const gateIndex = Math.min(family.length - 1, Math.floor((grade - 1) / 2));
      source = family[gateIndex];
    }
    // Some learned specialization and Codex passives have no matching base
    // Rune Activation icon. Their skill/Codex unlock is their gate, so these
    // receive a zero-stat requirement row and remain engravable.
    rows.push({
      TemplateId: firstTemplateId + rows.length,
      SKillId: skillId,
      ...Object.fromEntries(REALM_SPECIALIZATION_STAT_KEYS.map((key) => [
        key, Math.max(0, Math.floor(Number(source && source[key]) || 0)),
      ])),
    });
  }
  return rows;
}

function realmSpecializationActivationRowsForAccount(
  account, baseRows, skillTemplates, generatedRows = null,
) {
  const learned = new Set(learnedRealmSpecializationSkillIds(account, skillTemplates));
  if (!learned.size) return [];
  return (Array.isArray(generatedRows)
    ? generatedRows : realmSpecializationActivationRows(baseRows, skillTemplates))
    .filter((row) => learned.has(Number(row.SKillId)));
}

function patchRealmActivationConfig(source, skillTemplates) {
  const config = JSON.parse(String(source || '{}'));
  const key = 't_s_runeactivation';
  const rows = config[key];
  if (!Array.isArray(rows)) throw new Error('Invalid Rune Activation config');
  const knownIds = new Set(rows.map((row) => Number(row && row.SKillId)));
  for (const row of realmSpecializationActivationRows(rows, skillTemplates)) {
    if (knownIds.has(Number(row.SKillId))) continue;
    rows.push(row);
    knownIds.add(Number(row.SKillId));
  }
  return JSON.stringify(config);
}

module.exports = {
  activeCodexSkillIds,
  activeTalentSkillIds,
  learnedRealmSpecializationSkillIds,
  patchRealmActivationConfig,
  realmSpecializationActivationRows,
  realmSpecializationActivationRowsForAccount,
  specializationIconClass,
};
